"""
Studio local AI worker - unlimited image & video generation on your own GPU.

Open-source models (no API, no quotas, no per-image cost):
  * Text-to-image : FLUX.1-schnell (Apache-2.0)            IMAGE_MODEL
                    or Qwen/Qwen-Image (Apache-2.0)
  * Image editing : Qwen-Image-Edit-2509 (Apache-2.0)      EDIT_MODEL
                    multi-image editing like Nano Banana (1-3 reference images)
  * Video         : Wan2.2-TI2V-5B (Apache-2.0)            VIDEO_MODEL
                    text-to-video and image-to-video, 720p 24fps

Run:  pip install -r requirements.txt && python server.py
API:  GET /health  ·  POST /jobs {kind:"image"|"video", ...}  ·  GET /jobs/<id>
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
IMAGE_MODEL = os.environ.get("IMAGE_MODEL", "black-forest-labs/FLUX.1-schnell")
EDIT_MODEL = os.environ.get("EDIT_MODEL", "Qwen/Qwen-Image-Edit-2509")
VIDEO_MODEL = os.environ.get("VIDEO_MODEL", "Wan-AI/Wan2.2-TI2V-5B-Diffusers")
# OFFLOAD: "none" (fastest, needs lots of VRAM), "model" (moderate VRAM), "sequential" (lowest VRAM, slow)
OFFLOAD = os.environ.get("OFFLOAD", "model")
# Keep only one pipeline in GPU memory at a time (recommended below 48 GB VRAM).
ONE_AT_A_TIME = os.environ.get("ONE_MODEL_AT_A_TIME", "1") == "1"
VIDEO_STEPS = int(os.environ.get("VIDEO_STEPS", "40"))
VIDEO_FPS = 24
MAX_FRAMES = int(os.environ.get("MAX_FRAMES", "241"))  # ~10 s at 24 fps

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
    return torch.bfloat16 if device() == "cuda" else torch.float32


def place(pipe):
    dev = device()
    if dev == "cuda" and OFFLOAD == "model":
        pipe.enable_model_cpu_offload()
    elif dev == "cuda" and OFFLOAD == "sequential":
        pipe.enable_sequential_cpu_offload()
    else:
        pipe.to(dev)
    return pipe


def free_others(keep):
    if not ONE_AT_A_TIME:
        return
    for k in list(pipes):
        if k != keep:
            log("unloading", k)
            del pipes[k]
    gc.collect()
    if device() == "cuda":
        torch.cuda.empty_cache()


def get_pipe(kind):
    """kind: t2i | edit | video_t2v | video_i2v"""
    if kind in pipes:
        return pipes[kind]
    free_others(kind)
    import diffusers as D

    log("loading", kind)
    if kind == "t2i":
        cls = D.QwenImagePipeline if "qwen" in IMAGE_MODEL.lower() else D.FluxPipeline if "flux.1" in IMAGE_MODEL.lower() else D.DiffusionPipeline
        p = place(cls.from_pretrained(IMAGE_MODEL, torch_dtype=dtype()))
    elif kind == "edit":
        if "2509" in EDIT_MODEL or "plus" in EDIT_MODEL.lower():
            cls = D.QwenImageEditPlusPipeline
        elif "qwen" in EDIT_MODEL.lower():
            cls = D.QwenImageEditPipeline
        else:
            cls = D.DiffusionPipeline
        p = place(cls.from_pretrained(EDIT_MODEL, torch_dtype=dtype()))
    elif kind == "video_t2v":
        vae = D.AutoencoderKLWan.from_pretrained(VIDEO_MODEL, subfolder="vae", torch_dtype=torch.float32)
        p = place(D.WanPipeline.from_pretrained(VIDEO_MODEL, vae=vae, torch_dtype=dtype()))
    elif kind == "video_i2v":
        vae = D.AutoencoderKLWan.from_pretrained(VIDEO_MODEL, subfolder="vae", torch_dtype=torch.float32)
        p = place(D.WanImageToVideoPipeline.from_pretrained(VIDEO_MODEL, vae=vae, torch_dtype=dtype()))
    else:
        raise ValueError(kind)
    pipes[kind] = p
    log("loaded", kind)
    return p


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
def run_image(job, req):
    prompt = req.get("prompt", "")
    refs = req.get("images") or []
    aspect = req.get("aspectRatio") or "1:1"
    if FAKE:
        from PIL import Image

        w, h = size_for(aspect, 512 * 512, 16)
        time.sleep(0.5)
        return {"mime": "image/png", "base64": encode_png(Image.new("RGB", (w, h), (40, 90, 160))), "seed": 0}
    g, seed = gen(req.get("seed"))
    if refs:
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
        is_schnell = "schnell" in IMAGE_MODEL.lower()
        steps = int(req.get("steps") or (4 if is_schnell else 30))
        area = {"1K": 1024 * 1024, "2K": 1536 * 1536, "4K": 2048 * 2048}.get(req.get("imageSize"), 1024 * 1024)
        w, h = size_for(aspect, area, 16)
        kw = dict(prompt=prompt, width=w, height=h, num_inference_steps=steps, generator=g,
                  callback_on_step_end=step_cb(job, steps))
        if "qwen" in IMAGE_MODEL.lower():
            kw.update(negative_prompt=req.get("negativePrompt") or " ", true_cfg_scale=4.0)
        elif is_schnell:
            kw.update(guidance_scale=0.0, max_sequence_length=256)
        else:
            kw.update(guidance_scale=3.5)
        image = pipe(**kw).images[0]
    return {"mime": "image/png", "base64": encode_png(image), "seed": seed}


def run_video(job, req):
    prompt = req.get("prompt", "")
    portrait = req.get("aspectRatio") == "9:16"
    w, h = (704, 1280) if portrait else (1280, 704)
    if req.get("resolution") == "480p":
        w, h = (480, 832) if portrait else (832, 480)
    secs = float(req.get("durationSeconds") or 5)
    frames = min(MAX_FRAMES, max(17, int(round(secs * VIDEO_FPS))))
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
        if req.get("image"):
            pipe = get_pipe("video_i2v")
            img = decode_image(req["image"]["base64"]).resize((w, h))
            if req.get("lastFrame"):
                kw["last_image"] = decode_image(req["lastFrame"]["base64"]).resize((w, h))
            out = pipe(image=img, **kw)
        else:
            pipe = get_pipe("video_t2v")
            out = pipe(**kw)
        frames_list = out.frames[0]
    from diffusers.utils import export_to_video

    job["message"] = "Encoding"
    path = os.path.join(tempfile.gettempdir(), f"studio_{job['id']}.mp4")
    export_to_video(frames_list, path, fps=VIDEO_FPS)
    with open(path, "rb") as f:
        data = base64.b64encode(f.read()).decode()
    os.remove(path)
    return {"mime": "video/mp4", "base64": data, "frames": frames, "fps": VIDEO_FPS}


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
                msg += " - try OFFLOAD=sequential, a smaller resolution (480p) or a shorter clip."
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
            info = {"ok": True, "device": device(), "fake": FAKE, "queue": work_q.qsize(),
                    "models": {"image": IMAGE_MODEL, "edit": EDIT_MODEL, "video": VIDEO_MODEL}, "loaded": list(pipes)}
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
    log(f"Studio worker on http://{HOST}:{PORT}  device={device()}  offload={OFFLOAD}")
    log(f"models: image={IMAGE_MODEL}  edit={EDIT_MODEL}  video={VIDEO_MODEL}")
    if not FAKE and device() != "cuda":
        log("WARNING: no NVIDIA GPU found - generation will be extremely slow on CPU.")
    threading.Thread(target=worker_loop, daemon=True).start()
    for k in [x for x in os.environ.get("PRELOAD", "").split(",") if x]:
        get_pipe(k)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
