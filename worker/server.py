"""
Studio local AI worker - unlimited image & video generation on a GPU you control.
No API, no quotas, no per-image cost. Open-source models, chosen by PROFILE:

PROFILE=full  (24 GB+ GPU)
  * Text-to-image : FLUX.1-schnell                 * Editing (like Nano Banana): Qwen-Image-Edit-2509
  * Video         : Wan2.2-TI2V-5B, 480p or 720p @ 24 fps, text or image to video
PROFILE=free  (free Colab / Kaggle T4, 16 GB)
  * Text-to-image : RealVisXL V5 (photoreal SDXL)  * Editing: SDXL image-to-image (1 reference)
  * Video 480p    : Wan2.1-T2V-1.3B / Wan2.1-VACE-1.3B (photo -> video) @ 16 fps
  * Video 720p    : Wan2.2-TI2V-5B (slow on a T4; needs ~25 GB system RAM, e.g. Kaggle)

Run:  pip install -r requirements.txt && python server.py
API:  GET /health  ·  POST /jobs {kind:"image"|"video", ...}  ·  GET /jobs/<id>
Override any model with IMAGE_MODEL, EDIT_MODEL, VIDEO_MODEL_SD, VIDEO_I2V_SD, VIDEO_MODEL_HD.
Set WORKER_TOKEN to require "Authorization: Bearer <token>" (do this if the port is public).
Set WORKER_FAKE=1 to test the plumbing without a GPU (returns solid-colour placeholders).
"""
import base64
import gc
import io
import json
import os
import queue
import tempfile
import threading
import time
import traceback
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("WORKER_PORT", "8188"))
HOST = os.environ.get("WORKER_HOST", "0.0.0.0")
TOKEN = os.environ.get("WORKER_TOKEN", "")
FAKE = os.environ.get("WORKER_FAKE") == "1"

# PROFILE "full": big GPUs (24 GB+).  PROFILE "free": free cloud GPUs (Colab/Kaggle T4, 16 GB).
PROFILE = os.environ.get("PROFILE", "full")
_DEFAULTS = {
    "full": dict(IMAGE_MODEL="black-forest-labs/FLUX.1-schnell", EDIT_MODEL="Qwen/Qwen-Image-Edit-2509",
                 VIDEO_MODEL_SD="Wan-AI/Wan2.2-TI2V-5B-Diffusers", VIDEO_I2V_SD="Wan-AI/Wan2.2-TI2V-5B-Diffusers",
                 VIDEO_MODEL_HD="Wan-AI/Wan2.2-TI2V-5B-Diffusers", OFFLOAD="model", VIDEO_STEPS="40"),
    "free": dict(IMAGE_MODEL="SG161222/RealVisXL_V5.0", EDIT_MODEL="img2img",
                 VIDEO_MODEL_SD="Wan-AI/Wan2.1-T2V-1.3B-Diffusers", VIDEO_I2V_SD="Wan-AI/Wan2.1-VACE-1.3B-diffusers",
                 VIDEO_MODEL_HD="Wan-AI/Wan2.2-TI2V-5B-Diffusers", OFFLOAD="model", VIDEO_STEPS="30"),
}[PROFILE if PROFILE in ("full", "free") else "full"]


def cfg(name):
    return os.environ.get(name) or _DEFAULTS[name]


IMAGE_MODEL = cfg("IMAGE_MODEL")          # FLUX / Qwen-Image / any SDXL checkpoint
EDIT_MODEL = cfg("EDIT_MODEL")            # Qwen-Image-Edit(-2509), or "img2img" to reuse IMAGE_MODEL
VIDEO_MODEL_SD = cfg("VIDEO_MODEL_SD")    # 480p text-to-video
VIDEO_I2V_SD = cfg("VIDEO_I2V_SD")        # 480p image-to-video (Wan2.2-TI2V or Wan2.1-VACE)
VIDEO_MODEL_HD = cfg("VIDEO_MODEL_HD")    # 720p text/image-to-video
# OFFLOAD: "none" (fastest, needs lots of VRAM), "model" (moderate VRAM), "sequential" (lowest VRAM, slow)
OFFLOAD = cfg("OFFLOAD")
# Keep only one pipeline in GPU memory at a time (recommended below 48 GB VRAM).
ONE_AT_A_TIME = os.environ.get("ONE_MODEL_AT_A_TIME", "1") == "1"
VIDEO_STEPS = int(cfg("VIDEO_STEPS"))
MAX_SECONDS = float(os.environ.get("MAX_SECONDS", "10"))

jobs = {}
work_q = queue.Queue()
pipes = {}
torch = None


# ---------------------------------------------------------------- helpers
def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def device():
    if FAKE:
        return "fake"
    return "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")


def dtype():
    if device() == "cuda":
        # T4/V100/P100 have no real bfloat16 support: use float16 there.
        return torch.bfloat16 if torch.cuda.get_device_capability(0)[0] >= 8 else torch.float16
    return torch.float32


def is_wan22(model):
    return "wan2.2" in model.lower()


def video_fps(model):
    return 24 if is_wan22(model) else 16


def is_sdxl(model):
    m = model.lower()
    return not any(k in m for k in ("flux", "qwen"))


def place(pipe, small=False):
    dev = device()
    if dev == "cuda" and OFFLOAD == "sequential":
        pipe.enable_sequential_cpu_offload()
    elif dev == "cuda" and OFFLOAD == "model" and not small:
        pipe.enable_model_cpu_offload()
    else:
        pipe.to(dev)
    return pipe


def free_others(*keep):
    if not ONE_AT_A_TIME:
        return
    for k in list(pipes):
        if k not in keep:
            log("unloading", k)
            del pipes[k]
    gc.collect()
    if device() == "cuda":
        torch.cuda.empty_cache()


def load_wan(cls, model):
    import diffusers as D

    vae = D.AutoencoderKLWan.from_pretrained(model, subfolder="vae", torch_dtype=torch.float32)
    return place(cls.from_pretrained(model, vae=vae, torch_dtype=dtype()))


def get_pipe(kind, model=None):
    """kind: t2i | edit | t2v | i2v | vace   (video kinds take the model id)"""
    key = f"{kind}:{model}" if model else kind
    if key in pipes:
        return pipes[key]
    import diffusers as D

    sdxl_edit = kind == "edit" and EDIT_MODEL == "img2img"
    free_others(key, "t2i") if sdxl_edit else free_others(key)
    log("loading", key)
    if kind == "t2i":
        m = IMAGE_MODEL.lower()
        if "qwen" in m:
            p = place(D.QwenImagePipeline.from_pretrained(IMAGE_MODEL, torch_dtype=dtype()))
        elif "flux" in m:
            p = place(D.FluxPipeline.from_pretrained(IMAGE_MODEL, torch_dtype=dtype()))
        else:  # SDXL family (RealVisXL, Juggernaut, SDXL base...)
            kw = dict(torch_dtype=dtype())
            if dtype() == torch.float16:
                kw["vae"] = D.AutoencoderKL.from_pretrained("madebyollin/sdxl-vae-fp16-fix", torch_dtype=torch.float16)
            p = D.StableDiffusionXLPipeline.from_pretrained(IMAGE_MODEL, **kw)
            p.scheduler = D.DPMSolverMultistepScheduler.from_config(p.scheduler.config, use_karras_sigmas=True)
            p = place(p, small=True)
    elif kind == "edit":
        if sdxl_edit:
            p = D.AutoPipelineForImage2Image.from_pipe(get_pipe("t2i"))
        elif "2509" in EDIT_MODEL or "plus" in EDIT_MODEL.lower():
            p = place(D.QwenImageEditPlusPipeline.from_pretrained(EDIT_MODEL, torch_dtype=dtype()))
        else:
            p = place(D.QwenImageEditPipeline.from_pretrained(EDIT_MODEL, torch_dtype=dtype()))
    elif kind == "t2v":
        p = load_wan(D.WanPipeline, model)
    elif kind == "i2v":
        p = load_wan(D.WanImageToVideoPipeline, model)
    elif kind == "vace":
        p = load_wan(D.WanVACEPipeline, model)
    else:
        raise ValueError(kind)
    pipes[key] = p
    log("loaded", key)
    return p


def capabilities():
    return {
        "profile": PROFILE,
        "editMode": "img2img" if EDIT_MODEL == "img2img" else "instruct",
        "maxRefs": 1 if EDIT_MODEL == "img2img" else 3,
        "resolutions": ["480p", "720p"],
        "maxSeconds": MAX_SECONDS,
    }


def decode_image(b64):
    from PIL import Image

    return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGB")


def encode_png(img):
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return base64.b64encode(buf.getvalue()).decode()


def size_for(aspect, area, multiple):
    try:
        a, b = [float(x) for x in str(aspect).split(":")]
    except Exception:
        a, b = 1.0, 1.0
    w = (area * a / b) ** 0.5
    h = w * b / a
    return int(round(w / multiple) * multiple), int(round(h / multiple) * multiple)


def step_cb(job, total):
    def cb(pipe, i, t, kwargs):
        job["progress"] = min(0.98, 0.1 + 0.88 * (i + 1) / max(1, total))
        job["message"] = f"Step {i + 1}/{total}"
        return kwargs

    return cb


def gen(seed):
    if seed is None or seed == "":
        seed = int(time.time() * 1000) % 2**31
    return torch.Generator(device="cpu").manual_seed(int(seed)), int(seed)


# ---------------------------------------------------------------- tasks
REAL_NEG = "cartoon, painting, illustration, 3d render, cgi, deformed, distorted face, extra fingers, bad hands, blurry, lowres, watermark, text"


def run_image(job, req):
    from PIL import Image

    prompt = req.get("prompt", "")
    refs = req.get("images") or []
    aspect = req.get("aspectRatio") or "1:1"
    if FAKE:
        w, h = size_for(aspect, 512 * 512, 16)
        time.sleep(0.5)
        return {"mime": "image/png", "base64": encode_png(Image.new("RGB", (w, h), (40, 90, 160))), "seed": 0}
    g, seed = gen(req.get("seed"))
    area = {"1K": 1024 * 1024, "2K": 1536 * 1536, "4K": 2048 * 2048}.get(req.get("imageSize"), 1024 * 1024)
    if refs and EDIT_MODEL == "img2img":
        # SDXL image-to-image: restyles/changes the reference while keeping its layout.
        pipe = get_pipe("edit")
        src = decode_image(refs[0]["base64"])
        w, h = size_for(f"{src.width}:{src.height}", min(area, 1024 * 1024), 64)
        steps = int(req.get("steps") or 30)
        strength = float(req.get("strength") or 0.6)
        image = pipe(prompt=prompt, negative_prompt=req.get("negativePrompt") or REAL_NEG, image=src.resize((w, h)),
                     strength=strength, num_inference_steps=steps, guidance_scale=5.0, generator=g,
                     callback_on_step_end=step_cb(job, int(steps * strength))).images[0]
    elif refs:
        pipe = get_pipe("edit")
        imgs = [decode_image(r["base64"]) for r in refs[:3]]
        steps = int(req.get("steps") or 40)
        job["message"] = "Editing"
        kw = dict(prompt=prompt, negative_prompt=req.get("negativePrompt") or " ", true_cfg_scale=4.0,
                  num_inference_steps=steps, generator=g, callback_on_step_end=step_cb(job, steps))
        if aspect != "auto" and req.get("aspectRatio"):
            kw["width"], kw["height"] = size_for(aspect, 1024 * 1024, 16)
        image = pipe(image=imgs if len(imgs) > 1 or "Plus" in type(pipe).__name__ else imgs[0], **kw).images[0]
    else:
        pipe = get_pipe("t2i")
        m = IMAGE_MODEL.lower()
        if is_sdxl(IMAGE_MODEL):
            w, h = size_for(aspect, min(area, 1152 * 1152), 64)  # SDXL is trained around 1 MP
            steps = int(req.get("steps") or 30)
            kw = dict(negative_prompt=req.get("negativePrompt") or REAL_NEG, guidance_scale=5.0)
        else:
            w, h = size_for(aspect, area, 16)
            steps = int(req.get("steps") or (4 if "schnell" in m else 30))
            if "qwen" in m:
                kw = dict(negative_prompt=req.get("negativePrompt") or " ", true_cfg_scale=4.0)
            elif "schnell" in m:
                kw = dict(guidance_scale=0.0, max_sequence_length=256)
            else:
                kw = dict(guidance_scale=3.5)
        image = pipe(prompt=prompt, width=w, height=h, num_inference_steps=steps, generator=g,
                     callback_on_step_end=step_cb(job, steps), **kw).images[0]
    return {"mime": "image/png", "base64": encode_png(image), "seed": seed}


def run_video(job, req):
    from PIL import Image

    prompt = req.get("prompt", "")
    portrait = req.get("aspectRatio") == "9:16"
    hd = req.get("resolution") in ("720p", "1080p")
    first = decode_image(req["image"]["base64"]) if req.get("image") else None
    last = decode_image(req["lastFrame"]["base64"]) if req.get("lastFrame") else None
    if hd:
        model = VIDEO_MODEL_HD
        w, h = (704, 1280) if portrait else (1280, 704)
    else:
        model = VIDEO_I2V_SD if (first or last) else VIDEO_MODEL_SD
        w, h = (480, 832) if portrait else (832, 480)
    fps = video_fps(model)
    secs = min(MAX_SECONDS, float(req.get("durationSeconds") or 5))
    frames = max(17, int(round(secs * fps)))
    frames = (frames - 1) // 4 * 4 + 1  # Wan needs 4k+1 frames
    if FAKE:
        import numpy as np

        time.sleep(0.5)
        frames_list = [np.full((h // 4, w // 4, 3), (i * 7) % 255, dtype=np.uint8) for i in range(frames)]
    else:
        g, _ = gen(req.get("seed"))
        steps = int(req.get("steps") or VIDEO_STEPS)
        kw = dict(prompt=prompt, negative_prompt=req.get("negativePrompt") or "", height=h, width=w,
                  num_frames=frames, num_inference_steps=steps, guidance_scale=5.0, generator=g,
                  callback_on_step_end=step_cb(job, steps))
        if (first or last) and "vace" in model.lower():
            # VACE: give known frames, mask = white where the model should invent frames.
            gray = Image.new("RGB", (w, h), (128, 128, 128))
            video = [gray] * frames
            mask = [Image.new("L", (w, h), 255)] * frames
            if first:
                video[0], mask[0] = first.resize((w, h)), Image.new("L", (w, h), 0)
            if last:
                video[-1], mask[-1] = last.resize((w, h)), Image.new("L", (w, h), 0)
            out = get_pipe("vace", model)(video=video, mask=mask, **kw)
        elif first or last:
            if last:
                kw["last_image"] = last.resize((w, h))
            out = get_pipe("i2v", model)(image=(first or last).resize((w, h)), **kw)
        else:
            out = get_pipe("t2v", model)(**kw)
        frames_list = out.frames[0]
    from diffusers.utils import export_to_video

    job["message"] = "Encoding"
    path = os.path.join(tempfile.gettempdir(), f"studio_{job['id']}.mp4")
    export_to_video(frames_list, path, fps=fps)
    with open(path, "rb") as f:
        data = base64.b64encode(f.read()).decode()
    os.remove(path)
    return {"mime": "video/mp4", "base64": data, "frames": frames, "fps": fps, "width": w, "height": h}


def worker_loop():
    while True:
        jid, req = work_q.get()
        job = jobs[jid]
        job["status"] = "running"
        job["message"] = "Loading model (first run downloads it)" if not pipes else "Working"
        t0 = time.time()
        try:
            if req.get("kind") == "video":
                job["result"] = run_video(job, req)
            else:
                job["result"] = run_image(job, req)
            job["status"] = "done"
            job["progress"] = 1
            job["message"] = f"Done in {time.time() - t0:.0f}s"
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            job["status"] = "error"
            msg = str(e)
            if "out of memory" in msg.lower():
                msg += " - try 480p, a shorter clip, or OFFLOAD=sequential."
            job["error"] = msg
        finally:
            if device() == "cuda":
                torch.cuda.empty_cache()
        # forget results nobody fetched after an hour
        cutoff = time.time() - 3600
        for k in [k for k, v in jobs.items() if v["created"] < cutoff and v["status"] in ("done", "error")]:
            jobs.pop(k, None)


# ---------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _auth(self):
        if TOKEN and self.headers.get("Authorization", "") != f"Bearer {TOKEN}":
            self._send(401, {"error": "Bad or missing worker token"})
            return False
        return True

    def do_GET(self):
        if not self._auth():
            return
        if self.path == "/health":
            info = {"ok": True, "device": device(), "fake": FAKE, "queue": work_q.qsize(), "capabilities": capabilities(),
                    "models": {"image": IMAGE_MODEL, "edit": EDIT_MODEL, "video480": VIDEO_MODEL_SD,
                               "video480_i2v": VIDEO_I2V_SD, "video720": VIDEO_MODEL_HD}, "loaded": list(pipes)}
            if not FAKE and device() == "cuda":
                p = torch.cuda.get_device_properties(0)
                info["gpu"] = f"{p.name} ({p.total_memory / 2**30:.0f} GB)"
            return self._send(200, info)
        if self.path.startswith("/jobs/"):
            job = jobs.get(self.path[6:])
            if not job:
                return self._send(404, {"error": "job not found"})
            out = {k: v for k, v in job.items() if k != "result"}
            if job["status"] == "done":
                out["result"] = job["result"]
                jobs.pop(job["id"], None)  # result handed over, free memory
            return self._send(200, out)
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if not self._auth():
            return
        if self.path != "/jobs":
            return self._send(404, {"error": "not found"})
        n = int(self.headers.get("Content-Length") or 0)
        try:
            req = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return self._send(400, {"error": "invalid JSON"})
        jid = uuid.uuid4().hex[:12]
        jobs[jid] = {"id": jid, "kind": req.get("kind", "image"), "status": "queued", "progress": 0,
                     "message": f"Queued ({work_q.qsize()} ahead)", "error": None, "created": time.time()}
        work_q.put((jid, req))
        self._send(200, {"id": jid})


def main():
    global torch
    if not FAKE:
        import torch as _t

        torch = _t
        torch.backends.cuda.matmul.allow_tf32 = True
    log(f"Studio worker on http://{HOST}:{PORT}  profile={PROFILE}  device={device()}  offload={OFFLOAD}")
    log(f"models: image={IMAGE_MODEL}  edit={EDIT_MODEL}  video480={VIDEO_MODEL_SD} / {VIDEO_I2V_SD}  video720={VIDEO_MODEL_HD}")
    if not FAKE and device() != "cuda":
        log("WARNING: no NVIDIA GPU found - generation will be extremely slow on CPU.")
    threading.Thread(target=worker_loop, daemon=True).start()
    if os.environ.get("PRELOAD") == "t2i":
        get_pipe("t2i")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
