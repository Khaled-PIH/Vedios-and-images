# GPU worker: docker build -t studio-worker worker/ && docker run --gpus all -p 8188:8188 -v hf-cache:/root/.cache/huggingface studio-worker
FROM pytorch/pytorch:2.7.1-cuda12.8-cudnn9-runtime
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /worker
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY server.py .
ENV WORKER_PORT=8188 HF_HOME=/root/.cache/huggingface
EXPOSE 8188
CMD ["python", "server.py"]
