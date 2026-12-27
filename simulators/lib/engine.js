// ============================================================================
// BOUNCELAB ENGINE — base comuna dels modes nous
// ----------------------------------------------------------------------------
// Cada mode només defineix create(rng, api) -> { step(dt, t), draw(ctx, t), ... }.
// El motor s'encarrega de: pas fix 1/60, llavor reproduïble, cerca de partides
// amb la durada adequada, estela persistent, bloom, partícules, ones de xoc,
// càmera, textos i events d'àudio.
//
// Contracte amb el gravador (idèntic al dels simuladors antics):
//   window.startRecording(), soundEvents, actualDuration, winnerName,
//   frozenCount, finalBalls
// URL: ?seed=123 repeteix la mateixa partida · ?preview=1 arrenca sol
// ============================================================================
(function () {
  const W = 1080, H = 1920, DT = 1 / 60, TAU = Math.PI * 2;
  const params = new URLSearchParams(location.search);

  // ---------- Atzar reproduïble ----------
  function makeRng(seed) {
    let a = seed >>> 0;
    const next = () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      next,
      range: (lo, hi) => lo + next() * (hi - lo),
      int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
      pick: arr => arr[Math.floor(next() * arr.length)],
      sign: () => (next() < 0.5 ? -1 : 1),
      shuffle: arr => {
        const o = arr.slice();
        for (let i = o.length - 1; i > 0; i--) {
          const j = Math.floor(next() * (i + 1));
          [o[i], o[j]] = [o[j], o[i]];
        }
        return o;
      }
    };
  }

  // ---------- Paletes: [fons centre, fons vora, hue inicial, rang de hue] ----------
  const THEMES = [
    { name: 'spectrum', bg: ['#0d1024', '#020308'], hue: 0, span: 360 },
    { name: 'sunset', bg: ['#26091f', '#070208'], hue: 290, span: 130 },
    { name: 'ocean', bg: ['#04202e', '#01060b'], hue: 150, span: 130 },
    { name: 'candy', bg: ['#1f0b33', '#06020d'], hue: 180, span: 160 },
    { name: 'lava', bg: ['#2a0b08', '#080201'], hue: 335, span: 85 },
    { name: 'aurora', bg: ['#07231f', '#010807'], hue: 90, span: 200 }
  ];

  const hsl = (h, s = 100, l = 62, a = 1) =>
    `hsla(${(((h % 360) + 360) % 360).toFixed(1)},${s}%,${l}%,${a})`;
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const easeOut = t => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

  // ---------- Escales musicals (graus en semitons) ----------
  const SCALES = {
    pentatonic: [0, 2, 4, 7, 9],
    minorPent: [0, 3, 5, 7, 10],
    dreamy: [0, 2, 4, 6, 7, 9, 11],
    hirajoshi: [0, 2, 3, 7, 8]
  };
  function degree(scale, i, root = 57) {
    const s = SCALES[scale], n = s.length;
    return root + 12 * Math.floor(i / n) + s[((i % n) + n) % n];
  }

  function run(mode) {
    const canvas = document.getElementById('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d', { alpha: false });
    const layer = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    const trail = layer(W, H), tctx = trail.getContext('2d');
    const b1 = layer(W / 4, H / 4), b1x = b1.getContext('2d');
    const b2 = layer(W / 12, H / 12), b2x = b2.getContext('2d');

    window.soundEvents = [];
    window.actualDuration = 0;
    window.winnerName = '';
    window.frozenCount = 0;
    window.finalBalls = 0;

    // ---------- Selecció de partida: es simula en sec fins a trobar una bona durada ----------
    const silent = new Proxy({}, { get: (_, k) => (k === 'live' ? false : () => {}) });
    let seed = params.has('seed') ? Number(params.get('seed')) >>> 0 : (Math.random() * 2 ** 32) >>> 0;
    if (!params.has('seed') && mode.duration) {
      const [lo, hi] = mode.duration;
      let best = null;
      for (let k = 0; k < (mode.attempts || 60); k++) {
        const s = (seed + k * 7919) >>> 0;
        let ended = null, t = 0;
        const probe = new Proxy({}, {
          get: (_, key) => (key === 'live' ? false : key === 'finish' ? () => { ended ??= t; } : () => {})
        });
        const g = mode.create(makeRng(s), probe);
        while (ended === null && t < hi + 1) { g.step(DT, t); t += DT; }
        const d = ended ?? Infinity;
        const miss = d < lo ? lo - d : d > hi ? d - hi : 0;
        if (!best || miss < best.miss) best = { s, miss };
        if (miss === 0) break;
      }
      seed = best.s;
    }
    window.simSeed = seed;

    const fx = makeRng(seed ^ 0x5bd1e995);   // atzar només visual: no altera la física
    const theme = mode.plain ? { name: 'black', bg: ['#0b0a10', '#020203'], hue: 0, span: 360 } : fx.pick(mode.themes ? THEMES.filter(t => mode.themes.includes(t.name)) : THEMES);

    let simTime = 0, running = false, finishAt = null, recorder = null;
    let particles = [], waves = [], shards = [], popups = [];
    let shake = 0, flash = 0;
    const cam = { x: W / 2, y: H / 2, zoom: 1 };

    // ---------- API que reben els modes ----------
    const api = {
      live: true, theme, fx, cam, tctx,
      hue: f => theme.hue + theme.span * f,
      note(midi, o = {}) {
        if (!running) return;
        window.soundEvents.push({
          time: simTime, type: 'note', midi, inst: o.inst || 'marimba',
          vel: o.vel ?? 0.8, dur: o.dur, pan: clamp(o.x === undefined ? 0 : (o.x - W / 2) / (W / 2), -1, 1) * 0.7
        });
      },
      shake(v) { shake = Math.min(26, Math.max(shake, v)); },
      flash(v) { flash = Math.max(flash, v); },
      burst(x, y, hue, n = 16, speed = 420) {
        for (let i = 0; i < n; i++) {
          const a = fx.range(0, TAU), v = speed * fx.range(0.25, 1);
          const life = fx.range(0.35, 0.9);
          particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, hue: hue + fx.range(-18, 18), r: fx.range(2.5, 6.5) });
        }
      },
      wave(x, y, hue, r = 120, width = 7) { waves.push({ x, y, hue, r, width, life: 1 }); },
      shardArc(cx, cy, r, a0, a1, hue, n) {
        for (let i = 0; i < n; i++) {
          const a = lerp(a0, a1, (i + 0.5) / n), v = fx.range(120, 560);
          shards.push({
            x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120,
            rot: a + Math.PI / 2, vr: fx.range(-9, 9), len: Math.min(70, (Math.abs(a1 - a0) * r) / n * 0.85), hue, life: 1.15
          });
        }
      },
      popup(text, x, y, hue, size = 64) { popups = []; popups.push({ text, x, y, hue, size, life: 1 }); },
      finish(delay = 1.8) { if (finishAt === null) finishAt = simTime + delay; },
      get finished() { return finishAt !== null; }
    };

    const game = mode.create(makeRng(seed), api);

    // ---------- Utilitats de dibuix ----------
    const spriteCache = new Map();
    function ballSprite(hue, r) {
      const q = Math.round((((hue % 360) + 360) % 360) / 4) * 4, qr = Math.max(2, Math.round(r)), key = q + ':' + qr;
      let s = spriteCache.get(key);
      if (!s) {
        const c = layer(qr * 2 + 4, qr * 2 + 4), g = c.getContext('2d'), m = qr + 2;
        const grd = g.createRadialGradient(m - qr * 0.35, m - qr * 0.4, qr * 0.05, m, m, qr);
        grd.addColorStop(0, hsl(q, 100, 95)); grd.addColorStop(0.28, hsl(q, 100, 70));
        grd.addColorStop(0.8, hsl(q, 95, 52)); grd.addColorStop(1, hsl(q + 12, 95, 36));
        g.fillStyle = grd; g.beginPath(); g.arc(m, m, qr, 0, TAU); g.fill();
        if (spriteCache.size > 600) spriteCache.clear();
        spriteCache.set(key, c); s = c;
      }
      return s;
    }
    api.ball = (g, x, y, r, hue) => { const s = ballSprite(hue, r), d = r * 2 + 4; g.drawImage(s, x - d / 2, y - d / 2, d, d); };
    let fadeTick = 0;
    api.fadeTrail = amount => {
      if (fadeTick++ % 3) return;            // un esvaïment fort cada 3 fotogrames: amb passos
      amount = 1 - Math.pow(1 - amount, 3);  // petits l'arrodoniment a 8 bits deixa rastres fantasma
      tctx.globalCompositeOperation = 'destination-out';
      tctx.fillStyle = `rgba(0,0,0,${amount})`; tctx.fillRect(0, 0, W, H);
      tctx.globalCompositeOperation = 'source-over';
    };
    api.text = (g, str, x, y, size, color = '#fff', weight = 900) => {
      g.font = `${weight} ${size}px Lexend, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineJoin = 'round'; g.lineWidth = size * 0.16; g.strokeStyle = 'rgba(0,0,0,.6)';
      g.strokeText(str, x, y); g.fillStyle = color; g.fillText(str, x, y);
    };

    const bg = layer(W, H);
    {
      const g = bg.getContext('2d'), grd = g.createRadialGradient(W / 2, H * 0.48, 60, W / 2, H * 0.5, H * 0.62);
      grd.addColorStop(0, theme.bg[0]); grd.addColorStop(1, theme.bg[1]);
      g.fillStyle = grd; g.fillRect(0, 0, W, H);
    }

    function step() {
      game.step(DT, simTime);
      for (const p of particles) { p.x += p.vx * DT; p.y += p.vy * DT; p.vx *= 0.97; p.vy = p.vy * 0.97 + 14; p.life -= DT; }
      particles = particles.filter(p => p.life > 0);
      for (const s of shards) { s.x += s.vx * DT; s.y += s.vy * DT; s.vy += 1500 * DT; s.rot += s.vr * DT; s.life -= DT; }
      shards = shards.filter(s => s.life > 0 && s.y < H + 100);
      for (const w of waves) w.life -= DT * 2.4;
      waves = waves.filter(w => w.life > 0);
      for (const p of popups) { p.life -= DT * 1.3; p.y -= 70 * DT; }
      popups = popups.filter(p => p.life > 0);
      shake *= 0.88; flash *= 0.88;
      simTime += DT;
      if (finishAt !== null && simTime >= finishAt && recorder && recorder.state !== 'inactive') {
        window.actualDuration = simTime;
        if (game.report) Object.assign(window, game.report());
        recorder.stop();
      }
    }

    function draw() {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(bg, 0, 0);
      if (mode.trail) ctx.drawImage(trail, 0, 0);

      ctx.save();
      const sx = shake > 0.3 ? fx.range(-shake, shake) : 0, sy = shake > 0.3 ? fx.range(-shake, shake) : 0;
      ctx.translate(W / 2 + sx, H / 2 + sy); ctx.scale(cam.zoom, cam.zoom); ctx.translate(-cam.x, -cam.y);
      game.draw(ctx, simTime);

      ctx.globalCompositeOperation = 'lighter';
      for (const w of waves) {
        ctx.globalAlpha = w.life; ctx.strokeStyle = hsl(w.hue, 100, 65); ctx.lineWidth = w.width * w.life + 1;
        ctx.beginPath(); ctx.arc(w.x, w.y, w.r * easeOut(1 - w.life) + 4, 0, TAU); ctx.stroke();
      }
      for (const p of particles) {
        ctx.globalAlpha = clamp(p.life / p.max, 0, 1); ctx.fillStyle = hsl(p.hue, 100, 66);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (0.4 + 0.6 * p.life / p.max), 0, TAU); ctx.fill();
      }
      ctx.lineCap = 'round'; ctx.lineWidth = 9;
      for (const s of shards) {
        ctx.globalAlpha = clamp(s.life, 0, 1); ctx.strokeStyle = hsl(s.hue, 100, 62);
        const cx = Math.cos(s.rot) * s.len / 2, cy = Math.sin(s.rot) * s.len / 2;
        ctx.beginPath(); ctx.moveTo(s.x - cx, s.y - cy); ctx.lineTo(s.x + cx, s.y + cy); ctx.stroke();
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      for (const p of popups) { ctx.globalAlpha = clamp(p.life * 1.6, 0, 1); api.text(ctx, p.text, p.x, p.y, p.size, hsl(p.hue, 100, 75)); }
      ctx.restore();

      // Bloom: còpies petites desenfocades sumades a la imatge (barat fins i tot sense GPU)
      const k = mode.bloom ?? 0.55;
      if (k > 0) {
        b1x.filter = 'blur(5px)'; b1x.drawImage(canvas, 0, 0, b1.width, b1.height);
        b2x.filter = 'blur(6px)'; b2x.drawImage(b1, 0, 0, b2.width, b2.height);
        ctx.globalCompositeOperation = 'lighter'; ctx.imageSmoothingQuality = 'high';
        ctx.globalAlpha = k; ctx.drawImage(b1, 0, 0, W, H);
        ctx.globalAlpha = k * 0.8; ctx.drawImage(b2, 0, 0, W, H);
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      }
      if (flash > 0.02) { ctx.fillStyle = mode.plain ? `rgba(255,226,190,${Math.min(0.9, flash)})` : `rgba(255,255,255,${Math.min(0.55, flash)})`; ctx.fillRect(0, 0, W, H); }

      // Textos dins la zona segura de Reels/TikTok (ni a dalt de tot ni sota dels botons)
      if (game.hud) game.hud(ctx, simTime);
      ctx.globalAlpha = mode.watermarkAlpha ?? 0.32; api.text(ctx, '@bouncelab.tv', W / 2, mode.watermarkY ?? H - 250, 28, '#fff', 700); ctx.globalAlpha = 1;
    }

    // Bucle: el temps de simulació avança només en passos de 1/60
    let last = null, acc = 0;
    function frame(now) {
      if (last === null) last = now;
      if (running) {
        acc += Math.min(0.1, (now - last) / 1000);
        while (acc >= DT - 1e-6) { step(); acc -= DT; }
      }
      last = now;
      if (!window.skipDraw) draw();        // skipDraw: proves ràpides de moltes llavors
      requestAnimationFrame(frame);
    }

    window.startRecording = function () {
      const chunks = [];
      recorder = new MediaRecorder(canvas.captureStream(60), { videoBitsPerSecond: 12000000 });
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onstop = () => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' }));
        a.download = 'simulation.webm'; document.body.appendChild(a); a.click(); a.remove();
      };
      window.soundEvents = [];
      running = true;
      recorder.start();
    };

    Promise.all([700, 800, 900].map(w => document.fonts.load(`${w} 40px Lexend`))).catch(() => {}).then(() => {
      window.engineReady = true;
      requestAnimationFrame(frame);
      if (params.get('preview')) running = true;
    });
  }

  window.BounceLab = { run, W, H, TAU, hsl, lerp, clamp, easeOut, degree, SCALES };
})();
