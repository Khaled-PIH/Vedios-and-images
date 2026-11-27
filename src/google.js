// Google AI (Gemini API) client: Nano Banana images, Veo videos, Gemini text.
// Uses the public REST API with an API key from Google AI Studio.

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const MODELS = {
  image: process.env.IMAGE_MODEL || 'gemini-2.5-flash-image',
  imagePro: process.env.IMAGE_MODEL_PRO || 'gemini-3-pro-image-preview',
  video: process.env.VIDEO_MODEL || 'veo-3.1-generate-preview',
  videoFast: process.env.VIDEO_MODEL_FAST || 'veo-3.1-fast-generate-preview',
  text: process.env.TEXT_MODEL || 'gemini-2.5-flash',
};

async function call(apiKey, url, body, method = 'POST') {
  const res = await fetch(url, {
    method,
    headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok) {
    const msg = json?.error?.message || text.slice(0, 500);
    const err = new Error(`Google API ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

/**
 * Generate or edit an image. `images` = [{mime, base64}] reference/edit inputs.
 * Returns [{mime, base64}] and optional text.
 */
export async function generateImage(apiKey, { prompt, images = [], aspectRatio, imageSize, model }) {
  const parts = [{ text: prompt }];
  for (const img of images) parts.push({ inline_data: { mime_type: img.mime, data: img.base64 } });
  const imageConfig = {};
  if (aspectRatio && aspectRatio !== 'auto') imageConfig.aspectRatio = aspectRatio;
  if (imageSize && model !== MODELS.image) imageConfig.imageSize = imageSize; // 1K/2K/4K: Pro models only
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      ...(Object.keys(imageConfig).length ? { imageConfig } : {}),
    },
  };
  const json = await call(apiKey, `${BASE}/models/${model}:generateContent`, body);
  const out = [];
  let text = '';
  for (const c of json.candidates || []) {
    for (const p of c.content?.parts || []) {
      const d = p.inlineData || p.inline_data;
      if (d?.data) out.push({ mime: d.mimeType || d.mime_type || 'image/png', base64: d.data });
      else if (p.text) text += p.text;
    }
  }
  if (!out.length) {
    const reason = json.promptFeedback?.blockReason || json.candidates?.[0]?.finishReason || 'no image returned';
    throw new Error(`The model did not return an image (${reason}). ${text}`.trim());
  }
  return { images: out, text };
}

/** Start a Veo job. Returns the operation name. */
export async function startVideo(apiKey, { prompt, negativePrompt, aspectRatio, resolution, durationSeconds, image, lastFrame, model }) {
  const instance = { prompt };
  const parameters = {};
  if (aspectRatio) parameters.aspectRatio = aspectRatio;
  if (resolution) parameters.resolution = resolution;
  if (durationSeconds) parameters.durationSeconds = Number(durationSeconds);
  if (negativePrompt) parameters.negativePrompt = negativePrompt;

  const url = `${BASE}/models/${model}:predictLongRunning`;
  // The image field has been documented in two shapes; try the Gemini-API shape first, then the Vertex shape.
  const shapes = [
    (img) => ({ inlineData: { mimeType: img.mime, data: img.base64 } }),
    (img) => ({ bytesBase64Encoded: img.base64, mimeType: img.mime }),
  ];
  let lastErr;
  for (const shape of image || lastFrame ? shapes : [null]) {
    const inst = { ...instance };
    if (image && shape) inst.image = shape(image);
    if (lastFrame && shape) inst.lastFrame = shape(lastFrame);
    try {
      const op = await call(apiKey, url, { instances: [inst], parameters });
      return op.name;
    } catch (e) {
      lastErr = e;
      if (e.status !== 400 || !shape) throw e;
    }
  }
  throw lastErr;
}

/** Poll a Veo operation. Returns {done, uri?, error?}. */
export async function pollVideo(apiKey, opName) {
  const op = await call(apiKey, `${BASE}/${opName}`, null, 'GET');
  if (!op.done) return { done: false };
  if (op.error) return { done: true, error: op.error.message || JSON.stringify(op.error) };
  const resp = op.response || {};
  const sample = resp.generateVideoResponse?.generatedSamples?.[0] || resp.generatedVideos?.[0] || resp.videos?.[0];
  const uri = sample?.video?.uri || sample?.uri;
  const b64 = sample?.video?.bytesBase64Encoded || sample?.bytesBase64Encoded;
  if (!uri && !b64) {
    const filtered = resp.generateVideoResponse?.raiMediaFilteredReasons?.join(' ');
    return { done: true, error: filtered || 'Video finished but no file was returned (it may have been filtered by safety rules).' };
  }
  return { done: true, uri, base64: b64 };
}

export async function downloadVideo(apiKey, uri) {
  const res = await fetch(uri, { headers: { 'x-goog-api-key': apiKey }, redirect: 'follow' });
  if (!res.ok) throw new Error(`Video download failed: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Ask Gemini to plan a story as JSON scenes. */
export async function planStory(apiKey, { idea, scenes, style, language }) {
  const prompt = `You are a film director and storyboard artist. Turn this idea into a short visual story of exactly ${scenes} scenes.
Idea: ${idea}
Visual style: ${style || 'photorealistic, shot on camera'}
Caption language: ${language || 'same language as the idea'}
Return JSON: {"title": string, "scenes": [{"prompt": string (detailed English visual description of one shot: subject, action, setting, lighting, camera angle; keep characters and outfits consistent across scenes), "caption": string (short on-screen caption, max 10 words), "motion": one of "zoom-in","zoom-out","pan-left","pan-right"}]}`;
  const json = await call(apiKey, `${BASE}/models/${MODELS.text}:generateContent`, {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.9 },
  });
  const text = json.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '{}';
  return JSON.parse(text);
}
