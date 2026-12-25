"""Render offline dels simuladors: fotograma a fotograma, sense perdre'n cap.

Abans es gravava en temps real amb MediaRecorder: si el runner de GitHub anava lent,
el vídeo sortia a batzegades. Ara el navegador viu en un rellotge virtual que avança
exactament 1/60 s per fotograma, de manera que el resultat és fluid encara que cada
fotograma trigui mig segon a dibuixar-se. Funciona igual amb els simuladors antics i
els nous, perquè només substitueix rellotge, temporitzadors i MediaRecorder.
"""
import base64
import os
import subprocess
import time

from playwright.sync_api import sync_playwright

FPS = 60
MAX_FRAMES = 95 * FPS
BATCH = 6

VIRTUAL_CLOCK_JS = """
(() => {
  let now = 0, nextId = 1, rafs = [], timers = [];
  performance.now = () => now;
  const epoch = Date.now();
  Date.now = () => epoch + now;
  window.requestAnimationFrame = cb => { rafs.push([nextId, cb]); return nextId++; };
  window.cancelAnimationFrame = id => { rafs = rafs.filter(r => r[0] !== id); };
  const add = (cb, ms, every, args) => { timers.push({ id: nextId, at: now + (ms || 0), every, cb, args }); return nextId++; };
  window.setTimeout = (cb, ms, ...args) => add(cb, ms, null, args);
  window.setInterval = (cb, ms, ...args) => add(cb, ms, Math.max(1, ms || 0), args);
  window.clearTimeout = window.clearInterval = id => { timers = timers.filter(t => t.id !== id); };

  window.__recording = false; window.__done = false;
  window.MediaRecorder = class {
    static isTypeSupported() { return true; }
    constructor() { this.state = 'inactive'; }
    start() { this.state = 'recording'; window.__recording = true; }
    stop() { this.state = 'inactive'; window.__done = true; }
  };
  HTMLCanvasElement.prototype.captureStream = () => ({ getTracks: () => [] });

  window.__tick = ms => {
    now += ms;
    const due = timers.filter(t => t.at <= now).sort((a, b) => a.at - b.at);
    for (const t of due) {
      if (!timers.includes(t)) continue;
      if (t.every) t.at += t.every; else timers = timers.filter(x => x !== t);
      t.cb(...t.args);
    }
    const run = rafs; rafs = [];
    for (const [, cb] of run) cb(now);
  };
  window.__capture = (n, ms) => {
    const canvas = document.querySelector('canvas'), out = [];
    for (let i = 0; i < n && !window.__done; i++) {
      window.__tick(ms);
      out.push(canvas.toDataURL('image/jpeg', 0.95).split(',')[1]);
    }
    return { frames: out, done: window.__done };
  };
})();
"""


def render_simulation(url, output_video):
    """Renderitza la simulació a output_video (sense so) i en retorna les metadades."""
    launch = {"headless": True}
    if os.environ.get("CHROMIUM_PATH"):
        launch["executable_path"] = os.environ["CHROMIUM_PATH"]

    t0 = time.time()
    with sync_playwright() as p:
        browser = p.chromium.launch(**launch)
        page = browser.new_page(viewport={"width": 1080, "height": 1920})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.add_init_script(VIRTUAL_CLOCK_JS)
        page.goto(url, wait_until="load")

        # Fonts i preparació: uns quants tics fins que la pàgina estigui a punt
        page.evaluate("document.fonts.ready.then(() => true)")
        for _ in range(100):
            page.evaluate(f"__tick(1000 / {FPS})")
            if page.evaluate("typeof startRecording === 'function' && (!window.BounceLab || !!window.engineReady)"):
                break
            time.sleep(0.1)
        else:
            raise RuntimeError(f"El simulador no arrenca: {errors}")
        page.evaluate(f"__tick(1000 / {FPS})")
        page.evaluate("startRecording()")

        encoder = subprocess.Popen(
            ["ffmpeg", "-y", "-v", "error", "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", str(FPS), "-i", "-",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-pix_fmt", "yuv420p", output_video],
            stdin=subprocess.PIPE,
        )
        frames, done = 0, False
        try:
            while not done and frames < MAX_FRAMES:
                res = page.evaluate(f"__capture({BATCH}, 1000 / {FPS})")
                if errors:
                    raise RuntimeError(f"Error al simulador: {errors[0]}")
                for frame in res["frames"]:
                    encoder.stdin.write(base64.b64decode(frame))
                frames += len(res["frames"])
                done = res["done"]
        finally:
            encoder.stdin.close()
            code = encoder.wait()
        if code or not frames:
            raise RuntimeError(f"ffmpeg ha fallat (codi {code}, {frames} fotogrames)")

        meta = page.evaluate("""() => ({
            sound_events: window.soundEvents || [], winner_name: String(window.winnerName || ''),
            frozen_count: Number(window.frozenCount || 0), final_balls: Number(window.finalBalls || 0),
            seed: window.simSeed ?? null })""")
        browser.close()

    meta["duration"] = frames / FPS
    print(f"🎞️ {frames} fotogrames a {FPS} fps en {time.time() - t0:.0f}s (llavor: {meta['seed']})")
    return meta
