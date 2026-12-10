# Air Drums

A drum kit you play in the air. Six pads hang in front of your webcam; strike one with a hand and it sounds,
louder when you strike faster. The seeing is written from scratch: no vision library, no trained model.

**Play it: https://lukascs.github.io/air-drums/** (no camera needed: press "Watch the test drummer", or use the keys 1 to 6)

![The page with "Show what the computer sees" ticked: changed pixels in yellow, blob boxes, the two followed hands](docs/sees.png)

![The camera path, fed by a generated clip](docs/camera.png)

## What it does

- Opens the webcam only after you press "Start the camera". The picture is analysed in the page and is never sent anywhere; the page makes no network request after it has loaded.
- Follows up to two moving hands and plays a pad when a hand enters it fast enough.
- "Show what the computer sees" draws the changed pixels, the blob boxes and the followed hands over the picture.
- "Watch the test drummer" runs the same vision code on a generated performance, for visitors without a camera.
- Two sliders: how fast a strike must be, and how much a pixel must change to count as motion.
- The six drum sounds are built from oscillators and noise when played. There is no sound file.
- The pads are buttons: they work by click, touch and the keys 1 to 6.

## How it sees

All of it is in [`src/vision.ts`](src/vision.ts), about 350 lines, working on 160 by 120 grey pixels.

1. **Grey.** `toGrey`: 0.299 red + 0.587 green + 0.114 blue.
2. **Difference.** `difference`: a pixel is marked when it changed by more than a threshold since the last frame.
3. **Clean.** `open3x3`: erosion then dilation with a 3 by 3 square, which removes single-pixel camera noise.
4. **Group.** `blobs`: flood fill over marked pixels that touch (also at corners), giving centre, area and box. `merge` joins pieces that lie close together.
5. **Follow.** `Tracker`: each track takes the nearest blob to where its speed says it should be, with smoothed position and speed.
6. **Strike.** `Kit`: a track that was outside a pad one frame ago and is inside now, at more than the strike speed, plays it. A pad rests 0.18 s after a hit.

## Decisions

- **Frame differencing, not a hand model.** It needs no download, runs in about 0.2 ms a frame, and its failure modes can be explained. The price: anything that moves is a "hand", and a hand that holds still is invisible.
- **A difference blob is half a step late.** It covers where the hand was and where it is, so its centre lies between the two. The tracker adds half of the centre's last move back. Before that, a quick strike turned around before its track reached the pad (two of 15 beats were lost at 24 frames a second).
- **Small blobs are trusted less.** The area of a difference blob grows with the distance moved. A sliver means "almost still" and says little about where the hand is, so it pulls the track less.
- **A still hand keeps its track for 12 frames.** The next strike then starts from a known hand. A new mover far away may take the place of a track that has been still for 2 frames or more.
- **A piece near a followed hand is not a new hand.** A slow hand sometimes shows as two slivers. One of them used to start a second track and push out the other hand's track; that lost a beat.
- **At most 60 looks a second, and only at new camera frames.** On a fast display the page would otherwise compare a camera frame with itself, or see too little motion between two looks.
- **A scripted drummer as ground truth.** [`src/performer.ts`](src/performer.ts) draws two striped discs that play a fixed beat, with optional camera noise. Because the beat is known, tests can count missed and extra hits exactly.

## Run it

Needs Node 24 or newer.

```
npm ci
npm test          # 13 tests of the vision code
npm run build     # writes site/
python tools/see_it_run.py   # needs: pip install playwright, and an installed Chrome
```

Open `site/index.html` through any static file server (the camera needs `http://localhost` or `https`).

Two tools helped find the misses described above: `node tools/debug_misses.ts` lists missed and extra hits per frame rate, and `node tools/trace.ts <fps> <noise> <jitter> <from> <to>` prints one line per frame.

## How it was checked

- `npm test`: 13 tests. Each step on hand-made pictures with known answers; then the whole pipeline on the scripted drummer: 30 beats at 20, 24, 30, 60 and 90 frames a second with noise and uneven frame times, no beat missed and none extra; noise alone plays nothing; a slow hand is silent; a faster strike is louder.
- `tools/see_it_run.py`: 15 checks in headless Chrome. The camera path is checked without a camera: Chrome is started with `--use-file-for-fake-video-capture` and a clip written by [`tools/make_clip.ts`](tools/make_clip.ts), and 30 hits in a row have to be two loops of the beat.
- Both run on every push, before the page is published.

## Limits

- **It has not been tried with a real camera and real hands yet.** Every check uses generated pictures: clean discs on a still wall with added noise. Real rooms have shadows, changing light and cameras that adjust exposure; expect to move the two sliders.
- Everything that moves counts: your head, another person, a lamp that flickers. Stand so that only your hands move in the picture.
- Two hands at most. Hands closer together than about a quarter of the picture height count as one.
- In simulation at 120 looks a second one beat of 30 was lost, and at 240 most were; that is why the page looks at most 60 times a second.
- Under 15 camera frames a second quick strikes are lost; the page says so when that happens.
- Sound starts some milliseconds after the hand enters the pad: one camera frame plus the browser's audio delay. This delay was not measured.

## License

MIT, see [LICENSE](LICENSE).
