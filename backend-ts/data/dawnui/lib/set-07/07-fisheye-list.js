/* 07·07 Fisheye List 鱼眼列表 — a 20-option select that fits in 80 px without scrolling.
   Problem: long option lists in a small dropdown either scroll (you lose the overview) or overflow.
   Mechanism: Furnas' fisheye view (1986) — every row gets a degree of interest that falls off with
   distance from the focus (a Gaussian), and the rows share the fixed height in proportion to it. Near the
   pointer rows are full size; far rows shrink to legible ticks, so the whole list stays in view and the
   focus can travel anywhere. As in the macOS Dock, the row under the pointer is the focused one: the
   focus is solved (by bisection) so that its magnified centre sits exactly under the pointer, and a
   click takes the row you see highlighted. Leaving the list returns focus to the selection.
   Keyboard: ↑ ↓ move, Enter select, letters jump. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const C = [['Argentina', '阿根廷'], ['Australia', '澳大利亚'], ['Brazil', '巴西'], ['Canada', '加拿大'], ['China', '中国'], ['Denmark', '丹麦'], ['Egypt', '埃及'], ['France', '法国'], ['Germany', '德国'], ['India', '印度'], ['Italy', '意大利'], ['Japan', '日本'], ['Kenya', '肯尼亚'], ['Mexico', '墨西哥'], ['Norway', '挪威'], ['Peru', '秘鲁'], ['Spain', '西班牙'], ['Sweden', '瑞典'], ['Thailand', '泰国'], ['Vietnam', '越南']];
const N = C.length, LT = 36, LH = 80, GAIN = 5.5, SIG = 1.7;

W7.css(`
.fe7 .fld2 { position: absolute; left: 10px; right: 10px; top: 13px; height: 18px; border-radius: 5px; display: flex; align-items: center; gap: 4px; padding: 0 7px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3); font-size: 9px; }
.fe7 .fld2 .k { color: var(--mu); font-size: 7.5px; }
.fe7 .fld2 b { font-weight: 600; color: var(--hi); }
.fe7 .fld2 svg { margin-left: auto; color: var(--mu); }
.fe7 .lst { position: absolute; left: 10px; right: 10px; top: ${LT - 2}px; height: ${LH + 4}px; border-radius: 5px; background: var(--s1); box-shadow: inset 0 0 0 .75px var(--ln2); overflow: hidden; }
.fe7 .it { position: absolute; left: 0; right: 0; display: flex; align-items: center; gap: 5px; padding: 0 7px; overflow: hidden; white-space: nowrap; color: #8e8e8e; }
.fe7 .it span { line-height: 1; transform-origin: 0 50%; }
.fe7 .it i { height: .75px; background: #4e4e4e; flex: none; }
.fe7 .it.f { background: #262626; color: var(--hi); }
.fe7 .it.sel span { font-weight: 600; color: var(--hi); }
.fe7 .it em { margin-left: auto; font-style: normal; font-size: 7.5px; color: var(--hi); }
`);

W7.def('Fisheye List', '鱼眼列表',
  'Twenty options in a dropdown the height of five. Rows near the pointer grow, far rows shrink to ticks, so nothing scrolls out of view.',
  '二十个选项放进五行高的下拉框：指针附近的行放大，远处的行缩成刻线，什么都不会滚出视野。',
  s => {
    const c = mk(s, W, H, 'fe7');
    c.html(`<div class="fld2"><span class="k">${T('Country', '国家')}</span><b class="g7s"></b>${icon('chevron', 9, { sw: 2.4 })}</div>
      <div class="lst" role="listbox">${C.map((n, i) => `<div class="it" role="option" data-i="${i}"><i></i><span>${T(...n)}</span><em></em></div>`).join('')}</div>`);
    const its = c.qa('.it'), sp = its.map(e => e.querySelector('span')), tk = its.map(e => e.querySelector('i')), cur = c.q('.fld2 b');
    let sel = 11, hover = false, dirty = true;
    const f = new W7.Spring(sel, .22, .9);
    const layout = () => {
      const w = its.map((_, i) => 1 + GAIN * Math.exp(-(((i - f.v) / SIG) ** 2)));
      const sum = w.reduce((a, b) => a + b, 0);
      let y = 2;
      const hs = w.map(x => x / sum * LH);
      its.forEach((e, i) => {
        const h = hs[i];
        e.style.top = y + 'px';
        e.style.height = h + 'px';
        const fs = clamp(h * .62, 0, 9.5);
        const legible = fs >= 5.2;
        sp[i].style.fontSize = Math.max(fs, 5.2) + 'px';
        sp[i].style.opacity = legible ? clamp((fs - 5.2) / 1.6) : 0;
        sp[i].style.display = h < 2.2 ? 'none' : '';
        tk[i].style.width = legible ? '0' : (C[i][0].length * 1.6) + 'px';
        e.classList.toggle('f', Math.round(f.t) === i && (hover || c.zoomed));
        e.querySelector('em').textContent = i === sel ? '✓' : '';
        e.classList.toggle('sel', i === sel);
        e.setAttribute('aria-selected', i === sel);
        y += h;
      });
      c.q('.lst').setAttribute('aria-label', L('Country', '国家'));
    };
    const pick = i => { sel = i; setText(cur, L(...C[i])); dirty = true; };
    /* The focus whose magnified centre lands exactly under the pointer, as in the Dock. The centre's
       position grows monotonically with the focus, so a bisection finds it. */
    const centreY = phi => {
      let sum = 0, at = 0;
      for (let i = 0; i < N; i++) { const w = 1 + GAIN * Math.exp(-(((i - phi) / SIG) ** 2)); sum += w; at += w * clamp(phi + .5 - i, 0, 1); }
      return LT + at / sum * LH;
    };
    const idxAt = y => {
      let a = 0, b = N - 1;
      if (y <= centreY(a)) return a;
      if (y >= centreY(b)) return b;
      for (let k = 0; k < 22; k++) { const m = (a + b) / 2; if (centreY(m) < y) a = m; else b = m; }
      return (a + b) / 2;
    };

    c.h.hover = p => {
      const inside = p.x > 10 && p.x < 140 && p.y > LT - 2 && p.y < LT + LH + 2;
      if (inside) { hover = true; f.to(idxAt(p.y)); dirty = true; }
      else if (hover) { hover = false; f.to(sel); dirty = true; }
    };
    c.h.leave = () => { hover = false; f.to(sel); dirty = true; };
    c.h.down = p => { if (p.y > LT - 2 && p.y < LT + LH + 2) { hover = true; f.to(idxAt(p.y)); } };
    c.h.move = p => c.h.hover(p);
    c.h.up = p => { if (p.y > LT - 2 && p.y < LT + LH + 2) { const i = Math.round(idxAt(p.y)); f.to(i); pick(i); } };
    c.h.key = k => {
      if (k === 'ArrowDown' || k === 'ArrowUp') { hover = true; f.to(clamp(Math.round(f.t) + (k === 'ArrowDown' ? 1 : -1), 0, N - 1)); dirty = true; return true; }
      if (k === 'Enter' || k === ' ') { pick(Math.round(f.t)); return true; }
      if (k === 'Home' || k === 'End') { hover = true; f.to(k === 'Home' ? 0 : N - 1); return true; }
      if (k.length === 1 && /[a-z]/i.test(k)) {
        const from = Math.round(f.t), list = C.map((n, i) => [n, i]);
        const hit = [...list.slice(from + 1), ...list.slice(0, from + 1)].find(([n]) => n[0][0].toLowerCase() === k.toLowerCase());
        if (hit) { hover = true; f.to(hit[1]); dirty = true; }
        return true;
      }
      return false;
    };
    pick(sel);
    document.addEventListener('langchange', () => pick(sel));
    c.frame = dt => {
      const moving = !f.rest;
      f.step(dt);
      if (moving || dirty) { layout(); dirty = false; }
    };

    const yOf = centreY;
    c.demo(async g => {
      await g.wait(800);
      await g.to(110, yOf(11));
      await g.path(u => [110 - u * 30, yOf(11 - 9 * W7.EASE.io(u))], 1500);
      await g.wait(300);
      await g.path(u => [80 + u * 20, yOf(2 + 15 * W7.EASE.io(u))], 2200);
      await g.wait(400);
      await g.path(u => [100, yOf(17 - 3 * u)], 700);
      await g.wait(300); await g.down(); await g.wait(90); await g.up(); await g.wait(900);
      await g.to(130, 112); await g.wait(1200);
      await g.to(100, yOf(11)); await g.wait(400); await g.down(); await g.wait(90); await g.up();
      await g.to(130, 114); await g.wait(1600);
    });
  },
  ['Move over the list: rows near the pointer grow. Click to choose. Keys: ↑ ↓, Enter, type a letter to jump', '在列表上移动，指针附近的行会放大，点击选择。键盘：↑ ↓、Enter，输入字母跳转']);
}
