// A drummer made of two discs. It plays a fixed beat, so the vision code can be tested against a
// performance whose hits are known in advance, and so the page has something to show without a camera.
import { H, KIT, W } from './vision.ts';

export interface Beat {
  /** Seconds from the start of the loop at which the hand is deepest in the pad. */
  time: number;
  hand: 0 | 1;
  pad: string;
}

export const STEP = 0.3; // seconds per step; 16 steps make one loop
export const LOOP = 16 * STEP;
const DOWN = 0.11; // seconds from hover to the pad
const UP = 0.14; // seconds back to hover
const HOVER_Y = 0.41; // the free corridor between the upper and the lower pads
export const HAND_RADIUS = 0.07; // of the picture height

// Left hand (0) keeps time on the hi-hat and reaches for the crash; right hand (1) plays kick, snare, tom and ride.
const PATTERN: [number, 0 | 1, string][] = [
  [0, 0, 'crash'], [0, 1, 'kick'], [2, 0, 'hat'], [3, 1, 'snare'], [4, 0, 'hat'], [5, 1, 'kick'], [6, 0, 'hat'], [7, 1, 'snare'],
  [8, 0, 'hat'], [9, 1, 'tom'], [10, 0, 'hat'], [11, 1, 'tom'], [12, 0, 'hat'], [13, 1, 'ride'], [14, 0, 'hat'],
];

/** Every hit of `loops` loops, in time order. The first hit is at 0.6 s so both hands are tracked before it. */
export function score(loops: number): Beat[] {
  const out: Beat[] = [];
  for (let loop = 0; loop < loops; loop += 1) {
    for (const [step, hand, pad] of PATTERN) out.push({ time: 0.6 + loop * LOOP + step * STEP, hand, pad });
  }
  return out.sort((a, b) => a.time - b.time);
}

interface Point { x: number; y: number }

function padPoints(id: string): { hover: Point; strike: Point } {
  const pad = KIT.find((p) => p.id === id)!;
  const cx = pad.x + pad.w / 2;
  const fromAbove = pad.y > HOVER_Y; // lower pads are struck downwards, upper pads upwards
  return { hover: { x: cx, y: HOVER_Y }, strike: { x: cx, y: fromAbove ? pad.y + pad.h * 0.45 : pad.y + pad.h * 0.55 } };
}

const mix = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Where one hand is at time t (parts of the picture, 0 to 1). */
export function handAt(hand: 0 | 1, t: number, beats: Beat[]): Point {
  const mine = beats.filter((b) => b.hand === hand);
  const home: Point = { x: hand === 0 ? 0.3 : 0.7, y: HOVER_Y };
  let before: Beat | null = null;
  let after: Beat | null = null;
  for (const beat of mine) {
    if (beat.time <= t) before = beat;
    else { after = beat; break; }
  }
  if (after && t >= after.time - DOWN) {
    const { hover, strike } = padPoints(after.pad);
    const k = (t - (after.time - DOWN)) / DOWN;
    return mix(hover, strike, k * k); // speeds up on the way in, like a stick
  }
  if (before && t <= before.time + UP) {
    const { hover, strike } = padPoints(before.pad);
    return mix(strike, hover, smooth((t - before.time) / UP));
  }
  const from = before ? padPoints(before.pad).hover : home;
  const to = after ? padPoints(after.pad).hover : home;
  const start = before ? before.time + UP : 0;
  const end = after ? after.time - DOWN : start + 0.4;
  return end > start ? mix(from, to, smooth(Math.min(1, Math.max(0, (t - start) / (end - start))))) : to;
}

// A small deterministic random source, so a test sees the same camera noise every time.
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One grey W x H frame of the performance at time t: a dim room, two striped hands,
 * and optionally the noise of a cheap camera (a little everywhere, a strong speck here and there).
 */
export function frame(t: number, beats: Beat[], noise = 0, seed = 1, out = new Uint8Array(W * H)): Uint8Array {
  const random = mulberry32(seed + Math.round(t * 1000));
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let value = 46 + ((x >> 4) + (y >> 4)) % 2 * 10; // a static checkered wall
      if (noise) {
        value += (random() - 0.5) * 2 * noise;
        if (random() < 0.004) value += 90; // hot pixels
      }
      out[y * W + x] = value < 0 ? 0 : value > 255 ? 255 : value;
    }
  }
  const r = HAND_RADIUS * H;
  for (const hand of [0, 1] as const) {
    const at = handAt(hand, t, beats);
    const cx = at.x * W;
    const cy = at.y * H;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y += 1) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x += 1) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) out[y * W + x] = (Math.floor(x - cx) + Math.floor(y - cy)) & 2 ? 215 : 150;
      }
    }
  }
  return out;
}
