/* 07·24 Sibling Crumbs 旁支路径 — breadcrumbs that also go sideways.
   Problem: breadcrumbs only go up. To move from Design › Icons to Design › Illustrations you climb to
   Design, wait for it to load, and come down again.
   Mechanism: every crumb opens a small menu of its siblings in place (as macOS Finder's path bar and
   some IDEs do). Choosing one swaps that crumb and rebuilds the trail after it, and each branch
   remembers where you last were inside it, so going back sideways returns you to the same depth.
   When the trail is too long for the bar, the middle crumbs fold into "…", which also opens. The
   crumbs that change roll; the ones that stay do not move. Keyboard: ← → crumb, ↓ / Enter open,
   ↑ ↓ choose, Enter go, Esc close. */
{
const { mk, roll, setText, clamp, seeded } = W7;
const W = 150, H = 122;
const TREE = {
  Home: ['Design', 'Engineering', 'Marketing'], Design: ['Icons', 'Illustrations', 'Type'], Icons: ['Arrows', 'Media', 'Weather'],
  Illustrations: ['People', 'Places'], Type: ['Display', 'Text'], Engineering: ['API', 'Web'], API: ['Auth', 'Billing'], Web: ['Router', 'Forms'],
  Marketing: ['Brand', 'Social'], Brand: ['Logos', 'Colours'], Social: ['Posts', 'Ads'],
};
const ZH = { Home: '首页', Design: '设计', Engineering: '工程', Marketing: '市场', Icons: '图标', Illustrations: '插画', Type: '字体', Arrows: '箭头', Media: '媒体', Weather: '天气',
  People: '人物', Places: '地点', Display: '标题字', Text: '正文字', API: 'API', Web: '网页', Auth: '认证', Billing: '计费', Router: '路由', Forms: '表单', Brand: '品牌', Social: '社交',
  Logos: '标志', Colours: '色彩', Posts: '帖子', Ads: '广告' };
const PARENT = {};
Object.entries(TREE).forEach(([p, ks]) => ks.forEach(k => (PARENT[k] = p)));
const nm = k => L(k, ZH[k]);
const BY = 15, BX = 10, BW = 130;

W7.css(`
.sc7 .bar2 { position: absolute; left: ${BX}px; top: ${BY}px; width: ${BW}px; height: 16px; display: flex; align-items: center; gap: 1px; white-space: nowrap; font-size: 7px; }
.sc7 .cb2 { height: 14px; padding: 0 2px; border-radius: 4px; display: inline-flex; align-items: center; color: var(--dim); transition: background .12s, color .12s; }
.sc7 .cb2 .nx2 { max-width: 40px; overflow: hidden; text-overflow: ellipsis; }
.sc7 .cb2:last-child { color: var(--hi); font-weight: 600; }
.sc7 .cb2.hov, .sc7 .cb2.op { background: #2a2a2a; color: var(--hi); }
.sc7 .cb2.k { box-shadow: 0 0 0 1px #8a8a8a; }
.sc7 .cb2 svg { flex: none; width: 0; margin-left: 0; opacity: 0; color: var(--mu); transition: rotate .2s var(--out), width .18s var(--out), margin .18s var(--out), opacity .15s; }
.sc7 .cb2.hov svg, .sc7 .cb2.op svg, .sc7 .cb2.k svg { width: 6px; margin-left: 1.5px; opacity: 1; }   /* the affordance appears on hover / focus, so the trail fits */
.sc7 .cb2.op svg { rotate: 180deg; }
.sc7 .cb2.new { animation: sc7n .3s var(--out); }
@keyframes sc7n { from { opacity: 0; translate: 6px 0; } }
.sc7 .sep2 { color: #4a4a4a; font-size: 7px; }
.sc7 .dd { position: absolute; top: ${BY + 18}px; min-width: 50px; padding: 2px; border-radius: 5px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3), 0 4px 10px rgba(0,0,0,.45); opacity: 0; translate: 0 -3px; scale: .96; transform-origin: 20% 0; pointer-events: none; transition: opacity .14s, translate .2s var(--out), scale .2s var(--out); z-index: 2; }
.sc7 .dd.on { opacity: 1; translate: 0 0; scale: 1; }
.sc7 .dd div { height: 13px; padding: 0 5px; border-radius: 3px; display: flex; align-items: center; gap: 4px; font-size: 7.5px; color: var(--tx); white-space: nowrap; }
.sc7 .dd div.hl { background: #e9e9e9; color: #111; }
.sc7 .dd div i { width: 6px; font-style: normal; font-size: 6.5px; }
.sc7 .dd small { margin-left: auto; padding-left: 6px; font-size: 6px; color: var(--mu); }
.sc7 .dd div.hl small { color: #555; }
.sc7 .pg3 { position: absolute; left: 12px; right: 10px; top: 42px; transition: opacity .2s; }
.sc7 .pg3 b { display: block; font-size: 12px; font-weight: 600; color: var(--hi); }
.sc7 .pg3 span { font-size: 6.5px; color: var(--mu); }
.sc7 .gr { position: absolute; left: 12px; right: 10px; top: 72px; display: grid; grid-template-columns: repeat(8, 1fr); gap: 3px; }
.sc7 .gr i { aspect-ratio: 1; border-radius: 2px; background: #262626; transition: background .3s, opacity .3s; }
.sc7 .gr i.f { background: #3a3a3a; }
.sc7 .gr i.x { opacity: 0; }
`);

W7.def('Sibling Crumbs', '旁支路径',
  'Breadcrumbs that go sideways: each crumb opens its siblings in place, and every branch remembers where you were inside it.',
  '能横向移动的面包屑：每一级都能就地展开同级项，每个分支都会记住你在其中到过哪里。',
  s => {
    const c = mk(s, W, H, 'sc7');
    c.html(`<div class="bar2" role="navigation"></div><div class="dd" role="menu"></div>
      <div class="pg3"><b class="g7s"></b><span class="g7s"></span></div><div class="gr">${'<i></i>'.repeat(24)}</div>`);
    const bar = c.q('.bar2'), dd = c.q('.dd'), title = c.q('.pg3 b'), sub = c.q('.pg3 span'), tiles = c.qa('.gr i');
    let path = ['Home', 'Design', 'Icons', 'Arrows'], openAt = -1, hl = 0, kf = 3, fold = false, prev = [];
    const mem = {};   // parent → the child you were last in
    const opts = i => (i === 0 ? ['Home'] : TREE[path[i - 1]]);
    const descend = p => { while (TREE[p[p.length - 1]] && p.length < 4) { const last = p[p.length - 1]; p.push(mem[last] || TREE[last][0]); } return p; };
    const crumbs = () => (fold ? [0, -2, path.length - 2, path.length - 1] : path.map((_, i) => i));
    const draw = () => {
      // try the full trail, fold the middle if it does not fit
      const build = f => {
        fold = f;
        bar.innerHTML = crumbs().map((i, n) => `${n ? '<span class="sep2">›</span>' : ''}<span class="cb2${prev[i] !== path[i] && i >= 0 ? ' new' : ''}" data-i="${i}"><span class="nx2">${i < 0 ? '…' : nm(path[i])}</span>${i > 0 || i < 0 ? icon('chevron', 6, { sw: 3 }) : ''}</span>`).join('');
      };
      build(false);
      if (bar.scrollWidth > bar.clientWidth + .5) build(true);
      prev = [...path];
      c.qa('.cb2').forEach(e => { const i = +e.dataset.i; e.classList.toggle('op', i === openAt); e.classList.toggle('k', c.zoomed && i === kf); });
      const leaf = path[path.length - 1], r = seeded([...leaf].reduce((a, ch) => a + ch.charCodeAt(0), 0));
      const n = 6 + Math.floor(r() * 18);
      roll(title, nm(leaf), 1);
      setText(sub, L(`${n} files · ${path.slice(1, -1).map(nm).join(' / ')}`, `${n} 个文件 · ${path.slice(1, -1).map(nm).join(' / ')}`));
      tiles.forEach((t, i) => { t.classList.toggle('x', i >= n); t.classList.toggle('f', r() > .6); });
      c.root.setAttribute('aria-label', path.map(nm).join(' › '));
    };
    const openMenu = i => {
      if (i === 0) return;
      openAt = i;
      const at = i < 0 ? 1 : i, list = opts(at);          // "…" stands for the folded crumb (level 1)
      hl = list.indexOf(path[at]);
      dd.innerHTML = list.map(k => `<div><i>${k === path[at] ? '✓' : ''}</i>${nm(k)}${TREE[k] ? `<small>${TREE[k].length}</small>` : ''}</div>`).join('');
      const el = c.q(`.cb2[data-i="${i}"]`), r = c.rect(el);
      dd.style.left = clamp(r.x - 2, 6, W - 6 - (c.rect(dd).w || 60)) + 'px';
      dd.classList.add('on');
      paintHl(); draw();
    };
    const closeMenu = () => { openAt = -1; dd.classList.remove('on'); draw(); };
    const paintHl = () => [...dd.children].forEach((d, k) => d.classList.toggle('hl', k === hl));
    const choose = k => {
      const i = openAt < 0 ? 1 : openAt;
      dd.classList.remove('on'); openAt = -1;
      const v = opts(i)[k]; mem[path[i - 1]] = v; path = descend([...path.slice(0, i), v]);
      path.forEach((p, j) => { if (j) mem[path[j - 1]] = p; });
      kf = Math.min(kf, path.length - 1);
      draw();
    };
    path.forEach((p, j) => { if (j) mem[path[j - 1]] = p; });
    const inEl = (p, e) => { const r = c.rect(e); return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y - 1 && p.y <= r.y + r.h + 1; };
    c.h.hover = p => {
      c.qa('.cb2').forEach(e => e.classList.toggle('hov', inEl(p, e)));
      if (openAt !== -1 || dd.classList.contains('on')) { const k = [...dd.children].findIndex(d => inEl(p, d)); if (k >= 0) { hl = k; paintHl(); } }
    };
    c.h.leave = () => c.qa('.cb2').forEach(e => e.classList.remove('hov'));
    c.h.up = p => {
      if (dd.classList.contains('on')) {
        const k = [...dd.children].findIndex(d => inEl(p, d));
        if (k >= 0) { choose(k); return; }
      }
      const e = c.qa('.cb2').find(x => inEl(p, x));
      if (!e) { if (dd.classList.contains('on')) closeMenu(); return; }
      const i = +e.dataset.i;
      if (dd.classList.contains('on') && openAt === i) closeMenu(); else openMenu(i);
    };
    c.h.key = k => {
      const on = dd.classList.contains('on');
      if (on) {
        const n = dd.children.length;
        if (k === 'ArrowDown' || k === 'ArrowUp') { hl = (hl + (k === 'ArrowDown' ? 1 : n - 1)) % n; paintHl(); return true; }
        if (k === 'Enter' || k === ' ') { choose(hl); return true; }
        if (k === 'Escape' || k === 'ArrowLeft' || k === 'ArrowRight') { closeMenu(); if (k === 'Escape') return true; }
        else return false;
      }
      const cr = crumbs(), at = cr.indexOf(kf);
      if (k === 'ArrowLeft' || k === 'ArrowRight') { kf = cr[clamp(at + (k === 'ArrowRight' ? 1 : -1), 0, cr.length - 1)]; draw(); return true; }
      if (k === 'ArrowDown' || k === 'Enter' || k === ' ') { openMenu(kf); return true; }
      return false;
    };
    document.addEventListener('langchange', () => { title._v = null; draw(); });
    draw();

    const crumb = i => c.q(`.cb2[data-i="${i}"]`) || (i === 1 && c.q(`.cb2[data-i="-2"]`));   // level 1 may be folded into "…"
    const pick = async (g, i, k) => { await g.tap(...c.ctr(crumb(i))); await g.wait(600); await g.to(...c.ctr(dd.children[k])); await g.wait(300); await g.tap(...c.ctr(dd.children[k])); };
    c.demo(async g => {
      path = ['Home', 'Design', 'Icons', 'Arrows']; Object.keys(mem).forEach(k => delete mem[k]); path.forEach((p, j) => { if (j) mem[path[j - 1]] = p; }); closeMenu();
      await g.wait(800);
      await pick(g, 3, 2); await g.wait(1200);          // Arrows → Weather
      await pick(g, 2, 1); await g.wait(1300);          // Icons → Illustrations (sideways)
      await pick(g, 1, 1); await g.wait(1300);          // Design → Engineering
      await pick(g, 1, 0); await g.wait(1500);          // back to Design: Illustrations was remembered
      await pick(g, 2, 0); await g.wait(1500);          // Icons: Weather was remembered
    });
  },
  ['Click any crumb to see its siblings and move sideways. Keys: ← → crumb, ↓ open, ↑ ↓ choose, Enter, Esc', '点击任意一级查看同级项并横向切换。键盘：← → 选级，↓ 展开，↑ ↓ 选择，Enter、Esc']);
}
