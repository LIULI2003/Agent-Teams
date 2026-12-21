/* 07·05 Tape Picker 卷尺选择 — pick a number by pulling a tape under a fixed cursor.
   Problem: wheel pickers for numbers like height or weight are slow (one notch at a time) and
   imprecise when flung (they stop wherever friction leaves them).
   Mechanism: the tape follows the finger 1:1; on release its velocity is projected forward (where would
   friction stop it?), rounded to the nearest whole unit, and a critically damped spring that starts with
   the release velocity carries it there, so a fling lands exactly on a value without a visible correction.
   Past the ends the tape stretches (rubber band). Ticks fade toward the edges. Keyboard: ← → ±1, Shift ±10. */
{
const { mk, canvas, setText, clamp } = W7;
const W = 150, H = 122;
const CX = 75, TOP = 62, PX = 6, MIN = 120, MAX = 220;

W7.css(`
.tp7 .lb { position: absolute; left: 12px; top: 16px; font-size: 8px; color: var(--mu); }
.tp7 .rd { position: absolute; left: 0; right: 0; top: 24px; display: flex; justify-content: center; align-items: baseline; gap: 2px; }
.tp7 .rd b { font-size: 20px; font-weight: 600; letter-spacing: -.5px; color: var(--hi); font-variant-numeric: tabular-nums; }
.tp7 .rd small { font-size: 8px; color: var(--mu); }
.tp7 .foot { position: absolute; left: 0; right: 0; bottom: 8px; text-align: center; font-size: 7.5px; color: var(--dim); font-variant-numeric: tabular-nums; }
.tp7 .g7-cv { pointer-events: none; }
`);

W7.def('Tape Picker', '卷尺选择',
  'Pick a number by pulling a tape under a fixed cursor. Fling it and it coasts, then lands exactly on a whole value, because the landing point is chosen at release.',
  '在固定指针下拉动卷尺来选数：甩动后卷尺会滑行，并在松手时就算好落点，正好停在整数上。',
  s => {
    const c = mk(s, W, H, 'tp7');
    c.html(`<span class="lb">${T('Height', '身高')}</span><div class="rd"><b class="g7s"></b><small>cm</small></div><span class="foot g7s"></span>`);
    const cv = canvas(c, W, H);
    const big = c.q('.rd b'), ft = c.q('.foot');
    let pos = 172, drag = null, dirty = true;
    const sp = new W7.Spring(pos, .55, 1);           // critically damped: a natural stop, no bounce
    const hist = [];
    c.root.setAttribute('role', 'slider');
    c.root.setAttribute('aria-valuemin', MIN);
    c.root.setAttribute('aria-valuemax', MAX);

    const rubber = v => (v < MIN ? MIN - 6 * (1 - Math.exp(-(MIN - v) / 6)) : v > MAX ? MAX + 6 * (1 - Math.exp(-(v - MAX) / 6)) : v);
    const text = v => {
      const n = clamp(Math.round(v), MIN, MAX);
      if (big._v !== String(n)) {
        setText(big, String(n));
        const inch = n / 2.54, f = Math.floor(inch / 12), i = Math.round(inch - f * 12);
        setText(ft, `${f}′ ${i}″ · ${(n / 100).toFixed(2)} m`);
        c.root.setAttribute('aria-valuenow', n);
        c.root.setAttribute('aria-valuetext', n + ' cm');
      }
    };
    const draw = v => {
      const g = cv.begin();
      // cursor
      g.fillStyle = '#fafafa';
      g.beginPath(); g.moveTo(CX - 3.5, TOP - 6); g.lineTo(CX + 3.5, TOP - 6); g.lineTo(CX, TOP - 1.5); g.fill();
      // tape body
      g.fillStyle = '#181818';
      g.fillRect(6, TOP, W - 12, 34);
      g.strokeStyle = '#2a2a2a';
      g.lineWidth = .75;
      g.beginPath(); g.moveTo(6, TOP); g.lineTo(W - 6, TOP); g.stroke();
      const half = (W - 12) / 2;
      g.font = '6.5px ui-monospace, Menlo, Consolas, monospace';
      g.textAlign = 'center';
      for (let u = Math.floor(v - half / PX) - 1; u <= Math.ceil(v + half / PX) + 1; u++) {
        if (u < MIN || u > MAX) continue;
        const x = CX + (u - v) * PX;
        if (x < 6 || x > W - 6) continue;
        const a = clamp(1 - ((x - CX) / half) ** 2 * .85);
        const major = u % 10 === 0, mid = u % 5 === 0;
        g.globalAlpha = a;
        g.strokeStyle = major ? '#d8d8d8' : mid ? '#8a8a8a' : '#5a5a5a';
        g.lineWidth = major ? 1 : .75;
        g.beginPath(); g.moveTo(x, TOP); g.lineTo(x, TOP + (major ? 13 : mid ? 9 : 5)); g.stroke();
        if (major) { g.fillStyle = '#bdbdbd'; g.fillText(String(u), x, TOP + 22); }
      }
      g.globalAlpha = 1;
      // the index line over the tape
      g.strokeStyle = '#fafafa';
      g.lineWidth = 1.25;
      g.beginPath(); g.moveTo(CX, TOP - 1); g.lineTo(CX, TOP + 16); g.stroke();
    };

    c.h.down = p => {
      if (p.y < TOP - 10 || p.y > TOP + 40) return;
      drag = { x: p.x, v0: sp.v };
      sp.jump(sp.v);
      hist.length = 0;
      hist.push([c.now, sp.v]);
    };
    c.h.move = p => {
      if (!drag) return;
      pos = drag.v0 - (p.x - drag.x) / PX;
      sp.jump(rubber(pos));
      hist.push([c.now, sp.v]);
      if (hist.length > 6) hist.shift();
      dirty = true;
    };
    c.h.up = () => {
      if (!drag) return;
      drag = null;
      const [t0, v0] = hist[0], [t1, v1] = hist[hist.length - 1];
      const vel = t1 - t0 > .01 && c.now - t1 < .08 ? (v1 - v0) / (t1 - t0) : 0;   // units per second
      const target = clamp(Math.round(sp.v + vel * .32), MIN, MAX);               // projected landing point
      sp.to(target, vel);
      pos = target;
    };
    c.h.wheel = dy => { pos = clamp(Math.round(sp.t + Math.sign(dy)), MIN, MAX); sp.to(pos); };
    c.h.key = (k, e) => {
      const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[k];
      if (!d) return false;
      pos = clamp(Math.round(sp.t) + d * (e?.shiftKey ? 10 : 1), MIN, MAX);
      sp.to(pos);
      return true;
    };
    c.frame = dt => {
      const moving = !sp.rest;
      sp.step(dt);
      if (moving || dirty || drag) { draw(sp.v); text(sp.v); dirty = false; }
    };

    // the ghost demonstrates a slow pull, a fling, and a short nudge
    c.demo(async g => {
      await g.wait(900);
      await g.to(100, TOP + 20); await g.down();
      await g.drag([[64, TOP + 21]], 900); await g.wait(200); await g.up(); await g.wait(1200);
      await g.to(60, TOP + 18); await g.down();
      await g.drag([[118, TOP + 19]], 170, W7.EASE.lin); await g.up(); await g.wait(1900);
      await g.to(96, TOP + 20); await g.down();
      await g.drag([[52, TOP + 20]], 150, W7.EASE.lin); await g.up(); await g.wait(1900);
      await g.to(70, TOP + 20); await g.down();
      await g.drag([[70 - (172 - sp.v) * PX, TOP + 20]], 900); await g.up();
      await g.wait(2000);
    });
  },
  ['Drag or fling the tape; it lands on a whole number. Keys: ← → ±1, Shift ±10, wheel', '拖动或甩动卷尺，它会正好停在整数上。键盘：← → ±1，Shift ±10，滚轮']);
}
