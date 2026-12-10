// Writes the scripted drummer as a raw video file (YUV4MPEG2), one loop long, 320x240, 30 frames a second.
// Chrome can play such a file in place of a webcam, which lets a test run the real camera path
// of the page without any camera:
//
//   node tools/make_clip.ts out.y4m
//   chrome --use-fake-device-for-media-stream --use-fake-ui-for-media-stream --use-file-for-fake-video-capture=out.y4m
//
// The clip is flipped left to right, because the page mirrors what the camera gives it.
import { writeFileSync } from 'node:fs';
import { frame, LOOP, score } from '../src/performer.ts';
import { H, W } from '../src/vision.ts';

const out = process.argv[2];
if (!out) throw new Error('usage: node tools/make_clip.ts <file.y4m>');
const FPS = 30;
const SCALE = 2;
const beats = score(3);
const frames = Math.round(LOOP * FPS);
const width = W * SCALE;
const height = H * SCALE;
const head = Buffer.from(`YUV4MPEG2 W${width} H${height} F${FPS}:1 Ip A1:1 C420jpeg\n`);
const mark = Buffer.from('FRAME\n');
const size = width * height;
const file = Buffer.alloc(head.length + frames * (mark.length + size * 1.5), 128); // 128 = no colour
head.copy(file, 0);
let at = head.length;
const grey = new Uint8Array(W * H);
for (let n = 0; n < frames; n += 1) {
  // Start one loop in, so the last frame of the file leads into its first.
  frame(LOOP + n / FPS, beats, 6, 11, grey);
  mark.copy(file, at);
  at += mark.length;
  for (let y = 0; y < height; y += 1) {
    const row = (y >> 1) * W;
    for (let x = 0; x < width; x += 1) file[at + y * width + x] = grey[row + (W - 1 - (x >> 1))];
  }
  at += size * 1.5;
}
writeFileSync(out, file);
console.log(`${out}: ${frames} frames, ${(file.length / 1e6).toFixed(1)} MB`);
