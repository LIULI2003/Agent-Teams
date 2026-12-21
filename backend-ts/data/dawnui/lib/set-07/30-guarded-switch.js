/* 07·30 Guarded Switch 保险开关 — a dangerous toggle behind a flip-up cover.
   Problem: settings like "make this project public" sit one click from disaster, and confirmation
   dialogs are clicked through without being read.
   Mechanism: the switch sits under a guard, like the covers over aircraft and machine switches. The
   first action lifts the guard (it swings up on its hinge); only then can the switch be flipped. The
   guard closes itself after four seconds, with a countdown traced around its edge, and it closes over
   whichever state the switch is in. The consequence is spelled out beside the switch before you flip
   it. A click on the closed guard only lifts it, so nothing underneath can be flipped by accident.
   Keyboard: Space lifts the guard, Space again flips, Esc closes the guard. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const GX = 88, GY = 40, GW = 44, GH = 26, OPEN = 4;

W7.css(`
.gs7 .lb { position: absolute; left: 12px; top: 14px; font-size: 8px; font-weight: 600; color: var(--hi); }
.gs7 .sub { position: absolute; left: 12px; top: 25px; font-size: 6.5px; color: var(--mu); }
.gs7 .base { position: absolute; left: ${GX - 3}px; top: ${GY - 3}px; width: ${GW + 6}px; height: ${GH + 6}px; border-radius: 7px; background: repeating-linear-gradient(135deg, #1e1e1e 0 3px, #2a2a2a 3px 6px); box-shadow: inset 0 0 0 .75px #3a3a3a; }
.gs7 .sw4 { position: absolute; left: ${GX + 8}px; top: ${GY + 6}px; width: 28px; height: 14px; border-radius: 7px; background: #333; transition: background .25s; }
.gs7 .sw4.on { background: #ececec; }
.gs7 .sw4 i { position: absolute; left: 2px; top: 2px; width: 10px; height: 10px; border-radius: 50%; background: #8a8a8a; transition: left .28s var(--over), background .25s; }
.gs7 .sw4.on i { left: 16px; background: #121212; }
.gs7 .gd { position: absolute; left: ${GX}px; top: ${GY}px; width: ${GW}px; height: ${GH}px; border-radius: 5px; transform-origin: 50% 0; transform: perspective(120px) rotateX(0deg); background: rgba(236,236,236,.10); box-shadow: inset 0 0 0 1px rgba(250,250,250,.55), 0 2px 6px rgba(0,0,0,.4); backdrop-filter: blur(.6px); transition: transform .42s var(--over), background .3s; }
.gs7 .gd.up { transform: perspective(120px) rotateX(-128deg); background: rgba(236,236,236,.05); }
.gs7 .gd b { position: absolute; left: 0; right: 0; bottom: 3px; text-align: center; font-size: 5.5px; letter-spacing: .8px; color: rgba(250,250,250,.7); font-weight: 600; text-transform: uppercase; }
.gs7 .gd svg { position: absolute; inset: -1px; overflow: visible; }
.gs7 .gd rect { fill: none; stroke: var(--hi); stroke-width: 1.2; }
.gs7 .hinge { position: absolute; left: ${GX + 4}px; top: ${GY - 2}px; width: ${GW - 8}px; height: 3px; border-radius: 2px; background: #6a6a6a; }
.gs7 .cq { position: absolute; left: 12px; right: ${W - GX + 8}px; top: 42px; font-size: 7px; line-height: 9.5px; color: var(--dim); }
.gs7 .cq b { color: var(--hi); font-weight: 600; }
.gs7 .cq, .gs7 .cq * { white-space: normal; }
.gs7 .gd b { transition: opacity .15s; }
.gs7 .gd.up b { opacity: 0; }
.gs7 .st3 { position: absolute; left: 12px; right: 10px; top: 86px; height: 14px; display: flex; align-items: center; gap: 5px; font-size: 7px; color: var(--tx); }
.gs7 .st3 i { width: 6px; height: 6px; border-radius: 50%; box-shadow: inset 0 0 0 1.2px #8a8a8a; transition: background .25s, box-shadow .25s; }
.gs7 .st3.pub i { background: var(--hi); box-shadow: none; }
.gs7 .hint3 { position: absolute; left: 12px; right: 10px; top: 102px; font-size: 6.5px; color: #5a5a5a; }
`);

W7.def('Guarded Switch', '保险开关',
  'A dangerous toggle under a flip-up guard: lift the guard, then flip. The guard closes itself after a few seconds, over whatever you chose.',
  '危险开关上加了一个翻盖：先掀开翻盖，再拨动开关。翻盖几秒后会自动合上，盖住你选择的状态。',
  s => {
    const c = mk(s, W, H, 'gs7');
    c.html(`<span class="lb">${T('Public access', '公开访问')}</span><span class="sub">${T('Project “Atlas”', '项目“Atlas”')}</span>
      <i class="base"></i><div class="sw4" role="switch"><i></i></div><i class="hinge"></i>
      <div class="gd" role="button"><b>${T('Lift', '掀开')}</b><svg width="${GW + 2}" height="${GH + 2}"><rect x="1" y="1" rx="5" width="${GW}" height="${GH}" pathLength="1" stroke-dasharray="0 1"/></svg></div>
      <div class="cq g7s"></div><div class="st3"><i></i><span class="g7s"></span></div><span class="hint3 g7s"></span>`);
    const gd = c.q('.gd'), sw = c.q('.sw4'), rect = c.q('.gd rect'), cq = c.q('.cq'), st = c.q('.st3'), stT = c.q('.st3 .g7s'), hint = c.q('.hint3');
    let on = false, up = false, closeAt = 0;
    const paint = () => {
      sw.classList.toggle('on', on); sw.setAttribute('aria-checked', on);
      gd.classList.toggle('up', up);
      gd.setAttribute('aria-label', up ? L('Close guard', '合上翻盖') : L('Lift guard', '掀开翻盖'));
      setText(cq, on ? L('<b>Anyone with the link</b> can see this project.', '<b>任何拿到链接的人</b>都能看到这个项目。') : L('Turning this on lets <b>anyone with the link</b> see the project.', '打开后，<b>任何拿到链接的人</b>都能看到这个项目。'));
      st.classList.toggle('pub', on);
      setText(stT, on ? L('Public', '公开') : L('Private', '私有'));
      setText(hint, up ? L('Flip now, or the guard closes', '现在拨动，否则翻盖会合上') : L('Lift the guard to change', '掀开翻盖才能更改'));
    };
    const lift = () => { up = true; closeAt = c.now + OPEN; paint(); };
    const close = () => { up = false; rect.setAttribute('stroke-dasharray', '0 1'); paint(); };
    const flip = () => { on = !on; closeAt = c.now + 1.6; paint(); };   // after a flip the guard closes sooner
    c.frame = () => {
      if (!up) return;
      const left = closeAt - c.now;
      rect.setAttribute('stroke-dasharray', `${clamp(left / OPEN)} 1`);   // the countdown traced around the guard
      if (left <= 0) close();
    };
    const inR = (p, x, y, w, h, pad = 3) => p.x >= x - pad && p.x <= x + w + pad && p.y >= y - pad && p.y <= y + h + pad;
    c.h.up = p => {
      if (up) {
        if (inR(p, GX + 8, GY + 6, 28, 14)) flip();
        else if (inR(p, GX, GY - 30, GW, 30, 2)) close();     // the lifted cover itself
        return;
      }
      if (inR(p, GX, GY, GW, GH)) lift();          // the closed cover takes the click: nothing underneath can flip
    };
    c.h.key = k => {
      if (k === ' ' || k === 'Enter') { if (up) flip(); else lift(); return true; }
      if (k === 'Escape' && up) { close(); return true; }
      return false;
    };
    document.addEventListener('langchange', paint);
    paint();

    c.demo(async g => {
      on = false; close();
      await g.wait(900);
      await g.tap(GX + GW / 2, GY + GH - 4); await g.wait(700);       // lift
      await g.tap(GX + 22, GY + 13); await g.wait(2400);              // flip on; the guard closes over it
      await g.wait(800);
      await g.tap(GX + GW / 2, GY + GH - 4); await g.wait(1000);      // lift again
      await g.to(40, 104); await g.wait(4200);                         // walk away: it closes by itself
      await g.tap(GX + GW / 2, GY + GH - 4); await g.wait(600);
      await g.tap(GX + 22, GY + 13); await g.wait(2600);              // back to private
    });
  },
  ['Click the guard to lift it, then flip the switch. It closes by itself after 4 s. Keys: Space lift / flip, Esc close', '点击翻盖掀开，再拨动开关；4 秒后翻盖自动合上。键盘：空格 掀开 / 拨动，Esc 合上']);
}
