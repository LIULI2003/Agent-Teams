/* 07·03 Push Range 推挤区间 — a two-handle range whose handles push each other.
   Problem: when the handles of a range slider meet, most implementations either stop dead (you have to
   go and move the other handle) or swap identities (the handle under your finger becomes the other end).
   Mechanism: like coupled carriages on one rail, the handle you drag pushes the other once the minimum
   gap is reached, and both stop only at the end of the rail. Contact compresses both handles slightly;
   the pushed one trails on a stiff spring, so it reads as being pushed. Labels merge when they would
   collide. The product dots under the track show what the range catches. Keyboard: ← → move, Shift ×10,
   ↑ ↓ switch handle. */
{
const { mk, setText, clamp, seeded, money } = W7;
const W = 150, H = 122;
const X0 = 14, X1 = 136, TY = 64, MAX = 1000, STEP = 10, GAP = 120;
const X = v => X0 + v / MAX * (X1 - X0);
const rnd = seeded(31);
const PRICES = Array.from({ length: 46 }, () => Math.round((rnd() ** 1.6) * 980 / 10) * 10 + 10);

W7.css(`
.pr7 .head { position: absolute; left: 12px; right: 12px; top: 16px; display: flex; justify-content: space-between; align-items: baseline; }
.pr7 .head span { font-size: 9px; color: var(--dim); }
.pr7 .head b { font-size: 11px; font-weight: 600; color: var(--hi); font-variant-numeric: tabular-nums; }
.pr7 .tr { position: absolute; left: ${X0}px; width: ${X1 - X0}px; top: ${TY - .75}px; height: 1.5px; border-radius: 1px; background: #333; }
.pr7 .fl { position: absolute; top: ${TY - .75}px; height: 1.5px; background: #e8e8e8; }
.pr7 .th { position: absolute; top: ${TY}px; left: 0; width: 12px; height: 12px; margin: -6px; border-radius: 50%; background: #ececec; box-shadow: 0 0 0 2px #121212; transition: scale .18s var(--over); }
.pr7 .th.on { scale: 1.18; }
.pr7 .th.cx { scale: .8 1.08; }
.pr7 .th.on.cx { scale: .92 1.2; }
.pr7 .th.k { box-shadow: 0 0 0 2px #121212, 0 0 0 3px #8a8a8a; }
.pr7 .lb { position: absolute; top: ${TY - 22}px; left: 0; translate: -50% 0; font-size: 7.5px; color: var(--tx); white-space: nowrap; font-variant-numeric: tabular-nums; transition: opacity .15s; }
.pr7 .lb.hide { opacity: 0; }
.pr7 .dots { position: absolute; left: 0; top: ${TY + 12}px; width: 100%; height: 16px; }
.pr7 .dots i { position: absolute; width: 2.5px; height: 2.5px; border-radius: 50%; background: #3e3e3e; transition: background .2s; }
.pr7 .dots i.in { background: #cfcfcf; }
.pr7 .foot { position: absolute; left: 12px; right: 12px; bottom: 8px; display: flex; justify-content: space-between; font-size: 7.5px; color: var(--mu); }
.pr7 .foot b { color: var(--tx); font-weight: 600; font-variant-numeric: tabular-nums; }
`);

W7.def('Push Range', '推挤区间',
  'A price range whose handles push each other instead of getting stuck or swapping. Drag one into the other and both travel together.',
  '价格区间的两个滑块会互相推动，而不是卡住或交换身份：把一个推向另一个，两者一起移动。',
  s => {
    const c = mk(s, W, H, 'pr7');
    const yJ = PRICES.map(() => 2 + rnd() * 11);
    c.html(`<div class="head"><span>${T('Price', '价格')}</span><b class="g7s"></b></div>
      <div class="tr"></div><div class="fl"></div>
      <div class="dots">${PRICES.map((p, i) => `<i style="left:${X(p) - 1.25}px;top:${yJ[i]}px"></i>`).join('')}</div>
      <span class="lb a"></span><span class="lb b"></span><span class="lb m hide"></span>
      <div class="th a"></div><div class="th b"></div>
      <div class="foot"><span>${T('in range', '区间内')} <b class="g7s cnt"></b></span><span>${T('min gap', '最小间隔')} ${money(GAP)}</span></div>`);
    const th = [c.q('.th.a'), c.q('.th.b')], lb = [c.q('.lb.a'), c.q('.lb.b')], lm = c.q('.lb.m'), fl = c.q('.fl');
    const dots = c.qa('.dots i'), hd = c.q('.head b'), cnt = c.q('.cnt');
    const v = [200, 600];
    const sp = [new W7.Spring(v[0], .09, .62), new W7.Spring(v[1], .09, .62)];
    let act = -1, key = 1, off = 0, dirty = true;

    const set = (i, nv) => {
      const j = 1 - i;
      nv = clamp(Math.round(nv / STEP) * STEP, 0, MAX);
      if (i === 0) { nv = Math.min(nv, MAX - GAP); v[0] = nv; if (v[1] - v[0] < GAP) v[1] = v[0] + GAP; }
      else { nv = Math.max(nv, GAP); v[1] = nv; if (v[1] - v[0] < GAP) v[0] = v[1] - GAP; }
      sp[i].jump(v[i]);          // the handle under the finger is exact
      sp[j].to(v[j]);            // the pushed one trails a little
    };
    const text = () => {
      dirty = true;
      setText(hd, `${money(v[0])} – ${money(v[1])}${v[1] >= MAX ? '+' : ''}`);
      const n = PRICES.filter(p => p >= v[0] && p <= v[1]).length;
      if (cnt._v !== String(n)) setText(cnt, String(n));
      dots.forEach((d, i) => d.classList.toggle('in', PRICES[i] >= v[0] && PRICES[i] <= v[1]));
    };
    const draw = () => {
      const a = sp[0].v, b = sp[1].v, xa = X(a), xb = X(b);
      th[0].style.translate = `${xa}px 0`;
      th[1].style.translate = `${xb}px 0`;
      fl.style.left = xa + 'px';
      fl.style.width = Math.max(0, xb - xa) + 'px';
      const touching = v[1] - v[0] <= GAP + .1;
      th.forEach((t, i) => { t.classList.toggle('on', act === i); t.classList.toggle('cx', touching && act >= 0); t.classList.toggle('k', c.zoomed && key === i && act < 0); });
      lb[0].textContent = money(Math.round(a / STEP) * STEP);
      lb[1].textContent = money(Math.round(b / STEP) * STEP);
      const keep = (el, x) => { const w = el.offsetWidth; el.style.left = clamp(x, w / 2 + 3, W - w / 2 - 3) + 'px'; };   // labels stay inside the card
      keep(lb[0], xa);
      keep(lb[1], xb);
      const merge = xb - xa < 34;          // labels would collide: show one merged label
      lb[0].classList.toggle('hide', merge);
      lb[1].classList.toggle('hide', merge);
      lm.classList.toggle('hide', !merge);
      if (merge) { lm.textContent = `${money(v[0])}–${money(v[1])}`; keep(lm, (xa + xb) / 2); }
    };

    c.h.down = p => {
      if (Math.abs(p.y - TY) > 14) return;
      const da = Math.abs(p.x - X(v[0])), db = Math.abs(p.x - X(v[1]));
      act = da < db || (da === db && p.x < X(v[0])) ? 0 : 1;
      key = act;
      off = p.x - X(v[act]);
      if (Math.abs(off) > 9) { off = 0; set(act, (p.x - X0) / (X1 - X0) * MAX); text(); }
    };
    c.h.move = p => {
      if (act < 0) return;
      set(act, (p.x - off - X0) / (X1 - X0) * MAX);
      text();
    };
    c.h.up = () => { act = -1; dirty = true; sp.forEach((s2, i) => s2.to(v[i])); };
    c.h.key = (k, e) => {
      if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'Tab') { key = 1 - key; draw(); return true; }
      const d = { ArrowRight: 1, ArrowLeft: -1 }[k];
      if (!d) return false;
      set(key, v[key] + d * STEP * (e?.shiftKey ? 10 : 1));
      sp[key].to(v[key]);
      text();
      return true;
    };
    text();
    document.addEventListener('langchange', text);
    // redraw only while something moves or changed: nothing animates at rest
    c.frame = dt => {
      const moving = !sp[0].rest || !sp[1].rest;
      sp.forEach(s2 => s2.step(dt));
      if (moving || dirty || act >= 0) { draw(); dirty = false; }
    };

    c.demo(async g => {
      await g.wait(800);
      await g.to(X(v[1]), TY); await g.down();
      await g.drag([[X(170), TY + 1]], 1300); await g.wait(500); await g.up(); await g.wait(900);
      await g.to(X(v[0]), TY); await g.down();
      await g.drag([[X(880), TY - 1]], 1500); await g.wait(500); await g.up(); await g.wait(900);
      await g.to(X(v[0]), TY); await g.down();
      await g.drag([[X(240), TY]], 900); await g.up(); await g.wait(300);
      await g.to(X(v[1]), TY); await g.down();
      await g.drag([[X(620), TY]], 700); await g.up();
      await g.wait(1800);
    });
  },
  ['Drag either handle into the other: it pushes. Keys: ← → move, Shift ×10, ↑ ↓ switch handle', '把任一滑块推向另一个即可推动它。键盘：← → 移动，Shift ×10，↑ ↓ 切换滑块']);
}
