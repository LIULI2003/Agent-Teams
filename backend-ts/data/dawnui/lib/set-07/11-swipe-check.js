/* 07·11 Swipe Check 划选勾选 — select a run of rows in one stroke, and take it back by retracing.
   Problem: selecting six messages means six precise clicks; shift-click needs a keyboard and an anchor
   you cannot see.
   Mechanism: press on any row and drag up or down. Every row the stroke covers takes the state the
   first row is switching to (select or deselect), and a soft "brush" shows the covered run. The stroke
   is a range, not a trail: moving back over rows returns them to how they were before the stroke began.
   A bulk bar rises with the live count. Archive collapses the chosen rows, the rest close the gap with a
   stagger, and Undo puts them back. Clearing everything shows the empty state.
   Keyboard: ↑ ↓ move, Space toggle, Shift + ↑ ↓ extend, E archive, Z undo, Esc clear. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const LX = 10, LT = 14, RH = 13.5, BY = 100;
const M = [['Mia Chen', 'Q4 deck, final', 'Q4 演示终稿', '9:41'], ['GitHub', 'PR #212 merged', 'PR #212 已合并', '9:12'],
  ['Figma', '3 new comments', '3 条新评论', '8:50'], ['Leo Park', 'Lunch Friday?', '周五午饭？', '8:31'],
  ['Stripe', 'Payout sent', '款项已发出', '7:05'], ['Ana Ruiz', 'Re: brand fonts', '回复：品牌字体', '6:48']];

W7.css(`
.sw7 .ro { position: absolute; left: ${LX}px; right: 10px; height: ${RH - 1}px; display: flex; align-items: center; gap: 5px; padding: 0 4px; border-radius: 4px; font-size: 8px; color: var(--tx); transition: top .34s var(--out), opacity .2s, translate .26s var(--out), background .12s; }
.sw7 .ro.on { background: #252525; }
.sw7 .ro.gone { opacity: 0; translate: -16px 0; pointer-events: none; }
.sw7 .ro.k { box-shadow: 0 0 0 1px #8a8a8a; }
.sw7 .bx { position: relative; width: 8px; height: 8px; flex: none; border-radius: 2px; box-shadow: inset 0 0 0 1px #5a5a5a; transition: background .12s, box-shadow .12s; }
.sw7 .on .bx { background: #ececec; box-shadow: none; }
.sw7 .bx svg { position: absolute; inset: 0; }
.sw7 .bx path { fill: none; stroke: #111; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 9; stroke-dashoffset: 9; transition: stroke-dashoffset .2s var(--out); }
.sw7 .on .bx path { stroke-dashoffset: 0; }
.sw7 .ro b { width: 36px; flex: none; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sw7 .ro .sj { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 7.5px; color: var(--dim); }
.sw7 .ro time { font-size: 6.5px; color: var(--mu); font-variant-numeric: tabular-nums; }
.sw7 .br { position: absolute; left: ${LX + 1}px; width: 14px; border-radius: 7px; pointer-events: none; opacity: 0; transition: top .1s var(--out), height .1s var(--out), opacity .15s, background .15s; }
.sw7 .br.on { opacity: 1; }
.sw7 .br.v1 { background: rgba(255,255,255,.13); box-shadow: inset 0 0 0 .75px #8a8a8a; }
.sw7 .br.v0 { background: transparent; box-shadow: inset 0 0 0 .75px #5a5a5a; }
.sw7 .bar { position: absolute; left: 10px; right: 10px; top: ${BY}px; height: 16px; border-radius: 8px; background: #ececec; color: #111; display: flex; align-items: center; gap: 3px; padding: 0 3px 0 8px; font-size: 7.5px; opacity: 0; translate: 0 7px; pointer-events: none; transition: opacity .18s, translate .3s var(--over); }
.sw7 .bar.on { opacity: 1; translate: 0 0; }
.sw7 .bar .g7s { font-weight: 700; min-width: 5px; }
.sw7 .bar .ac { margin-left: auto; height: 11px; padding: 0 6px; border-radius: 6px; background: #121212; color: #fafafa; display: flex; align-items: center; font-size: 7px; font-weight: 600; transition: scale .12s; }
.sw7 .bar .cl { width: 11px; height: 11px; border-radius: 50%; display: grid; place-items: center; color: #555; }
.sw7 .bar .prs { scale: .93; }
.sw7 .zero { position: absolute; left: 0; right: 0; top: 38px; display: grid; justify-items: center; gap: 5px; opacity: 0; scale: .94; transition: opacity .3s, scale .4s var(--over); pointer-events: none; }
.sw7 .zero.on { opacity: 1; scale: 1; transition-delay: .25s; }
.sw7 .zero i { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; box-shadow: inset 0 0 0 1px #5a5a5a; color: var(--hi); }
.sw7 .zero b { font-size: 9.5px; font-weight: 600; color: var(--hi); }
.sw7 .zero span { font-size: 7px; color: var(--mu); }
`);

W7.def('Swipe Check', '划选勾选',
  'Select a run of messages in one stroke. Retrace to take rows back; the bulk bar counts as you go, and Archive can be undone.',
  '一笔划选一串邮件，往回划即可退回；批量操作栏实时计数，归档可以撤销。',
  s => {
    const c = mk(s, W, H, 'sw7');
    const box = `<span class="bx"><svg viewBox="0 0 8 8"><path d="M1.7 4.2l1.6 1.6 3-3.4"/></svg></span>`;
    c.html(`<i class="br"></i>
      ${M.map(m => `<div class="ro" role="checkbox">${box}<b>${m[0]}</b><span class="sj">${T(m[1], m[2])}</span><time>${m[3]}</time></div>`).join('')}
      <div class="zero"><i>${icon('check', 11, { sw: 2.4 })}</i><b>${T('Inbox zero', '收件箱已清空')}</b><span>${T('Nothing left to read', '没有未处理的邮件')}</span></div>
      <div class="bar"><span class="g7s"></span><span class="lb"></span><span class="ac"></span><span class="cl">${icon('close', 8, { sw: 2.6 })}</span></div>`);
    const items = c.qa('.ro').map(el => ({ el, sel: false, gone: false }));
    const br = c.q('.br'), bar = c.q('.bar'), num = c.q('.bar .g7s'), lb = c.q('.bar .lb'), ac = c.q('.bar .ac'), cl = c.q('.bar .cl'), zero = c.q('.zero');
    let paint = null, mode = 'none', undoAt = 0, last = [], focus = 0, kp = null, pressed = null, shown = 0;
    const vis = () => items.filter(it => !it.gone);
    const rowY = k => LT + k * RH;

    const layout = () => vis().forEach((it, k) => { it.el.style.top = rowY(k) + 'px'; it.el.style.transitionDelay = `${k * 25}ms, 0s, 0s, 0s`; });
    const label = () => {
      const n = mode === 'undo' ? last.length : vis().filter(it => it.sel).length;
      roll(num, String(n), n >= shown ? 1 : -1); shown = n;
      lb.textContent = mode === 'undo' ? L(' archived', ' 封已归档') : L(' selected', ' 封已选');
      ac.textContent = mode === 'undo' ? L('Undo', '撤销') : L('Archive', '归档');
      cl.style.display = mode === 'undo' ? 'none' : '';
    };
    const paintRows = () => {
      const v = vis();
      items.forEach(it => { it.el.classList.toggle('on', it.sel); it.el.setAttribute('aria-checked', it.sel); });
      v.forEach((it, k) => it.el.classList.toggle('k', c.zoomed && k === focus && !paint));
      const n = v.filter(it => it.sel).length;
      if (mode !== 'undo') mode = n ? 'sel' : 'none';
      bar.classList.toggle('on', mode !== 'none');
      zero.classList.toggle('on', v.length === 0);
      if (mode !== 'none') label();
    };
    const apply = () => {
      const v = vis(), p = paint || kp, a = Math.min(p.a, p.b), b = Math.max(p.a, p.b);
      v.forEach((it, k) => (it.sel = k >= a && k <= b ? p.v : p.orig[k]));
      if (paint) { br.style.top = rowY(a) - .5 + 'px'; br.style.height = (b - a + 1) * RH + 'px'; br.className = `br on v${+p.v}`; }
      if (mode === 'undo') mode = 'sel';
      paintRows();
    };
    const archive = () => {
      last = vis().filter(it => it.sel);
      if (!last.length) return;
      last.forEach(it => { it.gone = true; it.sel = false; it.el.style.transitionDelay = '0s'; it.el.classList.add('gone'); });
      layout();
      mode = 'undo'; undoAt = c.now + 5;
      focus = clamp(focus, 0, Math.max(0, vis().length - 1));
      paintRows();
    };
    const undo = () => {
      if (mode !== 'undo') return;
      last.forEach(it => { it.gone = false; it.el.classList.remove('gone'); });
      layout();
      mode = 'none'; last = [];
      paintRows();
    };
    const clear = () => { items.forEach(it => (it.sel = false)); mode = 'none'; paintRows(); };

    const rowAt = (y, loose) => { const n = vis().length, k = Math.floor((y - LT) / RH); return loose ? clamp(k, 0, n - 1) : k >= 0 && k < n ? k : -1; };
    const inEl = (p, el) => { const r = c.rect(el); return p.x >= r.x - 1 && p.x <= r.x + r.w + 1 && p.y >= r.y - 2 && p.y <= r.y + r.h + 2; };
    c.h.down = p => {
      if (bar.classList.contains('on') && p.y > BY - 2) { pressed = inEl(p, ac) ? ac : inEl(p, cl) && mode !== 'undo' ? cl : null; pressed?.classList.add('prs'); return; }
      const k = rowAt(p.y);
      if (k < 0 || p.y > BY - 3) return;
      const v = vis();
      kp = null; focus = k;
      paint = { a: k, b: k, v: !v[k].sel, orig: v.map(it => it.sel) };
      apply();
    };
    c.h.move = p => { if (!paint) return; const b = rowAt(p.y, true); if (b !== paint.b) { paint.b = b; apply(); } };
    c.h.up = p => {
      if (pressed) { const was = pressed; pressed.classList.remove('prs'); pressed = null; if (inEl(p, was)) (was === cl ? clear : mode === 'undo' ? undo : archive)(); return; }
      if (paint) { focus = paint.b; paint = null; br.classList.remove('on'); paintRows(); }
    };
    c.h.key = (k, e) => {
      const n = vis().length;
      if ((k === 'ArrowDown' || k === 'ArrowUp') && n) {
        const nf = clamp(focus + (k === 'ArrowDown' ? 1 : -1), 0, n - 1);
        if (e?.shiftKey) {
          if (!kp) { const v = vis(); kp = { a: focus, b: focus, v: true, orig: v.map(it => it.sel) }; }   // Shift-extend selects
          focus = kp.b = nf; apply();
        } else { kp = null; focus = nf; paintRows(); }
        return true;
      }
      if (k === 'Shift') return true;
      kp = null;
      if (k === ' ' && n) { const it = vis()[focus]; it.sel = !it.sel; if (mode === 'undo') mode = 'sel'; paintRows(); return true; }
      if (k === 'e' || k === 'E') { archive(); return true; }
      if (k === 'z' || k === 'Z') { undo(); return true; }
      if (k === 'Escape' && mode === 'sel') { clear(); return true; }
      return false;
    };
    c.frame = () => { if (mode === 'undo' && c.now > undoAt && !pressed) { mode = 'none'; last = []; paintRows(); } };
    document.addEventListener('langchange', () => mode !== 'none' && label());
    layout();
    setText(num, '0');
    paintRows();

    const ry = k => rowY(k) + RH / 2 - .5, bx = LX + 8;
    c.demo(async g => {
      if (!vis().length || mode === 'undo') { undo(); }
      clear();
      await g.wait(700);
      await g.to(bx, ry(0)); await g.down();
      await g.drag([[bx + 2, ry(4)]], 900); await g.wait(250);
      await g.drag([[bx + 1, ry(2)]], 500); await g.wait(300);
      await g.up(); await g.wait(800);
      await g.tap(...c.ctr(ac)); await g.wait(1300);
      await g.tap(...c.ctr(ac)); await g.wait(1200);
      await g.to(bx, ry(1)); await g.down();
      await g.drag([[bx + 2, ry(2)]], 400); await g.up(); await g.wait(500);
      await g.to(bx, ry(0)); await g.down();
      await g.drag([[bx + 1, ry(5)]], 900); await g.up(); await g.wait(600);
      await g.tap(...c.ctr(ac)); await g.wait(2000);
      await g.tap(...c.ctr(ac)); await g.wait(1200);
    });
  },
  ['Press a row and drag over others; drag back to un-pick. Keys: ↑ ↓, Space, Shift + ↑ ↓, E archive, Z undo', '按住一行拖过其他行，往回拖即可退选。键盘：↑ ↓、空格、Shift + ↑ ↓、E 归档、Z 撤销']);
}
