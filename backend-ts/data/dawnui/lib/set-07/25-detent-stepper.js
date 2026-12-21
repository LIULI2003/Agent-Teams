/* 07·25 Detent Stepper 档位步进 — a stepper whose auto-repeat shifts gears and lands on round numbers.
   Problem: holding + either crawls (one step at a time to 200) or races past the value you wanted, and
   accelerating steppers land on awkward numbers like 137.
   Mechanism: holding a button shifts up through three gears, ×1, ×5 and ×25, like a gearbox. A small
   ring around the button fills toward the next shift, and the gear strip shows the gear in use. On
   shifting up the value first snaps to the gear's multiple (125, 150, 175 rather than 137), so long
   holds land on round numbers. The number rolls in the direction of change. At a limit the number
   pushes against it and springs back, and the button resists instead of repeating. Keyboard: ↑ ↓ ±1,
   Shift ±10, Home / End. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const MIN = 1, MAX = 250, GEARS = [1, 5, 25], SHIFT = [.9, 2.1], DELAY = .38, RATE = [.13, .11, .12];
const BY = 30, BS = 22, CX = 75;

W7.css(`
.ds7 .lb { position: absolute; left: 12px; top: 13px; font-size: 7.5px; font-weight: 600; color: var(--tx); }
.ds7 .lb2 { position: absolute; right: 12px; top: 13.5px; font-size: 6.5px; color: var(--mu); }
.ds7 .bb { position: absolute; top: ${BY}px; width: ${BS}px; height: ${BS}px; border-radius: 50%; display: grid; place-items: center; background: #262626; box-shadow: inset 0 0 0 .75px #3e3e3e; color: var(--hi); transition: scale .1s, background .12s, opacity .2s, translate .12s; }
.ds7 .bb.prs { scale: .9; background: #333; }
.ds7 .bb.off { opacity: .3; }
.ds7 .bb.res { animation: ds7r .26s; }
@keyframes ds7r { 30% { scale: .95; translate: var(--rx) 0; } }
.ds7 .bb svg.rg { position: absolute; inset: -3px; width: ${BS + 6}px; height: ${BS + 6}px; rotate: -90deg; pointer-events: none; }
.ds7 .rg circle { fill: none; stroke: var(--hi); stroke-width: 1.2; }
.ds7 .val { position: absolute; left: ${CX - 30}px; width: 60px; top: ${BY - 1}px; height: 24px; display: grid; place-items: center; font-size: 19px; font-weight: 600; color: var(--hi); font-variant-numeric: tabular-nums; }
.ds7 .val .g7s { line-height: 1; }
.ds7 .gr { position: absolute; left: ${CX - 36}px; width: 72px; top: ${BY + 32}px; height: 12px; display: flex; gap: 3px; }
.ds7 .gr span { flex: 1; border-radius: 3px; display: grid; place-items: center; font-size: 6.5px; color: #5a5a5a; box-shadow: inset 0 0 0 .75px #2e2e2e; transition: background .15s, color .15s; }
.ds7 .gr span.on { background: #ececec; color: #111; box-shadow: none; }
.ds7 .gr span.was { color: var(--tx); box-shadow: inset 0 0 0 .75px #5a5a5a; }
.ds7 .ht { position: absolute; left: 0; right: 0; top: ${BY + 50}px; text-align: center; font-size: 7px; color: var(--mu); }
.ds7 .lim { position: absolute; left: 0; right: 0; top: ${BY + 64}px; text-align: center; font-size: 6.5px; color: #5a5a5a; transition: color .2s; }
.ds7 .lim.hit { color: var(--hi); }
`);

W7.def('Detent Stepper', '档位步进',
  'Hold + and the stepper shifts gears, ×1, ×5, ×25, snapping to round numbers as it shifts. At a limit it pushes back instead of repeating.',
  '按住 + 号会逐级换挡：×1、×5、×25，换挡时对齐整数。到达上下限时会顶住回弹，而不是继续重复。',
  s => {
    const c = mk(s, W, H, 'ds7');
    const ring = `<svg class="rg" viewBox="0 0 28 28"><circle cx="14" cy="14" r="12.5"/></svg>`;
    c.html(`<span class="lb">${T('Copies', '份数')}</span><span class="lb2">${T('Print', '打印')}</span>
      <div class="bb minus" role="button" aria-label="Decrease" style="left:${CX - 56}px">${ring}${icon('minus', 10, { sw: 2.6 })}</div>
      <div class="val"><span class="g7s"></span></div>
      <div class="bb plus" role="button" aria-label="Increase" style="left:${CX + 34}px">${ring}${icon('plus', 10, { sw: 2.6 })}</div>
      <div class="gr">${GEARS.map(g => `<span>×${g}</span>`).join('')}</div>
      <span class="ht g7s"></span><span class="lim">${MIN} – ${MAX}</span>`);
    const mi = c.q('.minus'), pl = c.q('.plus'), num = c.q('.val'), nv = c.q('.val .g7s'), gs = c.qa('.gr span'), ht = c.q('.ht'), lim = c.q('.lim');
    const rings = [mi, pl].map(b => b.querySelector('.rg circle'));
    const C = 2 * Math.PI * 12.5;
    rings.forEach(r => r.setAttribute('stroke-dasharray', `0 ${C}`));
    let v = 12, hold = null, kick = 0;
    const bump = new W7.Spring(0, .25, .4);
    const show = (d = 1) => {
      roll(nv, String(v), d);
      mi.classList.toggle('off', v <= MIN); pl.classList.toggle('off', v >= MAX);
      c.root.setAttribute('aria-label', L(`Copies: ${v}`, `份数：${v}`));
    };
    const resist = (b, d) => {
      b.style.setProperty('--rx', `${-d * 1.5}px`);
      b.classList.remove('res'); void b.offsetWidth; b.classList.add('res');
      bump.to(0, d * -60);      // the number pushes against the limit and springs back
      lim.classList.add('hit'); setTimeout(() => lim.classList.remove('hit'), 500);
    };
    const step = (d, g = 0) => {
      const size = GEARS[g];
      let n = v + d * size;
      if (g > 0 && v % size) n = d > 0 ? Math.ceil(v / size) * size : Math.floor(v / size) * size;   // snap to the gear's multiple first
      n = clamp(n, MIN, MAX);
      if (n === v) { resist(d > 0 ? pl : mi, d); return false; }
      v = n; show(d); return true;
    };
    const gearAt = t => (t < SHIFT[0] ? 0 : t < SHIFT[1] ? 1 : 2);
    const paintGear = (g, active) => gs.forEach((e, i) => { e.classList.toggle('on', active && i === g); e.classList.toggle('was', active && i < g); });
    c.frame = dt => {
      const moving = !bump.rest;
      bump.step(dt);
      if (moving) num.style.translate = `0 ${bump.v}px`;
      if (!hold) return;
      const t = c.now - hold.t0, g = gearAt(t);
      if (g !== hold.g) { hold.g = g; paintGear(g, true); setText(ht, L(`×${GEARS[g]} per step`, `每步 ×${GEARS[g]}`)); }
      const next = g < 2 ? SHIFT[g] : null, prevS = g ? SHIFT[g - 1] : 0;
      rings[hold.d > 0 ? 1 : 0].setAttribute('stroke-dasharray', `${next ? C * clamp((t - prevS) / (next - prevS)) : C} ${C}`);
      if (t >= DELAY && c.now >= hold.next) {
        if (!step(hold.d, g)) { release(); return; }
        hold.next = c.now + RATE[g];
      }
    };
    const press = d => {
      const b = d > 0 ? pl : mi;
      b.classList.add('prs');
      hold = { d, t0: c.now, next: c.now + DELAY, g: -1 };
      if (!step(d, 0)) { b.classList.remove('prs'); hold = null; }
    };
    const release = () => {
      if (!hold) return;
      [mi, pl].forEach(b => b.classList.remove('prs'));
      rings.forEach(r => r.setAttribute('stroke-dasharray', `0 ${C}`));
      hold = null; paintGear(0, false); setText(ht, L('hold to speed up', '按住加速'));
    };
    const inB = (p, b) => { const r = c.rect(b); return Math.hypot(p.x - r.cx, p.y - r.cy) < BS / 2 + 4; };
    c.h.down = p => { if (inB(p, pl)) press(1); else if (inB(p, mi)) press(-1); };
    c.h.up = release;
    c.h.idle = release;
    c.h.wheel = dy => step(dy < 0 ? 1 : -1);
    c.h.key = (k, e) => {
      const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[k];
      if (d) { if (e?.shiftKey) { const n = clamp(v + d * 10, MIN, MAX); if (n === v) resist(d > 0 ? pl : mi, d); else { v = n; show(d); } } else step(d); return true; }
      if (k === 'Home' || k === 'End') { const n = k === 'Home' ? MIN : MAX; if (n !== v) { const d = n > v ? 1 : -1; v = n; show(d); } return true; }
      return false;
    };
    document.addEventListener('langchange', () => { ht._v = null; setText(ht, L('hold to speed up', '按住加速')); });
    show(); setText(ht, L('hold to speed up', '按住加速'));

    const pc = () => c.ctr(pl), mc = () => c.ctr(mi);
    c.demo(async g => {
      v = 12; show();
      await g.wait(800);
      await g.tap(...pc()); await g.wait(300); await g.tap(...pc()); await g.wait(600);
      await g.to(...pc()); await g.down(); await g.wait(3600); await g.up(); await g.wait(900);   // ×1 → ×5 → ×25: lands on round numbers
      await g.to(...pc()); await g.down(); await g.wait(2600); await g.up(); await g.wait(900);   // reaches 250 and resists
      await g.to(...mc()); await g.down(); await g.wait(3300); await g.up(); await g.wait(800);
      await g.to(...mc()); await g.down(); await g.wait(4200); await g.up(); await g.wait(1400);  // down to 1
    });
  },
  ['Tap or hold + and −: holding shifts ×1 → ×5 → ×25. Keys: ↑ ↓ ±1, Shift ±10, Home / End', '点按或按住 + / −：按住会从 ×1 换到 ×5、×25。键盘：↑ ↓ ±1，Shift ±10，Home / End']);
}
