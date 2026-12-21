/* 07·36 Snooze Picker 稍后提醒 — one drag along a ruler of times that mean something.
   Problem: "remind me later" either offers four fixed choices or opens a calendar and a time picker
   for what should be a flick.
   Mechanism: a single ruler from now to a week ahead, divided into Today, Tomorrow, This week and Next
   week. Each part gets room by how often people pick it, not by its length in hours, so the next few
   hours are wide and next week is narrow. The step follows the part (15 min today, 30 min tomorrow,
   hours after that), and the thumb is drawn to the times people actually choose: in an hour, this
   evening, tomorrow morning, Saturday, Monday. Nights are shaded on the ruler and named in the readout,
   so 02:00 is never picked by accident. Letting go snoozes; the reminder folds into the ruler and an
   Undo stays. The clock is fixed at Tuesday 14:20 for the demo.
   Keyboard: ← → step, ↑ ↓ next / previous suggestion, Enter snoozes, Z undoes. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const NOW = 14 * 60 + 20, DAY0 = 2;                         // Tuesday 14:20, minutes since Tuesday 00:00
const BX = 10, BW = 130, TY = 66;
/* parts of the ruler: [from h, to h, from x, to x, step min, curve] */
const PARTS = [[0, 9 + 40 / 60, 0, .36, 15, .5], [9 + 40 / 60, 33 + 40 / 60, .36, .6, 30, 1], [33 + 40 / 60, 129 + 40 / 60, .6, .84, 60, 1], [129 + 40 / 60, 168, .84, 1, 60, 1]];
const PART_N = [['Today', '今天'], ['Tomorrow', '明天'], ['This week', '本周'], ['Next wk', '下周']];
const SUG = [{ h: 1, en: '1 h', zh: '1h' }, { h: 18 - 14 - 20 / 60, en: '18:00', zh: '18:00' }, { h: 18 + 40 / 60, en: '9:00', zh: '9:00' }, { h: 90 + 40 / 60, en: 'Sat', zh: '周六' }, { h: 138 + 40 / 60, en: 'Mon', zh: '周一' }];
const DAYS = [['Sun', '周日'], ['Mon', '周一'], ['Tue', '周二'], ['Wed', '周三'], ['Thu', '周四'], ['Fri', '周五'], ['Sat', '周六']];
const xOf = h => { for (const [a, b, xa, xb, , cv] of PARTS) if (h <= b) return xa + (xb - xa) * Math.pow(clamp((h - a) / (b - a)), cv); return 1; };
const hOf = x => { for (const [a, b, xa, xb, , cv] of PARTS) if (x <= xb) return a + (b - a) * Math.pow(clamp((x - xa) / (xb - xa)), 1 / cv); return 168; };
const partOf = h => PARTS.findIndex(p => h <= p[1]);
const snapH = h => { const st = PARTS[Math.max(0, partOf(h))][4], abs = NOW + h * 60; return (Math.round(abs / st) * st - NOW) / 60; };
const night = h => { const m = ((NOW + h * 60) % 1440 + 1440) % 1440; return m >= 22 * 60 || m < 7 * 60; };
const say = h => {
  const abs = NOW + Math.round(h * 60), d = Math.floor(abs / 1440), m = abs % 1440, hh = String(Math.floor(m / 60)).padStart(2, '0'), mm = String(m % 60).padStart(2, '0');
  if (h < .125) return ['Now', '现在'];
  if (h < 1 - 1e-6) return [`In ${Math.round(h * 60)} min`, `${Math.round(h * 60)} 分钟后`];
  const day = d === 0 ? ['Today', '今天'] : d === 1 ? ['Tomorrow', '明天'] : d >= 7 ? ['Next ' + DAYS[(DAY0 + d) % 7][0], '下' + DAYS[(DAY0 + d) % 7][1]] : DAYS[(DAY0 + d) % 7];
  return [`${day[0]} ${hh}:${mm}`, `${day[1]} ${hh}:${mm}`];
};

W7.css(`
.sn7 .note { position: absolute; left: 10px; right: 10px; top: 10px; height: 30px; border-radius: 6px; background: #1f1f1f; box-shadow: inset 0 0 0 .75px #3a3a3a; transform-origin: var(--ox, 0) 100%; transition: scale .42s var(--io), opacity .3s, translate .42s var(--io); }
.sn7 .note.gone { scale: .06 .2; opacity: 0; translate: 0 26px; }
.sn7 .note .bl { position: absolute; left: 7px; top: 8px; color: var(--hi); }
.sn7 .note b { position: absolute; left: 22px; top: 6px; font-size: 8px; font-weight: 600; color: var(--hi); }
.sn7 .note small { position: absolute; left: 22px; top: 17px; font-size: 6.5px; color: var(--mu); }
.sn7 .dn2 { position: absolute; left: 10px; right: 10px; top: 16px; height: 18px; border-radius: 9px; display: flex; align-items: center; gap: 5px; padding: 0 4px 0 8px; font-size: 7px; color: var(--tx); box-shadow: inset 0 0 0 .75px #555; opacity: 0; translate: 0 4px; pointer-events: none; transition: opacity .25s .25s, translate .3s .25s var(--out); }
.sn7 .dn2.on { opacity: 1; translate: 0 0; }
.sn7 .dn2 b { font-weight: 600; color: var(--hi); }
.sn7 .dn2 u { margin-left: auto; height: 12px; padding: 0 6px; border-radius: 6px; display: grid; place-items: center; text-decoration: none; background: #ececec; color: #111; font-weight: 600; font-size: 6.5px; }
.sn7 .tr { position: absolute; left: ${BX}px; top: ${TY}px; width: ${BW}px; height: 6px; border-radius: 3px; background: #2e2e2e; overflow: hidden; }
.sn7 .tr .fl3 { position: absolute; left: 0; top: 0; bottom: 0; background: #9a9a9a; }
.sn7 .tr .nt { position: absolute; top: 0; bottom: 0; background: repeating-linear-gradient(135deg, rgba(0,0,0,.55) 0 1.2px, transparent 1.2px 2.6px); }
.sn7 .pd { position: absolute; top: ${TY - 2}px; width: 1.5px; height: 10px; margin-left: -.75px; background: #121212; }
.sn7 .sg3 { position: absolute; top: ${TY + 8}px; width: 1px; height: 3px; margin-left: -.5px; background: #8a8a8a; }
.sn7 .sgl { position: absolute; top: ${TY + 11}px; translate: -50% 0; font-size: 6px; color: var(--dim); white-space: nowrap; transition: color .15s; }
.sn7 .sgl.on { color: var(--hi); font-weight: 600; }
.sn7 .pn { position: absolute; top: ${TY + 22}px; translate: -50% 0; font-size: 5.5px; letter-spacing: .2px; color: #6a6a6a; white-space: nowrap; transition: color .15s; }
.sn7 .pn.on { color: var(--tx); }
.sn7 .th2 { position: absolute; top: ${TY + 3}px; width: 12px; height: 12px; margin: -6px; border-radius: 50%; background: var(--hi); box-shadow: 0 0 0 1.5px #121212, 0 2px 5px rgba(0,0,0,.6); display: grid; place-items: center; color: #111; transition: scale .15s; }
.sn7 .th2.drag { scale: 1.15; }
.sn7 .bb2 { position: absolute; top: ${TY - 19}px; height: 13px; padding: 0 5px; border-radius: 4px; translate: -50% 0; display: flex; align-items: center; gap: 3px; font-size: 7px; font-weight: 600; color: #111; background: #ececec; white-space: nowrap; opacity: 0; transition: opacity .15s; font-variant-numeric: tabular-nums; }
.sn7 .bb2.on { opacity: 1; }
.sn7 .bb2::after { content: ''; position: absolute; left: calc(50% + var(--dx, 0px)); bottom: -2px; width: 5px; height: 5px; margin-left: -2.5px; rotate: 45deg; background: #ececec; }
.sn7 .bb2 em { font-style: normal; font-weight: 400; color: #555; font-size: 6px; }
.sn7 .hn { position: absolute; left: 10px; top: ${TY - 16}px; font-size: 6.5px; color: var(--mu); transition: opacity .15s; }
.sn7 .hn.off { opacity: 0; }
.sn7 .st7 { position: absolute; left: 10px; right: 8px; top: 106px; font-size: 6.5px; color: var(--mu); }
`);

W7.def('Snooze Picker', '稍后提醒',
  'Snooze with one drag along a ruler from now to next week. The near hours get the most room, the thumb is drawn to sensible times, and nights are shaded.',
  '沿着从现在到下周的标尺拖一下即可稍后提醒。临近的几个小时占据更多空间，滑块会吸附到常用时间，夜间时段以阴影标出。',
  s => {
    const c = mk(s, W, H, 'sn7');
    const nights = [];
    for (let d = 0; d < 8; d++) { const a = d * 24 + 22 - 14 - 20 / 60, b = a + 9; if (b > 0 && a < 168) nights.push([Math.max(0, a), Math.min(168, b)]); }
    c.html(`<div class="note"><span class="bl">${icon('bell', 10)}</span><b>${T('Reply to Mira', '回复 Mira')}</b><small>${T('about the review · due today', '关于评审 · 今天到期')}</small></div>
      <div class="dn2" role="status">${icon('bell', 7)}<span class="g7s"></span><u role="button" class="g7s"></u></div>
      <span class="hn g7s"></span>
      <div class="tr"><i class="fl3"></i>${nights.map(([a, b]) => `<i class="nt" style="left:${xOf(a) * 100}%;width:${(xOf(b) - xOf(a)) * 100}%"></i>`).join('')}</div>
      ${PARTS.slice(1).map(p => `<i class="pd" style="left:${BX + p[2] * BW}px"></i>`).join('')}
      ${SUG.map(g => `<i class="sg3" style="left:${BX + xOf(g.h) * BW}px"></i><span class="sgl" style="left:${BX + xOf(g.h) * BW}px">${T(g.en, g.zh)}</span>`).join('')}
      ${PARTS.map((p, i) => `<span class="pn" style="left:${BX + (p[2] + p[3]) / 2 * BW}px">${T(...PART_N[i])}</span>`).join('')}
      <span class="bb2"><span class="g7s"></span><em class="g7s"></em></span><span class="th2">${icon('bell', 6, { sw: 2.6 })}</span>
      <span class="st7 g7s"></span>`);
    const rm = c.q('.note'), dn = c.q('.dn2'), dnT = c.q('.dn2 > .g7s'), dnU = c.q('.dn2 u'), hn = c.q('.hn'), fl = c.q('.fl3'), th = c.q('.th2'), bb = c.q('.bb2'), bbT = c.q('.bb2 > .g7s'), bbN = c.q('.bb2 em'), sgl = c.qa('.sgl'), pns = c.qa('.pn'), st = c.q('.st7');
    const sx = new W7.Spring(0, .22, .82);
    let h = 0, drag = false, done = null, shownTxt = '';
    const paintRead = () => {
      const [en, zh] = say(h), txt = L(en, zh);
      if (txt !== shownTxt) { shownTxt = txt; setText(bbT, txt); }
      setText(bbN, night(h) && h > 0 ? L('· night', '· 夜间') : '');
      const si = SUG.findIndex(g => Math.abs(g.h - h) < 1e-6);
      sgl.forEach((e, i) => e.classList.toggle('on', i === si));
      pns.forEach((e, i) => e.classList.toggle('on', h > 0 && i === partOf(h)));
    };
    const setH = (nh, magnet = true) => {
      nh = clamp(nh, 0, 168);
      if (magnet) { const x = xOf(nh) * BW; const g = SUG.find(s2 => Math.abs(xOf(s2.h) * BW - x) < 3); nh = g ? g.h : snapH(nh); }
      h = clamp(nh, 0, 168);
      sx.to(xOf(h) * BW);
      paintRead();
      c.root.setAttribute('aria-label', L(`Snooze until ${say(h)[0]}`, `稍后提醒：${say(h)[1]}`));
    };
    const commit = () => {
      if (h < .25 - 1e-6) { setH(0, false); return; }
      done = h;
      rm.style.setProperty('--ox', `${BX + xOf(h) * BW - 10}px`);
      rm.classList.add('gone');
      setText(dnT, L(`Snoozed until <b>${say(h)[0]}</b>`, `已推迟到 <b>${say(h)[1]}</b>`));
      setText(dnU, L('Undo', '撤销'));
      dn.classList.add('on');
      setText(st, L('The reminder will come back then', '到时会再次提醒'));
      setTimeout(() => { if (done != null) setH(0, false); }, 650);
    };
    const undo = () => { if (done == null) return false; const was = done; done = null; rm.classList.remove('gone'); dn.classList.remove('on'); setH(was, false); setText(st, L('Back on your list', '已回到列表')); return true; };
    c.frame = dt => {
      const m = !sx.rest; sx.step(dt);
      if (!m && !drag) return;
      const x = BX + sx.v;
      const bx = clamp(x, BX + 18, BX + BW - 18); th.style.left = x + 'px'; bb.style.left = bx + 'px'; bb.style.setProperty('--dx', x - bx + 'px'); fl.style.width = sx.v + 'px';
      bb.classList.toggle('on', drag || (h > 0 && done == null));
      hn.classList.toggle('off', h > 0 || drag);
    };
    const inR = (p, r, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
    c.h.down = p => {
      if (done != null) { if (inR(p, c.rect(dnU), 3)) undo(); return; }
      const i = sgl.findIndex(e => inR(p, c.rect(e), 2));
      if (i >= 0 && p.y > TY + 9) { setH(SUG[i].h, false); setTimeout(commit, 420); return; }     // a suggestion: straight there
      if (p.y < TY - 10 || p.y > TY + 16) return;
      drag = true; th.classList.add('drag');
      setH(hOf(clamp((p.x - BX) / BW)));
    };
    c.h.move = p => { if (drag) setH(hOf(clamp((p.x - BX) / BW))); };
    c.h.up = () => { if (!drag) return; drag = false; th.classList.remove('drag'); commit(); };
    c.h.key = k => {
      if (k === 'z' || k === 'Z') return undo();
      if (done != null) return false;
      if (k === 'ArrowRight' || k === 'ArrowLeft') { const p = PARTS[Math.max(0, partOf(h + (k === 'ArrowRight' ? .01 : -.01)))]; setH(h + (k === 'ArrowRight' ? 1 : -1) * p[4] / 60, false); setH(snapH(h), false); return true; }
      if (k === 'ArrowUp' || k === 'ArrowDown') {
        const g = k === 'ArrowUp' ? SUG.find(s2 => s2.h > h + 1e-6) : [...SUG].reverse().find(s2 => s2.h < h - 1e-6);
        if (g) setH(g.h, false); return true;
      }
      if (k === 'Enter' || k === ' ') { commit(); return true; }
      return false;
    };
    document.addEventListener('langchange', () => { shownTxt = ''; paintRead(); setText(hn, L('Drag the bell to snooze', '拖动铃铛即可推迟')); if (done != null) { setText(dnT, L(`Snoozed until <b>${say(done)[0]}</b>`, `已推迟到 <b>${say(done)[1]}</b>`)); setText(dnU, L('Undo', '撤销')); } st._v = null; setText(st, L('Now: Tuesday 14:20', '现在：周二 14:20')); });
    setText(hn, L('Drag the bell to snooze', '拖动铃铛即可推迟')); setText(st, L('Now: Tuesday 14:20', '现在：周二 14:20'));
    paintRead(); th.style.left = BX + 'px';

    const X = hh => BX + xOf(hh) * BW;
    c.demo(async g => {
      if (done != null) { done = null; rm.classList.remove('gone'); dn.classList.remove('on'); }
      setH(0, false); setText(st, L('Now: Tuesday 14:20', '现在：周二 14:20'));
      await g.wait(900);
      await g.to(BX, TY + 3); await g.down();
      await g.drag([[X(1) + 2, TY + 3]], 600); await g.wait(500);                 // drawn to "in 1 h"
      await g.drag([[X(7.2), TY + 3]], 700); await g.wait(500);                   // 21:30 — fine steps today
      await g.drag([[X(13), TY + 3]], 600); await g.wait(700);                    // 03:20: night
      await g.drag([[X(18.67) + 2.5, TY + 3]], 600); await g.wait(800);           // tomorrow 9:00
      await g.up(); await g.wait(2000);
      await g.tap(...c.ctr(dnU)); await g.wait(1200);                             // undo
      await g.to(BX + sx.v, TY + 3); await g.down(); await g.drag([[X(90.67) - 2, TY + 3]], 900); await g.wait(700);
      await g.drag([[X(138.67) + 1, TY + 3]], 500); await g.wait(600); await g.up(); await g.wait(2200);
    });
  },
  ['Drag the bell along the ruler and let go to snooze; it snaps to common times. Tap a time to go straight there. Keys: ← →, ↑ ↓ suggestions, Enter, Z undo', '沿标尺拖动铃铛，松手即推迟，会吸附到常用时间；点时间可直接选。键盘：← →、↑ ↓ 建议、Enter、Z 撤销']);
}
