# Studio: AI video and image maker

A self-hosted web app. It has **three AI engines** you can switch between in Settings:

| Engine | Limits | Needs |
|---|---|---|
| **Local GPU** (default) | **None.** Generate as much as your GPU can, with no per-image cost | An NVIDIA GPU (your PC or a rented cloud GPU) running `worker/` |
| Google AI | Paid per image/video, with daily quotas | A Google AI Studio API key |
| Demo | None (placeholder output) | Nothing |

The editor, story builder and library always run locally and are never limited.

The app gives you:

- **Images like Nano Banana.** Create photoreal or stylized images and **edit** them with words ("make it night", "put this product on a marble table", "same person, now at the beach"). It runs on Google's Nano Banana models (`gemini-2.5-flash-image`, and Nano Banana Pro `gemini-3-pro-image-preview`). You can add up to 14 reference images to merge them or keep a character consistent.
- **Videos that look shot on a camera.** It uses Google **Veo 3.1**, which makes realistic footage with sound. Camera presets include handheld phone (live), vlog/selfie, live news, cinematic dolly, drone, action-cam POV, CCTV, tripod and 3D animation. You can animate a photo (start image), set the last frame (end image), or **continue a shot** from the last frame of a clip to build longer scenes.
- **Story maker.** You give one idea. Gemini writes a storyboard, Nano Banana draws each scene so the characters stay the same, Veo animates the scenes if you want, and the editor cuts a finished story with captions, transitions, title and music.
- **Editor (runs locally on ffmpeg).** You edit stories, reels and animations in 9:16, 16:9, 1:1 or 4:5:
  - Trim, speed (0.25×–4×), reverse, mute or keep the clip's sound
  - Moving stills: zoom in/out (Ken Burns), pans, and a **handheld** shake that makes a still photo look like live footage
  - Fill (crop) or Fit with a blurred background
  - 20+ transitions (fade, slide, wipe, circle, zoom, pixelize…)
  - Animated captions (fade, pop, slide, typewriter). **Arabic and other RTL text are shaped correctly.**
  - Color looks: cinematic, **live camera** (shake + grain), vintage film, VHS, B&W, vivid, warm, cool
  - **● REC** camera overlay or **LIVE** broadcast overlay with a running timecode
  - Opening title, background music with fade-out, MP4 export
- **Library.** Upload your own photos, videos and music, and keep everything you generate in one place.

## No GPU? Run everything free on Kaggle or Colab

Open **`notebooks/Studio_Free_GPU.ipynb`** on [Kaggle](https://www.kaggle.com/code) (*File → Import notebook*) or [Google Colab](https://colab.research.google.com) (*File → Upload notebook*):

1. Turn on the GPU. On Kaggle: *Settings → Accelerator → GPU T4 x2* and *Internet → On* (this needs a one-time phone verification). On Colab: *Runtime → Change runtime type → T4 GPU*.
2. Set a password in the first cell, then choose **Run all**.
3. Open the link it prints, then log in with your password and any username.

The notebook runs the whole app and the AI on the free GPU, then gives you a private link through a Cloudflare quick tunnel. Nothing needs to be installed on your computer. There is no API key and no per-image limit. The only limit is free GPU time: about 30 hours a week on Kaggle, and a few hours a day on Colab. Download your results before the session ends, or on Colab tick *Save to Google Drive*.

The free T4 GPU uses lighter models (`PROFILE=free`):

| | Model | Speed on a free T4 |
|---|---|---|
| Images | RealVisXL V5 (photoreal SDXL) | ~20–40 s |
| Edit with a reference | SDXL image-to-image: redraws the picture following your prompt, keeping the layout | ~20 s |
| Video 480p (text or photo → video) | Wan 2.1 1.3B / Wan 2.1 VACE 1.3B | ~5–15 min per 5 s |
| Video 720p | Wan 2.2 TI2V 5B (Kaggle only: needs ~25 GB RAM) | ~30–60 min per clip |

**About resolution:** 480p is what the free GPU makes quickly. The Editor still exports **1080p**, upscaling small clips with lanczos and sharpening. That makes them bigger and cleaner, but it can't add real detail. For faster or sharper 720p, use the 720p option on Kaggle, a rented GPU, or the Google engine.

Rebuild the notebook after changing the app: `python scripts/build_notebook.py`.

## Unlimited mode (Local GPU engine)

`worker/server.py` runs open-source models that you are allowed to use commercially (all Apache-2.0):

| Task | Default model | Swap via env |
|---|---|---|
| Text → image | `black-forest-labs/FLUX.1-schnell` (fast, 4 steps) | `IMAGE_MODEL=Qwen/Qwen-Image` (better text in images) |
| Image editing / reference images, like Nano Banana | `Qwen/Qwen-Image-Edit-2509` (1–3 input images) | `EDIT_MODEL` |
| Text → video, image → video, first+last frame | `Wan-AI/Wan2.2-TI2V-5B-Diffusers` (720p, 24 fps, up to ~10 s per clip) | `VIDEO_MODEL` |
| Story writing (optional) | Any [Ollama](https://ollama.com) model, e.g. `qwen2.5:7b` | `OLLAMA_URL`, `OLLAMA_MODEL` |

Without Ollama, stories use a built-in shot planner. Write your idea as several sentences and each sentence becomes a scene.

**Easiest: one command (Linux with an NVIDIA GPU and nvidia-container-toolkit)**
```bash
docker compose up --build          # open http://localhost:3000
```

**Or run the worker yourself**
```bash
cd worker
pip install -r requirements.txt    # install a CUDA build of PyTorch first if needed
python server.py                   # listens on :8188, downloads models on first use (~60 GB in total)
```
Then in Studio, open **Settings → Local GPU** and set the worker URL.

**Hardware guide**

| GPU VRAM | What works |
|---|---|
| 24 GB (RTX 3090/4090) | Images and video with `OFFLOAD=model` (default). For editing, use `OFFLOAD=sequential`, which is slower and needs 64 GB of system RAM |
| 48 GB+ (RTX 6000 Ada, L40S, A6000, A100/H100) | Everything at good speed. Set `OFFLOAD=none` on 80 GB cards for maximum speed |
| No GPU | Rent one by the hour on RunPod, Vast.ai, Lambda and similar. Run the worker there with `WORKER_TOKEN=some-secret`, then put its URL and token in Settings. You pay for GPU time only, with no per-image or per-video limits |

Rough speeds on an RTX 4090: a FLUX-schnell image takes a few seconds, an edit takes about 1 minute, and a 5 s 720p video takes about 5–10 minutes. `resolution: 480p` or shorter clips are much faster. Jobs queue up, so you can submit as many as you like.

Honest trade-offs compared with Google:
- Today's open models are very good, but Veo 3 and Nano Banana Pro are still ahead on photorealism and prompt accuracy.
- Wan video has **no generated sound**. Add music or your own audio in the Editor.

Worker settings: `OFFLOAD` (none/model/sequential), `ONE_MODEL_AT_A_TIME` (1 = swap models to save VRAM), `VIDEO_STEPS` (default 40; lower is faster), `MAX_FRAMES` (default 241 = 10 s), `PRELOAD=t2i,video_t2v` (load at startup), `WORKER_TOKEN`, `HF_TOKEN`. To test the plumbing without a GPU: `WORKER_FAKE=1 python server.py`.

## Run the Studio app

Requirements: Node 18+ and ffmpeg (with libass, which is the default on most Linux distributions and in Homebrew).

```bash
cp .env.example .env        # choose AI_ENGINE=local|google|demo (or change it later in Settings)
npm start                   # open http://localhost:3000
```

There are no npm dependencies to install.

- **Google engine:** get a key at <https://aistudio.google.com/apikey>. Veo and Nano Banana Pro need billing turned on, and usage is limited by Google's quotas.
- **Password:** set `STUDIO_PASSWORD` whenever Studio can be reached from the internet.
- **Just looking?** Run `npm run demo`. The AI steps return placeholder media, and the editor works for real.
- **Docker:** `docker build -t studio . && docker run -p 3000:3000 -e GEMINI_API_KEY=... -v studio-data:/data studio`

## Tips for real-camera results

- Pick the **Photoreal** style or a **camera preset**, then describe the moment the way a camera operator would: subject, action, place, light and lens.
- To turn a photo into footage, choose it as the **Start image** and use the **Handheld phone (live)** camera.
- For longer continuous shots, press **Continue shot** on a video. This uses its last frame as the start image for the next clip, and you join the clips in the Editor with a `cut` transition.
- For a still that looks like it was filmed, use the `handheld` animation with the **live** look and the **REC** overlay in the Editor.

## Project layout

```
server.js         HTTP server, jobs, library (no dependencies)
src/google.js     Google engine: Nano Banana images, Veo video, story planning
src/local.js      Local engine client + offline story planner
worker/           GPU worker (Python, diffusers): full and free model profiles
notebooks/        Free-GPU notebook for Kaggle/Colab (built by scripts/build_notebook.py)
src/presets.js    Photo styles and camera presets added to prompts
src/editor.js     ffmpeg editing engine (timeline → MP4)
src/mock.js       Placeholder generators for demo mode
public/           Web UI (vanilla JS)
test/             Engine tests: npm test
data/             Your media and library (created at runtime, git-ignored)
```

You can change model IDs in `.env` (`IMAGE_MODEL`, `IMAGE_MODEL_PRO`, `VIDEO_MODEL`, `VIDEO_MODEL_FAST`, `TEXT_MODEL`).
