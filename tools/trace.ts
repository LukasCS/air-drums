// Prints what the pipeline saw, frame by frame, in a time window.
//   node tools/trace.ts <fps> <noise> <jitter> <from> <to>
import { frame, handAt, score } from '../src/performer.ts';
import { Eye, H, W } from '../src/vision.ts';

const [fps, noise, jitter, from, to] = process.argv.slice(2).map(Number);
const beats = score(2);
let state = 12345;
const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
// The same jitter sequence as tools/debug_misses.ts: every earlier configuration there draws first.
const eye = new Eye();
const skip = Number(process.env.SKIP ?? 0);
for (let i = 0; i < skip; i += 1) random();
for (let n = 0; n / fps < 10.4; n += 1) {
  const t = (n + (random() - 0.5) * jitter) / fps;
  const seen = eye.look(frame(t, beats, noise, 7), t);
  if (t < from || t > to) continue;
  const truth = [0, 1].map((hand) => handAt(hand as 0 | 1, t, beats)).map((p) => `${(p.x * W).toFixed(0)},${(p.y * H).toFixed(0)}`).join(' ');
  console.log(`${t.toFixed(3)} true ${truth} | blobs ${seen.blobs.map((b) => `${b.x.toFixed(0)},${b.y.toFixed(0)}(${b.area})`).join(' ')} | tracks ${seen.tracks.map((k) => `#${k.id} ${k.x.toFixed(0)},${k.y.toFixed(0)} v${(Math.hypot(k.vx, k.vy) / H).toFixed(1)} m${k.missed} t${k.trust.toFixed(2)}`).join(' ')}${seen.hits.map((h) => ` HIT ${h.pad}`).join('')}`);
}
