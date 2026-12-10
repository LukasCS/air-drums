// The vision pipeline against pictures whose content is known: hand-made masks, and a scripted drummer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frame, score } from '../src/performer.ts';
import type { Beat } from '../src/performer.ts';
import { blobs, difference, Eye, H, Kit, KIT, merge, open3x3, toGrey, Tracker, W } from '../src/vision.ts';
import type { Hit } from '../src/vision.ts';

function square(mask: Uint8Array, left: number, top: number, size: number) {
  for (let y = top; y < top + size; y += 1) for (let x = left; x < left + size; x += 1) mask[y * W + x] = 1;
}

/** Runs the scripted drummer through the whole pipeline at a frame rate and returns what the kit heard. */
function watch(beats: Beat[], seconds: number, fps: number, noise = 0, tune: (eye: Eye) => void = () => {}): Hit[] {
  const eye = new Eye();
  tune(eye);
  const hits: Hit[] = [];
  for (let n = 0; n / fps < seconds; n += 1) hits.push(...eye.look(frame(n / fps, beats, noise, 7), n / fps).hits);
  return hits;
}

/** Pairs every scheduled beat with the hit on that pad closest in time. */
function compare(beats: Beat[], hits: Hit[], within: number) {
  const left = [...hits];
  const missed: Beat[] = [];
  const offsets: number[] = [];
  for (const beat of beats) {
    const i = left.findIndex((hit) => hit.pad === beat.pad && Math.abs(hit.time - beat.time) <= within);
    if (i === -1) missed.push(beat);
    else offsets.push(left.splice(i, 1)[0].time - beat.time);
  }
  return { missed, extra: left, offsets };
}

test('grey: the weights of red, green and blue', () => {
  const rgba = new Uint8ClampedArray(W * H * 4);
  rgba.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
  assert.deepEqual([...toGrey(rgba).slice(0, 4)], [76, 149, 28, 255]);
});

test('difference marks only pixels that changed by more than the threshold', () => {
  const a = new Uint8Array(W * H).fill(100);
  const b = a.slice();
  b[10] = 130; b[11] = 70; b[12] = 120; b[13] = 80;
  const mask = difference(b, a, 25);
  assert.deepEqual([...mask.slice(9, 15)], [0, 1, 1, 0, 0, 0]);
});

test('opening removes specks and keeps a real region', () => {
  const mask = new Uint8Array(W * H);
  square(mask, 40, 40, 10);
  mask[5 * W + 5] = 1; mask[80 * W + 100] = 1; mask[80 * W + 101] = 1;
  const clean = open3x3(mask);
  assert.equal(clean[5 * W + 5], 0);
  assert.equal(clean[80 * W + 100], 0);
  const found = blobs(clean, 1);
  assert.equal(found.length, 1);
  assert.equal(found[0].area, 100);
  assert.deepEqual([found[0].x, found[0].y], [44.5, 44.5]);
});

test('blobs: two regions, largest first, with centre, area and box; small ones dropped', () => {
  const mask = new Uint8Array(W * H);
  square(mask, 10, 20, 6);
  square(mask, 100, 60, 12);
  square(mask, 150, 5, 2);
  const found = blobs(mask, 10);
  assert.equal(found.length, 2);
  assert.deepEqual(found.map((b) => b.area), [144, 36]);
  assert.deepEqual([found[0].left, found[0].top, found[0].right, found[0].bottom], [100, 60, 111, 71]);
  assert.deepEqual([found[1].x, found[1].y], [12.5, 22.5]);
  const diagonal = new Uint8Array(W * H);
  for (let i = 0; i < 20; i += 1) diagonal[(30 + i) * W + 30 + i] = 1;
  assert.equal(blobs(diagonal, 1).length, 1, 'pixels that touch at a corner belong together');
});

test('merge joins the two pieces of one fast hand and leaves a far hand alone', () => {
  const mask = new Uint8Array(W * H);
  square(mask, 20, 20, 8);
  square(mask, 20, 34, 8); // 6 pixels below the first
  square(mask, 120, 20, 8);
  const joined = merge(blobs(mask, 1), 12);
  assert.equal(joined.length, 2);
  assert.equal(joined[0].area, 128);
  assert.deepEqual([joined[0].x, joined[0].y], [23.5, 30.5]);
});

test('the tracker keeps two hands apart and measures their speed', () => {
  const tracker = new Tracker();
  const blob = (x: number, y: number) => ({ x, y, area: 80, left: x - 4, right: x + 4, top: y - 4, bottom: y + 4 });
  for (let n = 0; n < 20; n += 1) tracker.update([blob(30 + n * 2, 60), blob(130, 20 + n * 3)], 1 / 30);
  const [a, b] = [...tracker.tracks].sort((p, q) => p.id - q.id);
  assert.deepEqual([a.id, b.id], [1, 2]);
  assert.ok(Math.abs(a.vx - 60) < 6 && Math.abs(a.vy) < 3, `left hand ${a.vx.toFixed(1)}, ${a.vy.toFixed(1)}`);
  assert.ok(Math.abs(b.vy - 90) < 9 && Math.abs(b.vx) < 3, `right hand ${b.vx.toFixed(1)}, ${b.vy.toFixed(1)}`);
  for (let n = 0; n < 14; n += 1) tracker.update([blob(70, 60)], 1 / 30);
  assert.deepEqual(tracker.tracks.map((t) => t.id), [1], 'a hand that makes no motion for 13 frames is dropped');
  tracker.update([blob(70, 60), blob(20, 100)], 1 / 30);
  tracker.update([blob(70, 60)], 1 / 30);
  tracker.update([blob(70, 60)], 1 / 30);
  tracker.update([blob(70, 60), blob(140, 30)], 1 / 30);
  assert.deepEqual(tracker.tracks.map((t) => t.id), [1, 4], 'a new mover far away takes the place of a track that went still');
});

test('the scripted drummer: every beat is heard once, on the right pad, close to its time', () => {
  const beats = score(2).filter((b) => b.time < 9.5);
  const hits = watch(beats, 10, 30);
  const { missed, extra, offsets } = compare(beats, hits, 0.09);
  assert.deepEqual(missed, []);
  assert.deepEqual(extra, []);
  assert.equal(hits.length, beats.length);
  const mean = offsets.reduce((a, b) => a + b, 0) / offsets.length;
  const worst = Math.max(...offsets.map(Math.abs));
  assert.ok(Math.abs(mean) < 0.04 && worst <= 0.09, `hits land ${(mean * 1000).toFixed(0)} ms from the beat on average, ${(worst * 1000).toFixed(0)} ms at worst`);
});

test('the same performance through a noisy camera, and at 20 and 60 frames a second', () => {
  const beats = score(1);
  for (const [fps, noise] of [[30, 14], [20, 0], [60, 0], [24, 10]] as const) {
    const { missed, extra } = compare(beats, watch(beats, 5.6, fps, noise), 0.11);
    assert.deepEqual(missed, [], `${fps} fps, noise ${noise}`);
    assert.deepEqual(extra, [], `${fps} fps, noise ${noise}`);
  }
});

test('a piece that breaks off a followed hand does not become a second hand', () => {
  const tracker = new Tracker();
  const blob = (x: number, y: number, area = 80) => ({ x, y, area, left: x - 4, right: x + 4, top: y - 4, bottom: y + 4 });
  for (let n = 0; n < 5; n += 1) tracker.update([blob(60 + n, 50), blob(20, 60 + n * 3)], 1 / 30);
  for (let n = 0; n < 3; n += 1) tracker.update([blob(65, 50)], 1 / 30); // the left hand holds still
  tracker.update([blob(58, 50, 36), blob(74, 49, 36)], 1 / 30); // the right hand shows up as two slivers
  assert.deepEqual(tracker.tracks.map((t) => t.id).sort(), [1, 2], 'the still hand keeps its place');
  tracker.update([blob(66, 50), blob(20, 78)], 1 / 30);
  const left = tracker.tracks.find((t) => t.id === 2)!;
  assert.equal(left.missed, 0, 'and is picked up again when it moves');
});

test('frames that do not come at even times: two loops, every beat once', () => {
  const beats = score(2);
  let state = 12345;
  const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (const fps of [20, 24, 30, 60, 90]) {
    const eye = new Eye();
    const hits: Hit[] = [];
    for (let n = 0; n / fps < 10.4; n += 1) {
      const t = (n + (random() - 0.5) * 0.2) / fps;
      hits.push(...eye.look(frame(t, beats, 10, 7), t).hits);
    }
    const { missed, extra } = compare(beats, hits, 0.11);
    assert.deepEqual(missed, [], `${fps} fps`);
    assert.deepEqual(extra, [], `${fps} fps`);
  }
});

test('noise alone plays nothing', () => {
  assert.deepEqual(watch([], 4, 30, 16), []);
});

test('a hand that drifts slowly across a pad is silent; a fast one is louder than a just-fast-enough one', () => {
  const snare = KIT.find((p) => p.id === 'snare')!;
  const cross = (speed: number) => { // picture heights per second, straight down through the snare
    const kit = new Kit();
    const tracker = new Tracker();
    const hits: Hit[] = [];
    const x = (snare.x + snare.w / 2) * W;
    for (let n = 0; n < 200; n += 1) {
      const y = 30 + (n / 60) * speed * H;
      if (y > H - 6) break;
      hits.push(...kit.strike(tracker.update([{ x, y, area: 80, left: x - 4, right: x + 4, top: y - 4, bottom: y + 4 }], 1 / 60), n / 60));
    }
    return hits;
  };
  assert.deepEqual(cross(0.4), []);
  const soft = cross(1.2);
  const hard = cross(4);
  assert.equal(soft.length, 1);
  assert.equal(hard.length, 1);
  assert.equal(soft[0].pad, 'snare');
  assert.ok(hard[0].loudness > soft[0].loudness + 0.3, `${soft[0].loudness.toFixed(2)} against ${hard[0].loudness.toFixed(2)}`);
});

test('the sensitivity setting decides which strikes count', () => {
  const beats = score(1);
  const deaf = watch(beats, 5.6, 30, 0, (eye) => { eye.kit.minSpeed = 8; });
  assert.deepEqual(deaf, []);
});
