/* 07·27 Unit Toggle 单位换算 — switch units without moving the value.
   Problem: unit switches convert the displayed, rounded number, so switching back and forth drifts
   (180 °C → 356 °F → 180.0 °C → …), and the whole control jumps as if the value had changed.
   Mechanism: the value is stored once, in kelvin, at full precision; units are only ways of showing
   it. Switching unit morphs each digit like an odometer wheel to its new figure, while the level bar
   under it stays exactly where it is, because the temperature has not changed. The scale labels under
   the bar re-letter in the new unit. Steps follow the unit in view (5 °F, 1 °C, 1 K), and the stored
   value is shown underneath so you can see it is untouched by switching.
   Keyboard: ← → step, Tab / U switch unit. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const U = [
  { k: 'C', s: '°C', to: K => K - 273.15, from: v => v + 273.15, step: 1 },
  { k: 'F', s: '°F', to: K => (K - 273.15) * 9 / 5 + 32, from: v => (v - 32) * 5 / 9 + 273.15, step: 5 },
  { k: 'K', s: 'K', to: K => K, from: v => v, step: 1 },
];
const KMIN = 323.15, KMAX = 523.15, BX = 14, BW = 122, BY = 66;
const DIG = '0123456789';

W7.css(`
.ut7 .lb { position: absolute; left: 12px; top: 13px; font-size: 7.5px; font-weight: 600; color: var(--tx); }
.ut7 .unitseg { position: absolute; right: 10px; top: 11px; height: 15px; width: 60px; border-radius: 5px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3); display: flex; }
.ut7 .unitseg i { position: absolute; top: 1.5px; height: 12px; width: 19px; border-radius: 4px; background: #ececec; transition: left .3s var(--over); }
.ut7 .unitseg span { position: relative; flex: 1; display: grid; place-items: center; font-size: 7px; color: var(--mu); transition: color .2s; }
.ut7 .unitseg span.on { color: #111; font-weight: 600; }
.ut7 .odo { position: absolute; left: 12px; top: 30px; height: 24px; display: flex; align-items: center; font-size: 21px; font-weight: 600; color: var(--hi); font-variant-numeric: tabular-nums; }
.ut7 .odo .w { position: relative; height: 24px; overflow: hidden; display: inline-block; transition: width .3s var(--out); }
.ut7 .odo .w .st { position: absolute; left: 0; top: 0; display: flex; flex-direction: column; }
.ut7 .odo .w .st b { height: 24px; line-height: 24px; font-weight: 600; text-align: center; }
.ut7 .odo .un { margin-left: 3px; font-size: 10px; color: var(--mu); align-self: flex-start; margin-top: 4px; }
.ut7 .bar3 { position: absolute; left: ${BX}px; top: ${BY}px; width: ${BW}px; height: 6px; border-radius: 3px; background: #262626; overflow: hidden; }
.ut7 .bar3 i { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 3px; background: linear-gradient(90deg, #6a6a6a, #fafafa); }
.ut7 .kn { position: absolute; top: ${BY - 3}px; width: 3px; height: 12px; border-radius: 2px; background: var(--hi); box-shadow: 0 0 0 1.5px #121212; }
.ut7 .tl { position: absolute; top: ${BY + 10}px; font-size: 6px; color: var(--mu); font-variant-numeric: tabular-nums; translate: -50% 0; transition: opacity .2s; }
.ut7 .tk2 { position: absolute; top: ${BY + 7}px; width: .75px; height: 2px; background: #4a4a4a; }
.ut7 .sto { position: absolute; left: 12px; right: 10px; top: 96px; font-size: 6.5px; color: #6a6a6a; font-family: var(--mono); }
.ut7 .sto b { color: var(--tx); font-weight: 400; }
`);

W7.def('Unit Toggle', '单位换算',
  'An oven temperature you can read in °C, °F or K. The digits roll to the new unit while the level bar stays perfectly still: the value never changes.',
  '烤箱温度可以用 °C、°F 或 K 显示。切换时数字像里程表一样滚动，而温度条纹丝不动：数值本身从未改变。',
  s => {
    const c = mk(s, W, H, 'ut7');
    c.html(`<span class="lb">${T('Oven', '烤箱')}</span>
      <div class="unitseg" role="radiogroup"><i></i>${U.map(u => `<span role="radio">${u.s}</span>`).join('')}</div>
      <div class="odo"><span class="digs"></span><span class="un"></span></div>
      <div class="bar3"><i></i></div><i class="kn"></i><div class="tls"></div>
      <div class="sto"></div>`);
    const seg = c.q('.unitseg'), thumb = c.q('.unitseg i'), segs = c.qa('.unitseg span'), digs = c.q('.digs'), un = c.q('.un'), fill = c.q('.bar3 i'), kn = c.q('.kn'), tls = c.q('.tls'), sto = c.q('.sto');
    let K = 453.15, ui = 0, wheels = [];
    const fmt = () => String(Math.round(U[ui].to(K)));
    /* one wheel per character position; digits roll through 0–9 like an odometer */
    const setDigits = (txt, anim) => {
      const chars = txt.split('');
      while (wheels.length < chars.length) {
        const w = document.createElement('span'); w.className = 'w';
        w.innerHTML = `<span class="st">${DIG.split('').map(d => `<b>${d}</b>`).join('')}<b>-</b></span>`;
        digs.prepend(w); wheels.unshift({ el: w, st: w.firstChild, d: 0 });
      }
      while (wheels.length > chars.length) { const w = wheels.shift(); w.el.style.width = '0px'; setTimeout(() => w.el.remove(), 300); }
      chars.forEach((ch, i) => {
        const wh = wheels[i], idx = ch === '-' ? 10 : +ch;
        wh.el.style.width = '13px';
        if (wh.d === idx && anim) return;
        wh.st.animate?.([{ translate: `0 ${-wh.d * 24}px` }, { translate: `0 ${-idx * 24}px` }], { duration: anim && !W7.rm() ? 420 + i * 70 : 0, easing: 'cubic-bezier(.3,1.3,.5,1)', fill: 'forwards' });
        wh.d = idx;
      });
    };
    const paint = (anim = true) => {
      const u = U[ui];
      setDigits(fmt(), anim);
      un.textContent = u.s;
      thumb.style.left = 1.5 + ui * 19.5 + 'px';
      segs.forEach((e, i) => { e.classList.toggle('on', i === ui); e.setAttribute('aria-checked', i === ui); });
      const f = (K - KMIN) / (KMAX - KMIN);
      fill.style.width = f * 100 + '%';
      kn.style.left = BX + f * BW - 1.5 + 'px';
      const lo = u.to(KMIN), hi = u.to(KMAX), nice = ui === 1 ? 100 : 50;
      let html = '';
      for (let v = Math.ceil(lo / nice) * nice; v <= hi; v += nice) { const x = BX + (u.from(v) - KMIN) / (KMAX - KMIN) * BW; html += `<i class="tk2" style="left:${x}px"></i><span class="tl" style="left:${x}px">${v}</span>`; }
      if (tls._h !== html) { tls._h = html; tls.innerHTML = html; if (anim && !W7.rm()) tls.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 }); }
      sto.innerHTML = `${L('stored', '存储值')} <b>${K.toFixed(3)} K</b> · ${L('unchanged by switching', '切换单位不会改变')}`;
      c.root.setAttribute('aria-label', L(`Oven ${fmt()} ${u.s}`, `烤箱 ${fmt()} ${u.s}`));
    };
    const setUnit = i => { if (i === ui) return; ui = i; paint(); };
    const stepBy = d => { const u = U[ui]; const v = Math.round(u.to(K) / u.step) * u.step + d * u.step; K = clamp(u.from(v), KMIN, KMAX); paint(); };
    const inEl = (p, e) => { const r = c.rect(e); return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y - 2 && p.y <= r.y + r.h + 2; };
    let drag = false;
    c.h.down = p => {
      const i = segs.findIndex(e => inEl(p, e));
      if (i >= 0) { setUnit(i); return; }
      if (p.y > BY - 8 && p.y < BY + 14) { drag = true; c.h.move(p); }
    };
    c.h.move = p => {
      if (!drag) return;
      const u = U[ui], raw = u.to(KMIN + clamp((p.x - BX) / BW) * (KMAX - KMIN));
      K = clamp(u.from(Math.round(raw / u.step) * u.step), KMIN, KMAX);
      paint();
    };
    c.h.up = () => { drag = false; };
    c.h.key = (k, e) => {
      if (k === 'ArrowRight' || k === 'ArrowUp') { stepBy(1); return true; }
      if (k === 'ArrowLeft' || k === 'ArrowDown') { stepBy(-1); return true; }
      if (k === 'Tab' || k === 'u' || k === 'U') { setUnit((ui + (e?.shiftKey ? 2 : 1)) % 3); return true; }
      return false;
    };
    document.addEventListener('langchange', () => paint(false));
    paint(false);

    c.demo(async g => {
      K = 453.15; ui = 0; paint(false);
      await g.wait(900);
      await g.tap(...c.ctr(segs[1])); await g.wait(1500);
      await g.tap(...c.ctr(segs[2])); await g.wait(1500);
      await g.tap(...c.ctr(segs[0])); await g.wait(1200);
      await g.tap(...c.ctr(segs[1])); await g.wait(900);
      await g.key('ArrowRight', 400); await g.key('ArrowRight', 400); await g.key('ArrowRight', 800);
      await g.tap(...c.ctr(segs[0])); await g.wait(1300);
      await g.to(BX + .6 * BW, BY + 3); await g.down(); await g.drag([[BX + .35 * BW, BY + 3]], 900); await g.up(); await g.wait(900);
      await g.tap(...c.ctr(segs[2])); await g.wait(1800);
    });
  },
  ['Switch °C / °F / K: the digits roll, the bar does not move. Drag the bar or use ← → to set. Tab switches unit', '切换 °C / °F / K：数字滚动，温度条不动。拖动温度条或用 ← → 调节，Tab 切换单位']);
}
