/* 07·31 Priority Toolbar 优先级工具栏 — a toolbar that folds its least important tools first.
   Problem: when a toolbar gets narrow it wraps, clips, or drops tools in whatever order they happen to
   sit, so Bold can vanish before Strikethrough.
   Mechanism: every tool has a priority. As the container narrows, the lowest-priority tool that no
   longer fits slides into the "⋯" button, one at a time, and the button counts how many it holds;
   widening brings them back out in reverse. Visible tools keep their original order. A hidden tool that
   is switched on marks the "⋯" with a dot, so formatting never hides silently. The overflow menu lists
   hidden tools in priority order and toggles them in place. Drag the handle to resize.
   Keyboard: ← → resize, Enter opens "⋯", ↑ ↓ choose, Space toggles, Esc closes. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const FX = 10, FY = 30, FH = 20, MINW = 36, MAXW = 130, TS = 15, PAD = 3;
const sv = d => `<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const TOOLS = [
  { en: 'Bold', zh: '加粗', p: 1, g: '<b style="font-weight:800">B</b>' },
  { en: 'Italic', zh: '斜体', p: 2, g: '<i style="font-family:Georgia,serif;font-style:italic">I</i>' },
  { en: 'Underline', zh: '下划线', p: 5, g: '<u style="text-underline-offset:1.5px">U</u>' },
  { en: 'Strikethrough', zh: '删除线', p: 7, g: '<s>S</s>' },
  { en: 'Link', zh: '链接', p: 3, g: sv('<path d="M10 14l4-4M8.5 11.5l-2 2a2.8 2.8 0 0 0 4 4l2-2M15.5 12.5l2-2a2.8 2.8 0 0 0-4-4l-2 2"/>') },
  { en: 'List', zh: '列表', p: 4, g: sv('<path d="M10 7h10M10 12h10M10 17h10M4.5 7h.5M4.5 12h.5M4.5 17h.5"/>') },
  { en: 'Code', zh: '代码', p: 6, g: sv('<path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5"/>') },
];
const N = TOOLS.length, BYP = [...TOOLS.keys()].sort((a, b) => TOOLS[a].p - TOOLS[b].p);

W7.css(`
.pt7 .cap1 { position: absolute; left: 12px; top: 12px; font-size: 7.5px; font-weight: 600; color: var(--tx); }
.pt7 .pxw { position: absolute; right: 10px; top: 12.5px; font-size: 6.5px; color: var(--mu); font-variant-numeric: tabular-nums; }
.pt7 .fr { position: absolute; left: ${FX}px; top: ${FY}px; height: ${FH}px; border-radius: 6px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3); }
.pt7 .tl3 { position: absolute; top: ${PAD}px; width: ${TS - 1}px; height: ${FH - 2 * PAD}px; border-radius: 4px; display: grid; place-items: center; font-size: 8.5px; color: var(--dim); transition: left .32s var(--out), opacity .22s, scale .3s var(--out), background .15s, color .15s; }
.pt7 .tl3.on { background: #ececec; color: #111; }
.pt7 .tl3.gone { opacity: 0; scale: .4; pointer-events: none; }
.pt7 .tl3.k, .pt7 .more.k { box-shadow: 0 0 0 1px #8a8a8a; }
.pt7 .more { position: absolute; top: ${PAD}px; width: ${TS - 1}px; height: ${FH - 2 * PAD}px; border-radius: 4px; display: grid; place-items: center; color: var(--hi); transition: left .32s var(--out), opacity .2s, background .15s; }
.pt7 .more.hide { opacity: 0; pointer-events: none; }
.pt7 .more.open { background: #333; }
.pt7 .more svg { width: 10px; }
.pt7 .more .n { position: absolute; right: -4px; top: -5px; min-width: 9px; height: 9px; padding: 0 2px; border-radius: 5px; background: #ececec; color: #111; font-size: 6px; font-weight: 700; display: grid; place-items: center; box-shadow: 0 0 0 1.5px #121212; transition: scale .25s var(--over); }
.pt7 .more.pop .n { animation: pt7p .3s; }
@keyframes pt7p { 40% { scale: 1.35; } }
.pt7 .more .ad { position: absolute; left: 50%; bottom: 0; width: 3px; height: 3px; margin-left: -1.5px; border-radius: 50%; background: var(--hi); opacity: 0; transition: opacity .2s; }
.pt7 .more.act .ad { opacity: 1; }
.pt7 .grip { position: absolute; top: ${FY + 3}px; width: 8px; height: ${FH - 6}px; margin-left: 2px; border-radius: 3px; display: grid; place-items: center; transition: background .15s; }
.pt7 .grip::before { content: ''; width: 2px; height: 8px; border-radius: 1px; background: #8a8a8a; box-shadow: 3px 0 0 #8a8a8a; translate: -1.5px 0; }
.pt7 .grip.hov, .pt7 .grip.drag { background: #2e2e2e; }
.pt7 .grip.drag::before { background: var(--hi); box-shadow: 3px 0 0 var(--hi); }
.pt7 .mn { position: absolute; top: ${FY + FH + 2}px; width: 70px; padding: 2px; border-radius: 5px; background: #222; box-shadow: inset 0 0 0 .75px var(--ln3), 0 4px 12px rgba(0,0,0,.6); transform-origin: 100% 0; transition: opacity .16s, scale .2s var(--out); z-index: 5; }
.pt7 .mn:not(.on) { opacity: 0; scale: .85; pointer-events: none; }
.pt7 .mn div { height: 10.5px; border-radius: 3px; display: flex; align-items: center; gap: 4px; padding: 0 4px; font-size: 7px; color: var(--tx); }
.pt7 .mn div > span:first-child { width: 10px; display: grid; place-items: center; font-size: 8px; color: var(--dim); }
.pt7 .mn div > em { margin-left: auto; font-style: normal; font-size: 6.5px; color: var(--hi); opacity: 0; }
.pt7 .mn div.on > em { opacity: 1; }
.pt7 .mn div.hl { background: #333; }
.pt7 .smp { position: absolute; left: 12px; right: 10px; top: 64px; font-size: 9px; color: var(--hi); white-space: nowrap; overflow: hidden; }
.pt7 .smp span { transition: all .2s; }
.pt7 .smp.b span { font-weight: 700; }
.pt7 .smp.i span { font-style: italic; }
.pt7 .smp.u span { text-decoration: underline; text-underline-offset: 2px; }
.pt7 .smp.s span { text-decoration: line-through; }
.pt7 .smp.u.s span { text-decoration: underline line-through; }
.pt7 .smp.c span { font-family: var(--mono); font-size: 8px; background: #262626; border-radius: 2px; padding: 0 2px; }
.pt7 .smp.l span { text-decoration: underline; text-decoration-style: dotted; }
.pt7 .ladder { position: absolute; left: 12px; right: 10px; top: 84px; display: flex; gap: 2px; }
.pt7 .ladder > i { flex: 1; height: 10px; border-radius: 2px; display: grid; place-items: center; font-size: 6.5px; font-style: normal; color: #6a6a6a; box-shadow: inset 0 0 0 .75px #2e2e2e; transition: color .2s, background .2s, box-shadow .2s; }
.pt7 .ladder svg { width: 7px; height: 7px; }
.pt7 .ladder > i.in { color: #111; background: #bdbdbd; box-shadow: none; }
.pt7 .st4 { position: absolute; left: 12px; right: 10px; top: 99px; font-size: 6.5px; color: var(--mu); }
`);

W7.def('Priority Toolbar', '优先级工具栏',
  'A formatting toolbar that folds its least important tools into "⋯" one at a time as it narrows, and marks "⋯" when a hidden tool is on.',
  '格式工具栏变窄时，按优先级从低到高把工具逐个收进“⋯”；被收起的工具处于开启状态时，“⋯”会带一个圆点提示。',
  s => {
    const c = mk(s, W, H, 'pt7');
    const dots = `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>`;
    c.html(`<span class="cap1">${T('Toolbar', '工具栏')}</span><span class="pxw g7s"></span>
      <div class="fr">${TOOLS.map(t => `<span class="tl3" role="button">${t.g}</span>`).join('')}<span class="more" role="button" aria-haspopup="menu">${dots}<b class="n g7s"></b><i class="ad"></i></span></div>
      <i class="grip"></i><div class="mn" role="menu"></div>
      <div class="smp"><span>${T('Quarterly draft', '季度草稿')}</span></div>
      <div class="ladder">${BYP.map(i => `<i>${TOOLS[i].g}</i>`).join('')}</div>
      <span class="st4 g7s"></span>`);
    const fr = c.q('.fr'), tls = c.qa('.tl3'), more = c.q('.more'), cnt = c.q('.more .n'), hd = c.q('.grip'), mn = c.q('.mn'), smp = c.q('.smp'), rks = c.qa('.ladder > i'), st = c.q('.st4'), pxw = c.q('.pxw');
    const on = TOOLS.map((_, i) => i === 0);
    let fw = MAXW, k = N, open = false, hl = 0, kf = 0, drag = null, prevK = N;
    const fitK = w => {
      const inner = w - 2 * PAD;
      if (N * TS - 1 <= inner) return N;
      return clamp(Math.floor((inner - TS + 1) / TS), 0, N);
    };
    const hidden = () => BYP.filter(i => TOOLS[i].p > k);
    const paintMenu = () => {
      const hs = hidden();
      mn.innerHTML = hs.map((i, j) => `<div class="${on[i] ? 'on' : ''}${open && j === hl ? ' hl' : ''}" role="menuitemcheckbox"><span>${TOOLS[i].g}</span>${L(TOOLS[i].en, TOOLS[i].zh)}<em>✓</em></div>`).join('');
      const ml = clamp(FX + fw - 70 - 1, 4, W - 74); mn.style.left = ml + 'px'; mn.style.transformOrigin = `${clamp(FX + PAD + k * TS + 7 - ml, 0, 70)}px 0`;
    };
    const paint = () => {
      k = fitK(fw);
      fr.style.width = fw + 'px';
      hd.style.left = FX + fw + 'px';
      const vis = TOOLS.map((t, i) => t.p <= k), mx = FX + 0, mr = fw - PAD - TS + 1;
      let j = 0;
      tls.forEach((e, i) => {
        e.classList.toggle('on', on[i]);
        e.setAttribute('aria-pressed', on[i]);
        e.setAttribute('aria-label', L(TOOLS[i].en, TOOLS[i].zh));
        e.classList.toggle('gone', !vis[i]);
        e.classList.toggle('k', c.zoomed && !open && kf === i && vis[i]);
        e.style.left = (vis[i] ? PAD + (j++) * TS : mr) + 'px';
      });
      const nh = N - k;
      more.classList.toggle('hide', nh === 0);
      more.style.left = (nh ? PAD + k * TS : mr) + 'px';
      more.classList.toggle('open', open);
      more.classList.toggle('k', c.zoomed && !open && kf === N);
      more.classList.toggle('act', hidden().some(i => on[i]));
      if (nh && cnt._v !== String(nh)) roll(cnt, String(nh), nh > (+cnt._v || 0) ? 1 : -1);
      if (nh !== N - prevK) { more.classList.remove('pop'); void more.offsetWidth; more.classList.add('pop'); prevK = k; }
      rks.forEach((e, r) => e.classList.toggle('in', TOOLS[BYP[r]].p <= k));
      ['b', 'i', 'u', 's', 'l', 'l', 'c'].forEach((cl, i) => cl !== 'l' && smp.classList.toggle(cl, on[i]));
      smp.classList.toggle('l', on[4] || on[5]);
      const px = String(Math.round(fw * 3.2));
      if (pxw._v !== px + ' px') roll(pxw, px + ' px', 1);
      setText(st, nh ? L(`${k} shown · ${nh} in ⋯ · by priority`, `显示 ${k} 个 · ${nh} 个在 ⋯ 中 · 按优先级`) : L('All tools fit', '全部工具都能放下'));
      if (open) paintMenu();
      mn.classList.toggle('on', open && nh > 0);
    };
    const setW = w => { const n = clamp(Math.round(w), MINW, MAXW); if (n === fw) return; fw = n; if (N - fitK(fw) === 0) open = false; hl = clamp(hl, 0, Math.max(0, N - fitK(fw) - 1)); paint(); };
    const toggleMenu = v => { open = v ?? !open; if (!hidden().length) open = false; hl = 0; paintMenu(); paint(); };
    const inEl = (p, e, pad = 1) => { const r = c.rect(e); return r.w > 0 && p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad; };
    c.h.hover = p => hd.classList.toggle('hov', inEl(p, hd, 4));
    c.h.leave = () => hd.classList.remove('hov');
    c.h.down = p => {
      if (inEl(p, hd, 5)) { drag = { ox: p.x - (FX + fw) }; hd.classList.add('drag'); open = false; paint(); return; }
      if (open) {
        const items = [...mn.children], j = items.findIndex(e => inEl(p, e, 0));
        if (j >= 0) { const i = hidden()[j]; on[i] = !on[i]; hl = j; paint(); return; }
        if (!inEl(p, more, 2)) { toggleMenu(false); return; }
      }
      if (!more.classList.contains('hide') && inEl(p, more, 2)) { kf = N; toggleMenu(); return; }
      const i = tls.findIndex(e => !e.classList.contains('gone') && inEl(p, e, 0));
      if (i >= 0) { kf = i; on[i] = !on[i]; paint(); }
    };
    c.h.move = p => { if (drag) setW(p.x - drag.ox - FX); };
    c.h.up = () => { if (drag) { drag = null; hd.classList.remove('drag'); } };
    c.h.key = k2 => {
      if (open) {
        const n = hidden().length;
        if (k2 === 'ArrowDown' || k2 === 'ArrowUp') { hl = (hl + (k2 === 'ArrowDown' ? 1 : n - 1)) % n; paint(); return true; }
        if (k2 === ' ' || k2 === 'Enter') { const i = hidden()[hl]; on[i] = !on[i]; paint(); return true; }
        if (k2 === 'Escape') { toggleMenu(false); return true; }
      }
      if (k2 === 'ArrowLeft' || k2 === 'ArrowRight') { setW(fw + (k2 === 'ArrowRight' ? 6 : -6)); return true; }
      if (k2 === 'Enter' || k2 === ' ') { if (hidden().length) toggleMenu(true); else { on[kf % N] = !on[kf % N]; paint(); } return true; }
      if (k2 === 'Tab') { const vis = [...tls.keys()].filter(i => TOOLS[i].p <= k); if (hidden().length) vis.push(N); kf = vis[(vis.indexOf(kf) + 1) % vis.length]; paint(); return true; }
      return false;
    };
    document.addEventListener('langchange', () => { st._v = null; paint(); });
    paint();

    const hx = () => [FX + fw + 6, FY + FH / 2];
    c.demo(async g => {
      fw = MAXW; on.fill(false); on[0] = true; open = false; paint();
      await g.wait(900);
      await g.to(...hx()); await g.down();
      await g.drag([[FX + 92 + 6, FY + FH / 2]], 1300); await g.wait(400);     // underline, strike, code fold
      await g.drag([[FX + MINW + 12, FY + FH / 2]], 1500); await g.wait(300);  // down to the essentials
      await g.up(); await g.wait(700);
      await g.tap(...c.ctr(more)); await g.wait(700);
      const j = hidden().indexOf(6);
      await g.to(...c.ctr(mn.children[j])); await g.wait(300); await g.tap(...c.ctr(mn.children[j])); await g.wait(800);   // Code on, while hidden
      await g.tap(FX + 20, 100); await g.wait(900);                            // close: "⋯" keeps a dot
      await g.to(...hx()); await g.down();
      await g.drag([[FX + MAXW + 6, FY + FH / 2]], 1800); await g.up(); await g.wait(1200);
      await g.tap(...c.ctr(tls[6])); await g.wait(1200);
    });
  },
  ['Drag the handle to narrow the toolbar: tools fold into ⋯ by priority. Keys: ← → resize, Enter ⋯, ↑ ↓, Space, Esc', '拖动手柄让工具栏变窄，工具按优先级收进 ⋯。键盘：← → 调宽度，Enter 打开 ⋯，↑ ↓、空格、Esc']);
}
