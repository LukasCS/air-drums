// Prints, per frame rate and noise level, which scheduled beats the pipeline did not hear and what it heard too much.
// Frame times get a random jitter, like a real display.
//   node tools/debug_misses.ts
import { frame, score } from '../src/performer.ts';
import { Eye } from '../src/vision.ts';

const beats = score(2);
let state = 12345;
const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
for (const [fps, noise, jitter] of [[15, 0, 0], [20, 10, 0.2], [24, 10, 0.2], [30, 14, 0.2], [60, 14, 0.2], [90, 8, 0.3], [120, 8, 0.3], [144, 8, 0.3], [240, 8, 0.3]]) {
  const eye = new Eye();
  const hits = [];
  for (let n = 0; n / fps < 10.4; n += 1) {
    const t = (n + (random() - 0.5) * jitter) / fps;
    hits.push(...eye.look(frame(t, beats, noise, 7), t).hits);
  }
  const left = [...hits];
  const missed = beats.filter((b) => {
    const i = left.findIndex((h) => h.pad === b.pad && Math.abs(h.time - b.time) <= 0.11);
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
  console.log(`${fps} fps noise ${noise}: ${hits.length} hits of ${beats.length}; missed ${missed.map((b) => `${b.pad}@${b.time.toFixed(1)}`).join(' ') || 'none'}; extra ${left.map((h) => `${h.pad}@${h.time.toFixed(2)}`).join(' ') || 'none'}`);
}
