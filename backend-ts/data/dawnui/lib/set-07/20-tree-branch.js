/* 07·20 Tree Branch 树形展开 — a file tree whose branches you can see grow.
   Problem: nested lists open by snapping rows into place, so depth reads only from indentation, and
   closing a folder forgets which of its subfolders were open.
   Mechanism: opening a folder draws its branch line down to the children, with a stub to each one,
   while the children slide out from under their parent one after another. Closing folds them back into
   the parent row and shows how many items are inside. Rows below move with the opening and closing.
   Subfolders keep their state, so reopening a parent restores what was open inside. The branch lines
   are single paths whose shape is animated (CSS d), so they stretch as rows move. Keyboard follows the
   WAI tree pattern: ↑ ↓ move, → open / first child, ← close / parent, Enter open or select. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const TOP = 14, RH = 12, IND = 10, X0 = 12;
const N = [   // [name, depth, isFolder]
  ['src', 0, 1], ['components', 1, 1], ['Button.tsx', 2], ['Menu.tsx', 2], ['Slider.tsx', 2], ['hooks', 1, 1], ['useDrag.ts', 2],
  ['index.ts', 1], ['public', 0, 1], ['logo.svg', 1], ['package.json', 0]];

W7.css(`
.tb7 .rw { position: absolute; left: 8px; right: 8px; height: ${RH}px; display: flex; align-items: center; gap: 3px; border-radius: 3px; font-size: 7.5px; color: var(--tx); white-space: nowrap; transform-origin: 0 0; transition: top .34s var(--out), opacity .22s, scale .3s var(--out), background .12s; }
.tb7 .rw.hid { opacity: 0; scale: .9 .4; pointer-events: none; }
.tb7 .rw.sel { background: #2a2a2a; color: var(--hi); }
.tb7 .rw.k { box-shadow: 0 0 0 1px #8a8a8a; }
.tb7 .rw .cv { width: 7px; height: 7px; display: grid; place-items: center; color: var(--mu); transition: rotate .25s var(--out); }
.tb7 .rw.op .cv { rotate: 90deg; }
.tb7 .rw .gl { width: 8px; height: 7px; flex: none; }
.tb7 .gl.fo { border-radius: 1px 2px 2px 2px; box-shadow: inset 0 0 0 .9px #9a9a9a; position: relative; }
.tb7 .gl.fo::before { content: ''; position: absolute; left: 0; top: -1.5px; width: 3.5px; height: 2px; border-radius: 1px 1px 0 0; background: #9a9a9a; }
.tb7 .rw.op .gl.fo { background: #3a3a3a; }
.tb7 .gl.fi { width: 6px; height: 8px; margin: 0 1px; border-radius: 1px; box-shadow: inset 0 0 0 .9px #6a6a6a; }
.tb7 .rw .ct { margin-left: 2px; height: 8px; padding: 0 3px; border-radius: 4px; display: inline-grid; place-items: center; font-size: 5.5px; color: var(--mu); box-shadow: inset 0 0 0 .75px #3e3e3e; opacity: 0; scale: .6; transition: opacity .2s, scale .25s var(--over); }
.tb7 .rw:not(.op) .ct { opacity: 1; scale: 1; }
.tb7 svg.br { position: absolute; left: 0; top: 0; pointer-events: none; overflow: visible; }
.tb7 .br path { fill: none; stroke: #4a4a4a; stroke-width: .75; stroke-dasharray: 1; transition: d .34s var(--out), stroke-dashoffset .34s var(--out); }
`);

W7.def('Tree Branch', '树形展开',
  'A file tree whose branch lines grow to the children as a folder opens, and fold back on close. Subfolders remember whether they were open.',
  '文件树：展开时分支线长向子项，收起时折回父项；子文件夹会记住自己的展开状态。',
  s => {
    const c = mk(s, W, H, 'tb7');
    const kids = N.map((n, i) => { const out = []; if (!n[2]) return out; for (let j = i + 1; j < N.length && N[j][1] > n[1]; j++) if (N[j][1] === n[1] + 1) out.push(j); return out; });
    const parent = N.map((n, i) => { for (let j = i - 1; j >= 0; j--) if (N[j][1] < n[1]) return j; return -1; });
    c.html(`<svg class="br" width="${W}" height="${H}">${N.map((n, i) => (n[2] ? `<path data-i="${i}" pathLength="1"/>` : '')).join('')}</svg>
      ${N.map((n, i) => `<div class="rw" role="treeitem" style="padding-left:${n[1] * IND}px"><span class="cv">${n[2] ? '<svg width="5" height="6" viewBox="0 0 5 6"><path d="M1 .8l2.6 2.2L1 5.2" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>' : ''}</span><i class="gl ${n[2] ? 'fo' : 'fi'}"></i>${n[0]}${n[2] ? `<span class="ct">${kids[i].length}</span>` : ''}</div>`).join('')}`);
    const rws = c.qa('.rw'), paths = new Map(c.qa('.br path').map(p => [+p.dataset.i, p]));
    const open = N.map(n => !!n[2]);
    open[1] = false; open[8] = false;     // components and public start closed
    let sel = 7, focus = 0;
    const visible = i => { for (let p = parent[i]; p >= 0; p = parent[p]) if (!open[p]) return false; return true; };
    const layout = () => {
      let k = 0;
      const top = [];
      N.forEach((n, i) => {
        const v = visible(i);
        if (v) top[i] = TOP + k++ * RH;
        else top[i] = top[parent[i]];                          // folded into the parent row
        const el = rws[i];
        el.style.top = top[i] + 'px';
        el.classList.toggle('hid', !v);
        el.classList.toggle('op', !!n[2] && open[i]);
        el.classList.toggle('sel', i === sel);
        el.classList.toggle('k', c.zoomed && i === focus);
        el.setAttribute('aria-expanded', n[2] ? open[i] : '');
        el.style.transitionDelay = v ? `${Math.max(0, i - 1) * 6}ms, 0s, 0s, 0s` : '0s';
      });
      paths.forEach((p, i) => {
        const x = X0 + N[i][1] * IND + .5, y0 = top[i] + RH - 2, ks = kids[i];
        let d = `M${x} ${y0}`;
        // one vertical line down to the last child, a stub to each child: same commands every time, so d can animate
        const yl = top[ks[ks.length - 1]] + RH / 2;
        d += `V${yl}`;
        ks.forEach(j => (d += `M${x} ${top[j] + RH / 2}H${x + 5}`));
        p.style.d = `path("${d}")`;
        const show = open[i] && visible(i);
        p.style.strokeDashoffset = show ? '0' : '1';
      });
    };
    const toggle = (i, v = !open[i]) => { if (!N[i][2]) return; open[i] = v; layout(); };
    const visList = () => N.map((_, i) => i).filter(visible);
    const rowAt = p => visList().find(i => p.y >= parseFloat(rws[i].style.top) && p.y < parseFloat(rws[i].style.top) + RH);
    c.h.up = p => {
      const i = rowAt(p);
      if (i == null) return;
      focus = i;
      if (N[i][2]) toggle(i); else { sel = i; layout(); }
    };
    c.h.key = k => {
      const vis = visList(), at = vis.indexOf(focus);
      if (k === 'ArrowDown' || k === 'ArrowUp') { focus = vis[clamp(at + (k === 'ArrowDown' ? 1 : -1), 0, vis.length - 1)]; layout(); return true; }
      if (k === 'ArrowRight') { if (N[focus][2]) { if (!open[focus]) toggle(focus, true); else { focus = kids[focus][0]; layout(); } } return true; }
      if (k === 'ArrowLeft') { if (N[focus][2] && open[focus]) toggle(focus, false); else if (parent[focus] >= 0) { focus = parent[focus]; layout(); } return true; }
      if (k === 'Enter' || k === ' ') { if (N[focus][2]) toggle(focus); else { sel = focus; layout(); } return true; }
      if (k === 'Home' || k === 'End') { focus = k === 'Home' ? vis[0] : vis[vis.length - 1]; layout(); return true; }
      return false;
    };
    c.root.setAttribute('role', 'tree');
    layout();

    const rc = i => [X0 + N[i][1] * IND + 30, parseFloat(rws[i].style.top) + RH / 2];
    c.demo(async g => {
      open.fill(true); N.forEach((n, i) => { if (!n[2]) open[i] = false; }); open[1] = false; open[8] = false; sel = 7; layout();
      await g.wait(800);
      await g.tap(...rc(1)); await g.wait(1100);          // components opens: branch grows
      await g.tap(...rc(4)); await g.wait(500);
      await g.tap(...rc(0)); await g.wait(1300);          // src folds away, with its count
      await g.tap(...rc(8)); await g.wait(900);
      await g.tap(...rc(0)); await g.wait(1300);          // src reopens with components still open
      await g.tap(...rc(5)); await g.wait(800);
      await g.tap(...rc(1)); await g.wait(900);
      await g.tap(...rc(8)); await g.wait(1400);
    });
  },
  ['Click folders to open and close them. Keys: ↑ ↓ move, → open, ← close or go to parent, Enter', '点击文件夹展开或收起。键盘：↑ ↓ 移动，→ 展开，← 收起或回到父级，Enter']);
}
