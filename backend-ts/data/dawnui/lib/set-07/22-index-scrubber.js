/* 07·22 Index Scrubber 索引滑条 — jump through a long A–Z list by dragging its letters.
   Problem: scrolling a long contact list to "R" is slow, and the letter strips that exist let you land
   on letters that have no entries, leaving the list where it was with no feedback.
   Mechanism: dragging along the letter strip moves the list to that section in a short spring, and a
   callout beside the finger shows the letter large, since the finger covers the strip. Letters with no
   entries are dimmed and the scrub snaps past them to the nearest section, with a small detent each
   time a new section is reached. The section header stays pinned at the top of the list as it scrolls,
   and pushes the previous one out. Keyboard: ↑ ↓ previous / next section, type a letter to jump. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const NAMES = ['Aiko Tan', 'Alex Kim', 'Ana Ruiz', 'Ben Ortiz', 'Chloe Martin', 'Chris Park', 'Dana Lee', 'Elena Rossi', 'Eli Cohen', 'Farah Aziz',
  'Hana Sato', 'Isak Berg', 'Jon Reyes', 'Julia Weber', 'Kai Müller', 'Lena Kraus', 'Leo Park', 'Mia Chen', 'Michael Ross', 'Nora Hall', 'Omar Haddad',
  'Priya Shah', 'Rosa Diaz', 'Ryo Ito', 'Sam Lee', 'Sofia Costa', 'Tom Baker', 'Uma Rao', 'Wen Li', 'Yara Nunes', 'Zoe Adams'];
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const LT = 14, LH = 100, RH = 11, HH = 9, SX = 133, SY = 13, SH = 102;

W7.css(`
.ix7 .view { position: absolute; left: 10px; right: 22px; top: ${LT}px; height: ${LH}px; overflow: hidden; border-radius: 4px; }
.ix7 .ls { position: absolute; left: 0; right: 0; top: 0; }
.ix7 .hd2 { height: ${HH}px; padding-left: 3px; font-size: 6.5px; font-weight: 700; letter-spacing: .5px; color: var(--mu); background: #161616; display: flex; align-items: center; }
.ix7 .nm { height: ${RH}px; padding-left: 3px; display: flex; align-items: center; gap: 4px; font-size: 8px; color: var(--tx); white-space: nowrap; }
.ix7 .nm b { font-weight: 600; }
.ix7 .pinh { position: absolute; left: 10px; right: 22px; top: ${LT}px; height: ${HH}px; padding-left: 3px; display: flex; align-items: center; font-size: 6.5px; font-weight: 700; letter-spacing: .5px; color: var(--hi); background: #1a1a1a; box-shadow: 0 1px 0 #2a2a2a; border-radius: 4px 4px 0 0; overflow: hidden; }
.ix7 .pinh span { display: block; }
.ix7 .st2 { position: absolute; left: ${SX}px; top: ${SY}px; width: 10px; height: ${SH}px; border-radius: 5px; transition: background .15s; }
.ix7 .st2.on { background: #222; }
.ix7 .st2 i { position: absolute; left: 0; width: 10px; height: ${SH / 26}px; display: grid; place-items: center; font-style: normal; font-size: 4.6px; font-weight: 600; color: #8a8a8a; transition: color .1s, scale .15s var(--over); }
.ix7 .st2 i.no { color: #3e3e3e; }
.ix7 .st2 i.cur { color: var(--hi); scale: 1.5; }
.ix7 .bub { position: absolute; left: ${SX - 34}px; width: 26px; height: 26px; border-radius: 13px 13px 4px 13px; display: grid; place-items: center; font-size: 14px; font-weight: 700; color: #111; background: #ececec; box-shadow: 0 4px 12px rgba(0,0,0,.5); opacity: 0; scale: .5; transform-origin: 100% 100%; pointer-events: none; transition: opacity .12s, scale .2s var(--over), top .06s; }
.ix7 .bub.on { opacity: 1; scale: 1; }
.ix7 .bub .g7s { line-height: 1; }
`);

W7.def('Index Scrubber', '索引滑条',
  'Drag the A–Z strip to jump through a contact list. A callout shows the letter under your finger, and empty letters are skipped.',
  '拖动 A–Z 索引条在通讯录中跳转。手指旁的气泡显示当前字母，没有联系人的字母会被跳过。',
  s => {
    const c = mk(s, W, H, 'ix7');
    const groups = ABC.map(l => NAMES.filter(n => n[0] === l)).map((g, i) => ({ l: ABC[i], g })).filter(x => x.g.length);
    let html = '', y = 0;
    const secY = {};
    groups.forEach(({ l, g }) => { secY[l] = y; html += `<div class="hd2">${l}</div>`; y += HH; g.forEach(n => { const [a, b] = n.split(' '); html += `<div class="nm"><b>${a}</b>${b}</div>`; y += RH; }); });
    const total = y, maxS = total - LH;
    c.html(`<div class="view"><div class="ls">${html}</div></div><div class="pinh"><span></span></div>
      <div class="st2" role="scrollbar" aria-label="Index">${ABC.map((l, i) => `<i class="${secY[l] == null ? 'no' : ''}" style="top:${i * SH / 26}px">${l}</i>`).join('')}</div>
      <div class="bub"><span class="g7s"></span></div>`);
    const ls = c.q('.ls'), pin = c.q('.pinh span'), st = c.q('.st2'), lets = c.qa('.st2 i'), bub = c.q('.bub'), bl = c.q('.bub .g7s');
    const has = ABC.filter(l => secY[l] != null);
    const sc = new W7.Spring(0, .22, 1);
    let cur = 'A', drag = false, dirty = true, byWheel = false;
    /* the nearest letter that has entries */
    const snap = i => { let best = has[0]; ABC.forEach((l, j) => { if (secY[l] != null && Math.abs(j - i) < Math.abs(ABC.indexOf(best) - i)) best = l; }); return best; };
    const goto = (l, fromDrag) => {
      if (l === cur && !fromDrag) return;
      const dir = ABC.indexOf(l) >= ABC.indexOf(cur) ? 1 : -1;
      const changed = l !== cur;
      cur = l; byWheel = false;
      sc.to(Math.min(secY[l], maxS));
      lets.forEach((e, i) => e.classList.toggle('cur', ABC[i] === l));
      if (changed) { roll(bl, l, dir); if (fromDrag && !W7.rm()) st.animate([{ translate: '0 0' }, { translate: '-1px 0' }, { translate: '0 0' }], { duration: 70 }); }   // the detent
      c.root.setAttribute('aria-label', L(`Section ${l}`, `分组 ${l}`));
      dirty = true;
    };
    const letterAt = y2 => clamp(Math.floor((y2 - SY) / (SH / 26)), 0, 25);
    c.h.down = p => {
      if (p.x < SX - 6) return;
      drag = true; st.classList.add('on'); bub.classList.add('on');
      c.h.move(p);
    };
    c.h.move = p => {
      if (!drag) return;
      const i = letterAt(p.y), l = snap(i);
      bub.style.top = clamp(p.y - 26, LT - 2, LT + LH - 26) + 'px';
      goto(l, true);
    };
    c.h.up = () => { drag = false; st.classList.remove('on'); bub.classList.remove('on'); };
    c.h.wheel = dy => { sc.to(clamp(sc.t + dy * .4, 0, maxS)); byWheel = true; dirty = true; };
    c.h.key = k => {
      const at = has.indexOf(cur);
      if (k === 'ArrowDown' || k === 'ArrowUp') { goto(has[clamp(at + (k === 'ArrowDown' ? 1 : -1), 0, has.length - 1)]); return true; }
      if (k.length === 1 && /[a-z]/i.test(k)) { goto(snap(ABC.indexOf(k.toUpperCase()))); return true; }
      return false;
    };
    c.frame = dt => {
      const moving = !sc.rest;
      sc.step(dt);
      if (!moving && !dirty) return;
      dirty = false;
      const v = sc.v;
      ls.style.translate = `0 ${-v}px`;
      // pinned header: the current section's letter; the next header pushes it up as it arrives
      let sec = groups[0];
      groups.forEach(g => { if (secY[g.l] <= v + .5) sec = g; });
      const nx = groups[groups.indexOf(sec) + 1];
      const push = nx ? Math.min(0, secY[nx.l] - v - HH) : 0;
      if (pin.textContent !== sec.l) pin.textContent = sec.l;
      pin.style.translate = `0 ${push}px`;
      if (byWheel) { lets.forEach((e, i) => e.classList.toggle('cur', ABC[i] === sec.l)); cur = sec.l; }   // free scrolling: the strip follows the list
    };
    goto('A');
    setText(bl, 'A');

    const ly = l => SY + (ABC.indexOf(l) + .5) * SH / 26;
    c.demo(async g => {
      sc.to(0); dirty = true;
      await g.wait(800);
      await g.to(SX + 5, ly('B')); await g.down();
      await g.path(u => [SX + 5, ly('B') + (ly('R') - ly('B')) * W7.EASE.io(u)], 1300);
      await g.wait(500);
      await g.path(u => [SX + 5, ly('R') + (ly('G') - ly('R')) * W7.EASE.io(u)], 900);   // G has no one: snaps to F or H
      await g.wait(600);
      await g.path(u => [SX + 5, ly('G') + (ly('X') - ly('G')) * u], 800);
      await g.wait(500); await g.up(); await g.wait(1000);
      await g.to(70, 60); await g.wait(300);
      for (let i = 0; i < 4; i++) { c.h.wheel(-60); await g.wait(260); }
      await g.wait(800);
      await g.to(SX + 5, ly('M')); await g.down(); await g.wait(500); await g.up(); await g.wait(1200);
    });
  },
  ['Drag down the letter strip on the right; the list follows. Empty letters are skipped. Keys: ↑ ↓ section, type a letter', '沿右侧字母条拖动，列表跟随跳转，空字母会被跳过。键盘：↑ ↓ 切换分组，输入字母跳转']);
}
