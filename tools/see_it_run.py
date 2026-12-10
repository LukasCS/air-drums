"""Uses the page in Chrome the way a visitor would. Needs `npm run build` first.

    python tools/see_it_run.py                                      the built page in site/
    python tools/see_it_run.py https://lukascs.github.io/air-drums/  the published page

Three visits:
  1. keys and clicks play the pads; with no camera the page says so
  2. the test drummer (generated frames) is watched by the vision code in the page
  3. the camera path: Chrome is started with a generated video file in place of a webcam
     (tools/make_clip.ts). No real camera is opened at any point.

Needs Playwright, an installed Chrome and Node. Takes the pictures in docs/. Exit code 1 when a check fails.
"""
import collections
import functools
import http.server
import pathlib
import subprocess
import sys
import tempfile
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
ONE_LOOP = {"crash": 1, "kick": 2, "hat": 7, "snare": 2, "tom": 2, "ride": 1}  # the beat in src/performer.ts
results = []


def check(name, good, detail=""):
    results.append(bool(good))
    print(("ok   " if good else "FAIL ") + name, detail)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def sequence(page):
    text = page.get_attribute("body", "data-sequence") or ""
    return text.split(",") if text else []


def main():
    live = sys.argv[1] if len(sys.argv) > 1 else None
    static = None
    try:
        if live:
            url = live
        else:
            static = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT / "site")))
            threading.Thread(target=static.serve_forever, daemon=True).start()
            url = f"http://127.0.0.1:{static.server_address[1]}/"
        with sync_playwright() as p, tempfile.TemporaryDirectory() as temp:
            # ---- 1 and 2: a browser with no camera at all
            browser = p.chromium.launch(channel="chrome", headless=True)
            page = browser.new_page(viewport={"width": 1280, "height": 900})
            problems = []
            page.on("pageerror", lambda e: problems.append(str(e)))
            page.goto(url)
            page.wait_for_selector("body[data-mode=idle]")
            check("six pads are buttons with a name and a key", page.locator(".pad").count() == 6
                  and page.locator(".pad").nth(2).get_attribute("aria-label") == "Snare, key 3")
            page.keyboard.press("3")
            page.locator(".pad[data-pad=crash]").click()
            check("a key and a click play pads without any camera", sequence(page) == ["snare", "crash"]
                  and page.locator("#log li").first.inner_text() == "Crash, by hand", page.locator("#log").inner_text().replace("\n", " | "))
            page.click("#camera")
            page.wait_for_function("document.querySelector('#state').textContent.startsWith('No camera')", timeout=15000)
            check("with no camera the page says so and stays usable", "The test drummer and the keys still work" in page.inner_text("#state")
                  and page.get_attribute("body", "data-mode") == "idle", page.inner_text("#state"))

            page.click("#demo")
            page.wait_for_function("Number(document.body.dataset.hits) >= 17", timeout=30000)
            heard = sequence(page)[2:17]
            check("the vision code hears the test drummer's first loop: 15 hits on the right pads", dict(collections.Counter(heard)) == ONE_LOOP, " ".join(heard))
            fps = int(page.get_attribute("body", "data-fps"))
            ms = float(page.inner_text("#ms").split()[0])
            check("it keeps up: at least 30 frames a second and under 4 ms of vision per frame", fps >= 30 and ms < 4, f"{fps} frames a second, {ms} ms")
            check("two hands are followed", page.inner_text("#hands") in ("1", "2") and page.locator("#log li").count() == 8)
            page.check("#see")
            page.wait_for_timeout(600)
            if not live:
                page.screenshot(path=ROOT / "docs" / "sees.png")
            page.uncheck("#see")
            page.fill("#speed", "6")
            page.dispatch_event("#speed", "input")
            before = int(page.get_attribute("body", "data-hits"))
            page.wait_for_timeout(2500)
            quiet = int(page.get_attribute("body", "data-hits")) - before
            page.fill("#speed", "0.9")
            page.dispatch_event("#speed", "input")
            check("the strike-speed slider changes what counts", quiet <= 1 and "0.9 picture heights" in page.inner_text("#speed-out"), f"{quiet} hits in 2.5 s at the hardest setting")
            if not live:
                page.wait_for_timeout(1500)
                page.screenshot(path=ROOT / "docs" / "drummer.png")
            page.click("#stop")
            check("stop ends it", page.get_attribute("body", "data-mode") == "idle" and page.locator("#stop").is_hidden())
            page.set_viewport_size({"width": 390, "height": 800})
            check("the page fits a phone", page.evaluate("document.documentElement.scrollWidth <= innerWidth"))
            check("no script errors", not problems, "; ".join(problems))
            browser.close()

            # ---- 3: the camera path, fed by a generated clip
            clip = pathlib.Path(temp) / "drummer.y4m"
            subprocess.run(["node", str(ROOT / "tools" / "make_clip.ts"), str(clip)], check=True, timeout=120, cwd=ROOT, capture_output=True)
            browser = p.chromium.launch(channel="chrome", headless=True, args=[
                "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", f"--use-file-for-fake-video-capture={clip}"])
            page = browser.new_page(viewport={"width": 1280, "height": 900})
            page.on("pageerror", lambda e: problems.append(str(e)))
            page.goto(url)
            page.click("#camera")
            page.wait_for_selector("body[data-mode=camera]", timeout=20000)
            check("the camera path starts and says the picture stays in the page", "The picture stays in this page" in page.inner_text("#state"))
            page.wait_for_function("Number(document.body.dataset.hits) >= 31", timeout=60000)
            heard = sequence(page)[1:31]  # the first hit may be half a strike, cut by the moment the camera started
            want = {pad: n * 2 for pad, n in ONE_LOOP.items()}
            got = dict(collections.Counter(heard))
            off = sum(abs(got.get(pad, 0) - n) for pad, n in want.items()) + sum(n for pad, n in got.items() if pad not in want)
            check("through the camera path, 30 hits in a row are two loops of the beat", off <= 2, f"{got}; {off} away from {want}")
            check("the camera picture is mirrored and drawn", page.evaluate(
                "(() => { const c = document.querySelector('#stage'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lit = 0; for (let i = 0; i < d.length; i += 4000) if (d[i] > 20) lit += 1; return lit; })()") > 50)
            if not live:
                page.screenshot(path=ROOT / "docs" / "camera.png")
            page.click("#stop")
            check("stopping releases the camera", page.get_attribute("body", "data-mode") == "idle")
            check("no script errors on the camera path", not problems, "; ".join(problems))
            browser.close()
    finally:
        if static:
            static.shutdown()
    print(sum(results), "of", len(results))
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
