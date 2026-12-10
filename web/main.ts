import { frame, score } from '../src/performer.ts';
import { Eye, H, KIT, toGrey, W } from '../src/vision.ts';
import type { Hit, Seen } from '../src/vision.ts';
import { Drums } from './audio.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const stage = $<HTMLCanvasElement>('stage');
const paint = stage.getContext('2d')!;
const small = document.createElement('canvas');
small.width = W;
small.height = H;
const read = small.getContext('2d', { willReadFrequently: true })!;
const drums = new Drums();
const eye = new Eye();
const grey = new Uint8Array(W * H);
const KEYS = ['1', '2', '3', '4', '5', '6'];

type Mode = 'idle' | 'camera' | 'demo';
let mode: Mode = 'idle';
let video: HTMLVideoElement | null = null;
let stream: MediaStream | null = null;
let raf = 0;
let hitCount = 0;
const sequence: string[] = [];
const flash = new Map<string, number>();
const trails = new Map<number, { x: number; y: number }[]>();
const frameTimes: number[] = [];
let visionMs = 0;

// ---------------------------------------------------------------- pads: drawn in the DOM, so they are buttons too

const padButtons = new Map<string, HTMLButtonElement>();
KIT.forEach((pad, i) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'pad';
  button.style.left = `${pad.x * 100}%`;
  button.style.top = `${pad.y * 100}%`;
  button.style.width = `${pad.w * 100}%`;
  button.style.height = `${pad.h * 100}%`;
  button.dataset.pad = pad.id;
  button.append(pad.name, Object.assign(document.createElement('kbd'), { textContent: KEYS[i] }));
  button.setAttribute('aria-label', `${pad.name}, key ${KEYS[i]}`);
  button.addEventListener('click', () => { drums.wake(); sound({ pad: pad.id, loudness: 0.7, time: performance.now() / 1000, track: 0 }, 'by hand'); });
  $('pads').append(button);
  padButtons.set(pad.id, button);
});
window.addEventListener('keydown', (event) => {
  const i = KEYS.indexOf(event.key);
  if (i === -1 || event.repeat || event.ctrlKey || event.altKey || event.metaKey || (event.target as HTMLElement).tagName === 'INPUT') return;
  drums.wake();
  sound({ pad: KIT[i].id, loudness: 0.7, time: performance.now() / 1000, track: 0 }, 'by key');
});

function sound(hit: Hit, how: string) {
  drums.play(hit.pad, hit.loudness);
  hitCount += 1;
  sequence.push(hit.pad);
  if (sequence.length > 400) sequence.shift();
  flash.set(hit.pad, performance.now());
  const button = padButtons.get(hit.pad)!;
  button.classList.remove('struck');
  void button.offsetWidth; // restart the flash
  button.classList.add('struck');
  $('hits').textContent = String(hitCount);
  document.body.dataset.hits = String(hitCount);
  document.body.dataset.sequence = sequence.join(',');
  const log = $('log');
  const name = KIT.find((p) => p.id === hit.pad)!.name;
  const item = document.createElement('li');
  item.textContent = `${name}, ${how === 'seen' ? `loudness ${Math.round(hit.loudness * 100)} %` : how}`;
  log.prepend(item);
  while (log.children.length > 8) log.lastElementChild!.remove();
}

// ---------------------------------------------------------------- one frame through the pipeline

function analyse(time: number): Seen {
  const pixels = read.getImageData(0, 0, W, H).data;
  const started = performance.now();
  toGrey(pixels, grey);
  const seen = eye.look(grey, time);
  visionMs += (performance.now() - started - visionMs) * 0.1;
  for (const hit of seen.hits) sound(hit, 'seen');
  return seen;
}

function draw(seen: Seen, showSmall: boolean) {
  paint.imageSmoothingEnabled = !showSmall;
  if (showSmall) paint.drawImage(small, 0, 0, stage.width, stage.height);
  const sx = stage.width / W;
  const sy = stage.height / H;
  if ($<HTMLInputElement>('see').checked) {
    paint.fillStyle = 'rgba(0, 0, 0, 0.55)';
    paint.fillRect(0, 0, stage.width, stage.height);
    paint.fillStyle = '#ffd166';
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) if (seen.mask[y * W + x]) paint.fillRect(x * sx, y * sy, sx, sy);
    paint.strokeStyle = '#ffffff';
    paint.lineWidth = 1.5;
    for (const blob of seen.blobs) paint.strokeRect(blob.left * sx, blob.top * sy, (blob.right - blob.left + 1) * sx, (blob.bottom - blob.top + 1) * sy);
  }
  const alive = new Set<number>();
  for (const track of seen.tracks) {
    alive.add(track.id);
    const trail = trails.get(track.id) ?? [];
    trail.push({ x: track.x * sx, y: track.y * sy });
    if (trail.length > 10) trail.shift();
    trails.set(track.id, trail);
    paint.strokeStyle = track.missed ? 'rgba(125, 211, 252, 0.4)' : '#7dd3fc';
    paint.lineWidth = 4;
    paint.lineCap = 'round';
    paint.beginPath();
    trail.forEach((p, i) => (i ? paint.lineTo(p.x, p.y) : paint.moveTo(p.x, p.y)));
    paint.stroke();
    paint.beginPath();
    paint.arc(track.x * sx, track.y * sy, 16, 0, Math.PI * 2);
    paint.stroke();
  }
  for (const id of trails.keys()) if (!alive.has(id)) trails.delete(id);
  $('hands').textContent = String(seen.tracks.filter((t) => t.missed === 0).length);
}

function meter() {
  const now = performance.now();
  frameTimes.push(now);
  while (frameTimes.length && now - frameTimes[0] > 1000) frameTimes.shift();
  $('fps').textContent = String(frameTimes.length);
  $('ms').textContent = `${visionMs.toFixed(1)} ms`;
  $('slow').hidden = mode !== 'camera' || frameTimes.length >= 15 || now - startedAt < 2000;
  document.body.dataset.fps = String(frameTimes.length);
}

// ---------------------------------------------------------------- sources: the camera, or the generated drummer

let startedAt = 0;
// The vision code compares each frame with the one before. Looked at more than 60 times a second,
// a hand moves too little between two looks to be seen, and a camera frame looked at twice shows no motion at all.
const LEAST_GAP = 15; // milliseconds between two looks
let lastLook = 0;
let freshFrame = true;
const beats = score(400);
const demoPixels = new ImageData(W, H);
const demoGrey = new Uint8Array(W * H);

function watchFrames(source: HTMLVideoElement) {
  if (!('requestVideoFrameCallback' in source)) return; // old browser: every look counts as a new frame
  freshFrame = false;
  const next = () => {
    freshFrame = true;
    if (video === source) source.requestVideoFrameCallback(next);
  };
  source.requestVideoFrameCallback(next);
}

function loop() {
  const now = performance.now();
  if (now - lastLook < LEAST_GAP) {
    raf = requestAnimationFrame(loop);
    return;
  }
  if (mode === 'camera' && video && video.readyState >= 2 && freshFrame) {
    lastLook = now;
    if ('requestVideoFrameCallback' in video) freshFrame = false;
    // Mirror the picture, so moving your right hand moves the hand on the right of the screen.
    read.save();
    read.scale(-1, 1);
    read.drawImage(video, -W, 0, W, H);
    read.restore();
    paint.save();
    paint.scale(-1, 1);
    paint.drawImage(video, -stage.width, 0, stage.width, stage.height);
    paint.restore();
    draw(analyse(performance.now() / 1000), false);
    meter();
  } else if (mode === 'demo') {
    lastLook = now;
    const t = (performance.now() - startedAt) / 1000;
    frame(t, beats, 8, 3, demoGrey);
    for (let i = 0, p = 0; i < demoGrey.length; i += 1, p += 4) {
      demoPixels.data[p] = demoPixels.data[p + 1] = demoPixels.data[p + 2] = demoGrey[i];
      demoPixels.data[p + 3] = 255;
    }
    read.putImageData(demoPixels, 0, 0);
    draw(analyse(t), true);
    meter();
  }
  if (mode !== 'idle') raf = requestAnimationFrame(loop);
}

function say(text: string) {
  $('state').textContent = text;
}

function stop(message = 'Stopped. The pads still work by click and by the keys 1 to 6.') {
  cancelAnimationFrame(raf);
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  video = null;
  mode = 'idle';
  document.body.dataset.mode = mode;
  $('stop').hidden = true;
  paint.clearRect(0, 0, stage.width, stage.height);
  say(message);
}

function begin(next: Mode) {
  mode = next;
  startedAt = performance.now();
  document.body.dataset.mode = mode;
  $('stop').hidden = false;
  eye.tracker.tracks = [];
  frameTimes.length = 0;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
}

$('camera').addEventListener('click', async () => {
  drums.wake();
  if (mode !== 'idle') stop();
  if (!navigator.mediaDevices?.getUserMedia) return say('This browser gives pages no camera. The test drummer and the keys still work.');
  say('Asking the browser for the camera');
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60 }, facingMode: 'user' }, audio: false });
  } catch (error) {
    return say(`No camera: ${(error as Error).name === 'NotAllowedError' ? 'permission was not given' : (error as Error).message}. The test drummer and the keys still work.`);
  }
  video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  freshFrame = true;
  watchFrames(video);
  begin('camera');
  say('Camera on. Stand back so your hands fit in the picture, hold still, then strike a pad. The picture stays in this page.');
});

$('demo').addEventListener('click', () => {
  drums.wake();
  if (mode !== 'idle') stop();
  begin('demo');
  say('The test drummer: two generated discs play a fixed beat, with camera noise added. The same vision code watches them that watches a camera.');
});

$('stop').addEventListener('click', () => stop());

function tune() {
  eye.kit.minSpeed = Number($<HTMLInputElement>('speed').value);
  eye.threshold = Number($<HTMLInputElement>('threshold').value);
  $('speed-out').textContent = `${eye.kit.minSpeed.toFixed(1)} picture heights a second`;
  $('threshold-out').textContent = `${eye.threshold} of 255`;
}
$('speed').addEventListener('input', tune);
$('threshold').addEventListener('input', tune);
tune();
document.body.dataset.mode = mode;
document.body.dataset.hits = '0';
