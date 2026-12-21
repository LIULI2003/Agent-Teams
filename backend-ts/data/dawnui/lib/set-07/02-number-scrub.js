/* 07·02 Number Scrub 拖拽数值 — number fields you can drag, type into, and step.
   Problem: number fields force typing for every small change; sliders take room and hide the number.
   Mechanism: press a field (or its label) and drag sideways to scrub, 2 px per step; a ruler slides
   inside the field so the motion is visible. A press without movement enters edit mode instead, where
   simple arithmetic is accepted (12*2 → 24). Enter commits, Esc reverts, invalid input shakes and
   reverts. Rotation wraps around ±180°. Keyboard: ↑ ↓ choose a field, ← → step (Shift ×10), Enter edits. */
{
const { mk, setText, clamp, EASE } = W7;
const W = 150, H = 122;
const ROWS = [
  { en: 'Radius', zh: '圆角', min: 0, max: 48, step: 1, v: 12, u: 'px', d: 0 },
  { en: 'Spacing', zh: '字距', min: -0.1, max: 0.5, step: 0.01, v: 0.02, u: 'em', d: 2 },
  { en: 'Rotate', zh: '旋转', min: -180, max: 180, step: 1, v: 0, u: '°', d: 0, wrap: true },
];
const RY = [17, 45, 73], FX = 60, FW = 82;

W7.css(`
.ns7 .pv { position: absolute; left: 8px; top: 22px; width: 44px; height: 78px; display: grid; place-items: center; }
.ns7 .pv b { width: 36px; height: 36px; display: grid; place-items: center; background: #e8e8e8; color: #111; font-size: 10px; font-weight: 700; }
.ns7 .row { position: absolute; left: ${FX}px; width: ${FW}px; }
.ns7 .lb { display: flex; align-items: center; gap: 3px; height: 9px; font-size: 7px; letter-spacing: .6px; text-transform: uppercase; color: var(--mu); transition: color .15s; }
.ns7 .lb i { font-style: normal; opacity: 0; transition: opacity .15s; }
.ns7 .row.hov .lb, .ns7 .row.scr .lb { color: var(--tx); }
.ns7 .row.hov .lb i, .ns7 .row.scr .lb i { opacity: 1; }
.ns7 .fbox { position: relative; margin-top: 3px; height: 18px; border-radius: 4px; overflow: hidden; background: var(--s1); box-shadow: inset 0 0 0 .75px var(--ln2); transition: box-shadow .15s; }
.ns7 .row.sel .fbox { box-shadow: inset 0 0 0 .75px #7a7a7a; }
.ns7 .row.scr .fbox, .ns7 .row.ed .fbox { box-shadow: inset 0 0 0 1px #d0d0d0; }
.ns7 .vl { position: absolute; left: 6px; top: 0; height: 18px; display: flex; align-items: center; gap: 2px; font-size: 9px; color: var(--tx); font-variant-numeric: tabular-nums; }
.ns7 .vl small { color: var(--mu); font-size: 7.5px; }
.ns7 .row.ed .vl b { background: #4a4a4a; color: #fff; border-radius: 1px; }
.ns7 .row.ed.typed .vl b { background: none; }
.ns7 .ru { position: absolute; left: 0; right: 0; bottom: 0; height: 5px; opacity: 0; transition: opacity .2s; }
.ns7 .row.scr .ru { opacity: 1; }
.ns7 .ru i { position: absolute; bottom: 0; width: .75px; height: 2.5px; background: #5a5a5a; }
.ns7 .ru i.M { height: 4.5px; background: #9a9a9a; }
.ns7 .ru::after { content: ''; position: absolute; left: 50%; bottom: 0; width: 1px; height: 5px; background: #fafafa; }
.ns7 .dl { position: absolute; right: 5px; top: 0; height: 18px; display: flex; align-items: center; font-size: 7px; color: var(--mu); font-variant-numeric: tabular-nums; opacity: 0; transition: opacity .2s; }
.ns7 .row.scr .dl { opacity: 1; }
.ns7 .err { animation: ns7shake .32s; }
@keyframes ns7shake { 20%, 60% { translate: -2px 0; } 40%, 80% { translate: 2px 0; } }
.ns7 .tip { position: absolute; left: 0; right: 0; bottom: 5px; text-align: center; font-size: 7px; color: var(--mu); }
`);

W7.def('Number Scrub', '拖拽数值',
  'Number fields you can drag. Press and slide to scrub, a ruler moves inside the field; press without moving to type, arithmetic included.',
  '可以拖动的数值框：按住左右滑动即可调节，框内标尺随之移动；按下不动则进入输入，支持算式。',
  s => {
    const c = mk(s, W, H, 'ns7');
    c.html(`<div class="pv"><b>Aa</b></div>` + ROWS.map((r, i) => `<div class="row" style="top:${RY[i]}px">
        <div class="lb">${T(r.en, r.zh)}<i>↔</i></div>
        <div class="fbox"><div class="ru">${Array.from({ length: 22 }, () => '<i></i>').join('')}</div><span class="vl"><b></b><small>${r.u}</small></span><span class="dl"></span></div>
      </div>`).join('') + `<div class="tip">${T('drag to scrub · click to type', '拖动调节 · 点击输入')}</div>`);
    const rows = c.qa('.row'), box = c.q('.pv b');
    const val = ROWS.map(r => r.v);
    let sel = 0, act = -1, drag = null, edit = null;

    const fmtv = (i, v) => (ROWS[i].d ? v.toFixed(ROWS[i].d) : String(Math.round(v)));
    const norm = (i, v) => {
      const r = ROWS[i];
      if (r.wrap) { v = ((v - r.min) % (r.max - r.min) + (r.max - r.min)) % (r.max - r.min) + r.min; }
      v = clamp(v, r.min, r.max);
      return Math.round(v / r.step) * r.step;
    };
    const paint = () => {
      rows.forEach((el, i) => {
        const b = el.querySelector('.vl b');
        const t = edit && edit.i === i ? edit.text : fmtv(i, val[i]);
        if (b.textContent !== t) b.textContent = t;
        el.classList.toggle('sel', c.zoomed && i === sel);
        el.classList.toggle('scr', drag && drag.i === i && drag.moved);
        el.classList.toggle('ed', !!edit && edit.i === i);
        el.classList.toggle('typed', !!edit && edit.i === i && edit.typed);
      });
      box.style.borderRadius = val[0] / 48 * 18 + 'px';
      box.style.rotate = val[2] + 'deg';
      box.style.letterSpacing = val[1] + 'em';
    };
    // the ruler slides with the value (2 px per step), so scrubbing is visible as motion
    const ruler = () => rows.forEach((el, i) => {
      const off = ((val[i] / ROWS[i].step) * 2) % 10;
      el.querySelectorAll('.ru i').forEach((t2, k) => {
        const x = k * 5 - off;
        t2.style.left = x + 'px';
        t2.classList.toggle('M', k % 2 === 0);
      });
    });
    const delta = (i, d) => {
      const el = rows[i].querySelector('.dl');
      el.textContent = d === 0 ? '' : (d > 0 ? '+' : '−') + (ROWS[i].d ? Math.abs(d).toFixed(ROWS[i].d) : Math.abs(Math.round(d)));
    };
    const commitEdit = () => {
      if (!edit) return;
      const { i, text, orig } = edit;
      let ok = /^[\d\s+\-*/.()]+$/.test(text) && text.trim() !== '';
      let v = orig;
      if (ok) { try { v = Function(`"use strict";return (${text})`)(); ok = Number.isFinite(v); } catch { ok = false; } }
      edit = null;
      if (ok) val[i] = norm(i, v);
      else { val[i] = orig; rows[i].querySelector('.fbox').classList.remove('err'); void rows[i].offsetWidth; rows[i].querySelector('.fbox').classList.add('err'); }
      paint(); ruler();
    };
    const startEdit = i => { commitEdit(); sel = i; edit = { i, text: fmtv(i, val[i]), orig: val[i], typed: false }; paint(); };

    const rowAt = p => { for (let i = 0; i < 3; i++) if (p.x >= FX - 4 && p.x <= FX + FW + 4 && p.y >= RY[i] - 2 && p.y <= RY[i] + 32) return i; return -1; };
    c.h.hover = p => { const i = rowAt(p); rows.forEach((el, k) => el.classList.toggle('hov', k === i)); };
    c.h.leave = () => rows.forEach(el => el.classList.remove('hov'));
    c.h.down = (p, e) => {
      const i = rowAt(p);
      if (i < 0) { commitEdit(); return; }
      if (edit && edit.i !== i) commitEdit();
      if (edit && edit.i === i) return;
      sel = i;
      drag = { i, x: p.x, v0: val[i], moved: false, fast: !!e?.shiftKey };
    };
    c.h.move = (p, e) => {
      if (!drag) return;
      const dx = p.x - drag.x;
      if (!drag.moved && Math.abs(dx) < 3) return;
      drag.moved = true;
      const k = e?.shiftKey ? 10 : 1;
      const v = norm(drag.i, drag.v0 + Math.round(dx / 2) * ROWS[drag.i].step * k);
      val[drag.i] = v;
      delta(drag.i, v - drag.v0);
      paint(); ruler();
    };
    c.h.up = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (!d.moved) startEdit(d.i);
      else { delta(d.i, 0); }
      paint();
    };
    c.h.key = (k, e) => {
      if (edit) {
        if (k === 'Enter') { commitEdit(); return true; }
        if (k === 'Escape') { val[edit.i] = edit.orig; edit = null; paint(); return true; }
        if (k === 'Backspace') { edit.text = edit.typed ? edit.text.slice(0, -1) : ''; edit.typed = true; paint(); return true; }
        if (k.length === 1 && /[\d+\-*/.() ]/.test(k)) { edit.text = (edit.typed ? edit.text : '') + k; edit.typed = true; paint(); return true; }
        return k.length === 1;
      }
      if (k === 'ArrowUp' || k === 'ArrowDown') { sel = (sel + (k === 'ArrowUp' ? 2 : 1)) % 3; paint(); return true; }
      if (k === 'ArrowLeft' || k === 'ArrowRight') {
        val[sel] = norm(sel, val[sel] + (k === 'ArrowRight' ? 1 : -1) * ROWS[sel].step * (e?.shiftKey ? 10 : 1));
        paint(); ruler(); return true;
      }
      if (k === 'Enter') { startEdit(sel); return true; }
      return false;
    };
    c.h.idle = () => { if (edit) commitEdit(); };
    paint(); ruler();
    document.addEventListener('langchange', paint);

    const fx = i => [FX + 30, RY[i] + 21];
    c.demo(async g => {
      await g.wait(800);
      await g.to(...fx(0)); await g.down();
      await g.drag([[g.x + 26, g.y]], 700); await g.wait(150);
      await g.drag([[g.x - 10, g.y]], 500); await g.wait(300);
      await g.up(); await g.wait(700);
      await g.to(...fx(2)); await g.down();
      await g.drag([[g.x + 22, g.y]], 800, EASE.io); await g.wait(400); await g.up(); await g.wait(700);
      await g.tap(...fx(1)); await g.wait(500);
      for (const ch of '0.1*2') { await g.key(ch, 170); }
      await g.wait(500); await g.key('Enter'); await g.wait(1400);
      await g.to(...fx(2)); await g.down(); await g.drag([[g.x - 22, g.y]], 700); await g.up(); await g.wait(500);
      await g.to(...fx(0)); await g.down(); await g.drag([[g.x - 16, g.y]], 600); await g.up();
      await g.tap(...fx(1)); for (const ch of '0.02') await g.key(ch, 150); await g.key('Enter');
      await g.wait(1600);
    });
  },
  ['Drag a field sideways to scrub; click to type (arithmetic works). Keys: ↑ ↓ field, ← → step, Shift ×10, Enter edit', '左右拖动数值框调节；点击输入（可写算式）。键盘：↑ ↓ 选框，← → 步进，Shift ×10，Enter 输入']);
}
