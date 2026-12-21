/* 07·33 Peek Link 预览链接 — press and hold a link to look before you leave.
   Problem: to check where a link goes you have to open it, and opening it loses your place.
   Mechanism: a tap opens the link as usual. Pressing and holding fills a small ring under the finger;
   when it closes, a preview grows out of the link itself (above or below, wherever there is room).
   Letting go puts the preview back into the link and you never left. Sliding up while peeking pulls the
   preview open; a bar at its top fills toward the point of no return. Sliding sideways cancels. Links
   remember how far you went: peeked links get a dotted underline, opened ones fade.
   Keyboard: ← → choose a link, hold Space to peek (↑ while holding opens), Enter opens, Esc goes back. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const HOLD = .3, OPEN_DY = 18, CW = 118, CH = 52;
const LINKS = [
  { d: 'docs.atlas.dev', en: 'Design notes — Atlas v2', zh: '设计说明 — Atlas v2', m: ['12 min read', '阅读 12 分钟'] },
  { d: 'wiki.atlas.dev', en: 'Latency budget', zh: '延迟预算', m: ['Updated Tuesday', '周二更新'] },
  { d: 'people.atlas.dev', en: 'Mira Chen', zh: 'Mira Chen', m: ['Design lead · Shanghai', '设计负责人 · 上海'], person: true },
];
const PARA = [
  'Before the review, skim the <a data-i="0">design notes</a> and the <a data-i="1">latency budget</a> that <a data-i="2">Mira</a> shared last week.',
  '评审之前，先浏览一下<a data-i="0">设计说明</a>，以及 <a data-i="2">Mira</a> 上周分享的<a data-i="1">延迟预算</a>。',
];

W7.css(`
.pl7 .hd3 { position: absolute; left: 12px; top: 12px; font-size: 7.5px; font-weight: 600; color: var(--tx); }
.pl7 .pa2 { position: absolute; left: 12px; right: 10px; top: 25px; font-size: 8px; line-height: 12.5px; color: var(--dim); }
.pl7 .pa2 a { color: var(--hi); text-decoration: underline; text-decoration-thickness: .75px; text-underline-offset: 2px; border-radius: 2px; transition: background .15s, color .3s; }
.pl7 .pa2 a.pk { text-decoration-style: dotted; }
.pl7 .pa2 a.vis { color: #9a9a9a; }
.pl7 .pa2 a.act { background: #333; }
.pl7 .pa2 a.k { box-shadow: 0 0 0 1px #8a8a8a; }
.pl7 .rg2 { position: absolute; width: 18px; height: 18px; margin: -9px; pointer-events: none; opacity: 0; transition: opacity .12s; rotate: -90deg; }
.pl7 .rg2.on { opacity: 1; }
.pl7 .rg2 circle { fill: none; stroke: var(--hi); stroke-width: 1.5; }
.pl7 .pv { position: absolute; z-index: 4; border-radius: 7px; background: #1f1f1f; box-shadow: inset 0 0 0 .75px #555, 0 8px 22px rgba(0,0,0,.7); overflow: hidden; opacity: 0; scale: .15; pointer-events: none;
  transition: opacity .18s, scale .3s var(--out), left .38s var(--io), top .38s var(--io), width .38s var(--io), height .38s var(--io), border-radius .38s; }
.pl7 .pv.on { opacity: 1; scale: 1; }
.pl7 .pv.full { border-radius: 6px; }
.pl7 .pv .ob { position: absolute; left: 0; top: 0; height: 2px; width: 0; background: var(--hi); }
.pl7 .pv .ot { position: absolute; left: 0; right: 0; top: 3px; text-align: center; font-size: 5.5px; letter-spacing: .4px; color: var(--mu); opacity: 0; transition: opacity .15s; }
.pl7 .pv.pull .ot { opacity: 1; }
.pl7 .pv .dm { position: absolute; left: 7px; top: 9px; display: flex; align-items: center; gap: 3px; font-size: 6px; color: var(--mu); }
.pl7 .pv .dm i { width: 6px; height: 6px; border-radius: 1.5px; background: #8a8a8a; }
.pl7 .pv .tt { position: absolute; left: 7px; top: 18px; right: 36px; font-size: 7.5px; font-weight: 600; color: var(--hi); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pl7 .pv .mt { position: absolute; left: 7px; top: 28px; font-size: 6px; color: var(--mu); white-space: nowrap; }
.pl7 .pv .ln { position: absolute; left: 7px; height: 2.5px; border-radius: 2px; background: #333; }
.pl7 .pv .im { position: absolute; right: 7px; top: 9px; width: 24px; height: 24px; border-radius: 4px; background: linear-gradient(135deg, #3a3a3a, #262626); box-shadow: inset 0 0 0 .75px #444; transition: width .38s var(--io), height .38s var(--io); }
.pl7 .pv .im.face { border-radius: 50%; background: radial-gradient(circle at 50% 38%, #8a8a8a 0 22%, transparent 23%), radial-gradient(circle at 50% 100%, #8a8a8a 0 42%, #333 43%); }
.pl7 .pv .bk { position: absolute; right: 6px; bottom: 6px; height: 12px; padding: 0 6px; border-radius: 6px; display: flex; align-items: center; gap: 2px; font-size: 6.5px; color: #111; background: #ececec; opacity: 0; transition: opacity .2s .2s; }
.pl7 .pv.full .bk { opacity: 1; }
.pl7 .pv.full .ln.x { opacity: 1; }
.pl7 .pv .ln.x { opacity: 0; transition: opacity .2s .2s; }
.pl7 .st5 { position: absolute; left: 12px; right: 10px; top: 104px; font-size: 6.5px; color: var(--mu); }
`);

W7.def('Peek Link', '预览链接',
  'Press and hold a link to see where it goes without leaving. Let go to put the preview back; slide up to open it.',
  '按住链接即可预览目标页面而不离开；松手预览收回链接里，向上滑动则打开它。',
  s => {
    const c = mk(s, W, H, 'pl7');
    c.html(`<span class="hd3">${T('Review prep', '评审准备')}</span><div class="pa2"></div>
      <svg class="rg2" viewBox="0 0 18 18"><circle cx="9" cy="9" r="7.5" pathLength="1" stroke-dasharray="0 1"/></svg>
      <div class="pv" aria-live="polite"></div><span class="st5 g7s"></span>`);
    const pa = c.q('.pa2'), rg = c.q('.rg2'), rgc = c.q('.rg2 circle'), pv = c.q('.pv'), st = c.q('.st5');
    const mark = LINKS.map(() => '');            // '', 'pk' peeked, 'vis' opened
    let links = [], state = 'idle', li = -1, p0 = null, tP = 0, dy = 0, kf = 0, box = null, kbd = false;
    const say = (en, zh) => setText(st, L(en, zh));
    const build = () => {
      pa.innerHTML = L(PARA[0], PARA[1]);
      links = [...pa.querySelectorAll('a')].sort((a, b) => a.dataset.i - b.dataset.i);
      paintLinks();
    };
    const paintLinks = () => links.forEach((a, i) => { a.className = [mark[i], i === li && state !== 'idle' ? 'act' : '', c.zoomed && kbd && i === kf ? 'k' : ''].filter(Boolean).join(' '); a.setAttribute('role', 'link'); });
    /* links can wrap, so hit-test every line box of each link */
    const linkAt = p => {
      const R = c.root.getBoundingClientRect(), k = W / R.width;
      return links.findIndex(a => [...a.getClientRects()].some(r => { const x = (r.left - R.left) * k, y = (r.top - R.top) * k; return p.x >= x - 2 && p.x <= x + r.width * k + 2 && p.y >= y - 2 && p.y <= y + r.height * k + 2; }));
    };
    const linkBox = (i, px) => {
      const R = c.root.getBoundingClientRect(), k = W / R.width, rs = [...links[i].getClientRects()].map(r => ({ x: (r.left - R.left) * k, y: (r.top - R.top) * k, w: r.width * k, h: r.height * k }));
      return rs.find(r => px == null || (px >= r.x - 2 && px <= r.x + r.w + 2)) || rs[0];
    };
    const content = i => {
      const d = LINKS[i];
      return `<i class="ob"></i><span class="ot">${L('SLIDE UP TO OPEN', '上滑打开')}</span><span class="dm"><i></i>${d.d}</span><span class="tt">${L(d.en, d.zh)}</span><span class="mt">${L(...d.m)}</span>
        <i class="im${d.person ? ' face' : ''}"></i><i class="ln" style="top:38px;width:${d.person ? 60 : 90}px"></i><i class="ln" style="top:44px;width:${d.person ? 44 : 70}px"></i>
        <i class="ln x" style="top:52px;width:110px"></i><i class="ln x" style="top:58px;width:96px"></i><i class="ln x" style="top:64px;width:104px"></i><i class="ln x" style="top:70px;width:60px"></i>
        <span class="bk">${icon('chevL', 6, { sw: 3 })}${L('Back', '返回')}</span>`;
    };
    const place = (b, x) => {
      const left = clamp(x - CW / 2, 5, W - 5 - CW), below = b.y + b.h + 3 + CH <= H - 3, top = below ? b.y + b.h + 3 : b.y - 3 - CH;
      box = { left, top };
      Object.assign(pv.style, { left: left + 'px', top: top + 'px', width: CW + 'px', height: CH + 'px', transformOrigin: `${x - left}px ${below ? 0 : CH}px`, translate: '0 0' });
    };
    const peek = () => {
      state = 'peek'; dy = 0;
      pv.innerHTML = content(li);
      const b = linkBox(li, p0?.x);
      place(b, p0 ? p0.x : b.x + b.w / 2);
      pv.classList.remove('full', 'pull'); void pv.offsetWidth; pv.classList.add('on');
      rg.classList.remove('on');
      if (mark[li] !== 'vis') mark[li] = 'pk';
      paintLinks();
      say('Let go to close · slide up to open', '松手收起 · 向上滑动打开');
    };
    const dismiss = (why) => {
      pv.classList.remove('on', 'pull'); pv.style.translate = '0 0';
      state = 'idle'; li = -1; rg.classList.remove('on');
      paintLinks();
      if (why === 'cancel') say('Peek cancelled', '已取消预览'); else say('Still here — nothing was opened', '仍在原处，没有打开任何页面');
    };
    const openFull = i => {
      li = i; mark[i] = 'vis';
      if (state !== 'peek') { pv.innerHTML = content(i); const b = linkBox(i, p0?.x); place(b, p0 ? p0.x : b.x + b.w / 2); pv.classList.remove('full'); void pv.offsetWidth; pv.classList.add('on'); }
      state = 'full'; rg.classList.remove('on');
      pv.style.translate = '0 0'; pv.classList.remove('pull');
      requestAnimationFrame(() => { Object.assign(pv.style, { left: '4px', top: '4px', width: W - 8 + 'px', height: H - 8 + 'px' }); pv.classList.add('full'); });
      pv.querySelector('.ob').style.width = '0';
      paintLinks();
      say(`Opened ${LINKS[i].d}`, `已打开 ${LINKS[i].d}`);
    };
    const back = () => {
      if (state !== 'full') return;
      const i = li, b = linkBox(i);
      pv.classList.remove('full');
      Object.assign(pv.style, { left: box.left + 'px', top: box.top + 'px', width: CW + 'px', height: CH + 'px' });
      setTimeout(() => { if (state === 'idle') pv.classList.remove('on'); }, 160);
      state = 'idle'; li = -1; kf = i; paintLinks();
      say('Back where you were', '回到了原处');
    };
    c.frame = () => {
      if (state === 'press') {
        const u = clamp((c.now - tP) / HOLD);
        rgc.setAttribute('stroke-dasharray', `${u} 1`);
        if (u >= 1) peek();
      }
    };
    c.h.down = p => {
      kbd = false;
      if (state === 'full') { if (p.x > W - 50 && p.y > H - 30) back(); return; }
      if (state === 'peek') return;
      const i = linkAt(p);
      if (i < 0) return;
      li = i; kf = i; p0 = p; tP = c.now; state = 'press';
      rg.style.left = p.x + 'px'; rg.style.top = p.y + 'px'; rgc.setAttribute('stroke-dasharray', '0 1'); rg.classList.add('on');
      paintLinks();
    };
    c.h.move = p => {
      if (state === 'press' && Math.hypot(p.x - p0.x, p.y - p0.y) > 6) { state = 'idle'; li = -1; rg.classList.remove('on'); paintLinks(); return; }
      if (state !== 'peek' || !p0) return;
      dy = p.y - p0.y;
      if (Math.abs(p.x - p0.x) > 40) { dismiss('cancel'); return; }
      const u = clamp(-dy / OPEN_DY);
      pv.style.translate = `0 ${Math.min(0, dy * .45)}px`;
      pv.classList.toggle('pull', u > .05);
      pv.querySelector('.ob').style.width = u * 100 + '%';
    };
    c.h.up = () => {
      if (state === 'press') { openFull(li); return; }           // a plain tap opens, as links do
      if (state === 'peek') { if (-dy >= OPEN_DY) openFull(li); else dismiss(); }
    };
    c.h.idle = () => { if (state === 'press') { state = 'idle'; li = -1; rg.classList.remove('on'); paintLinks(); } else if (state === 'peek') dismiss(); };
    c.h.key = k => {
      kbd = true;
      if (state === 'full') { if (k === 'Escape' || k === 'Backspace' || k === 'Enter') { back(); return true; } return false; }
      if (state === 'peek') {
        if (k === 'ArrowUp' || k === 'Enter') { openFull(li); return true; }
        if (k === ' ') return true;                                  // auto-repeat while held
        if (k === 'Escape') { dismiss('cancel'); return true; }
        return false;
      }
      if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'Tab') { kf = (kf + (k === 'ArrowLeft' ? 2 : 1)) % 3; paintLinks(); return true; }
      if (k === ' ') { li = kf; p0 = null; peek(); return true; }
      if (k === 'Enter') { p0 = null; openFull(kf); return true; }
      return false;
    };
    c.h.keyup = k => { if (k === ' ' && state === 'peek') { dismiss(); return true; } return false; };
    document.addEventListener('langchange', () => { if (state === 'peek') dismiss(); build(); st._v = null; say('Press and hold a link to peek', '按住链接即可预览'); });
    build(); say('Press and hold a link to peek', '按住链接即可预览');

    const at = i => { const b = linkBox(i); return [b.x + Math.min(b.w / 2, 14), b.y + b.h / 2]; };
    c.demo(async g => {
      if (state === 'full') back(); else if (state !== 'idle') dismiss();
      mark.fill(''); paintLinks(); say('Press and hold a link to peek', '按住链接即可预览');
      await g.wait(900);
      await g.to(...at(0)); await g.down(); await g.wait(1500); await g.up(); await g.wait(1100);              // peek, let go
      await g.to(...at(2)); await g.down(); await g.wait(1300);
      await g.drag([[at(2)[0] + 48, at(2)[1] + 4]], 500); await g.up(); await g.wait(1000);                  // slide away: cancel
      const p = at(1);
      await g.to(...p); await g.down(); await g.wait(900);
      await g.drag([[p[0], p[1] - 10]], 500); await g.wait(300); await g.drag([[p[0], p[1] - 24]], 400); await g.up(); await g.wait(1600);   // slide up: open
      await g.tap(W - 22, H - 12); await g.wait(1300);
    });
  },
  ['Hold a link to peek; let go to close, slide up to open, sideways to cancel. Keys: ← → link, hold Space, ↑ open, Esc back', '按住链接预览；松手收起，上滑打开，横向滑开取消。键盘：← → 选链接，按住空格，↑ 打开，Esc 返回']);
}
