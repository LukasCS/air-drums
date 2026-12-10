// The vision pipeline, from pixels to drum hits. No library: every step is a plain loop over a small grey image.
//
//   camera frame -> grey 160x120 -> difference to the frame before -> threshold -> clean-up
//   -> connected blobs -> up to two tracked hands -> a hit when a hand enters a pad fast enough
//
// Everything here is pure (arrays in, values out), so it runs the same in a browser and in a test.

export const W = 160;
export const H = 120;

/** Luma (ITU-R BT.601) of an RGBA image that is already W x H. */
export function toGrey(rgba: Uint8ClampedArray | Uint8Array, out = new Uint8Array(W * H)): Uint8Array {
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
    out[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  }
  return out;
}

/** 1 where two grey frames differ by more than `threshold`, 0 elsewhere. */
export function difference(now: Uint8Array, before: Uint8Array, threshold: number, out = new Uint8Array(W * H)): Uint8Array {
  for (let i = 0; i < out.length; i += 1) {
    const d = now[i] - before[i];
    out[i] = d > threshold || d < -threshold ? 1 : 0;
  }
  return out;
}

/**
 * Morphological opening with a 3x3 square: erode, then dilate.
 * A lone noisy pixel dies in the erosion; a real moving region survives and gets its size back.
 */
export function open3x3(mask: Uint8Array, scratch = new Uint8Array(W * H), out = new Uint8Array(W * H)): Uint8Array {
  scratch.fill(0);
  for (let y = 1; y < H - 1; y += 1) {
    for (let x = 1; x < W - 1; x += 1) {
      const i = y * W + x;
      scratch[i] = mask[i] & mask[i - 1] & mask[i + 1] & mask[i - W] & mask[i + W] & mask[i - W - 1] & mask[i - W + 1] & mask[i + W - 1] & mask[i + W + 1];
    }
  }
  out.fill(0);
  for (let y = 1; y < H - 1; y += 1) {
    for (let x = 1; x < W - 1; x += 1) {
      const i = y * W + x;
      out[i] = scratch[i] | scratch[i - 1] | scratch[i + 1] | scratch[i - W] | scratch[i + W] | scratch[i - W - 1] | scratch[i - W + 1] | scratch[i + W - 1] | scratch[i + W + 1];
    }
  }
  return out;
}

export interface Blob {
  /** Centre of mass, in pixels of the small image. */
  x: number;
  y: number;
  area: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Connected regions of a mask (8 neighbours), largest first, found with an iterative flood fill.
 * Regions smaller than `minArea` are dropped.
 */
export function blobs(mask: Uint8Array, minArea: number): Blob[] {
  const seen = new Uint8Array(mask.length);
  const stack = new Int32Array(mask.length);
  const found: Blob[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    let area = 0;
    let sumX = 0;
    let sumY = 0;
    let left = W;
    let right = 0;
    let up = H;
    let down = 0;
    while (top > 0) {
      const i = stack[--top];
      const x = i % W;
      const y = (i - x) / W;
      area += 1;
      sumX += x;
      sumY += y;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < up) up = y;
      if (y > down) down = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= H) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= W) continue;
          const n = ny * W + nx;
          if (mask[n] && !seen[n]) {
            seen[n] = 1;
            stack[top++] = n;
          }
        }
      }
    }
    if (area >= minArea) found.push({ x: sumX / area, y: sumY / area, area, left, top: up, right, bottom: down });
  }
  return found.sort((a, b) => b.area - a.area);
}

/**
 * Joins blobs whose boxes are closer than `gap` pixels. A fast hand shows up as two pieces
 * (where it arrived and where it left); for the tracker it has to be one thing.
 */
export function merge(found: Blob[], gap: number): Blob[] {
  const out: Blob[] = [];
  for (const blob of found) {
    const near = out.find((o) => blob.left - o.right <= gap && o.left - blob.right <= gap && blob.top - o.bottom <= gap && o.top - blob.bottom <= gap);
    if (!near) {
      out.push({ ...blob });
      continue;
    }
    const area = near.area + blob.area;
    near.x = (near.x * near.area + blob.x * blob.area) / area;
    near.y = (near.y * near.area + blob.y * blob.area) / area;
    near.area = area;
    near.left = Math.min(near.left, blob.left);
    near.right = Math.max(near.right, blob.right);
    near.top = Math.min(near.top, blob.top);
    near.bottom = Math.max(near.bottom, blob.bottom);
  }
  return out.sort((a, b) => b.area - a.area);
}

export interface Track {
  id: number;
  x: number;
  y: number;
  /** Pixels of the small image per second. */
  vx: number;
  vy: number;
  /** Frames in a row this track had no blob. */
  missed: number;
  age: number;
  /** Where it was one frame ago, to tell on which frame it crossed into a pad. */
  px: number;
  py: number;
  /** The raw centre of its blob one frame ago, or NaN when it had none. */
  cx: number;
  cy: number;
  /** The largest blob it had lately, in pixels: the size of this hand in full motion. */
  area: number;
  /** 0 to 1: how much its last blob was to be believed. */
  trust: number;
}

/**
 * Follows up to `max` moving things from frame to frame.
 * Each track takes the nearest blob inside its reach; position and speed are smoothed so one noisy
 * frame does not make a hand jump. A hand that holds still makes no blob; its track waits in place
 * for a while, so the next strike starts from a known hand, and is dropped if nothing moves there.
 *
 * A blob made by frame differencing covers where the hand was AND where it is, so its centre is the
 * midpoint of the two: half a step behind the hand. The tracker adds that half step back
 * (centre + half of the centre's own last move). Without it a quick strike turns around before the
 * track ever reaches the pad.
 */
export class Tracker {
  tracks: Track[] = [];
  private nextId = 1;
  private readonly max: number;
  private readonly reach: number;
  private readonly keep: number;

  constructor(max = 2, reach = 45, keep = 12) {
    this.max = max;
    this.reach = reach;
    this.keep = keep;
  }

  update(found: Blob[], dt: number): Track[] {
    const free = found.slice(0, this.max + 2);
    for (const track of this.tracks) {
      track.px = track.x;
      track.py = track.y;
      // Where the hand should be now if it kept its speed.
      const guessX = track.x + track.vx * dt;
      const guessY = track.y + track.vy * dt;
      let best = -1;
      let bestDistance = this.reach;
      for (let i = 0; i < free.length; i += 1) {
        const d = Math.hypot(free[i].x - guessX, free[i].y - guessY);
        if (d < bestDistance) {
          best = i;
          bestDistance = d;
        }
      }
      if (best === -1) {
        // No motion seen: the hand stopped or turned around. Coast half a step once, as far as the
        // last blob was to be trusted, then stand still.
        track.missed += 1;
        if (track.missed === 1) {
          track.x += track.vx * dt * 0.5 * track.trust;
          track.y += track.vy * dt * 0.5 * track.trust;
        }
        track.vx *= 0.5;
        track.vy *= 0.5;
        track.cx = NaN;
        track.cy = NaN;
        continue;
      }
      const blob = free.splice(best, 1)[0];
      // The area of a difference blob grows with how far the hand moved. A sliver means the hand is
      // nearly still, and its centre says little about where the hand is: trust it less.
      const trust = Math.min(1, blob.area / track.area);
      const leadX = Number.isNaN(track.cx) ? 0 : ((blob.x - track.cx) / 2) * trust;
      const leadY = Number.isNaN(track.cy) ? 0 : ((blob.y - track.cy) / 2) * trust;
      const pull = 0.25 + 0.55 * trust;
      const x = track.x + (blob.x + leadX - track.x) * pull;
      const y = track.y + (blob.y + leadY - track.y) * pull;
      track.cx = blob.x;
      track.cy = blob.y;
      if (dt > 0) {
        track.vx += ((x - track.x) / dt - track.vx) * 0.6;
        track.vy += ((y - track.y) / dt - track.vy) * 0.6;
      }
      track.x = x;
      track.y = y;
      track.trust = trust;
      track.area = Math.max(track.area * 0.9, blob.area);
      track.missed = 0;
      track.age += 1;
    }
    this.tracks = this.tracks.filter((track) => track.missed <= this.keep);
    for (const blob of free) {
      // A piece of a hand that is already followed is not a new hand.
      if (this.tracks.some((track) => track.missed === 0 && Math.hypot(blob.x - track.x, blob.y - track.y) < this.reach * 0.6)) continue;
      if (this.tracks.length >= this.max) {
        // Both places are taken. A new mover far from every track replaces the track that has been still longest.
        const stale = this.tracks.reduce((a, b) => (b.missed > a.missed ? b : a));
        if (stale.missed < 2) break;
        this.tracks.splice(this.tracks.indexOf(stale), 1);
      }
      this.tracks.push({ id: this.nextId++, x: blob.x, y: blob.y, vx: 0, vy: 0, missed: 0, age: 0, px: blob.x, py: blob.y, cx: blob.x, cy: blob.y, area: blob.area, trust: 1 });
    }
    return this.tracks;
  }
}

export interface Pad {
  id: string;
  name: string;
  /** Rectangle in parts of the picture, 0 to 1, as the player sees it (already mirrored). */
  x: number;
  y: number;
  w: number;
  h: number;
}

export const KIT: Pad[] = [
  { id: 'crash', name: 'Crash', x: 0.03, y: 0.08, w: 0.2, h: 0.24 },
  { id: 'hat', name: 'Hi-hat', x: 0.03, y: 0.5, w: 0.2, h: 0.3 },
  { id: 'snare', name: 'Snare', x: 0.27, y: 0.62, w: 0.2, h: 0.3 },
  { id: 'tom', name: 'Tom', x: 0.53, y: 0.62, w: 0.2, h: 0.3 },
  { id: 'kick', name: 'Kick', x: 0.77, y: 0.5, w: 0.2, h: 0.3 },
  { id: 'ride', name: 'Ride', x: 0.77, y: 0.08, w: 0.2, h: 0.24 },
];

export interface Hit {
  pad: string;
  /** 0 to 1, from how fast the hand came in. */
  loudness: number;
  /** Seconds, on the clock the frames were stamped with. */
  time: number;
  track: number;
}

const inside = (pad: Pad, x: number, y: number) => x >= pad.x * W && x <= (pad.x + pad.w) * W && y >= pad.y * H && y <= (pad.y + pad.h) * H;

/**
 * Decides when a pad sounds: on the frame a tracked hand crosses into it, if the hand is fast enough
 * and that pad has not just sounded. A hand resting on a pad, or drifting across slowly, is silent.
 */
export class Kit {
  readonly pads: Pad[];
  /** Slowest strike that counts, in picture heights per second. */
  minSpeed: number;
  /** Seconds a pad stays deaf after it sounded. */
  readonly rest: number;
  private last = new Map<string, number>();

  constructor(pads: Pad[] = KIT, minSpeed = 0.9, rest = 0.18) {
    this.pads = pads;
    this.minSpeed = minSpeed;
    this.rest = rest;
  }

  strike(tracks: Track[], time: number): Hit[] {
    const hits: Hit[] = [];
    for (const track of tracks) {
      if (track.missed > 1 || track.age < 1) continue;
      // On a coasting frame the stored speed was already halved; judge the strike by the speed it came in with.
      const speed = (Math.hypot(track.vx, track.vy) / H) * (track.missed === 1 ? 2 : 1);
      if (speed < this.minSpeed) continue;
      for (const pad of this.pads) {
        if (!inside(pad, track.x, track.y) || inside(pad, track.px, track.py)) continue;
        if (time - (this.last.get(pad.id) ?? -Infinity) < this.rest) continue;
        this.last.set(pad.id, time);
        hits.push({ pad: pad.id, loudness: Math.min(1, 0.35 + (speed - this.minSpeed) / 4), time, track: track.id });
      }
    }
    return hits;
  }
}

export interface Seen {
  mask: Uint8Array;
  blobs: Blob[];
  tracks: Track[];
  hits: Hit[];
}

/** The whole pipeline with its buffers. Feed it one grey frame at a time. */
export class Eye {
  threshold = 26;
  minArea = 30;
  /** Pieces closer than this many pixels count as one hand. */
  gap = 12;
  readonly tracker = new Tracker();
  readonly kit = new Kit();
  private before: Uint8Array | null = null;
  private lastTime = 0;
  private raw = new Uint8Array(W * H);
  private scratch = new Uint8Array(W * H);
  private mask = new Uint8Array(W * H);

  /** `grey` is W x H, already mirrored the way the player sees it. `time` is in seconds. */
  look(grey: Uint8Array, time: number): Seen {
    if (!this.before) {
      this.before = grey.slice();
      this.lastTime = time;
      return { mask: this.mask, blobs: [], tracks: [], hits: [] };
    }
    const dt = Math.min(0.2, Math.max(0.001, time - this.lastTime));
    difference(grey, this.before, this.threshold, this.raw);
    open3x3(this.raw, this.scratch, this.mask);
    const found = merge(blobs(this.mask, 6), this.gap).filter((blob) => blob.area >= this.minArea);
    const tracks = this.tracker.update(found, dt);
    const hits = this.kit.strike(tracks, time);
    this.before.set(grey);
    this.lastTime = time;
    return { mask: this.mask, blobs: found, tracks, hits };
  }
}
