/* Set 07 — Instruments 仪器. 36 complete Web UI components, each miniaturised to a 160 × 136 card.

   Where sets 05 and 06 are single micro-interactions, every card here is a whole module (a table of
   contents, a seat map, a share dialog, an agent's plan…) with real information and several states.
   The engine follows set 06: one clock that runs only while the set is shown, retargetable springs, and
   a ghost finger that operates each component through the same input path a person uses. In the zoom
   viewer the person takes over on hover (pointer, and keyboard once the component has focus); the demo
   resumes after 4 s of idle from whatever state was left. */
const W7 = (() => {
  const def = UIM.addSet({
    id: '07',
    no: '04',
    name: { en: 'Instruments', zh: '仪器' },
    sub: { en: '36 Components', zh: '36 个组件' },
    tag: { en: 'WEB UI', zh: '网页组件' },
    credit: {
      en: 'Instruments · 36 atomic Web UI components · open a card and use it',
      zh: '仪器合集 · 36 个原子级网页组件 · 放大卡片亲手使用',
    },
  });

  // ───────────────────────────── kit
  const TAU = Math.PI * 2;
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
  const EASE = {
    mj: t => t * t * t * (10 + t * (-15 + 6 * t)), // minimum-jerk: how a hand moves
    out: t => 1 - Math.pow(1 - t, 3),
    io: t => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    lin: t => t,
  };
  const fmt = (n, d = 0) => Number(n).toLocaleString(LANG === 'zh' ? 'zh-CN' : 'en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const cur = () => (LANG === 'zh' ? '¥' : '$');
  const money = (n, d = 0) => (n < 0 ? '−' : '') + cur() + fmt(Math.abs(n), d);
  /* seeded PRNG so sample data is identical on every load */
  const seeded = seed => () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const rm = () => document.documentElement.classList.contains('uim-rm');

  /* Damped spring with response (s) and damping ratio, as in UIKit / SwiftUI. Retargeting keeps the
     current velocity, so interrupted motion stays continuous. With reduced motion it arrives at once. */
  class Spring {
    constructor(v = 0, response = .35, damping = .82) { this.v = this.t = v; this.vel = 0; this.tune(response, damping); }
    tune(response, damping) { this.k = (TAU / response) ** 2; this.c = 2 * damping * TAU / response; return this; }
    to(t, vel) { this.t = t; if (vel !== undefined) this.vel = vel; return this; }
    jump(v) { this.v = this.t = v; this.vel = 0; return this; }
    step(dt) {
      if (rm()) return this.jump(this.t).v;
      if (this.v === this.t && this.vel === 0) return this.v;
      const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
      for (let i = 0; i < n; i++) { this.vel += (-this.k * (this.v - this.t) - this.c * this.vel) * h; this.v += this.vel * h; }
      const e = Math.max(1, Math.abs(this.t)) * 2e-4;
      if (Math.abs(this.v - this.t) < e && Math.abs(this.vel) < e * 10) { this.v = this.t; this.vel = 0; }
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

  /* A live component: a root of fixed logical size, pointer routing in local coordinates, keyboard
     routing in the zoom viewer, a ghost finger, a demo script and a per-frame hook. */
  function mk(stage, W, H, cls) {
    engine();
    const root = $('div', 'g7 ' + cls);
    root.style.width = W + 'px';
    root.style.height = H + 'px';
    stage.append(root);
    const ghost = $('i', 'g7-ghost');
    root.append(ghost);
    const c = {
      root, W, H, h: {}, frame: null, demoFn: null, token: 0, running: false, down: false, zoomed: false,
      idleAt: .3 + Math.random() * 1.2, gx: W * .7, gy: H * .85, gp: false, tw: null,
      html(s) { ghost.insertAdjacentHTML('beforebegin', s); },
      add(...els) { els.forEach(e => root.insertBefore(e, ghost)); },
      q: s => root.querySelector(s),
      qa: s => [...root.querySelectorAll(s)],
      demo(fn) { c.demoFn = fn; },
      get now() { return NOW; },
      /* local rect of an element in logical px (works at any zoom) */
      rect(el) {
        const r = root.getBoundingClientRect(), e = el.getBoundingClientRect(), k = W / r.width;
        return { x: (e.left - r.left) * k, y: (e.top - r.top) * k, w: e.width * k, h: e.height * k, cx: (e.left - r.left + e.width / 2) * k, cy: (e.top - r.top + e.height / 2) * k };
      },
      /* the topmost element matching sel whose rect contains p (geometry, not hit-testing, so it also
         works for the ghost while the card sits under the zoom overlay) */
      at(p, sel) {
        const els = c.qa(sel);
        for (let i = els.length - 1; i >= 0; i--) {
          const r = c.rect(els[i]);
          if (r.w && p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) return els[i];
        }
        return null;
      },
      /* centre of an element, for demo scripts */
      ctr(el) { const r = c.rect(typeof el === 'string' ? c.q(el) : el); return [r.cx, r.cy]; },
      takeover() { takeover(); },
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
    function takeover() {
      if (c.running) {
        c.token++;
        c.running = false;
        c.tw = null;
        ghost.classList.remove('on');
        if (c.gp) { c.gp = false; c.h.up?.({ x: c.gx, y: c.gy }, null); }
        c.h.idle?.();
      }
      c.idleAt = NOW + 4;
    }
    root.addEventListener('pointerdown', e => {
      if (!inZoom()) return; // in a tile a click opens the zoom viewer
      e.stopPropagation();
      if (!e.target.closest('input, textarea')) { e.preventDefault(); root.focus({ preventScroll: true }); }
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
    root.addEventListener('wheel', e => {
      if (!inZoom() || !c.h.wheel) return;
      e.preventDefault();
      takeover();
      c.h.wheel(e.deltaY, pt(e), e);
    }, { passive: false });
    root.addEventListener('keydown', e => {
      if (!inZoom() || !c.h.key) return;
      takeover();
      if (c.h.key(e.key, e)) { e.preventDefault(); e.stopPropagation(); }
    });
    root.addEventListener('keyup', e => {
      if (!inZoom() || !c.h.keyup) return;
      if (c.h.keyup(e.key, e)) { e.preventDefault(); e.stopPropagation(); }
    });

    c._frame = dt => {
      const z = inZoom();
      if (z !== c.zoomed) {
        c.zoomed = z;
        root.tabIndex = z && c.h.key ? 0 : -1;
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
          if (Array.isArray(x)) [x, y] = x;
          else if (typeof x !== 'number') [x, y] = c.ctr(x);
          const x0 = c.gx, y0 = c.gy, d = Math.hypot(x - x0, y - y0);
          return g.path(u => [lerp(x0, x, u), lerp(y0, y, u)], ms ?? 260 + d * 3.4);
        },
        async down() { chk(); c.gp = true; placeGhost(); c.h.down?.({ x: c.gx, y: c.gy }, null); await later(30); chk(); },
        async up() { chk(); c.gp = false; placeGhost(); c.h.up?.({ x: c.gx, y: c.gy }, null); await later(30); chk(); },
        /* tap at (x, y), at [x, y], or at an element / selector */
        async tap(x, y, hold = 90) { await g.to(x, y); await g.down(); await g.wait(hold); await g.up(); },
        /* drag through points (absolute), timed as one hand movement */
        async drag(pts, ms, e = EASE.mj) {
          const P = [[c.gx, c.gy], ...pts], Ls = [0];
          for (let i = 1; i < P.length; i++) Ls.push(Ls[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
          const tot = Ls[Ls.length - 1] || 1;
          await g.path(u => {
            const d = u * tot;
            let i = 1;
            while (i < P.length - 1 && Ls[i] < d) i++;
            const k = (d - Ls[i - 1]) / ((Ls[i] - Ls[i - 1]) || 1);
            return [lerp(P[i - 1][0], P[i][0], k), lerp(P[i - 1][1], P[i][1], k)];
          }, ms, e);
        },
        /* press a key as if typed (for keyboard-driven components) */
        async key(k, gap = 110) { chk(); c.h.key?.(k, null); await later(gap); chk(); },
        async keyup(k, gap = 60) { chk(); c.h.keyup?.(k, null); await later(gap); chk(); },
        /* type a string one character at a time through fn(text so far) */
        async type(fn, text, cps = 14) { let s = ''; for (const ch of text) { s += ch; fn(s); await g.wait(1000 / cps * (ch === ' ' ? 1.6 : 1) * (.7 + Math.random() * .6)); } },
        get x() { return c.gx; },
        get y() { return c.gy; },
      };
      try { for (;;) await c.demoFn(g); } catch (err) { if (err !== ABORT) console.error('[07]', cls, err); }
    }

    LIVE.push(c);
    return c;
  }

  /* A canvas that stays sharp at any zoom: its backing store follows its on-screen size. */
  function canvas(c, W, H, cls = '') {
    const el = $('canvas', 'g7-cv ' + cls);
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
    if (slot._v === html) return;
    slot._v = html;
    const old = slot.lastElementChild;
    const nu = $('span', 'g7-r', html);
    slot.append(nu);
    if (rm()) { old?.remove(); return; }
    nu.animate([{ transform: `translateY(${dir * 70}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
    if (old) old.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(${-dir * 70}%)`, opacity: 0 }], { duration: 180, easing: 'ease-in', fill: 'forwards' }).onfinish = () => old.remove();
  }
  const setText = (slot, html) => { slot._v = html; slot.replaceChildren($('span', 'g7-r', html)); };

  /* FLIP: measure, mutate, then animate each element from where it was to where it is. Rects are
     converted to logical px so it works inside the zoomed viewer too. */
  function flip(c, els, mutate, { dur = 320, easing = 'cubic-bezier(.2,.8,.2,1)', stagger = 0 } = {}) {
    const first = new Map(els().map(e => [e, c.rect(e)]));
    mutate();
    if (rm()) return;
    els().forEach((e, i) => {
      e.getAnimations().forEach(a => a.id === 'flip' && a.cancel());
      const f = first.get(e), l = c.rect(e);
      let a;
      if (!f) a = e.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: dur, easing, delay: i * stagger, fill: 'backwards' });
      else if (Math.abs(f.x - l.x) > .3 || Math.abs(f.y - l.y) > .3)
        a = e.animate([{ transform: `translate(${f.x - l.x}px, ${f.y - l.y}px)` }, { transform: 'none' }], { duration: dur, easing, delay: i * stagger, fill: 'backwards' });
      if (a) a.id = 'flip';
    });
  }

  // ───────────────────────────── reduced motion (Settings); also follows the system setting
  const mq = matchMedia('(prefers-reduced-motion: reduce)');
  const applyRM = () => {
    const s = localStorage.getItem('uim-rm');
    document.documentElement.classList.toggle('uim-rm', s == null ? mq.matches : s === '1');
    const cb = document.getElementById('rmSw');
    if (cb) cb.checked = rm();
  };
  mq.addEventListener?.('change', applyRM);
  applyRM();
  document.addEventListener('DOMContentLoaded', () => {
    const menu = document.getElementById('prefsMenu');
    if (!menu) return;
    const row = $('label', 'prefs-row', `<span>${T('Reduce motion', '减少动效')}</span><input type="checkbox" id="rmSw" class="prefs-sw">`);
    menu.append(row);
    const cb = row.querySelector('input');
    cb.checked = rm();
    cb.addEventListener('change', () => { localStorage.setItem('uim-rm', cb.checked ? '1' : '0'); applyRM(); });
  });

  /* each component file carries its own CSS */
  const css = text => { const st = $('style'); st.textContent = text; document.head.append(st); };

  return { def, css, mk, canvas, roll, setText, flip, Spring, later, clamp, lerp, smooth, EASE, TAU, fmt, money, cur, seeded, rm };
})();
