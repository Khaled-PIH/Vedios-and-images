// Offline placeholder generators (MOCK_AI=1): lets you try the whole app and editor without an API key.
import fs from 'node:fs/promises';
import path from 'node:path';
import { run, fq } from './ffmpeg.js';
import { buildAss } from './editor.js';

const PALETTES = [
  ['0x1e3c72', '0x2a5298', '0xf7971e'], ['0x42275a', '0x734b6d', '0xff6e7f'],
  ['0x134e5e', '0x71b280', '0xf9d423'], ['0x232526', '0x414345', '0xe96443'],
];

function sizeFor(aspect) {
  const map = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1024, 1024], '4:5': [896, 1120], '3:4': [864, 1152], '4:3': [1152, 864] };
  return map[aspect] || [1024, 1024];
}

export async function mockImage(prompt, aspect, outFile, work) {
  const [w, h] = sizeFor(aspect);
  const pal = PALETTES[Math.floor(Math.random() * PALETTES.length)];
  const ass = path.join(work, `mock_${Date.now()}.ass`);
  await fs.writeFile(ass, buildAss(w, h, [{ text: `DEMO IMAGE\n${prompt.slice(0, 120)}`, start: 0, end: 5, position: 'center', size: 's', box: true }]));
  await run(['-y', '-f', 'lavfi', '-i', `gradients=s=${w}x${h}:c0=${pal[0]}:c1=${pal[1]}:c2=${pal[2]}:n=3:speed=0.02:d=1`,
    '-vf', `ass=${fq(ass)}`, '-frames:v', '1', outFile]);
  await fs.rm(ass, { force: true });
  return outFile;
}

export async function mockVideo(prompt, aspect, seconds, outFile, work) {
  const [w, h] = sizeFor(aspect);
  const pal = PALETTES[Math.floor(Math.random() * PALETTES.length)];
  const ass = path.join(work, `mockv_${Date.now()}.ass`);
  await fs.writeFile(ass, buildAss(w, h, [{ text: `DEMO VIDEO\n${prompt.slice(0, 120)}`, start: 0, end: seconds, position: 'center', size: 's', box: true, anim: 'pop' }]));
  await run(['-y', '-f', 'lavfi', '-i', `gradients=s=${w}x${h}:c0=${pal[0]}:c1=${pal[1]}:c2=${pal[2]}:n=3:speed=0.05:d=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=220:duration=${seconds}`,
    '-vf', `ass=${fq(ass)}`, '-af', 'volume=0.15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', outFile]);
  await fs.rm(ass, { force: true });
  return outFile;
}

export function mockStory(idea, scenes) {
  const motions = ['zoom-in', 'pan-right', 'zoom-out', 'pan-left'];
  return {
    title: idea.slice(0, 40),
    scenes: Array.from({ length: scenes }, (_, i) => ({
      prompt: `${idea} - scene ${i + 1}`,
      caption: `Scene ${i + 1}`,
      motion: motions[i % motions.length],
    })),
  };
}
