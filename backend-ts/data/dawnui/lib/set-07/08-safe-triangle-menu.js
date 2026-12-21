/* 07·08 Safe-Triangle Menu 安全三角菜单 — a submenu that does not snap shut on the way to it.
   Problem: to reach a submenu item diagonally, the pointer crosses the parent's other rows, and a
   naive menu switches submenus under it.
   Mechanism: the "safe triangle" (described for Amazon's mega-dropdown, now in macOS and most design
   tools). While a submenu is open, the menu draws a triangle from the pointer's previous position to the
   submenu's near corners. If the pointer is inside it, it is heading for the submenu, so the switch is
   held for up to 300 ms; if it stops or leaves the triangle, the menu switches at once. The triangle is
   shown faintly so the behaviour can be seen. Keyboard: ↑ ↓, → / Enter open, ← close, Enter choose. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const MX = 8, MW = 74, MY = 15, IH = 14, SX = 85, SW = 58;
const ITEMS = [
  { en: 'New', zh: '新建' },
  { en: 'Open recent', zh: '最近打开', sub: [['Q4 plan', 'Q4 计划'], ['Brand.fig', 'Brand.fig'], ['Notes.md', 'Notes.md']] },
  { en: 'Share', zh: '分享', sub: [['Copy link', '复制链接'], ['Email', '邮件'], ['Messages', '信息']] },
  { en: 'Export', zh: '导出', sub: [['PNG', 'PNG'], ['SVG', 'SVG'], ['PDF', 'PDF']] },
  { en: 'Duplicate', zh: '创建副本' },
  { en: 'Delete', zh: '删除' },
];

W7.css(`
.st7 .mn { position: absolute; left: ${MX}px; top: ${MY - 3}px; width: ${MW}px; padding: 3px 0; border-radius: 6px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3), 0 4px 10px rgba(0,0,0,.4); }
.st7 .sm { position: absolute; left: ${SX}px; width: ${SW}px; padding: 3px 0; border-radius: 6px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3), 0 4px 10px rgba(0,0,0,.4); opacity: 0; translate: -4px 0; pointer-events: none; transition: opacity .14s, translate .2s var(--out), top .2s var(--out); }
.st7 .sm.on { opacity: 1; translate: 0 0; }
.st7 .ro { position: relative; height: ${IH}px; margin: 0 3px; padding: 0 6px; border-radius: 4px; display: flex; align-items: center; font-size: 8.5px; color: var(--tx); white-space: nowrap; }
.st7 .ro.hl { background: #e9e9e9; color: #111; }
.st7 .ro.op:not(.hl) { background: var(--s4); }
.st7 .ro .ar { margin-left: auto; padding-left: 4px; font-size: 8px; color: var(--mu); }
.st7 .ro.hl .ar { color: #111; }
.st7 .ro.del { color: #bdbdbd; }
.st7 .ro.fl { animation: st7f .32s; }
@keyframes st7f { 30% { background: #fafafa; color: #111; } 60% { background: transparent; } }
.st7 svg.tri { position: absolute; left: 0; top: 0; pointer-events: none; }
.st7 .tri path { fill: rgba(255,255,255,.07); stroke: #5a5a5a; stroke-width: .6; stroke-dasharray: 2 2; transition: opacity .15s; }
.st7 .tri.off path { opacity: 0; }
.st7 .st { position: absolute; left: ${MX + 2}px; right: 6px; bottom: 6px; font-size: 7.5px; color: var(--dim); }
`);

W7.def('Safe-Triangle Menu', '安全三角菜单',
  'A context menu whose submenu stays open while you cut across other rows toward it. The safe triangle is drawn faintly so you can see why.',
  '右键菜单：斜着划向子菜单、途经其他行时，子菜单不会切换。淡淡画出的安全三角说明了原因。',
  s => {
    const c = mk(s, W, H, 'st7');
    c.html(`<div class="mn" role="menu">${ITEMS.map((it, i) => `<div class="ro${i === 5 ? ' del' : ''}" data-i="${i}" role="menuitem">${T(it.en, it.zh)}${it.sub ? '<span class="ar">›</span>' : ''}</div>`).join('')}</div>
      <div class="sm" role="menu"></div>
      <svg class="tri off" width="${W}" height="${H}"><path/></svg>
      <span class="st g7s"></span>`);
    const rows = c.qa('.mn .ro'), sm = c.q('.sm'), tri = c.q('.tri'), path = c.q('.tri path'), st = c.q('.st');
    let open = -1, hl = -1, shl = -1, prev = null, pend = null, inSub = false;

    const subTop = i => MY - 3 + i * IH;
    const showSub = i => {
      open = i;
      if (i < 0 || !ITEMS[i].sub) { sm.classList.remove('on'); open = -1; return; }
      sm.innerHTML = ITEMS[i].sub.map((x, j) => `<div class="ro" data-j="${j}" role="menuitem">${T(...x)}</div>`).join('');
      sm.style.top = subTop(i) + 'px';
      sm.classList.add('on');
    };
    const paint = () => {
      rows.forEach((r, i) => { r.classList.toggle('hl', i === hl && !inSub); r.classList.toggle('op', i === open); });
      c.qa('.sm .ro').forEach((r, j) => r.classList.toggle('hl', inSub && j === shl));
    };
    const choose = (i, j) => {
      const it = ITEMS[i], x = j >= 0 ? it.sub[j] : [it.en, it.zh];
      const el = j >= 0 ? c.qa('.sm .ro')[j] : rows[i];
      el.classList.remove('fl'); void el.offsetWidth; el.classList.add('fl');
      setText(st, j >= 0 ? `${L(it.en, it.zh)} › ${L(...x)} ✓` : `${L(...x)} ✓`);
    };
    /* is p inside the triangle from a to the submenu's near edge (its top-left and bottom-left corners)? */
    const inTri = (p, a) => {
      if (open < 0 || !a) return false;
      const t = subTop(open), b = [SX, t - 4], d = [SX, t + ITEMS[open].sub.length * IH + 10];
      const sgn = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
      const P = [p.x, p.y], A = [a.x, a.y];
      const d1 = sgn(P, A, b), d2 = sgn(P, b, d), d3 = sgn(P, d, A);
      return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
    };
    const drawTri = a => {
      if (open < 0 || !a || a.x >= SX) { tri.classList.add('off'); return; }
      const t = subTop(open);
      path.setAttribute('d', `M${a.x} ${a.y}L${SX} ${t - 4}L${SX} ${t + ITEMS[open].sub.length * IH + 10}Z`);
      tri.classList.remove('off');
    };
    const rowAt = p => (p.x >= MX && p.x <= MX + MW ? rows.findIndex((_, i) => p.y >= MY + i * IH && p.y < MY + (i + 1) * IH) : -1);
    const subAt = p => (open >= 0 && p.x >= SX && p.x <= SX + SW ? ITEMS[open].sub.findIndex((_, j) => p.y >= subTop(open) + 3 + j * IH && p.y < subTop(open) + 3 + (j + 1) * IH) : -1);

    c.h.hover = p => {
      const j = subAt(p);
      if (j >= 0) { inSub = true; shl = j; hl = open; pend = null; tri.classList.add('off'); prev = { ...p }; paint(); return; }
      inSub = false; shl = -1;
      const i = rowAt(p);
      if (i < 0) { pend = null; if (p.x < SX) { hl = -1; } drawTri(null); prev = { ...p }; paint(); return; }
      if (open >= 0 && i !== open && inTri(p, prev)) {
        drawTri(prev);                         // heading for the submenu: hold the switch
        hl = i;
        if (!pend || pend.i !== i) pend = { i, at: c.now + .3 };
      } else {
        pend = null;
        drawTri(open >= 0 && i === open ? p : null);
        hl = i;
        if (i !== open) showSub(ITEMS[i].sub ? i : -1);
      }
      if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1.5) prev = { ...p };
      paint();
    };
    c.h.down = p => c.h.hover(p);
    c.h.move = p => c.h.hover(p);
    c.h.up = p => {
      const j = subAt(p);
      if (j >= 0) { choose(open, j); return; }
      const i = rowAt(p);
      if (i >= 0 && !ITEMS[i].sub) choose(i, -1);
    };
    c.h.leave = () => { pend = null; tri.classList.add('off'); };
    c.h.key = k => {
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        const d = k === 'ArrowDown' ? 1 : -1;
        if (inSub) shl = (shl + d + 3) % 3;
        else { hl = (hl + d + 6) % 6; showSub(-1); }
        paint(); return true;
      }
      if ((k === 'ArrowRight' || k === 'Enter' || k === ' ') && !inSub && hl >= 0 && ITEMS[hl].sub) { showSub(hl); inSub = true; shl = 0; paint(); return true; }
      if ((k === 'ArrowLeft' || k === 'Escape') && inSub) { inSub = false; showSub(-1); paint(); return true; }
      if (k === 'Enter' || k === ' ') { if (inSub) choose(open, shl); else if (hl >= 0) choose(hl, -1); return true; }
      return false;
    };
    c.frame = () => {
      if (pend && c.now >= pend.at) {      // stopped or too slow: switch now
        const i = pend.i;
        pend = null;
        tri.classList.add('off');
        showSub(ITEMS[i].sub ? i : -1);
        paint();
      }
    };
    setText(st, '');
    document.addEventListener('langchange', () => setText(st, ''));
    paint();

    const rc = i => [MX + 30, MY + i * IH + IH / 2];
    const sc = (i, j) => [SX + 26, subTop(i) + 3 + j * IH + IH / 2];
    c.demo(async g => {
      await g.wait(700);
      await g.to(...rc(0)); await g.wait(200);
      await g.to(...rc(2), 500); await g.wait(500);
      await g.to(...sc(2, 2), 750); await g.wait(250);   // diagonal through Export / Duplicate: Share stays open
      await g.tap(...sc(2, 2)); await g.wait(1000);
      await g.to(...rc(3), 450); await g.wait(700);        // straight down: switches to Export
      await g.to(...rc(1), 500); await g.wait(500);
      await g.to(...sc(1, 2), 700); await g.wait(200);
      await g.tap(...sc(1, 2)); await g.wait(1100);
      await g.to(...rc(4), 500); await g.wait(500);
      await g.to(40, 112, 500); await g.wait(1500);
    });
  },
  ['Open Share, then cut diagonally to Messages: the submenu holds. Keys: ↑ ↓, →, ←, Enter', '展开“分享”，再斜着划向“信息”：子菜单保持打开。键盘：↑ ↓、→、←、Enter']);
}
