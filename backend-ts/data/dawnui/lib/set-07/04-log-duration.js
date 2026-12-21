/* 07·04 Log Duration 对数时长 — one slider from 1 minute to 30 days.
   Problem: on a linear 1 min – 30 day slider, everything under a day lives in the first 3 % of the track.
   Mechanism: the track is logarithmic, so each step right multiplies the duration (Weber–Fechner: we
   judge durations by ratio, not difference). Meaningful values (15 min, 1 h, 6 h, 1 day, 3 days, 1 week,
   30 days) are magnetic detents: near one, the thumb is drawn in and the tick lights. Between detents the
   value rounds to a human granularity (minutes, quarter hours, hours). The readout says what it means:
   the exact expiry time. Keyboard: ← → previous / next detent, Alt+← → fine step; Home / End. */
{
const { mk, setText, clamp, lerp, smooth } = W7;
const W = 150, H = 122;
const X0 = 14, X1 = 136, TY = 66, MIN = 1, MAX = 43200, LN0 = Math.log(MIN), LN1 = Math.log(MAX);
const DET = [
  { m: 15, en: '15m', zh: '15分' }, { m: 60, en: '1h', zh: '1时' }, { m: 360, en: '6h', zh: '6时' },
  { m: 1440, en: '1d', zh: '1天' }, { m: 4320 }, { m: 10080, en: '1w', zh: '1周' }, { m: 43200, en: '30d', zh: '30天' },
];
const tOf = m => (Math.log(m) - LN0) / (LN1 - LN0);
const mOf = t => Math.exp(lerp(LN0, LN1, clamp(t)));
const X = t => X0 + t * (X1 - X0);
const nice = m => (m < 60 ? Math.round(m) : m < 1440 ? Math.round(m / 15) * 15 : m < 4320 ? Math.round(m / 60) * 60 : Math.round(m / 360) * 360);
const NOW = new Date(2026, 11, 7, 9, 0); // Mon 7 Dec 09:00, fixed so the readout is reproducible

W7.css(`
.ld7 .lb { position: absolute; left: 12px; top: 16px; font-size: 8px; color: var(--mu); }
.ld7 .big { position: absolute; left: 12px; top: 27px; font-size: 15px; font-weight: 600; letter-spacing: -.3px; color: var(--hi); }
.ld7 .at { position: absolute; right: 12px; top: 33px; font-size: 8px; color: var(--dim); font-variant-numeric: tabular-nums; }
.ld7 .tr { position: absolute; left: ${X0}px; width: ${X1 - X0}px; top: ${TY - .75}px; height: 1.5px; background: #333; }
.ld7 .fl { position: absolute; left: ${X0}px; top: ${TY - .75}px; height: 1.5px; background: #e8e8e8; }
.ld7 .tk { position: absolute; top: ${TY + 5}px; width: 0; display: grid; justify-items: center; gap: 3px; cursor: pointer; }
.ld7 .tk i { width: 1px; height: 4px; background: #4a4a4a; transition: background .15s, height .2s var(--over); }
.ld7 .tk span { font-size: 6.5px; color: #6a6a6a; white-space: nowrap; transition: color .15s; }
.ld7 .tk.on i { background: #fafafa; height: 6px; }
.ld7 .tk.on span { color: var(--hi); }
.ld7 .tk.past i { background: #8a8a8a; }
.ld7 .th { position: absolute; left: 0; top: ${TY}px; width: 12px; height: 12px; margin: -6px; border-radius: 50%; background: #ececec; box-shadow: 0 0 0 2px #121212; transition: scale .18s var(--over); }
.ld7 .th.on { scale: 1.18; }
.ld7 .th.mag { scale: .9; }
.ld7 .th.on.mag { scale: 1.05; }
.ld7 .foot { position: absolute; left: 12px; right: 12px; bottom: 8px; display: flex; justify-content: space-between; font-size: 7px; color: #6a6a6a; }
`);

W7.def('Log Duration', '对数时长',
  'One slider from a minute to a month. The scale is logarithmic so short and long durations both get room, and meaningful values click into place.',
  '一根滑块覆盖一分钟到一个月：对数刻度让短时长和长时长都有空间，常用的时长会被吸附到位。',
  s => {
    const c = mk(s, W, H, 'ld7');
    c.html(`<span class="lb">${T('Link expires in', '链接有效期')}</span><b class="big g7s"></b><span class="at g7s"></span>
      <div class="tr"></div><div class="fl"></div>
      ${DET.map((d, i) => `<div class="tk" data-i="${i}" style="left:${X(tOf(d.m))}px"><i></i><span>${d.en ? T(d.en, d.zh) : ''}</span></div>`).join('')}
      <div class="th"></div>
      <div class="foot"><span>${T('1 min', '1 分钟')}</span><span>${T('log scale', '对数刻度')}</span><span>${T('30 days', '30 天')}</span></div>`);
    const th = c.q('.th'), fl = c.q('.fl'), big = c.q('.big'), at = c.q('.at'), tks = c.qa('.tk');
    let m = 1440, drag = false, snapI = -1, dirty = true;
    const sp = new W7.Spring(tOf(m), .22, .8);

    const human = mm => {
      if (mm < 60) return L(`${mm} min`, `${mm} 分钟`);
      if (mm < 1440) { const h = Math.floor(mm / 60), r = mm % 60; return r ? L(`${h} h ${r} min`, `${h} 小时 ${r} 分`) : L(`${h} ${h > 1 ? 'hours' : 'hour'}`, `${h} 小时`); }
      const d = Math.floor(mm / 1440), h = Math.round(mm % 1440 / 60);
      if (mm === 10080) return L('1 week', '1 周');
      return h ? L(`${d} d ${h} h`, `${d} 天 ${h} 小时`) : L(`${d} ${d > 1 ? 'days' : 'day'}`, `${d} 天`);
    };
    const when = mm => {
      const d = new Date(NOW.getTime() + mm * 60000);
      const wd = d.toLocaleDateString(LANG === 'zh' ? 'zh-CN' : 'en-US', { weekday: 'short' });
      const md = d.toLocaleDateString(LANG === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' });
      return `→ ${mm >= 1440 * 6 ? md : wd} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };
    const text = () => {
      setText(big, human(m));
      setText(at, when(m));
      c.root.setAttribute('aria-valuetext', human(m));
      dirty = true;
    };
    /* value from a track position; within 4 px of a detent the detent wins (magnetic) */
    const fromX = x => {
      const t = clamp((x - X0) / (X1 - X0));
      snapI = -1;
      let best = 5;
      DET.forEach((d, i) => { const dx = Math.abs(X(tOf(d.m)) - x); if (dx < best) { best = dx; snapI = i; } });
      if (snapI >= 0) return { m: DET[snapI].m, t: lerp(t, tOf(DET[snapI].m), smooth(5, 1.5, best)) };
      return { m: clamp(nice(mOf(t)), MIN, MAX), t };
    };
    c.root.setAttribute('role', 'slider');
    c.root.setAttribute('aria-label', L('Link expires in', '链接有效期'));

    c.h.down = p => {
      const tk = c.at(p, '.tk');
      if (tk && p.y > TY + 3) { m = DET[+tk.dataset.i].m; snapI = +tk.dataset.i; sp.to(tOf(m)); text(); return; }
      if (Math.abs(p.y - TY) > 14) return;
      drag = true;
      const r = fromX(p.x); m = r.m; sp.to(r.t); text();
    };
    c.h.move = p => {
      if (!drag) return;
      const r = fromX(p.x);
      m = r.m;
      sp.jump(r.t);
      text();
    };
    c.h.up = () => { if (!drag) return; drag = false; sp.to(tOf(m)); dirty = true; };
    c.h.key = (k, e) => {
      if (k === 'Home' || k === 'End') { m = k === 'Home' ? MIN : MAX; }
      else if (k === 'ArrowRight' || k === 'ArrowLeft') {
        const d = k === 'ArrowRight' ? 1 : -1;
        if (e?.altKey) m = clamp(nice(m + d * (m < 60 ? 1 : m < 1440 ? 15 : m < 4320 ? 60 : 360)), MIN, MAX);
        else { const list = DET.map(x => x.m); m = d > 0 ? (list.find(x => x > m) ?? MAX) : ([...list].reverse().find(x => x < m) ?? MIN); }
      } else return false;
      snapI = DET.findIndex(x => x.m === m);
      sp.to(tOf(m)); text();
      return true;
    };
    text();
    document.addEventListener('langchange', text);

    c.frame = dt => {
      const moving = !sp.rest;
      sp.step(dt);
      if (!moving && !dirty && !drag) return;
      dirty = false;
      const x = X(sp.v);
      th.style.translate = `${x}px 0`;
      fl.style.width = x - X0 + 'px';
      th.classList.toggle('on', drag);
      th.classList.toggle('mag', DET.some(d => d.m === m));
      tks.forEach((t, i) => { t.classList.toggle('on', DET[i].m === m); t.classList.toggle('past', DET[i].m < m); });
    };

    c.demo(async g => {
      await g.wait(800);
      await g.to(X(sp.v), TY); await g.down();
      await g.drag([[X(tOf(60)) - 6, TY + 1]], 1800); await g.wait(300);
      await g.drag([[X(tOf(150)), TY]], 700); await g.wait(400); await g.up(); await g.wait(1300);
      await g.tap(X(tOf(10080)), TY + 10); await g.wait(1400);
      await g.to(X(sp.v), TY); await g.down();
      await g.drag([[X(tOf(1440)) + 2, TY]], 1000); await g.wait(300); await g.up();
      await g.wait(1800);
    });
  },
  ['Drag the thumb; it clicks into 15 min, 1 h, 6 h, 1 d, 1 w. Click a label to jump. Keys: ← → detents, Alt fine', '拖动滑块，会吸附到 15 分、1 时、6 时、1 天、1 周。点击刻度直达。键盘：← → 切换档位，Alt 微调']);
}
