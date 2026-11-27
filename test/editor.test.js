import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderProject, extractFrame } from '../src/editor.js';
import { mockImage, mockVideo } from '../src/mock.js';
import { probe } from '../src/ffmpeg.js';

test('renders a vertical story with every feature', { timeout: 600000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-'));
  const img1 = await mockImage('A street market at sunset', '16:9', path.join(dir, 'a.png'), dir);
  const img2 = await mockImage('Portrait', '9:16', path.join(dir, 'b.png'), dir);
  const vid = await mockVideo('Waves on the shore', '16:9', 4, path.join(dir, 'c.mp4'), dir);
  const music = path.join(dir, 'm.mp3');
  const { run } = await import('../src/ffmpeg.js');
  await run(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', music]);

  const out = path.join(dir, 'out.mp4');
  const info = await renderProject({
    format: '9:16', quality: '720', look: 'live', badge: 'rec', title: 'قصة قصيرة — Short story',
    transitionDuration: 0.5, music, musicVolume: 0.5,
    clips: [
      { type: 'image', file: img1, duration: 2, motion: 'zoom-in', fit: 'contain', transition: 'slideleft', caption: 'مرحبا بالعالم', captionAnim: 'slide' },
      { type: 'image', file: img2, duration: 2, motion: 'handheld', transition: 'cut', caption: 'Typewriter text', captionAnim: 'typewriter' },
      { type: 'video', file: vid, trimStart: 0.5, trimEnd: 3.5, speed: 1.5, transition: 'fade', caption: 'Pop!', captionAnim: 'pop' },
      { type: 'video', file: vid, trimStart: 0, trimEnd: 2, reverse: true, fit: 'contain' },
    ],
  }, out, path.join(dir, 'work'));

  const p = await probe(out);
  assert.equal(p.width, 720);
  assert.equal(p.height, 1280);
  assert.ok(p.hasAudio);
  // 2 + 2 + 2 + 2 seconds with two 0.5s crossfades and one cut = 7s
  assert.ok(Math.abs(p.duration - 7) < 0.25, `duration ${p.duration}`);
  assert.ok(Math.abs(info.duration - 7) < 0.25);

  const frame = await extractFrame(out, 'last', path.join(dir, 'last.png'));
  assert.ok((await fs.stat(frame)).size > 1000);
  await fs.rm(dir, { recursive: true, force: true });
});

for (const look of ['cinematic', 'vintage', 'vhs', 'bw', 'vivid', 'warm', 'cool']) {
  test(`look: ${look} + live badge`, { timeout: 120000 }, async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-'));
    const img = await mockImage('x', '1:1', path.join(dir, 'a.png'), dir);
    const out = path.join(dir, 'o.mp4');
    await renderProject({ format: '1:1', quality: '720', look, badge: 'live', clips: [{ type: 'image', file: img, duration: 1, motion: 'pan-right' }] }, out, path.join(dir, 'w'));
    const p = await probe(out);
    assert.equal(p.width, 720);
    await fs.rm(dir, { recursive: true, force: true });
  });
}
