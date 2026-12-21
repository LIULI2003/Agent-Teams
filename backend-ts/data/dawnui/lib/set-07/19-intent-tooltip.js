/* 07·19 Intent Tooltip 意图提示 — tooltips that wait for you to mean it.
   Problem: tooltips either flash up under a pointer that is only passing by, or, with a fixed delay,
   make you wait on every single button once you are reading along a toolbar.
   Mechanism: hover intent (Brian Cherne's hoverIntent): the pointer's speed is measured, and a tip
   appears only once it has slowed below a threshold for a moment, so passing over buttons shows
   nothing. Once a tip is open the toolbar is "warm": the tip follows to neighbouring buttons at once,
   sliding rather than reappearing, until the pointer has been away for half a second. Tips are kept
   inside the bounds, with the arrow still pointing at the button. A meter shows the measured speed
   against the threshold. Keyboard focus shows tips at once; Esc dismisses. Keys: ← → , Esc. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const M = MAC ? '⌘' : 'Ctrl ';
const B = [['copy', 'Copy link to this page', '复制本页链接', M + 'L'], ['share', 'Share', '分享', ''], ['bookmark', 'Bookmark', '收藏', M + 'D'],
  ['download', 'Download', '下载', M + 'S'], ['star', 'Favourite', '标星', ''], ['trash', 'Move to trash', '移到废纸篓', M + '⌫']];
const BY = 50, BS = 18, GAP = 3, BX = (W - (B.length * BS + (B.length - 1) * GAP)) / 2;
const SLOW = 55, DWELL = .09, COOL = .5;   // px/s (logical), s, s

W7.css(`
.it7 .bar { position: absolute; left: ${BX - 3}px; top: ${BY - 3}px; width: ${B.length * BS + (B.length - 1) * GAP + 6}px; height: ${BS + 6}px; border-radius: 7px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3); }
.it7 .bt2 { position: absolute; top: ${BY}px; width: ${BS}px; height: ${BS}px; border-radius: 5px; display: grid; place-items: center; color: var(--tx); transition: background .12s; }
.it7 .bt2.hov { background: #2e2e2e; }
.it7 .bt2.k { box-shadow: 0 0 0 1px #8a8a8a; }
.it7 .tip { position: absolute; top: ${BY - 21}px; height: 15px; padding: 0 6px; border-radius: 4px; display: flex; align-items: center; gap: 5px; white-space: nowrap; background: #ececec; color: #111; font-size: 7.5px; font-weight: 500; opacity: 0; translate: 0 3px; pointer-events: none; transition: opacity .12s, translate .18s var(--out); }
.it7 .tip.on { opacity: 1; translate: 0 0; }
.it7 .tip.slide { transition: opacity .12s, translate .18s var(--out), left .2s var(--out); }
.it7 .tip kbd { font-family: inherit; font-size: 6.5px; color: #6a6a6a; }
.it7 .ar { position: absolute; top: ${BY - 6.5}px; width: 7px; height: 4px; background: #ececec; clip-path: polygon(0 0, 100% 0, 50% 100%); opacity: 0; transition: opacity .12s, left .2s var(--out); pointer-events: none; }
.it7 .ar.on { opacity: 1; }
.it7 .mt { position: absolute; left: 14px; right: 14px; top: 88px; height: 3px; border-radius: 2px; background: #262626; overflow: hidden; }
.it7 .mt i { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 2px; background: #8a8a8a; }
.it7 .mt i.slow { background: var(--hi); }
.it7 .th { position: absolute; left: ${14 + (W - 28) * .25}px; top: 85px; width: .75px; height: 9px; background: #6a6a6a; }
.it7 .ml { position: absolute; left: 14px; right: 14px; top: 96px; display: flex; justify-content: space-between; font-size: 6.5px; color: var(--mu); }
.it7 .ml b { font-weight: 500; color: var(--tx); }
.it7 .wm { position: absolute; left: 14px; top: 76px; font-size: 6.5px; color: var(--mu); display: flex; gap: 3px; align-items: center; }
.it7 .wm i { width: 4px; height: 4px; border-radius: 50%; background: #3a3a3a; transition: background .2s; }
.it7 .wm.on i { background: var(--hi); }
`);

W7.def('Intent Tooltip', '意图提示',
  'Tooltips that appear only when the pointer slows down on purpose, then follow you along the toolbar without delay. A meter shows the speed.',
  '只有当指针有意放慢时才出现的提示；出现后沿工具栏移动即时跟随，不再等待。下方的仪表显示指针速度。',
  s => {
    const c = mk(s, W, H, 'it7');
    c.html(`<i class="bar"></i>${B.map((b, i) => `<div class="bt2" role="button" aria-label="${b[1]}" style="left:${BX + i * (BS + GAP)}px">${icon(b[0], 10, { sw: 2.2 })}</div>`).join('')}
      <div class="tip" role="tooltip"><span class="g7s"></span><kbd></kbd></div><i class="ar"></i>
      <span class="wm"><i></i><span class="g7s"></span></span>
      <span class="th"></span><div class="mt"><i></i></div>
      <div class="ml"><span>${T('aiming', '瞄准')}</span><span class="g7s"></span><span>${T('passing by', '路过')}</span></div>`);
    const bts = c.qa('.bt2'), tip = c.q('.tip'), tl = c.q('.tip .g7s'), tk = c.q('.tip kbd'), ar = c.q('.ar'), mt = c.q('.mt i'), wm = c.q('.wm'), wl = c.q('.wm .g7s'), ms = c.q('.ml .g7s');
    let last = null, speed = 0, over = -1, slowSince = null, shown = -1, warmUntil = 0, kf = -1, meterDirty = true;
    const show = i => {
      tip.classList.toggle('slide', shown >= 0);   // already open: slide over instead of reappearing
      shown = i;
      setText(tl, L(B[i][1], B[i][2])); tk.textContent = B[i][3];
      const bx = BX + i * (BS + GAP) + BS / 2, tw = c.rect(tip).w || 60;
      tip.style.left = clamp(bx - tw / 2, 6, W - 6 - tw) + 'px';   // stay inside, arrow keeps pointing
      ar.style.left = bx - 3.5 + 'px';
      tip.classList.add('on'); ar.classList.add('on');
    };
    const hide = () => { if (shown < 0) return; shown = -1; warmUntil = c.now + COOL; tip.classList.remove('on', 'slide'); ar.classList.remove('on'); };
    const btAt = p => (p.y >= BY - 2 && p.y <= BY + BS + 2 ? bts.findIndex((_, i) => p.x >= BX + i * (BS + GAP) - 1.5 && p.x <= BX + i * (BS + GAP) + BS + 1.5) : -1);
    c.h.hover = p => {
      const t = performance.now() / 1000;   // wall clock: pointer events are not tied to frames
      if (last) { const dt = Math.max(t - last.t, 1 / 240), v = Math.hypot(p.x - last.x, p.y - last.y) / dt; speed = speed * .55 + v * .45; }
      last = { x: p.x, y: p.y, t };
      const b = btAt(p);
      if (b !== over) { bts.forEach((e, i) => e.classList.toggle('hov', i === b)); over = b; slowSince = null; }
      if (b >= 0 && (shown >= 0 || c.now < warmUntil)) show(b);     // warm: follow at once
      if (b < 0) hide();
      meterDirty = true;
    };
    c.h.move = c.h.hover;
    c.h.down = p => { c.h.hover(p); hide(); warmUntil = 0; };   // a click dismisses, like native tooltips
    c.h.leave = () => { over = -1; bts.forEach(e => e.classList.remove('hov')); hide(); last = null; };
    c.h.key = k => {
      if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'Tab') {
        const n = B.length, d = k === 'ArrowLeft' ? -1 : 1;
        kf = kf < 0 ? (d > 0 ? 0 : n - 1) : (kf + d + n) % n;
        bts.forEach((e, i) => e.classList.toggle('k', i === kf)); show(kf); return true;
      }
      if (k === 'Escape' && shown >= 0) { hide(); return true; }
      return false;
    };
    c.frame = dt => {
      if (last && performance.now() / 1000 - last.t > .05) { speed *= Math.pow(.02, dt); meterDirty = true; if (speed < 1) speed = 0; }   // no events: the pointer has stopped
      if (over >= 0 && shown !== over) {
        if (speed < SLOW) { slowSince ??= c.now; if (c.now - slowSince >= DWELL) show(over); }
        else slowSince = null;
      }
      const warm = shown >= 0 || c.now < warmUntil;
      if (wm._w !== warm) { wm._w = warm; wm.classList.toggle('on', warm); setText(wl, warm ? L('warm: tips follow at once', '已预热：提示即时跟随') : L('cold: waiting for intent', '未预热：等待意图')); }
      if (!meterDirty) return;
      meterDirty = speed > 0;
      mt.style.width = clamp(speed / (SLOW * 4)) * 100 + '%';
      mt.classList.toggle('slow', speed < SLOW);
      const tx = `${Math.round(speed)} px/s`;
      if (ms._v !== tx) ms._v = tx, ms.textContent = tx;
    };
    document.addEventListener('langchange', () => { wm._w = null; if (shown >= 0) show(shown); });

    const bc = i => [BX + i * (BS + GAP) + BS / 2, BY + BS / 2];
    c.demo(async g => {
      hide(); warmUntil = 0;
      await g.wait(700);
      await g.to(4, BY + 9, 400);
      await g.to(146, BY + 10, 650); await g.wait(300);          // passing by: nothing
      await g.to(...bc(2), 700); await g.wait(1000);              // slow down on Bookmark: tip
      await g.to(...bc(3), 260); await g.wait(600);               // warm: follows at once
      await g.to(...bc(4), 260); await g.wait(500);
      await g.to(...bc(5), 260); await g.wait(900);               // long label kept inside, arrow on the button
      await g.to(...bc(0), 700); await g.wait(1200);
      await g.to(75, 108, 400); await g.wait(1500);              // away: cools down
    });
  },
  ['Sweep across the toolbar: no tips. Slow down on a button: its tip appears, then follows instantly. Keys: ← →, Esc', '快速划过工具栏不出提示；在按钮上放慢，提示出现并即时跟随。键盘：← →、Esc']);
}
