// ============================================================================
// TRAP — motor del format "la màquina atrapa la bola i la multiplica"
// ----------------------------------------------------------------------------
// Guió fix, sempre al compàs d'un període P:
//   fallades (4-6 cicles amb 1 bola) -> multiplicacions fins a MAX -> sobrecàrrega
//   -> explosió (MAX + 1) -> reconstrucció i enllaç amb el primer fotograma.
//
// Cada màquina només aporta geometria i dibuix:
//   build(c, p, t)  càpsules sòlides [ax, ay, bx, by, radi] (sempre les mateixes, coordenades
//                   relatives al centre). c = tancament 0..1, p = potència 0..1 (creix en fallar)
//   catchC          valor de c en què es decideix qui queda atrapat
//   inside(x, y, p) és dins de la trampa en aquell instant?
//   draw(g, s)      dibuix sota/sobre les boles (back i front)
//   force(b, c, p, h)  opcional: camp de forces
// ============================================================================
(function () {
  const { run, W, H, TAU, hsl, lerp, clamp, easeOut } = window.BounceLab;
  const CX = W / 2, CY = 985, R = 450, SUB = 4;
  const SLAM = 0.60;                                  // fase del cop dins de cada període
  const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

  // Progressions d'acords (arrels MIDI + tríades) i arpegi
  const PROGS = [
    [[45, [0, 3, 7, 12]], [41, [0, 4, 7, 12]], [48, [0, 4, 7, 12]], [43, [0, 4, 7, 12]]],
    [[43, [0, 3, 7, 10]], [39, [0, 4, 7, 12]], [46, [0, 4, 7, 12]], [41, [0, 4, 7, 12]]],
    [[47, [0, 3, 7, 12]], [43, [0, 4, 7, 11]], [38, [0, 4, 7, 14]], [45, [0, 4, 7, 12]]]
  ];

  // ---------- Boles: tres acabats, amb dibuix que gira per notar-se el rodolament ----------
  const cache = new Map();
  function sprite(style, hue, white) {
    const key = style + '|' + Math.round(hue / 5) + '|' + white;
    if (cache.has(key)) return cache.get(key);
    const S = 48, c = document.createElement('canvas'); c.width = c.height = S * 2;
    const g = c.getContext('2d'), sat = white ? 25 : 88;
    g.translate(S, S); g.beginPath(); g.arc(0, 0, S - 2, 0, TAU); g.clip();
    const base = g.createRadialGradient(0, 0, S * 0.2, 0, 0, S);
    base.addColorStop(0, hsl(hue, sat, white ? 82 : 62)); base.addColorStop(1, hsl(hue, sat, white ? 58 : 36));
    g.fillStyle = base; g.fillRect(-S, -S, 2 * S, 2 * S);
    g.fillStyle = g.strokeStyle = 'rgba(255,255,255,.92)'; g.lineCap = 'round';
    if (style === 'duo') { g.beginPath(); g.arc(0, 0, S, 0, Math.PI); g.fill(); g.fillStyle = hsl(hue, sat, 30); g.fillRect(-S, -4, 2 * S, 8); }
    else if (style === 'beach') { for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, S, i * TAU / 3, i * TAU / 3 + TAU / 6.5); g.fill(); } }
    else { g.lineWidth = S * 0.30; g.beginPath(); g.arc(0, -S * 0.02, S * 0.52, -0.5, 1.9); g.stroke(); g.beginPath(); g.arc(-S * 0.42, -S * 0.46, S * 0.15, 0, TAU); g.fill(); }
    cache.set(key, c); return c;
  }

  function trap(spec) {
    run({
      plain: true, bloom: 0.24, watermarkAlpha: 0.16, duration: [2.5, 15], attempts: 400,
      create(rng, api) {
        const P = rng.pick(spec.periods || [0.96, 1.06, 1.14]);
        const MAX = rng.pick([999, 1234, 1500, 1600, 1777, 1999]);
        const steps = [5, 20, 75, Math.round(MAX * 0.017) * 10, Math.round(MAX * 0.042) * 10, Math.round(MAX * 0.07) * 10, MAX];
        const mech = spec.machine(rng, { R, P });
        const style = rng.pick(['duo', 'beach', 'comma']);
        const hue0 = rng.range(0, 360), hueStep = rng.sign() * rng.range(34, 62), mixed = rng.next() < 0.4;
        const prog = rng.pick(PROGS), wantMiss = [4, 6];

        const a0 = rng.range(0, TAU), v0 = rng.range(0, TAU), d0 = R * rng.range(0.62, 0.8);
        const start = { x: Math.cos(a0) * d0, y: Math.sin(a0) * d0 };
        const mk = (x, y, vx, vy, gen, hue) => ({ x, y, vx, vy, gen, hue, a: rng.range(0, TAU), w: rng.range(-6, 6), ghost: 0, held: 0, f: rng.next() });
        let balls = [mk(start.x, start.y, Math.cos(v0) * 640, Math.sin(v0) * 640, 0, 0)];
        let shown = 1, level = 0, misses = 0, power = 0, powerGoal = 0, hue = 210, aura = 0, auraHue = 210;
        let queue = 0, rate = 0, spawnHue = 0, slamT = -9, tension = 0, boomT = null, endT = null, prevC = 0, caughtNow = false, ok = true, lastTick = -1, pulse = 0;
        let prevPh = 0, caps = mech.build(0, 0, 0), old = caps, cool = 0, wasOpen = true, ripples = [], debris = [];
        const closure = ph => ph < 0.16 ? 0 : ph < SLAM ? Math.pow((ph - 0.16) / (SLAM - 0.16), 2.4) : ph < SLAM + 0.05 ? 1 : 1 - easeOut((ph - SLAM - 0.05) / (1 - SLAM - 0.08));
        const radius = () => lerp(17, clamp(330 / Math.sqrt(MAX), 7.4, 10.5), smooth(Math.log(Math.max(1, balls.length)) / Math.log(MAX)));
        const state = () => ({ caps, c: prevC, power, tension, misses, level, aura, auraHue, slam: slamT, boomT, hue });

        function chord(bar, notes, vel, inst) { const [root, iv] = prog[bar % prog.length]; for (let i = 0; i < notes; i++) api.note(root + 12 + iv[i % iv.length] + 12 * Math.floor(i / iv.length), { inst, vel, x: CX + (i - notes / 2) * 90 }); }

        function onSlam(t, bar) {
          slamT = t; pulse = 1;
          if (tension > 0.5) return explode(t);
          const held = balls.filter(b => b.held);
          if (held.length) {
            const next = steps[level], add = next - balls.length;
            level++; balls = balls.filter(b => !b.held);
            queue = add + held.length; rate = Math.max(1, Math.ceil(queue / 11));
            spawnHue = (hue0 + hueStep * level + 720) % 360; aura = 1; auraHue = spawnHue;
            api.shake(6 + level * 2.2); ripples.push({ r: 30, v: 1300, life: 1, hue: spawnHue });
            api.note(36, { inst: 'boom', vel: 0.35 + level * 0.07 }); api.note(60, { inst: mech.sound || 'clank', vel: 0.8 });
            chord(bar, Math.min(6, 2 + level), 0.62, 'bell'); api.note(prog[bar % 4][0], { inst: 'bass', vel: 0.9 });
            if (!api.live && level === 3) { if (misses >= wantMiss[0] && misses <= wantMiss[1]) api.finish(); else ok = false; }
          } else {
            misses++; powerGoal = clamp(misses / 5, 0, 1); api.shake(3);
            api.note(60, { inst: mech.sound || 'clank', vel: 0.55 }); api.note(prog[bar % 4][0], { inst: 'thud', vel: 0.7 });
            if (level && !api.live) ok = false;               // un cop atrapada, no pot tornar a fallar
          }
        }
        function explode(t) {
          boomT = t; shown = MAX + 1; aura = 0; api.flash(1); api.shake(26);
          api.note(30, { inst: 'boom', vel: 1.2 }); api.note(60, { inst: 'shatter', vel: 0.9 }); chord(0, 7, 0.75, 'bell');
          for (const b of balls) { const d = Math.hypot(b.x, b.y) || 1, v = rng.range(450, 1500) * (0.45 + 0.7 * d / R); b.held = 0; b.vx = b.x / d * v + rng.range(-160, 160); b.vy = b.y / d * v + rng.range(-160, 160); }
          for (let i = 0; i < 34; i++) { const a = i / 34 * TAU, v = rng.range(600, 1400); debris.push({ x: Math.cos(a) * R, y: Math.sin(a) * R, vx: Math.cos(a) * v, vy: Math.sin(a) * v, a: a + TAU / 4, w: rng.range(-7, 7) }); }
          ripples.push({ r: 60, v: 2300, life: 1.3, hue: 28 });
        }

        function physics(h, r) {
          const n = balls.length, cruise = lerp(640, 210, smooth(Math.log(n) / Math.log(900)));
          for (const b of balls) {
            if (b.held) continue;
            if (mech.force && boomT === null) mech.force(b, prevC, power, h);
            const sp = Math.hypot(b.vx, b.vy) || 1, want = sp > cruise ? 2.2 : 5, k = 1 + (cruise / sp - 1) * want * h, cap = Math.min(k, 2300 / sp);
            b.vx *= cap; b.vy *= cap; b.x += b.vx * h; b.y += b.vy * h; b.a += b.w * h; if (b.ghost > 0) b.ghost -= h;
          }
          // Xocs entre boles amb graella uniforme
          if (n > 1) {
            const cell = r * 2.05, G = Math.ceil(2 * R / cell) + 3, grid = physics.grid ||= new Map(); grid.clear();
            const key = b => (Math.floor((b.y + R) / cell) + 1) * G + Math.floor((b.x + R) / cell) + 1;
            for (const b of balls) { if (b.held) continue; const k = key(b); b.k = k; const l = grid.get(k); if (l) l.push(b); else grid.set(k, [b]); }
            const D = 2 * r, hit = (p, q) => {
              const dx = q.x - p.x, dy = q.y - p.y, d2 = dx * dx + dy * dy; if (d2 >= D * D || d2 === 0) return;
              const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, s = (D - d) * 0.42; p.x -= nx * s; p.y -= ny * s; q.x += nx * s; q.y += ny * s;
              const v = (p.vx - q.vx) * nx + (p.vy - q.vy) * ny; if (v > 0) { const j = v * 0.95; p.vx -= j * nx; p.vy -= j * ny; q.vx += j * nx; q.vy += j * ny; const s2 = (p.vx * ny - p.vy * nx) * 0.012; p.w = p.w * 0.8 + s2; q.w = q.w * 0.8 - s2; }
            };
            for (const [k, l] of grid) {
              for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) hit(l[i], l[j]);
              for (const o of [1, G - 1, G, G + 1]) { const m = grid.get(k + o); if (m) for (const p of l) for (const q of m) hit(p, q); }
            }
          }
          // Màquina: cada càpsula empeny amb la seva velocitat real
          for (const b of balls) {
            if (b.held) continue;
            if (b.ghost <= 0) for (let i = 0; i < caps.length; i++) {
              const c = caps[i], o = old[i], ex = c[2] - c[0], ey = c[3] - c[1], L = ex * ex + ey * ey, u = L ? clamp(((b.x - c[0]) * ex + (b.y - c[1]) * ey) / L, 0, 1) : 0;
              const px = c[0] + ex * u, py = c[1] + ey * u, dx = b.x - px, dy = b.y - py, d = Math.hypot(dx, dy) || 1, lim = c[4] + r; if (d >= lim) continue;
              const nx = dx / d, ny = dy / d, wx = (px - lerp(o[0], o[2], u)) / h, wy = (py - lerp(o[1], o[3], u)) / h; b.x = px + nx * lim; b.y = py + ny * lim;
              const vn = (b.vx - wx) * nx + (b.vy - wy) * ny; if (vn < 0) { b.vx -= 1.75 * vn * nx; b.vy -= 1.75 * vn * ny; if (n < 40) tick(b); }
            }
            const d = Math.hypot(b.x, b.y); if (d > R - r) {
              const nx = b.x / d, ny = b.y / d, vn = b.vx * nx + b.vy * ny; b.x = nx * (R - r); b.y = ny * (R - r);
              if (vn > 0) { b.vx -= 1.9 * vn * nx; b.vy -= 1.9 * vn * ny; b.w = (b.vx * ny - b.vy * nx) * 0.02; if (n < 40) { tick(b); if (n === 1) ripples.push({ r: 10, v: 190, life: 0.8, hue: 210, x: nx * R, y: ny * R, small: true }); } }
            }
          }
        }
        function tick(b) { if (cool > 0) return; cool = 0.07; const [root, iv] = prog[Math.max(0, lastTick >> 2) % 4]; api.note(root + 24 + iv[Math.floor(b.f * 4 + lastTick) % 4], { inst: 'kalimba', vel: balls.length === 1 ? 0.55 : 0.3, x: CX + b.x }); b.f = rng.next(); }

        return {
          step(dt, t0) {
            if (!ok) return;
            const t = t0 + dt, bar = Math.floor(t / P + 1e-6), ph = t / P - bar;
            cool -= dt; aura *= 0.955; pulse *= 0.86; power += (powerGoal - power) * Math.min(1, dt * 7);
            if (t0 === 0) api.note(prog[0][0] - 12, { inst: 'drone', vel: 0.5 });

            // Arpegi de fons en semicorxeres: puja d'intensitat amb el nombre de boles
            const q = Math.floor(t / (P / 4)); if (q !== lastTick && boomT === null) { lastTick = q; if (level > 0) { const [root, iv] = prog[bar % 4]; api.note(root + 24 + iv[[0, 2, 1, 3][q % 4]] + (level > 4 && q % 2 ? 12 : 0), { inst: 'pluck', vel: 0.16 + level * 0.045, x: CX + (q % 4 - 1.5) * 220 }); } }

            const c = closure(ph), closing = ph < SLAM && c > 0;
            if (closing && prevC < mech.catchC && c >= mech.catchC && boomT === null) {
              const free = balls.filter(b => b.ghost <= 0), inside = free.filter(b => mech.inside(b.x, b.y, power));
              if (tension === 0) {
                if (!inside.length && level > 2) inside.push(free.reduce((m, b) => Math.hypot(b.x, b.y) < Math.hypot(m.x, m.y) ? b : m));
                inside.forEach(b => { b.held = 1; b.hx = b.x; b.hy = b.y; b.hc = c; });
              }
            }
            if (boomT === null && prevPh < SLAM && ph >= SLAM) onSlam(t, bar);
            prevPh = ph;

            // Atrapades: es comprimeixen cap al centre fins al cop
            for (const b of balls) if (b.held) { const k = 1 - clamp((c - b.hc) / (1 - b.hc), 0, 1); b.x = b.hx * k; b.y = b.hy * k * (mech.squashY ?? 1); }

            if (queue > 0) {
              const n = Math.min(queue, rate), rr = radius();
              for (let i = 0; i < n; i++) {
                const a = rng.range(0, TAU), v = rng.range(650, 1500), q2 = rng.range(0, 26);
                const bl = mk(Math.cos(a) * q2, Math.sin(a) * q2, Math.cos(a) * v, Math.sin(a) * v, level, mixed ? hue0 + 72 * rng.int(0, 4) : spawnHue + rng.range(-9, 9)); bl.ghost = 0.16 + rr / 400; balls.push(bl);
              }
              queue -= n; shown = balls.length; if (!queue && level === steps.length) shown = MAX;
            }
            // Sobrecàrrega: un cicle sencer de tensió abans del cop final
            if (level === steps.length && !queue && boomT === null) { if (tension === 0) api.note(50, { inst: 'riser', vel: 0.8, dur: P }); tension = Math.min(1, tension + dt / (P * 0.92)); api.shake(1 + tension * 9); }

            if (boomT !== null) {
              const e = t - boomT, slow = e < 0.2 ? 1 : Math.exp(-(e - 0.2) * 1.5);
              for (const b of balls) { b.x += b.vx * dt * slow; b.y += b.vy * dt * slow; b.a += b.w * dt; }
              for (const d of debris) { d.x += d.vx * dt * slow; d.y += d.vy * dt * slow; d.a += d.w * dt * slow; }
              if (e > 0.5) { powerGoal = 0; tension = Math.max(0, tension - dt * 1.6); }
              // Tanca en un múltiple exacte del període: la màquina torna a la fase inicial
              if (endT === null) { endT = (Math.floor(boomT / P) + 3) * P; }
              if (t >= endT - dt * 1.5) api.finish(0);
              const mt = c; prevC = mt; old = caps; caps = mech.build(mt, power, t);
            } else {
              const r = radius(), h = dt / SUB, c0 = prevC;
              for (let s = 1; s <= SUB; s++) { old = caps; prevC = lerp(c0, c, s / SUB); caps = mech.build(prevC, power, t0 + h * s); physics(h, r); }
            }
            for (const q3 of ripples) { q3.r += q3.v * dt; q3.life -= dt * (q3.small ? 2.6 : 1.7); } ripples = ripples.filter(q3 => q3.life > 0);
          },

          draw(g, t) {
            g.save(); g.translate(CX, CY);
            const e = boomT === null ? 0 : t - boomT, left = endT === null ? 9 : endT - t, r = radius(), hot = tension, warm = lerp(210, 18, clamp(hot * 1.3, 0, 1));
            const ringOn = boomT === null ? 1 : smooth(1 - (left - 0.12) / (P * 0.8)), fade = boomT === null ? 1 : clamp((left - P * 0.75) / 0.45, 0, 1);

            // Halo exterior i fons de l'arena
            const gl = (h2, a, w) => { if (a < 0.01) return; const q = g.createRadialGradient(0, 0, R, 0, 0, R + w); q.addColorStop(0, hsl(h2, 90, 60, a)); q.addColorStop(1, hsl(h2, 90, 50, 0)); g.fillStyle = q; g.beginPath(); g.arc(0, 0, R + w, 0, TAU); g.arc(0, 0, R, 0, TAU, true); g.fill(); };
            if (ringOn > 0) { g.globalAlpha = ringOn; gl(230, 0.10, 90); if (boomT === null) { gl(auraHue, aura * 0.5, 150); gl(18, hot * 0.6, 180); } const q = g.createRadialGradient(0, 0, 0, 0, 0, R); q.addColorStop(0, 'rgba(44,38,60,.42)'); q.addColorStop(1, 'rgba(24,22,34,.30)'); g.fillStyle = q; g.beginPath(); g.arc(0, 0, R, 0, TAU); g.fill(); g.globalAlpha = 1; }

            for (const q of ripples) { g.strokeStyle = hsl(q.hue, q.small ? 20 : 80, 82, clamp(q.life, 0, 1) * (q.small ? 0.5 : 0.75)); g.lineWidth = q.small ? 2 : 3 + 9 * q.life; g.save(); if (!q.small && boomT === null || q.small) { g.beginPath(); g.arc(0, 0, R, 0, TAU); g.clip(); } g.beginPath(); g.arc(q.x || 0, q.y || 0, q.r, 0, TAU); g.stroke(); g.restore(); }

            const st = state(); st.t = t; st.ph = t / P - Math.floor(t / P); st.count = balls.length; st.P = P; st.eye = balls.length ? balls[0] : { x: 0, y: 0 };
            if (mech.back) mech.back(g, st);

            const smear = boomT === null ? 0.010 : 0.012, slow = e < 0.2 ? 1 : Math.exp(-(e - 0.2) * 1.5);
            if (fade > 0) for (const b of balls) {
              const vx = b.held ? 0 : b.vx * slow, vy = b.held ? 0 : b.vy * slow, sp = Math.hypot(vx, vy), k = 1 + clamp((sp - 260) * smear / r * 0.55, 0, 1.5), size = r * (b.held ? 0.55 + 0.45 * clamp(1 - prevC, 0, 1) * 2 : 1), white = b.gen === 0;
              if (Math.abs(b.x) > W || Math.abs(b.y) > H) continue;
              const s = sprite(style, white ? 205 : b.hue, white), dir = Math.atan2(vy, vx);
              if (white && balls.length < 6) { const q = g.createRadialGradient(b.x, b.y, 0, b.x, b.y, r * 3.4); q.addColorStop(0, 'rgba(190,220,255,.55)'); q.addColorStop(1, 'rgba(190,220,255,0)'); g.globalAlpha = fade; g.fillStyle = q; g.beginPath(); g.arc(b.x, b.y, r * 3.4, 0, TAU); g.fill(); }
              g.save(); g.globalAlpha = fade * (k > 1 ? 1 / Math.sqrt(k) : 1); g.translate(b.x, b.y);
              if (k > 1.02) { g.rotate(dir); g.scale(k, 1 / Math.sqrt(k)); g.rotate(-dir); } g.rotate(b.a); const z = Math.min(size, r * 1.1); g.drawImage(s, -z, -z, 2 * z, 2 * z); g.restore();
            }
            g.globalAlpha = 1;
            mech.draw(g, st);

            // Paret de l'arena: blanca -> taronja, amb esquerdes; al final es redibuixa sola
            if (ringOn > 0) {
              const jit = hot * 3.5; g.lineWidth = 5 + hot * 5 + pulse * 2; g.lineCap = 'round'; g.strokeStyle = hot > 0 && boomT === null ? hsl(lerp(48, 14, hot), 100, lerp(92, 60, hot)) : '#fff';
              if (ringOn < 1) { g.beginPath(); g.arc(0, 0, R, -TAU / 4, -TAU / 4 + Math.PI * ringOn); g.stroke(); g.beginPath(); g.arc(0, 0, R, TAU / 4, TAU / 4 + Math.PI * ringOn); g.stroke(); }
              else { g.beginPath(); g.arc(jit * Math.sin(t * 91), jit * Math.cos(t * 83), R + (boomT === null ? hot * 5 : 0), 0, TAU); g.stroke(); }
              if (hot > 0.15 && boomT === null) {
                g.lineWidth = 3; g.strokeStyle = 'rgba(255,240,215,.95)';
                for (let i = 0; i < 22 * hot; i++) { const a = i * 2.39996, k = 12 + 26 * hot * ((i * 7 % 5) / 5 + 0.4); g.beginPath(); for (let j = -2; j <= 2; j++) { const rr = R + j / 2 * k, aa = a + (j % 2 ? 0.02 : -0.02); g.lineTo(Math.cos(aa) * rr, Math.sin(aa) * rr); } g.stroke(); }
              }
            }
            if (fade > 0) { g.globalAlpha = fade; g.lineCap = 'round'; g.lineWidth = 6; for (const d of debris) { g.strokeStyle = hsl(34, 100, 68); const x = Math.cos(d.a) * 34, y = Math.sin(d.a) * 34; g.beginPath(); g.moveTo(d.x - x, d.y - y); g.lineTo(d.x + x, d.y + y); g.stroke(); } g.globalAlpha = 1; }

            if (left < 0.4) { const z = Math.max(0, easeOut(1 - left / 0.36) * 17), s = sprite(style, 205, true), q = g.createRadialGradient(start.x, start.y, 0, start.x, start.y, z * 3.4); q.addColorStop(0, 'rgba(190,220,255,.55)'); q.addColorStop(1, 'rgba(190,220,255,0)'); g.fillStyle = q; g.beginPath(); g.arc(start.x, start.y, z * 3.4, 0, TAU); g.fill(); if (z > 0.5) g.drawImage(s, start.x - z, start.y - z, 2 * z, 2 * z); }
            g.restore();
          },

          hud(g, t) {
            const left = endT === null ? 9 : endT - t, back = left < P * 0.7, a = boomT === null ? 1 : back ? smooth(1 - left / (P * 0.7)) : clamp((left - P * 0.8) / 0.35, 0, 1);
            const hot = back ? 0 : boomT === null ? tension : 1, n = back ? 1 : shown; g.globalAlpha = a;
            const size = 124 * (1 + pulse * 0.10 * (level > 0 ? 1 : 0)) * (boomT !== null && !back ? 1 + 0.22 * Math.exp(-(t - boomT) * 6) : 1);
            api.text(g, n.toLocaleString('en-US'), CX, 318, size, hsl(lerp(48, 14, hot), 100, lerp(100, 60, hot)), 800);
            g.letterSpacing = '5px'; api.text(g, `MAX ${MAX.toLocaleString('en-US')}`, CX, 414, 34, hot > 0.1 ? hsl(12, 95, 58, 0.6 + 0.4 * Math.abs(Math.sin(t * 9))) : 'rgba(255,255,255,.5)', 700); g.letterSpacing = '0px';
            g.globalAlpha = 1;
          },
          report: () => ({ finalBalls: MAX, frozenCount: misses, winnerName: mech.name })
        };

      }
    });
  }

  // Càpsula metàl·lica compartida per les màquines
  function metal(g, x1, y1, x2, y2, r, hot = 0, glow = 0, hue = 200) {
    const L = Math.hypot(x2 - x1, y2 - y1) || 1, nx = -(y2 - y1) / L, ny = (x2 - x1) / L;
    const q = g.createLinearGradient(x1 + nx * r, y1 + ny * r, x1 - nx * r, y1 - ny * r), sat = 9 + hot * 75, h = hot > 0.02 ? 12 : 225;
    q.addColorStop(0, hsl(h, sat, 88)); q.addColorStop(0.35, hsl(h, sat, 66)); q.addColorStop(0.75, hsl(h, sat, 44)); q.addColorStop(1, hsl(h, sat, 30));
    g.lineCap = 'round'; if (glow > 0.02) { g.strokeStyle = hsl(hue, 100, 70, glow * 0.8); g.lineWidth = r * 2 + 12; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); }
    g.strokeStyle = q; g.lineWidth = r * 2; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = Math.max(1.5, r * 0.18); g.beginPath(); g.moveTo(x1 + nx * r * 0.5, y1 + ny * r * 0.5); g.lineTo(x2 + nx * r * 0.5, y2 + ny * r * 0.5); g.stroke();
  }
  const bolt = (g, x, y, r = 5) => { g.fillStyle = '#1b1c24'; g.beginPath(); g.arc(x, y, r + 2, 0, TAU); g.fill(); g.fillStyle = '#eef'; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); };
  Object.assign(window.BounceLab, { trap, metal, bolt, smooth });
})();
