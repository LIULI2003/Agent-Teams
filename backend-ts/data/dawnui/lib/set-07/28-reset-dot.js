/* 07·28 Reset Dot 恢复默认 — settings that show what you changed, and take it back.
   Problem: a settings panel looks the same before and after you changed it, so "what did I touch?"
   has no answer, and "Restore defaults" resets everything at once, blindly.
   Mechanism: a dot appears beside every setting that differs from its default (as in VS Code's
   settings editor). Hovering the dot turns it into a reset arrow; clicking it rewinds that value to
   the default — the slider thumb travels back, the switch flips back — rather than snapping. A
   "Reset 3 changes" link counts the changes and rewinds them one after another. Dragging a value
   back to its default by hand also clears the dot. Keyboard: ↑ ↓ choose, ← → change, Backspace reset
   one, R reset all. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const RY = 15, RH = 19, CX = 82, CW = 50;
const S = [
  { en: 'Font size', zh: '字号', t: 'sl', min: 10, max: 24, def: 14, step: 1, f: v => `${v}` },
  { en: 'Line height', zh: '行高', t: 'sl', min: 1, max: 2, def: 1.5, step: .1, f: v => v.toFixed(1) },
  { en: 'Theme', zh: '主题', t: 'sg', opts: [['Auto', '自动'], ['Light', '浅色'], ['Dark', '深色']], def: 0 },
  { en: 'Autosave', zh: '自动保存', t: 'sw', def: 1 },
];

W7.css(`
.rd7 .ro { position: absolute; left: 10px; right: 10px; height: ${RH - 3}px; border-radius: 4px; transition: background .2s; }
.rd7 .ro.k { box-shadow: 0 0 0 1px #6a6a6a; }
.rd7 .ro .lb { position: absolute; left: 11px; top: 4px; font-size: 7.5px; color: var(--tx); }
.rd7 .dot { position: absolute; left: 1px; top: 4px; width: 8px; height: 8px; border-radius: 50%; display: grid; place-items: center; opacity: 0; scale: 0; transition: opacity .2s, scale .25s var(--over), background .15s; }
.rd7 .dot::before { content: ''; width: 4px; height: 4px; border-radius: 50%; background: var(--hi); transition: scale .15s; }
.rd7 .dot svg { position: absolute; opacity: 0; color: #111; transition: opacity .15s, rotate .3s var(--out); }
.rd7 .ro.ch .dot { opacity: 1; scale: 1; }
.rd7 .dot.hov { background: #ececec; }
.rd7 .dot.hov::before { scale: 0; }
.rd7 .dot.hov svg { opacity: 1; rotate: -40deg; }
.rd7 .vl { position: absolute; right: 2px; top: 4px; font-size: 7px; color: var(--mu); font-variant-numeric: tabular-nums; }
.rd7 .sl2 { position: absolute; left: ${CX - 10}px; width: ${CW - 12}px; top: 7px; height: 2px; border-radius: 1px; background: #333; }
.rd7 .sl2 b { position: absolute; left: 0; top: 0; bottom: 0; background: #9a9a9a; border-radius: 1px; }
.rd7 .sl2 i { position: absolute; top: -3.5px; width: 9px; height: 9px; margin-left: -4.5px; border-radius: 50%; background: var(--hi); box-shadow: 0 1px 2px rgba(0,0,0,.6); }
.rd7 .sl2 u { position: absolute; top: -2px; width: .75px; height: 6px; background: #6a6a6a; }
.rd7 .sg2 { position: absolute; left: ${CX - 18}px; width: ${CW + 14}px; top: 1px; height: 13px; border-radius: 4px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3); display: flex; }
.rd7 .sg2 i { position: absolute; top: 1px; height: 11px; border-radius: 3px; background: #ececec; transition: left .3s var(--over); }
.rd7 .sg2 span { position: relative; flex: 1; display: grid; place-items: center; font-size: 6.5px; color: var(--mu); }
.rd7 .sg2 span.on { color: #111; font-weight: 600; }
.rd7 .sw2 { position: absolute; right: 2px; top: 2px; width: 22px; height: 12px; border-radius: 6px; background: #333; transition: background .25s; }
.rd7 .sw2.on { background: #ececec; }
.rd7 .sw2 i { position: absolute; left: 2px; top: 2px; width: 8px; height: 8px; border-radius: 50%; background: #8a8a8a; transition: left .28s var(--over), background .25s; }
.rd7 .sw2.on i { left: 12px; background: #121212; }
.rd7 .all { position: absolute; left: 12px; top: ${RY + 4 * RH + 8}px; height: 13px; padding: 0 6px; border-radius: 7px; display: flex; align-items: center; gap: 4px; font-size: 7px; color: var(--hi); box-shadow: inset 0 0 0 .75px #5a5a5a; opacity: 0; translate: 0 3px; pointer-events: none; transition: opacity .2s, translate .25s var(--out), background .15s; }
.rd7 .all.on { opacity: 1; translate: 0 0; }
.rd7 .all.hov { background: #2a2a2a; }
.rd7 .nochg { position: absolute; left: 12px; top: ${RY + 4 * RH + 11}px; font-size: 6.5px; color: #5a5a5a; transition: opacity .2s; }
.rd7 .nochg.hide { opacity: 0; }
`);

W7.def('Reset Dot', '恢复默认',
  'Settings that mark every changed value with a dot. The dot becomes a reset arrow that rewinds just that value; Reset all rewinds them in turn.',
  '设置项中每个改动过的值都会出现一个圆点；圆点会变成恢复箭头，只把这一项倒回默认；“全部恢复”依次倒回所有改动。',
  s => {
    const c = mk(s, W, H, 'rd7');
    const rev = `<svg width="6" height="6" viewBox="0 0 10 10"><path d="M2.5 3.5A3.6 3.6 0 1 1 2 6.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M1 1.2v3h3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    c.html(`${S.map((st, i) => `<div class="ro" style="top:${RY + i * RH}px"><span class="dot" role="button" aria-label="Reset">${rev}</span><span class="lb">${T(st.en, st.zh)}</span>
      ${st.t === 'sl' ? `<div class="sl2"><b></b><u style="left:${(st.def - st.min) / (st.max - st.min) * 100}%"></u><i></i></div><span class="vl"></span>`
        : st.t === 'sg' ? `<div class="sg2"><i style="width:${(CW + 14) / 3 - 2}px"></i>${st.opts.map(o => `<span>${T(...o)}</span>`).join('')}</div>`
        : '<div class="sw2" role="switch"><i></i></div>'}</div>`).join('')}
      <div class="all" role="button">${rev.replace('width="6" height="6"', 'width="7" height="7"')}<span class="g7s"></span></div><span class="nochg">${T('All settings are default', '所有设置均为默认')}</span>`);
    const ros = c.qa('.ro'), dots = c.qa('.dot'), all = c.q('.all'), allT = c.q('.all .g7s'), noch = c.q('.nochg');
    const val = S.map(st => st.def);
    const sp = S.map((st, i) => new W7.Spring(st.def, .3, .8));
    let drag = -1, kf = 0, dirty = true, shown = 0;
    const changed = i => Math.abs(val[i] - S[i].def) > 1e-9;
    const paint = () => {
      S.forEach((st, i) => {
        const r = ros[i];
        r.classList.toggle('ch', changed(i));
        r.classList.toggle('k', c.zoomed && i === kf);
        if (st.t === 'sg') { r.querySelector('.sg2 i').style.left = 1 + val[i] * (CW + 14) / 3 + 'px'; r.querySelectorAll('.sg2 span').forEach((e, k) => e.classList.toggle('on', k === val[i])); }
        if (st.t === 'sw') { r.querySelector('.sw2').classList.toggle('on', !!val[i]); r.querySelector('.sw2').setAttribute('aria-checked', !!val[i]); }
      });
      const n = val.filter((_, i) => changed(i)).length;
      if (n !== shown) { roll(allT, L(`Reset ${n} change${n === 1 ? '' : 's'}`, `恢复 ${n} 项改动`), n > shown ? 1 : -1); shown = n; }
      all.classList.toggle('on', n > 0);
      noch.classList.toggle('hide', n > 0);
      dirty = true;
    };
    const set = (i, v, jump) => {
      const st = S[i];
      if (st.t === 'sl') v = clamp(Math.round(v / st.step) * st.step, st.min, st.max);
      val[i] = +v.toFixed?.(4) ?? v;
      if (jump) sp[i].jump(val[i]); else sp[i].to(val[i]);
      paint();
    };
    const reset = i => { if (!changed(i)) return; dots[i].classList.remove('hov'); set(i, S[i].def); };
    const resetAll = () => S.forEach((_, i) => changed(i) && setTimeout(() => reset(i), i * 140));
    c.frame = dt => {
      let m = dirty;
      sp.forEach(s2 => { if (!s2.rest) m = true; s2.step(dt); });
      if (!m) return;
      dirty = false;
      S.forEach((st, i) => {
        if (st.t !== 'sl') return;
        const f = (sp[i].v - st.min) / (st.max - st.min), r = ros[i];
        r.querySelector('.sl2 i').style.left = f * 100 + '%';
        r.querySelector('.sl2 b').style.width = f * 100 + '%';
        const t = st.f(Math.round(sp[i].v / st.step) * st.step);
        const vl = r.querySelector('.vl'); if (vl.textContent !== t) vl.textContent = t;
      });
    };
    const inEl = (p, e, pad = 1.5) => { const r = c.rect(e); return p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad; };
    const slX = (i, p) => { const r = c.rect(ros[i].querySelector('.sl2')); return S[i].min + clamp((p.x - r.x) / r.w) * (S[i].max - S[i].min); };
    c.h.hover = p => { dots.forEach((d, i) => d.classList.toggle('hov', changed(i) && inEl(p, d, 3))); all.classList.toggle('hov', inEl(p, all)); };
    c.h.leave = () => { dots.forEach(d => d.classList.remove('hov')); all.classList.remove('hov'); };
    c.h.down = p => {
      const di = dots.findIndex((d, i) => changed(i) && inEl(p, d, 3));
      if (di >= 0) { kf = di; reset(di); return; }
      if (all.classList.contains('on') && inEl(p, all)) { resetAll(); return; }
      const i = ros.findIndex(r => inEl(p, r, 0));
      if (i < 0) return;
      kf = i;
      const st = S[i];
      if (st.t === 'sl' && inEl(p, ros[i].querySelector('.sl2'), 6)) { drag = i; set(i, slX(i, p), true); }
      else if (st.t === 'sg') { const k = [...ros[i].querySelectorAll('.sg2 span')].findIndex(e => inEl(p, e, 0)); if (k >= 0) set(i, k); }
      else if (st.t === 'sw' && inEl(p, ros[i].querySelector('.sw2'), 4)) set(i, val[i] ? 0 : 1);
      else paint();
    };
    c.h.move = p => { if (drag >= 0) set(drag, slX(drag, p), true); };
    c.h.up = () => { drag = -1; };
    c.h.key = k => {
      const st = S[kf];
      if (k === 'ArrowDown' || k === 'ArrowUp') { kf = (kf + (k === 'ArrowDown' ? 1 : 3)) % 4; paint(); return true; }
      if (k === 'ArrowRight' || k === 'ArrowLeft') {
        const d = k === 'ArrowRight' ? 1 : -1;
        if (st.t === 'sl') set(kf, val[kf] + d * st.step); else if (st.t === 'sg') set(kf, clamp(val[kf] + d, 0, 2)); else set(kf, d > 0 ? 1 : 0);
        return true;
      }
      if (k === ' ' || k === 'Enter') { if (st.t === 'sw') set(kf, val[kf] ? 0 : 1); else if (st.t === 'sg') set(kf, (val[kf] + 1) % 3); return true; }
      if (k === 'Backspace' || k === 'Delete') { reset(kf); return true; }
      if (k === 'r' || k === 'R') { resetAll(); return true; }
      return false;
    };
    document.addEventListener('langchange', () => { shown = -1; paint(); });
    setText(allT, ''); paint();

    const slAt = (i, v) => { const r = c.rect(ros[i].querySelector('.sl2')); return [r.x + (v - S[i].min) / (S[i].max - S[i].min) * r.w, r.cy]; };
    c.demo(async g => {
      S.forEach((st, i) => { val[i] = st.def; sp[i].jump(st.def); }); paint();
      await g.wait(800);
      await g.to(...slAt(0, 14)); await g.down(); await g.drag([slAt(0, 19)], 800); await g.up(); await g.wait(500);
      await g.tap(...c.ctr(ros[2].querySelectorAll('.sg2 span')[2])); await g.wait(600);
      await g.tap(...c.ctr(ros[3].querySelector('.sw2'))); await g.wait(500);
      await g.to(...slAt(1, 1.5)); await g.down(); await g.drag([slAt(1, 1.8)], 600); await g.up(); await g.wait(900);
      await g.to(...c.ctr(dots[0])); await g.wait(600); await g.tap(...c.ctr(dots[0])); await g.wait(1000);   // rewind one
      await g.to(...slAt(1, 1.8)); await g.down(); await g.drag([slAt(1, 1.5)], 700); await g.up(); await g.wait(900);  // back by hand: dot clears
      await g.to(...c.ctr(all)); await g.wait(400); await g.tap(...c.ctr(all)); await g.wait(1800);
    });
  },
  ['Change a few settings: each gets a dot. Click a dot to rewind that value, or Reset all. Keys: ↑ ↓, ← →, Backspace, R', '改几项设置，每项都会出现圆点。点圆点只恢复那一项，或全部恢复。键盘：↑ ↓、← →、退格、R']);
}
