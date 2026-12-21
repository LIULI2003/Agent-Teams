/* 07·06 Ring Range 环形区间 — a time range on a 24-hour ring.
   Problem: "quiet hours 22:00 – 07:00" cannot be expressed on a linear 0–24 slider without two ranges.
   Mechanism: the day is a circle, as on a clock. Two handles set start and end in 15-minute steps; the
   arc between them (clockwise) may cross midnight. Dragging the arc itself moves the whole window and
   keeps its duration. The duration is read in the middle; overnight ranges are labelled. Handles animate
   along the shortest way round. Keyboard: ← → ±15 min (Shift ±1 h), ↑ ↓ switch handle. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const CX = 48, CY = 66, R = 34, DAY = 1440, STEP = 15, TAU = Math.PI * 2;
const pt = (m, r = R) => { const a = m / DAY * TAU; return [CX + Math.sin(a) * r, CY - Math.cos(a) * r]; };
const hm = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const wrap = m => ((m % DAY) + DAY) % DAY;

W7.css(`
.rr7 svg { position: absolute; left: 0; top: 0; }
.rr7 .trk { fill: none; stroke: #262626; stroke-width: 7; }
.rr7 .arc { fill: none; stroke: #e6e6e6; stroke-width: 7; stroke-linecap: round; }
.rr7 .tk { stroke: #4a4a4a; stroke-width: .75; }
.rr7 .tk.M { stroke: #8a8a8a; }
.rr7 .hl { font-size: 6px; fill: #6e6e6e; text-anchor: middle; dominant-baseline: middle; font-family: var(--mono); }
.rr7 .h { stroke: #121212; stroke-width: 2; transition: r .18s var(--over); }
.rr7 .h.s { fill: #121212; stroke: #fafafa; stroke-width: 1.6; }
.rr7 .h.e { fill: #fafafa; }
.rr7 .h.k { stroke-dasharray: none; }
.rr7 .mid { position: absolute; left: ${CX - 24}px; width: 48px; top: ${CY - 9}px; text-align: center; }
.rr7 .mid b { display: block; font-size: 11px; font-weight: 600; color: var(--hi); font-variant-numeric: tabular-nums; }
.rr7 .mid span { font-size: 6.5px; color: var(--mu); }
.rr7 .side { position: absolute; left: 94px; right: 8px; top: 34px; display: grid; gap: 4px; }
.rr7 .side .cap { font-size: 7px; letter-spacing: .6px; text-transform: uppercase; color: var(--mu); }
.rr7 .row { display: flex; align-items: center; gap: 4px; font-size: 10px; font-weight: 600; color: var(--tx); font-variant-numeric: tabular-nums; }
.rr7 .row i { width: 6px; height: 6px; border-radius: 50%; flex: none; }
.rr7 .row.s i { box-shadow: inset 0 0 0 1.4px #fafafa; }
.rr7 .row.e i { background: #fafafa; }
.rr7 .row.k { text-decoration: underline; text-underline-offset: 2px; text-decoration-thickness: .75px; }
.rr7 .ov { justify-self: start; margin-top: 2px; height: 11px; padding: 0 5px; border-radius: 6px; font-size: 6.5px; display: inline-flex; align-items: center; color: var(--dim); box-shadow: inset 0 0 0 .75px var(--ln3); transition: opacity .2s; }
.rr7 .ov.hide { opacity: 0; }
`);

W7.def('Ring Range', '环形区间',
  'Quiet hours on a 24-hour ring, so a range can run past midnight. Drag either end, or drag the arc to move the whole window.',
  '把免打扰时段放在 24 小时圆环上，区间可以跨过午夜。拖动两端调整，拖动弧段整体平移。',
  s => {
    const c = mk(s, W, H, 'rr7');
    let ticks = '';
    for (let h = 0; h < 24; h++) {
      const [a, b] = [pt(h * 60, R + 6), pt(h * 60, R + (h % 6 ? 8 : 10))];
      ticks += `<line class="tk${h % 6 ? '' : ' M'}" x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`;
    }
    const lab = [0, 6, 12, 18].map(h => { const [x, y] = pt(h * 60, R - 11); return `<text class="hl" x="${x}" y="${y}">${h}</text>`; }).join('');
    c.html(`<svg width="${W}" height="${H}"><circle class="trk" cx="${CX}" cy="${CY}" r="${R}"/>${ticks}${lab}
      <path class="arc"/><circle class="h s" r="4.5"/><circle class="h e" r="4.5"/></svg>
      <div class="mid"><b class="g7s"></b><span>${T('quiet', '免打扰')}</span></div>
      <div class="side"><span class="cap">${T('Quiet hours', '免打扰时段')}</span>
        <div class="row s"><i></i><span class="g7s a"></span></div><div class="row e"><i></i><span class="g7s b"></span></div>
        <span class="ov">${T('overnight', '跨夜')}</span></div>`);
    const arc = c.q('.arc'), hs = [c.q('.h.s'), c.q('.h.e')], mid = c.q('.mid b'), ra = c.q('.side .a'), rb = c.q('.side .b'), ov = c.q('.ov'), rows = c.qa('.row');
    const v = [22 * 60, 7 * 60];
    const sp = [new W7.Spring(v[0], .25, .85), new W7.Spring(v[1], .25, .85)];
    let act = -1, key = 1, grab = 0, dirty = true;

    const dur = () => { const d = wrap(v[1] - v[0]); return d === 0 ? DAY : d; };
    const aim = (i, m) => { // spring the handle the shortest way round
      v[i] = wrap(Math.round(m / STEP) * STEP);
      let d = v[i] - wrap(sp[i].t);
      if (d > DAY / 2) d -= DAY;
      if (d < -DAY / 2) d += DAY;
      sp[i].to(sp[i].t + d);
    };
    const text = () => {
      const d = dur(), h = Math.floor(d / 60), m = d % 60;
      setText(mid, m ? L(`${h} h ${m} m`, `${h} 时 ${m} 分`) : L(`${h} h`, `${h} 小时`));
      setText(ra, hm(v[0]));
      setText(rb, hm(v[1]));
      ov.classList.toggle('hide', !(v[1] < v[0]));
      c.root.setAttribute('aria-label', L(`Quiet hours ${hm(v[0])} to ${hm(v[1])}`, `免打扰 ${hm(v[0])} 至 ${hm(v[1])}`));
      dirty = true;
    };
    const minuteAt = p => wrap(Math.atan2(p.x - CX, -(p.y - CY)) / TAU * DAY);

    c.h.down = p => {
      const d = Math.hypot(p.x - CX, p.y - CY);
      if (d < R - 12 || d > R + 12) return;
      const m = minuteAt(p);
      const near = i => { const a = Math.abs(wrap(m - sp[i].v + DAY / 2) - DAY / 2); return a; };
      const da = near(0), db = near(1);
      if (Math.min(da, db) < 70) { act = da < db ? 0 : 1; key = act; }
      else if (wrap(m - v[0]) < dur()) { act = 2; grab = m; }   // on the arc: move the window
      else { act = da < db ? 0 : 1; key = act; aim(act, m); text(); }
    };
    c.h.move = p => {
      if (act < 0) return;
      const m = minuteAt(p);
      if (act === 2) {
        let d = m - grab;
        if (d > DAY / 2) d -= DAY;
        if (d < -DAY / 2) d += DAY;
        const q = Math.round(d / STEP) * STEP;
        if (q) { grab += q; aim(0, v[0] + q); aim(1, v[1] + q); }
      } else {
        aim(act, m);
        if (v[0] === v[1]) aim(act, m + (act ? STEP : -STEP));   // never an empty range
      }
      text();
    };
    c.h.up = () => { act = -1; dirty = true; };
    c.h.key = (k, e) => {
      if (k === 'ArrowUp' || k === 'ArrowDown') { key = 1 - key; dirty = true; return true; }
      const d = { ArrowRight: 1, ArrowLeft: -1 }[k];
      if (!d) return false;
      aim(key, v[key] + d * (e?.shiftKey ? 60 : STEP));
      if (v[0] === v[1]) aim(key, v[key] + d * STEP);
      text();
      return true;
    };
    text();
    document.addEventListener('langchange', text);

    c.frame = dt => {
      const moving = !sp[0].rest || !sp[1].rest;
      sp.forEach(s2 => s2.step(dt));
      if (!moving && !dirty) return;
      dirty = false;
      const a = wrap(sp[0].v), b = wrap(sp[1].v), span = wrap(b - a) || DAY;
      const [x0, y0] = pt(a), [x1, y1] = pt(a + span - .01);
      arc.setAttribute('d', `M${x0} ${y0} A${R} ${R} 0 ${span > DAY / 2 ? 1 : 0} 1 ${x1} ${y1}`);
      [a, b].forEach((m, i) => { const [x, y] = pt(m); hs[i].setAttribute('cx', x); hs[i].setAttribute('cy', y); hs[i].setAttribute('r', act === i || (act === 2) ? 5.5 : 4.5); });
      rows.forEach((r, i) => r.classList.toggle('k', c.zoomed && key === i));
    };

    const at = m => pt(m);
    c.demo(async g => {
      await g.wait(800);
      await g.to(...at(sp[1].v)); await g.down();
      await g.path(u => at(7 * 60 + u * 90), 1000); await g.wait(300); await g.up(); await g.wait(700);
      await g.to(...at(sp[0].v)); await g.down();
      await g.path(u => at(22 * 60 + u * 60), 800); await g.wait(200); await g.up(); await g.wait(700);
      await g.to(...at(2 * 60 + 30)); await g.down();
      await g.path(u => at(150 - u * 120), 1300); await g.wait(300); await g.up(); await g.wait(1100);
      await g.to(...at(sp[0].v)); await g.down(); await g.path(u => at(21 * 60 + u * 60 - 60 * (1 - u) + 60 * (1 - u)), 600); await g.up();
      await g.to(...at(sp[1].v)); await g.down(); await g.path(u => at(sp[1].t + (7 * 60 - wrap(sp[1].t)) * u), 700); await g.up();
      aim(0, 22 * 60); aim(1, 7 * 60); text();
      await g.wait(1800);
    });
  },
  ['Drag either end; drag the arc to shift the window. Keys: ← → 15 min, Shift 1 h, ↑ ↓ switch end', '拖动任一端；拖动弧段整体平移。键盘：← → 15 分钟，Shift 1 小时，↑ ↓ 切换端点']);
}
