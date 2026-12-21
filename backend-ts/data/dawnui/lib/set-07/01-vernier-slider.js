/* 07·01 Vernier Slider 游标滑块 — a short slider that can still set fine values.
   Problem: a 128 px track over 0–100 moves ~0.8 units per pixel; tenths are impossible.
   Mechanism: drag along the track for coarse values; pull the finger away from the track and the
   motion ratio steps down (1× → 0.5× → 0.25× → 0.1×). While fine, a loupe shows a vernier scale under the main
   scale: 10 vernier divisions span 9 main units, so the vernier line that aligns with a main line reads
   the tenths, exactly as on a caliper. Value changes are incremental, so switching ratio never jumps.
   Release rounds to the resolution you were working at; ends rubber-band. Keyboard: ← → ±1, Shift ±10,
   Alt ±0.1, Home / End. */
{
const { mk, canvas, setText, clamp, lerp, EASE } = W7;
const W = 150, H = 122;                                       // leaves the card's number and zoom corners free
const X0 = 10, X1 = 140, TY = 48, PXU = (X1 - X0) / 100;    // track geometry, px per unit
const LW = 106, LH = 40, LY = 63, S = 9;                      // loupe width / height / top, px per unit inside it
const RATES = [1, .5, .25, .1], RL = ['1×', '0.5×', '0.25×', '0.1×'];
const zone = d => (d < 16 ? 0 : d < 28 ? 1 : d < 40 ? 2 : 3);
const X = u => X0 + u * PXU;

W7.css(`
.vs7 .lab { position: absolute; left: 10px; top: 17px; font-size: 9.5px; color: var(--dim); }
.vs7 .out { position: absolute; right: 10px; top: 11px; display: flex; align-items: baseline; gap: 1px; color: var(--hi); }
.vs7 .out b { font-size: 17px; font-weight: 600; letter-spacing: -.4px; }
.vs7 .out small { font-size: 9px; color: var(--mu); }
.vs7 .ends { position: absolute; left: ${X0}px; width: ${X1 - X0}px; top: ${TY + 8}px; display: flex; justify-content: space-between; font-size: 6.5px; color: #6a6a6a; }
.vs7 .ends i { font-style: normal; width: 0; display: grid; justify-items: center; }
.vs7 .hint, .vs7 .rate { position: absolute; left: 0; right: 0; bottom: 6px; display: flex; justify-content: center; font-size: 7.5px; transition: opacity .25s, translate .3s var(--out); }
.vs7 .hint { color: var(--mu); }
.vs7 .rate { gap: 10px; opacity: 0; translate: 0 4px; font-family: var(--mono); }
.vs7 .rate i { font-style: normal; color: #5a5a5a; transition: color .15s, scale .2s var(--over); }
.vs7 .rate i.on { color: var(--hi); scale: 1.25; }
.vs7.drag .hint { opacity: 0; translate: 0 -4px; }
.vs7.drag .rate { opacity: 1; translate: 0 0; }
.vs7 .g7-cv { pointer-events: none; }
`);

W7.def('Vernier Slider', '游标滑块',
  'A short slider that still sets tenths. Pull your finger away from the track to slow it down; a vernier scale appears and reads the decimal the way a caliper does.',
  '短滑块也能精确到 0.1：手指离开轨道越远，移动越慢；游标尺随之出现，像卡尺一样读出小数。',
  s => {
    const c = mk(s, W, H, 'vs7');
    c.html(`<span class="lab">${T('Opacity', '不透明度')}</span>
      <span class="out g7n"><b class="g7s"></b><small>%</small></span>
      <span class="ends mono"><i>0</i><i>50</i><i>100</i></span>
      <span class="hint">${T('↓ pull down for precision', '↓ 向下拉开以精调')}</span>
      <span class="rate">${RL.map(r => `<i>${r}</i>`).join('')}</span>`);
    const cv = canvas(c, W, H);
    const out = c.q('.out b'), rates = c.qa('.rate i');
    const root = c.root;
    root.setAttribute('role', 'slider');
    root.setAttribute('aria-valuemin', '0');
    root.setAttribute('aria-valuemax', '100');

    let v = 40, raw = 40, dec = false, drag = false, lastX = 0, z = 0, loCloseAt = 0;
    const vs = new W7.Spring(v, .32, .78);       // displayed value (thumb, fill, readout)
    const ov = new W7.Spring(0, .28, .5);        // rubber-band overshoot in px
    const lo = new W7.Spring(0, .3, .86);        // loupe open 0–1

    const str = val => (dec ? val.toFixed(1) : String(Math.round(val)));
    const aria = () => {
      root.setAttribute('aria-valuenow', v.toFixed(1));
      root.setAttribute('aria-valuetext', str(v) + '%');
      root.setAttribute('aria-label', L('Opacity', '不透明度'));
    };
    aria();
    document.addEventListener('langchange', aria);

    const commit = () => {
      const res = dec ? .1 : 1;
      v = clamp(Math.round(v / res) * res, 0, 100);
      raw = v;
      vs.to(v);
      aria();
    };

    c.h.down = p => {
      const tx = X(vs.v);
      const onThumb = Math.abs(p.x - tx) < 11 && Math.abs(p.y - TY) < 14;
      const onTrack = Math.abs(p.y - TY) < 14 && p.x > X0 - 8 && p.x < X1 + 8;
      if (!onThumb && !onTrack) return;
      if (!onThumb) { // click on the track: travel there with a spring, then keep dragging from it
        dec = false;
        v = raw = clamp(Math.round((p.x - X0) / PXU), 0, 100);
        vs.to(v);
      } else {
        raw = v = vs.v;
        vs.jump(v);
      }
      drag = true;
      lastX = p.x;
      z = 0;
      root.classList.add('drag');
    };
    c.h.move = p => {
      if (!drag) return;
      z = zone(Math.abs(p.y - TY));
      raw = clamp(raw + (p.x - lastX) / PXU * RATES[z], -14, 114);
      lastX = p.x;
      dec = z > 0; // the resolution follows the ratio you are working at
      v = clamp(raw, 0, 100);
      const over = raw - v;
      ov.jump(Math.sign(over) * 7 * (1 - Math.exp(-Math.abs(over) * PXU / 7)));
      vs.jump(v); // direct manipulation: the thumb is exactly under the finger
      lo.to(z > 0 ? 1 : 0);
      if (z > 0) loCloseAt = c.now + .7;
      aria();
    };
    c.h.up = () => {
      if (!drag) return;
      drag = false;
      root.classList.remove('drag');
      commit();
      ov.to(0);
      loCloseAt = dec ? c.now + .9 : 0;
    };
    c.h.key = (k, e) => {
      const st = e?.altKey ? .1 : e?.shiftKey ? 10 : 1;
      const d = { ArrowRight: st, ArrowUp: st, ArrowLeft: -st, ArrowDown: -st, PageUp: 10, PageDown: -10 }[k];
      if (d === undefined && k !== 'Home' && k !== 'End') return false;
      if (st < 1) dec = true;
      v = k === 'Home' ? 0 : k === 'End' ? 100 : clamp(Math.round((v + d) * 10) / 10, 0, 100);
      if (!dec) v = Math.round(v);
      raw = v;
      vs.to(v);
      if (dec) { lo.to(1); loCloseAt = c.now + 1.2; }
      aria();
      return true;
    };

    // ── drawing
    const draw = () => {
      const g = cv.begin(), val = vs.v, tx = X(val) + ov.v;
      // track, fill
      g.lineCap = 'round';
      g.lineWidth = 1.5;
      g.strokeStyle = '#353535';
      g.beginPath(); g.moveTo(X0, TY); g.lineTo(X1, TY); g.stroke();
      g.strokeStyle = '#e8e8e8';
      g.beginPath(); g.moveTo(X0, TY); g.lineTo(clamp(tx, X0, X1 + 7), TY); g.stroke();
      // main ticks above the track
      g.lineWidth = .75;
      for (let u = 0; u <= 100; u += 5) {
        const h = u % 50 === 0 ? 5 : u % 10 === 0 ? 3.5 : 2;
        g.strokeStyle = u <= val + .001 ? '#9a9a9a' : '#454545';
        g.beginPath(); g.moveTo(X(u), TY - 5); g.lineTo(X(u), TY - 5 - h); g.stroke();
      }
      // loupe with main scale and vernier
      const o = lo.v;
      if (o > .01) {
        const lx = clamp(tx - 12, 4, W - 4 - LW), vx = lx + 12, h = LH * o;
        g.save();
        g.globalAlpha = clamp(o * 1.4);
        // tether from the thumb to the loupe's index
        g.strokeStyle = '#5a5a5a';
        g.lineWidth = .75;
        g.beginPath(); g.moveTo(tx, TY + 8); g.lineTo(vx, LY); g.stroke();
        g.fillStyle = '#171717';
        g.strokeStyle = '#3a3a3a';
        g.beginPath(); g.roundRect(lx, LY, LW, h, 5); g.fill(); g.stroke();
        g.beginPath(); g.roundRect(lx, LY, LW, h, 5); g.clip();
        const n = Math.floor(val + 1e-9), f = val - n, k = Math.round(f * 10);
        // main scale (1 unit = S px), numbers on every unit
        g.font = '5.5px ui-monospace, Menlo, Consolas, monospace';
        g.textAlign = 'center';
        for (let u = n - 2; u <= n + 12; u++) {
          if (u < 0 || u > 100) continue;
          const x = vx + (u - val) * S;
          const hit = u === n + k;
          g.strokeStyle = hit ? '#fafafa' : '#6a6a6a';
          g.lineWidth = hit ? 1 : .75;
          g.beginPath(); g.moveTo(x, LY + 4); g.lineTo(x, LY + 4 + (u % 5 === 0 ? 10 : 7)); g.stroke();
          g.fillStyle = u === n ? '#e8e8e8' : '#6a6a6a';
          if (u % 2 === 0 || u === n) g.fillText(String(u), x, LY + 21);
        }
        // vernier: 10 divisions over 9 units; the aligned one reads the tenths
        for (let j = 0; j <= 10; j++) {
          const x = vx + j * .9 * S, hit = j === k;
          g.strokeStyle = hit ? '#fafafa' : j === 0 ? '#bdbdbd' : '#5c5c5c';
          g.lineWidth = hit || j === 0 ? 1 : .75;
          g.beginPath(); g.moveTo(x, LY + 23); g.lineTo(x, LY + 23 + (j % 5 === 0 ? 9 : 6)); g.stroke();
        }
        g.fillStyle = '#fafafa';
        g.font = '600 6px ui-monospace, Menlo, Consolas, monospace';
        g.fillText('.' + (k % 10), vx + k * .9 * S, LY + 38);
        g.restore();
      }
      // thumb: a slim pill with a dark keyline so it reads over the fill
      g.fillStyle = '#121212';
      g.beginPath(); g.roundRect(tx - 4.5, TY - 9.5, 9, 19, 4.5); g.fill();
      g.fillStyle = drag ? '#ffffff' : '#ececec';
      g.beginPath(); g.roundRect(tx - 3, TY - 8, 6, 16, 3); g.fill();
      if (drag) { g.fillStyle = '#121212'; g.fillRect(tx - .4, TY - 3, .8, 6); }
      // readout and ratio
      const s2 = str(drag ? v : val);
      if (out._v !== s2) setText(out, s2);
      rates.forEach((r, i) => r.classList.toggle('on', drag ? i === z : false));
    };

    let dirty = true;
    c.frame = dt => {
      if (loCloseAt && c.now > loCloseAt && !drag) { lo.to(0); loCloseAt = 0; }
      const moving = !vs.rest || !ov.rest || !lo.rest;
      vs.step(dt); ov.step(dt); lo.step(dt);
      if (moving || drag || dirty) { draw(); dirty = false; }
    };
    document.addEventListener('langchange', () => (dirty = true));

    // ── demo: coarse drag, pull down to fine, nudge tenths, release; then a track click
    c.demo(async g => {
      await g.wait(700);
      await g.to(X(vs.v), TY);
      await g.down();
      await g.drag([[X(63) + 2, TY + 1]], 720);
      await g.wait(180);
      await g.drag([[g.x + 1, TY + 44]], 420);
      await g.wait(380);
      await g.drag([[g.x + 9, TY + 45]], 1100, EASE.io);
      await g.wait(220);
      await g.drag([[g.x - 4, TY + 44]], 600, EASE.io);
      await g.wait(700);
      await g.up();
      await g.wait(1700);
      await g.tap(X(27), TY + 1);
      await g.wait(1300);
      await g.to(X(vs.v), TY);
      await g.down();
      await g.drag([[X(48), TY]], 640);
      await g.drag([[g.x, TY + 24]], 300);
      await g.wait(200);
      await g.drag([[g.x + 7, TY + 25]], 800, EASE.io);
      await g.wait(500);
      await g.up();
      await g.wait(2000);
    });
  },
  ['Drag the thumb; pull your finger down to slow it (0.5× 0.25× 0.1×). Keys: ← → ±1, Shift ±10, Alt ±0.1', '拖动滑块；手指向下拉开即减速（0.5× 0.25× 0.1×）。键盘：← → ±1，Shift ±10，Alt ±0.1']);
}
