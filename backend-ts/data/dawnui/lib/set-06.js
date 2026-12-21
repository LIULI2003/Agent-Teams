/* Set 06 — Mechanisms. 36 interactive micro-interactions, each borrowing a mechanism from another
   field (machinery, paper craft, nature, optics, music & dance, games & everyday life).

   Every component is a real state machine driven by pointer input. In a tile a ghost finger
   operates it through the same input path; in the zoom viewer the user takes over on hover and the
   demo resumes after 4 s of idle, from whatever state was left. Motion that a hand touches is
   physical (retargetable springs keep velocity when interrupted). All time runs on one engine clock
   that only advances while the set is shown. */
{
const def = UIM.addSet({
  id: '06',
  no: '03',
  name: { en: 'Mechanisms', zh: '机制' },
  credit: {
    en: 'Mechanisms · 36 interactive micro-interactions · open a card and try it',
    zh: '机制合集 · 36 个可操作的微交互 · 放大卡片亲手试试',
  },
});

// ───────────────────────────── kit
const TAU = Math.PI * 2, D2R = Math.PI / 180, R2D = 180 / Math.PI;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const EASE = {
  mj: t => t * t * t * (10 + t * (-15 + 6 * t)),          // minimum-jerk: how a hand moves
  in: t => t * t * t,
  out: t => 1 - Math.pow(1 - t, 3),
  lin: t => t,
};
const mixHex = (a, b, t) => {
  const p = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const A = p(a), B = p(b);
  return `rgb(${A.map((v, i) => Math.round(lerp(v, B[i], t))).join(',')})`;
};

/* Damped spring with response (s) and damping ratio, like UIKit / SwiftUI. Retargeting keeps
   the current velocity, so interrupted motion stays continuous. */
class Spring {
  constructor(v = 0, response = .35, damping = .8) { this.v = this.t = v; this.vel = 0; this.tune(response, damping); }
  tune(response, damping) { this.k = (TAU / response) ** 2; this.c = 2 * damping * TAU / response; return this; }
  to(t, vel) { this.t = t; if (vel !== undefined) this.vel = vel; return this; }
  jump(v) { this.v = this.t = v; this.vel = 0; return this; }
  step(dt) {
    if (this.v === this.t && this.vel === 0) return this.v;
    const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
    for (let i = 0; i < n; i++) { this.vel += (-this.k * (this.v - this.t) - this.c * this.vel) * h; this.v += this.vel * h; }
    if (Math.abs(this.v - this.t) < 2e-4 && Math.abs(this.vel) < 2e-3) { this.v = this.t; this.vel = 0; }
    return this.v;
  }
  get rest() { return this.v === this.t && this.vel === 0; }
}

// ───────────────────────────── engine: one clock, waits, ghost demos
let NOW = 0, started = false;
const LIVE = [], WAITS = [];
const ABORT = Symbol('abort');
const later = ms => new Promise(res => WAITS.push({ at: NOW + ms / 1000, res }));
function engine() {
  if (started) return;
  started = true;
  let last = null;
  tick(t => {
    const dt = last == null ? 1 / 60 : clamp(t - last, 0, .05);
    last = t;
    NOW += dt;
    for (let i = 0; i < WAITS.length; i++) if (WAITS[i].at <= NOW) { WAITS[i].res(); WAITS.splice(i--, 1); }
    for (const c of LIVE) c._frame(dt);
  });
}

/* velocity of a pointer (px/s), smoothed over ~50 ms and decayed when the pointer stops */
const tracker = () => {
  let px = 0, py = 0, pt = 0, vx = 0, vy = 0;
  return {
    reset(p) { px = p.x; py = p.y; pt = NOW; vx = vy = 0; },
    add(p) {
      const dt = NOW - pt;
      if (dt < 1e-4) return;
      const a = 1 - Math.exp(-dt / .05);
      vx = lerp(vx, (p.x - px) / dt, a); vy = lerp(vy, (p.y - py) / dt, a);
      px = p.x; py = p.y; pt = NOW;
    },
    get v() { const k = Math.exp(-(NOW - pt) / .08); return { x: vx * k, y: vy * k }; },
  };
};

/* A live component: a root of fixed logical size, pointer routing in local coordinates, a ghost
   finger, a demo script and a per-frame hook. */
function mk(stage, W, H, cls) {
  engine();
  const root = $('div', 'g6 ' + cls);
  root.style.width = W + 'px';
  root.style.height = H + 'px';
  stage.append(root);
  const ghost = $('i', 'g6-ghost');
  root.append(ghost);
  const c = {
    root, W, H, h: {}, frame: null, demoFn: null, token: 0, running: false, down: false, zoomed: false,
    idleAt: .4 + Math.random() * .9, gx: W * .72, gy: H * .82, gp: false, tw: null,
    html(s) { ghost.insertAdjacentHTML('beforebegin', s); },
    add(...els) { els.forEach(e => root.insertBefore(e, ghost)); },
    q: s => root.querySelector(s),
    qa: s => [...root.querySelectorAll(s)],
    demo(fn) { c.demoFn = fn; },
  };
  const inZoom = () => !!root.closest('.z-inner');
  const pt = e => {
    const r = root.getBoundingClientRect();
    return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
  };
  const placeGhost = () => {
    ghost.style.transform = `translate(${c.gx.toFixed(2)}px, ${c.gy.toFixed(2)}px)`;
    ghost.classList.toggle('p', c.gp);
  };
  const takeover = () => {
    if (c.running) {
      c.token++;
      c.running = false;
      c.tw = null;
      ghost.classList.remove('on');
      if (c.gp) { c.gp = false; c.h.up?.({ x: c.gx, y: c.gy }, null); }
    }
    c.idleAt = NOW + 4;
  };
  root.addEventListener('pointerdown', e => {
    if (!inZoom()) return; // in a tile a click opens the zoom viewer
    e.stopPropagation();
    if (!e.target.closest('input')) e.preventDefault();
    takeover();
    c.down = true;
    try { root.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    c.h.down?.(pt(e), e);
  });
  root.addEventListener('pointermove', e => {
    if (!inZoom()) return;
    takeover();
    const p = pt(e);
    if (c.down) c.h.move?.(p, e); else c.h.hover?.(p, e);
  });
  const end = e => {
    if (!c.down) return;
    c.down = false;
    takeover();
    c.h.up?.(pt(e), e);
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  root.addEventListener('pointerleave', () => { if (!c.down && !c.running) c.h.leave?.(); });
  root.addEventListener('click', e => { if (inZoom()) e.stopPropagation(); });

  c._frame = dt => {
    const z = inZoom();
    if (z !== c.zoomed) {
      c.zoomed = z;
      if (!z) { // back in a tile: let go and resume the demo
        if (c.down) { c.down = false; c.h.up?.({ x: c.gx, y: c.gy }, null); }
        c.h.leave?.();
        c.idleAt = Math.min(c.idleAt, NOW + .3);
      }
    }
    if (c.tw) {
      const w = c.tw, u = clamp((NOW - w.t0) / w.dur), [x, y] = w.f(w.e(u));
      c.gx = x; c.gy = y;
      placeGhost();
      const p = { x, y };
      if (c.gp) c.h.move?.(p, null); else c.h.hover?.(p, null);
      if (u >= 1) { c.tw = null; w.res(); }
    }
    if (!c.running && c.demoFn && !c.down && NOW >= c.idleAt) run();
    c.frame?.(dt);
  };

  async function run() {
    const tok = ++c.token;
    c.running = true;
    placeGhost();
    ghost.classList.add('on');
    const chk = () => { if (tok !== c.token) throw ABORT; };
    const g = {
      async wait(ms) { chk(); await later(ms); chk(); },
      async path(f, ms, e = EASE.mj) { chk(); await new Promise(res => (c.tw = { f, e, t0: NOW, dur: Math.max(.016, ms / 1000), res })); chk(); },
      to(x, y, ms) {
        const x0 = c.gx, y0 = c.gy, d = Math.hypot(x - x0, y - y0);
        return g.path(u => [lerp(x0, x, u), lerp(y0, y, u)], ms ?? 240 + d * 3.2);
      },
      async down() { chk(); c.gp = true; placeGhost(); c.h.down?.({ x: c.gx, y: c.gy }, null); await later(30); chk(); },
      async up() { chk(); c.gp = false; placeGhost(); c.h.up?.({ x: c.gx, y: c.gy }, null); await later(30); chk(); },
      async tap(x, y, hold = 90) { await g.to(x, y); await g.down(); await g.wait(hold); await g.up(); },
      /* drag through points (absolute), timed as one hand movement */
      async drag(pts, ms, e = EASE.mj) {
        const P = [[c.gx, c.gy], ...pts], L = [0];
        for (let i = 1; i < P.length; i++) L.push(L[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
        const tot = L[L.length - 1] || 1;
        await g.path(u => {
          const d = u * tot;
          let i = 1;
          while (i < P.length - 1 && L[i] < d) i++;
          const k = (d - L[i - 1]) / ((L[i] - L[i - 1]) || 1);
          return [lerp(P[i - 1][0], P[i][0], k), lerp(P[i - 1][1], P[i][1], k)];
        }, ms, e);
      },
      get x() { return c.gx; },
      get y() { return c.gy; },
    };
    try { for (;;) await c.demoFn(g); } catch (err) { if (err !== ABORT) console.error('[06]', cls, err); }
  }

  LIVE.push(c);
  return c;
}

/* A canvas that stays sharp at any zoom: its backing store follows its on-screen size. */
function canvas(c, W, H, cls = '') {
  const el = $('canvas', 'g6-cv ' + cls);
  el.style.width = W + 'px';
  el.style.height = H + 'px';
  c.add(el);
  const ctx = el.getContext('2d');
  let k = 0, n = 0;
  return {
    el, ctx,
    begin(force) {
      if (n++ % 30 === 0 || force) {
        const r = el.getBoundingClientRect();
        const nk = clamp(Math.round(r.width / W * devicePixelRatio * 2) / 2 || 2, 1, 4);
        if (nk !== k) { k = nk; el.width = Math.round(W * k); el.height = Math.round(H * k); }
      }
      ctx.setTransform(k, 0, 0, k, 0, 0);
      ctx.clearRect(0, 0, W, H);
      return ctx;
    },
  };
}

/* Roll a text slot to new HTML: the old line leaves, the new one enters from the direction of change. */
function roll(slot, html, dir = 1) {
  const old = slot.lastElementChild;
  const nu = $('span', 'g6-r', html);
  slot.append(nu);
  nu.animate([{ transform: `translateY(${dir * 70}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
    { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
  if (old) {
    old.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${-dir * 70}%)`, opacity: 0 }],
      { duration: 200, easing: 'ease-in', fill: 'forwards' }).onfinish = () => old.remove();
  }
}
const setText = (slot, html) => { slot.replaceChildren($('span', 'g6-r', html)); };

/* ═════════════════════════════ Row 1 · Machinery 机械 ═════════════════════════════ */

// 01 ─ Gear Pairing: connect by meshing — the gear turns itself to find the teeth, then is driven
def('Gear Pairing', '齿轮配对',
  'Pair a device by meshing gears: bring the earbuds close and their gear turns itself to find the teeth, then runs with the phone. Pull it away to disconnect.',
  '像齿轮啮合一样配对设备：把耳机齿轮靠近，它会自己转动对准齿位，然后跟着手机一起转；拉开即断开。',
  s => {
    const c = mk(s, 150, 120, 'gp');
    const MOD = 3.2, NA = 14, NB = 9, RA = MOD * NA / 2, RB = MOD * NB / 2, D = RA + RB;
    const AX = 46, AY = 52, REST = [124, 52];
    const gear = (n, r) => {
      const ro = r + MOD * .9, ri = r - MOD * 1.1, p = TAU / n, P = (a, rr) => `${(rr * Math.cos(a)).toFixed(2)} ${(rr * Math.sin(a)).toFixed(2)}`;
      let d = '';
      for (let k = 0; k < n; k++) {
        const a = k * p;
        d += `${k ? 'L' : 'M'}${P(a - p * .3, ri)}L${P(a - p * .16, ro)}L${P(a + p * .16, ro)}L${P(a + p * .3, ri)}`;
      }
      const holes = [0, 1, 2].map(k => { const a = k * TAU / 3 + .5, h = r * .5; return `<circle cx="${(h * Math.cos(a)).toFixed(2)}" cy="${(h * Math.sin(a)).toFixed(2)}" r="${(r * .17).toFixed(2)}"/>`; }).join('');
      return `<path d="${d}Z"/><g class="hl">${holes}<circle r="${(r * .16).toFixed(2)}"/></g>`;
    };
    c.html(`<svg class="gp-svg" viewBox="0 0 150 120" width="150" height="120"><circle class="gp-zone" cx="${AX}" cy="${AY}" r="${D}"/>
      <g class="gp-a">${gear(NA, RA)}</g><g class="gp-b">${gear(NB, RB)}</g></svg>
      <span class="gp-l a" style="left:${AX}px">${T('Phone', '手机')}</span><span class="gp-l b">${T('Earbuds', '耳机')}</span><div class="gp-st"></div>`);
    const ga = c.q('.gp-a'), gb = c.q('.gp-b'), lb = c.q('.gp-l.b'), st = c.q('.gp-st'), zone = c.q('.gp-zone');
    const bx = new Spring(REST[0], .42, .78), by = new Spring(REST[1], .42, .78), steer = new Spring(0, .18, .8);
    let thA = 0, thB = 0, mode = 'free', drag = null, msg = '';
    const say = (en, zh) => { if (msg === en) return; msg = en; roll(st, T(en, zh)); };
    say('Drag the earbuds to pair', '把耳机拖过来配对');
    // the angle B must have to mesh with A along the line of centres φ (radians)
    const meshAngle = phi => phi + Math.PI + Math.PI / NB - (thA - phi) * NA / NB;
    const nearest = (target, cur) => { const p = TAU / NB; return target + p * Math.round((cur - target) / p); };
    const engage = () => { mode = 'on'; say('Connected', '已连接'); c.root.classList.add('on'); zone.animate([{ opacity: .9 }, { opacity: 0 }], { duration: 500 }); };
    const release = () => { mode = 'free'; say('Disconnected', '已断开'); c.root.classList.remove('on'); };
    c.h.down = p => { if (Math.hypot(p.x - bx.v, p.y - by.v) < 24) drag = { dx: bx.v - p.x, dy: by.v - p.y, p0: p, moved: 0 }; };
    c.h.move = p => {
      if (!drag) return;
      drag.moved = Math.max(drag.moved, Math.hypot(p.x - drag.p0.x, p.y - drag.p0.y));
      let x = clamp(p.x + drag.dx, 16, 134), y = clamp(p.y + drag.dy, 16, 96);
      const d = Math.hypot(x - AX, y - AY), ux = (x - AX) / d, uy = (y - AY) / d;
      if (mode === 'on' && d > D + 12) release();
      const pull = mode === 'on' ? 1 : smooth(D + 18, D + 2, d);     // the field draws it onto the pitch circle
      const r = Math.max(D, lerp(d, D, pull));
      bx.jump(AX + ux * r); by.jump(AY + uy * r);
    };
    c.h.up = () => {
      if (!drag) return;
      const click = drag.moved < 3;
      drag = null;
      const d = Math.hypot(bx.v - AX, by.v - AY);
      if (click) {
        if (mode === 'on') { release(); bx.to(REST[0]); by.to(REST[1]); }
        else { bx.to(AX + D); by.to(AY); say('Pairing…', '配对中…'); }
      } else if (mode !== 'on' && d < D + 18) { const u = [(bx.v - AX) / d, (by.v - AY) / d]; bx.to(AX + u[0] * D); by.to(AY + u[1] * D); }
      else if (mode !== 'on') { bx.to(REST[0]); by.to(REST[1]); }
    };
    c.frame = dt => {
      if (!drag) { bx.step(dt); by.step(dt); }
      thA += (mode === 'on' ? 70 : 22) * D2R * dt;
      const d = Math.hypot(bx.v - AX, by.v - AY), phi = Math.atan2(by.v - AY, bx.v - AX);
      if (mode === 'on') thB = meshAngle(phi) + TAU / NB * Math.round((thB - meshAngle(phi)) / (TAU / NB));
      else {
        const k = smooth(D + 20, D + 1, d);                           // near the field, B turns to find the gap
        steer.to(k).step(dt);
        thB = lerp(thB, nearest(meshAngle(phi), thB), clamp(steer.v * dt * 14));
        if (d < D + .8 && Math.abs(thB - nearest(meshAngle(phi), thB)) < .05) engage();
        else if (d < D + 18 && d > D + .8) say('Pairing…', '配对中…');
      }
      ga.setAttribute('transform', `translate(${AX} ${AY}) rotate(${(thA * R2D).toFixed(2)})`);
      gb.setAttribute('transform', `translate(${bx.v.toFixed(2)} ${by.v.toFixed(2)}) rotate(${(thB * R2D).toFixed(2)})`);
      lb.style.transform = `translate(${bx.v.toFixed(2)}px, ${(by.v + 22).toFixed(2)}px) translateX(-50%)`;
      zone.style.opacity = mode === 'on' ? 0 : (smooth(D + 40, D + 10, d) * .5).toFixed(3);
    };
    c.demo(async g => {
      await g.to(bx.v, by.v, 500);
      await g.down();
      await g.drag([[96, 60], [AX + D + 4, 54]], 1400);   // it turns itself to find the teeth
      await g.up();
      await g.wait(1800);
      await g.to(bx.v, by.v, 300);
      await g.down();
      await g.drag([[REST[0] - 4, 58]], 700);              // pull away: disconnected
      await g.up();
      await g.wait(1100);
      await g.tap(bx.v, by.v);                             // a click pairs it
      await g.wait(2000);
      await g.tap(bx.v, by.v);                             // and unpairs it
      await g.wait(1200);
    });
  },
  ['Drag the small gear onto the big one; pull it away, or click it.', '把小齿轮拖向大齿轮；再拉开，或点击它。']);

// 02 ─ Balance Poll: a vote as torque — the beam settles where the weights say
def('Balance Poll', '天平投票',
  'A two-option poll on a beam balance: every vote drops a weight in a pan and the beam tips, wobbles and settles where the votes say.',
  '用天平做二选一投票：每一票是落进托盘的砝码，横梁随之倾斜、晃动，停在票数所指的位置。',
  s => {
    const c = mk(s, 150, 124, 'bp');
    const PX = 75, PY = 26, ARM = 52, STR = 32;
    c.html(`<svg class="bp-svg" viewBox="0 0 150 124" width="150" height="124">
      <path class="bp-post" d="M${PX} ${PY}V104M${PX - 18} 106H${PX + 18}"/><circle class="bp-piv" cx="${PX}" cy="${PY}" r="3"/>
      <g class="bp-beam"><path d="M${PX - ARM} ${PY}H${PX + ARM}"/><path class="nd" d="M${PX} ${PY - 2}V${PY - 10}"/></g>
      <g class="bp-pan l"><path class="sl" d=""/><path class="dish" d="M-19 0Q0 9 19 0Z"/><g class="stk"></g></g>
      <g class="bp-pan r"><path class="sl" d=""/><path class="dish" d="M-19 0Q0 9 19 0Z"/><g class="stk"></g></g></svg>
      <div class="bp-lab l"><span>${T('Cats', '猫')}</span><b></b></div><div class="bp-lab r"><span>${T('Dogs', '狗')}</span><b></b></div>`);
    const beam = c.q('.bp-beam'), pans = c.qa('.bp-pan'), sls = c.qa('.sl'), stks = c.qa('.stk'), pcts = c.qa('.bp-lab b');
    const th = new Spring(0, 1.05, .2);
    let votes = [7, 5], shownPct = ['', ''];
    const drops = [];
    const pct = () => {
      const t = votes[0] + votes[1], a = Math.round(votes[0] / t * 100);
      [a, 100 - a].forEach((v, i) => { const s2 = `${v}%`; if (s2 !== shownPct[i]) { const up = v > (parseInt(shownPct[i]) || 0); shownPct[i] = s2; roll(pcts[i], s2, up ? 1 : -1); } });
    };
    const stack = i => { // weights in the pan; after six, the top one shows the count
      const n = votes[i], k = Math.min(n, 6);
      stks[i].innerHTML = Array.from({ length: k }, (_, j) => `<rect x="${-7 + (j % 2) * 1.5}" y="${-4.5 - j * 3.4}" width="13" height="3" rx="1"/>`).join('');
    };
    const goal = () => .3 * Math.tanh((votes[1] - votes[0]) / 4.5);
    th.jump(goal());
    stack(0); stack(1); pct();
    const vote = i => {
      votes[i]++;
      drops.push({ i, t0: NOW });
      later(240).then(() => { stack(i); th.vel += (i ? 1 : -1) * .55; th.to(goal()); pct(); });
    };
    c.h.down = p => { if (p.y > 20 && p.y < 110) vote(p.x < PX ? 0 : 1); };
    c.frame = dt => {
      const a = th.step(dt), ca = Math.cos(a), sa = Math.sin(a);
      beam.setAttribute('transform', `rotate(${(a * R2D).toFixed(3)} ${PX} ${PY})`);
      [-1, 1].forEach((sd, i) => {
        const ex = PX + sd * ARM * ca, ey = PY + sd * ARM * sa;
        pans[i].setAttribute('transform', `translate(${ex.toFixed(2)} ${(ey + STR).toFixed(2)})`);
        sls[i].setAttribute('d', `M0 ${-STR}L-17 0M0 ${-STR}L17 0`);
      });
      for (let k = drops.length - 1; k >= 0; k--) { // a weight falling into its pan
        const d = drops[k], u = (NOW - d.t0) / .24;
        let el = d.el;
        if (!el) { el = d.el = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); el.setAttribute('class', 'bp-drop'); el.setAttribute('width', 13); el.setAttribute('height', 3); el.setAttribute('rx', 1); pans[d.i].append(el); }
        if (u >= 1) { el.remove(); drops.splice(k, 1); continue; }
        el.setAttribute('x', -6.5);
        el.setAttribute('y', (-60 + 56 * u * u - Math.min(votes[d.i], 6) * 3.4).toFixed(2));
      }
    };
    c.demo(async g => {
      const L = [PX - ARM, PY + STR], R = [PX + ARM, PY + STR];
      for (let k = 0; k < 3; k++) { await g.tap(...R, 60); await g.wait(260); }
      await g.wait(1200);
      for (let k = 0; k < 4; k++) { await g.tap(...L, 50); await g.wait(110); }
      await g.wait(1800);
      if (votes[0] + votes[1] > 26) { votes = [7, 5]; stack(0); stack(1); th.to(goal()); pct(); await g.wait(1200); }
    });
  },
  ['Click a pan to vote for it.', '点击托盘为它投票。']);

// 03 ─ Escapement Hold: a destructive action that advances only in ticks while held, and unwinds
def('Escapement Hold', '擒纵确认',
  'Hold to delete: progress only advances in escapement ticks while you hold, and the mainspring unwinds it if you let go.',
  '按住删除：按住时进度像擒纵机构一样一拍一拍前进，松手后发条把它倒卷回去。',
  s => {
    const c = mk(s, 150, 100, 'eh');
    const teeth = Array.from({ length: 12 }, (_, i) => {
      const a = i * 30 * D2R, b = (i * 30 + 18) * D2R;
      return `M${(10 + 6 * Math.sin(a)).toFixed(2)} ${(10 - 6 * Math.cos(a)).toFixed(2)}L${(10 + 9 * Math.sin(b)).toFixed(2)} ${(10 - 9 * Math.cos(b)).toFixed(2)}`;
    }).join('');
    const icon6 = `<span class="eh-ic"><svg class="eh-wh" viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="10" r="6"/><path d="${teeth}"/><circle cx="10" cy="10" r="1.6" class="hub"/></svg>
      <svg class="eh-pa" viewBox="0 0 20 20" width="20" height="20"><path d="M4.5 4.5L10 1.5L15.5 4.5"/></svg></span>`;
    const notches = Array.from({ length: 8 }, () => '<i></i>').join('');
    c.html(`<div class="eh-btn"><div class="eh-l base">${icon6}<span class="eh-t"></span></div>
      <div class="eh-l over">${icon6}<span class="eh-t"></span></div><div class="eh-n">${notches}</div></div>
      <div class="eh-hint"></div>`);
    const btn = c.q('.eh-btn'), over = c.q('.over'), tx = c.qa('.eh-t'), whs = c.qa('.eh-wh'), pas = c.qa('.eh-pa'), hint = c.q('.eh-hint');
    const nts = c.qa('.eh-n i');
    const TOTAL = 8, PERIOD = .23;
    const p = new Spring(0, .09, .82), pal = new Spring(0, .09, .55);
    let state = 'idle', hold = false, ticks = 0, nextT = 0, doneAt = 0, lab = '', hl = '';
    const say = (en, zh) => { const k = en; if (k === lab) return; lab = k; tx.forEach(t => (t.innerHTML = T(en, zh))); };
    const tip = (en, zh) => { if (en === hl) return; hl = en; roll(hint, T(en, zh)); };
    say('Hold to delete', '按住删除');
    setText(hint, T('8 ticks · let go to cancel', '共 8 拍 · 松手即取消'));
    hl = '8 ticks · let go to cancel';
    c.h.down = () => {
      if (state === 'done') { btn.animate([0, -3, 3, 0].map(x => ({ transform: `translateX(${x}px)` })), { duration: 240 }); return; }
      hold = true;
      state = 'hold';
      ticks = Math.floor(p.v + 1e-3);           // pick up where the unwinding is
      nextT = NOW + .16;
      say('Keep holding', '继续按住');
    };
    c.h.up = () => {
      if (!hold) return;
      hold = false;
      if (state !== 'hold') return;
      state = 'unwind';
      if (ticks === 0) tip('Keep holding — it takes 8 ticks', '要按住 8 拍才会删除');
      else tip('Cancelled — unwinding', '已取消 · 正在回卷');
      ticks = 0;
      p.tune(.6, 1).to(0);
      say('Hold to delete', '按住删除');
    };
    c.frame = dt => {
      if (state === 'hold' && hold && NOW >= nextT) {
        ticks++;
        nextT += PERIOD;
        p.tune(.09, .82).to(ticks);
        pal.to(ticks % 2 ? 1 : -1);
        btn.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(.8px)' }, { transform: 'none' }], { duration: 90 });
        if (ticks >= TOTAL) {
          state = 'done'; doneAt = NOW; hold = false;
          say('Deleted', '已删除');
          tip('Account deleted', '账号已删除');
        } else tip(`${TOTAL - ticks} more`, `还差 ${TOTAL - ticks} 拍`);
      }
      if (state === 'done' && NOW - doneAt > 2.6) { // demo reset; the real action is final
        state = 'unwind';
        ticks = 0;
        p.tune(.7, 1).to(0);
        say('Hold to delete', '按住删除');
        tip('8 ticks · let go to cancel', '共 8 拍 · 松手即取消');
      }
      if (state === 'unwind' && p.rest) { state = 'idle'; pal.to(0); }
      p.step(dt); pal.step(dt);
      const f = clamp(p.v / TOTAL);
      over.style.clipPath = `inset(0 ${((1 - f) * 100).toFixed(2)}% 0 0 round 22px)`;
      whs.forEach(w => (w.style.transform = `rotate(${(p.v * 30).toFixed(2)}deg)`));
      pas.forEach(w => (w.style.transform = `rotate(${(pal.v * 14).toFixed(2)}deg)`));
      nts.forEach((n, i) => n.classList.toggle('on', i < Math.round(p.v)));
    };
    c.demo(async g => {
      await g.tap(75, 40, 80);                 // a quick tap is not enough
      await g.wait(1300);
      await g.to(75, 40, 300);
      await g.down();
      await g.wait(1000);                       // four ticks …
      await g.up();                             // … and let go: it unwinds
      await g.wait(1300);
      await g.to(75, 40, 300);
      await g.down();
      await g.wait(2000);                       // all eight
      await g.up();
      await g.wait(2900);
    });
  },
  ['Press and hold the button. Let go early to cancel.', '按住按钮不放，中途松手即可取消。']);

// 04 ─ Geneva Pager: paging with a Geneva drive — continuous turning in, intermittent steps out
def('Geneva Pager', '槽轮翻页',
  'A photo pager driven by a Geneva mechanism: each turn of the driver indexes exactly one page with a smooth start and stop, then dwells. Taps queue turns.',
  '由槽轮机构驱动的翻页：主动轮每转一圈，恰好拨动一页，起停平顺，随后停歇锁定；连续点击会排队转动。',
  s => {
    const c = mk(s, 150, 122, 'gv');
    const SL = [['Dunes', '沙丘', '<path d="M0 44Q30 26 60 40T120 34V62H0Z"/><path class="b" d="M0 52Q40 38 80 50T120 48V62H0Z"/><circle cx="90" cy="16" r="7"/>'],
      ['Pier', '栈桥', '<path d="M0 40H120V62H0Z" class="b"/><path d="M18 38H102" class="ln"/><path d="M30 38V48M50 38V48M70 38V48M90 38V48" class="ln"/><circle cx="28" cy="16" r="6"/>'],
      ['Forest', '森林', '<path d="M8 56L24 18L40 56ZM34 56L52 10L70 56ZM62 56L80 22L98 56ZM90 56L106 28L122 56Z"/>'],
      ['City', '城市', '<path d="M6 62V30H22V62ZM26 62V16H42V62ZM46 62V36H60V62ZM64 62V22H82V62ZM86 62V40H100V62ZM104 62V26H118V62Z"/>']];
    const slide = ([en, zh, art]) => `<div class="gv-s"><svg viewBox="0 0 120 62" width="120" height="62">${art}</svg><span>${T(en, zh)}</span></div>`;
    const A = 13, CC = A * Math.SQRT2, DXc = 52, GY = 98;    // crank radius, centre distance (n = 4)
    const slots = [0, 1, 2, 3].map(k => `<rect x="${(CC - A - 3).toFixed(2)}" y="-2" width="${(A + 5).toFixed(2)}" height="4" rx="2" transform="rotate(${k * 90 + 180})"/>`).join('');
    const scallops = [0, 1, 2, 3].map(k => { const a = (k * 90 + 225) * D2R; return `<circle cx="${(CC * Math.cos(a)).toFixed(2)}" cy="${(CC * Math.sin(a)).toFixed(2)}" r="${(A * .78).toFixed(2)}"/>`; }).join('');
    c.html(`<div class="gv-win"><div class="gv-strip">${SL.map(slide).join('')}${slide(SL[0])}</div><i class="gv-ch l">${icon('chevL', 12, { sw: 2.6 })}</i><i class="gv-ch r">${icon('chevR', 12, { sw: 2.6 })}</i></div>
      <svg class="gv-mech" viewBox="0 0 150 30" width="150" height="30" style="top:${GY - 15}px">
        <g transform="translate(${DXc + CC} 15)"><g class="gv-wheel"><circle r="${(A * 1.05).toFixed(2)}" class="w"/><g class="cut">${slots}${scallops}</g></g></g>
        <g transform="translate(${DXc} 15)"><g class="gv-drv"><circle r="${(A * .55).toFixed(2)}" class="lock"/><path class="arm" d="M0 0H${A}"/><circle cx="${A}" r="2.1" class="pin"/></g></g>
      </svg><div class="gv-dots"><i></i><i></i><i></i><i></i></div>`);
    const strip = c.q('.gv-strip'), wheel = c.q('.gv-wheel'), drv = c.q('.gv-drv'), dots = c.qa('.gv-dots i'), win = c.q('.gv-win');
    let alpha = 180, target = 180, shownDot = -1;     // driver angle (deg); 180 = in the middle of a dwell
    const geneva = a => { // Geneva wheel angle for a driver angle: indexes 90° while the pin is in a slot
      const rev = Math.floor((a + 45) / 360), loc = a - rev * 360;
      const b = loc <= 45 ? Math.atan2(A * Math.sin(loc * D2R), CC - A * Math.cos(loc * D2R)) * R2D : 45;
      return rev * 90 + b;
    };
    c.h.down = p => {
      if (p.y > 70) return;
      const d = p.x < 75 ? -1 : 1;
      target += 360 * d;
      if (Math.abs(target - alpha) > 360 * 4) target -= 360 * d;   // at most four turns queued
      win.animate([{ transform: `translateX(${d * -2}px)` }, { transform: 'none' }], { duration: 160 });
    };
    c.frame = dt => {
      if (alpha !== target) { // the driver turns steadily through a slot and hurries through the dwell
        const loc = (((alpha + 45) % 360) + 360) % 360 - 45, inSlot = loc <= 45 && loc >= -45;
        const v = (inSlot ? 300 : 1000) * dt, d = target - alpha;
        alpha = Math.abs(d) <= v ? target : alpha + Math.sign(d) * v;
      }
      const G = geneva(alpha), page = (G - 45) / 90, m = ((page % 4) + 4) % 4;
      strip.style.transform = `translateX(${(-m * 120).toFixed(2)}px)`;
      wheel.setAttribute('transform', `rotate(${(-G).toFixed(2)})`);
      drv.setAttribute('transform', `rotate(${alpha.toFixed(2)})`);
      const k = Math.round(m) % 4;
      if (k !== shownDot) { shownDot = k; dots.forEach((e, i) => e.classList.toggle('on', i === k)); }
    };
    c.demo(async g => {
      await g.tap(112, 36);
      await g.wait(1300);
      await g.tap(112, 36, 60); await g.wait(90); await g.tap(112, 36, 60);   // two quick taps queue two turns
      await g.wait(2200);
      await g.tap(38, 36);                                                    // back one
      await g.wait(1600);
    });
  },
  ['Click the right or left half of the photo.', '点击照片右半边或左半边。']);

// 05 ─ Push Latch: push-to-open, push-to-close, with the heart-shaped cam that makes it possible
def('Push Latch', '按压弹出',
  'A push-push latch, as on a cabinet: push to release the tray of actions, push again to latch it. The pin traces the heart cam.',
  '像柜门的按压弹出锁：按一下弹出操作托盘，再按一下收回锁住。小销沿心形凸轮走完一圈。',
  s => {
    const c = mk(s, 140, 116, 'pl6');
    const HEART = 'M12 7C12 7 13.5 3.5 16.5 3.5C19.5 3.5 21 6 21 8.5C21 13 15 17 12 20C9 17 3 13 3 8.5C3 6 4.5 3.5 7.5 3.5C10.5 3.5 12 7 12 7Z';
    c.html(`<div class="pl6-tray">${['share', 'copy', 'trash'].map(n => `<b class="pl6-a">${icon(n, 15, { sw: 1.9 })}</b>`).join('')}</div>
      <div class="pl6-front"><span class="pl6-t">${T('Actions', '操作')}</span><i class="pl6-grip"></i>
      <svg class="pl6-cam" viewBox="0 0 24 26" width="24" height="26"><path class="hp" d="${HEART}"/><path class="st" d="M12 20V25"/><circle class="pin" r="1.7" cx="12" cy="7"/></svg></div>`);
    const front = c.q('.pl6-front'), acts = c.qa('.pl6-a'), heart = c.q('.hp'), pin = c.q('.pin');
    const LEN = heart.getTotalLength();
    const FY = 62, OPEN = -50;
    const fy = new Spring(0, .4, .62), ps = new Spring(0, .3, .9), stem = new Spring(0, .25, .9);
    const pop = acts.map(() => new Spring(0, .32, .6));
    let state = 'closed', pressed = false, hov = -1;
    const frontHit = p => p.x > 10 && p.x < 130 && p.y > FY + fy.v && p.y < FY + fy.v + 40;
    c.h.down = p => {
      if (state === 'open' && !frontHit(p)) { // a tray action
        const i = acts.findIndex((a, k) => Math.abs(p.x - (34 + k * 36)) < 16 && Math.abs(p.y - (FY + 20)) < 16);
        if (i >= 0) acts[i].animate([{ transform: 'scale(.8)' }, { transform: 'scale(1.12)' }, { transform: 'none' }], { duration: 300 });
        return;
      }
      if (!frontHit(p)) return;
      pressed = true;
      fy.tune(.16, .9).to(3);                                   // push in, past the latch
      if (state === 'closed') { state = 'pc'; ps.to(.2); }
      else if (state === 'open') { state = 'po'; stem.to(0); ps.jump(.5).to(.8); pop.forEach(s => s.to(0)); }
    };
    c.h.up = () => {
      if (!pressed) return;
      pressed = false;
      if (state === 'pc') { // released: the pin leaves the notch and the spring pushes the front out
        state = 'open';
        fy.tune(.42, .6).to(OPEN);
        ps.to(.5); stem.to(1);
        pop.forEach((s, i) => later(70 + i * 55).then(() => state === 'open' && s.to(1)));
      } else if (state === 'po') { // released: the pin drops into the notch, latched
        state = 'closed';
        fy.tune(.22, .75).to(0);
        ps.to(1);
      }
    };
    c.h.hover = p => { hov = state === 'closed' && frontHit(p) ? 1 : -1; };
    c.h.leave = () => { hov = -1; };
    c.frame = dt => {
      fy.step(dt); ps.step(dt); stem.step(dt);
      if (ps.rest && ps.v >= 1) ps.jump(0);
      const lift = hov > 0 && !pressed && state === 'closed' ? -1.5 : 0;
      front.style.transform = `translateY(${(fy.v + lift).toFixed(2)}px)`;
      const pt = heart.getPointAtLength((((ps.v % 1) + 1) % 1) * LEN);
      pin.setAttribute('cx', pt.x.toFixed(2));
      pin.setAttribute('cy', (pt.y + 5 * stem.v).toFixed(2));
      acts.forEach((a, i) => {
        const v = pop[i].step(dt);
        a.style.transform = `translateY(${((1 - v) * 8).toFixed(2)}px) scale(${(.6 + .4 * v).toFixed(3)})`;
        a.style.opacity = clamp(v * 1.4).toFixed(3);
      });
    };
    c.demo(async g => {
      await g.tap(56, FY + fy.v + 20, 140);                    // push: it pops open
      await g.wait(900);
      await g.tap(70, FY + 20, 80);                            // use an action
      await g.wait(800);
      await g.tap(56, FY + OPEN + 20, 160);                    // push again: latched
      await g.wait(1600);
    });
  },
  ['Click the panel to open it; click again to close.', '点击面板弹出，再点一次收回。']);

// 06 ─ Ratchet Refresh: pull-to-refresh with a ratchet that clicks per tooth and a pawl that locks
def('Ratchet Refresh', '棘轮刷新',
  'Pull to refresh with a ratchet: a gear clicks one tooth at a time; past the pawl it locks and spins. Let go early and it unwinds.',
  '带棘轮的下拉刷新：齿轮一齿一齿地咔哒转动，越过棘爪就锁住开始旋转；提前松手则倒转复原。',
  s => {
    const c = mk(s, 132, 126, 'rr');
    const T10 = Array.from({ length: 10 }, (_, i) => {
      const a = i * 36 * D2R, b = (i * 36 + 26) * D2R, r0 = 6, r1 = 9.5;
      return `L${(r1 * Math.sin(a)).toFixed(2)} ${(-r1 * Math.cos(a)).toFixed(2)}L${(r0 * Math.sin(b)).toFixed(2)} ${(-r0 * Math.cos(b)).toFixed(2)}`;
    }).join('').replace(/^L/, 'M') + 'Z';
    const row = (nu = false) => `<div class="rr-row${nu ? ' nu' : ''}"><i class="av"></i><div><i></i><i class="s"></i></div></div>`;
    c.html(`<div class="rr-ph"><div class="rr-hd">${T('Inbox', '收件箱')}</div>
      <div class="rr-gap"><svg class="rr-g" viewBox="-12 -12 24 24" width="24" height="24"><path d="${T10}"/><circle r="2.2"/></svg>
      <svg class="rr-paw" viewBox="0 0 12 12" width="12" height="12"><path d="M1 10L9 4L11 7Z"/></svg><span class="rr-t"></span></div>
      <div class="rr-list">${row()}${row()}${row()}${row()}</div></div>`);
    const list = c.q('.rr-list'), gear = c.q('.rr-g'), paw = c.q('.rr-paw'), gap = c.q('.rr-gap'), tt = c.q('.rr-t');
    const ARM = 36;
    const d = new Spring(0, .36, .82), pk = new Spring(0, .07, .5);
    let state = 'idle', y0 = 0, ang = 0, tooth = 0, t0 = 0, msg = '';
    const say = (en, zh) => { if (msg === en) return; msg = en; roll(tt, T(en, zh)); };
    say('Pull to refresh', '下拉刷新');
    c.h.down = p => { if (state !== 'idle') return; state = 'pull'; y0 = p.y; };
    c.h.move = p => {
      if (state !== 'pull' && state !== 'armed') return;
      const pull = Math.max(0, p.y - y0);
      d.jump(58 * (1 - Math.exp(-pull / 62)));
      if (d.v >= ARM && state === 'pull') { state = 'armed'; paw.classList.add('lock'); say('Release to refresh', '松开刷新'); }
      if (d.v < ARM && state === 'armed') { state = 'pull'; paw.classList.remove('lock'); say('Pull to refresh', '下拉刷新'); }
    };
    c.h.up = () => {
      if (state === 'armed') { state = 'refresh'; t0 = NOW; d.to(34); say('Refreshing…', '刷新中…'); }
      else if (state === 'pull') { state = 'idle'; d.to(0); }
    };
    c.frame = dt => {
      d.step(dt); pk.step(dt);
      if (state === 'refresh') {
        ang += 330 * dt;
        if (NOW - t0 > 1.15) {
          state = 'done';
          const r = $('div', '', row(true)).firstElementChild;
          list.prepend(r);
          r.animate([{ height: '0px', opacity: 0 }, { height: '24px', opacity: 1 }], { duration: 360, easing: 'cubic-bezier(.2,.8,.2,1)' });
          while (list.children.length > 5) list.lastElementChild.remove();
          say('Updated · 1 new', '已更新 · 1 封新邮件');
          paw.classList.remove('lock');
          later(500).then(() => { d.to(0); });
        }
      } else {
        const a = d.v * 4.6, k = Math.floor(a / 36);
        if (k > tooth && state !== 'done') pk.jump(1).to(0);          // the pawl drops into the next tooth
        tooth = k;
        ang = a;
      }
      if (state === 'done' && d.v < .5 && d.rest) { state = 'idle'; say('Pull to refresh', '下拉刷新'); }
      list.style.transform = `translateY(${d.v.toFixed(2)}px)`;
      gap.style.height = d.v.toFixed(2) + 'px';
      gap.style.opacity = clamp(d.v / 16).toFixed(3);
      gear.style.transform = `rotate(${ang.toFixed(2)}deg)`;
      paw.style.transform = `rotate(${(-pk.v * 22).toFixed(2)}deg)`;
    };
    c.demo(async g => {
      await g.to(66, 52, 600);
      await g.down();
      await g.to(66, 82, 900);                 // not far enough: it unwinds
      await g.up();
      await g.wait(800);
      await g.to(66, 48, 400);
      await g.down();
      await g.to(66, 124, 1300);               // click, click, … locked
      await g.wait(300);
      await g.up();
      await g.wait(2600);
    });
  },
  ['Drag the list down and let go.', '把列表往下拉，再松手。']);

/* ═════════════════════════════ Row 2 · Paper & craft 纸艺 ═════════════════════════════ */

// 07 ─ Concertina Menu: a menu that folds like a paper concertina; every other face catches the light
def('Concertina Menu', '折页菜单',
  'A menu that unfolds like a paper concertina. Alternate panels catch the light; reversing mid-fold is seamless.',
  '像折页纸一样展开的菜单，相间的折面明暗交替；折到一半反向也能连贯衔接。',
  s => {
    const c = mk(s, 140, 128, 'cm');
    const ITEMS = [['Edit', '编辑', 'copy'], ['Share', '分享', 'share'], ['Pin', '置顶', 'bookmark'], ['Delete', '删除', 'trash']];
    c.html(`<div class="cm-hd"><span class="cm-ic">${icon('plus', 13, { sw: 2.4 })}</span><span class="cm-l">${T('Menu', '菜单')}</span>
      <span class="cm-ch">${icon('chevron', 12, { sw: 2.6 })}</span></div>
      ${ITEMS.map(([en, zh, ic]) => `<div class="cm-p"><span class="cm-pi">${icon(ic, 12, { sw: 2 })}</span><span>${T(en, zh)}</span><i class="cm-sh"></i></div>`).join('')}`);
    const hd = c.q('.cm-hd'), hic = c.q('.cm-ic'), hl = c.q('.cm-l'), ch = c.q('.cm-ch'), panels = c.qa('.cm-p'), shs = c.qa('.cm-sh');
    const PH = 24, TOP = 34;
    const f = new Spring(0, .5, .8), lift = panels.map(() => new Spring(0, .2, .7));
    let open = false, hov = -1;
    const hit = p => {
      if (p.x < 12 || p.x > 128) return -2;
      if (p.y >= 4 && p.y < 30) return -1;
      if (f.v < .85) return -2;
      const i = Math.floor((p.y - TOP) / PH);
      return i >= 0 && i < panels.length ? i : -2;
    };
    c.h.down = p => {
      const i = hit(p);
      if (i === -1) { open = !open; f.to(open ? 1 : 0); hd.animate([{ transform: 'scale(.97)' }, { transform: 'none' }], { duration: 200 }); }
      else if (i >= 0) {
        const [en, zh, ic] = ITEMS[i];
        hl.innerHTML = T(en, zh);
        hic.innerHTML = icon(ic, 13, { sw: 2.2 });
        hd.animate([{ transform: 'translateY(3px)' }, { transform: 'none' }], { duration: 260, easing: 'ease-out' });
        open = false;
        f.to(0);
      }
    };
    c.h.hover = p => { hov = hit(p); };
    c.h.leave = () => { hov = -2; };
    c.frame = dt => {
      const v = f.step(dt), a = (1 - clamp(v, 0, 1.1)) * 86, cs = Math.cos(a * D2R);
      ch.style.transform = `rotate(${(v * 180).toFixed(1)}deg)`;
      panels.forEach((el, i) => {
        const L = lift[i].to(hov === i ? 1 : 0).step(dt);
        const odd = i % 2;
        el.style.transform = `translateY(${(TOP + i * PH * cs).toFixed(2)}px) perspective(300px) rotateX(${(odd ? -a : a).toFixed(2)}deg) translateX(${(L * 3).toFixed(2)}px)`;
        el.style.opacity = v < .02 && i > 0 ? '0' : '1';
        el.style.color = `rgba(22,22,22,${clamp(v * 1.3 - .25).toFixed(3)})`;
        shs[i].style.opacity = ((1 - clamp(v)) * (odd ? .6 : .2) + (odd ? .06 : 0) - L * .05).toFixed(3);
        el.classList.toggle('hov', L > .5);
      });
    };
    c.demo(async g => {
      await g.tap(70, 17);                       // open
      await g.wait(500);
      for (let i = 0; i < 3; i++) await g.to(70, TOP + 12 + i * PH, 380);
      await g.wait(200);
      await g.down(); await g.wait(70); await g.up(); // choose "Pin"
      await g.wait(1300);
      await g.tap(70, 17);                       // open …
      await g.wait(220);
      await g.tap(70, 17);                       // … and change your mind mid-fold
      await g.wait(1400);
    });
  },
  ['Click the header, then pick an item.', '点击标题展开，再选一项。']);

// 08 ─ Peel Reveal: a sticker peeled with true page-curl geometry (the flap is a reflection)
def('Peel Reveal', '揭开贴纸',
  'Peel the sticker to reveal a code. The flap is the sticker reflected across the fold line; past halfway it comes off.',
  '揭开贴纸看到优惠码：翻起的部分是贴纸沿折线的镜像；揭过一半它就会整张脱落。',
  s => {
    const c = mk(s, 140, 106, 'pr');
    const X = 12, Y = 12, W = 116, H = 78;
    c.html(`<div class="pr-cp"><span class="pr-k">${T('Your code', '你的优惠码')}</span><b>MOTION-36</b><span class="pr-o">${T('20% off · tap to re-stick', '八折 · 点击重新贴上')}</span></div>
      <div class="pr-face"><span class="pr-big">${T('PEEL', '揭开')}</span><span class="pr-sm">${T('to reveal your code', '查看优惠码')}</span></div>
      <svg class="pr-fx" viewBox="0 0 140 106" width="140" height="106"><defs>
      <linearGradient id="prg${s.dataset.k = Math.random().toString(36).slice(2, 7)}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#9c9c9c"/><stop offset=".35" stop-color="#f2f2f2"/><stop offset="1" stop-color="#d4d4d4"/></linearGradient>
      <filter id="prb${s.dataset.k}" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.6"/></filter></defs>
      <polygon class="pr-sh" filter="url(#prb${s.dataset.k})"/><polygon class="pr-fl" fill="url(#prg${s.dataset.k})"/><path class="pr-cr"/></svg>`);
    const face = c.q('.pr-face'), sh = c.q('.pr-sh'), fl = c.q('.pr-fl'), cr = c.q('.pr-cr'), grad = c.q('linearGradient');
    const RECT = [[0, 0], [W, 0], [W, H], [0, H]];
    const REST = [W - 10, H - 10], HOVER = [W - 17, H - 16];
    const px = new Spring(REST[0], .38, .8), py = new Spring(REST[1], .38, .8);
    let state = 'stuck', drag = null, hov = false, last = '';
    const clipHalf = (poly, M, n, keep) => { // Sutherland–Hodgman against (q − M)·n ≥ 0 (keep = 1) or ≤ 0
      const side = q => keep * ((q[0] - M[0]) * n[0] + (q[1] - M[1]) * n[1]);
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const A = poly[i], B = poly[(i + 1) % poly.length], a = side(A), b = side(B);
        if (a >= 0) out.push(A);
        if ((a >= 0) !== (b >= 0)) { const t = a / (a - b); out.push([lerp(A[0], B[0], t), lerp(A[1], B[1], t)]); }
      }
      return out;
    };
    const area = P => Math.abs(P.reduce((s, q, i) => { const r = P[(i + 1) % P.length]; return s + q[0] * r[1] - r[0] * q[1]; }, 0)) / 2;
    const geo = (P) => {
      const C = [W, H], M = [(C[0] + P[0]) / 2, (C[1] + P[1]) / 2];
      let n = [C[0] - P[0], C[1] - P[1]];
      const L = Math.hypot(...n) || 1e-6;
      n = [n[0] / L, n[1] / L];
      const base = clipHalf(RECT, M, n, -1), peel = clipHalf(RECT, M, n, 1);
      const flap = peel.map(q => { const d = 2 * ((q[0] - M[0]) * n[0] + (q[1] - M[1]) * n[1]); return [q[0] - d * n[0], q[1] - d * n[1]]; });
      return { M, n, base, flap, frac: area(peel) / (W * H) };
    };
    const pts = P => P.map(q => `${(q[0] + X).toFixed(2)},${(q[1] + Y).toFixed(2)}`).join(' ');
    c.h.down = p => {
      if (state === 'off') { state = 'back'; px.tune(.5, .85).to(REST[0]); py.tune(.5, .85).to(REST[1]); return; }
      if (state !== 'stuck') return;
      drag = { dx: px.v - (p.x - X), dy: py.v - (p.y - Y) };
    };
    c.h.move = p => {
      if (!drag) return;
      px.jump(clamp(p.x - X + drag.dx, -40, W + 6));
      py.jump(clamp(p.y - Y + drag.dy, -30, H + 6));
    };
    c.h.up = () => {
      if (!drag) return;
      drag = null;
      const g = geo([px.v, py.v]);
      if (g.frac > .45) { // it comes off: carry on along the pull and flutter away
        state = 'peeling';
        const ux = px.v - W, uy = py.v - H, L = Math.hypot(ux, uy) || 1;
        px.tune(.55, .9).to(px.v + ux / L * 260); py.tune(.55, .9).to(py.v + uy / L * 260 - 30);
      } else { px.tune(.38, .62).to(REST[0]); py.tune(.38, .62).to(REST[1]); }
    };
    c.h.hover = p => { hov = Math.hypot(p.x - X - W, p.y - Y - H) < 34; };
    c.h.leave = () => { hov = false; };
    c.frame = dt => {
      if (state === 'stuck' && !drag) { const T2 = hov ? HOVER : REST; px.to(T2[0]); py.to(T2[1]); }
      px.step(dt); py.step(dt);
      if (state === 'peeling' && Math.hypot(px.v - px.t, py.v - py.t) < 40) state = 'off';
      if (state === 'back' && px.rest && py.rest) state = 'stuck';
      const key = px.v.toFixed(2) + py.v.toFixed(2) + state;
      if (key === last) return;
      last = key;
      const g = geo([px.v, py.v]);
      const gone = state === 'off' || state === 'peeling' && g.frac > .985;
      face.style.clipPath = g.base.length > 2 ? `polygon(${g.base.map(q => `${q[0].toFixed(2)}px ${q[1].toFixed(2)}px`).join(',')})` : 'polygon(0 0,0 0,0 0)';
      const op = state === 'peeling' ? clamp(1 - (g.frac - .6) / .4) : state === 'off' ? 0 : 1;
      fl.setAttribute('points', g.flap.length > 2 && !gone ? pts(g.flap) : '');
      sh.setAttribute('points', g.flap.length > 2 && !gone ? pts(g.flap.map(q => [q[0] + 2, q[1] + 3])) : '');
      fl.style.opacity = sh.style.opacity = op.toFixed(3);
      // shading runs from the crease (dark) across the flap to the tip
      grad.setAttribute('x1', (g.M[0] + X).toFixed(2)); grad.setAttribute('y1', (g.M[1] + Y).toFixed(2));
      grad.setAttribute('x2', (px.v + X).toFixed(2)); grad.setAttribute('y2', (py.v + Y).toFixed(2));
      const crease = g.flap.filter(q => Math.abs((q[0] - g.M[0]) * g.n[0] + (q[1] - g.M[1]) * g.n[1]) < .01);
      cr.setAttribute('d', crease.length === 2 && !gone ? `M${crease[0][0] + X} ${crease[0][1] + Y}L${crease[1][0] + X} ${crease[1][1] + Y}` : '');
      c.root.classList.toggle('open', state === 'off' || state === 'peeling');
    };
    c.demo(async g => {
      await g.to(X + W - 8, Y + H - 8, 600);
      await g.down();
      await g.drag([[X + W * .62, Y + H * .55]], 900);    // half-way: it lays back down
      await g.up();
      await g.wait(800);
      await g.to(X + W - 8, Y + H - 8, 400);
      await g.down();
      await g.drag([[X + W * .5, Y + H * .4], [X + 8, Y + 6]], 1100); // past half: it comes off
      await g.up();
      await g.wait(1800);
      await g.tap(X + W / 2, Y + H / 2);                  // stick it back
      await g.wait(1200);
    });
  },
  ['Drag the sticker from its corner.', '从角上拖动贴纸。']);

// 09 ─ Rubber Stamp: anticipation on press, pressure from hold time, ink density from pressure
def('Rubber Stamp', '盖章批准',
  'Approve by stamping: pressing lifts the stamp (anticipation), holding builds pressure, releasing slams it — longer holds leave darker ink.',
  '盖章批准：按下时印章先抬起蓄势，按得越久压力越大，松手落下——按得越久，印泥越浓。',
  s => {
    const c = mk(s, 150, 126, 'rs6');
    const id = 'rsi' + Math.random().toString(36).slice(2, 7);
    c.html(`<svg width="0" height="0" style="position:absolute"><filter id="${id}"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="3"/>
      <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.2 1.75"/><feComposite in="SourceGraphic" operator="in"/></filter></svg>
      <div class="rs-n"></div><div class="rs-doc"><i class="t"></i><i></i><i></i><i class="s"></i><div class="rs-marks"></div><i class="rs-shadow"></i></div>
      <div class="rs-st"><i class="k"></i><i class="nk"></i><i class="b"></i><i class="r"></i></div>`);
    const doc = c.q('.rs-doc'), marks = c.q('.rs-marks'), shadow = c.q('.rs-shadow'), st = c.q('.rs-st'), cnt = c.q('.rs-n');
    const DX = 19, DY = 44, DW = 112, DH = 72;
    const sx = new Spring(DX + DW * .62, .22, .85), sy = new Spring(DY + DH * .55, .22, .85), lift = new Spring(18, .22, .7);
    let pressing = false, t0 = 0, slam = null, n = 0, squash = 0;
    setText(cnt, T('Awaiting approval', '待审批'));
    const aim = p => { sx.to(clamp(p.x, DX + 22, DX + DW - 22)); sy.to(clamp(p.y, DY + 20, DY + DH - 18)); };
    c.h.hover = aim;
    c.h.down = p => { if (slam) return; aim(p); pressing = true; t0 = NOW; lift.tune(.22, .62).to(26); };
    c.h.move = aim;
    c.h.up = () => {
      if (!pressing) return;
      pressing = false;
      slam = { t0: NOW, from: lift.v, p: clamp((NOW - t0) / .9) };
    };
    const stampAt = (x, y, p) => {
      const m = $('div', 'rs-m', `<span>${T('APPROVED', '已批准')}</span>`);
      const rot = (Math.random() - .5) * 16;
      m.style.left = x - DX + 'px';
      m.style.top = y - DY + 'px';
      m.style.opacity = (.32 + .68 * p).toFixed(2);
      m.style.filter = `url(#${id})`;
      m.style.transform = `translate(-50%,-50%) rotate(${rot}deg)`;
      marks.append(m);
      m.animate([{ transform: `translate(-50%,-50%) rotate(${rot}deg) scale(1.12)` }, { transform: `translate(-50%,-50%) rotate(${rot}deg) scale(1)` }], { duration: 160, easing: 'ease-out' });
      while (marks.children.length > 3) marks.firstElementChild.remove();
      doc.animate([{ transform: 'translateY(1.5px)' }, { transform: 'none' }], { duration: 160 });
      n++;
      roll(cnt, n === 1 ? T('Approved', '已批准') : T(`Approved ×${n}`, `已批准 ×${n}`));
    };
    c.frame = dt => {
      sx.step(dt); sy.step(dt);
      let L;
      if (slam) {
        const u = clamp((NOW - slam.t0) / .075);
        L = lerp(slam.from, 0, u * u);
        if (u >= 1) { stampAt(sx.v, sy.v, slam.p); squash = 1; slam = null; lift.jump(0).to(18); }
      } else L = lift.step(dt);
      squash = Math.max(0, squash - dt * 7);
      const hp = pressing ? clamp((NOW - t0) / .9) : 0;
      const shake = hp > .85 ? (Math.random() - .5) * 1.2 : 0;
      st.style.transform = `translate(${(sx.v + shake).toFixed(2)}px, ${(sy.v - L).toFixed(2)}px)`;
      st.style.setProperty('--sq', (1 - .22 * squash).toFixed(3));
      st.style.setProperty('--pr', hp.toFixed(3));
      shadow.style.transform = `translate(${(sx.v - DX).toFixed(2)}px, ${(sy.v - DY).toFixed(2)}px) scale(${(1.25 - L / 40).toFixed(3)})`;
      shadow.style.opacity = (.55 - L / 70).toFixed(3);
    };
    c.demo(async g => {
      await g.to(DX + 40, DY + 34, 700);
      await g.down();
      await g.wait(200);                    // a light, quick stamp
      await g.up();
      await g.wait(900);
      await g.to(DX + 76, DY + 40, 600);
      await g.down();
      await g.wait(1000);                   // a long, firm one
      await g.up();
      await g.wait(1600);
      if (n > 4) { marks.replaceChildren(); n = 0; setText(cnt, T('Awaiting approval', '待审批')); }
    });
  },
  ['Aim, then press — hold longer for a firmer stamp.', '对准后按下，按得越久盖得越实。']);

// 10 ─ Pop-up Card: opening angle drives a V-fold pop-up — a preview you open by hand
def('Pop-up Card', '立体卡片',
  'Open the card like a pop-up book: the opening angle raises the scene, and it settles open or shut by angle and speed.',
  '像立体书一样翻开卡片：翻开的角度把场景立起来，松手后按角度和速度决定合上还是打开。',
  s => {
    const c = mk(s, 150, 112, 'pu');
    c.html(`<div class="pu-sh"></div><div class="pu-book">
      <div class="pu-pg"><svg class="pu-pop" viewBox="0 0 60 40" width="60" height="40"><circle cx="44" cy="12" r="5"/><path d="M2 40L20 14L28 24L38 10L58 40Z"/><path class="fg" d="M8 40L22 26L30 34L40 22L52 40Z"/></svg>
        <div class="pu-tx"><b>${T('Kyoto', '京都')}</b><span>${T('3 days · 2 people', '3 天 · 2 人')}</span></div></div>
      <div class="pu-cv"><div class="pu-f"><span class="pu-yr">2026</span><b>${T('Trip', '旅行')}</b><span>${T('Open me', '翻开我')}</span></div>
        <div class="pu-bk"><span>${T('Day 1 · Temples', '第一天 · 寺院')}</span><span>${T('Day 2 · Bamboo', '第二天 · 竹林')}</span><span>${T('Day 3 · Tea', '第三天 · 品茶')}</span></div></div></div>`);
    const book = c.q('.pu-book'), cv = c.q('.pu-cv'), pop = c.q('.pu-pop'), sh = c.q('.pu-sh'), ff = c.q('.pu-f');
    const u = new Spring(0, .5, .78);
    let drag = null, vt = tracker();
    c.h.down = p => { drag = { x0: p.x, u0: u.v, moved: 0 }; vt.reset(p); };
    c.h.move = p => {
      if (!drag) return;
      vt.add(p);
      drag.moved = Math.max(drag.moved, Math.abs(p.x - drag.x0));
      u.jump(clamp(drag.u0 + (drag.x0 - p.x) / 84, -.04, 1.04));
    };
    c.h.up = () => {
      if (!drag) return;
      const v = -vt.v.x / 84;
      const target = drag.moved < 3 ? (u.v > .5 ? 0 : 1) : (u.v + v * .16 > .5 ? 1 : 0);
      u.to(target, drag.moved < 3 ? 0 : v);
      drag = null;
    };
    c.frame = dt => {
      const k = drag ? u.v : u.step(dt), a = clamp(k, -.05, 1.05);
      const spine = 44 + 31 * clamp(a);
      book.style.transform = `translateX(${spine.toFixed(2)}px)`;
      cv.style.transform = `rotateY(${(-180 * a).toFixed(2)}deg)`;
      const pu = smooth(.12, .8, a);
      pop.style.transform = `perspective(160px) rotateX(${((1 - pu) * 84).toFixed(2)}deg)`;
      pop.style.opacity = clamp(pu * 3).toFixed(3);
      ff.style.filter = `brightness(${(1 - .45 * Math.sin(Math.PI * clamp(a))).toFixed(3)})`;
      sh.style.transform = `translateX(${(spine - 62 * clamp(a)).toFixed(2)}px) scaleX(${(1 + clamp(a)).toFixed(3)})`;
    };
    c.demo(async g => {
      await g.to(98, 56, 600);
      await g.down();
      await g.drag([[64, 54]], 800);           // half open: the scene starts to rise …
      await g.up();                            // … and falls shut again
      await g.wait(900);
      await g.to(100, 56, 300);
      await g.down();
      await g.drag([[40, 52]], 700);           // a confident pull: open
      await g.up();
      await g.wait(2000);
      await g.tap(60, 56);                     // a click closes it
      await g.wait(1200);
    });
  },
  ['Drag the cover to the left, or click it.', '把封面往左拖，或直接点击。']);

// 11 ─ Receipt Print: stepped paper feed, line-by-line print, tear-off; repeat payments queue
def('Receipt Print', '小票打印',
  'Payment feedback as a printed receipt: the paper feeds line by line in motor steps, then tears off. Paying again queues the next one.',
  '用一张打印小票作为付款反馈：纸张随步进电机一行一行送出，打完后撕下；再次付款会排队打印。',
  s => {
    const c = mk(s, 140, 128, 'rp6');
    const lines = [
      `<b class="c">${T('MOMENTS CAFÉ', '瞬间咖啡馆')}</b>`,
      '<span class="c d">2026-12-07 · 09:41</span>',
      `<span>${T('Flat white ×2', '澳白 ×2')}<em>64.00</em></span>`,
      `<span>${T('Croissant ×2', '可颂 ×2')}<em>48.00</em></span>`,
      `<span>${T('Water ×1', '矿泉水 ×1')}<em>16.00</em></span>`,
      '<span class="rule"></span>',
      `<b>${T('TOTAL', '合计')}<em>¥128.00</em></b>`,
      `<span class="c">${T('Thank you', '谢谢惠顾')}</span>`,
      '<span class="bar"></span>',
    ];
    const LH = 9.4, PAD = 4, FULL = lines.length * LH + PAD * 2;
    c.html(`<div class="rp-paper"><div class="rp-in">${lines.map(l => `<div class="rp-l">${l}</div>`).join('')}</div></div>
      <div class="rp-pr"><span class="rp-t">${T('Tap to pay ¥128', '轻触支付 ¥128')}</span><i class="rp-led"></i><b class="rp-q"></b><i class="rp-slot"></i></div>`);
    const paper = c.q('.rp-paper'), pr = c.q('.rp-pr'), led = c.q('.rp-led'), q = c.q('.rp-q');
    const SLOT = 96;
    let state = 'idle', hp = 0, line = 0, phase = 0, t0 = 0, queue = 0, fly = 0;
    const showQ = () => { q.textContent = queue ? '+' + queue : ''; };
    const start = () => { state = 'print'; hp = 0; line = 0; phase = 0; t0 = NOW; fly = 0; paper.classList.add('on'); };
    c.h.down = p => {
      if (p.y > SLOT - 2) {
        pr.animate([{ transform: 'scale(.97)' }, { transform: 'none' }], { duration: 200 });
        if (state === 'idle') start(); else { queue = Math.min(queue + 1, 3); showQ(); }
      } else if (state === 'ready' && p.y > SLOT - hp) { state = 'tear'; t0 = NOW; }
    };
    c.frame = dt => {
      if (state === 'print') { // stepper: a fast step per line, then a dwell while the head burns it
        const el = NOW - t0, per = .15, k = Math.floor(el / per), f = el / per - k;
        if (k >= lines.length) { state = 'ready'; hp = FULL; t0 = NOW; }
        else hp = PAD + (k + EASE.out(clamp(f / .45))) * LH + (k === lines.length - 1 ? PAD * f : 0);
        led.classList.toggle('on', Math.floor(el * 8) % 2 === 0);
      }
      if (state === 'ready') { led.classList.remove('on'); if (NOW - t0 > 1.6) { state = 'tear'; t0 = NOW; } }
      if (state === 'tear') { // torn off with a flick, up and away
        fly = clamp((NOW - t0) / .45);
        if (fly >= 1) { state = 'idle'; hp = 0; fly = 0; paper.classList.remove('on'); if (queue) { queue--; showQ(); start(); } }
      }
      paper.style.height = hp.toFixed(2) + 'px';
      paper.style.transform = `translateY(${(SLOT - hp - EASE.in(fly) * 40).toFixed(2)}px) rotate(${(fly * -7).toFixed(2)}deg)`;
      paper.style.opacity = (1 - EASE.in(fly)).toFixed(3);
    };
    c.demo(async g => {
      await g.tap(70, 112, 110);
      await g.wait(500);
      await g.tap(70, 112, 80);                 // pay again: it queues
      await g.wait(3600);
      await g.wait(2600);
    });
  },
  ['Click the printer to pay; click the receipt to tear it off.', '点打印机付款；点小票把它撕下。']);

// 12 ─ Threaded Select: ordered multi-select — a thread is sewn through the picks in order
def('Threaded Select', '穿线排序',
  'Pick stops in order and a thread is sewn through them; unpick one and the thread is pulled taut through the rest.',
  '按顺序挑选站点，一根线依次穿过它们；取消其中一个，线会被拉紧穿过其余站点。',
  s => {
    const c = mk(s, 150, 118, 'th');
    const STOPS = [['Coffee', '咖啡'], ['Gallery', '画廊'], ['Park', '公园'], ['Lunch', '午餐'], ['Museum', '博物馆'], ['Books', '书店']];
    const POS = [[28, 30], [75, 30], [122, 30], [28, 76], [75, 76], [122, 76]];
    c.html(`<svg class="th-svg" viewBox="0 0 150 118" width="150" height="118"><circle class="th-knot" cx="8" cy="8" r="2.4"/>
      ${POS.map(([x, y]) => `<circle class="th-hole" cx="${x}" cy="${y}" r="5"/>`).join('')}<path class="th-thread"/>
      ${POS.map(([x, y]) => `<circle class="th-ring" cx="${x}" cy="${y}" r="9"/>`).join('')}</svg>
      ${POS.map(([x, y], i) => `<span class="th-lab" style="left:${x}px;top:${y + 12}px">${T(...STOPS[i])}</span><b class="th-no" style="left:${x + 7}px;top:${y - 15}px"></b>`).join('')}
      <div class="th-sum"></div>`);
    const thread = c.q('.th-thread'), rings = c.qa('.th-ring'), nos = c.qa('.th-no'), sum = c.q('.th-sum');
    let order = [], verts = [{ x: new Spring(8, .3, .8), y: new Spring(8, .3, .8), id: -1, dying: false }];
    let sumN = -1;
    const relabel = () => {
      rings.forEach((r, i) => r.classList.toggle('on', order.includes(i)));
      nos.forEach((n, i) => { const k = order.indexOf(i); n.textContent = k < 0 ? '' : k + 1; n.classList.toggle('on', k >= 0); });
      if (order.length !== sumN) { sumN = order.length; roll(sum, order.length ? T(`Route · ${order.length} stop${order.length > 1 ? 's' : ''}`, `路线 · ${order.length} 站`) : T('Tap stops in order', '按顺序点选站点')); }
    };
    const toggle = i => {
      const k = order.indexOf(i);
      if (k < 0) { // sew on: the new end starts at the old end and is pulled to its eyelet
        order.push(i);
        const lastV = verts.filter(v => !v.dying).at(-1);
        const v = { x: new Spring(lastV.x.v, .34, .72), y: new Spring(lastV.y.v, .34, .72), id: i, dying: false };
        v.x.to(POS[i][0]); v.y.to(POS[i][1]);
        verts.push(v);
        rings[i].animate([{ r: 12 }, { r: 9 }], { duration: 300, easing: 'ease-out' });
      } else { // unpick: the vertex is pulled taut between its neighbours, then removed
        order.splice(k, 1);
        const vi = verts.findIndex(v => v.id === i && !v.dying), v = verts[vi];
        v.dying = true;
        const a = verts.slice(0, vi).filter(w => !w.dying).at(-1), b = verts.slice(vi + 1).find(w => !w.dying);
        const tx = b ? (a.x.t + b.x.t) / 2 : a.x.t, ty = b ? (a.y.t + b.y.t) / 2 : a.y.t;
        v.x.tune(.26, .9).to(tx); v.y.tune(.26, .9).to(ty);
      }
      relabel();
    };
    relabel();
    c.h.down = p => {
      const i = POS.findIndex(([x, y]) => Math.hypot(p.x - x, p.y - y) < 17);
      if (i >= 0) toggle(i);
    };
    c.frame = dt => {
      let moving = false;
      verts.forEach(v => { v.x.step(dt); v.y.step(dt); if (!v.x.rest || !v.y.rest) moving = true; });
      verts = verts.filter(v => !(v.dying && v.x.rest && v.y.rest));
      if (!moving && thread.dataset.n == verts.length) return;
      thread.dataset.n = verts.length;
      const P = verts.map(v => [v.x.v, v.y.v]);
      let d = `M${P[0][0].toFixed(2)} ${P[0][1].toFixed(2)}`;
      for (let i = 0; i < P.length - 1; i++) { // Catmull-Rom → cubic Bézier
        const p0 = P[i - 1] || P[i], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2] || p2;
        const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
        d += `C${c1[0].toFixed(2)} ${c1[1].toFixed(2)} ${c2[0].toFixed(2)} ${c2[1].toFixed(2)} ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
      }
      thread.setAttribute('d', d);
    };
    c.demo(async g => {
      for (const i of [2, 4, 0, 3]) { await g.tap(...POS[i]); await g.wait(420); }
      await g.wait(500);
      await g.tap(...POS[4]);              // unpick the second stop: the thread pulls taut
      await g.wait(900);
      await g.tap(...POS[5]);
      await g.wait(1300);
      for (const i of [...order].reverse()) { await g.tap(...POS[i], 60); await g.wait(200); }
      await g.wait(700);
    });
  },
  ['Click the stops in the order you want.', '按想要的顺序点选站点。']);

/* ═════════════════════════════ Row 3 · Nature 自然 ═════════════════════════════ */

// 13 ─ Liquid Dates: selected days are drops of liquid; neighbours fuse by surface tension
def('Liquid Dates', '液态日期',
  'Pick days and they become drops of liquid: neighbouring days fuse into one capsule, and removing a middle day pinches the stay in two.',
  '选中的日子变成液滴：相邻的日子因表面张力融成一个胶囊；取消中间的一天，行程会被掐成两段。',
  s => {
    const c = mk(s, 150, 118, 'ld');
    const fid = 'ldg' + Math.random().toString(36).slice(2, 7);
    const X0 = 15, Y0 = 26, CW = 20, RH = 24, N = 21;
    const cx = i => X0 + (i % 7) * CW, cy = i => Y0 + Math.floor(i / 7) * RH;
    const WK = ['M', 'T', 'W', 'T', 'F', 'S', 'S'], WKZ = ['一', '二', '三', '四', '五', '六', '日'];
    c.html(`<div class="ld-wk">${WK.map((w, i) => `<span style="left:${cx(i)}px">${T(w, WKZ[i])}</span>`).join('')}</div>
      <svg class="ld-svg" viewBox="0 0 150 118" width="150" height="118"><filter id="${fid}" filterUnits="userSpaceOnUse" x="0" y="0" width="150" height="118">
      <feGaussianBlur stdDeviation="2.6"/><feColorMatrix values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 19 -8"/></filter>
      <circle class="ld-hov" r="10.5" cx="-20" cy="-20"/><g filter="url(#${fid})">${Array.from({ length: N }, () => '<circle class="ld-b" r="0"/>').join('')}</g></svg>
      <div class="ld-d">${Array.from({ length: N }, (_, i) => `<span style="left:${cx(i)}px;top:${cy(i)}px">${i + 4}</span>`).join('')}</div>
      <i class="ld-today" style="left:${cx(5)}px;top:${cy(5) + 8}px"></i><div class="ld-sum"></div>`);
    const blobs = c.qa('.ld-b'), hov = c.q('.ld-hov'), sum = c.q('.ld-sum');
    const B = Array.from({ length: N }, (_, i) => ({ x: new Spring(cx(i), .3, .7), r: new Spring(0, .34, .5) }));
    const sel = new Array(N).fill(false);
    let paint = null, lastN = -1;
    const sameRow = (i, j) => j >= 0 && j < N && Math.floor(i / 7) === Math.floor(j / 7);
    const set = (i, on) => {
      if (sel[i] === on) return;
      sel[i] = on;
      const L = sameRow(i, i - 1) && sel[i - 1], R = sameRow(i, i + 1) && sel[i + 1];
      if (on) { // a drop flows out of a selected neighbour, or wells up in place
        const from = L ? i - 1 : R ? i + 1 : -1;
        if (from >= 0 && B[i].r.v < 1) { B[i].x.jump(B[from].x.v); B[i].r.jump(4); }
        B[i].x.tune(.3, .62).to(cx(i)); B[i].r.tune(.34, .45).to(9.6);
      } else { // pulled back into a single neighbour; between two, it thins in place and the neck snaps
        B[i].x.tune(.26, .9).to(L && !R ? cx(i - 1) : R && !L ? cx(i + 1) : cx(i));
        B[i].r.tune(.24, .9).to(0);
      }
      update();
    };
    const update = () => {
      const runs = [];
      for (let i = 0; i < N; i++) if (sel[i]) { const last = runs.at(-1); if (last && last[1] === i - 1) last[1] = i; else runs.push([i, i]); }
      const n = sel.filter(Boolean).length;
      if (n === lastN) return;
      const dir = n > lastN ? 1 : -1;
      lastN = n;
      if (!n) return roll(sum, T('Tap days to plan a stay', '点选日期安排行程'), dir);
      const txt = runs.length > 2 ? null : runs.map(([a, b]) => a === b ? String(a + 4) : `${a + 4}–${b + 4}`);
      const en = txt ? `Mar ${txt.join(', ')} · ${n} day${n > 1 ? 's' : ''}` : `${n} days · ${runs.length} stays`;
      const zh = txt ? `3月${txt.join('、')}日 · ${n}天` : `${n}天 · ${runs.length}段`;
      roll(sum, T(en, zh), dir);
    };
    lastN = 0; roll(sum, T('Tap days to plan a stay', '点选日期安排行程'));
    const hit = p => {
      const col = Math.round((p.x - X0) / CW), row = Math.round((p.y - Y0) / RH);
      if (col < 0 || col > 6 || row < 0 || row > 2) return -1;
      const i = row * 7 + col;
      return Math.hypot(p.x - cx(i), p.y - cy(i)) < 11.5 ? i : -1;
    };
    const hover = i => { hov.setAttribute('cx', i < 0 ? -20 : cx(i)); hov.setAttribute('cy', i < 0 ? -20 : cy(i)); };
    c.h.hover = p => hover(hit(p));
    c.h.leave = () => hover(-1);
    c.h.down = p => { const i = hit(p); if (i < 0) return; paint = !sel[i]; set(i, paint); hover(-1); };
    c.h.move = p => { const i = hit(p); if (i >= 0 && paint !== null) set(i, paint); };
    c.h.up = () => { paint = null; };
    c.frame = dt => {
      for (let i = 0; i < N; i++) {
        const b = B[i];
        if (b.x.rest && b.r.rest) continue;
        b.x.step(dt); b.r.step(dt);
        blobs[i].setAttribute('cx', b.x.v.toFixed(2));
        blobs[i].setAttribute('cy', cy(i));
        blobs[i].setAttribute('r', Math.max(0, b.r.v).toFixed(2));
      }
    };
    c.demo(async g => {
      for (let i = 0; i < N; i++) if (sel[i]) { await g.tap(cx(i), cy(i), 60); await g.wait(120); }
      await g.wait(400);
      for (const i of [2, 3, 4]) { await g.tap(cx(i), cy(i)); await g.wait(260); }   // three days fuse
      await g.wait(500);
      await g.to(cx(8), cy(8)); await g.down();                                    // paint a week
      await g.drag([[cx(13), cy(13)]], 900);
      await g.up();
      await g.wait(700);
      await g.tap(cx(10), cy(10));                                                  // pinch it in two
      await g.wait(1400);
      await g.tap(cx(10), cy(10));                                                  // and heal it
      await g.wait(1600);
    });
  },
  ['Click days, or drag across them.', '点选日期，或拖动连选。']);

// 14 ─ Magnetic Dock: drag & drop with fields — folders pull, a locked one repels; filings show the field
def('Magnetic Dock', '磁力吸附',
  'Drag the file: near a folder it is pulled in like a magnet and the folder opens toward it; a locked folder pushes it away. Iron filings show the field.',
  '拖动文件：靠近文件夹时会像磁铁一样被吸过去，文件夹随之张开；上锁的文件夹会把它推开。铁屑显示磁场。',
  s => {
    const c = mk(s, 150, 120, 'md');
    const HOME = [42, 62], R = 40;
    const F = [
      { x: 120, y: 16, en: 'Work', zh: '工作', lock: false },
      { x: 120, y: 54, en: 'Photos', zh: '照片', lock: false },
      { x: 120, y: 92, en: 'Locked', zh: '已锁定', lock: true },
    ];
    const NAMES = ['Q3.pdf', 'IMG_204', 'notes.txt'];
    const cv = canvas(c, 150, 120);
    c.html(F.map(f => `<div class="md-f${f.lock ? ' lk' : ''}" style="left:${f.x}px;top:${f.y}px"><i class="bk"></i><i class="fr"></i>
      ${f.lock ? `<i class="lkI"></i>` : '<b class="md-n"></b>'}<span>${T(f.en, f.zh)}</span></div>`).join('')
      + `<div class="md-file"><i></i><i></i><i></i><span class="md-nm"></span></div><div class="md-hint"></div>`);
    const fe = c.qa('.md-f'), file = c.q('.md-file'), nm = c.q('.md-nm'), hint = c.q('.md-hint');
    const cnt = [0, 0], counts = c.qa('.md-n');
    const px = new Spring(HOME[0], .16, .8), py = new Spring(HOME[1], .16, .8), sc = new Spring(1, .3, .6);
    const open = F.map(() => new Spring(0, .2, .7));
    let grab = null, gone = false, k = 0, dirty = true, pullI = -1, lastZ = null;
    const tr = tracker();
    nm.textContent = NAMES[0];
    setText(hint, T('Drag the file into a folder', '把文件拖进文件夹'));
    // where the field puts the file for a given hand position
    const field = (x, y) => {
      let ox = x, oy = y, best = -1, bw = 0;
      F.forEach((f, i) => {
        const d = Math.hypot(x - f.x, y - f.y) || 1;
        if (d > R) return;
        if (f.lock) { const pu = smooth(R, 6, d) * 16; ox += (x - f.x) / d * pu; oy += (y - f.y) / d * pu; return; }
        const w = smooth(R, 8, d);
        if (w > bw) { bw = w; best = i; }
      });
      if (best >= 0) { ox = lerp(ox, F[best].x, bw * .8); oy = lerp(oy, F[best].y, bw * .8); }
      return { x: ox, y: oy, i: best, w: bw };
    };
    const onFile = p => !gone && Math.abs(p.x - px.v) < 16 && Math.abs(p.y - py.v) < 18;
    c.h.down = p => {
      if (!onFile(p)) return;
      grab = { dx: px.v - p.x, dy: py.v - p.y };
      tr.reset(p);
      sc.to(1.08);
      file.classList.add('up');
    };
    c.h.move = p => {
      if (!grab) return;
      tr.add(p);
      const f = field(p.x + grab.dx, p.y + grab.dy);
      px.to(f.x); py.to(f.y);
      pullI = f.i;
      F.forEach((ff, i) => open[i].to(i === f.i ? f.w : 0));
      const lockNear = F.findIndex(ff => ff.lock && Math.hypot(p.x + grab.dx - ff.x, p.y + grab.dy - ff.y) < R * .7);
      if (lockNear >= 0 && !fe[lockNear].getAnimations().length) fe[lockNear].animate([{ translate: '0 0' }, { translate: '-2px 0' }, { translate: '2px 0' }, { translate: '0 0' }], { duration: 220 });
    };
    c.h.up = () => {
      if (!grab) return;
      grab = null;
      file.classList.remove('up');
      const v = tr.v;
      const i = pullI;
      if (i >= 0 && open[i].t > .45) { // absorbed
        px.tune(.14, .9).to(F[i].x); py.tune(.14, .9).to(F[i].y); sc.tune(.18, .9).to(0);
        gone = true;
        later(160).then(() => {
          cnt[i]++;
          setText(counts[i], cnt[i]);
          fe[i].animate([{ scale: '1' }, { scale: '1.14' }, { scale: '1' }], { duration: 300, easing: 'ease-out' });
          open[i].to(0);
          roll(hint, T(`Moved to ${F[i].en}`, `已移到${F[i].zh}`));
        });
        later(900).then(() => { // a new file appears at home
          k = (k + 1) % NAMES.length;
          nm.textContent = NAMES[k];
          px.tune(.16, .8).jump(HOME[0]); py.tune(.16, .8).jump(HOME[1]); sc.jump(0).tune(.34, .55).to(1);
          gone = false;
        });
      } else { // floats home with the velocity it was thrown with
        px.tune(.42, .72).to(HOME[0], v.x); py.tune(.42, .72).to(HOME[1], v.y); sc.to(1);
        open.forEach(o => o.to(0));
        later(500).then(() => { if (!grab) { px.tune(.16, .8); py.tune(.16, .8); } });
      }
      pullI = -1;
    };
    c.frame = dt => {
      const moving = !px.rest || !py.rest || !sc.rest;
      px.step(dt); py.step(dt); sc.step(dt);
      const zc = c.zoomed !== lastZ;
      if (zc) { lastZ = c.zoomed; dirty = true; }
      if (moving || dirty) {
        file.style.transform = `translate(${px.v.toFixed(2)}px, ${py.v.toFixed(2)}px) scale(${Math.max(0, sc.v).toFixed(3)})`;
        // iron filings: field of the file (a dipole) plus each folder (a weaker dipole)
        const g = cv.begin(zc), s0 = Math.max(0, sc.v);
        g.lineCap = 'round'; g.lineWidth = .9;
        for (let gy = 8; gy < 120; gy += 9) for (let gx = 6; gx < 150; gx += 9) {
          let bx = 0, by = 0;
          const src = [[px.v, py.v, 1.6 * s0], ...F.map((f, i) => [f.x, f.y, f.lock ? -.7 : .45 + open[i].v])];
          for (const [sx, sy, m] of src) {
            const rx = gx - sx, ry = gy - sy, r2 = rx * rx + ry * ry + 30, r = Math.sqrt(r2);
            const ux = rx / r, uy = ry / r, dot = ux;            // moment along +x
            const kk = m * 900 / (r2 * r);
            bx += kk * (3 * dot * ux - 1); by += kk * (3 * dot * uy);
          }
          const mag = Math.hypot(bx, by);
          if (mag < .02) continue;
          const a = clamp(mag * 1.4, .1, .75), l = 2.4 + clamp(mag) * 1.4;
          g.strokeStyle = `rgba(255,255,255,${a.toFixed(3)})`;
          g.beginPath(); g.moveTo(gx - bx / mag * l, gy - by / mag * l); g.lineTo(gx + bx / mag * l, gy + by / mag * l); g.stroke();
        }
        dirty = false;
      }
      F.forEach((f, i) => { if (!open[i].rest) { open[i].step(dt); fe[i].style.setProperty('--o', open[i].v.toFixed(3)); } });
    };
    c.demo(async g => {
      while (gone) await g.wait(200);
      await g.to(px.v, py.v);
      await g.down();
      await g.drag([[80, 88], [104, 96]], 900);        // toward the locked folder: pushed away
      await g.wait(350);
      await g.drag([[96, 72], [108, 62]], 700);        // up to Photos: pulled in
      await g.wait(300);
      await g.up();
      await g.wait(1200);
      await g.to(px.v, py.v);
      await g.down();
      await g.drag([[70, 40]], 600);                   // let go in the open: floats home
      await g.up();
      await g.wait(900);
      await g.to(px.v, py.v);
      await g.down();
      await g.drag([[86, 30], [110, 22]], 800);
      await g.up();
      await g.wait(1500);
    });
  },
  ['Drag the file onto a folder.', '把文件拖到文件夹上。']);

// 15 ─ Device Sync: devices pulse as Kuramoto oscillators; coupling locks their phases
def('Device Sync', '设备同步',
  'Each device pulses at its own rhythm, like fireflies. Sync raises their coupling until the flashes lock together; tap a device to leave it out.',
  '每台设备按自己的节奏闪烁，像萤火虫。点同步后耦合逐渐增强，闪光慢慢对齐；点某台设备可以把它排除。',
  s => {
    const c = mk(s, 150, 118, 'dsy');
    const CX = 75, CY = 50, RR = 38, NN = 5;
    const SH = [ // phone, watch, laptop, tablet, speaker
      '<rect x="-4.5" y="-8" width="9" height="16" rx="2"/>',
      '<rect x="-4.5" y="-5.5" width="9" height="11" rx="3"/><rect x="-2.5" y="-9" width="5" height="3.5" rx="1"/><rect x="-2.5" y="5.5" width="5" height="3.5" rx="1"/>',
      '<rect x="-8" y="-6" width="16" height="10" rx="1.5"/><rect x="-10" y="4.6" width="20" height="2" rx="1"/>',
      '<rect x="-6.5" y="-8.5" width="13" height="17" rx="2"/>',
      '<circle r="7"/>',
    ];
    const ANG = [-90, -18, 54, 126, 198].map(a => a * D2R);
    const P = ANG.map(a => [CX + RR * Math.cos(a), CY + RR * Math.sin(a)]);
    c.html(`<svg class="dsy-svg" viewBox="0 0 150 118" width="150" height="118">
      ${P.map(([x, y]) => `<line class="dsy-ln" x1="${CX}" y1="${CY}" x2="${x}" y2="${y}"/>`).join('')}
      <circle class="dsy-tr" cx="${CX}" cy="${CY}" r="17"/><circle class="dsy-arc" cx="${CX}" cy="${CY}" r="17" pathLength="100" transform="rotate(-90 ${CX} ${CY})"/>
      ${P.map(([x, y]) => `<g class="dsy-d" transform="translate(${x} ${y})"><circle class="hal" r="9"/><g class="sh"></g></g>`).join('')}</svg>
      <div class="dsy-c"></div><div class="dsy-st"></div>`);
    c.qa('.dsy-d .sh').forEach((g, i) => (g.innerHTML = SH[i]));
    const dv = c.qa('.dsy-d'), hal = c.qa('.dsy-d .hal'), shp = c.qa('.dsy-d .sh'), ln = c.qa('.dsy-ln');
    const arc = c.q('.dsy-arc'), ctr = c.q('.dsy-c'), st = c.q('.dsy-st');
    const W0 = [.82, 1.0, 1.17, 1.31, .93].map(f => f * TAU);
    const th = W0.map(() => Math.random() * TAU), on = new Array(NN).fill(true), flash = new Array(NN).fill(0);
    let mode = 'idle', K = 0, lockT = 0, beats = 0, amp = 1, rSm = 0, lastLabel = '';
    const label = (key, html, dir = 1) => { if (key !== lastLabel) { lastLabel = key; roll(st, html, dir); } };
    const centre = () => setText(ctr, mode === 'synced' ? icon('check', 14, { sw: 2.4 }) : mode === 'sync' ? T('Stop', '停止') : T('Sync', '同步'));
    centre();
    c.h.down = p => {
      if (Math.hypot(p.x - CX, p.y - CY) < 17) {
        mode = mode === 'idle' ? 'sync' : 'idle';
        if (mode === 'idle') { amp = 1; beats = 0; }
        ctr.animate([{ scale: '.9' }, { scale: '1' }], { duration: 200, easing: 'ease-out' });
        centre();
        return;
      }
      const i = P.findIndex(([x, y]) => Math.hypot(p.x - x, p.y - y) < 12);
      if (i < 0) return;
      on[i] = !on[i];
      dv[i].classList.toggle('off', !on[i]);
      if (mode === 'synced' && on[i]) { mode = 'sync'; centre(); }  // a returning device has to catch up
    };
    c.frame = dt => {
      const Kt = mode === 'idle' ? 0 : 7.5;
      K += (Kt - K) * (1 - Math.exp(-dt / (mode === 'idle' ? .25 : .9)));
      const idx = [...Array(NN).keys()].filter(i => on[i]);
      const n = Math.max(1, idx.length), h = dt / 4;
      for (let s4 = 0; s4 < 4; s4++) {
        let sx = 0, sy = 0;
        idx.forEach(i => { sx += Math.cos(th[i]); sy += Math.sin(th[i]); });
        for (let i = 0; i < NN; i++) {
          const before = th[i];
          let d = W0[i];
          if (on[i]) d += K / n * (sy * Math.cos(th[i]) - sx * Math.sin(th[i])); // mean-field form of Σ sin(θj − θi)
          th[i] += d * h;
          if (Math.floor(th[i] / TAU) > Math.floor(before / TAU)) { flash[i] = 1; if (i === idx[0] && mode === 'synced') beats++; }
        }
      }
      let sx = 0, sy = 0;
      idx.forEach(i => { sx += Math.cos(th[i]); sy += Math.sin(th[i]); });
      const r = idx.length ? Math.hypot(sx, sy) / idx.length : 0;
      rSm += (r - rSm) * (1 - Math.exp(-dt / .25));
      if (mode === 'sync') {
        lockT = r > .985 ? lockT + dt : 0;
        if (lockT > .6) { mode = 'synced'; beats = 0; centre(); ctr.animate([{ scale: '1.15' }, { scale: '1' }], { duration: 320, easing: 'cubic-bezier(.3,1.6,.5,1)' }); }
      }
      amp += ((mode === 'synced' && beats >= 3 ? .18 : 1) - amp) * (1 - Math.exp(-dt / .5));
      for (let i = 0; i < NN; i++) {
        flash[i] *= Math.exp(-dt / .16);
        const b = flash[i] * amp * (on[i] ? 1 : .45);
        shp[i].style.fill = mixHex('#3a3a3a', '#f6f6f6', b);
        hal[i].setAttribute('r', (8 + 8 * (1 - flash[i])).toFixed(2));
        hal[i].style.opacity = (b * .55).toFixed(3);
        ln[i].style.opacity = mode === 'synced' && on[i] ? .5 : (K / 7.5) * .25 * (on[i] ? 1 : 0);
      }
      arc.style.strokeDasharray = `${(mode === 'idle' ? 0 : rSm * 100).toFixed(2)} 100`;
      const nOn = idx.length;
      if (mode === 'synced') label('done' + nOn, T(`${nOn} devices in sync`, `${nOn} 台设备已同步`));
      else if (mode === 'sync') label('s' + Math.round(rSm * 10), T(`Syncing ${Math.round(rSm * 100)}%`, `同步中 ${Math.round(rSm * 100)}%`), 1);
      else label('idle', T('Each on its own beat', '各自按节奏闪烁'), -1);
    };
    c.demo(async g => {
      if (mode !== 'idle') { await g.tap(CX, CY); await g.wait(1600); }
      await g.wait(1400);
      await g.tap(CX, CY);                         // sync
      await g.wait(1200);
      await g.tap(...P[3]);                         // leave the tablet out
      await g.wait(3200);
      await g.tap(...P[3]);                         // bring it back: it has to catch up
      await g.wait(3600);
      await g.tap(CX, CY);                          // unsync: they drift apart again
      await g.wait(800);
    });
  },
  ['Click Sync; click a device to leave it out.', '点“同步”；点某台设备可将其排除。']);

// 16 ─ Relay Share: send to many — packets drift like seeds, receipts go sent → delivered → read
def('Relay Share', '分享送达',
  'Pick people, then send. Each packet drifts out like a seed, nearer friends first; receipts go sent → delivered → read. Tap again while it is in the air to take it back.',
  '选好联系人后发送。每个数据包像种子一样飘出去，近的先到；回执从已发送到已送达再到已读。在空中时再点一下可以撤回。',
  s => {
    const c = mk(s, 150, 118, 'rl');
    const S0 = [24, 56];
    const PP = [[80, 16], [124, 34], [128, 76], [86, 98]], NM = ['A', 'M', 'K', 'L'];
    c.html(`<svg class="rl-svg" viewBox="0 0 150 118" width="150" height="118">${PP.map(() => '<path class="rl-p"/>').join('')}${PP.map(() => '<g class="rl-k"><path class="tl"/><circle r="2.3"/></g>').join('')}</svg>
      ${PP.map(([x, y], i) => `<div class="rl-a" style="left:${x}px;top:${y}px"><i class="fill"></i><b>${NM[i]}</b><em class="rc"></em></div>`).join('')}
      <div class="rl-s" style="left:${S0[0]}px;top:${S0[1]}px">${icon('share', 13, { sw: 2 })}</div><div class="rl-l"></div>`);
    const av = c.qa('.rl-a'), rc = c.qa('.rl-a .rc'), pth = c.qa('.rl-p'), pk = c.qa('.rl-k'), snd = c.q('.rl-s'), lab = c.q('.rl-l');
    const sel = new Array(4).fill(false);
    // per contact: state none / fly / back / sent / delivered / read; u is flight progress
    const R = PP.map((p, i) => {
      const dx = p[0] - S0[0], dy = p[1] - S0[1], d = Math.hypot(dx, dy), bend = i % 2 ? 16 : -16;
      const ctl = [S0[0] + dx / 2 - dy / d * bend, S0[1] + dy / 2 + dx / d * bend];
      pth[i].setAttribute('d', `M${S0[0]} ${S0[1]}Q${ctl[0].toFixed(1)} ${ctl[1].toFixed(1)} ${p[0]} ${p[1]}`);
      return { st: 'none', u: 0, d, ctl, delay: 0, readAt: 0 };
    });
    let mode = 'pick', lastL = '', backUntil = 0;
    const rcv = (i, s) => {
      R[i].st = s;
      rc[i].innerHTML = s === 'sent' ? '✓' : s === 'delivered' || s === 'read' ? '✓✓' : '';
      av[i].classList.toggle('read', s === 'read');
      av[i].classList.toggle('dl', s === 'delivered');
    };
    const label = () => {
      const n = sel.filter(Boolean).length, read = R.filter(r => r.st === 'read').length;
      let key, html;
      if (mode === 'pick' && NOW < backUntil) { key = 'b'; html = T('Taken back', '已撤回'); }
      else if (mode === 'pick') { key = 'p' + n; html = n ? T(`Send to ${n}`, `发送给 ${n} 人`) : T('Pick people', '选择联系人'); }
      else if (mode === 'fly') { key = 'f'; html = T('Tap to take back', '点击撤回'); }
      else if (mode === 'sent') { key = 's' + read; html = read ? T(`Read by ${read}/${n}`, `${read}/${n} 人已读`) : T('Delivered', '已送达'); }
      else { key = 'b'; html = T('Taken back', '已撤回'); }
      if (key !== lastL) { lastL = key; roll(lab, html); }
      snd.classList.toggle('ok', mode === 'pick' ? n > 0 : mode !== 'back');
      snd.classList.toggle('fly', mode === 'fly');
    };
    label();
    const reset = () => { // a fresh message: nobody picked yet
      mode = 'pick';
      R.forEach((r, i) => { r.u = 0; rcv(i, 'none'); pk[i].style.opacity = 0; sel[i] = false; av[i].classList.remove('on'); });
      label();
    };
    c.h.down = p => {
      if (Math.hypot(p.x - S0[0], p.y - S0[1]) < 15) {
        snd.animate([{ scale: '.86' }, { scale: '1' }], { duration: 220, easing: 'ease-out' });
        if (mode === 'pick') {
          if (!sel.some(Boolean)) { lab.animate([{ translate: '-3px 0' }, { translate: '3px 0' }, { translate: '0 0' }], { duration: 200 }); return; }
          mode = 'fly';
          const order = [0, 1, 2, 3].filter(i => sel[i]).sort((a, b) => R[a].d - R[b].d);
          order.forEach((i, k) => { R[i].delay = NOW + k * .09; R[i].u = 0; rcv(i, 'fly'); });
        } else if (mode === 'fly') { // take it back: anything still in the air returns
          mode = 'back';
          R.forEach((r, i) => { if (r.st === 'fly') r.st = 'back'; });
        } else if (mode === 'sent' || mode === 'back') reset();
        label();
        return;
      }
      const i = PP.findIndex(([x, y]) => Math.hypot(p.x - x, p.y - y) < 13);
      if (i < 0 || mode !== 'pick') return;
      sel[i] = !sel[i];
      av[i].classList.toggle('on', sel[i]);
      av[i].animate([{ scale: '.88' }, { scale: '1' }], { duration: 260, easing: 'cubic-bezier(.3,1.6,.5,1)' });
      label();
    };
    const at = (i, u) => {
      const r = R[i], p = PP[i], a = (1 - u) * (1 - u), b = 2 * u * (1 - u), cc = u * u;
      let x = a * S0[0] + b * r.ctl[0] + cc * p[0], y = a * S0[1] + b * r.ctl[1] + cc * p[1];
      const w = Math.sin(u * Math.PI * 3 + i) * 2.2 * Math.sin(u * Math.PI);  // drifting like a seed
      return [x + w * .6, y + w];
    };
    c.frame = dt => {
      let anyFly = false, anyBack = false;
      R.forEach((r, i) => {
        const dur = .3 + r.d / 200;
        if (r.st === 'fly' && NOW >= r.delay) {
          r.u = Math.min(1, r.u + dt / dur);
          if (r.u >= 1) { rcv(i, 'delivered'); r.readAt = NOW + .5 + Math.random() * 1.3; pk[i].style.opacity = 0; av[i].animate([{ scale: '1.12' }, { scale: '1' }], { duration: 240 }); }
        } else if (r.st === 'back') {
          r.u = Math.max(0, r.u - dt / (dur * .7));
          if (r.u <= 0) rcv(i, 'none');
        } else if (r.st === 'delivered' && NOW >= r.readAt) rcv(i, 'read');
        if (r.st === 'fly') anyFly = true;
        if (r.st === 'back') anyBack = true;
        if (r.st === 'fly' || r.st === 'back') {
          const [x, y] = at(i, EASE.mj(r.u)), [tx, ty] = at(i, EASE.mj(Math.max(0, r.u - (r.st === 'back' ? -.08 : .08))));
          pk[i].style.opacity = r.u > 0 ? 1 : 0;
          pk[i].firstElementChild.setAttribute('d', `M${tx.toFixed(1)} ${ty.toFixed(1)}L${x.toFixed(1)} ${y.toFixed(1)}`);
          pk[i].lastElementChild.setAttribute('cx', x.toFixed(2));
          pk[i].lastElementChild.setAttribute('cy', y.toFixed(2));
        }
        if (r.st === 'fly' && NOW >= r.delay && !rc[i].innerHTML) rc[i].innerHTML = '✓'; // it has left: sent
      });
      if (mode === 'fly' && !anyFly) mode = 'sent';
      if (mode === 'back' && !anyBack) {
        if (R.some(r => r.st !== 'none')) mode = 'sent'; // some had already arrived: they stay delivered
        else { mode = 'pick'; backUntil = NOW + 1.4; }
      }
      pth.forEach((p, i) => p.classList.toggle('on', sel[i] && mode === 'pick'));
      label();
    };
    c.demo(async g => {
      if (mode !== 'pick') { await g.tap(...S0); await g.wait(300); }
      for (let i = 0; i < 4; i++) if (sel[i]) { await g.tap(...PP[i], 60); await g.wait(100); }
      await g.wait(500);
      for (const i of [0, 2, 3]) { await g.tap(...PP[i]); await g.wait(260); }
      await g.wait(300);
      await g.tap(...S0);                         // send
      await g.wait(3200);
      await g.tap(...S0);                         // new message
      await g.wait(400);
      await g.tap(...PP[1]); await g.wait(200);
      await g.tap(...S0);                         // send, then take it back mid-air
      await g.wait(260);
      await g.tap(...S0);
      await g.wait(1400);
    });
  },
  ['Pick people, then click the share button.', '选择联系人，然后点分享按钮。']);

// 17 ─ Force Reorder: tags are soft bodies; the dragged one shoves the others aside
def('Force Reorder', '力导排序',
  'Reorder by pushing: tags are soft bodies that repel, so the one you drag shoulders the others aside, and they squash and settle into the new order.',
  '用“挤”的方式排序：标签是会互相排斥的软体，拖动的那个会把别的挤开，它们被压扁后再落到新顺序里。',
  s => {
    const c = mk(s, 150, 118, 'fr');
    const TAGS = [['Urgent', '紧急', 60], ['Design', '设计', 58], ['Review', '评审', 60], ['Later', '稍后', 52], ['Someday', '某天', 70]];
    const RH = 21, Y0 = 14, XC = 86;
    c.html(`<div class="fr-no">${TAGS.map((_, i) => `<span style="top:${Y0 + i * RH}px">${i + 1}</span>`).join('')}</div>`
      + TAGS.map(([en, zh]) => `<div class="fr-t"><span>${T(en, zh)}</span></div>`).join(''));
    const el = c.qa('.fr-t');
    const bodies = TAGS.map((t, i) => ({ el: el[i], w: t[2], h: 16, x: XC, y: Y0 + i * RH, vx: 0, vy: 0, sq: 0, slot: i, dirty: true }));
    let drag = null;
    const tr = tracker();
    const K = (TAU / .3) ** 2, C = 2 * .72 * TAU / .3;
    const reslot = () => {
      const order = [...bodies].sort((a, b) => a.y - b.y);
      order.forEach((b, k) => {
        if (b.slot !== k && b !== drag?.b) b.el.animate([{ filter: 'brightness(1.5)' }, { filter: 'none' }], { duration: 260 });
        b.slot = k;
      });
    };
    c.h.down = p => {
      const b = bodies.find(b => Math.abs(p.x - b.x) < b.w / 2 + 3 && Math.abs(p.y - b.y) < 10);
      if (!b) return;
      drag = { b, dx: b.x - p.x, dy: b.y - p.y };
      tr.reset(p);
      b.el.classList.add('up');
    };
    c.h.move = p => {
      if (!drag) return;
      tr.add(p);
      const b = drag.b;
      b.x = clamp(p.x + drag.dx, 46, 128); b.y = clamp(p.y + drag.dy, Y0 - 6, Y0 + 4 * RH + 6);
      b.vx = b.vy = 0;
      reslot();
    };
    c.h.up = () => {
      if (!drag) return;
      const v = tr.v;
      drag.b.vx = v.x; drag.b.vy = v.y;
      drag.b.el.classList.remove('up');
      drag = null;
      reslot();
    };
    c.frame = dt => {
      const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
      for (let s4 = 0; s4 < n; s4++) {
        for (const b of bodies) {
          if (drag && b === drag.b) continue;
          let fx = -K * (b.x - XC) - C * b.vx, fy = -K * (b.y - (Y0 + b.slot * RH)) - C * b.vy;
          let press = 0;
          for (const o of bodies) { // soft repulsion between overlapping bodies
            if (o === b) continue;
            const dx = b.x - o.x, dy = b.y - o.y;
            const ox = (b.w + o.w) / 2 + 2 - Math.abs(dx), oy = (b.h + o.h) / 2 + 3 - Math.abs(dy);
            if (ox <= 0 || oy <= 0) continue;
            const strong = drag && o === drag.b ? 2.4 : .8;
            fy += Math.sign(dy || 1) * oy * K * .5 * strong;
            fx += Math.sign(dx || 1) * Math.min(ox, oy) * K * .16 * strong;
            press = Math.max(press, oy / b.h * strong);
          }
          b.vx += fx * h; b.vy += fy * h; b.x += b.vx * h; b.y += b.vy * h;
          b.sq += (clamp(press, 0, 1) - b.sq) * Math.min(1, h * 30);
        }
      }
      for (const b of bodies) {
        const up = drag && b === drag.b;
        const key = `${b.x.toFixed(2)},${b.y.toFixed(2)},${b.sq.toFixed(3)},${up}`;
        if (key === b.key) continue;
        b.key = key;
        const sy = 1 - b.sq * .3, sx = 1 + b.sq * .12;
        b.el.style.width = b.w + 'px';
        b.el.style.transform = `translate(${(b.x - b.w / 2).toFixed(2)}px, ${(b.y - 8).toFixed(2)}px) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
        b.el.style.zIndex = up ? 5 : 1;
      }
    };
    c.demo(async g => {
      const byName = i => bodies[i];
      await g.wait(500);
      let b = byName(3);
      await g.to(b.x, b.y); await g.down();
      await g.drag([[b.x - 6, Y0 - 4]], 1100);                     // shoulder "Later" to the top
      await g.wait(150); await g.up();
      await g.wait(1200);
      b = byName(0);
      await g.to(b.x, b.y); await g.down();
      await g.drag([[b.x + 8, Y0 + 2.5 * RH], [b.x, Y0 + 4 * RH + 4]], 1300); // push "Urgent" down through the list
      await g.wait(150); await g.up();
      await g.wait(1300);
    });
  },
  ['Drag a tag up or down through the others.', '上下拖动标签，从其他标签中挤过去。']);

// 18 ─ Flock Filter: items are boids; a filter changes the flocking rules, not just visibility
def('Flock Filter', '鸟群筛选',
  'Filter by changing the rules of a flock: matching items gather in the centre, the rest are pushed to the edge and dim. Switching mid-flight just bends their paths.',
  '用“鸟群规则”来筛选：符合条件的项目聚到中央，其余被推到边缘并变暗。中途切换，只是让它们改变航向。',
  s => {
    const c = mk(s, 150, 118, 'ff');
    const CH = [['All', '全部'], ['Photos', '照片'], ['Docs', '文档'], ['Music', '音乐']];
    c.html(`<div class="ff-ch">${CH.map(([e, z]) => `<span>${T(e, z)}</span>`).join('')}<i class="ff-pill"></i></div><div class="ff-n"></div>`);
    const cv = canvas(c, 150, 118), chips = c.qa('.ff-ch > span'), pill = c.q('.ff-pill'), cnt = c.q('.ff-n');
    const AX = 75, AY = 66, RX = 66, RY = 34;
    const B = Array.from({ length: 27 }, (_, i) => {
      const a = Math.random() * TAU, r = Math.random() * .8;
      return { t: i % 3 + 1, x: AX + Math.cos(a) * RX * r, y: AY + Math.sin(a) * RY * r, vx: Math.cos(a + 1.6) * 20, vy: Math.sin(a + 1.6) * 20, lit: 1 };
    });
    let f = 0, lastN = -1;
    const px = new Spring(0, .3, .78), pw = new Spring(0, .3, .78);
    const chipX = i => { const ch = chips[i]; return [ch.offsetLeft + ch.parentElement.offsetLeft, ch.offsetWidth]; }; // layout px: immune to zoom and transforms
    const place = jump => {
      const [x, w] = chipX(f);
      if (jump) { px.jump(x); pw.jump(w); } else { px.to(x); pw.to(w); }
    };
    const count = () => {
      const n = f ? B.filter(b => b.t === f).length : B.length;
      const nm = [['items', '项'], ['photos', '张照片'], ['docs', '份文档'], ['tracks', '首音乐']][f];
      roll(cnt, T(`${n} ${nm[0]}`, `${n} ${nm[1]}`), n >= lastN ? 1 : -1);
      lastN = n;
    };
    let placed = false, chk = 0;
    c.h.down = p => {
      if (p.y > 22) return;
      const i = chips.findIndex((_, j) => { const [x, w] = chipX(j); return p.x >= x - 2 && p.x <= x + w + 2; });
      if (i < 0) return;
      chips[i].animate([{ scale: '.9' }, { scale: '1' }], { duration: 200 });
      if (i === f) return;
      f = i;
      chips.forEach((ch, j) => ch.classList.toggle('on', j === f));
      place(false);
      count();
      if (f) B.forEach(b => { if (b.t !== f) { const a = Math.atan2(b.y - AY, b.x - AX); b.vx += Math.cos(a) * 30; b.vy += Math.sin(a) * 30; } }); // a startle outward
    };
    chips[0].classList.add('on');
    count();
    const shape = (g, b) => {
      const a = Math.atan2(b.vy, b.vx), s = 2.6;
      g.save(); g.translate(b.x, b.y); g.rotate(a);
      g.beginPath();
      if (b.t === 1) g.arc(0, 0, s, 0, TAU);
      else if (b.t === 2) g.rect(-s, -s * .8, s * 2, s * 1.6);
      else { g.moveTo(s * 1.3, 0); g.lineTo(-s, s); g.lineTo(-s, -s); g.closePath(); }
      g.fill(); g.restore();
    };
    c.frame = dt => {
      if (!placed) { place(true); placed = true; }
      if (++chk % 30 === 0) { const [x, w] = chipX(f); if (Math.abs(x - px.t) > .5 || Math.abs(w - pw.t) > .5) place(false); } // e.g. after a language switch
      px.step(dt); pw.step(dt);
      pill.style.transform = `translateX(${px.v.toFixed(2)}px)`;
      pill.style.width = pw.v.toFixed(2) + 'px';
      const h = Math.min(dt, .033);
      for (const b of B) {
        const match = !f || b.t === f;
        let ax = 0, ay = 0, cx = 0, cy = 0, avx = 0, avy = 0, nb = 0;
        for (const o of B) {
          if (o === b) continue;
          const dx = o.x - b.x, dy = o.y - b.y, d2 = dx * dx + dy * dy;
          if (d2 < 49) { ax -= dx / (d2 + 1) * 160; ay -= dy / (d2 + 1) * 160; }          // separation
          if (d2 < 420 && (!f || o.t === b.t)) { cx += o.x; cy += o.y; avx += o.vx; avy += o.vy; nb++; }
        }
        if (nb) { ax += (cx / nb - b.x) * 1.2 + (avx / nb - b.vx) * .9; ay += (cy / nb - b.y) * 1.2 + (avy / nb - b.vy) * .9; } // cohesion, alignment
        const ex = (b.x - AX) / RX, ey = (b.y - AY) / RY, e = Math.hypot(ex, ey) || 1e-3;
        if (f && match) { ax += (AX - b.x) * 3; ay += (AY - b.y) * 3; }                     // gather in the middle
        else if (f) { const push = (.92 - e) * 90; ax += ex / e * push * 1.2; ay += ey / e * push * .6; } // pushed to the rim
        else { ax += -ey * 14; ay += ex * 7; }                                                 // free: a slow swirl
        if (e > 1) { ax -= ex / e * (e - 1) * 900; ay -= ey / e * (e - 1) * 500; }           // the walls
        b.vx += ax * h; b.vy += ay * h;
        const sp = Math.hypot(b.vx, b.vy), mx = match ? 34 : 22, mn = 9;
        if (sp > mx) { b.vx *= mx / sp; b.vy *= mx / sp; } else if (sp < mn) { b.vx *= mn / (sp || 1); b.vy *= mn / (sp || 1); }
        b.x += b.vx * h; b.y += b.vy * h;
        b.lit += ((match ? 1 : .22) - b.lit) * (1 - Math.exp(-h / .2));
      }
      const g = cv.begin();
      for (const b of B) { g.fillStyle = `rgba(240,240,240,${b.lit.toFixed(3)})`; shape(g, b); }
    };
    c.demo(async g => {
      const at = i => { const [x, w] = chipX(i); return [x + w / 2, 11]; };
      await g.wait(1600);
      await g.tap(...at(1)); await g.wait(2200);
      await g.tap(...at(2)); await g.wait(700);       // switch mid-flight
      await g.tap(...at(3)); await g.wait(2400);
      await g.tap(...at(0)); await g.wait(2000);
    });
  },
  ['Click a filter chip.', '点一个筛选标签。']);

/* ═════════════════════════════ Row 4 · Optics 光学 ═════════════════════════════ */

// 19 ─ Rack Focus Search: results come into focus by how well they match; the best one leads
def('Rack Focus Search', '对焦搜索',
  'Type to search: results rack into focus by how well they match — the best match sharpens and moves to the front; clearing the query lets everything soften evenly.',
  '输入搜索：结果按匹配程度依次对焦——最匹配的最清晰并排到最前；清空后，所有结果一起均匀失焦。',
  s => {
    const c = mk(s, 150, 118, 'rf');
    const APPS = [['Camera', '相机', 'camera'], ['Calendar', '日历', 'calendar rili'], ['Calculator', '计算器', 'calculator jisuanqi'],
      ['Clock', '时钟', 'clock shizhong'], ['Compass', '指南针', 'compass zhinanzhen'], ['Contacts', '通讯录', 'contacts tongxunlu']];
    c.html(`<label class="rf-in">${icon('search', 11, { sw: 2.2 })}<input type="text" spellcheck="false" autocomplete="off"><b class="rf-ph"></b></label>
      <div class="rf-list">${APPS.map(([e, z]) => `<div class="rf-r"><span>${T(e, z)}</span></div>`).join('')}</div><div class="rf-n"></div>`);
    const inp = c.q('input'), ph = c.q('.rf-ph'), rows = c.qa('.rf-r'), cnt = c.q('.rf-n');
    setText(ph, T('Search apps', '搜索应用'));
    const RH = 14, Y0 = 31;
    const R = APPS.map((a, i) => ({ y: new Spring(Y0 + i * RH, .32, .8), blur: new Spring(1.3, .28, .9), sc: new Spring(1, .3, .8), key: '' }));
    // fuzzy subsequence score: 1 = exact prefix, 0 = no match
    const score = (q, i) => {
      if (!q) return -1;
      let best = 0;
      for (const hay of [APPS[i][0].toLowerCase(), APPS[i][1], APPS[i][2]]) {
        let j = 0, run = 0, pts = 0, first = -1;
        for (let k = 0; k < hay.length && j < q.length; k++) {
          if (hay[k] === q[j]) { if (first < 0) first = k; run++; pts += 1 + run * .5; j++; } else run = 0;
        }
        if (j < q.length) continue;
        const max = q.length * (1 + (q.length + 1) * .25);
        best = Math.max(best, clamp(pts / max) * (first === 0 ? 1 : .7) * (q.length / Math.max(q.length, Math.min(hay.length, 8)) * .4 + .6));
      }
      return best;
    };
    let lastN = -1;
    const run = () => {
      const q = inp.value.trim().toLowerCase();
      ph.style.opacity = inp.value ? 0 : 1;
      const sc = APPS.map((_, i) => score(q, i));
      const order = APPS.map((_, i) => i).sort((a, b) => sc[b] - sc[a] || a - b);
      const top = Math.max(...sc);
      order.forEach((i, k) => {
        R[i].y.to(Y0 + k * RH);
        // the focus pull reaches the rows one after another, nearest first
        later(k * 45).then(() => {
          const b = !q ? 1.3 : sc[i] <= 0 ? 3.2 : (1 - sc[i] / top) * 2.6;
          R[i].blur.to(b);
          R[i].sc.to(q && sc[i] === top && top > 0 ? 1.08 : sc[i] > 0 || !q ? 1 : .94);
        });
      });
      const n = q ? sc.filter(v => v > 0).length : -1;
      if (n !== lastN) {
        roll(cnt, n < 0 ? T('All apps', '全部应用') : n ? T(`${n} match${n > 1 ? 'es' : ''}`, `${n} 个结果`) : T('No match', '没有结果'), n >= lastN ? 1 : -1);
        lastN = n;
      }
    };
    inp.addEventListener('input', run);
    inp.addEventListener('pointerdown', () => setTimeout(() => inp.focus(), 0));
    c.h.down = (p, e) => { if (e && p.y < 22) setTimeout(() => inp.focus(), 0); }; // only a real click takes keyboard focus
    run();
    c.frame = dt => {
      if (!c.zoomed && document.activeElement === inp) inp.blur();
      if (document.activeElement === inp) c.idleAt = Math.max(c.idleAt, NOW + 4); // typing is activity too: the demo waits
      R.forEach((r, i) => {
        r.y.step(dt); r.blur.step(dt); r.sc.step(dt);
        const key = `${r.y.v.toFixed(2)}${r.blur.v.toFixed(2)}${r.sc.v.toFixed(3)}`;
        if (key === r.key) return;
        r.key = key;
        rows[i].style.transform = `translateY(${r.y.v.toFixed(2)}px) scale(${r.sc.v.toFixed(3)})`;
        rows[i].style.filter = r.blur.v > .05 ? `blur(${r.blur.v.toFixed(2)}px)` : 'none';
        rows[i].style.opacity = (1 - r.blur.v * .17).toFixed(3);
      });
    };
    const type = async (g, str) => { for (const ch of str) { inp.value += ch; run(); await g.wait(170 + Math.random() * 90); } };
    const erase = async g => { while (inp.value) { inp.value = inp.value.slice(0, -1); run(); await g.wait(70); } };
    c.demo(async g => {
      await g.tap(60, 11);
      if (inp.value) { await erase(g); await g.wait(500); }
      await g.wait(500);
      await type(g, 'ca');
      await g.wait(900);
      await type(g, 'lc');                     // "calc" → Calculator leads
      await g.wait(1600);
      await erase(g);
      await g.wait(700);
      await type(g, 'co');
      await g.wait(1600);
      await erase(g);
      await g.wait(1200);
    });
  },
  ['Click the field and type, e.g. “cal”.', '点输入框输入，例如 “cal” 或 “ji”。']);

// 20 ─ Privacy Iris: camera on/off with a six-blade iris; hover while closed to peek
def('Privacy Iris', '隐私光圈',
  'Turn the camera off with a six-blade iris that turns as it closes; hovering a closed iris opens a small peek, and reversing mid-way is seamless.',
  '用六叶光圈关闭摄像头：叶片边旋转边收拢；关闭时悬停可以露出一条小缝窥看，中途反悔也能无缝回转。',
  s => {
    const c = mk(s, 150, 118, 'ir');
    const CX = 75, CY = 50, RO = 40;
    const cv = canvas(c, 150, 118);
    c.html(`<div class="ir-st"><i></i><span class="ir-l"></span></div>`);
    const dot = c.q('.ir-st i'), lab = c.q('.ir-l');
    const ap = new Spring(1, .42, .7);
    let on = true, peek = false;
    const sync = () => {
      ap.to(on ? 1 : peek ? .3 : 0);
      dot.classList.toggle('on', on);
      roll(lab, on ? T('Camera on', '摄像头已开') : T('Camera off', '摄像头已关'), on ? -1 : 1);
    };
    setText(lab, T('Camera on', '摄像头已开')); dot.classList.add('on');
    const inside = p => Math.hypot(p.x - CX, p.y - CY) < RO + 2;
    c.h.down = p => { if (!inside(p)) return; on = !on; peek = false; sync(); };
    c.h.hover = p => { const pk = !on && inside(p); if (pk !== peek) { peek = pk; ap.to(on ? 1 : peek ? .3 : 0); } };
    c.h.leave = () => { if (peek) { peek = false; ap.to(on ? 1 : 0); } };
    let t = 0;
    c.frame = dt => {
      t += dt;
      ap.step(dt);
      const g = cv.begin(), a = clamp(ap.v, -.05, 1.1);
      // the live view: a person breathing, behind the blades
      g.save();
      g.beginPath(); g.arc(CX, CY, RO, 0, TAU); g.clip();
      g.fillStyle = '#2a2a2a'; g.fillRect(CX - RO, CY - RO, RO * 2, RO * 2);
      const br = Math.sin(t * 1.6) * .6;
      g.fillStyle = '#6a6a6a';
      g.beginPath(); g.ellipse(CX, CY + 36 + br, 26, 20, 0, 0, TAU); g.fill();
      g.fillStyle = '#8a8a8a';
      g.beginPath(); g.ellipse(CX + Math.sin(t * .7) * 1.2, CY - 4 + br * .5, 11, 13, 0, 0, TAU); g.fill();
      g.fillStyle = `rgba(0,0,0,${(.55 * (1 - clamp(a))).toFixed(3)})`; g.fillRect(CX - RO, CY - RO, RO * 2, RO * 2);
      // six blades: each is bounded by a line tangent to the aperture circle, turning as it closes
      const r = Math.max(0, a) * RO * .98, twist = (1 - clamp(a)) * 50 * D2R;
      for (let i = 0; i < 6; i++) {
        const ph = i * TAU / 6 + twist + .3, nx = Math.cos(ph), ny = Math.sin(ph), tx = -ny, ty = nx;
        const bx = CX + nx * r, by = CY + ny * r, L = RO * 2.2;
        g.beginPath();
        g.moveTo(bx - tx * L * .25, by - ty * L * .25);
        g.lineTo(bx + tx * L, by + ty * L);
        g.lineTo(bx + tx * L + nx * L, by + ty * L + ny * L);
        g.lineTo(bx - tx * L * .25 + nx * L, by - ty * L * .25 + ny * L);
        g.closePath();
        const gr = g.createLinearGradient(bx, by, bx + nx * RO, by + ny * RO);
        gr.addColorStop(0, i % 2 ? '#3c3c3c' : '#444');
        gr.addColorStop(1, '#1c1c1c');
        g.fillStyle = gr; g.fill();
        g.strokeStyle = 'rgba(255,255,255,.16)'; g.lineWidth = .7;
        g.beginPath(); g.moveTo(bx - tx * L * .25, by - ty * L * .25); g.lineTo(bx + tx * L, by + ty * L); g.stroke();
      }
      g.restore();
      g.strokeStyle = '#4a4a4a'; g.lineWidth = 3; g.beginPath(); g.arc(CX, CY, RO + 1.5, 0, TAU); g.stroke();
      g.strokeStyle = '#1a1a1a'; g.lineWidth = 1; g.beginPath(); g.arc(CX, CY, RO + 3.4, 0, TAU); g.stroke();
    };
    c.demo(async g => {
      await g.wait(900);
      await g.tap(CX + 8, CY + 4);              // close
      await g.wait(900);
      await g.to(CX + 70, CY + 40, 500);        // leave, then come back to peek
      await g.wait(500);
      await g.to(CX - 6, CY + 10, 700);
      await g.wait(1100);
      await g.to(CX + 72, CY + 30, 500);
      await g.wait(500);
      await g.tap(CX, CY);                       // open…
      await g.wait(220);
      await g.tap(CX, CY);                       // …change your mind mid-way
      await g.wait(900);
      await g.tap(CX, CY);
      await g.wait(1400);
    });
  },
  ['Click the lens; hover a closed iris to peek.', '点击镜头；关闭时悬停可窥看。']);

// 21 ─ Loupe Preview: a jeweller's loupe over a contact sheet — magnifies, snaps gently, locks
def('Loupe Preview', '放大镜预览',
  'Glide a loupe over a contact sheet: it magnifies 2.6× with a curved-glass edge, snaps gently onto the nearest photo, and a click locks it to show the name.',
  '把放大镜滑过一张印样：放大 2.6 倍并带有曲面玻璃的边缘，会轻轻吸附到最近的照片上；点击锁定并显示名称。',
  s => {
    const c = mk(s, 150, 118, 'lp');
    const COLS = 4, ROWS = 3, TW = 28, TH = 22, GX = 6, GY = 6, X0 = 75 - (COLS * TW + (COLS - 1) * GX) / 2, Y0 = 10;
    const NM = [['Peak', '山峰'], ['Dune', '沙丘'], ['Tide', '潮汐'], ['Moon', '月亮'], ['Grove', '树林'], ['Pier', '码头'],
      ['Ridge', '山脊'], ['Mesa', '台地'], ['Bloom', '花开'], ['Rain', '雨'], ['Comet', '彗星'], ['Field', '田野']];
    const cv = canvas(c, 150, 118);
    c.html(`<div class="lp-n"></div>`);
    const lab = c.q('.lp-n');
    // the contact sheet, drawn once at high resolution
    const SK = 6, sheet = document.createElement('canvas');
    sheet.width = 150 * SK; sheet.height = 118 * SK;
    const sg = sheet.getContext('2d');
    sg.scale(SK, SK);
    const cell = i => [X0 + (i % COLS) * (TW + GX), Y0 + Math.floor(i / COLS) * (TH + GX)];
    const scene = (g, i, x, y) => {
      g.save(); g.beginPath(); g.rect(x, y, TW, TH); g.clip();
      g.fillStyle = ['#5a5a5a', '#6e6e6e', '#3e3e3e', '#1e1e1e', '#4a4a4a', '#5e5e5e'][i % 6]; g.fillRect(x, y, TW, TH);
      g.fillStyle = '#cfcfcf'; g.strokeStyle = '#d8d8d8'; g.lineWidth = .5;
      const m = (a, b) => [x + a * TW, y + b * TH];
      const poly = (...p) => { g.beginPath(); p.forEach(([a, b], k) => (k ? g.lineTo : g.moveTo).call(g, ...m(a, b))); g.closePath(); g.fill(); };
      switch (i) {
        case 0: poly([0, 1], [.45, .25], [.62, .5], [.75, .38], [1, 1]); g.fillStyle = '#fff'; poly([.38, .37], [.45, .25], [.52, .37]); break;
        case 1: g.fillStyle = '#a8a8a8'; g.beginPath(); g.moveTo(...m(0, .7)); g.quadraticCurveTo(...m(.35, .4), ...m(.7, .65)); g.quadraticCurveTo(...m(.85, .75), ...m(1, .6)); g.lineTo(...m(1, 1)); g.lineTo(...m(0, 1)); g.fill(); break;
        case 2: for (let k = 0; k < 4; k++) { g.beginPath(); for (let u = 0; u <= 1.001; u += .05) g.lineTo(...m(u, .35 + k * .17 + Math.sin(u * 12 + k) * .04)); g.stroke(); } break;
        case 3: g.beginPath(); g.arc(...m(.62, .4), TH * .26, 0, TAU); g.fill(); g.fillStyle = '#1e1e1e'; g.beginPath(); g.arc(...m(.7, .34), TH * .22, 0, TAU); g.fill(); break;
        case 4: for (let k = 0; k < 5; k++) { g.fillStyle = k % 2 ? '#9a9a9a' : '#bdbdbd'; g.beginPath(); g.arc(...m(.12 + k * .19, .55), TH * .22, 0, TAU); g.fill(); g.fillRect(...m(.11 + k * .19, .6), 1, TH * .4); } break;
        case 5: g.fillStyle = '#9a9a9a'; g.fillRect(...m(0, .62), TW * .7, 1.4); for (let k = 0; k < 4; k++) g.fillRect(...m(.08 + k * .18, .62), 1, TH * .38); g.fillStyle = '#d0d0d0'; g.beginPath(); g.arc(...m(.85, .28), 3, 0, TAU); g.fill(); break;
        case 6: g.fillStyle = '#a0a0a0'; poly([0, .8], [.2, .5], [.35, .62], [.55, .3], [.8, .55], [1, .45], [1, 1], [0, 1]); break;
        case 7: g.fillStyle = '#8a8a8a'; poly([.15, 1], [.25, .45], [.7, .45], [.82, 1]); g.fillStyle = '#e0e0e0'; g.beginPath(); g.arc(...m(.2, .22), 2.6, 0, TAU); g.fill(); break;
        case 8: for (let k = 0; k < 6; k++) { const a = k / 6 * TAU; g.beginPath(); g.ellipse(...m(.5 + Math.cos(a) * .14, .5 + Math.sin(a) * .18), 3.4, 2, a, 0, TAU); g.fill(); } g.fillStyle = '#5a5a5a'; g.beginPath(); g.arc(...m(.5, .5), 2, 0, TAU); g.fill(); break;
        case 9: for (let k = 0; k < 14; k++) { const u = (k * .37) % 1, v = (k * .61) % 1; g.fillRect(...m(u, v), .5, 3); } break;
        case 10: g.beginPath(); g.arc(...m(.72, .32), 2.2, 0, TAU); g.fill(); g.strokeStyle = 'rgba(220,220,220,.6)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(...m(.7, .33)); g.lineTo(...m(.1, .8)); g.stroke(); break;
        case 11: for (let k = 0; k < 6; k++) { g.fillStyle = k % 2 ? '#8a8a8a' : '#a4a4a4'; poly([0, .5 + k * .09], [1, .45 + k * .09], [1, .54 + k * .09], [0, .59 + k * .09]); } break;
      }
      g.restore();
    };
    NM.forEach((_, i) => { const [x, y] = cell(i); sg.fillStyle = '#f0f0f0'; sg.fillRect(x - 1.5, y - 1.5, TW + 3, TH + 3); scene(sg, i, x, y); });
    const lx = new Spring(150 + 30, .16, .85), ly = new Spring(60, .16, .85), show = new Spring(0, .22, .8);
    let locked = -1, near = -1, lastLab = '';
    const nearest = (x, y) => {
      let bi = -1, bd = 1e9;
      NM.forEach((_, i) => { const [cx0, cy0] = cell(i), d = Math.hypot(x - cx0 - TW / 2, y - cy0 - TH / 2); if (d < bd) { bd = d; bi = i; } });
      return [bi, bd];
    };
    const aim = p => {
      if (locked >= 0) return;
      const [i, d] = nearest(p.x, p.y), [cx0, cy0] = cell(i);
      const w = smooth(12, 3, d) * .75; // within a few px the loupe settles onto the photo
      lx.to(lerp(p.x, cx0 + TW / 2, w)); ly.to(lerp(p.y, cy0 + TH / 2, w));
      near = d < 16 ? i : -1;
      show.to(1);
    };
    const setLab = () => {
      const key = locked >= 0 ? 'L' + locked : near >= 0 ? 'n' + near : 'none';
      if (key === lastLab) return;
      lastLab = key;
      if (locked >= 0) roll(lab, `${icon('check', 9, { sw: 3 })} ${T(NM[locked][0], NM[locked][1])} · ${T('locked', '已锁定')}`);
      else if (near >= 0) roll(lab, T(NM[near][0], NM[near][1]));
      else roll(lab, T('Hover the sheet', '在印样上移动'));
    };
    c.h.hover = aim;
    c.h.move = aim;
    c.h.down = p => {
      if (locked >= 0) { locked = -1; aim(p); return setLab(); }
      aim(p);
      const [i, d] = nearest(p.x, p.y);
      if (d < 18) { locked = i; const [cx0, cy0] = cell(i); lx.to(cx0 + TW / 2); ly.to(cy0 + TH / 2); }
      setLab();
    };
    c.h.leave = () => { if (locked < 0) { show.to(0); near = -1; } };
    setLab();
    const MAG = 2.6, LR = 21;
    let lastKey = '';
    c.frame = dt => {
      lx.step(dt); ly.step(dt); show.step(dt);
      setLab();
      const key = `${lx.v.toFixed(2)},${ly.v.toFixed(2)},${show.v.toFixed(3)},${locked}`;
      if (key === lastKey && c.zoomed === c._lz) return;
      lastKey = key; c._lz = c.zoomed;
      const g = cv.begin(), r = LR * clamp(show.v, 0, 1.2);
      g.drawImage(sheet, 0, 0, 150, 118);
      if (r < .5) return;
      // shadow on the sheet
      g.fillStyle = 'rgba(0,0,0,.35)'; g.beginPath(); g.ellipse(lx.v + 2, ly.v + 4, r + 2, r + 2, 0, 0, TAU); g.fill();
      g.save();
      g.beginPath(); g.arc(lx.v, ly.v, r, 0, TAU); g.clip();
      g.fillStyle = '#141414'; g.fillRect(lx.v - r, ly.v - r, r * 2, r * 2);
      g.translate(lx.v, ly.v); g.scale(MAG, MAG); g.translate(-lx.v, -ly.v);
      g.drawImage(sheet, 0, 0, 150, 118);
      g.restore();
      // barrel edge: the glass darkens toward the rim, with a soft highlight
      const ed = g.createRadialGradient(lx.v, ly.v, r * .55, lx.v, ly.v, r);
      ed.addColorStop(0, 'rgba(0,0,0,0)'); ed.addColorStop(.8, 'rgba(0,0,0,.18)'); ed.addColorStop(1, 'rgba(0,0,0,.6)');
      g.fillStyle = ed; g.beginPath(); g.arc(lx.v, ly.v, r, 0, TAU); g.fill();
      const hl = g.createRadialGradient(lx.v - r * .4, ly.v - r * .45, 0, lx.v - r * .4, ly.v - r * .45, r * .55);
      hl.addColorStop(0, 'rgba(255,255,255,.22)'); hl.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = hl; g.beginPath(); g.arc(lx.v, ly.v, r, 0, TAU); g.fill();
      g.lineWidth = 3; g.strokeStyle = locked >= 0 ? '#f2f2f2' : '#8a8a8a';
      g.beginPath(); g.arc(lx.v, ly.v, r + 1, 0, TAU); g.stroke();
    };
    c.demo(async g => {
      if (locked >= 0) { await g.tap(lx.v, ly.v); await g.wait(300); }
      await g.to(...cell(0).map((v, k) => v + (k ? TH : TW) / 2 + 6), 700);
      await g.wait(400);
      await g.path(u => { const x = X0 + 10 + u * 100, y = Y0 + 10 + Math.sin(u * Math.PI) * 30; return [x, y]; }, 2600, EASE.lin);
      await g.wait(300);
      const [x9, y9] = cell(9);
      await g.to(x9 + TW / 2 + 4, y9 + TH / 2 - 3, 700);
      await g.wait(300);
      await g.tap(g.x, g.y);                      // lock
      await g.wait(1600);
      await g.tap(g.x, g.y);                      // unlock
      await g.to(160, 80, 600);
      await g.wait(900);
    });
  },
  ['Move over the photos; click to lock the loupe.', '在照片上移动；点击锁定放大镜。']);

// 22 ─ Shake Develop: an instant photo develops by itself, faster if you shake it
def('Shake Develop', '摇晃显影',
  'A wait you can take part in: the instant photo develops on its own along a film-like curve, and shaking it speeds it up. When it is done, tap to take another.',
  '可以参与的等待：拍立得照片会沿着胶片般的曲线自己显影，摇一摇会更快。显影完成后点击可以再拍一张。',
  s => {
    const c = mk(s, 150, 122, 'shd');
    const HX = 75, HY = 54, PW = 56, PH = 66;
    c.html(`<div class="shd-ph"><canvas></canvas><i class="shd-fl"></i></div><div class="shd-bar"><i></i></div><div class="shd-l"></div>`);
    const ph = c.q('.shd-ph'), pc = c.q('.shd-ph canvas'), fl = c.q('.shd-fl'), bar = c.q('.shd-bar i'), lab = c.q('.shd-l');
    const IW = 48, IH = 46, SK = 4;
    pc.width = IW * SK; pc.height = IH * SK;
    const g = pc.getContext('2d');
    g.scale(SK, SK);
    // the latent image: a lighthouse at dusk, as density 0..1
    const lat = document.createElement('canvas'); lat.width = IW * SK; lat.height = IH * SK;
    const lg = lat.getContext('2d'); lg.scale(SK, SK);
    (() => {
      const sky = lg.createLinearGradient(0, 0, 0, IH); sky.addColorStop(0, '#2a2a2a'); sky.addColorStop(.62, '#9a9a9a'); sky.addColorStop(.63, '#3a3a3a'); sky.addColorStop(1, '#1a1a1a');
      lg.fillStyle = sky; lg.fillRect(0, 0, IW, IH);
      lg.fillStyle = '#e8e8e8'; lg.beginPath(); lg.arc(34, 27, 5, 0, TAU); lg.fill();
      lg.fillStyle = '#101010'; lg.beginPath(); lg.moveTo(10, 29); lg.lineTo(20, 25); lg.lineTo(30, 29); lg.fill();
      lg.fillRect(13, 12, 5, 17); lg.fillRect(12, 9, 7, 4);
      lg.fillStyle = '#f0f0f0'; lg.fillRect(13.5, 10, 4, 2);
      lg.fillStyle = 'rgba(255,255,255,.25)'; lg.beginPath(); lg.moveTo(17, 11); lg.lineTo(48, 4); lg.lineTo(48, 14); lg.fill();
      lg.strokeStyle = 'rgba(255,255,255,.25)'; lg.lineWidth = .5;
      for (let k = 0; k < 5; k++) { lg.beginPath(); lg.moveTo(4 + k * 7, 33 + k * 2.4); lg.lineTo(14 + k * 8, 33 + k * 2.4); lg.stroke(); }
    })();
    const px = new Spring(HX, .3, .55), py = new Spring(HY, .3, .55), rot = new Spring(0, .5, .35);
    let dev = 0, grab = null, energy = 0, state = 'dev', lastKey = '', lastLab = '';
    const tr = tracker();
    const hd = d => 1 / (1 + Math.exp(-(d - .5) * 9));           // H&D-like: slow toe, fast middle, shoulder
    const paint = () => {
      const k = clamp((hd(dev) - hd(0)) / (hd(1) - hd(0)));
      g.globalAlpha = 1; g.fillStyle = '#c9c7c2'; g.fillRect(0, 0, IW, IH);           // undeveloped: a milky grey
      g.globalAlpha = k; g.drawImage(lat, 0, 0, IW, IH);
      g.globalAlpha = 1;
    };
    const setLab = () => {
      const key = state === 'done' ? 'done' : grab ? 'shake' : 'dev';
      if (key === lastLab) return;
      lastLab = key;
      roll(lab, key === 'done' ? T('Developed · tap for a new one', '已显影 · 点击再拍') : key === 'shake' ? T('Shaking speeds it up', '摇晃加速显影') : T('Developing…', '显影中…'));
    };
    const onPhoto = p => Math.abs(p.x - px.v) < PW / 2 && Math.abs(p.y - py.v) < PH / 2;
    c.h.down = p => {
      if (!onPhoto(p)) return;
      if (state === 'done') { // take another: the flash, then a fresh print
        state = 'dev'; dev = 0; lastKey = '';
        fl.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 500, easing: 'ease-out' });
        ph.animate([{ translate: '0 6px' }, { translate: '0 0' }], { duration: 400, easing: 'cubic-bezier(.2,.8,.2,1)' });
        return setLab();
      }
      grab = { dx: px.v - p.x, dy: py.v - p.y };
      tr.reset(p);
      setLab();
    };
    c.h.move = p => {
      if (!grab) return;
      tr.add(p);
      px.tune(.08, .9).to(p.x + grab.dx); py.tune(.08, .9).to(p.y + grab.dy);
      const v = tr.v;
      rot.to(clamp(-v.x * .05, -18, 18));
      energy = Math.min(1.6, energy + Math.hypot(v.x, v.y) * .0009);
    };
    c.h.up = () => {
      if (!grab) return;
      grab = null;
      const v = tr.v;
      px.tune(.4, .55).to(HX, v.x * .5); py.tune(.4, .55).to(HY, v.y * .5); rot.to(0);
      setLab();
    };
    setLab();
    c.frame = dt => {
      px.step(dt); py.step(dt); rot.step(dt);
      energy *= Math.exp(-dt / .35);
      if (state === 'dev') {
        dev = Math.min(1, dev + dt * (.06 + energy * .55));
        if (dev >= 1) { state = 'done'; setLab(); ph.animate([{ filter: 'brightness(1.35)' }, { filter: 'none' }], { duration: 500 }); }
      }
      const key = dev.toFixed(3);
      if (key !== lastKey) { lastKey = key; paint(); bar.style.transform = `scaleX(${dev.toFixed(3)})`; }
      const swing = rot.v + (grab ? 0 : 0);
      ph.style.transform = `translate(${(px.v - PW / 2).toFixed(2)}px, ${(py.v - PH / 2).toFixed(2)}px) rotate(${swing.toFixed(2)}deg)`;
    };
    paint();
    c.demo(async g2 => {
      if (state === 'done') { await g2.tap(HX, HY + 8); await g2.wait(500); }
      await g2.wait(1300);                         // it develops slowly by itself…
      await g2.to(HX + 4, HY + 10, 500);
      await g2.down();
      for (let k = 0; k < 7; k++) await g2.drag([[HX + (k % 2 ? 24 : -16), HY + 10 + (k % 2 ? -4 : 4)]], 170, EASE.lin); // …faster when shaken
      await g2.drag([[HX + 4, HY + 10]], 200);
      await g2.up();
      while (state !== 'done') await g2.wait(200);
      await g2.wait(1800);
      await g2.tap(HX, HY + 8);                   // take another
      await g2.wait(600);
    });
  },
  ['Drag the photo back and forth to shake it.', '左右拖动照片来摇晃它。']);

// 23 ─ AF Scanner: contrast-detect autofocus hunts (overshoot, reverse, smaller overshoot), then locks
def('AF Scanner', '对焦识别',
  'Scan a code the way a camera focuses: autofocus hunts past the sharpest point, reverses with smaller steps, then the brackets lock. Move the card and it hunts again.',
  '像相机对焦一样扫码：自动对焦先越过最清晰点，再以更小的步子反向回找，最后对焦框锁定。移动卡片会重新对焦。',
  s => {
    const c = mk(s, 150, 118, 'af');
    const VX = 8, VY = 6, VW = 134, VH = 88;
    c.html(`<div class="af-vf"><div class="af-card"><i class="qr"></i><span>${T('Ticket', '门票')}</span></div>
      <div class="af-br"><i></i><i></i><i></i><i></i></div></div>
      <div class="af-m"><i></i></div><div class="af-l"></div>`);
    const card = c.q('.af-card'), br = c.q('.af-br'), meter = c.q('.af-m i'), lab = c.q('.af-l');
    // the QR face, drawn once
    const qr = c.q('.af-card .qr');
    let bits = '';
    for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) {
      const finder = (x < 3 && y < 3) || (x > 5 && y < 3) || (x < 3 && y > 5);
      const on = finder ? !(x % 6 === 1 && y % 6 === 1) : ((x * 7 + y * 13 + x * y) % 5) < 2;
      if (on) bits += `<b style="left:${x * 2.4}px;top:${y * 2.4}px"></b>`;
    }
    qr.innerHTML = bits;
    const cx = new Spring(80, .3, .8), cy = new Spring(48, .3, .8);
    const bx = new Spring(75, .2, .75), by = new Spring(50, .2, .75), bs = new Spring(1.5, .2, .7);
    let huntT = 0, f = 0, fT = .5, dir = 1, speed = 1.6, best = 0, bestF = 0, state = 'hunt', grab = null, lastLab = '', lockT = 0;
    const depth = y => clamp(1 - (y - VY - 18) / (VH - 36)) * .8 + .1;   // higher in frame = farther away
    const sharp = () => Math.exp(-((f - fT) ** 2) / .006);
    const refocus = () => { huntT = fT; state = 'hunt'; dir = f < fT ? 1 : -1; speed = 1.6; best = 0; bestF = f; bs.to(1.5); bx.to(VX + VW / 2); by.to(VY + VH / 2); };
    const onCard = p => Math.abs(p.x - cx.v) < 27 && Math.abs(p.y - cy.v) < 18;
    c.h.down = p => {
      if (onCard(p)) { grab = { dx: cx.v - p.x, dy: cy.v - p.y }; return; }
      if (p.y < VY + VH && state === 'lock') { refocus(); }   // tap elsewhere: focus again
    };
    c.h.move = p => {
      if (!grab) return;
      cx.tune(.12, .9).to(clamp(p.x + grab.dx, VX + 27, VX + VW - 27));
      cy.tune(.12, .9).to(clamp(p.y + grab.dy, VY + 18, VY + VH - 18));
      fT = depth(cy.t);
      if (state !== 'hunt' || Math.abs(fT - huntT) > .05) refocus(); // the subject moved: hunt again
    };
    c.h.up = () => { grab = null; cx.tune(.3, .8); cy.tune(.3, .8); };
    fT = depth(48);
    c.frame = dt => {
      cx.step(dt); cy.step(dt);
      if (state === 'hunt') {
        // contrast-detect: move the lens, watch the sharpness, reverse and slow down once it falls
        f = clamp(f + dir * speed * dt, 0, 1);
        const sh = sharp();
        if (sh > best) { best = sh; bestF = f; }
        else if (sh < best - .12 || f <= 0 || f >= 1) { dir = -dir; speed *= .42; best = sh; }
        if (speed < .09) { state = 'settle'; lockT = NOW; }
      } else if (state === 'settle') {
        f += (bestF - f) * (1 - Math.exp(-dt / .05));
        if (NOW - lockT > .12) {
          state = 'lock';
          br.animate([{ scale: '1.1' }, { scale: '1' }], { duration: 220, easing: 'ease-out' });
        }
      }
      const sh = sharp();
      if (state === 'lock') { bx.to(cx.v); by.to(cy.v); bs.to(1); }
      bx.step(dt); by.step(dt); bs.step(dt);
      const blur = Math.abs(f - fT) * 9;
      card.style.transform = `translate(${(cx.v - VX - 27).toFixed(2)}px, ${(cy.v - VY - 16).toFixed(2)}px) scale(${(1.05 - depth(cy.v) * .35).toFixed(3)})`;
      card.style.filter = blur > .08 ? `blur(${blur.toFixed(2)}px)` : 'none';
      br.style.transform = `translate(${(bx.v - VX).toFixed(2)}px, ${(by.v - VY).toFixed(2)}px) scale(${bs.v.toFixed(3)})`;
      br.classList.toggle('lk', state === 'lock');
      meter.style.transform = `scaleX(${sh.toFixed(3)})`;
      const key = state === 'lock' ? 'lock' : 'hunt';
      if (key !== lastLab) { lastLab = key; roll(lab, key === 'lock' ? `${icon('check', 9, { sw: 3 })} ${T('Recognised · Ticket', '已识别 · 门票')}` : T('Focusing…', '对焦中…'), key === 'lock' ? 1 : -1); }
    };
    c.demo(async g => {
      await g.wait(2200);
      await g.to(cx.v, cy.v, 500);
      await g.down();
      await g.drag([[42, 30]], 800);             // move it far away: it hunts again
      await g.up();
      await g.wait(2400);
      await g.to(cx.v, cy.v, 500);
      await g.down();
      await g.drag([[96, 66]], 800);
      await g.up();
      await g.wait(2600);
    });
  },
  ['Drag the ticket to a new spot; it refocuses.', '拖动门票到新位置，会重新对焦。']);

// 24 ─ Prism Split: one bill enters the prism and disperses into N shares, cents reconciled
def('Prism Split', '棱镜分账',
  'Split a bill like light through a prism: drag the slider and the beam disperses into 1–4 rays, each carrying its share; leftover cents go to the first rays so it always adds up.',
  '像光穿过棱镜一样分账：拖动滑块，一束光散成 1–4 条，每条带着各自的份额；除不尽的分摊到前几条，总数始终对得上。',
  s => {
    const c = mk(s, 150, 120, 'pz');
    const TOTAL = 12800, PX = 56, PY = 48, EX = 66, EY = 50, RX = 104;
    c.html(`<svg class="pz-svg" viewBox="0 0 150 120" width="150" height="120">
      <path class="pz-beam" d="M4 ${PY + 4} L${PX - 4} ${PY + 2}"/>
      ${[0, 1, 2, 3].map(() => `<path class="pz-ray"/>`).join('')}
      <path class="pz-pr" d="M${PX} ${PY - 18} L${PX + 17} ${PY + 14} L${PX - 17} ${PY + 14} Z"/></svg>
      <div class="pz-in">¥128.00</div>
      ${[0, 1, 2, 3].map(() => `<div class="pz-a"></div>`).join('')}
      <div class="pz-sl"><i class="tk"></i><i class="tk"></i><i class="tk"></i><i class="tk"></i><b></b></div><div class="pz-l"></div>`);
    const rays = c.qa('.pz-ray'), amt = c.qa('.pz-a'), knob = c.q('.pz-sl b'), lab = c.q('.pz-l');
    const SX0 = 28, SX1 = 122, SY = 106;
    const v = new Spring(2, .25, .8);
    let n = 0, drag = false;
    const Y = [0, 1, 2, 3].map(() => new Spring(EY, .3, .7)), A = [0, 1, 2, 3].map(() => new Spring(0, .25, .85));
    const shares = k => { const b = Math.floor(TOTAL / k), r = TOTAL - b * k; return Array.from({ length: k }, (_, i) => b + (i < r ? 1 : 0)); };
    const money = x => '¥' + (x / 100).toFixed(2);
    const setN = k => {
      if (k === n) return;
      const dir = k > n ? 1 : -1;
      n = k;
      const sh = shares(k), gap = k === 1 ? 0 : Math.min(26, 72 / (k - 1));
      for (let i = 0; i < 4; i++) {
        if (i < k) {
          if (A[i].t === 0) Y[i].jump(Y[Math.max(0, i - 1)].v);       // a new ray splits off its neighbour
          Y[i].to(EY + (i - (k - 1) / 2) * gap); A[i].to(1);
          roll(amt[i], money(sh[i]), dir);
        } else { Y[i].to(Y[Math.max(0, k - 1)].t); A[i].to(0); }
      }
      const rem = TOTAL % k;
      roll(lab, k === 1 ? T('One payer', '一人付') : rem ? T(`${k} ways · +1¢ to first ${rem}`, `${k} 人分 · 前 ${rem} 人多 1 分`) : T(`${k} ways · even`, `${k} 人平分`), dir);
      knob.animate([{ scale: '1.25' }, { scale: '1' }], { duration: 180 });
    };
    const xToV = x => clamp(1 + (x - SX0) / (SX1 - SX0) * 3, 1, 4);
    const vToX = val => SX0 + (val - 1) / 3 * (SX1 - SX0);
    c.h.down = p => {
      if (p.y > SY - 12) { drag = true; v.tune(.08, 1).to(xToV(p.x)); }
      else if (p.x > 90) v.tune(.25, .8).to(n % 4 + 1); // tapping the rays adds a person (wraps 4 → 1)
    };
    c.h.move = p => { if (drag) v.to(xToV(p.x)); };
    c.h.up = () => { if (!drag) return; drag = false; v.tune(.25, .7).to(Math.round(v.t)); }; // detents: it settles on a whole number
    setN(2);
    let lastKey = '';
    c.frame = dt => {
      v.step(dt);
      setN(clamp(Math.round(v.v), 1, 4));
      Y.forEach(s => s.step(dt)); A.forEach(s => s.step(dt));
      knob.style.transform = `translateX(${(vToX(v.v) - SX0).toFixed(2)}px)`;
      const key = Y.map(s => s.v.toFixed(2)).join() + A.map(s => s.v.toFixed(3)).join();
      if (key === lastKey) return;
      lastKey = key;
      // the spread between rays follows the continuous slider value, so dragging feels like turning the prism
      for (let i = 0; i < 4; i++) {
        const y = Y[i].v, a = clamp(A[i].v), w = 1.6 + (i % 2) * .4;
        rays[i].setAttribute('d', `M${EX} ${EY - .8} L${RX} ${(y - w).toFixed(2)} L${RX} ${(y + w).toFixed(2)} L${EX} ${EY + .8} Z`);
        rays[i].style.opacity = (a * (1 - i * .14)).toFixed(3);
        amt[i].style.transform = `translate(${RX + 3}px, ${(y - 6).toFixed(2)}px)`;
        amt[i].style.opacity = a.toFixed(3);
      }
    };
    c.demo(async g => {
      await g.wait(1200);
      await g.to(vToX(v.v), SY, 500);
      await g.down();
      await g.drag([[vToX(3.15), SY]], 900);
      await g.up();
      await g.wait(1400);
      await g.to(vToX(v.v), SY, 300);
      await g.down();
      await g.drag([[vToX(4), SY]], 600);
      await g.wait(500);
      await g.drag([[vToX(1.2), SY]], 1300);     // sweep back: rays merge into one
      await g.up();
      await g.wait(1200);
      await g.to(vToX(v.v), SY, 300);
      await g.down();
      await g.drag([[vToX(2), SY]], 600);
      await g.up();
      await g.wait(1200);
    });
  },
  ['Drag the slider to split between 1–4 people.', '拖动滑块，在 1–4 人之间分账。']);

/* ═════════════════════════════ Row 5 · Music & dance 音乐与舞蹈 ═════════════════════════════ */

// 25 ─ Beat Tuner: closeness shown as beats — two near frequencies pulse slower as they converge
def('Beat Tuner', '拍频调音',
  'Tune by ear, shown as sight: your string and the reference add up into beats that slow down as you get closer; inside the tolerance the needle locks and glows.',
  '像调音一样对准：你的弦和标准音叠加出拍频，越接近拍子越慢；进入容差后指针锁定并发光。',
  s => {
    const c = mk(s, 150, 118, 'bt');
    const cv = canvas(c, 150, 118);
    c.html(`<i class="bt-tr"></i><div class="bt-peg"><i></i></div><div class="bt-l"></div><div class="bt-c"></div>`);
    const peg = c.q('.bt-peg'), lab = c.q('.bt-l'), cents = c.q('.bt-c');
    const MX = 75, MY = 44, MR = 34, PY = 98, PX0 = 22, PX1 = 128;
    let ct = 27, drag = null, locked = false, phase = 0, lastLab = '', glow = 0;
    const needle = new Spring(27, .35, .55);
    const status = () => {
      const key = locked ? 'lock' : Math.abs(ct) < 6 ? 'close' : ct > 0 ? 'sharp' : 'flat';
      if (key === lastLab) return;
      lastLab = key;
      roll(lab, key === 'lock' ? `${icon('check', 9, { sw: 3 })} ${T('In tune · A4', '已校准 · A4')}` : key === 'close' ? T('Almost — listen to the beats', '快了，看拍子')
        : key === 'sharp' ? T('Sharp — tune down', '偏高，往下调') : T('Flat — tune up', '偏低，往上调'));
    };
    const setCt = v => {
      ct = clamp(v, -50, 50);
      if (Math.abs(ct) < 1.5) { if (!locked) { locked = true; ct = 0; peg.animate([{ scale: '1.2' }, { scale: '1' }], { duration: 260 }); } }
      else locked = false;
      needle.to(ct);
      status();
    };
    c.h.down = p => { if (p.y > PY - 12) drag = { x: p.x, c: ct }; };
    // fine control: one pixel is half a cent; a lock needs a little pull to leave
    c.h.move = p => { if (!drag) return; const v = drag.c + (p.x - drag.x) * .5; if (locked && Math.abs(v) < 2.5) return; setCt(v); };
    c.h.up = () => { drag = null; };
    setCt(27);
    c.frame = dt => {
      needle.step(dt);
      const df = 440 * (Math.pow(2, ct / 1200) - 1);         // Hz between the two
      phase += Math.PI * Math.abs(df) * dt;
      glow += ((locked ? 1 : 0) - glow) * (1 - Math.exp(-dt / .25));
      peg.style.transform = `translateX(${(lerp(PX0, PX1, (ct + 50) / 100) - PX0).toFixed(2)}px)`;
      cents.textContent = (ct > 0 ? '+' : ct < 0 ? '−' : '±') + Math.abs(ct).toFixed(0) + '¢';
      const g = cv.begin();
      // dial
      g.lineCap = 'round';
      for (let k = -5; k <= 5; k++) {
        const a = -Math.PI / 2 + k * .12, r0 = k % 5 === 0 ? MR - 7 : MR - 4;
        g.strokeStyle = k === 0 ? `rgba(255,255,255,${(.5 + glow * .5).toFixed(2)})` : '#4a4a4a'; g.lineWidth = k === 0 ? 1.6 : 1;
        g.beginPath(); g.moveTo(MX + Math.cos(a) * r0, MY + Math.sin(a) * r0); g.lineTo(MX + Math.cos(a) * MR, MY + Math.sin(a) * MR); g.stroke();
      }
      if (glow > .01) { g.fillStyle = `rgba(255,255,255,${(glow * .08).toFixed(3)})`; g.beginPath(); g.arc(MX, MY, MR + 2, Math.PI * 1.1, Math.PI * 1.9); g.lineTo(MX, MY); g.fill(); }
      const na = -Math.PI / 2 + clamp(needle.v, -50, 50) / 10 * .12;
      g.strokeStyle = locked ? '#fff' : '#d8d8d8'; g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(MX, MY); g.lineTo(MX + Math.cos(na) * (MR - 2), MY + Math.sin(na) * (MR - 2)); g.stroke();
      g.fillStyle = '#d8d8d8'; g.beginPath(); g.arc(MX, MY, 2.4, 0, TAU); g.fill();
      // the superposed wave: carrier inside an envelope that beats at the difference frequency
      const W0 = 8, W1 = 142, Y = 64, A = 9;
      g.beginPath();
      for (let x = W0; x <= W1; x += .5) {
        const u = (x - W0) / (W1 - W0), env = Math.abs(Math.cos(u * 3.2 - phase));
        const y = Y + Math.sin(u * 140) * A * (locked ? 1 : env);
        x === W0 ? g.moveTo(x, y) : g.lineTo(x, y);
      }
      g.strokeStyle = locked ? 'rgba(255,255,255,.9)' : 'rgba(220,220,220,.7)'; g.lineWidth = .7; g.stroke();
    };
    c.demo(async g => {
      if (Math.abs(ct) < 10) { await g.to(lerp(PX0, PX1, (ct + 50) / 100), PY, 500); await g.down(); await g.drag([[g.x + 44, PY]], 600); await g.up(); await g.wait(600); }
      const x0 = lerp(PX0, PX1, (ct + 50) / 100);
      await g.to(x0, PY, 600);
      await g.down();
      await g.drag([[x0 - 34, PY]], 1400);        // beats slow down…
      await g.wait(400);
      await g.drag([[x0 - 50, PY]], 900);          // …past it (flat), beats speed up again…
      await g.wait(300);
      await g.drag([[x0 - 54 + 1, PY]], 700, EASE.out);   // …and back in: lock
      await g.up();
      await g.wait(2400);
    });
  },
  ['Drag the peg left or right until the beats stop.', '左右拖动旋钮，直到拍子消失。']);

// 26 ─ Knock Unlock: a rhythm password, matched by its intervals, not its tempo
def('Knock Unlock', '节奏解锁',
  'Unlock with a secret knock: taps become notes on a staff and the rhythm is matched by its proportions, at any tempo. Wrong knocks scatter and reset.',
  '用暗号敲门解锁：每次敲击变成五线谱上的音符，按节奏比例匹配，快慢都行。敲错了，音符会散落重置。',
  s => {
    const c = mk(s, 150, 118, 'ku');
    const PAT = [1, .5, .5, 1];               // long, short, short, long → five knocks
    c.html(`<div class="ku-pad"><i class="st"></i><i class="st"></i><i class="st"></i><div class="ku-hint"></div><div class="ku-notes"></div></div>
      <div class="ku-lock"><i class="sh"></i><i class="bd"></i></div><div class="ku-l"></div>`);
    const pad = c.q('.ku-pad'), notes = c.q('.ku-notes'), lk = c.q('.ku-lock'), lab = c.q('.ku-l'), hint = c.q('.ku-hint');
    // the hint: where the pattern's notes fall, faintly
    const sum = PAT.reduce((a, b) => a + b, 0);
    let a0 = 0;
    hint.innerHTML = [0, ...PAT].map(v => { a0 += v; return `<b style="left:${(10 + a0 / sum * 112).toFixed(1)}px"></b>`; }).join('');
    let taps = [], open = false, timer = 0, busy = false;
    setText(lab, T('Knock the secret rhythm', '敲出暗号节奏'));
    const layout = () => {
      if (!taps.length) return;
      const span = Math.max(.6, taps.at(-1) - taps[0]);
      [...notes.children].forEach((n, i) => { n.style.left = (10 + (taps[i] - taps[0]) / span * 112).toFixed(1) + 'px'; });
    };
    const judge = () => {
      if (taps.length !== PAT.length + 1) return false;
      const iv = taps.slice(1).map((t, i) => t - taps[i]), tot = iv.reduce((a, b) => a + b, 0);
      return iv.every((v, i) => Math.abs(v / tot - PAT[i] / sum) < PAT[i] / sum * .25 + .02);
    };
    const finish = async () => {
      busy = true;
      if (judge()) {
        open = true;
        [...notes.children].forEach((n, i) => setTimeout(() => n.classList.add('ok'), i * 60));
        lk.classList.add('open');
        roll(lab, `${icon('check', 9, { sw: 3 })} ${T('Unlocked', '已解锁')}`);
        await later(2600);
        notes.replaceChildren(); taps = [];
        roll(lab, T('Tap the lock to lock again', '点锁可重新上锁'), -1);
      } else {
        pad.animate([{ translate: '-4px 0' }, { translate: '4px 0' }, { translate: '-2px 0' }, { translate: '0 0' }], { duration: 300 });
        roll(lab, T(taps.length < 4 ? 'Too few knocks' : 'Wrong rhythm — try again', taps.length < 4 ? '敲得太少' : '节奏不对，再试一次'));
        [...notes.children].forEach((n, i) => n.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${(Math.random() - .5) * 30}px, 40px) rotate(${(Math.random() - .5) * 120}deg)`, opacity: 0 }],
          { duration: 600, delay: i * 30, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' }));
        await later(800);
        notes.replaceChildren(); taps = [];
        await later(500);
        roll(lab, T('Knock the secret rhythm', '敲出暗号节奏'), -1);
      }
      busy = false;
    };
    c.h.down = p => {
      if (Math.hypot(p.x - 136, p.y - 12) < 12) { // the lock: lock again
        if (open) { open = false; lk.classList.remove('open'); roll(lab, T('Knock the secret rhythm', '敲出暗号节奏')); }
        return;
      }
      if (open || busy || p.y > 86) return;
      if (taps.length >= 8) return;
      taps.push(NOW);
      const n = $('i', 'ku-n');
      notes.append(n);
      layout();
      n.animate([{ transform: 'translate(-50%,-50%) scale(1.6)', opacity: .4 }, { transform: 'translate(-50%,-50%) scale(1)', opacity: 1 }], { duration: 200, easing: 'ease-out' });
      pad.animate([{ scale: '.985' }, { scale: '1' }], { duration: 140 });
      timer = NOW + 1.1;                    // a pause ends the knock
      if (taps.length === 1) roll(lab, T('Listening…', '正在聆听…'));
    };
    c.frame = () => { if (taps.length && !busy && !open && NOW > timer) finish(); };
    c.demo(async g => {
      if (open) { await g.tap(136, 12); await g.wait(600); }
      while (busy) await g.wait(200);
      await g.wait(600);
      const knock = async (gaps, u) => { await g.tap(60, 48, 50); for (const v of gaps) { await g.wait(v * u - 80); await g.tap(60 + (Math.random() - .5) * 20, 48 + (Math.random() - .5) * 10, 50); } };
      await knock([1, 1, .5, 1], 380);               // wrong
      await g.wait(2200);
      await knock(PAT, 420);                         // right, slowly
      await g.wait(3400);
      await g.tap(136, 12);
      await g.wait(700);
      await knock(PAT, 260);                         // right again, faster: tempo doesn't matter
      await g.wait(3200);
    });
  },
  ['Tap the pad: long, short-short, long, long.', '敲击面板：长、短短、长、长。']);

// 27 ─ Bowstring Send: draw back to send; how far you draw sets the urgency
def('Bowstring Send', '拉弓发送',
  'Send with a bow: draw the message back — tension grows with the square of the pull and the arrow trembles near full draw. Release to fire Normal, Priority or Urgent; a tiny pull cancels.',
  '用弓来发送：把消息往后拉，张力随拉距的平方增加，满弓时箭会颤动。松手发射，按拉距分为普通、优先、紧急；拉得太少则取消。',
  s => {
    const c = mk(s, 150, 118, 'bw');
    const BX = 44, BY = 52, LIMB = 40, FULL = 36, TX = 138;
    c.html(`<svg class="bw-svg" viewBox="0 0 150 118" width="150" height="118"><path class="bw-limb"/><path class="bw-str"/>
      <g class="bw-ar"><line x1="-30" y1="0" x2="0" y2="0"/><path class="hd" d="M0 -3 L6 0 L0 3 Z"/><path class="fl" d="M-30 0 L-35 -3 M-30 0 L-35 3 M-27 0 L-32 -3 M-27 0 L-32 3"/><rect class="msg" x="-22" y="-5" width="13" height="10" rx="1.5"/></g>
      <g class="bw-tg"><rect x="${TX - 4}" y="${BY - 16}" width="8" height="32" rx="3"/><line x1="${TX - 4}" y1="${BY}" x2="${TX + 4}" y2="${BY}"/></g></svg>
      <div class="bw-sc">${[['Normal', '普通'], ['Priority', '优先'], ['Urgent', '紧急']].map(([e, z]) => `<span>${T(e, z)}</span>`).join('')}</div><div class="bw-l"></div>`);
    const limb = c.q('.bw-limb'), str = c.q('.bw-str'), ar = c.q('.bw-ar'), tg = c.q('.bw-tg'), sc = c.qa('.bw-sc > span'), lab = c.q('.bw-l');
    const pull = new Spring(0, .1, .35);  // when released the string snaps back with a little vibration
    let drag = null, fly = null, lastTier = -2, sent = 0, respawn = 0;
    const tier = d => d < 6 ? -1 : d < 17 ? 0 : d < 28 ? 1 : 2;
    setText(lab, T('Draw the arrow back', '把箭往后拉'));
    const showTier = (t, say) => {
      if (t === lastTier) return;
      const dir = t > lastTier ? 1 : -1;
      lastTier = t;
      sc.forEach((e, i) => e.classList.toggle('on', i === t));
      if (say) roll(lab, t < 0 ? T('Pull further to send', '再拉远一点才会发送') : T(`Let go: ${['Normal', 'Priority', 'Urgent'][t]}`, `松手：${['普通', '优先', '紧急'][t]}`), dir);
    };
    c.h.down = p => { if (fly || respawn || Math.abs(p.y - BY) > 16 || p.x > BX + 14 || p.x < BX - FULL - 34) return; drag = { x0: p.x + pull.v }; };
    c.h.move = p => { if (!drag) return; pull.jump(clamp(drag.x0 - p.x, 0, FULL + 4)); showTier(tier(pull.v), true); };
    c.h.up = () => {
      if (!drag) return;
      drag = null;
      const d = pull.v, t = tier(d);
      if (t < 0) { pull.to(0); roll(lab, T('Cancelled', '已取消')); showTier(-1); return; }
      fly = { x: BX - d, v: 220 + d * d * .6, t, d0: d };
      pull.jump(0).to(0, -d * 50);   // string snaps through and rings
      roll(lab, T(['Sent', 'Sent · priority', 'Sent · urgent'][t], ['已发送', '已优先发送', '已加急发送'][t]));
    };
    c.frame = dt => {
      if (!drag) pull.step(dt);
      const d = pull.v, tension = (clamp(d, 0, 50) / FULL) ** 2;
      const tremble = drag && d > FULL * .85 ? (Math.random() - .5) * 1.2 * (d / FULL) : 0;
      // limbs bend more as the string's tension rises
      const bend = 8 + tension * 9;
      limb.setAttribute('d', `M${BX - 4} ${BY - LIMB} Q${BX + bend} ${BY} ${BX - 4} ${BY + LIMB}`);
      str.setAttribute('d', `M${BX - 4} ${BY - LIMB} L${(BX - 4 - d).toFixed(2)} ${BY} L${BX - 4} ${BY + LIMB}`);
      if (fly) {
        fly.x += fly.v * dt;
        if (fly.x >= TX - 4) { // thunk: the target takes the hit, harder for higher tiers
          sent++;
          tg.animate([{ translate: '0 0' }, { translate: `${2 + fly.t * 2}px 0` }, { translate: '0 0' }], { duration: 260, easing: 'ease-out' });
          ar.setAttribute('transform', `translate(${TX - 4} ${BY})`);
          ar.style.opacity = 0;
          fly = null; respawn = NOW + .65;
        } else ar.setAttribute('transform', `translate(${fly.x.toFixed(2)} ${BY})`);
      } else if (!respawn) ar.setAttribute('transform', `translate(${(BX - 4 - d + 6).toFixed(2)} ${(BY + tremble).toFixed(2)})`);
      if (respawn && NOW >= respawn) { // a new arrow is nocked
        respawn = 0;
        ar.setAttribute('transform', `translate(${BX + 2} ${BY})`);
        ar.style.opacity = 1;
        ar.animate([{ opacity: 0, translate: '-8px 0' }, { opacity: 1, translate: '0 0' }], { duration: 260, easing: 'ease-out' });
        showTier(-1); roll(lab, T('Draw the arrow back', '把箭往后拉'), -1);
      }
      str.style.strokeWidth = (1 + tension * .4).toFixed(2);
    };
    c.demo(async g => {
      await g.wait(800);
      await g.to(BX - 6, BY, 500); await g.down();
      await g.drag([[BX - 10, BY]], 300); await g.up();          // a tiny pull: cancelled
      await g.wait(1100);
      await g.to(BX - 6, BY, 300); await g.down();
      await g.drag([[BX - 20, BY]], 700); await g.wait(250); await g.up();   // normal
      await g.wait(1600);
      await g.to(BX - 6, BY, 300); await g.down();
      await g.drag([[BX - 6 - FULL - 1, BY + 2]], 1500, EASE.out); await g.wait(700); await g.up(); // full draw: urgent
      await g.wait(1800);
    });
  },
  ['Drag the arrow back, then let go.', '把箭往后拖，然后松手。']);

// 28 ─ Formation Switch: grid ↔ list as choreography — each tile dances its own arc, reversible mid-step
def('Formation Switch', '队形切换',
  'Switch grid and list like dancers changing formation: each tile travels its own arc with a small delay after its neighbour, and switching back mid-move retraces the same paths.',
  '像舞者换队形一样切换网格和列表：每个方块沿自己的弧线移动，比邻居稍晚出发；中途切回，会沿原路返回。',
  s => {
    const c = mk(s, 150, 118, 'fs');
    c.html(`<div class="fs-seg"><span>${T('Grid', '网格')}</span><span>${T('List', '列表')}</span><i></i></div>`
      + Array.from({ length: 6 }, (_, i) => `<div class="fs-t"><i></i><b></b></div>`).join(''));
    const tiles = c.qa('.fs-t'), seg = c.qa('.fs-seg > span'), knob = c.q('.fs-seg i');
    const GRID = i => ({ x: 14 + (i % 3) * 42, y: 26 + Math.floor(i / 3) * 40, w: 38, h: 36 });
    const LIST = i => ({ x: 14, y: 25 + i * 14.5, w: 122, h: 12 });
    const U = tiles.map(() => new Spring(0, .5, .82));
    const KN = new Spring(0, .3, .8);
    let list = false;
    const go = to => {
      if (to === list) return;
      list = to;
      seg.forEach((e, i) => e.classList.toggle('on', i === (list ? 1 : 0)));
      KN.to(list ? 1 : 0);
      // the leader moves first; the others follow one beat later each (overlapping action)
      tiles.forEach((_, i) => { const k = list ? i : 5 - i; later(k * 55).then(() => { if (list === to) U[i].to(list ? 1 : 0); }); });
    };
    seg[0].classList.add('on');
    c.h.down = p => { if (p.y < 20) go(p.x > 75); else go(!list); };
    c.frame = dt => {
      KN.step(dt);
      knob.style.transform = `translateX(${(KN.v * 100).toFixed(2)}%)`;
      tiles.forEach((t, i) => {
        if (U[i].rest && t.dataset.k) return;
        t.dataset.k = 1;
        const u = U[i].step(dt), a = GRID(i), b = LIST(i), e = clamp(u, -.1, 1.1);
        // the path is an arc: the control point swings out to one side, alternating by column
        const side = i % 3 === 1 ? 1 : -1, mx = (a.x + b.x) / 2 + side * 14, my = (a.y + b.y) / 2 + 6;
        const q = clamp(e);
        const x = (1 - q) * (1 - q) * a.x + 2 * q * (1 - q) * mx + q * q * b.x + (e - q) * (b.x - a.x);
        const y = (1 - q) * (1 - q) * a.y + 2 * q * (1 - q) * my + q * q * b.y + (e - q) * (b.y - a.y);
        const w = lerp(a.w, b.w, e), h = lerp(a.h, b.h, e);
        const tilt = Math.sin(q * Math.PI) * side * 6 * (U[i].vel > 0 ? 1 : -1);
        t.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${tilt.toFixed(2)}deg)`;
        t.style.width = w.toFixed(2) + 'px';
        t.style.height = h.toFixed(2) + 'px';
        t.style.setProperty('--u', q.toFixed(3));
      });
    };
    c.demo(async g => {
      await g.wait(1300);
      await g.tap(list ? 46 : 104, 10);
      await g.wait(1700);
      await g.tap(46, 10);
      await g.wait(240);
      await g.tap(104, 10);                       // change your mind mid-move
      await g.wait(1700);
      await g.tap(46, 10);
      await g.wait(1500);
    });
  },
  ['Click Grid or List (or anywhere) — try it mid-move.', '点“网格”或“列表”（或任意处），可在移动中途切换。']);

// 29 ─ Envelope Talk: push-to-talk drawn as an ADSR envelope; slide left to cancel
def('Envelope Talk', '包络对讲',
  'Push to talk, drawn like a synth envelope: attack when you press, sustain while you talk, release when you let go. Slide left while holding to cancel; a too-short tap is ignored.',
  '按住说话，画成合成器的包络：按下时起音，说话时延音，松手时释音。按住时向左滑可以取消；太短的点按不会发送。',
  s => {
    const c = mk(s, 150, 118, 'ev');
    const cv = canvas(c, 150, 118);
    const MX = 75, MY = 98;
    c.html(`<div class="ev-cl"></div><div class="ev-x">‹ ${T('Cancel', '取消')}</div><div class="ev-mic">${icon('mic', 14, { sw: 2 })}</div><div class="ev-l"></div>`);
    const mic = c.q('.ev-mic'), xz = c.q('.ev-x'), clips = c.q('.ev-cl'), lab = c.q('.ev-l');
    const HIST = new Float32Array(120);
    let env = 0, hold = false, t0 = 0, dx = 0, cancel = false, stage = 'idle', lastLab = '', seed = 0;
    const A = .12, D = .18, SUS = .62, R = .35;
    const setLab = key => {
      if (key === lastLab) return; lastLab = key;
      const m = { idle: T('Hold to talk', '按住说话'), rec: T('Recording…', '录音中…'), cancel: T('Release to cancel', '松手取消'), short: T('Too short', '太短了'), sent: T('Sent', '已发送'), gone: T('Cancelled', '已取消') };
      roll(lab, m[key]);
    };
    setLab('idle');
    c.h.down = p => { if (Math.hypot(p.x - MX, p.y - MY) > 15) return; hold = true; t0 = NOW; dx = 0; cancel = false; stage = 'A'; seed = Math.random() * 10; mic.classList.add('on'); };
    c.h.move = p => {
      if (!hold) return;
      dx = clamp(p.x - MX, -60, 0);
      const was = cancel; cancel = dx < -34;
      if (cancel !== was) { xz.classList.toggle('arm', cancel); mic.animate([{ scale: cancel ? '1' : '.9' }, { scale: cancel ? '.9' : '1' }], { duration: 180, fill: 'forwards' }); }
    };
    c.h.up = () => {
      if (!hold) return;
      hold = false;
      mic.classList.remove('on'); xz.classList.remove('arm');
      mic.getAnimations().forEach(a => a.cancel());
      const len = NOW - t0;
      stage = 'R';
      if (cancel) { setLab('gone'); later(1000).then(() => setLab('idle')); }
      else if (len < .45) { setLab('short'); mic.animate([{ translate: '-3px 0' }, { translate: '3px 0' }, { translate: '0 0' }], { duration: 220 }); later(1000).then(() => setLab('idle')); }
      else {
        setLab('sent');
        const chip = $('div', 'ev-chip', `${icon('play', 7, { fill: 'currentColor', sw: 0 })}<i></i><span>0:${String(Math.max(1, Math.round(len))).padStart(2, '0')}</span>`);
        chip.querySelector('i').style.width = Math.min(46, 10 + len * 12) + 'px';
        clips.append(chip);
        chip.animate([{ transform: 'translateY(8px) scale(.9)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.2,.9,.3,1.2)' });
        while (clips.children.length > 2) clips.firstElementChild.remove();
        later(1100).then(() => setLab('idle'));
      }
      dx = 0;
    };
    let acc = 0;
    c.frame = dt => {
      // ADSR: attack to 1, decay to sustain, sustain with a voice-like flutter, release to 0
      if (hold) {
        const t = NOW - t0;
        const voice = SUS + Math.sin(t * 17 + seed) * .12 + Math.sin(t * 5.3 + seed * 2) * .14;
        const target = t < A ? t / A : t < A + D ? lerp(1, voice, (t - A) / D) : voice;
        env += (target - env) * (1 - Math.exp(-dt / .02));
        setLab(cancel ? 'cancel' : 'rec');
      } else env *= Math.exp(-dt / (R / 3));
      acc += dt;
      while (acc > 1 / 50) { acc -= 1 / 50; HIST.copyWithin(0, 1); HIST[HIST.length - 1] = env * (cancel && hold ? .35 : 1); }
      mic.style.transform = `translateX(${dx.toFixed(2)}px) scale(${(1 + env * .12).toFixed(3)})`;
      mic.style.boxShadow = `0 0 0 ${(env * 7).toFixed(2)}px rgba(255,255,255,${(.08 + env * .1).toFixed(3)})`;
      const g = cv.begin();
      // the envelope plot, scrolling left; labelled stages
      const X0 = 8, X1 = 142, Y0 = 46, H = 34;
      g.strokeStyle = '#2e2e2e'; g.lineWidth = 1; g.beginPath(); g.moveTo(X0, Y0 + .5); g.lineTo(X1, Y0 + .5); g.stroke();
      g.setLineDash([1.5, 2.5]); g.beginPath(); g.moveTo(X0, Y0 - SUS * H); g.lineTo(X1, Y0 - SUS * H); g.stroke(); g.setLineDash([]);
      g.beginPath(); g.moveTo(X0, Y0);
      for (let i = 0; i < HIST.length; i++) g.lineTo(X0 + i / (HIST.length - 1) * (X1 - X0), Y0 - HIST[i] * H);
      g.lineTo(X1, Y0); g.closePath();
      g.fillStyle = cancel && hold ? 'rgba(255,255,255,.08)' : 'rgba(255,255,255,.16)'; g.fill();
      g.beginPath();
      for (let i = 0; i < HIST.length; i++) g.lineTo(X0 + i / (HIST.length - 1) * (X1 - X0), Y0 - HIST[i] * H);
      g.strokeStyle = cancel && hold ? '#6a6a6a' : '#f0f0f0'; g.lineWidth = 1.2; g.stroke();
      g.fillStyle = '#5a5a5a'; g.font = '7px system-ui, sans-serif';
      g.fillText('S', X1 - 6, Y0 - SUS * H - 2);
    };
    c.demo(async g => {
      await g.wait(900);
      await g.to(MX, MY, 500); await g.down(); await g.wait(160); await g.up();      // a tap: too short
      await g.wait(1300);
      await g.down(); await g.wait(1700); await g.up();                                // talk: sent
      await g.wait(1600);
      await g.down(); await g.wait(800);
      await g.drag([[MX - 48, MY]], 600); await g.wait(400); await g.up();             // slide away: cancelled
      await g.to(MX, MY, 400);
      await g.wait(1400);
    });
  },
  ['Hold the mic to talk; slide left to cancel.', '按住麦克风说话；向左滑取消。']);

// 30 ─ Vinyl Scrub: play/pause with motor inertia; drag the record to scrub and fling it
def('Vinyl Scrub', '唱片搓碟',
  'Play and pause like a turntable: the platter spins up and brakes with friction instead of stopping dead. Drag the record to scrub, fling it to skip; the time follows the platter.',
  '像唱机一样播放和暂停：转盘会逐渐加速、靠摩擦刹停，而不是瞬间停下。拖动唱片可以搓碟定位，甩一下可以快进；时间跟着转盘走。',
  s => {
    const c = mk(s, 150, 118, 'vy');
    const CX = 62, CY = 54, RR = 44, SONG = 214;
    c.html(`<div class="vy-rec"><i class="lb"></i><i class="mk"></i></div><svg class="vy-svg" viewBox="0 0 150 118" width="150" height="118">
      <circle class="vy-pr" cx="${CX}" cy="${CY}" r="${RR + 3}" pathLength="100" transform="rotate(-90 ${CX} ${CY})"/>
      <g class="vy-arm"><circle cx="0" cy="0" r="4"/><path d="M0 0 L-4 40 L-10 48"/><rect x="-13" y="46" width="7" height="5" rx="1" transform="rotate(30 -10 48)"/></g></svg>
      <div class="vy-btn"></div><div class="vy-t"><b></b><span></span></div>`);
    const rec = c.q('.vy-rec'), pr = c.q('.vy-pr'), arm = c.q('.vy-arm'), btn = c.q('.vy-btn'), tt = c.q('.vy-t b'), st = c.q('.vy-t span');
    const RPS = .55, SECS_PER_REV = 3.6;     // one turn of the platter ≈ 3.6 s of music
    let ang = 0, w = 0, playing = false, grab = null, armA = new Spring(0, .6, .9), lastSec = -1, lastSt = '';
    const tr = tracker();
    const setBtn = () => {
      btn.innerHTML = playing ? icon('pause', 12, { fill: 'currentColor', sw: 0 }) : icon('play', 12, { fill: 'currentColor', sw: 0 });
      armA.to(playing ? 30 : 0);  // the arm swings onto the record to play, off it to rest
    };
    setBtn();
    const angAt = p => Math.atan2(p.y - CY, p.x - CX);
    c.h.down = p => {
      if (Math.hypot(p.x - 128, p.y - 92) < 13) { playing = !playing; setBtn(); btn.animate([{ scale: '.86' }, { scale: '1' }], { duration: 200 }); return; }
      const d = Math.hypot(p.x - CX, p.y - CY);
      if (d < 9) { playing = !playing; setBtn(); return; }               // the spindle also toggles
      if (d < RR + 2) { grab = { a: angAt(p), t: NOW }; tr.reset({ x: ang, y: 0 }); w = 0; }
    };
    c.h.move = p => {
      if (!grab) return;
      const a = angAt(p);
      let da = a - grab.a;
      if (da > Math.PI) da -= TAU; else if (da < -Math.PI) da += TAU;
      grab.a = a;
      ang = Math.max(0, ang + da);
      tr.add({ x: ang, y: 0 });
    };
    c.h.up = () => { if (!grab) return; grab = null; w = clamp(tr.v.x, -40, 40); };  // fling: keeps the hand's angular speed
    c.frame = dt => {
      if (!grab) {
        const target = playing ? RPS * TAU : 0;
        // motor torque when playing, friction braking when not: neither is instant
        const k = playing ? 1.6 : (Math.abs(w) > target ? 2.2 : 1.6);
        w += (target - w) * (1 - Math.exp(-dt * k));
        ang = Math.max(0, ang + w * dt);
        if (ang === 0 && w < 0) w = 0;
      }
      const sec = Math.min(SONG, ang / TAU * SECS_PER_REV);
      if (sec >= SONG && playing) { playing = false; setBtn(); }
      armA.step(dt);
      rec.style.transform = `rotate(${(ang * R2D).toFixed(2)}deg)`;
      arm.setAttribute('transform', `translate(134 14) rotate(${(armA.v + (armA.v / 30) * sec / SONG * 14).toFixed(2)})`);
      pr.style.strokeDasharray = `${(sec / SONG * 100).toFixed(2)} 100`;
      const s0 = Math.floor(sec);
      if (s0 !== lastSec) { lastSec = s0; tt.textContent = `${Math.floor(s0 / 60)}:${String(s0 % 60).padStart(2, '0')}`; }
      const key = grab ? 'scrub' : Math.abs(w) > RPS * TAU * 1.3 ? 'skip' : playing ? (w < RPS * TAU * .9 ? 'up' : 'play') : Math.abs(w) > .2 ? 'brake' : 'stop';
      if (key !== lastSt) {
        lastSt = key;
        setText(st, { scrub: T('Scrubbing', '搓碟中'), skip: T('Fast', '快进'), up: T('Spinning up', '加速中'), play: T('Playing', '播放中'), brake: T('Braking', '刹停中'), stop: T('Paused', '已暂停') }[key]);
      }
    };
    c.demo(async g => {
      if (ang > 140) ang = 0;
      await g.wait(800);
      await g.tap(128, 92);                     // play: it spins up
      await g.wait(2400);
      await g.tap(128, 92);                     // pause: it brakes
      await g.wait(1500);
      await g.to(CX + 30, CY - 20, 500); await g.down();
      await g.path(u => { const a = -.6 + u * 2.2; return [CX + Math.cos(a) * 34, CY + Math.sin(a) * 34]; }, 700, EASE.in); // fling forward
      await g.up();
      await g.wait(1500);
      await g.to(CX + 30, CY + 18, 400); await g.down();
      await g.path(u => { const a = .6 - Math.sin(u * Math.PI * 2) * .5; return [CX + Math.cos(a) * 34, CY + Math.sin(a) * 34]; }, 1100, EASE.lin); // scrub back and forth
      await g.up();
      await g.wait(1200);
    });
  },
  ['Click play; drag or fling the record to scrub.', '点播放；拖动或甩动唱片来定位。']);

/* ═════════════════════════════ Row 6 · Games & everyday 游戏与日常 ═════════════════════════════ */

// 31 ─ Combo Clap: a decaying combo window — keep clapping to raise the multiplier, pause to cash in
def('Combo Clap', '连击鼓掌',
  'Applause with a combo: each clap inside the draining window raises the multiplier; stop and the combo cashes into the total. There is a cap, and it says so.',
  '带连击的鼓掌：在不断缩短的时间窗内连续点击，倍数会升高；停下来，连击就会结算进总数。有上限，到了会告诉你。',
  s => {
    const c = mk(s, 150, 118, 'cc');
    const BX = 75, BY = 60, CAP = 60;
    c.html(`<div class="cc-tot"><b></b><span>${T('claps', '掌声')}</span></div>
      <svg class="cc-svg" viewBox="0 0 150 118" width="150" height="118"><circle class="cc-tr" cx="${BX}" cy="${BY}" r="26"/>
      <circle class="cc-ring" cx="${BX}" cy="${BY}" r="26" pathLength="100" transform="rotate(-90 ${BX} ${BY})"/></svg>
      <div class="cc-btn"><i class="l"></i><i class="r"></i></div><div class="cc-x"></div><div class="cc-fx"></div><div class="cc-l"></div>`);
    const tot = c.q('.cc-tot b'), ring = c.q('.cc-ring'), btn = c.q('.cc-btn'), mx = c.q('.cc-x'), fx = c.q('.cc-fx'), lab = c.q('.cc-l');
    let total = 128, combo = 0, pend = 0, until = 0, win = 1, mult = 1, lastLab = '', mine = 0;
    tot.textContent = total;
    const MUL = n => n >= 10 ? 4 : n >= 6 ? 3 : n >= 3 ? 2 : 1;
    const setLab = (key, html) => { if (key !== lastLab) { lastLab = key; roll(lab, html); } };
    setLab('idle', T('Tap fast to build a combo', '快速连点可以连击'));
    const cash = () => {
      if (!pend) return;
      const from = +tot.textContent, to = total;
      const t0 = NOW;
      const step = () => { const u = clamp((NOW - t0) / .5); tot.textContent = Math.round(lerp(from, to, EASE.out(u))); if (u < 1) later(16).then(step); };
      step();
      tot.parentElement.animate([{ scale: '1.12' }, { scale: '1' }], { duration: 300, easing: 'cubic-bezier(.3,1.6,.5,1)' });
      setLab('cash' + total, T(`+${pend} from a ${combo}-clap combo`, `连击 ${combo} 次 · +${pend}`));
      pend = 0; combo = 0; mult = 1;
      mx.classList.remove('on');
    };
    c.h.down = p => {
      if (Math.hypot(p.x - BX, p.y - BY) > 24) return;
      if (mine >= CAP) { // the cap: refuse, and say why
        btn.animate([{ translate: '-3px 0' }, { translate: '3px 0' }, { translate: '0 0' }], { duration: 200 });
        return setLab('cap', T(`That’s the max (${CAP})`, `已达上限（${CAP}）`));
      }
      combo++;
      const m = MUL(combo), add = Math.min(m, CAP - mine);
      mine += add; total += add; pend += add;
      win = Math.max(.45, 1.1 - combo * .04);       // the window narrows as the combo grows
      until = NOW + win;
      if (m !== mult) { mult = m; mx.classList.add('on'); setText(mx, '×' + m); mx.animate([{ scale: '1.6' }, { scale: '1' }], { duration: 260, easing: 'cubic-bezier(.3,1.6,.5,1)' }); }
      btn.animate([{ scale: '.88' }, { scale: '1' }], { duration: 160, easing: 'ease-out' });
      btn.classList.remove('k'); void btn.offsetWidth; btn.classList.add('k');
      const f = $('b', 'cc-p', '+' + add);
      f.style.left = BX + (Math.random() - .5) * 24 + 'px';
      fx.append(f);
      f.animate([{ transform: 'translate(-50%, 0) scale(.8)', opacity: 1 }, { transform: `translate(-50%, -30px) scale(${1 + m * .12})`, opacity: 0 }], { duration: 700, easing: 'cubic-bezier(.2,.7,.3,1)' }).onfinish = () => f.remove();
      setLab('combo' + combo, T(`Combo ${combo} · ${pend} pending`, `连击 ${combo} · 待结算 ${pend}`));
    };
    c.frame = () => {
      const left = combo ? clamp((until - NOW) / win) : 0;
      ring.style.strokeDasharray = `${(left * 100).toFixed(2)} 100`;
      if (combo && NOW >= until) cash();
    };
    c.demo(async g => {
      if (mine >= CAP) { mine = 0; await g.wait(800); }
      await g.wait(1000);
      for (let k = 0; k < 2; k++) { await g.tap(BX, BY, 60); await g.wait(500); }
      await g.wait(1600);
      for (let k = 0; k < 11; k++) { await g.tap(BX + (Math.random() - .5) * 6, BY + (Math.random() - .5) * 6, 50); await g.wait(150 + k * 8); }
      await g.wait(2400);
    });
  },
  ['Click the clap button quickly, then pause.', '快速连点鼓掌按钮，然后停下。']);

// 32 ─ Rewind Undo: a deletion is a recording you can scrub backwards
def('Rewind Undo', '回溯撤销',
  'Undo by rewinding: a deletion plays as a little film, and the scrubber lets you drag it backwards at your own pace. Let go past halfway to restore it; otherwise it completes.',
  '用倒带来撤销：删除被录成一小段影片，拖动进度条可以按自己的节奏倒放。松手时过半就恢复，否则删除完成。',
  s => {
    const c = mk(s, 150, 118, 'ru');
    const ITEMS = [['Groceries list', '购物清单'], ['Trip ideas', '旅行灵感'], ['Gift for Mum', '给妈妈的礼物'], ['Book notes', '读书笔记']];
    c.html(`<div class="ru-list">${ITEMS.map(([e, z]) => `<div class="ru-c"><span>${T(e, z)}</span><i class="x">${icon('trash', 9, { sw: 2.2 })}</i></div>`).join('')}</div>
      <div class="ru-sc"><i class="tr"></i><i class="fl"></i><b></b><i class="tm"></i></div><div class="ru-l"></div>`);
    const cards = c.qa('.ru-c'), sc = c.q('.ru-sc'), fill = c.q('.ru-sc .fl'), knob = c.q('.ru-sc b'), tm = c.q('.ru-sc .tm'), lab = c.q('.ru-l');
    const RH = 21, Y0 = 4, SX0 = 12, SX1 = 138;
    const gone = new Set();
    let del = -1, p = new Spring(0, .55, 1), drag = false, expire = 0, lastLab = '';
    const setLab = (key, html, dir) => { if (key !== lastLab) { lastLab = key; roll(lab, html, dir); } };
    setLab('idle', T('Delete a note, then rewind', '删除一条，再倒带回来'));
    const commit = () => { if (del < 0) return; gone.add(del); del = -1; sc.classList.remove('on'); };
    const visible = () => cards.map((_, i) => i).filter(i => !gone.has(i));
    c.h.down = q => {
      if (del >= 0 && q.y > 92) { drag = true; p.tune(.06, 1); return c.h.move(q); }
      const vis = visible();
      for (const i of vis) {
        const y = Number(cards[i].dataset.y || 0);
        if (q.y > y && q.y < y + 18 && q.x > 116) {
          if (i === del) return;
          commit();                                        // a second deletion commits the pending one
          del = i; p.jump(0).tune(.55, 1).to(1);
          expire = NOW + 5;
          sc.classList.add('on');
          return setLab('del' + i, T('Deleted · drag back to undo', '已删除 · 往回拖可撤销'));
        }
      }
    };
    c.h.move = q => { if (!drag) return; p.to(clamp((q.x - SX0) / (SX1 - SX0))); expire = Math.max(expire, NOW + 2); };
    c.h.up = () => {
      if (!drag) return;
      drag = false;
      p.tune(.35, .9);
      if (p.v < .5) { p.to(0); setLab('back', T('Restored', '已恢复'), -1); }
      else { p.to(1); setLab('del' + del + 'k', T('Still deleted', '仍然删除'), 1); }
    };
    c.frame = dt => {
      p.step(dt);
      const u = clamp(p.v);
      if (del >= 0 && !drag && p.rest && p.v === 0) { del = -1; sc.classList.remove('on'); later(1200).then(() => { if (del < 0) setLab('idle', T('Delete a note, then rewind', '删除一条，再倒带回来')); }); }
      if (del >= 0 && !drag && NOW > expire && p.rest) { commit(); setLab('done', T('Deleted for good', '已永久删除')); later(1400).then(() => { if (del < 0) setLab('idle', T('Delete a note, then rewind', '删除一条，再倒带回来')); }); }
      // the deletion film: 0–.45 the card slides out and tilts, .25–.6 it fades, .45–1 the gap closes
      let y = Y0;
      cards.forEach((el, i) => {
        if (gone.has(i)) { el.style.display = 'none'; return; }
        el.style.display = '';
        let tx = 0, op = 1, rot = 0, h = 1;
        if (i === del) {
          const a = EASE.in(clamp(u / .45)), b = clamp((u - .25) / .35), cl = EASE.mj(clamp((u - .45) / .55));
          tx = a * 70; rot = a * 6; op = 1 - b; h = 1 - cl;
        }
        el.dataset.y = y;
        el.style.transform = `translate(${tx.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${rot.toFixed(2)}deg)`;
        el.style.opacity = op.toFixed(3);
        y += RH * h;
      });
      knob.style.transform = `translateX(${(u * (SX1 - SX0)).toFixed(2)}px)`;
      fill.style.transform = `scaleX(${u.toFixed(3)})`;
      tm.style.transform = `scaleX(${del >= 0 ? clamp((expire - NOW) / 5).toFixed(3) : 0})`;
    };
    c.demo(async g => {
      if (gone.size >= 3) { gone.clear(); await g.wait(400); }
      await g.wait(800);
      const v = visible(), i = v[1] ?? v[0];
      await g.tap(126, Number(cards[i].dataset.y) + 9);       // delete
      await g.wait(1300);
      await g.to(SX1, 104, 500); await g.down();
      await g.drag([[SX0 + 80, 104]], 900);                  // rewind a little: the card peeks back
      await g.wait(400);
      await g.drag([[SX0 + 30, 104]], 700);                  // past halfway
      await g.up();
      await g.wait(1600);
      await g.tap(126, Number(cards[v[0]].dataset.y) + 9);   // delete another and let it go
      await g.wait(6600);
    });
  },
  ['Click a trash icon, then drag the bar back.', '点垃圾桶，然后把进度条往回拖。']);

// 33 ─ Checkpoint Save: a flag on a pole — limp when there are unsaved edits, raised and waving when saved
def('Checkpoint Save', '存档旗帜',
  'Save like reaching a checkpoint: edits make the flag droop and a dot pulse; Save raises it and it waves. Saving while clean says so, and an edit made during a save keeps the file unsaved.',
  '像游戏存档点一样保存：一有修改，旗帜就垂下、圆点闪烁；保存时旗帜升起并飘扬。没有改动时再按会提示已保存；保存过程中的修改会让文件保持未保存状态。',
  s => {
    const c = mk(s, 150, 118, 'cs');
    const WORDS = ['brave', 'quiet', 'golden', 'tiny', 'early', 'blue'];
    c.html(`<div class="cs-doc"><p class="a">${T('The fox was', '狐狸很')} <em></em></p><i></i><i></i><i class="s"></i></div>
      <svg class="cs-svg" viewBox="0 0 150 118" width="150" height="118"><line class="cs-pole" x1="122" y1="12" x2="122" y2="86"/><path class="cs-flag"/><circle class="cs-knob" cx="122" cy="11" r="1.8"/></svg>
      <div class="cs-btn">${T('Save', '保存')}</div><div class="cs-st"><i></i><span></span></div>`);
    const em = c.q('.cs-doc em'), flag = c.q('.cs-flag'), btn = c.q('.cs-btn'), dot = c.q('.cs-st i'), st = c.q('.cs-st span');
    em.textContent = WORDS[0];
    let dirty = false, saving = false, editedDuring = false, wi = 0, t = 0, lastSt = '', savedAt = '10:41';
    const H = new Spring(1, .5, .7), limp = new Spring(0, .6, .6);   // flag height on the pole, and how limp it hangs
    const setSt = (key, html) => { if (key !== lastSt) { lastSt = key; roll(st, html); } };
    setSt('saved' + savedAt, T(`Saved ${savedAt}`, `已保存 ${savedAt}`));
    const edit = () => {
      wi = (wi + 1) % WORDS.length;
      em.textContent = WORDS[wi];
      em.animate([{ background: 'rgba(255,255,255,.35)' }, { background: 'transparent' }], { duration: 500 });
      dirty = true;
      if (saving) editedDuring = true;
      else { H.to(.55); limp.to(1); setSt('dirty', T('Unsaved changes', '有未保存的修改')); }
      dot.classList.add('on');
    };
    const save = async () => {
      if (saving) return;
      if (!dirty) { // idempotent: nothing to do, and it says so
        limp.to(0, 3); btn.animate([{ translate: '0 -2px' }, { translate: '0 0' }], { duration: 220, easing: 'ease-out' });
        setSt('already' + savedAt, T(`Already saved · ${savedAt}`, `已经保存过 · ${savedAt}`));
        return;
      }
      saving = true; editedDuring = false;
      btn.classList.add('busy');
      setSt('saving', T('Saving…', '保存中…'));
      H.to(1); limp.to(0);
      await later(650);
      saving = false;
      btn.classList.remove('busy');
      const m = 41 + Math.floor(NOW / 60) % 18, sec = Math.floor(NOW % 60);
      savedAt = `10:${m}:${String(sec).padStart(2, '0')}`;
      if (editedDuring) { dirty = true; H.to(.55); limp.to(1); setSt('dirty2', T('Edited while saving · unsaved', '保存时有新修改 · 未保存')); }
      else { dirty = false; dot.classList.remove('on'); setSt('saved' + savedAt, T(`Saved ${savedAt}`, `已保存 ${savedAt}`)); limp.to(0, -6); }
    };
    c.h.down = p => {
      if (p.x > 104 && p.y > 88) return save();
      if (p.x < 104 && p.y < 80) edit();
    };
    c.frame = dt => {
      t += dt;
      H.step(dt); limp.step(dt);
      // cloth: a travelling wave whose amplitude falls as the flag goes limp
      const top = lerp(80, 13, H.v), L = limp.v, W = 22, Hh = 13, amp = 2.4 * (1 - L) + .4;
      let d = `M122 ${top.toFixed(2)}`;
      const pt = (u, v) => {
        const wx = u * W * (1 - L * .55), sag = L * u * u * 10;
        const y = top + v * Hh + Math.sin(u * 5 - t * 7) * amp * u + sag;
        return `${(122 + wx).toFixed(2)} ${y.toFixed(2)}`;
      };
      for (let k = 1; k <= 10; k++) d += ` L${pt(k / 10, 0)}`;
      for (let k = 10; k >= 0; k--) d += ` L${pt(k / 10, 1)}`;
      flag.setAttribute('d', d + 'Z');
    };
    c.demo(async g => {
      await g.wait(1200);
      await g.tap(130, 100);                   // already saved
      await g.wait(1400);
      await g.tap(60, 18); await g.wait(500);  // edit: the flag droops
      await g.tap(60, 18); await g.wait(1200);
      await g.tap(130, 100);                   // save: it rises
      await g.wait(200);
      await g.tap(60, 18);                     // edit during the save
      await g.wait(1600);
      await g.tap(130, 100);
      await g.wait(2200);
    });
  },
  ['Click the text to edit, then Save.', '点文字进行修改，然后点保存。']);

// 34 ─ Cooldown Resend: a radial cooldown that refuses politely and escalates after repeats
def('Cooldown Resend', '冷却重发',
  'Resend a code with a cooldown: a radial sweep counts down, a press too early is refused with a nudge and the seconds left, repeated sends wait longer, and a glint invites the next press.',
  '带冷却的重发验证码：环形倒计时转动；太早按会被轻轻拒绝并显示剩余秒数；多次重发后等待更久；冷却结束时一道光提示可以再按。',
  s => {
    const c = mk(s, 150, 118, 'cdr');
    c.html(`<div class="cdr-msg">${T('Code sent to ••• 2048', '验证码已发至 ••• 2048')}</div><div class="cdr-code">${'<i></i>'.repeat(4)}</div>
      <div class="cdr-btn"><svg viewBox="0 0 28 28" width="28" height="28"><circle class="tr" cx="14" cy="14" r="11"/><circle class="sw" cx="14" cy="14" r="11" pathLength="100" transform="rotate(-90 14 14)"/></svg>
      <span class="lb"></span><i class="gl"></i></div><div class="cdr-tip"></div><div class="cdr-n"></div>`);
    const btn = c.q('.cdr-btn'), sw = c.q('.cdr-btn .sw'), lb = c.q('.cdr-btn .lb'), gl = c.q('.cdr-btn .gl'), tip = c.q('.cdr-tip'), nn = c.q('.cdr-n');
    let sends = 1, until = 0, dur = 6, ready = false, lastS = -1;
    const CD = n => n < 3 ? 6 : n < 4 ? 12 : 24;          // repeated sends wait longer (scaled down from 30/60/120 s)
    const start = () => { dur = CD(sends); until = NOW + dur; ready = false; btn.classList.remove('rdy'); };
    const dots = () => setText(nn, sends >= 3 ? T(`Sent ${sends} times · waits get longer`, `已发送 ${sends} 次 · 等待会变长`) : T(`Sent ${sends} time${sends > 1 ? 's' : ''}`, `已发送 ${sends} 次`));
    start(); dots();
    c.h.down = p => {
      if (Math.abs(p.x - 75) > 50 || Math.abs(p.y - 66) > 15) return;
      if (!ready) { // refuse: a shake and the seconds left
        const left = Math.ceil(until - NOW);
        btn.animate([{ translate: '-4px 0' }, { translate: '4px 0' }, { translate: '-2px 0' }, { translate: '0 0' }], { duration: 260 });
        setText(tip, T(`Wait ${left}s`, `请等 ${left} 秒`));
        tip.getAnimations().forEach(a => a.cancel());
        tip.animate([{ opacity: 0, transform: 'translate(-50%, 4px)' }, { opacity: 1, transform: 'translate(-50%, 0)', offset: .15 }, { opacity: 1, transform: 'translate(-50%, 0)', offset: .8 }, { opacity: 0, transform: 'translate(-50%, 0)' }], { duration: 1300 });
        return;
      }
      sends++;
      dots();
      btn.animate([{ scale: '.92' }, { scale: '1' }], { duration: 200 });
      c.qa('.cdr-code i').forEach((d, i) => d.animate([{ background: '#fff' }, { background: '#3a3a3a' }], { duration: 400, delay: i * 60 }));
      start();
      if (sends === 3) setText(tip, '');
    };
    c.frame = () => {
      const left = Math.max(0, until - NOW);
      sw.style.strokeDasharray = `${(left / dur * 100).toFixed(2)} 100`;
      const s0 = Math.ceil(left);
      if (s0 !== lastS) {
        lastS = s0;
        if (s0 > 0) setText(lb, T(`Resend in ${s0}s`, `${s0} 秒后可重发`));
      }
      if (!ready && left <= 0) {
        ready = true;
        btn.classList.add('rdy');
        roll(lb, T('Resend code', '重新发送'));
        gl.animate([{ transform: 'translateX(-30px) skewX(-20deg)' }, { transform: 'translateX(130px) skewX(-20deg)' }], { duration: 700, easing: 'ease-in-out' });
      }
    };
    c.demo(async g => {
      if (sends >= 4) { sends = 1; dots(); start(); }
      await g.wait(1500);
      await g.tap(75, 66);                      // too early: refused
      await g.wait(1400);
      await g.tap(75, 66);
      while (!ready) await g.wait(200);
      await g.wait(900);
      await g.tap(75, 66);                      // resend
      await g.wait(800);
      await g.tap(75, 66);                      // too early again
      while (!ready) await g.wait(200);
      await g.wait(600);
      await g.tap(75, 66);                      // third send: a longer wait
      await g.wait(2600);
    });
  },
  ['Click Resend — try it before the time is up.', '点“重新发送”，也试试时间没到时点。']);

// 35 ─ Ghost Meter: the storage bar changes at once, the change lingers as a ghost (fighting-game damage)
def('Ghost Meter', '残影余量',
  'See how much changed: delete files and the storage bar drops at once, but the freed share lingers as a pale ghost that drains after a beat; quick deletes stack into one ghost.',
  '看见变化了多少：删除文件后存储条立刻下降，但释放的那一段会以浅色残影停留片刻再流走；连续删除会叠成同一段残影。',
  s => {
    const c = mk(s, 150, 118, 'gm');
    const CAP = 64, BASE = 22.4;
    const FILES = [['Video.mov', 'Video.mov', 9.6], ['Backup.zip', 'Backup.zip', 6.4], ['Photos', '照片', 4.8], ['Podcasts', '播客', 3.2]];
    c.html(`<div class="gm-bar"><i class="gh"></i><i class="gn"></i><i class="cur"></i></div><div class="gm-r"><b></b><span></span></div>
      <div class="gm-list">${FILES.map(([e, z, gb]) => `<div class="gm-f"><span>${T(e, z)}</span><em>${gb} GB</em><i>${icon('close', 8, { sw: 2.6 })}</i></div>`).join('')}</div><div class="gm-add">${icon('plus', 9, { sw: 2.6 })} ${T('Restore all', '全部恢复')}</div>`);
    const gh = c.q('.gm-bar .gh'), gn = c.q('.gm-bar .gn'), cur = c.q('.gm-bar .cur'), used = c.q('.gm-r b'), diff = c.q('.gm-r span'), rows = c.qa('.gm-f'), add = c.q('.gm-add');
    const has = FILES.map(() => true);
    const val = () => BASE + FILES.reduce((a, f, i) => a + (has[i] ? f[2] : 0), 0);
    let v = val(), ghost = v, drainAt = 0, gain = v, shown = v, delta = 0;
    const gs = new Spring(v, .5, 1), cs = new Spring(v, .5, 1);
    const readout = () => {
      used.textContent = `${v.toFixed(1)} GB`;
      diff.textContent = Math.abs(delta) > .05 ? `${delta < 0 ? '−' : '+'}${Math.abs(delta).toFixed(1)} GB` : `/ ${CAP} GB`;
      diff.classList.toggle('d', Math.abs(delta) > .05);
    };
    readout();
    const change = () => {
      const nv = val();
      if (nv < v) { // removal: the bar drops now; the ghost stays, and its timer restarts with each hit
        gs.jump(Math.max(gs.v, v));
        cs.jump(nv);
        drainAt = NOW + .6;
      } else { // gain: a bright preview leads, then the bar fills to it
        gn.style.opacity = 1;
        cs.to(nv);
        gs.jump(nv);
      }
      if (!delta || NOW > drainAt + 1.4) delta = 0;
      delta += nv - v;
      v = nv;
      readout();
    };
    c.h.down = p => {
      const r = FILES.findIndex((_, i) => has[i] && Math.abs(p.y - (46 + i * 16 + 8)) < 8); // rows are 16 px from y = 46
      if (r >= 0 && p.x > 112) {
        has[r] = false;
        rows[r].classList.add('off');
        return change();
      }
      if (p.y > 104 && has.some(h => !h)) { has.fill(true); rows.forEach(el => el.classList.remove('off')); change(); }
    };
    c.frame = dt => {
      if (NOW > drainAt && gs.t !== v) gs.to(v);
      gs.step(dt); cs.step(dt);
      if (NOW > drainAt + 1.6 && delta && gs.rest && cs.rest) { delta = 0; readout(); }
      const pc = x => (x / CAP * 100).toFixed(3) + '%';
      cur.style.width = pc(cs.v);
      gh.style.width = pc(Math.max(gs.v, cs.v));
      gn.style.width = pc(v);
      if (cs.rest) gn.style.opacity = 0;
    };
    c.demo(async g => {
      if (has.some(h => !h)) { await g.tap(75, 110); await g.wait(1500); }
      await g.wait(800);
      await g.tap(124, 54); await g.wait(1800);                 // one delete: watch the ghost drain
      await g.tap(124, 54 + 16); await g.wait(220);             // two quick deletes stack
      await g.tap(124, 54 + 32); await g.wait(2200);
      await g.tap(75, 110);                                     // restore: the gain leads
      await g.wait(2000);
    });
  },
  ['Click × on files to delete; Restore all to add back.', '点文件右侧的 × 删除；点“全部恢复”加回来。']);

// 36 ─ Streak Flame: a daily check-in whose flame grows with the streak and gutters out if you skip
def('Streak Flame', '连续打卡',
  'Daily check-in as a flame: each day you check in it grows; checking in twice is acknowledged, not counted; skip a day and it gutters to an ember.',
  '把每日打卡做成一团火：每天打卡火会变大；同一天重复打卡会被确认但不累计；跳过一天，火会熄成余烬。',
  s => {
    const c = mk(s, 150, 118, 'sf');
    const cv = canvas(c, 150, 118);
    const DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'], DZ = ['一', '二', '三', '四', '五', '六', '日'];
    c.html(`<div class="sf-n"><b></b><span>${T('day streak', '天连续')}</span></div>
      <div class="sf-wk">${DAYS.map((d, i) => `<div class="sf-d"><i></i><span>${T(d, DZ[i])}</span></div>`).join('')}</div>
      <div class="sf-btn"></div><div class="sf-nx">${T('Next day ›', '下一天 ›')}</div>`);
    const num = c.q('.sf-n b'), ds = c.qa('.sf-d'), btn = c.q('.sf-btn'), nx = c.q('.sf-nx');
    let day = 2, streak = 2, done = new Array(7).fill(false), today = false, lost = 0;
    done[0] = done[1] = true;
    const size = new Spring(.5, .5, .6), flare = new Spring(0, .25, .5);
    const P = [];
    num.textContent = streak;
    const paint = () => {
      ds.forEach((d, i) => { d.classList.toggle('on', done[i]); d.classList.toggle('now', i === day); });
      setText(btn, today ? T('Checked in ✓', '今日已打卡 ✓') : T('Check in', '打卡'));
      btn.classList.toggle('dn', today);
    };
    const target = () => streak ? .35 + Math.min(streak, 7) * .09 : .06;
    size.jump(target());
    paint();
    const setNum = (n, dir) => { num.textContent = n; num.animate([{ transform: `translateY(${dir * 6}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260 }); };
    c.h.down = p => {
      if (p.y > 92 && p.x < 100) {
        if (today) { // already done today: acknowledged, not counted
          btn.animate([{ scale: '1' }, { scale: '1.06' }, { scale: '1' }], { duration: 220 });
          flare.to(0, 3);
          return;
        }
        today = true; done[day] = true; streak++;
        setNum(streak, 1);
        size.to(target()); flare.to(0, 14);
        ds[day].animate([{ scale: '1.5' }, { scale: '1' }], { duration: 320, easing: 'cubic-bezier(.3,1.6,.5,1)' });
        return paint();
      }
      if (p.y > 92 && p.x >= 100) { // the next day: if today was skipped, the streak is lost
        if (!today && streak) { streak = 0; lost = 1; setNum(0, -1); size.to(target()); }
        day = (day + 1) % 7;
        if (day === 0) done.fill(false);
        today = false;
        nx.animate([{ translate: '3px 0' }, { translate: '0 0' }], { duration: 200 });
        paint();
      }
    };
    let t = 0;
    c.frame = dt => {
      t += dt;
      size.step(dt); flare.step(dt);
      lost = Math.max(0, lost - dt * .5);
      const k = Math.max(.04, size.v + flare.v * .08), FX = 75, FY = 56;
      // embers / sparks rise from the flame, more when it is big
      if (Math.random() < k * dt * 30) P.push({ x: FX + (Math.random() - .5) * 10 * k, y: FY - 6, vy: -18 - Math.random() * 20, life: 1 });
      if (lost > .3 && Math.random() < dt * 30) P.push({ x: FX + (Math.random() - .5) * 6, y: FY - 2, vy: -10, life: 1, smoke: true });
      const g = cv.begin();
      // the flame: layered tongues with a noisy flicker; grey outer, white core
      const n = (a, b) => Math.sin(t * a + b) * .5 + Math.sin(t * a * 1.7 + b * 2.3) * .3;
      const tongue = (w, h, sway, col) => {
        g.beginPath();
        const tipX = FX + sway, tipY = FY - h;
        g.moveTo(FX - w, FY);
        g.bezierCurveTo(FX - w * 1.1, FY - h * .45, tipX - w * .35, FY - h * .7, tipX, tipY);
        g.bezierCurveTo(tipX + w * .35, FY - h * .7, FX + w * 1.1, FY - h * .45, FX + w, FY);
        g.quadraticCurveTo(FX, FY + w * .9, FX - w, FY);
        g.fillStyle = col; g.fill();
      };
      const H = 54 * k, Wd = 16 * Math.sqrt(k);
      tongue(Wd, H * (1 + n(9, 0) * .08), n(6, 1) * 3 * k, '#5a5a5a');
      tongue(Wd * .72, H * .82 * (1 + n(11, 2) * .1), n(7, 3) * 2.4 * k, '#9a9a9a');
      tongue(Wd * .45, H * .58 * (1 + n(13, 4) * .12), n(8, 5) * 1.6 * k, '#f4f4f4');
      for (let i = P.length - 1; i >= 0; i--) {
        const q = P[i];
        q.life -= dt * (q.smoke ? .9 : 1.6); q.y += q.vy * dt; q.x += Math.sin(t * 5 + i) * dt * 6;
        if (q.life <= 0) { P.splice(i, 1); continue; }
        g.fillStyle = q.smoke ? `rgba(120,120,120,${(q.life * .35).toFixed(3)})` : `rgba(255,255,255,${(q.life * .8).toFixed(3)})`;
        g.beginPath(); g.arc(q.x, q.y, q.smoke ? 3 * (1.6 - q.life) : .8, 0, TAU); g.fill();
      }
    };
    c.demo(async g => {
      await g.wait(900);
      if (!today) { await g.tap(52, 104); await g.wait(1500); }        // check in: it flares
      await g.tap(52, 104); await g.wait(1100);                          // again today: acknowledged only
      await g.tap(126, 104); await g.wait(800);                          // next day
      await g.tap(52, 104); await g.wait(1600);
      await g.tap(126, 104); await g.wait(500);
      await g.tap(126, 104); await g.wait(2200);                         // skipped a day: it gutters out
      await g.tap(52, 104); await g.wait(1600);                          // start again
    });
  },
  ['Check in, then go to the next day — or skip one.', '打卡后点“下一天”，或者跳过一天试试。']);
}
