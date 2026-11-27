// Video editing engine: turns a timeline (images + video clips) into a finished MP4.
// Supports story formats, Ken Burns / handheld animation of stills, trims, speed, reverse,
// transitions, animated captions (Arabic + Latin via libass), color looks, "live camera" look,
// REC/LIVE badges, title cards and background music.
import fs from 'node:fs/promises';
import path from 'node:path';
import { run, probe, fontFile, fq } from './ffmpeg.js';

const FPS = 30;

export const FORMATS = {
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
};

export const TRANSITIONS = [
  'cut', 'fade', 'fadeblack', 'fadewhite', 'dissolve', 'slideleft', 'slideright', 'slideup', 'slidedown',
  'wipeleft', 'wiperight', 'circleopen', 'circleclose', 'radial', 'smoothleft', 'smoothright', 'zoomin',
  'pixelize', 'hblur', 'distance', 'squeezeh', 'diagtl',
];

export const MOTIONS = ['none', 'zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'pan-up', 'pan-down', 'handheld'];

export const LOOKS = {
  none: () => '',
  cinematic: () => 'eq=contrast=1.1:saturation=0.88:brightness=-0.02,colorbalance=rs=-0.05:bs=0.07:rh=0.07:bh=-0.05,vignette=PI/5',
  live: (W, H) =>
    `scale=${Math.round(W * 1.05 / 2) * 2}:${Math.round(H * 1.05 / 2) * 2},` +
    `crop=${W}:${H}:x='(iw-ow)/2+sin(t*6.3)*${(W * 0.005).toFixed(1)}+sin(t*14.1)*${(W * 0.0025).toFixed(1)}':` +
    `y='(ih-oh)/2+cos(t*5.1)*${(H * 0.003).toFixed(1)}+sin(t*11.7)*${(H * 0.002).toFixed(1)}',` +
    'noise=alls=6:allf=t,eq=saturation=1.05:contrast=1.03,unsharp=3:3:0.3',
  vintage: () => 'curves=preset=vintage,noise=alls=12:allf=t,vignette=PI/4',
  vhs: () => 'rgbashift=rh=3:bh=-3,eq=saturation=1.25:contrast=1.1,noise=alls=14:allf=t,gblur=sigma=0.6',
  bw: () => 'hue=s=0,eq=contrast=1.18,noise=alls=6:allf=t,vignette=PI/5',
  vivid: () => 'eq=saturation=1.35:contrast=1.06',
  warm: () => 'colorbalance=rs=0.08:gs=0.02:bs=-0.08:rm=0.05:bm=-0.05',
  cool: () => 'colorbalance=rs=-0.06:gs=0.0:bs=0.1:rm=-0.03:bm=0.05',
};

export function dims(format, quality = '1080') {
  const [w, h] = FORMATS[format] || FORMATS['9:16'];
  const s = quality === '720' ? 720 / Math.min(w, h) : 1;
  return [Math.round(w * s / 2) * 2, Math.round(h * s / 2) * 2];
}

// ---------- captions (ASS subtitles, which shape Arabic/RTL text correctly) ----------

function assColor(hex = '#ffffff', alpha = 0) {
  const h = hex.replace('#', '').padEnd(6, 'f');
  const a = Math.round(alpha * 255).toString(16).padStart(2, '0');
  return `&H${a}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
}

function assTime(t) {
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = (t % 60).toFixed(2).padStart(5, '0');
  return `${h}:${String(m).padStart(2, '0')}:${s}`;
}

function assText(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/[{}]/g, '').replace(/\r?\n/g, '\\N');
}

/** Build an ASS file. items: [{text, start, end, position, size, color, box, anim}] */
export function buildAss(W, H, items) {
  const font = 'DejaVu Sans';
  let out = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n`;
  out += '[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n';
  const base = Math.min(W, H);
  items.forEach((it, i) => {
    const size = Math.round(base * ({ s: 0.045, m: 0.06, l: 0.085, xl: 0.12 }[it.size || 'm'] || 0.06));
    const align = { top: 8, center: 5, bottom: 2 }[it.position || 'bottom'] || 2;
    const box = it.box !== false;
    out += `Style: S${i},${font},${size},${assColor(it.color || '#ffffff')},&H000000FF,${assColor('#000000', box ? 0.45 : 0)},${assColor('#000000', 0.5)},1,0,0,0,100,100,0,0,${box ? 3 : 1},${box ? Math.round(size * 0.25) : Math.max(2, Math.round(size * 0.06))},${box ? 0 : 2},${align},${Math.round(W * 0.07)},${Math.round(W * 0.07)},${Math.round(H * (it.position === 'bottom' || !it.position ? 0.1 : 0.08))},1\n`;
  });
  out += '\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
  items.forEach((it, i) => {
    const dur = Math.max(0.2, it.end - it.start);
    const fadeMs = Math.min(400, Math.round(dur * 250));
    let tag = `\\fad(${fadeMs},${fadeMs})`;
    if (it.anim === 'pop') tag += '\\fscx40\\fscy40\\t(0,250,\\fscx112\\fscy112)\\t(250,400,\\fscx100\\fscy100)';
    if (it.anim === 'slide') {
      const align = it.position || 'bottom';
      const x = W / 2;
      const yEnd = align === 'top' ? H * 0.14 : align === 'center' ? H / 2 : H * 0.86;
      tag += `\\an5\\move(${x},${yEnd + H * 0.06},${x},${yEnd},0,450)`;
    }
    if (it.anim === 'typewriter') {
      const chars = [...String(it.text)];
      const per = Math.max(1, Math.round(Math.min(dur * 0.6, chars.length * 0.06) * 100 / chars.length));
      const body = chars.map((c) => `{\\k${per}}${assText(c)}`).join('');
      out += `Dialogue: 0,${assTime(it.start)},${assTime(it.end)},S${i},,0,0,0,,{\\fad(0,${fadeMs})\\2a&HFF&}${body}\n`;
      return;
    }
    out += `Dialogue: 0,${assTime(it.start)},${assTime(it.end)},S${i},,0,0,0,,{${tag}}${assText(it.text)}\n`;
  });
  return out;
}

// ---------- per-clip segment rendering ----------

function fitFilter(W, H, fit, sharpen = '') {
  // Produces exactly W x H from any input (high-quality lanczos scaling; optional sharpen for upscaled clips).
  const sc = (mode) => `scale=${W}:${H}:force_original_aspect_ratio=${mode}:flags=lanczos`;
  if (fit === 'contain') {
    return `split[fg0][bg0];[bg0]${sc('increase')},crop=${W}:${H},boxblur=20:2,eq=brightness=-0.08[bg];` +
      `[fg0]${sc('decrease')}${sharpen}[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`;
  }
  return `${sc('increase')},crop=${W}:${H}${sharpen}`;
}

function motionExpr(motion, N, W, H) {
  const p = `on/${Math.max(1, N - 1)}`;
  const cx = 'iw/2-(iw/zoom/2)';
  const cy = 'ih/2-(ih/zoom/2)';
  switch (motion) {
    case 'zoom-in': return { z: `1+0.22*${p}`, x: cx, y: cy };
    case 'zoom-out': return { z: `1.22-0.22*${p}`, x: cx, y: cy };
    case 'pan-left': return { z: '1.18', x: `(iw-iw/zoom)*(1-${p})`, y: cy };
    case 'pan-right': return { z: '1.18', x: `(iw-iw/zoom)*${p}`, y: cy };
    case 'pan-up': return { z: '1.18', x: cx, y: `(ih-ih/zoom)*(1-${p})` };
    case 'pan-down': return { z: '1.18', x: cx, y: `(ih-ih/zoom)*${p}` };
    case 'handheld':
      return {
        z: `1.08+0.02*sin(on/45)`,
        x: `${cx}+iw*(0.006*sin(on/11)+0.004*sin(on/5.3))`,
        y: `${cy}+ih*(0.005*cos(on/13)+0.003*sin(on/6.1))`,
      };
    default: return { z: '1', x: '0', y: '0' };
  }
}

async function renderSegment(clip, i, ctx) {
  const { W, H, work, keepClipAudio } = ctx;
  const out = path.join(work, `seg_${i}.mp4`);
  const args = ['-y'];
  let vf;
  let af;
  let dur;
  const fit = clip.fit || 'cover';

  if (clip.type === 'image') {
    dur = Math.max(0.5, Number(clip.duration) || 3);
    const N = Math.round(dur * FPS);
    const motion = clip.motion || 'none';
    args.push('-i', clip.file);
    if (motion === 'none') {
      args.push('-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=48000:cl=stereo');
      vf = `[0:v]${fitFilter(W, H, fit)},loop=loop=${N}:size=1:start=0,fps=${FPS},trim=duration=${dur},setsar=1,format=yuv420p[v]`;
    } else {
      // Upscale 2x before zoompan to avoid jitter, then animate.
      const m = motionExpr(motion, N, W, H);
      args.push('-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=48000:cl=stereo');
      vf = `[0:v]${fitFilter(W * 2, H * 2, fit)},setsar=1,zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=${N}:s=${W}x${H}:fps=${FPS},trim=duration=${dur},setsar=1,format=yuv420p[v]`;
    }
    af = '[1:a]anull[a]';
  } else {
    const info = await probe(clip.file);
    const start = Math.max(0, Number(clip.trimStart) || 0);
    const end = Math.min(info.duration || 1e9, Number(clip.trimEnd) || info.duration || 5);
    const speed = Math.min(4, Math.max(0.25, Number(clip.speed) || 1));
    const len = Math.max(0.3, end - start);
    dur = len / speed;
    args.push('-ss', String(start), '-t', String(len), '-i', clip.file);
    const rev = clip.reverse ? 'reverse,' : '';
    // Low-res clips (e.g. 480p AI video in a 1080p edit) get upscaled with lanczos + a light sharpen.
    const small = info.height && Math.min(info.width, info.height) < Math.min(W, H) * 0.75;
    const fitF = fitFilter(W, H, fit, small ? ',unsharp=5:5:0.7:5:5:0.0' : '');
    vf = `[0:v]${rev}setpts=(PTS-STARTPTS)/${speed},fps=${FPS}[vin];[vin]${fitF},trim=duration=${dur.toFixed(3)},setsar=1,format=yuv420p[v]`;
    if (info.hasAudio && keepClipAudio && clip.mute !== true) {
      let tempo = '';
      let s = speed;
      const parts = [];
      while (s > 2) { parts.push('atempo=2'); s /= 2; }
      while (s < 0.5) { parts.push('atempo=0.5'); s /= 0.5; }
      parts.push(`atempo=${s.toFixed(4)}`);
      tempo = parts.join(',');
      af = `[0:a]${clip.reverse ? 'areverse,' : ''}${tempo},aresample=48000,aformat=channel_layouts=stereo,volume=${Number(clip.volume ?? 1)},apad,atrim=duration=${dur.toFixed(3)}[a]`;
    } else {
      args.push('-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=48000:cl=stereo');
      af = '[1:a]anull[a]';
    }
  }

  // Animated caption burned into this clip.
  if (clip.caption && String(clip.caption).trim()) {
    const assFile = path.join(work, `cap_${i}.ass`);
    await fs.writeFile(assFile, buildAss(W, H, [{
      text: clip.caption, start: 0.15, end: dur - 0.1,
      position: clip.captionPosition, size: clip.captionSize, color: clip.captionColor,
      box: clip.captionBox !== false, anim: clip.captionAnim || 'fade',
    }]));
    vf = vf.replace(/\[v\]$/, `[vc];[vc]ass=${fq(assFile)}[v]`);
  }

  args.push('-filter_complex', `${vf};${af}`, '-map', '[v]', '-map', '[a]', '-t', dur.toFixed(3),
    '-r', String(FPS), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', out);
  await run(args);
  const real = await probe(out);
  return { file: out, dur: real.duration || dur };
}

// ---------- full project render ----------

/**
 * project = {
 *   format, quality, look, badge: 'none'|'rec'|'live', title, titleAnim,
 *   transitionDuration, keepClipAudio, music: filePath|null, musicVolume,
 *   clips: [{ type, file, duration, trimStart, trimEnd, speed, reverse, motion, fit,
 *             transition, caption, captionPosition, captionSize, captionColor, captionAnim }]
 * }
 */
export async function renderProject(project, outFile, work, onProgress = () => {}) {
  if (!project.clips?.length) throw new Error('Add at least one clip to the timeline.');
  await fs.mkdir(work, { recursive: true });
  const [W, H] = dims(project.format, project.quality);
  const ctx = { W, H, work, keepClipAudio: project.keepClipAudio !== false };

  const segs = [];
  for (let i = 0; i < project.clips.length; i++) {
    onProgress(0.05 + 0.55 * (i / project.clips.length), `Rendering clip ${i + 1}/${project.clips.length}`);
    segs.push(await renderSegment(project.clips[i], i, ctx));
  }

  // Assemble with transitions.
  const args = ['-y'];
  segs.forEach((s) => args.push('-i', s.file));
  // Normalise timebases so xfade and concat can be mixed freely.
  const parts = segs.map((_, i) => `[${i}:v]fps=${FPS},format=yuv420p,settb=AVTB[sv${i}]`);
  let vPrev = '[sv0]';
  let aPrev = '[0:a]';
  let L = segs[0].dur;
  const baseTd = Math.max(0.1, Math.min(2, Number(project.transitionDuration) || 0.6));
  for (let i = 1; i < segs.length; i++) {
    const tr = project.clips[i - 1].transition || project.defaultTransition || 'fade';
    const td = Math.min(baseTd, segs[i - 1].dur / 2, segs[i].dur / 2);
    const vo = `[v${i}]`;
    const ao = `[a${i}]`;
    if (tr === 'cut' || !TRANSITIONS.includes(tr)) {
      parts.push(`${vPrev}${aPrev}[sv${i}][${i}:a]concat=n=2:v=1:a=1[cv${i}]${ao}`);
      parts.push(`[cv${i}]settb=AVTB${vo}`);
      L += segs[i].dur;
    } else {
      parts.push(`${vPrev}[sv${i}]xfade=transition=${tr}:duration=${td.toFixed(3)}:offset=${(L - td).toFixed(3)}${vo}`);
      parts.push(`${aPrev}[${i}:a]acrossfade=d=${td.toFixed(3)}${ao}`);
      L += segs[i].dur - td;
    }
    vPrev = vo;
    aPrev = ao;
  }

  // Look + overlays.
  const post = [];
  const look = (LOOKS[project.look] || LOOKS.none)(W, H);
  if (look) post.push(look);
  const font = fontFile(true);
  if (project.badge === 'rec' || project.badge === 'live') {
    const fs1 = Math.round(Math.min(W, H) * 0.04);
    const pad = Math.round(Math.min(W, H) * 0.04);
    const ff = font ? `fontfile=${fq(font)}:` : '';
    if (project.badge === 'rec') {
      post.push(`drawbox=x=${pad}:y=${pad + fs1 * 0.15}:w=${Math.round(fs1 * 0.7)}:h=${Math.round(fs1 * 0.7)}:color=red@0.95:t=fill:enable='lt(mod(t,1),0.6)'`);
      post.push(`drawtext=${ff}text='REC':x=${pad + fs1}:y=${pad}:fontsize=${fs1}:fontcolor=white:shadowx=2:shadowy=2`);
      post.push(`drawtext=${ff}text='%{pts\\:hms}':x=w-tw-${pad}:y=${pad}:fontsize=${fs1}:fontcolor=white:shadowx=2:shadowy=2`);
    } else {
      post.push(`drawtext=${ff}text=' LIVE ':x=${pad}:y=${pad}:fontsize=${fs1}:fontcolor=white:box=1:boxcolor=red@0.95:boxborderw=${Math.round(fs1 * 0.3)}`);
      post.push(`drawtext=${ff}text='%{pts\\:hms}':x=${pad + fs1 * 4}:y=${pad}:fontsize=${Math.round(fs1 * 0.8)}:fontcolor=white:box=1:boxcolor=black@0.45:boxborderw=${Math.round(fs1 * 0.3)}`);
    }
  }
  if (project.title && String(project.title).trim()) {
    const assFile = path.join(work, 'title.ass');
    await fs.writeFile(assFile, buildAss(W, H, [{
      text: project.title, start: 0.2, end: Math.min(L - 0.1, Number(project.titleDuration) || 3),
      position: 'center', size: 'xl', box: false, anim: project.titleAnim || 'pop',
    }]));
    post.push(`ass=${fq(assFile)}`);
  }
  if (project.fadeInOut !== false) post.push(`fade=t=in:st=0:d=0.4,fade=t=out:st=${Math.max(0, L - 0.6).toFixed(3)}:d=0.6`);
  post.push('format=yuv420p');
  parts.push(`${vPrev}${post.join(',')}[vout]`);

  parts.push(`${aPrev}anull[aout]`);
  let aOut = '[aout]';
  if (project.music) {
    const mi = segs.length;
    args.push('-stream_loop', '-1', '-i', project.music);
    const vol = Math.max(0, Math.min(2, Number(project.musicVolume ?? 0.6)));
    parts.push(`[${mi}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${L.toFixed(3)},volume=${vol},afade=t=out:st=${Math.max(0, L - 2).toFixed(3)}:d=2[mus]`);
    parts.push(`[aout][mus]amix=inputs=2:duration=first:normalize=0[amix]`);
    aOut = '[amix]';
  }

  args.push('-filter_complex', parts.join(';'), '-map', '[vout]', '-map', aOut, '-t', L.toFixed(3),
    '-r', String(FPS), '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outFile);
  onProgress(0.62, 'Mixing transitions, look and music');
  await run(args, { onTime: (t) => onProgress(0.62 + 0.36 * Math.min(1, t / L), 'Encoding final video') });
  return { duration: L, width: W, height: H };
}

/** Grab a frame (seconds, or 'last') as PNG - used to continue a shot or edit a frame. */
export async function extractFrame(file, at, outPng) {
  if (at === 'last') {
    await run(['-y', '-sseof', '-0.1', '-i', file, '-update', '1', '-frames:v', '1', outPng]);
  } else {
    await run(['-y', '-ss', String(Number(at) || 0), '-i', file, '-frames:v', '1', outPng]);
  }
  return outPng;
}

export async function thumbnail(file, outJpg) {
  await run(['-y', '-ss', '0.5', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', outJpg]).catch(() =>
    run(['-y', '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', outJpg]));
  return outJpg;
}
