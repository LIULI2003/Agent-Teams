/* 07·23 Ellipsis Pager 省略分页 — pagination you can scrub through, with ellipses that say what they hide.
   Problem: "1 … 11 12 13 … 40" offers no way to the middle except clicking one page at a time, and
   "…" hides an unknown number of pages.
   Mechanism: drag sideways across the numbers to scrub: every few pixels is a page, and the window of
   page numbers slides under the fixed current-page marker, which only moves when the window reaches
   either end. The layout always has seven slots, so the pager never changes width; the ellipses come
   and go as the window touches the ends, and each one carries the number of pages it hides. Clicking an
   ellipsis jumps to the middle of its gap. Keyboard: ← → page, Home / End, Page Up / Down ±10. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const N = 40, PER = 20, PY = 56, SW = 15, AW = 12, PX = (W - 7 * SW - 2 * AW) / 2 + AW, PXPP = 7;
const ITEMS = ['Desk lamp', 'Wool throw', 'Pour-over kettle', 'Linen shirt', 'Field notebook', 'Ceramic mug', 'Travel adapter', 'Oak tray', 'Canvas tote', 'Wall clock', 'Desk mat', 'Glass carafe'];
const IZH = ['台灯', '羊毛毯', '手冲壶', '亚麻衬衫', '野外笔记本', '陶瓷杯', '旅行转换插头', '橡木托盘', '帆布包', '挂钟', '桌垫', '玻璃水瓶'];
const slots = cur => (cur <= 4 ? [1, 2, 3, 4, 5, 'a', N] : cur >= N - 3 ? [1, 'b', N - 4, N - 3, N - 2, N - 1, N] : [1, 'b', cur - 1, cur, cur + 1, 'a', N]);

W7.css(`
.ep7 .pg2 { position: absolute; left: 12px; top: 14px; display: flex; align-items: baseline; gap: 3px; font-size: 7.5px; color: var(--mu); }
.ep7 .pg2 b { font-size: 16px; font-weight: 600; color: var(--hi); font-variant-numeric: tabular-nums; min-width: 18px; }
.ep7 .rg2 { position: absolute; left: 12px; top: 36px; font-size: 7px; color: var(--dim); font-variant-numeric: tabular-nums; }
.ep7 .trk { position: absolute; left: ${PX - AW - 2}px; top: ${PY - 2}px; width: ${7 * SW + 2 * AW + 4}px; height: ${SW + 4}px; border-radius: 6px; background: var(--s1); box-shadow: inset 0 0 0 .75px var(--ln2); transition: box-shadow .15s; }
.ep7 .trk.drag { box-shadow: inset 0 0 0 1px #8a8a8a; }
.ep7 .mk { position: absolute; top: ${PY}px; width: ${SW}px; height: ${SW}px; border-radius: 4px; background: #ececec; }
.ep7 .pn { position: absolute; top: ${PY}px; width: ${SW}px; height: ${SW}px; display: grid; place-items: center; font-size: 7.5px; color: var(--tx); font-variant-numeric: tabular-nums; transition: left .2s var(--out), opacity .16s, color .12s; }
.ep7 .pn.cur { color: #111; font-weight: 700; }
.ep7 .pn.gone { opacity: 0; pointer-events: none; }
.ep7 .pn.el { color: var(--mu); }
.ep7 .pn.el small { position: absolute; top: 15px; font-size: 5.5px; color: #6a6a6a; white-space: nowrap; }
.ep7 .pn.hov:not(.cur) { color: var(--hi); }
.ep7 .ar2 { position: absolute; top: ${PY}px; width: ${AW}px; height: ${SW}px; display: grid; place-items: center; color: var(--tx); transition: opacity .15s, scale .1s; }
.ep7 .ar2.off { opacity: .25; }
.ep7 .ar2.prs { scale: .85; }
.ep7 .rows { position: absolute; left: 12px; right: 10px; top: 84px; display: grid; gap: 2px; }
.ep7 .rows div { height: 9px; display: flex; gap: 5px; align-items: center; font-size: 7px; color: var(--dim); white-space: nowrap; overflow: hidden; }
.ep7 .rows div > span:first-child { width: 18px; color: #6a6a6a; font-variant-numeric: tabular-nums; font-family: var(--mono); font-size: 6px; }
.ep7 .hint2 { position: absolute; right: 10px; top: 37px; font-size: 6.5px; color: #5a5a5a; }
`);

W7.def('Ellipsis Pager', '省略分页',
  'Pagination you can scrub: drag across the numbers and the window of pages slides by, while each ellipsis shows how many pages it hides.',
  '可以拖动的分页：在数字上横向拖动，页码窗口随之滑过；每个省略号都标出它藏了几页。',
  s => {
    const c = mk(s, W, H, 'ep7');
    c.html(`<div class="pg2">${T('Page', '第')}<b class="g7s"></b>${T('of 40', '页，共 40 页')}</div><span class="rg2 g7s"></span><span class="hint2">${T('drag the numbers', '拖动页码')}</span>
      <i class="trk"></i><i class="mk"></i>
      <span class="ar2 pv" style="left:${PX - AW}px">${icon('chevL', 9, { sw: 2.6 })}</span><span class="ar2 nx" style="left:${PX + 7 * SW}px">${icon('chevR', 9, { sw: 2.6 })}</span>
      <div class="rows">${'<div><span class="g7s"></span><span class="g7s"></span></div>'.repeat(3)}</div>`);
    const big = c.q('.pg2 b'), rg = c.q('.rg2'), trk = c.q('.trk'), mkr = c.q('.mk'), pv = c.q('.pv'), nx = c.q('.nx'), rows = c.qa('.rows div');
    const els = new Map();
    const el = k => {
      if (!els.has(k)) {
        const e = document.createElement('span');
        e.className = 'pn gone' + (typeof k === 'string' ? ' el' : '');
        e.innerHTML = typeof k === 'string' ? '…<small></small>' : k;
        c.root.append(e);
        els.set(k, e);
      }
      return els.get(k);
    };
    const mx = new W7.Spring(0, .25, .8);
    let cur = 12, drag = null, pressed = null, dirty = true;
    const draw = (dir = 1) => {
      const sl = slots(cur);
      const keep = new Set(sl);
      els.forEach((e, k) => { if (!keep.has(k)) { e.classList.add('gone'); } });
      sl.forEach((k, i) => {
        const e = el(k), x = PX + i * SW;
        if (e.classList.contains('gone')) { e.style.transition = 'none'; e.style.left = x + dir * SW * .8 + 'px'; void e.offsetWidth; e.style.transition = ''; }
        e.style.left = x + 'px';
        e.classList.remove('gone');
        e.classList.toggle('cur', k === cur);
        if (typeof k === 'string') {
          const hid = k === 'b' ? sl[2] - 2 : N - sl[4] - 1;
          e.querySelector('small').textContent = hid;
          e.setAttribute('aria-label', L(`${hid} hidden pages`, `隐藏的 ${hid} 页`));
        } else e.setAttribute('aria-label', L(`Page ${k}`, `第 ${k} 页`));
      });
      els.forEach((e, k) => { if (!keep.has(k) && typeof k === 'number') e.style.left = parseFloat(e.style.left || PX) - dir * SW * .8 + 'px'; });
      mx.to(PX + sl.indexOf(cur) * SW);
      roll(big, String(cur), dir);
      const a = (cur - 1) * PER + 1;
      setText(rg, L(`Results ${a}–${a + PER - 1} of ${N * PER}`, `第 ${a}–${a + PER - 1} 条，共 ${N * PER} 条`));
      rows.forEach((r, i) => { const n = a + i, [x, y] = r.children; roll(x, `#${n}`, dir); roll(y, L(ITEMS[(n * 7) % 12], IZH[(n * 7) % 12]), dir); });
      pv.classList.toggle('off', cur === 1); nx.classList.toggle('off', cur === N);
      dirty = true;
    };
    const go = p => { p = clamp(Math.round(p), 1, N); if (p === cur) return; const d = p > cur ? 1 : -1; cur = p; draw(d); };
    c.frame = dt => { const m = !mx.rest; mx.step(dt); if (m || dirty) { mkr.style.left = mx.v + 'px'; dirty = false; } };
    const slotAt = p => (p.y >= PY - 3 && p.y <= PY + SW + 3 ? Math.floor((p.x - PX) / SW) : -9);
    const inEl = (p, e) => { const r = c.rect(e); return p.x >= r.x - 1 && p.x <= r.x + r.w + 1 && p.y >= r.y - 2 && p.y <= r.y + r.h + 2; };
    c.h.hover = p => { const i = slotAt(p), sl = slots(cur); els.forEach((e, k) => e.classList.toggle('hov', sl[i] === k)); };
    c.h.leave = () => els.forEach(e => e.classList.remove('hov'));
    c.h.down = p => {
      if (inEl(p, pv) || inEl(p, nx)) { pressed = inEl(p, pv) ? pv : nx; pressed.classList.add('prs'); return; }
      if (slotAt(p) >= 0 && slotAt(p) < 7) { drag = { x: p.x, from: cur, moved: false, slot: slotAt(p) }; trk.classList.add('drag'); }
    };
    c.h.move = p => {
      if (!drag) return;
      const dx = p.x - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      if (drag.moved) go(drag.from + dx / PXPP);
    };
    c.h.up = p => {
      if (pressed) { const was = pressed; was.classList.remove('prs'); pressed = null; if (inEl(p, was)) go(cur + (was === nx ? 1 : -1)); return; }
      if (!drag) return;
      trk.classList.remove('drag');
      if (!drag.moved) {
        const k = slots(cur)[drag.slot];
        if (k === 'b') go((1 + slots(cur)[2]) / 2);          // middle of the hidden gap
        else if (k === 'a') go((slots(cur)[4] + N) / 2);
        else if (k != null) go(k);
      }
      drag = null;
    };
    c.h.key = k => {
      const d = { ArrowRight: 1, ArrowLeft: -1, PageDown: 10, PageUp: -10 }[k];
      if (d) { go(cur + d); return true; }
      if (k === 'Home' || k === 'End') { go(k === 'Home' ? 1 : N); return true; }
      return false;
    };
    document.addEventListener('langchange', () => { rows.forEach(r => [...r.children].forEach(x => (x._v = null))); draw(); });
    draw();

    const sx = i => PX + (i + .5) * SW;
    c.demo(async g => {
      go(12);
      await g.wait(800);
      await g.tap(...c.ctr(nx)); await g.wait(600);
      await g.to(sx(3), PY + 7); await g.down();
      await g.drag([[sx(3) + 70, PY + 8]], 1400, W7.EASE.io); await g.wait(400);
      await g.drag([[sx(3) - 40, PY + 7]], 1600, W7.EASE.io); await g.wait(300);
      await g.up(); await g.wait(900);
      await g.tap(sx(5), PY + 7); await g.wait(1300);     // the ellipsis: jump into the gap
      await g.tap(sx(1), PY + 7); await g.wait(1300);
      await g.tap(sx(0), PY + 7); await g.wait(1000);
      await g.tap(sx(6), PY + 7); await g.wait(1300);
    });
  },
  ['Drag sideways across the page numbers to scrub; click an ellipsis to jump into its gap. Keys: ← →, Home / End, Page Up / Down', '在页码上横向拖动快速翻页；点击省略号跳到它中间。键盘：← →、Home / End、Page Up / Down']);
}
