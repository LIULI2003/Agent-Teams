/* 07·26 Aspect Lock 比例锁 — width and height joined by a chain you can see break.
   Problem: a small lock icon between two fields does not say what it does, and with it off, getting
   back to exactly 16:9 means arithmetic.
   Mechanism: a chain link joins the width and height fields. While linked, changing one drives the
   other (the driven number rolls) and the ratio stays put. Clicking the link breaks it: the two halves
   swing apart. Unlinked, the preview's corner can be dragged freely, but it is drawn magnetically to
   the common ratios (1:1, 4:3, 3:2, 16:9, 21:9) near the drag, and the ratio label names the one it
   locked onto; otherwise it shows the exact ratio. Keyboard: ↑ ↓ width ±10 (Shift ±100), ← → height,
   L link / unlink. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const PX = 12, PY = 16, SC = 1 / 40, MAXW = 2800, MINW = 400;
const RAT = [[1, 1], [4, 3], [3, 2], [16, 9], [21, 9]];
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

W7.css(`
.al7 .pa { position: absolute; left: ${PX - 2}px; top: ${PY - 2}px; width: ${MAXW * SC + 4}px; height: ${MAXW * SC * .9 + 4}px; border-radius: 4px; background: repeating-linear-gradient(0deg, transparent 0 9px, #1c1c1c 9px 10px), repeating-linear-gradient(90deg, transparent 0 9px, #1c1c1c 9px 10px); }
.al7 .rc { position: absolute; left: ${PX}px; top: ${PY}px; border-radius: 2px; background: #2a2a2a; box-shadow: inset 0 0 0 1px #9a9a9a; }
.al7 .rc i { position: absolute; right: -3.5px; bottom: -3.5px; width: 7px; height: 7px; border-radius: 2px; background: var(--hi); box-shadow: 0 0 0 1.5px #121212; }
.al7 .rc .dg { position: absolute; inset: 0; opacity: .25; }
.al7 .rc .dg line { stroke: #9a9a9a; stroke-width: .6; }
.al7 .rc.snapped { box-shadow: inset 0 0 0 1.4px #fafafa; }
.al7 .fl { position: absolute; left: 92px; width: 48px; height: 16px; border-radius: 4px; display: flex; align-items: center; gap: 3px; padding: 0 5px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3); font-size: 8.5px; color: var(--hi); font-variant-numeric: tabular-nums; }
.al7 .fl small { font-size: 6.5px; color: var(--mu); width: 7px; }
.al7 .fl.k { box-shadow: inset 0 0 0 1px #8a8a8a; }
.al7 .fl.driven { animation: al7d .5s; }
@keyframes al7d { 0%, 40% { background: #2a2a2a; } }
.al7 svg.ch { position: absolute; left: 104px; top: 43px; overflow: visible; cursor: pointer; }
.al7 .ch path { fill: none; stroke: #bdbdbd; stroke-width: 1.4; stroke-linecap: round; transition: translate .3s var(--over), rotate .3s var(--over), stroke .2s; }
.al7 .ch .a { transform-origin: 6px 4px; }
.al7 .ch .b { transform-origin: 6px 12px; }
.al7 .ch.off .a { translate: -2px -2.5px; rotate: -24deg; stroke: #6a6a6a; }
.al7 .ch.off .b { translate: 2px 2.5px; rotate: -24deg; stroke: #6a6a6a; }
.al7 .ch .br2 { stroke: #8a8a8a; stroke-width: .9; opacity: 0; transition: opacity .2s; }
.al7 .ch.off .br2 { opacity: 1; }
.al7 .brk { position: absolute; left: 92px; top: 63px; width: 9px; height: 0; border-left: .75px solid #3e3e3e; }
.al7 .lk { position: absolute; left: 118px; top: 45px; font-size: 6.5px; color: var(--mu); }
.al7 .ra { position: absolute; left: 92px; top: 84px; font-size: 7px; color: var(--mu); }
.al7 .ra b { display: block; font-size: 11px; font-weight: 600; color: var(--hi); font-variant-numeric: tabular-nums; }
`);

W7.def('Aspect Lock', '比例锁',
  'Width and height joined by a chain link that visibly breaks when unlinked. Unlinked, the corner drag is drawn to common ratios.',
  '宽和高由一节链环连接，解锁时链环会断开；解锁后拖动角点会被常用比例吸附。',
  s => {
    const c = mk(s, W, H, 'al7');
    c.html(`<i class="pa"></i><div class="rc"><svg class="dg" width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 10 10"><line x1="0" y1="0" x2="10" y2="10"/></svg><i></i></div>
      <div class="fl" style="top:23px"><small>W</small><span class="g7s"></span></div>
      <svg class="ch" width="12" height="16" viewBox="0 0 12 16" role="switch"><path class="a" d="M3.5 6V4.2a2.5 2.5 0 0 1 5 0V6"/><path class="b" d="M3.5 10v1.8a2.5 2.5 0 0 0 5 0V10"/><path class="br2" d="M2 8h2M8 8h2"/></svg>
      <span class="lk g7s"></span>
      <div class="fl" style="top:63px"><small>H</small><span class="g7s"></span></div>
      <div class="ra"><b class="g7s"></b><span class="g7s"></span></div>`);
    const rc = c.q('.rc'), fw = c.qa('.fl')[0], fh = c.qa('.fl')[1], wv = fw.querySelector('.g7s'), hv = fh.querySelector('.g7s'), ch = c.q('.ch'), lk = c.q('.lk'), rb = c.q('.ra b'), rs = c.q('.ra span');
    let w = 1920, h = 1080, linked = true, ratio = 16 / 9, snapped = '16:9', drag = null, kf = 0, dirty = true;
    const sw = new W7.Spring(w, .2, .85), sh = new W7.Spring(h, .2, .85);
    const name = () => { const g = gcd(w, h); const a = w / g, b = h / g; return a <= 32 && b <= 32 ? `${a}:${b}` : `${(w / h).toFixed(2)}:1`; };
    const paint = (from) => {
      if (wv._v !== String(w)) roll(wv, String(w), 1);
      if (hv._v !== String(h)) roll(hv, String(h), 1);
      if (from === 'w' || from === 'h') { const d = from === 'w' ? fh : fw; if (linked) { d.classList.remove('driven'); void d.offsetWidth; d.classList.add('driven'); } }
      const r = snapped || name();
      if (rb._v !== r) roll(rb, r, 1);
      setText(rs, linked ? L('locked ratio', '比例已锁定') : snapped ? L('snapped', '已吸附') : L('free', '自由'));
      setText(lk, linked ? L('linked', '已链接') : L('unlinked', '未链接'));
      ch.classList.toggle('off', !linked);
      ch.setAttribute('aria-checked', linked);
      rc.classList.toggle('snapped', !!snapped && !!drag);
      sw.to(w); sh.to(h); dirty = true;
      c.root.setAttribute('aria-label', L(`${w} by ${h}, ${r}`, `${w} × ${h}，${r}`));
    };
    const setW = (nw, src = 'w') => { w = Math.round(clamp(nw, MINW, MAXW)); if (linked) h = Math.round(w / ratio); snapped = linked ? snapped : null; paint(src); };
    const setH = (nh, src = 'h') => { h = Math.round(clamp(nh, MINW * .5, MAXW * .9)); if (linked) w = Math.round(clamp(h * ratio, MINW, MAXW)); if (linked) h = Math.round(w / ratio); paint(src); };
    const toggle = () => { linked = !linked; if (linked) { ratio = w / h; snapped = RAT.some(([a, b]) => Math.abs(a / b - ratio) < 1e-3) ? name() : null; } paint(); };
    c.frame = dt => {
      const m = !sw.rest || !sh.rest;
      sw.step(dt); sh.step(dt);
      if (!m && !dirty) return;
      dirty = false;
      rc.style.width = sw.v * SC + 'px'; rc.style.height = sh.v * SC + 'px';
      [fw, fh].forEach((f, i) => f.classList.toggle('k', c.zoomed && kf === i));
    };
    const corner = () => [PX + w * SC, PY + h * SC];
    c.h.down = p => {
      const [x, y] = corner();
      if (Math.hypot(p.x - x, p.y - y) < 8) { drag = { ox: p.x - x, oy: p.y - y }; return; }
      const r = c.rect(ch);
      if (p.x >= r.x - 5 && p.x <= r.x + r.w + 5 && p.y >= r.y - 3 && p.y <= r.y + r.h + 3) toggle();
    };
    c.h.move = p => {
      if (!drag) return;
      let nw = (p.x - drag.ox - PX) / SC, nh = (p.y - drag.oy - PY) / SC;
      if (linked) {   // follow the diagonal: project onto the locked ratio
        const t = (nw * ratio + nh) / (ratio * ratio + 1);
        nh = t; nw = t * ratio;
        w = Math.round(clamp(nw, MINW, MAXW)); h = Math.round(w / ratio);
      } else {
        nw = clamp(nw, MINW, MAXW); nh = clamp(nh, MINW * .5, MAXW * .9);
        snapped = null;
        for (const [a, b] of RAT) {                                   // magnetic ratios
          const r = a / b, t = (nw * r + nh) / (r * r + 1), px = t * r, py = t;
          if (Math.hypot(px - nw, py - nh) * SC < 3.2) { nw = px; nh = py; snapped = `${a}:${b}`; break; }
        }
        w = Math.round(nw / 10) * 10; h = snapped ? Math.round(w * +snapped.split(':')[1] / +snapped.split(':')[0]) : Math.round(nh / 10) * 10;
      }
      sw.jump(w); sh.jump(h);
      paint('drag');
    };
    c.h.up = () => { if (drag) { drag = null; paint(); } };
    c.h.key = (k, e) => {
      const big = e?.shiftKey ? 100 : 10;
      if (k === 'ArrowUp' || k === 'ArrowDown') { kf = 0; setW(w + (k === 'ArrowUp' ? big : -big)); return true; }
      if (k === 'ArrowRight' || k === 'ArrowLeft') { kf = 1; setH(h + (k === 'ArrowRight' ? big : -big)); return true; }
      if (k === 'l' || k === 'L' || k === ' ' || k === 'Enter') { toggle(); return true; }
      return false;
    };
    document.addEventListener('langchange', () => paint());
    paint();

    c.demo(async g => {
      linked = true; w = 1920; h = 1080; ratio = 16 / 9; snapped = '16:9'; paint();
      await g.wait(800);
      await g.to(...corner()); await g.down();
      await g.drag([[PX + 2600 * SC, PY + 1500 * SC]], 1100); await g.wait(300);
      await g.drag([[PX + 1200 * SC, PY + 700 * SC]], 1000); await g.up(); await g.wait(800);
      await g.key('ArrowUp', 200); await g.key('ArrowUp', 200); await g.key('ArrowUp', 700);
      await g.tap(...c.ctr(ch)); await g.wait(900);            // break the link
      await g.to(...corner()); await g.down();
      await g.drag([[PX + 1500 * SC, PY + 1550 * SC]], 1000); await g.wait(500);   // near 1:1: snaps
      await g.drag([[PX + 2000 * SC, PY + 1480 * SC]], 900); await g.wait(500);    // 4:3
      await g.drag([[PX + 2300 * SC, PY + 980 * SC]], 900); await g.wait(500);     // 21:9
      await g.drag([[PX + 1920 * SC, PY + 1080 * SC]], 800); await g.up(); await g.wait(600);
      await g.tap(...c.ctr(ch)); await g.wait(1400);
    });
  },
  ['Drag the corner. Click the chain to unlink; unlinked, the corner snaps to common ratios. Keys: ↑ ↓ width, ← → height, L link', '拖动角点。点击链环解锁，解锁后角点会吸附常用比例。键盘：↑ ↓ 宽，← → 高，L 锁定']);
}
