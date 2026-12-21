/* 07·35 Spotlight Hint 聚光提示 — an onboarding tour that points with light, not with a box on top.
   Problem: onboarding tips sit on top of the very control they explain, and you have to dismiss the tip
   before you can try the thing.
   Mechanism: the screen dims except for an iris around one control. Between steps the iris closes as
   it travels and opens again on arrival, changing shape to fit: a rounded field, a pill-shaped switch,
   a square tab, a round avatar. The tip sits beside the iris on whichever side has room. The control
   inside the iris stays live: using it is how you move on. A click on the dimmed part makes the iris
   pulse toward what it is showing. Keyboard: → or Enter next, ← back, Esc ends, R replays. */
{
const { mk, setText, clamp, lerp } = W7;
const W = 150, H = 122, TW = 86;
const STEPS = [
  { sel: '.sf', pad: 3, r: 'pill', en: 'Search anything here. Try ⌘K from anywhere.', zh: '在这里搜索一切，随时可按 ⌘K。' },
  { sel: '.fs', pad: 3, r: 'pill', en: 'Focus mode mutes alerts. Flip it to try.', zh: '专注模式会静音提醒，拨一下试试。' },
  { sel: '.tab2:nth-child(2)', pad: 2, r: 5, en: 'Starred items live in this tab.', zh: '加星的内容都在这个标签页。' },
  { sel: '.av2', pad: 3, r: 'round', en: 'Your account and settings.', zh: '你的账户和设置在这里。' },
];

W7.css(`
.sp7 .sf { position: absolute; left: 10px; top: 10px; width: 94px; height: 15px; border-radius: 8px; display: flex; align-items: center; gap: 4px; padding: 0 5px; background: #222; box-shadow: inset 0 0 0 .75px #444; color: var(--mu); font-size: 7px; }
.sp7 .sf kbd { margin-left: auto; font: inherit; font-size: 6px; padding: 0 2px; border-radius: 2px; box-shadow: inset 0 0 0 .75px #555; }
.sp7 .sf.foc { box-shadow: inset 0 0 0 1px #bdbdbd; color: var(--tx); }
.sp7 .sf .cr2 { width: .75px; height: 8px; background: var(--hi); opacity: 0; }
.sp7 .sf.foc .cr2 { animation: sp7c 1s steps(1) infinite; }
@keyframes sp7c { 0% { opacity: 1; } 50% { opacity: 0; } }
.sp7 .av2 { position: absolute; left: 123px; top: 9px; width: 17px; height: 17px; border-radius: 50%; background: radial-gradient(circle at 50% 38%, #9a9a9a 0 21%, transparent 22%), radial-gradient(circle at 50% 100%, #9a9a9a 0 40%, #333 41%); box-shadow: inset 0 0 0 .75px #555; transition: scale .25s var(--over); }
.sp7 .av2.hit { scale: 1.15; }
.sp7 .rw { position: absolute; left: 10px; right: 10px; top: 33px; height: 20px; border-radius: 5px; background: #1c1c1c; box-shadow: inset 0 0 0 .75px #2e2e2e; }
.sp7 .rw > span.g7s { position: absolute; left: 7px; top: 6px; font-size: 7px; color: var(--tx); }
.sp7 .fs { position: absolute; right: 6px; top: 4.5px; width: 21px; height: 11px; border-radius: 6px; background: #3a3a3a; transition: background .25s; }
.sp7 .fs i { position: absolute; left: 1.5px; top: 1.5px; width: 8px; height: 8px; border-radius: 50%; background: #9a9a9a; transition: left .26s var(--over), background .25s; }
.sp7 .fs.on { background: #ececec; }
.sp7 .fs.on i { left: 11.5px; background: #121212; }
.sp7 .skel { position: absolute; left: 12px; height: 3px; border-radius: 2px; background: #262626; }
.sp7 .tb2 { position: absolute; left: 10px; right: 10px; top: 100px; height: 15px; display: flex; gap: 3px; }
.sp7 .tab2 { flex: 1; border-radius: 4px; display: grid; place-items: center; color: #6a6a6a; transition: color .2s, background .2s; }
.sp7 .tab2.on { color: var(--hi); background: #262626; }
.sp7 svg.ov { position: absolute; left: 0; top: 0; z-index: 8; pointer-events: none; transition: opacity .35s; }
.sp7 svg.ov.off { opacity: 0; }
.sp7 .ov path.dk { fill: rgba(6,6,6,.74); fill-rule: evenodd; }
.sp7 .ov path.rn { fill: none; stroke: rgba(250,250,250,.85); stroke-width: .9; }
.sp7 .tip { position: absolute; z-index: 9; width: ${TW}px; padding: 5px 6px 4px; border-radius: 6px; background: #ececec; color: #111; box-shadow: 0 6px 16px rgba(0,0,0,.6); transition: left .5s var(--io), top .5s var(--io), opacity .25s; }
.sp7 .tip.off { opacity: 0; pointer-events: none; }
.sp7 .tip::before { content: ''; position: absolute; left: var(--ax, 20px); width: 6px; height: 6px; margin-left: -3px; background: #ececec; rotate: 45deg; transition: left .5s var(--io); }
.sp7 .tip.below::before { top: -2.5px; }
.sp7 .tip.above::before { bottom: -2.5px; }
.sp7 .tip p { margin: 0; font-size: 6.8px; line-height: 9px; }
.sp7 .tip p .g7-r { white-space: normal; }
.sp7 .tip div { display: flex; align-items: center; gap: 4px; margin-top: 4px; font-size: 6px; color: #555; }
.sp7 .tip div u { text-decoration: none; }
.sp7 .tip div b { margin-left: auto; height: 11px; padding: 0 5px; border-radius: 3px; display: grid; place-items: center; background: #111; color: #fafafa; font-weight: 600; font-size: 6.5px; }
.sp7 .tip div em { font-style: normal; color: #555; }
.sp7 .replay { position: absolute; left: 10px; top: 80px; height: 12px; padding: 0 6px; border-radius: 6px; display: flex; align-items: center; gap: 3px; font-size: 6.5px; color: var(--tx); box-shadow: inset 0 0 0 .75px #555; opacity: 0; transition: opacity .3s; }
.sp7 .replay.on { opacity: 1; }
`);

W7.def('Spotlight Hint', '聚光提示',
  'An onboarding tour that dims everything but one control. The iris closes as it travels and reopens in the shape of the next control, which stays usable.',
  '新手引导时，除一个控件外全部变暗。光圈移动时先收拢，到达后按下一个控件的形状重新张开，被照亮的控件仍可直接使用。',
  s => {
    const c = mk(s, W, H, 'sp7');
    c.html(`<div class="sf">${icon('search', 8)}<span class="g7s ph2"></span><i class="cr2"></i><kbd>⌘K</kbd></div><i class="av2" role="button"></i>
      <div class="rw"><span class="g7s"></span><span class="fs" role="switch"><i></i></span></div>
      <i class="skel" style="top:60px;width:110px"></i><i class="skel" style="top:67px;width:86px"></i><i class="skel" style="top:74px;width:98px"></i>
      <div class="tb2">${['home', 'star', 'bell'].map((n, i) => `<span class="tab2${i ? '' : ' on'}" role="tab">${icon(n, 8)}</span>`).join('')}</div>
      <span class="replay" role="button">${icon('play', 6, { sw: 3 })}<span class="g7s"></span></span>
      <svg class="ov" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><path class="dk"/><path class="rn"/></svg>
      <div class="tip below" role="dialog"><p class="g7s"></p><div><em></em><u class="g7s"></u><b class="g7s"></b></div></div>`);
    const sf = c.q('.sf'), av = c.q('.av2'), fs = c.q('.fs'), tabs = c.qa('.tab2'), ov = c.q('.ov'), dk = c.q('.ov .dk'), rn = c.q('.ov .rn'), tip = c.q('.tip'), tp = c.q('.tip p'), tn = c.q('.tip em'), tsk = c.q('.tip u'), tnx = c.q('.tip b'), rp = c.q('.replay');
    let step = 0, active = true, tw = null, cur = null, pulse = -1, adv = null;
    const shape = i => {
      const S = STEPS[i], r = c.rect(c.q(S.sel)), w = r.w + 2 * S.pad, h = r.h + 2 * S.pad;
      const rad = S.r === 'pill' ? h / 2 : S.r === 'round' ? Math.max(w, h) / 2 : S.r;
      return S.r === 'round' ? { cx: r.cx, cy: r.cy, w: Math.max(w, h), h: Math.max(w, h), r: rad } : { cx: r.cx, cy: r.cy, w, h, r: rad };
    };
    const rr = (x, y, w, h, r) => { r = Math.min(r, w / 2, h / 2); return `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`; };
    const draw = g => {
      const k = 1 + (pulse >= 0 ? .18 * Math.sin(clamp((c.now - pulse) / .45) * Math.PI) : 0), w = g.w * k, h = g.h * k;
      const hole = rr(g.cx - w / 2, g.cy - h / 2, w, h, g.r * k);
      dk.setAttribute('d', `M-2 -2H${W + 2}V${H + 2}H-2Z` + hole);
      rn.setAttribute('d', hole);
    };
    const placeTip = i => {
      const g = shape(i), th = c.rect(tip).h || 40, below = g.cy + g.h / 2 + 6 + th <= H - 3;
      const left = clamp(g.cx - TW / 2, 5, W - 5 - TW), top = below ? g.cy + g.h / 2 + 6 : g.cy - g.h / 2 - 6 - th;
      tip.style.left = left + 'px'; tip.style.top = top + 'px';
      tip.style.setProperty('--ax', clamp(g.cx - left, 8, TW - 8) + 'px');
      tip.classList.toggle('below', below); tip.classList.toggle('above', !below);
    };
    const paintTip = () => {
      const S = STEPS[step];
      setText(tp, L(S.en, S.zh));
      tn.textContent = `${step + 1}/${STEPS.length}`;
      setText(tsk, L('Skip', '跳过'));
      setText(tnx, step === STEPS.length - 1 ? L('Done', '完成') : L('Next', '下一步'));
      setText(rp.querySelector('.g7s'), L('Replay tour', '重看引导'));
    };
    const go = i => {
      clearTimeout(adv); adv = null;
      if (i >= STEPS.length) { end(); return; }
      i = clamp(i, 0, STEPS.length - 1);
      const from = cur || shape(i), to = shape(i);
      tw = { from, to, t0: c.now, dur: W7.rm() ? .01 : .6 };
      step = i; paintTip(); placeTip(i);
    };
    const start = () => { active = true; cur = null; ov.classList.remove('off'); tip.classList.remove('off'); rp.classList.remove('on'); go(0); };
    const end = () => { active = false; tw = null; ov.classList.add('off'); tip.classList.add('off'); rp.classList.add('on'); };
    c.frame = () => {
      if (!active) return;
      if (tw) {
        const u = clamp((c.now - tw.t0) / tw.dur), e = W7.EASE.io ? W7.EASE.io(u) : u * u * (3 - 2 * u), a = tw.from, b = tw.to;
        const iris = 1 - .55 * Math.sin(u * Math.PI);          // the iris closes while it travels
        cur = { cx: lerp(a.cx, b.cx, e), cy: lerp(a.cy, b.cy, e), w: lerp(a.w, b.w, e) * iris, h: lerp(a.h, b.h, e) * iris, r: lerp(a.r, b.r, e) * iris };
        if (u >= 1) { cur = { ...b }; tw = null; }
        draw(cur);
      } else if (pulse >= 0) { draw(cur); if (c.now - pulse > .45) pulse = -1; }
    };
    const inR = (p, r, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
    const use = el => {              // the controls work, lit or not
      if (el === fs) fs.classList.toggle('on');
      if (el === sf) { sf.classList.add('foc'); setTimeout(() => sf.classList.remove('foc'), 1400); }
      if (el === av) { av.classList.add('hit'); setTimeout(() => av.classList.remove('hit'), 250); }
      if (el?.classList?.contains('tab2')) tabs.forEach(t => t.classList.toggle('on', t === el));
    };
    const ctrlAt = p => [sf, fs, av, ...tabs].find(e => inR(p, c.rect(e), 1));
    c.h.down = p => {
      if (!active) {
        if (rp.classList.contains('on') && inR(p, c.rect(rp), 2)) { start(); return; }
        use(ctrlAt(p)); return;
      }
      if (inR(p, c.rect(tip))) {
        if (inR(p, c.rect(tnx), 3)) go(step + 1);
        else if (inR(p, c.rect(tsk), 3)) end();
        return;
      }
      const lit = c.q(STEPS[step].sel), el = ctrlAt(p);
      if (el && el === lit) { use(el); clearTimeout(adv); adv = setTimeout(() => active && go(step + 1), W7.rm() ? 200 : 650); return; }   // using it is how you move on
      pulse = c.now;                                                       // a click in the dark: the iris points
    };
    c.h.key = k => {
      if (!active) { if (k === 'r' || k === 'R' || k === 'Enter') { start(); return true; } return false; }
      if (k === 'ArrowRight' || k === 'Enter' || k === ' ') { go(step + 1); return true; }
      if (k === 'ArrowLeft') { go(step - 1); return true; }
      if (k === 'Escape') { end(); return true; }
      return false;
    };
    document.addEventListener('langchange', () => {
      setText(c.q('.ph2'), L('Search', '搜索')); setText(c.q('.rw > .g7s'), L('Focus mode', '专注模式'));
      paintTip(); if (active) requestAnimationFrame(() => placeTip(step));
    });
    setText(c.q('.ph2'), L('Search', '搜索')); setText(c.q('.rw > .g7s'), L('Focus mode', '专注模式'));
    requestAnimationFrame(() => start());

    c.demo(async g => {
      fs.classList.remove('on'); tabs.forEach((t, i) => t.classList.toggle('on', !i)); start();
      await g.wait(1500);
      await g.tap(...c.ctr(tnx)); await g.wait(1300);                  // Next
      await g.tap(60, 84); await g.wait(900);                           // a click in the dark: the iris points
      await g.tap(...c.ctr(fs)); await g.wait(1600);                    // use the lit switch to move on
      await g.tap(...c.ctr(tabs[1])); await g.wait(1600);
      await g.wait(600); await g.tap(...c.ctr(tnx)); await g.wait(1400);
      await g.tap(...c.ctr(rp)); await g.wait(800);                     // replay
      await g.tap(...c.ctr(tsk)); await g.wait(1200);
    });
  },
  ['Follow the tour: Next, or use the lit control to move on. Click the dark area to see the iris point. Keys: → ← , Esc ends, R replays', '跟着引导走：点“下一步”，或直接使用被照亮的控件。点暗处光圈会指引。键盘：→ ←，Esc 结束，R 重看']);
}
