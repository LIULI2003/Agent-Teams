/* 07·29 Optimistic Switch 乐观开关 — switches that answer at once and own up when the save fails.
   Problem: switches either wait for the server (and feel broken on a slow network) or flip at once and
   quietly lie when the save fails.
   Mechanism: optimistic UI. The switch flips immediately and the save runs behind it. A saving mark
   appears only if the save takes longer than 300 ms, so a fast network shows no flicker. Rapid flips
   are coalesced: only the final state is sent. If the save fails, the switch rolls back with a short
   shake and says why, with a Retry. The network chip cycles OK → Slow → Offline to try each case; the
   SMS switch needs a phone number and always refuses. Keyboard: ↑ ↓ choose, Space toggle, N network. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const ROWS = [['Email digest', '邮件摘要'], ['Push alerts', '推送提醒'], ['SMS alerts', '短信提醒']];
const NET = [{ k: 'ok', en: 'Network OK', zh: '网络正常', ms: 160 }, { k: 'slow', en: 'Slow network', zh: '网络缓慢', ms: 1400 }, { k: 'off', en: 'Offline', zh: '离线', ms: 500 }];
const RY = 16, RH = 24;

W7.css(`
.os7 .ro { position: absolute; left: 10px; right: 10px; height: ${RH - 4}px; border-radius: 5px; transition: background .2s; }
.os7 .ro.k { box-shadow: 0 0 0 1px #6a6a6a; }
.os7 .ro .lb { position: absolute; left: 4px; top: 2px; font-size: 8px; color: var(--tx); }
.os7 .ro .msg { position: absolute; left: 4px; top: 12px; font-size: 6.5px; color: var(--mu); white-space: nowrap; display: flex; gap: 4px; align-items: center; }
.os7 .ro .msg u { text-decoration: underline; text-underline-offset: 1.5px; color: var(--hi); }
.os7 .ro.err { background: repeating-linear-gradient(135deg, #1a1a1a 0 3px, #202020 3px 6px); }
.os7 .ro.err .msg { color: var(--tx); }
.os7 .sw3 { position: absolute; right: 3px; top: 4px; width: 24px; height: 13px; border-radius: 7px; background: #333; transition: background .22s; }
.os7 .sw3.on { background: #ececec; }
.os7 .sw3 i { position: absolute; left: 2px; top: 2px; width: 9px; height: 9px; border-radius: 50%; background: #8a8a8a; transition: left .26s var(--over), background .22s; }
.os7 .sw3.on i { left: 13px; background: #121212; }
.os7 .sw3.sh { animation: os7s .34s; }
@keyframes os7s { 20%, 60% { translate: -2px 0; } 40%, 80% { translate: 2px 0; } }
.os7 .sp2 { position: absolute; right: 31px; top: 7px; width: 7px; height: 7px; border-radius: 50%; border: 1.2px solid #4a4a4a; border-top-color: var(--hi); opacity: 0; transition: opacity .15s; animation: os7r .8s linear infinite; animation-play-state: paused; }
.os7 .sp2.on { opacity: 1; animation-play-state: running; }
@keyframes os7r { to { rotate: 360deg; } }
.os7 .net { position: absolute; left: 10px; bottom: 7px; height: 13px; padding: 0 7px 0 5px; border-radius: 7px; display: flex; align-items: center; gap: 4px; font-size: 6.5px; color: var(--tx); box-shadow: inset 0 0 0 .75px var(--ln3); transition: background .15s; }
.os7 .net.hov { background: #262626; }
.os7 .net i { width: 5px; height: 5px; border-radius: 50%; background: var(--hi); transition: background .2s, box-shadow .2s; }
.os7 .net.slow i { background: transparent; box-shadow: inset 0 0 0 1.2px var(--hi); }
.os7 .net.off i { background: #4a4a4a; }
.os7 .net small { color: var(--mu); font-size: 6px; }
`);

W7.def('Optimistic Switch', '乐观开关',
  'Switches that flip at once and save behind the scenes. A slow save shows a spinner; a failed one rolls back with a reason and Retry.',
  '开关立即切换，保存在后台进行；保存慢时才显示转圈，失败时回弹并说明原因，可重试。',
  s => {
    const c = mk(s, W, H, 'os7');
    c.html(`${ROWS.map((r, i) => `<div class="ro" style="top:${RY + i * RH}px"><span class="lb">${T(...r)}</span><span class="msg g7s"></span><i class="sp2"></i><div class="sw3" role="switch"><i></i></div></div>`).join('')}
      <div class="net" role="button"><i></i><span class="g7s"></span><small>${T('tap to change', '点击切换')}</small></div>`);
    const ros = c.qa('.ro'), sws = c.qa('.sw3'), sps = c.qa('.sp2'), mss = c.qa('.msg'), net = c.q('.net'), netT = c.q('.net .g7s');
    const saved = [true, false, false], ui = [...saved], job = [null, null, null], err = [null, null, null], okAt = [0, 0, 0];
    let ni = 0, kf = 0;
    const paint = i => {
      const r = ros[i];
      sws[i].classList.toggle('on', ui[i]); sws[i].setAttribute('aria-checked', ui[i]);
      r.classList.toggle('err', !!err[i]);
      r.classList.toggle('k', c.zoomed && kf === i);
      let m;
      if (err[i]) m = `${err[i]} · <u>${L('Retry', '重试')}</u>`;
      else if (job[i] && c.now - job[i].t0 > .3) m = L('Saving…', '正在保存…');
      else if (c.now < okAt[i]) m = `✓ ${L('Saved', '已保存')}`;
      else m = ui[i] ? L('On', '已开启') : L('Off', '已关闭');
      if (mss[i]._v !== m) setText(mss[i], m);
      sps[i].classList.toggle('on', !!job[i] && c.now - job[i].t0 > .3);
    };
    const all = () => ROWS.forEach((_, i) => paint(i));
    /* the "server": answers after the network's latency; offline and SMS fail */
    const send = i => {
      const target = ui[i], n = NET[ni];
      job[i] = { t0: c.now, at: c.now + n.ms / 1000 * (.8 + Math.random() * .4), target, fail: n.k === 'off' ? L('Offline — not saved', '离线，未保存') : i === 2 && target ? L('Add a phone number first', '请先添加手机号') : null };
    };
    const flip = i => {
      err[i] = null;
      ui[i] = !ui[i];
      // coalesce: a newer flip replaces the pending one; if it returns to the saved state, nothing is sent
      job[i] = null;
      if (ui[i] !== saved[i]) send(i); else okAt[i] = 0;
      paint(i);
    };
    c.frame = () => {
      ROWS.forEach((_, i) => {
        const j = job[i];
        if (j && c.now >= j.at) {
          job[i] = null;
          if (j.fail) {
            err[i] = j.fail; ui[i] = saved[i];                     // roll back, and say why
            sws[i].classList.remove('sh'); void sws[i].offsetWidth; sws[i].classList.add('sh');
          } else { saved[i] = j.target; okAt[i] = c.now + 1.2; }
          paint(i);
        } else if (j || (okAt[i] && c.now >= okAt[i] && (okAt[i] = 0, true))) paint(i);
      });
    };
    const setNet = k => { ni = k; net.className = `net ${NET[ni].k}`; setText(netT, L(NET[ni].en, NET[ni].zh)); };
    const inEl = (p, e, pad = 2) => { const r = c.rect(e); return p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad; };
    c.h.hover = p => net.classList.toggle('hov', inEl(p, net));
    c.h.leave = () => net.classList.remove('hov');
    c.h.up = p => {
      if (inEl(p, net)) { setNet((ni + 1) % 3); return; }
      const i = ros.findIndex(r => inEl(p, r, 0));
      if (i < 0) return;
      kf = i;
      if (err[i] && inEl(p, mss[i], 2)) { err[i] = null; ui[i] = !saved[i]; send(i); paint(i); return; }   // Retry
      flip(i);
    };
    c.h.key = k => {
      if (k === 'ArrowDown' || k === 'ArrowUp') { kf = (kf + (k === 'ArrowDown' ? 1 : 2)) % 3; all(); return true; }
      if (k === ' ' || k === 'Enter') { flip(kf); return true; }
      if (k === 'n' || k === 'N') { setNet((ni + 1) % 3); return true; }
      return false;
    };
    document.addEventListener('langchange', () => { setNet(ni); mss.forEach(m => (m._v = null)); all(); });
    setNet(0); all();

    const sw = i => c.ctr(sws[i]);
    c.demo(async g => {
      saved.splice(0, 3, true, false, false); ui.splice(0, 3, ...saved); job.fill(null); err.fill(null); setNet(0); all();
      await g.wait(800);
      await g.tap(...sw(1)); await g.wait(1200);                       // fast: no spinner, just saved
      await g.tap(...c.ctr(net)); await g.wait(500);
      await g.tap(...sw(0)); await g.wait(2200);                       // slow: spinner after 300 ms
      await g.tap(...sw(1)); await g.wait(150); await g.tap(...sw(1)); await g.wait(150); await g.tap(...sw(1)); await g.wait(2200);   // coalesced
      await g.tap(...c.ctr(net)); await g.wait(500);
      await g.tap(...sw(0)); await g.wait(1600);                       // offline: rolls back
      await g.tap(...c.ctr(net)); await g.wait(400);
      await g.tap(...c.ctr(mss[0])); await g.wait(800);                // Retry works now
      await g.tap(...sw(2)); await g.wait(1900);                       // SMS refuses: needs a phone number
    });
  },
  ['Flip the switches; tap the network chip for Slow or Offline to see saving and rollback. Keys: ↑ ↓, Space, N network', '拨动开关；点击网络标签切换到缓慢或离线，观察保存与回滚。键盘：↑ ↓、空格、N 切换网络']);
}
