/* 07·10 Tri-state Check 三态勾选 — a parent checkbox that says how many, and remembers your mix.
   Problem: the "indeterminate" dash says only "some". Clicking it destroys the mix you had made,
   with no way back except re-ticking each child.
   Mechanism: the parent box fills from the bottom in proportion to its children (3 of 5 = 60 %), like a
   level gauge, with the count beside it. Clicking the parent cycles mixed → all → none → your mix again
   (as macOS does for mixed-state checkboxes), so the mix is never lost. Children follow in a wave:
   top-down when switching on, bottom-up when switching off. Keyboard: ↑ ↓ move, Space toggles. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const KIDS = [['Mentions', '提及'], ['Replies', '回复'], ['Likes', '点赞'], ['New followers', '新关注'], ['Weekly digest', '每周摘要']];
const PY = 16, KY = 34, KH = 13.5, PX = 12, KX = 28;
const CHK = 'M2.2 5.3l2 2 3.7-4.3';

W7.css(`
.tc7 .ro { position: absolute; display: flex; align-items: center; gap: 6px; height: 13px; padding-right: 4px; border-radius: 4px; font-size: 8.5px; color: var(--dim); transition: color .15s; }
.tc7 .ro.on { color: var(--tx); }
.tc7 .ro.p { font-weight: 600; color: var(--hi); font-size: 9.5px; }
.tc7 .ro.k { box-shadow: 0 0 0 1px #8a8a8a; }
.tc7 .bx { position: relative; width: 10px; height: 10px; flex: none; border-radius: 2.5px; overflow: hidden; box-shadow: inset 0 0 0 1px #5a5a5a; transition: box-shadow .15s, background .18s; }
.tc7 .on .bx { background: #ececec; box-shadow: none; }
.tc7 .bx svg { position: absolute; inset: 0; }
.tc7 .bx path { fill: none; stroke: #111; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 9; stroke-dashoffset: 9; transition: stroke-dashoffset .22s var(--out); }
.tc7 .on .bx path { stroke-dashoffset: 0; transition-delay: .05s; }
.tc7 .lv { position: absolute; left: 1px; right: 1px; bottom: 1px; border-radius: 1.5px; background: #d6d6d6; }
.tc7 .pc { position: absolute; right: 10px; top: ${PY + 1}px; font-size: 8px; color: var(--mu); font-variant-numeric: tabular-nums; }
.tc7 svg.tree { position: absolute; left: 0; top: 0; pointer-events: none; }
.tc7 .tree path { fill: none; stroke: #343434; stroke-width: .75; }
.tc7 .cy { position: absolute; left: ${PX}px; right: 10px; bottom: 5px; display: flex; gap: 4px; font-size: 6.5px; color: #5e5e5e; }
.tc7 .cy b { font-weight: 400; transition: color .2s; }
.tc7 .cy b.on { color: var(--hi); }
`);

W7.def('Tri-state Check', '三态勾选',
  'A parent checkbox that fills in proportion to its children and remembers your mix: clicking cycles mixed, all, none, then your mix again.',
  '父复选框按子项比例填充，并记住你的组合：点击依次切换为部分、全部、全不，再回到你的组合。',
  s => {
    const c = mk(s, W, H, 'tc7');
    const box = `<span class="bx"><i class="lv"></i><svg viewBox="0 0 10 10"><path d="${CHK}"/></svg></span>`;
    let tree = `M${PX + 5} ${PY + 12}V${KY + 4 * KH + 6.5}`;
    KIDS.forEach((_, i) => (tree += `M${PX + 5} ${KY + i * KH + 6.5}H${KX - 2}`));
    c.html(`<svg class="tree" width="${W}" height="${H}"><path d="${tree}"/></svg>
      <div class="ro p" style="left:${PX}px;top:${PY}px">${box}${T('Notifications', '通知')}</div><span class="pc g7s"></span>
      ${KIDS.map((k, i) => `<div class="ro" style="left:${KX}px;top:${KY + i * KH}px">${box}${T(...k)}</div>`).join('')}
      <div class="cy"><b>${T('mixed', '部分')}</b>→<b>${T('all', '全部')}</b>→<b>${T('none', '全不')}</b>→<b>${T('your mix', '你的组合')}</b></div>`);
    const prow = c.q('.ro.p'), kids = c.qa('.ro:not(.p)'), lv = prow.querySelector('.lv'), pc = c.q('.pc'), cy = c.qa('.cy b');
    const on = [true, true, false, true, false];
    let mem = [...on], focus = 0, step = 0, drawn = false;
    const lvl = new W7.Spring(.6, .3, .75);
    const n = () => on.filter(Boolean).length;
    const paint = () => {
      kids.forEach((k, i) => { k.classList.toggle('on', on[i]); k.setAttribute('aria-checked', on[i]); });
      const m = n();
      prow.classList.toggle('on', m === 5);
      prow.setAttribute('aria-checked', m === 5 ? 'true' : m === 0 ? 'false' : 'mixed');
      lvl.to(m / 5); drawn = false;
      setText(pc, `${m}/5`);
      [...kids, prow].forEach(r => r.classList.toggle('k', c.zoomed && r === (focus ? kids[focus - 1] : prow)));
    };
    const setKid = (i, v) => { on[i] = v; paint(); };
    const wave = (v, order) => order.forEach((i, k) => setTimeout(() => setKid(i, v), k * 45));
    const mixed = () => n() > 0 && n() < 5;
    const parent = () => {
      const m = n();
      if (mixed()) { mem = [...on]; wave(true, [0, 1, 2, 3, 4].filter(i => !on[i])); step = 1; }
      else if (m === 5) { wave(false, [4, 3, 2, 1, 0]); step = 2; }
      else if (mem.some(Boolean) && !mem.every(Boolean)) { mem.forEach((v, i) => setTimeout(() => setKid(i, v), i * 45)); step = 3; }
      else { wave(true, [0, 1, 2, 3, 4]); step = 1; }
      cy.forEach((b, i) => b.classList.toggle('on', i === step));
      const nm = [L('mixed', '部分'), L('all on', '全部开启'), L('all off', '全部关闭'), L('your mix restored', '已恢复你的组合')][step];
      W7.later(10).then(() => c.root.setAttribute('aria-label', nm));
    };
    const kid = i => { on[i] = !on[i]; if (mixed()) mem = [...on]; step = mixed() ? 0 : step; cy.forEach((b, k) => b.classList.toggle('on', k === 0 && mixed())); paint(); };
    const rowAt = p => {
      if (p.y >= PY - 2 && p.y <= PY + 14 && p.x < 110) return 0;
      for (let i = 0; i < 5; i++) if (p.y >= KY + i * KH - 1 && p.y <= KY + i * KH + 14 && p.x >= KX - 3 && p.x < 125) return i + 1;
      return -1;
    };
    c.h.up = p => { const r = rowAt(p); if (r === 0) parent(); else if (r > 0) kid(r - 1); };
    c.h.key = k => {
      if (k === 'ArrowDown' || k === 'ArrowUp') { focus = (focus + (k === 'ArrowDown' ? 1 : 5)) % 6; paint(); return true; }
      if (k === ' ' || k === 'Enter') { if (focus === 0) parent(); else kid(focus - 1); return true; }
      return false;
    };
    paint();
    cy[0].classList.add('on');
    c.frame = dt => { if (lvl.rest && drawn) return; drawn = true; lvl.step(dt); lv.style.height = clamp(lvl.v) * 8 + 'px'; lv.style.opacity = n() === 5 && lvl.rest ? 0 : 1; };

    const pr = () => [PX + 30, PY + 6], kr = i => [KX + 26, KY + i * KH + 6];
    c.demo(async g => {
      await g.wait(800);
      await g.tap(...kr(2)); await g.wait(700);
      await g.tap(...kr(0)); await g.wait(900);
      await g.tap(...pr()); await g.wait(1200);
      await g.tap(...pr()); await g.wait(1200);
      await g.tap(...pr()); await g.wait(1600);
      await g.tap(...kr(4)); await g.wait(700);
      await g.tap(...kr(0)); await g.wait(700);
      await g.tap(...kr(2)); await g.wait(1500);
    });
  },
  ['Tick children, then click the parent: mixed → all → none → your mix. Keys: ↑ ↓, Space', '勾选子项，再点父项：部分 → 全部 → 全不 → 你的组合。键盘：↑ ↓、空格']);
}
