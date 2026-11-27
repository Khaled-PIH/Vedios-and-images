"""Builds notebooks/Studio_Free_GPU.ipynb - a self-contained notebook that runs Studio + the AI worker
on a free cloud GPU (Kaggle or Google Colab). Run after changing the app:  python scripts/build_notebook.py
"""
import base64
import io
import json
import os
import tarfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FILES = ["package.json", "server.js", "src", "public", "worker/server.py", "worker/requirements.txt"]


def bundle():
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for f in FILES:
            tar.add(os.path.join(ROOT, f), arcname=f, filter=lambda t: None if "__pycache__" in t.name else t)
    return base64.b64encode(buf.getvalue()).decode()


def md(text):
    return {"cell_type": "markdown", "metadata": {}, "source": text.strip("\n").splitlines(keepends=True)}


def code(text):
    return {"cell_type": "code", "metadata": {}, "execution_count": None, "outputs": [],
            "source": text.strip("\n").splitlines(keepends=True)}


cells = [
    md("""
# 🎬 Studio on a free GPU

Runs **Studio** (image + video creation and editing) and its AI engine on this notebook's **free GPU**:
no API key and no per-image limits. The only limit is the free GPU time Kaggle or Colab gives you.

**How to use**
1. **Kaggle (recommended):** *Settings → Accelerator → GPU T4 x2*, and *Settings → Internet → On*. Kaggle needs one phone verification for these.
   **Colab:** *Runtime → Change runtime type → T4 GPU*.
2. Set a password in the next cell. Then choose **Run all**.
3. After about 3–5 minutes, a **link** appears at the bottom. Open it, enter your password (any username) and start creating.
4. **Download everything you want to keep.** Files are deleted when the session ends (on Colab you can save to Google Drive instead).

| | Kaggle | Colab (free) |
|---|---|---|
| Free GPU time | ~30 h / week | a few hours / day (varies) |
| Images | ✅ | ✅ |
| Video 480p | ✅ ~5–15 min per 5 s clip | ⚠️ may run out of memory (12 GB RAM) |
| Video 720p | ✅ slow (~30–60 min per clip) | ❌ not enough memory |

The first image or video takes longer, because the models download first (images ~7 GB, video ~20 GB).
"""),
    code("""
#@title ⚙️ Settings
PASSWORD = "change-me"        #@param {type:"string"}
SAVE_TO_GOOGLE_DRIVE = False  #@param {type:"boolean"}
PROFILE = "free"              # "free" fits a 16 GB T4. Use "full" on a 40 GB+ GPU (A100) for FLUX + Qwen-Image-Edit
assert PASSWORD and PASSWORD != "change-me", "Please choose your own password above."
"""),
    code("""
#@title 1 · Check the GPU and install (≈2–3 min)
import os, subprocess, sys, shutil
gpu = subprocess.run("nvidia-smi --query-gpu=name,memory.total --format=csv,noheader", shell=True, capture_output=True, text=True).stdout.strip()
print("GPU:", gpu or "NONE - turn on a GPU accelerator first!")
ram = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30
print(f"System RAM: {ram:.0f} GB" + ("  (video may run out of memory; Kaggle has more)" if ram < 20 else ""))
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-U", "diffusers>=0.35", "transformers>=4.51", "accelerate",
                "sentencepiece", "protobuf", "ftfy", "imageio", "imageio-ffmpeg"], check=True)
if not shutil.which("ffmpeg"):
    subprocess.run("apt-get -qq update && apt-get -qq install -y ffmpeg fonts-dejavu-core", shell=True, check=True)
def node_ok():
    try:
        return int(subprocess.run(["node", "-v"], capture_output=True, text=True).stdout.strip()[1:].split(".")[0]) >= 18
    except Exception:
        return False
if not node_ok():
    subprocess.run("curl -fsSL https://nodejs.org/dist/v22.11.0/node-v22.11.0-linux-x64.tar.xz | tar -xJ -C /opt", shell=True, check=True)
    os.environ["PATH"] = "/opt/node-v22.11.0-linux-x64/bin:" + os.environ["PATH"]
if not os.path.exists("/opt/cloudflared"):
    subprocess.run("curl -fsSL -o /opt/cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 && chmod +x /opt/cloudflared", shell=True, check=True)
print("node", subprocess.run(["node", "-v"], capture_output=True, text=True).stdout.strip(), "· ready")
"""),
    code("""
#@title 2 · Unpack the Studio app
import base64, io, tarfile
APP = "/opt/studio"
BUNDLE = "__BUNDLE__"
os.makedirs(APP, exist_ok=True)
tarfile.open(fileobj=io.BytesIO(base64.b64decode(BUNDLE)), mode="r:gz").extractall(APP)
print(sorted(os.listdir(APP)))
"""),
    code("""
#@title 3 · Start Studio and get your link
import re, secrets, time
DATA = "/kaggle/working/studio-data" if os.path.exists("/kaggle/working") else "/content/studio-data"
if SAVE_TO_GOOGLE_DRIVE:
    from google.colab import drive
    drive.mount("/content/drive")
    DATA = "/content/drive/MyDrive/Studio"
os.makedirs(DATA, exist_ok=True)
token = secrets.token_hex(16)
env = dict(os.environ, PROFILE=PROFILE, WORKER_TOKEN=token, WORKER_HOST="127.0.0.1", WORKER_PORT="8188",
           PYTORCH_CUDA_ALLOC_CONF="expandable_segments:True")
for p in ("worker", "studio", "tunnel"):
    subprocess.run(f"pkill -f studio-{p}-marker", shell=True)
worker = subprocess.Popen([sys.executable, f"{APP}/worker/server.py", "studio-worker-marker"], env=env,
                          stdout=open("/tmp/worker.log", "w"), stderr=subprocess.STDOUT)
studio = subprocess.Popen(["node", f"{APP}/server.js", "studio-studio-marker"], cwd=APP,
                          env=dict(os.environ, AI_ENGINE="local", LOCAL_WORKER_URL="http://127.0.0.1:8188", LOCAL_WORKER_TOKEN=token,
                                   STUDIO_PASSWORD=PASSWORD, DATA_DIR=DATA, PORT="3000"),
                          stdout=open("/tmp/studio.log", "w"), stderr=subprocess.STDOUT)
tunnel = subprocess.Popen(["/opt/cloudflared", "tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:3000"],
                          stdout=open("/tmp/tunnel.log", "w"), stderr=subprocess.STDOUT)
url = None
for _ in range(60):
    time.sleep(2)
    m = re.search(r"https://[a-z0-9-]+\\.trycloudflare\\.com", open("/tmp/tunnel.log").read())
    if m:
        url = m.group(0)
        break
print(open("/tmp/studio.log").read())
if url:
    from IPython.display import HTML, display
    display(HTML(f'<h2>✅ Studio is ready: <a href="{url}" target="_blank">{url}</a></h2>'
                 f'<p>Password: the one you set above (any username). Keep this notebook running while you work.</p>'))
else:
    print("Tunnel did not start. Log:\\n", open("/tmp/tunnel.log").read()[-2000:])
"""),
    code("""
#@title 4 · (Optional) Watch the AI worker log - progress, model downloads, errors
import time
from IPython.display import clear_output
try:
    while True:
        clear_output(wait=True)
        print("".join(open("/tmp/worker.log").readlines()[-25:]))
        time.sleep(5)
except KeyboardInterrupt:
    pass
"""),
]

nb = {
    "cells": cells,
    "metadata": {"accelerator": "GPU", "colab": {"gpuType": "T4", "provenance": []},
                 "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
                 "language_info": {"name": "python"}},
    "nbformat": 4, "nbformat_minor": 0,
}
src = json.dumps(nb, indent=1, ensure_ascii=False).replace("__BUNDLE__", bundle())
os.makedirs(os.path.join(ROOT, "notebooks"), exist_ok=True)
out = os.path.join(ROOT, "notebooks", "Studio_Free_GPU.ipynb")
open(out, "w").write(src)
print("wrote", out, f"{len(src) // 1024} KB")
