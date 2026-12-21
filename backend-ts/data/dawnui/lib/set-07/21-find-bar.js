/* 07·21 Find Bar 查找栏 — find in page, with a map of where the matches are.
   Problem: "3 of 7" says how many matches there are but not where; stepping through them makes the
   page jump without showing how far it went.
   Mechanism: every match is tinted as you type, and a strip beside the text carries one tick per match
   at its position in the whole document, including those scrolled out of view, as browser scrollbars
   do. The current match wears a lens that slides from match to match while the text scrolls to keep
   it in view, so the jump is visible. Clicking a tick goes to that match. Keyboard: type to search,
   Enter next, Shift + Enter previous, Backspace, Esc clears. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const TX = {
  en: 'The tide rose over the harbour wall. On the far side the boats leaned against their moorings, and the gulls kept time with the bells. By the time the lamps were lit, the street had emptied. Only the baker stayed, sweeping the step while the oven cooled. Then the rain came in from the sea, and the town went quiet for the night.',
  zh: '潮水漫过港口的石墙。对岸的小船靠着缆绳，海鸥和钟声一起打着拍子。等到街灯亮起，街上的人已经散了。只有面包师还在，一边扫着门前的台阶，一边等烤炉慢慢变凉。后来雨从海上下过来，小城安静地进入了夜晚。镇上的灯一盏一盏熄灭，只剩码头的灯还亮着。',
};
const Q = { en: 'the', zh: '的' };
const VY = 35, VH = 70;
const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');

W7.css(`
.fb7 .fbox { position: absolute; left: 10px; right: 10px; top: 13px; height: 17px; border-radius: 5px; background: var(--s2); box-shadow: inset 0 0 0 1px #8a8a8a; display: flex; align-items: center; gap: 4px; padding: 0 3px 0 6px; font-size: 8px; color: var(--hi); }
.fb7 .fbox > svg { color: var(--mu); flex: none; }
.fb7 .q { flex: 1; min-width: 0; white-space: pre; overflow: hidden; }
.fb7 .crt { display: inline-block; width: 1px; height: 9px; background: var(--hi); vertical-align: -1.5px; }
.fb7 .cn { font-size: 7px; color: var(--mu); font-variant-numeric: tabular-nums; white-space: nowrap; }
.fb7 .cn.none { color: #8a8a8a; }
.fb7 .nv { width: 12px; height: 12px; border-radius: 3px; display: grid; place-items: center; color: var(--tx); transition: background .12s, scale .1s; }
.fb7 .nv.hov { background: #2e2e2e; }
.fb7 .nv.prs { scale: .9; }
.fb7 .view { position: absolute; left: 10px; right: 18px; top: ${VY}px; height: ${VH}px; overflow: hidden; border-radius: 4px; }
.fb7 .doc { position: absolute; left: 2px; right: 2px; top: 0; font-size: 8px; line-height: 12px; color: #9a9a9a; }
.fb7 .doc mark { background: #333; color: #dcdcdc; border-radius: 1.5px; box-shadow: 0 0 0 1px #333; }
.fb7 .lens { position: absolute; border-radius: 2.5px; background: #ececec; box-shadow: 0 0 0 1px #ececec; pointer-events: none; opacity: 0; transition: opacity .15s; }
.fb7 .doc mark.cur { background: transparent; box-shadow: none; color: #111; transition: color .12s .08s; }
.fb7 .lens.on { opacity: 1; }
.fb7 .fade { position: absolute; left: 10px; right: 18px; height: 8px; pointer-events: none; }
.fb7 .fade.t { top: ${VY}px; background: linear-gradient(#121212, transparent); }
.fb7 .fade.b { top: ${VY + VH - 8}px; background: linear-gradient(transparent, #121212); }
.fb7 .strip { position: absolute; right: 10px; top: ${VY}px; width: 5px; height: ${VH}px; border-radius: 3px; background: #1c1c1c; }
.fb7 .strip .th { position: absolute; left: 0; right: 0; border-radius: 3px; background: #2e2e2e; }
.fb7 .strip .tk { position: absolute; left: .5px; right: .5px; height: 1.5px; border-radius: 1px; background: #8a8a8a; transition: top .2s, opacity .2s; }
.fb7 .strip .tk.cur { left: -1.5px; right: -1.5px; height: 2px; background: var(--hi); }
.fb7 .ftn { position: absolute; left: 12px; right: 10px; top: ${VY + VH + 6}px; font-size: 6.5px; color: #5a5a5a; }
`);

W7.def('Find Bar', '查找栏',
  'Find in page with a map: a tick per match shows where they all are, and a lens slides from one to the next while the text follows.',
  '带地图的页内查找：每个匹配在侧条上有一道刻线，透镜在匹配之间滑动，文字随之滚动。',
  s => {
    const c = mk(s, W, H, 'fb7');
    c.html(`<div class="fbox">${icon('search', 8, { sw: 2.4 })}<span class="q"><span class="qt"></span><i class="crt"></i></span><span class="cn g7s"></span>
        <span class="nv pv" role="button" aria-label="Previous">${icon('chevron', 8, { sw: 2.6 }).replace('<svg', '<svg style="rotate:180deg"')}</span><span class="nv nx" role="button" aria-label="Next">${icon('chevron', 8, { sw: 2.6 })}</span></div>
      <div class="view"><i class="lens"></i><div class="doc"></div></div><i class="fade t"></i><i class="fade b"></i>
      <div class="strip"><i class="th"></i></div><span class="ftn">${T('Enter next · Shift + Enter previous', 'Enter 下一个 · Shift + Enter 上一个')}</span>`);
    const qt = c.q('.qt'), cn = c.q('.cn'), doc = c.q('.doc'), lens = c.q('.lens'), strip = c.q('.strip'), th = c.q('.strip .th'), pv = c.q('.pv'), nx = c.q('.nx');
    let q = '', cur = -1, marks = [], pos = [], docH = VH, pressed = null;
    const scroll = new W7.Spring(0, .38, 1);
    const lx = new W7.Spring(0, .26, .82), ly = new W7.Spring(0, .26, .82), lw = new W7.Spring(0, .26, .82);
    let dirty = true;
    const text = () => TX[L('en', 'zh')];
    const render = () => {
      const t = text();
      if (!q) { doc.innerHTML = esc(t); marks = []; }
      else {
        const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        let html = '', i = 0, m;
        while ((m = re.exec(t))) { html += esc(t.slice(i, m.index)) + `<mark>${esc(m[0])}</mark>`; i = m.index + m[0].length; }
        doc.innerHTML = html + esc(t.slice(i));
        marks = [...doc.querySelectorAll('mark')];
      }
      // positions in document px (unscrolled)
      const dr = c.rect(doc);
      pos = marks.map(m => { const r = c.rect(m); return { x: r.x - dr.x, y: r.y - dr.y, w: r.w, h: r.h }; });
      docH = Math.max(VH, c.rect(doc).h || doc.offsetHeight);
      strip.querySelectorAll('.tk').forEach(e => e.remove());
      pos.forEach((p, i) => { const e = document.createElement('i'); e.className = 'tk'; e.style.top = (p.y + p.h / 2) / docH * VH - .75 + 'px'; strip.append(e); });
      th.style.height = VH * VH / docH + 'px';
      cur = marks.length ? clamp(cur, 0, marks.length - 1) : -1;
      go(cur, true);
    };
    const go = (i, jump = false) => {
      cur = i;
      const n = marks.length;
      cn.classList.toggle('none', !!q && !n);
      setText(cn, !q ? '' : n ? `${i + 1}/${n}` : L('no matches', '无匹配'));
      strip.querySelectorAll('.tk').forEach((e, k) => e.classList.toggle('cur', k === i));
      marks.forEach((m, k) => m.classList.toggle('cur', k === i));   // the lens sits behind the text; the current match turns dark
      lens.classList.toggle('on', i >= 0);
      if (i < 0) { scroll.to(0); dirty = true; return; }
      const p = pos[i];
      scroll.to(clamp(p.y + p.h / 2 - VH / 2, 0, Math.max(0, docH - VH)));   // keep the match in the middle
      [lx, ly, lw].forEach((sp, k) => (jump || !lens.classList.contains('on') ? sp.jump : sp.to).call(sp, [p.x + 2 - 1, p.y - 1, p.w + 2][k]));
      dirty = true;
      c.root.setAttribute('aria-label', L(`Match ${i + 1} of ${n}`, `第 ${i + 1} 个，共 ${n} 个`));
    };
    const step = d => { const n = marks.length; if (!n) return; go((cur + d + n) % n); };
    const setQ = v => { q = v; qt.textContent = q; cur = 0; render(); };
    c.frame = dt => {
      const moving = !scroll.rest || !lx.rest || !ly.rest || !lw.rest;
      [scroll, lx, ly, lw].forEach(sp => sp.step(dt));
      if (!moving && !dirty) return;
      dirty = false;
      doc.style.translate = `0 ${-scroll.v}px`;
      lens.style.left = lx.v + 'px'; lens.style.top = ly.v - scroll.v + 'px'; lens.style.width = lw.v + 'px';
      lens.style.height = (pos[cur]?.h ?? 10) + 2 + 'px';
      th.style.top = scroll.v / docH * VH + 'px';
    };
    const inEl = (p, el, pad = 1) => { const r = c.rect(el); return p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad; };
    c.h.hover = p => [pv, nx].forEach(e => e.classList.toggle('hov', inEl(p, e)));
    c.h.leave = () => [pv, nx].forEach(e => e.classList.remove('hov'));
    c.h.down = p => { pressed = [pv, nx].find(e => inEl(p, e)) || null; pressed?.classList.add('prs'); };
    c.h.up = p => {
      if (pressed) { const was = pressed; was.classList.remove('prs'); pressed = null; if (inEl(p, was)) step(was === nx ? 1 : -1); return; }
      if (inEl(p, strip, 3) && marks.length) {          // click the strip: the nearest tick
        const y = (p.y - VY) / VH * docH;
        let best = 0; pos.forEach((m, i) => { if (Math.abs(m.y - y) < Math.abs(pos[best].y - y)) best = i; });
        go(best); return;
      }
      if (inEl(p, c.q('.view'))) {                       // click a match in the text
        const i = pos.findIndex(m => p.x - 12 >= m.x - 2 && p.x - 12 <= m.x + m.w + 2 && p.y - VY + scroll.v >= m.y - 2 && p.y - VY + scroll.v <= m.y + m.h + 2);
        if (i >= 0) go(i);
      }
    };
    c.h.key = (k, e) => {
      if (k === 'Enter') { step(e?.shiftKey ? -1 : 1); return true; }
      if (k === 'ArrowDown' || k === 'ArrowUp') { step(k === 'ArrowDown' ? 1 : -1); return true; }
      if (k === 'Backspace') { if (q) setQ(q.slice(0, -1)); return true; }
      if (k === 'Escape') { if (q) { setQ(''); return true; } return false; }
      if (k.length === 1) { if (q.length < 14) setQ(q + k); return true; }
      return false;
    };
    c.h.wheel = dy => { scroll.to(clamp(scroll.t + dy * .3, 0, Math.max(0, docH - VH))); dirty = true; };
    document.addEventListener('langchange', () => { setQ(''); });
    render();

    const sh = { key: 'Enter', shiftKey: true };
    c.demo(async g => {
      setQ('');
      await g.wait(700);
      for (const ch of Q[L('en', 'zh')]) await g.key(ch, 280);
      await g.wait(900);
      for (let i = 0; i < 4; i++) await g.key('Enter', 650);
      c.h.key('Enter', sh); await g.wait(800);
      await g.tap(146, VY + VH - 6); await g.wait(1000);
      await g.tap(146, VY + 4); await g.wait(1000);
      await g.tap(...c.ctr(nx)); await g.wait(700);
      await g.tap(...c.ctr(nx)); await g.wait(1200);
      for (let i = 0; i < Q[L('en', 'zh')].length; i++) await g.key('Backspace', 150);
      await g.wait(1000);
    });
  },
  ['Type to find. Enter next, Shift + Enter previous; click a tick on the strip to jump there. Esc clears', '输入查找词。Enter 下一个，Shift + Enter 上一个；点击侧条刻线直接跳转。Esc 清除']);
}
