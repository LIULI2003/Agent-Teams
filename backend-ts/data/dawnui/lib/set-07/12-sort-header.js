/* 07·12 Sort Header 排序表头 — a table header that stacks sorts instead of forgetting them.
   Problem: clicking a column header throws the previous order away, so "PDFs, largest first" needs a
   spreadsheet. And rows jump instantly, so you cannot see what moved.
   Mechanism: each header cycles ascending → descending → original order. Picking a new column keeps the
   previous sort as the tie-breaker (sort stacking, as in Finder and most data grids, but shown): the
   primary column gets the underline, the secondary a small "2", and the caption spells out the order.
   Rows travel to their new places with a stagger by destination, and rows that moved flash briefly, so
   the eye can follow the change. Keyboard: ← → choose column, Enter / Space sort. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const HY = 14, RT = 30, RH = 12.4;
const COL = [{ k: 'name', en: 'Name', zh: '名称', x: 12, w: 56 }, { k: 'type', en: 'Type', zh: '类型', x: 72, w: 30 }, { k: 'size', en: 'Size', zh: '大小', x: 104, w: 34, r: 1 }];
const F = [['brief', 'pdf', 420], ['hero', 'png', 1240], ['notes', 'pdf', 88], ['brand', 'fig', 3400], ['icon', 'png', 12], ['deck', 'pdf', 2100]];
const size = kb => (kb >= 1000 ? `${(kb / 1000).toFixed(1)} MB` : `${kb} KB`);

W7.css(`
.sh7 .hc { position: absolute; top: ${HY}px; height: 13px; display: flex; align-items: center; gap: 2px; font-size: 7.5px; font-weight: 600; letter-spacing: .3px; color: var(--mu); transition: color .15s; }
.sh7 .hc.r { justify-content: flex-end; }
.sh7 .hc.on { color: var(--hi); }
.sh7 .hc.hov:not(.on) { color: var(--tx); }
.sh7 .hc.k { box-shadow: 0 1.5px 0 #8a8a8a; }
.sh7 .hc svg { opacity: 0; transition: opacity .15s, rotate .3s var(--over); }
.sh7 .hc.on svg { opacity: 1; }
.sh7 .hc.desc svg { rotate: 180deg; }
.sh7 .hc .n2 { width: 7px; height: 7px; border-radius: 50%; display: none; place-items: center; font-size: 5px; font-weight: 700; color: #111; background: #8a8a8a; }
.sh7 .hc.s2 .n2 { display: grid; }
.sh7 .hr2 { position: absolute; left: 10px; right: 10px; top: ${RT - 2}px; height: .75px; background: var(--ln3); }
.sh7 .ul { position: absolute; top: ${RT - 2.5}px; height: 1.5px; border-radius: 1px; background: var(--hi); transition: left .34s var(--over), width .34s var(--over), opacity .2s; }
.sh7 .rw { position: absolute; left: 10px; right: 10px; height: ${RH}px; border-radius: 3px; font-size: 8px; color: var(--tx); transition: top .42s var(--out); }
.sh7 .rw span { position: absolute; top: 0; height: ${RH}px; display: flex; align-items: center; white-space: nowrap; }
.sh7 .rw .t { font-size: 6.5px; letter-spacing: .4px; color: var(--dim); font-family: var(--mono); text-transform: uppercase; }
.sh7 .rw .z { justify-content: flex-end; font-variant-numeric: tabular-nums; color: var(--dim); font-size: 7.5px; }
.sh7 .rw.mv { animation: sh7m .6s var(--out); }
@keyframes sh7m { 0%, 40% { background: #2a2a2a; } 100% { background: transparent; } }
.sh7 .cp { position: absolute; left: 12px; right: 10px; bottom: 7px; font-size: 7px; color: var(--mu); white-space: nowrap; }
`);

W7.def('Sort Header', '排序表头',
  'A table header that stacks sorts: the previous column becomes the tie-breaker, and rows travel to their new places so you see what moved.',
  '会叠加排序的表头：上一次排序的列成为次级排序，行会移动到新位置，看得出谁动了。',
  s => {
    const c = mk(s, W, H, 'sh7');
    const arrow = icon('up', 7, { sw: 3 });
    c.html(`${COL.map(cl => `<div class="hc${cl.r ? ' r' : ''}" role="columnheader" style="left:${cl.x}px;width:${cl.w}px">${cl.r ? `<i class="n2">2</i>${arrow}` : ''}${T(cl.en, cl.zh)}${cl.r ? '' : `${arrow}<i class="n2">2</i>`}</div>`).join('')}
      <i class="hr2"></i><i class="ul"></i>
      ${F.map(f => `<div class="rw" role="row"><span style="left:2px">${f[0]}.${f[1]}</span><span class="t" style="left:${COL[1].x - 10}px">${f[1]}</span><span class="z" style="left:${COL[2].x - 10}px;width:${COL[2].w}px">${size(f[2])}</span></div>`).join('')}
      <span class="cp g7s"></span>`);
    const hcs = c.qa('.hc'), rws = c.qa('.rw'), ul = c.q('.ul'), cp = c.q('.cp');
    let pri = null, sec = null, focus = 2, order = F.map((_, i) => i);   // pri / sec: { c: column index, d: 1 | -1 }
    const val = (i, ci) => (ci === 0 ? `${F[i][0]}.${F[i][1]}` : ci === 1 ? F[i][1] : F[i][2]);
    const cmp = (a, b, s2) => { const x = val(a, s2.c), y = val(b, s2.c); return (x < y ? -1 : x > y ? 1 : 0) * s2.d; };
    const word = (s2, full) => {
      if (s2.c === 2) return full ? (s2.d > 0 ? L('smallest first', '从小到大') : L('largest first', '从大到小')) : (s2.d > 0 ? '↑' : '↓');
      return s2.d > 0 ? 'A–Z' : 'Z–A';
    };
    const name = ci => L(COL[ci].en, COL[ci].zh);
    const caption = () => {
      if (!pri) return L('Original order', '原始顺序');
      const p = `${name(pri.c)}${pri.c === 2 && !sec ? L(', ', '，') : ' '}${word(pri, !sec)}`;
      return sec ? `${p}${L(', then ', '，其次 ')}${name(sec.c)} ${word(sec, false)}` : p;
    };

    const apply = (anim = true) => {
      const prev = order;
      order = F.map((_, i) => i).sort((a, b) => (pri && cmp(a, b, pri)) || (sec && cmp(a, b, sec)) || a - b);
      order.forEach((i, k) => {
        const el = rws[i];
        el.style.top = RT + k * RH + 'px';
        el.style.transitionDelay = anim ? k * 28 + 'ms' : '0s';
        if (anim && prev.indexOf(i) !== k) { el.classList.remove('mv'); void el.offsetWidth; el.classList.add('mv'); }
      });
      hcs.forEach((h, ci) => {
        h.classList.toggle('on', pri?.c === ci);
        h.classList.toggle('desc', pri?.c === ci && pri.d < 0);
        h.classList.toggle('s2', sec?.c === ci);
        h.classList.toggle('k', c.zoomed && focus === ci);
        h.setAttribute('aria-sort', pri?.c === ci ? (pri.d > 0 ? 'ascending' : 'descending') : 'none');
      });
      const tgt = hcs[pri ? pri.c : focus], r = { x: COL[pri ? pri.c : focus].x, w: COL[pri ? pri.c : focus].w };
      const lw = c.rect(tgt.querySelector('[data-en]')).w + 9;
      ul.style.left = (COL[pri ? pri.c : focus].r ? r.x + r.w - lw : r.x) + 'px';
      ul.style.width = lw + 'px';
      ul.style.opacity = pri ? 1 : 0;
      setText(cp, caption());
    };
    const hit = ci => {
      focus = ci;
      if (pri?.c === ci) {
        if (pri.d > 0) pri.d = -1;
        else { pri = null; sec = null; }
      } else {
        if (pri) sec = { ...pri };
        if (sec?.c === ci) sec = null;
        pri = { c: ci, d: ci === 2 ? -1 : 1 };   // sizes start largest first, text A–Z
      }
      apply();
    };
    const colAt = p => (p.y >= HY - 2 && p.y <= HY + 15 ? COL.findIndex(cl => p.x >= cl.x - 2 && p.x <= cl.x + cl.w + 2) : -1);
    c.h.hover = p => { const ci = colAt(p); hcs.forEach((h, i) => h.classList.toggle('hov', i === ci)); };
    c.h.leave = () => hcs.forEach(h => h.classList.remove('hov'));
    c.h.up = p => { const ci = colAt(p); if (ci >= 0) hit(ci); };
    c.h.key = k => {
      if (k === 'ArrowLeft' || k === 'ArrowRight') { focus = clamp(focus + (k === 'ArrowRight' ? 1 : -1), 0, 2); apply(false); return true; }
      if (k === 'Enter' || k === ' ') { hit(focus); return true; }
      return false;
    };
    apply(false);
    document.addEventListener('langchange', () => apply(false));

    const hx = ci => [COL[ci].x + (COL[ci].r ? COL[ci].w - 10 : 10), HY + 6];
    c.demo(async g => {
      if (pri) { pri = sec = null; apply(); }
      await g.wait(900);
      await g.tap(...hx(1)); await g.wait(1500);      // Type A–Z
      await g.tap(...hx(2)); await g.wait(1700);      // Size largest first, then Type
      await g.tap(...hx(1)); await g.wait(1900);      // Type A–Z, then Size ↓ : PDFs largest first
      await g.tap(...hx(1)); await g.wait(1500);      // Type Z–A, then Size ↓
      await g.tap(...hx(1)); await g.wait(1500);      // original order
      await g.tap(...hx(0)); await g.wait(1400);
      await g.tap(...hx(0)); await g.wait(1400);
      await g.tap(...hx(0)); await g.wait(1200);
    });
  },
  ['Click a header: ascending, descending, original. A new column keeps the last one as tie-breaker. Keys: ← →, Enter', '点击表头：升序、降序、原始顺序。换列时上一列成为次级排序。键盘：← →、Enter']);
}
