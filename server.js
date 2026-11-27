// Studio: AI image + video creation and editing. Zero npm dependencies (Node 18+ and ffmpeg).
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Load .env if present (no dependency needed).
const ROOT = path.dirname(fileURLToPath(import.meta.url));
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }

const google = await import('./src/google.js');
const local = await import('./src/local.js');
const { IMAGE_STYLES, CAMERA_PRESETS, withStyle } = await import('./src/presets.js');
const editor = await import('./src/editor.js');
const mock = await import('./src/mock.js');
const { probe } = await import('./src/ffmpeg.js');

const PORT = Number(process.env.PORT) || 3000;
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const MEDIA = path.join(DATA, 'media');
const WORK = path.join(DATA, 'work');
const LIB_FILE = path.join(DATA, 'library.json');
const SETTINGS_FILE = path.join(DATA, 'settings.json');
await fsp.mkdir(MEDIA, { recursive: true });
await fsp.mkdir(WORK, { recursive: true });

// ---------- state ----------
let library = [];
try { library = JSON.parse(await fsp.readFile(LIB_FILE, 'utf8')); } catch { /* empty */ }
let settings = {};
try { settings = JSON.parse(await fsp.readFile(SETTINGS_FILE, 'utf8')); } catch { /* empty */ }
const saveLib = () => fsp.writeFile(LIB_FILE, JSON.stringify(library, null, 1));
const apiKey = () => process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || settings.apiKey || '';
// Engine: 'local' (your GPU, unlimited), 'google' (Nano Banana + Veo API) or 'demo' (placeholders).
const engine = () => (process.env.MOCK_AI === '1' ? 'demo' : settings.engine || process.env.AI_ENGINE || (process.env.LOCAL_WORKER_URL ? 'local' : apiKey() ? 'google' : 'demo'));
const mockMode = () => engine() === 'demo';
const useLocal = () => engine() === 'local';
const localCfg = () => ({ url: settings.workerUrl || process.env.LOCAL_WORKER_URL || 'http://localhost:8188', token: settings.workerToken || process.env.LOCAL_WORKER_TOKEN || '' });
async function localCaps() {
  try { return (await local.health(localCfg())).capabilities || {}; } catch { return {}; }
}
const ollama = () => ({ ollamaUrl: settings.ollamaUrl ?? process.env.OLLAMA_URL ?? '', ollamaModel: settings.ollamaModel || process.env.OLLAMA_MODEL || '' });
const jobs = new Map();

const id = () => crypto.randomBytes(6).toString('hex');
const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mp4': '.m4a', 'audio/aac': '.aac', 'audio/ogg': '.ogg' };
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const typeOf = (file) => { const m = MIME[path.extname(file).toLowerCase()] || ''; return m.split('/')[0]; };

async function addItem({ file, type, source, prompt = '', meta = {} }) {
  const item = { id: id(), type, file: path.basename(file), source, prompt, meta, createdAt: new Date().toISOString() };
  if (type === 'video') {
    try {
      const info = await probe(file);
      Object.assign(item.meta, { duration: info.duration, width: info.width, height: info.height, hasAudio: info.hasAudio });
      const thumb = file.replace(/\.[^.]+$/, '.thumb.jpg');
      await editor.thumbnail(file, thumb);
      item.thumb = path.basename(thumb);
    } catch { /* ignore */ }
  } else if (type === 'audio') {
    try { item.meta.duration = (await probe(file)).duration; } catch { /* ignore */ }
  }
  library.unshift(item);
  await saveLib();
  return item;
}

const findItem = (iid) => library.find((x) => x.id === iid);
const itemPath = (it) => path.join(MEDIA, it.file);
async function itemImage(iid) {
  const it = findItem(iid);
  if (!it) throw new Error(`Media ${iid} not found`);
  let file = itemPath(it);
  if (it.type === 'video') { // use last frame of a video as the image
    file = path.join(WORK, `${id()}.png`);
    await editor.extractFrame(itemPath(it), 'last', file);
  }
  const ext = path.extname(file).toLowerCase();
  return { mime: MIME[ext] || 'image/png', base64: (await fsp.readFile(file)).toString('base64') };
}

function newJob(kind, fn) {
  const job = { id: id(), kind, status: 'running', progress: 0, message: 'Starting…', result: null, error: null, createdAt: Date.now() };
  jobs.set(job.id, job);
  const update = (progress, message) => { job.progress = progress; if (message) job.message = message; };
  Promise.resolve().then(() => fn(update, job)).then((result) => {
    job.status = 'done'; job.progress = 1; job.message = 'Done'; job.result = result;
  }).catch((e) => {
    job.status = 'error'; job.error = e.message || String(e); console.error(`[job ${kind}]`, e);
  });
  return job;
}

function requireKey() {
  if (engine() === 'google' && !apiKey()) throw Object.assign(new Error('No Google AI API key. Open Settings and paste your key, or switch the engine to Local GPU (unlimited) or Demo.'), { status: 400 });
}

// ---------- generation ----------
async function genImages(body, update) {
  const { prompt, style = 'photoreal', aspectRatio = '1:1', imageSize, quality = 'fast', refs = [], count = 1 } = body;
  if (!prompt?.trim()) throw new Error('Write a prompt first.');
  const full = withStyle(prompt, refs.length && style === 'photoreal' ? 'none' : style, IMAGE_STYLES);
  const model = quality === 'pro' ? google.MODELS.imagePro : google.MODELS.image;
  const images = [];
  const maxRefs = useLocal() ? (await localCaps()).maxRefs || 3 : 14;
  for (const r of refs.slice(0, maxRefs)) images.push(await itemImage(r));
  const items = [];
  const n = Math.max(1, Math.min(16, Number(count) || 1));
  for (let i = 0; i < n; i++) {
    update(i / n, `Generating image ${i + 1}/${n}`);
    if (mockMode()) {
      const file = path.join(MEDIA, `${id()}.png`);
      await mock.mockImage(prompt, aspectRatio, file, WORK);
      items.push(await addItem({ file, type: 'image', source: refs.length ? 'edit (demo)' : 'image (demo)', prompt, meta: { style, aspectRatio } }));
      continue;
    }
    const res = useLocal()
      ? await local.generateImage(localCfg(), { prompt: full, images, aspectRatio, imageSize, negativePrompt: body.negativePrompt, seed: body.seed }, (p, m) => update((i + p) / n, `Image ${i + 1}/${n}: ${m || ''}`))
      : await google.generateImage(apiKey(), { prompt: full, images, aspectRatio, imageSize, model });
    for (const img of res.images) {
      const file = path.join(MEDIA, `${id()}${EXT[img.mime] || '.png'}`);
      await fsp.writeFile(file, Buffer.from(img.base64, 'base64'));
      items.push(await addItem({ file, type: 'image', source: `${refs.length ? 'edit' : 'image'}${useLocal() ? ' (local)' : ''}`, prompt, meta: { style, aspectRatio, model: useLocal() ? 'local' : model, refs, note: res.text?.slice(0, 300) } }));
    }
  }
  return { items };
}

async function genVideo({ prompt, camera = 'handheld', aspectRatio = '9:16', resolution = '720p', duration = 8, negativePrompt, startImage, endImage, speed = 'quality' }, update) {
  if (!prompt?.trim()) throw new Error('Write a prompt first.');
  const full = withStyle(prompt, camera, CAMERA_PRESETS);
  if (mockMode()) {
    update(0.3, 'Rendering demo clip');
    const file = path.join(MEDIA, `${id()}.mp4`);
    await mock.mockVideo(prompt, aspectRatio, Math.min(8, Number(duration) || 6), file, WORK);
    return { items: [await addItem({ file, type: 'video', source: 'video (demo)', prompt, meta: { camera, aspectRatio } })] };
  }
  const model = speed === 'fast' ? google.MODELS.videoFast : google.MODELS.video;
  const image = startImage ? await itemImage(startImage) : undefined;
  const lastFrame = endImage ? await itemImage(endImage) : undefined;
  if (useLocal()) {
    update(0.02, 'Sending to your GPU…');
    const buf = await local.generateVideo(localCfg(), {
      prompt: full, negativePrompt: negativePrompt || 'cartoon, CGI, distorted faces, extra fingers, watermark, text, blurry, static frame',
      aspectRatio, resolution: resolution === '1080p' ? '720p' : resolution, durationSeconds: duration, image, lastFrame,
    }, (p, m) => update(0.02 + 0.95 * p, `GPU: ${m || ''}`));
    const file = path.join(MEDIA, `${id()}.mp4`);
    await fsp.writeFile(file, buf);
    return { items: [await addItem({ file, type: 'video', source: `${image ? 'animate' : 'video'} (local)`, prompt, meta: { camera, aspectRatio, model: 'local', startImage } })] };
  }
  update(0.05, 'Sending to Veo…');
  duration = [4, 6, 8].reduce((a, b) => (Math.abs(b - duration) < Math.abs(a - duration) ? b : a), 8);
  if (resolution === '480p') resolution = '720p';
  const op = await google.startVideo(apiKey(), {
    prompt: full, negativePrompt: negativePrompt || 'cartoon, CGI look, distorted faces, extra fingers, watermark, text artifacts',
    aspectRatio, resolution, durationSeconds: duration, image, lastFrame, model,
  });
  const t0 = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 8000));
    const st = await google.pollVideo(apiKey(), op);
    const secs = Math.round((Date.now() - t0) / 1000);
    update(Math.min(0.9, 0.05 + secs / 240), `Veo is filming… ${secs}s (usually 1–4 min)`);
    if (!st.done) continue;
    if (st.error) throw new Error(st.error);
    const buf = st.base64 ? Buffer.from(st.base64, 'base64') : await google.downloadVideo(apiKey(), st.uri);
    const file = path.join(MEDIA, `${id()}.mp4`);
    await fsp.writeFile(file, buf);
    return { items: [await addItem({ file, type: 'video', source: image ? 'animate' : 'video', prompt, meta: { camera, aspectRatio, model, startImage } })] };
  }
}

async function genStory(body, update) {
  const { idea, scenes = 5, style = 'photoreal', format = '9:16', animate = false, language, look = 'cinematic', music, sceneSeconds = 3.5, transition = 'fade', title } = body;
  if (!idea?.trim()) throw new Error('Describe your story idea.');
  const n = Math.max(2, Math.min(40, Number(scenes) || 5));
  update(0.03, 'Writing the storyboard…');
  const plan = mockMode() ? mock.mockStory(idea, n)
    : useLocal() ? await local.planStory({ idea, scenes: n, style: IMAGE_STYLES[style]?.text, language, ...ollama() })
      : await google.planStory(apiKey(), { idea, scenes: n, style: IMAGE_STYLES[style]?.text, language });
  const list = (plan.scenes || []).slice(0, n);
  const clips = [];
  let prev = null;
  // Chain each scene from the previous one only when the engine can follow edit instructions
  // (img2img would just copy the previous composition).
  const chain = !useLocal() || (await localCaps()).editMode !== 'img2img';
  for (let i = 0; i < list.length; i++) {
    const sc = list[i];
    update(0.08 + 0.6 * (i / list.length), `Scene ${i + 1}/${list.length}: creating image`);
    const prompt = prev && !mockMode()
      ? `${sc.prompt}\n\nKeep the same characters, faces, outfits and overall look as the reference image (previous scene), but show the new shot described above.`
      : sc.prompt;
    const { items } = await genImages({ prompt, style, aspectRatio: format, refs: prev ? [prev] : [] }, () => {});
    let item = items[0];
    if (chain) prev = item.id;
    if (animate) {
      update(0.08 + 0.6 * ((i + 0.5) / list.length), `Scene ${i + 1}/${list.length}: filming with Veo`);
      const v = await genVideo({ prompt: sc.prompt, camera: 'cinematic', aspectRatio: format === '16:9' ? '16:9' : '9:16', startImage: item.id, duration: useLocal() ? Math.max(2, Number(sceneSeconds) + 1) : 4 }, () => {});
      item = v.items[0];
    }
    clips.push({ media: item.id, type: item.type, duration: Number(sceneSeconds), motion: sc.motion || 'zoom-in', transition, caption: sc.caption || '', captionAnim: 'slide' });
  }
  const project = { format, quality: '1080', look, badge: 'none', title: title ?? plan.title ?? '', titleAnim: 'pop', transitionDuration: 0.6, keepClipAudio: true, music: music || null, musicVolume: 0.6, clips };
  update(0.7, 'Editing the story…');
  const rendered = await doRender(project, (p, m) => update(0.7 + 0.3 * p, m));
  return { project, items: rendered.items, plan };
}

async function doRender(project, update) {
  const resolved = {
    ...project,
    music: project.music ? itemPath(findItem(project.music) || {}) : null,
    clips: project.clips.map((c) => {
      const it = findItem(c.media);
      if (!it) throw new Error(`Clip media ${c.media} is missing from the library`);
      return { ...c, type: it.type, file: itemPath(it) };
    }),
  };
  if (project.music && !findItem(project.music)) resolved.music = null;
  const work = path.join(WORK, id());
  const file = path.join(MEDIA, `${id()}.mp4`);
  try {
    const info = await editor.renderProject(resolved, file, work, update);
    const item = await addItem({ file, type: 'video', source: 'edit', prompt: project.title || 'Edited video', meta: { ...info, project } });
    return { items: [item] };
  } finally {
    fsp.rm(work, { recursive: true, force: true });
  }
}

// ---------- HTTP ----------
function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 5e6) throw new Error('Request too large'); chunks.push(c); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

async function serveFile(req, res, file) {
  let st;
  try { st = await fsp.stat(file); } catch { res.writeHead(404); return res.end('Not found'); }
  if (!st.isFile()) { res.writeHead(404); return res.end('Not found'); }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  if (new URL(req.url, 'http://x').searchParams.has('download')) headers['Content-Disposition'] = `attachment; filename="${path.basename(file)}"`;
  if (range && (range[1] || range[2])) {
    const start = range[1] ? +range[1] : st.size - +range[2];
    const end = range[1] && range[2] ? Math.min(+range[2], st.size - 1) : st.size - 1;
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  fs.createReadStream(file).pipe(res);
}

const routes = {
  'GET /api/config': async () => ({
    hasKey: !!apiKey(), keyFromEnv: !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY), demo: mockMode(),
    engine: engine(), workerUrl: localCfg().url, hasWorkerToken: !!localCfg().token, ollamaUrl: ollama().ollamaUrl,
    models: google.MODELS, imageStyles: Object.fromEntries(Object.entries(IMAGE_STYLES).map(([k, v]) => [k, v.label])),
    cameras: Object.fromEntries(Object.entries(CAMERA_PRESETS).map(([k, v]) => [k, v.label])),
    transitions: editor.TRANSITIONS, motions: editor.MOTIONS, looks: Object.keys(editor.LOOKS), formats: Object.keys(editor.FORMATS),
  }),
  'POST /api/settings': async (req) => {
    const b = await readJson(req);
    if (typeof b.apiKey === 'string') settings.apiKey = b.apiKey.trim();
    for (const k of ['engine', 'workerUrl', 'workerToken', 'ollamaUrl', 'ollamaModel']) if (typeof b[k] === 'string') settings[k] = b[k].trim();
    if (settings.engine && !['local', 'google', 'demo'].includes(settings.engine)) delete settings.engine;
    await fsp.writeFile(SETTINGS_FILE, JSON.stringify(settings), { mode: 0o600 });
    return { ok: true };
  },
  'GET /api/library': async () => library,
  'GET /api/engine/health': async () => {
    if (engine() !== 'local') return { engine: engine(), ok: engine() === 'demo' || !!apiKey() };
    try { return { engine: 'local', ...(await local.health(localCfg())) }; } catch (e) { return { engine: 'local', ok: false, error: e.message }; }
  },
  'POST /api/upload': async (req, url) => {
    const mime = (req.headers['content-type'] || '').split(';')[0];
    const name = url.searchParams.get('name') || 'upload';
    const ext = EXT[mime] || path.extname(name).toLowerCase();
    const type = typeOf(`x${ext}`);
    if (!['image', 'video', 'audio'].includes(type)) throw Object.assign(new Error(`Unsupported file type: ${mime || ext}`), { status: 400 });
    const file = path.join(MEDIA, `${id()}${ext}`);
    await new Promise((resolve, reject) => { const w = fs.createWriteStream(file); req.pipe(w); w.on('finish', resolve); w.on('error', reject); req.on('error', reject); });
    return addItem({ file, type, source: 'upload', prompt: name });
  },
  'POST /api/image': async (req) => { requireKey(); const b = await readJson(req); return newJob('image', (u) => genImages(b, u)); },
  'POST /api/video': async (req) => { requireKey(); const b = await readJson(req); return newJob('video', (u) => genVideo(b, u)); },
  'POST /api/story': async (req) => { requireKey(); const b = await readJson(req); return newJob('story', (u) => genStory(b, u)); },
  'POST /api/render': async (req) => { const b = await readJson(req); return newJob('render', (u) => doRender(b, u)); },
  'POST /api/frame': async (req) => {
    const { media, at = 'last' } = await readJson(req);
    const it = findItem(media);
    if (!it || it.type !== 'video') throw Object.assign(new Error('Pick a video'), { status: 400 });
    const file = path.join(MEDIA, `${id()}.png`);
    await editor.extractFrame(itemPath(it), at, file);
    return addItem({ file, type: 'image', source: 'frame', prompt: `Frame of: ${it.prompt}` });
  },
};

// Optional password (set STUDIO_PASSWORD) - important when Studio is reachable from the internet.
const PASSWORD = process.env.STUDIO_PASSWORD || '';
function authorized(req) {
  if (!PASSWORD) return true;
  const m = /^Basic\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!m) return false;
  const pass = Buffer.from(m[1], 'base64').toString('utf8').split(':').slice(1).join(':');
  const a = crypto.createHash('sha256').update(pass).digest();
  const b = crypto.createHash('sha256').update(PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

const server = http.createServer(async (req, res) => {
  if (!authorized(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Studio", charset="UTF-8"', 'Content-Type': 'text/plain' });
    return res.end('Password required (any username).');
  }
  const url = new URL(req.url, 'http://localhost');
  try {
    const key = `${req.method} ${url.pathname}`;
    if (routes[key]) return send(res, 200, await routes[key](req, url));
    let m;
    if (req.method === 'GET' && (m = /^\/api\/jobs\/(\w+)$/.exec(url.pathname))) {
      const j = jobs.get(m[1]);
      return j ? send(res, 200, j) : send(res, 404, { error: 'Job not found' });
    }
    if (req.method === 'DELETE' && (m = /^\/api\/library\/(\w+)$/.exec(url.pathname))) {
      const it = findItem(m[1]);
      if (it) {
        library = library.filter((x) => x !== it);
        await saveLib();
        await fsp.rm(itemPath(it), { force: true });
        if (it.thumb) await fsp.rm(path.join(MEDIA, it.thumb), { force: true });
      }
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
      const name = path.basename(decodeURIComponent(url.pathname.slice(7)));
      return serveFile(req, res, path.join(MEDIA, name));
    }
    if (req.method === 'GET') {
      const rel = url.pathname === '/' ? 'index.html' : path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\]|\.\.)+/, '');
      return serveFile(req, res, path.join(ROOT, 'public', rel));
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e);
    send(res, e.status || 500, { error: e.message || String(e) });
  }
});

server.listen(PORT, () => {
  console.log(`Studio running at http://localhost:${PORT}`);
  console.log({ local: `Engine: local GPU worker at ${localCfg().url} (unlimited)`, google: 'Engine: Google AI (Nano Banana + Veo)', demo: 'Engine: demo (placeholder AI output)' }[engine()]);
});
