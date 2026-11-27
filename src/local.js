// Client for the self-hosted GPU worker (worker/server.py): unlimited, open-source models.

function headers(cfg) {
  const h = { 'Content-Type': 'application/json' };
  if (cfg.token) h.Authorization = `Bearer ${cfg.token}`;
  return h;
}

async function req(cfg, method, path, body) {
  let res;
  try {
    res = await fetch(cfg.url.replace(/\/+$/, '') + path, { method, headers: headers(cfg), body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    throw new Error(`Cannot reach the local AI worker at ${cfg.url} (${e.cause?.code || e.message}). Is worker/server.py running?`);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Local worker ${res.status}: ${json.error || 'error'}`);
  return json;
}

export const health = (cfg) => req(cfg, 'GET', '/health');

async function runJob(cfg, payload, onProgress = () => {}) {
  const { id } = await req(cfg, 'POST', '/jobs', payload);
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    const j = await req(cfg, 'GET', `/jobs/${id}`);
    onProgress(j.progress || 0, j.message);
    if (j.status === 'done') return j.result;
    if (j.status === 'error') throw new Error(j.error);
  }
}

export async function generateImage(cfg, { prompt, images = [], aspectRatio, imageSize, negativePrompt, seed }, onProgress) {
  const r = await runJob(cfg, { kind: 'image', prompt, images, aspectRatio, imageSize, negativePrompt, seed }, onProgress);
  return { images: [{ mime: r.mime, base64: r.base64 }], text: '' };
}

export async function generateVideo(cfg, { prompt, negativePrompt, aspectRatio, resolution, durationSeconds, image, lastFrame, seed }, onProgress) {
  const r = await runJob(cfg, { kind: 'video', prompt, negativePrompt, aspectRatio, resolution, durationSeconds, image, lastFrame, seed }, onProgress);
  return Buffer.from(r.base64, 'base64');
}

// ---------- story planning without any paid API ----------

const SHOTS = [
  ['Wide establishing shot', 'zoom-in'],
  ['Medium shot', 'pan-right'],
  ['Close-up on faces and emotion', 'zoom-in'],
  ['Detail close-up of hands and objects', 'pan-left'],
  ['Over-the-shoulder shot', 'zoom-out'],
  ['Low-angle dramatic shot', 'pan-up'],
  ['Candid moment, natural interaction', 'handheld'],
  ['Wide final shot, warm ending', 'zoom-out'],
];

/** Uses a local Ollama LLM if configured, otherwise a deterministic shot-list planner. */
export async function planStory({ idea, scenes, style, language, ollamaUrl, ollamaModel }) {
  if (ollamaUrl) {
    try {
      const prompt = `You are a film director. Turn this idea into a short visual story of exactly ${scenes} scenes.
Idea: ${idea}
Visual style: ${style || 'photorealistic'}
Caption language: ${language || 'same language as the idea'}
Return only JSON: {"title": string, "scenes": [{"prompt": string (detailed English description of one camera shot, same characters and outfits across scenes), "caption": string (max 10 words), "motion": "zoom-in"|"zoom-out"|"pan-left"|"pan-right"}]}`;
      const res = await fetch(`${ollamaUrl.replace(/\/+$/, '')}/api/generate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: ollamaModel || 'qwen2.5:7b', prompt, format: 'json', stream: false }),
      });
      const j = await res.json();
      const plan = JSON.parse(j.response);
      if (Array.isArray(plan.scenes) && plan.scenes.length) return plan;
    } catch (e) {
      console.warn('Ollama story planning failed, using built-in planner:', e.message);
    }
  }
  // Split the idea into beats if the user wrote several sentences, else use a classic shot progression.
  const beats = idea.split(/(?<=[.!?؟。])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const list = [];
  for (let i = 0; i < scenes; i++) {
    const [shot, motion] = SHOTS[i % SHOTS.length];
    const beat = beats.length >= scenes ? beats[i] : beats[Math.min(beats.length - 1, Math.floor((i * beats.length) / scenes))] || idea;
    list.push({
      prompt: `${shot}. ${beat}. Same main characters, outfits and location throughout the story. Moment ${i + 1} of ${scenes}.`,
      caption: beats.length >= scenes ? beat.slice(0, 60) : '',
      motion,
    });
  }
  return { title: '', scenes: list };
}
