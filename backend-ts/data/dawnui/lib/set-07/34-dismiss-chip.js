/* 07·34 Dismiss Chip 移除标签 — removing a chip leaves its place, and the place is the undo.
   Problem: removing a chip is instant and final, and the chips after it jump left, so the next × you
   aim for slides out from under the pointer.
   Mechanism: a removed chip becomes a slot of exactly its own width, with an undo arrow and a line that
   drains over four seconds. Nothing moves, so several chips can be removed by clicking the same spot.
   Clicking a slot puts the chip back. The gaps close together, with every chip gliding to its new
   place, only when the pointer has left the chips and the time has run out. The results count below
   updates at once, because the filter is already off. Keyboard: ← → choose, Backspace removes,
   Z undoes the last removal. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const KEEP = 4;
const TAGS = [['Design', '设计'], ['Q3', 'Q3'], ['Urgent', '紧急'], ['Mira', 'Mira'], ['Remote', '远程'], ['v2.1', 'v2.1'], ['Backend', '后端']];
const RES = [1840, 960, 512, 268, 141, 73, 38, 19];

W7.css(`
.dc7 .hd4 { position: absolute; left: 12px; top: 12px; font-size: 7.5px; font-weight: 600; color: var(--tx); }
.dc7 .hd4 + .g7s { position: absolute; right: 10px; top: 12.5px; font-size: 6.5px; color: var(--mu); }
.dc7 .ca { position: absolute; left: 10px; right: 8px; top: 25px; display: flex; flex-wrap: wrap; gap: 3px; align-content: flex-start; }
.dc7 .cp { position: relative; height: 14px; padding: 0 2px 0 6px; border-radius: 7px; display: inline-flex; align-items: center; gap: 2px; font-size: 7px; color: var(--tx); background: #262626; box-shadow: inset 0 0 0 .75px #444; white-space: nowrap; overflow: hidden; transition: background .15s, box-shadow .2s; }
.dc7 .cp .x { width: 10px; height: 10px; border-radius: 50%; display: grid; place-items: center; color: var(--mu); transition: background .12s, color .12s; }
.dc7 .cp .x.hov { background: #444; color: var(--hi); }
.dc7 .cp.k { box-shadow: inset 0 0 0 1px #9a9a9a; }
.dc7 .cp.slot { justify-content: center; padding: 0; background: transparent; box-shadow: inset 0 0 0 .75px #3a3a3a; color: var(--mu); }
.dc7 .cp.slot.hov { color: var(--hi); box-shadow: inset 0 0 0 .75px #8a8a8a; }
.dc7 .cp.slot.k { box-shadow: inset 0 0 0 1px #9a9a9a; }
.dc7 .cp.slot b { position: absolute; left: 4px; right: 4px; bottom: 1.5px; height: .75px; background: #6a6a6a; transform-origin: 0 0; }
.dc7 .cp.slot.wait b { background: #4a4a4a; }
.dc7 .cp .uo { display: inline-flex; align-items: center; gap: 2px; font-size: 6.5px; }
.dc7 .cp.pop { animation: dc7p .32s var(--over); }
@keyframes dc7p { from { scale: .7; opacity: .3; } }
.dc7 .res { position: absolute; left: 12px; right: 10px; top: 84px; display: flex; align-items: baseline; gap: 4px; font-size: 6.5px; color: var(--mu); }
.dc7 .res b { font-size: 11px; font-weight: 600; color: var(--hi); font-variant-numeric: tabular-nums; }
.dc7 .st6 { position: absolute; left: 12px; right: 8px; top: 102px; font-size: 6.5px; color: var(--mu); }
`);

W7.def('Dismiss Chip', '移除标签',
  'A removed chip leaves a slot of its own width that is also its undo. Nothing shifts under the pointer; the gaps close together once you move away.',
  '移除的标签会留下同样宽度的空位，点击空位即可撤销。指针下的东西不会移动；指针离开后，空位才一起合拢。',
  s => {
    const c = mk(s, W, H, 'dc7');
    c.html(`<span class="hd4">${T('Filters', '筛选条件')}</span><span class="g7s"></span><div class="ca"></div>
      <div class="res"><b class="g7s"></b><span class="g7s"></span></div><span class="st6 g7s"></span>`);
    const ca = c.q('.ca'), cnt = c.q('.hd4 + .g7s'), rn = c.q('.res b'), rl = c.q('.res span'), st = c.q('.st6');
    let items = [], inside = false, kf = 0, kbd = false, lastRm = null;
    const rev = `<svg width="7" height="7" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2L1 4l2 2"/><path d="M1 4h5a3 3 0 0 1 0 6H4"/></svg>`;
    const chipHtml = it => `<span>${L(...TAGS[it.t])}</span><span class="x" role="button" aria-label="${L('Remove', '移除')}">${icon('close', 6, { sw: 3 })}</span>`;
    const make = t => { const el = document.createElement('span'); el.className = 'cp'; const it = { t, el, slot: false, at: 0 }; el.innerHTML = chipHtml(it); return it; };
    const reset = () => { items = TAGS.map((_, t) => make(t)); ca.replaceChildren(...items.map(i => i.el)); lastRm = null; paint(); };
    const live = () => items.filter(i => !i.slot).length;
    const paint = () => {
      const n = live(), nt = String(RES[n]);
      if (rn._v !== nt) roll(rn, nt, +nt > (+rn._v || 0) ? 1 : -1);
      setText(rl, L('results', '条结果'));
      const ct = L(`${n} active`, `${n} 项生效`);
      if (cnt._v !== ct) roll(cnt, ct, 1);
      items.forEach((it, i) => it.el.classList.toggle('k', c.zoomed && kbd && i === kf));
    };
    const say = (en, zh) => setText(st, L(en, zh));
    const remove = i => {
      const it = items[i];
      if (!it || it.slot) return;
      const w = c.rect(it.el).w;
      it.slot = true; it.at = c.now; lastRm = it;
      it.el.style.width = w + 'px';
      it.el.classList.add('slot');
      it.el.setAttribute('role', 'button');
      it.el.setAttribute('aria-label', L(`Undo removing ${TAGS[it.t][0]}`, `撤销移除${TAGS[it.t][1]}`));
      it.el.innerHTML = `<span class="uo">${rev}${w > 34 ? L('Undo', '撤销') : ''}</span><b></b>`;
      say(`Removed “${TAGS[it.t][0]}” · click its place to undo`, `已移除“${TAGS[it.t][1]}” · 点击原位置撤销`);
      paint();
    };
    const undo = it => {
      if (!it || !it.slot) return;
      it.slot = false; it.el.classList.remove('slot', 'wait', 'hov'); it.el.style.width = ''; it.el.removeAttribute('role');
      it.el.innerHTML = chipHtml(it);
      it.el.classList.remove('pop'); void it.el.offsetWidth; it.el.classList.add('pop');
      if (lastRm === it) lastRm = null;
      say(`“${TAGS[it.t][0]}” is back`, `“${TAGS[it.t][1]}”已恢复`);
      paint();
    };
    const collapse = gone => {
      W7.flip(c, () => items.map(i => i.el), () => { gone.forEach(it => it.el.remove()); items = items.filter(i => !gone.includes(i)); }, { dur: 380 });
      if (gone.includes(lastRm)) lastRm = null;
      kf = clamp(kf, 0, items.length - 1);
      say(items.length ? 'Gaps closed' : 'No filters left', items.length ? '空位已合拢' : '没有筛选条件了');
      paint();
    };
    c.frame = () => {
      const due = [];
      items.forEach(it => {
        if (!it.slot) return;
        const u = clamp((c.now - it.at) / KEEP), b = it.el.querySelector('b');
        if (b) b.style.scale = `${1 - u} 1`;
        it.el.classList.toggle('wait', u >= 1);
        if (u >= 1) due.push(it);
      });
      if (due.length && !inside && due.length === items.filter(i => i.slot).length) collapse(due);   // all at once, never under the pointer
    };
    const inR = (p, r, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
    const area = () => { const r = c.rect(ca), last = items.length ? c.rect(items[items.length - 1].el) : r; return { x: r.x, y: r.y, w: r.w, h: Math.max(16, last.y + last.h - r.y) }; };
    c.h.hover = p => {
      inside = inR(p, area(), 5);
      items.forEach(it => {
        const x = it.el.querySelector('.x');
        if (x) x.classList.toggle('hov', inR(p, c.rect(x), 2));
        it.el.classList.toggle('hov', it.slot && inR(p, c.rect(it.el)));
      });
    };
    c.h.leave = () => { inside = false; items.forEach(it => { it.el.classList.remove('hov'); it.el.querySelector('.x')?.classList.remove('hov'); }); };
    c.h.move = c.h.hover;
    c.h.down = p => {
      kbd = false;
      const i = items.findIndex(it => inR(p, c.rect(it.el), 1));
      if (i < 0) return;
      kf = i;
      const it = items[i];
      if (it.slot) { undo(it); return; }
      const x = it.el.querySelector('.x');
      if (inR(p, c.rect(x), 3)) remove(i); else paint();
    };
    c.h.up = p => c.h.hover(p);
    c.h.key = (k, e) => {
      kbd = true; inside = false;
      if (!items.length) return false;
      if (k === 'ArrowRight' || k === 'ArrowLeft') { kf = (kf + (k === 'ArrowRight' ? 1 : items.length - 1)) % items.length; paint(); return true; }
      if (k === 'Backspace' || k === 'Delete') { const it = items[kf]; if (it.slot) undo(it); else { remove(kf); const nx = items.findIndex((j, n) => n > kf && !j.slot); if (nx >= 0) kf = nx; paint(); } return true; }
      if (k === 'Enter' || k === ' ') { const it = items[kf]; if (it.slot) undo(it); else remove(kf); return true; }
      if (k === 'z' || k === 'Z') { if (lastRm) undo(lastRm); else { const sl = items.filter(i => i.slot).sort((a, b) => b.at - a.at)[0]; undo(sl); } return true; }
      return false;
    };
    document.addEventListener('langchange', () => { items.forEach(it => { if (!it.slot) it.el.innerHTML = chipHtml(it); }); cnt._v = null; st._v = null; paint(); say('Remove a few filters', '试着移除几个筛选条件'); });
    reset(); say('Remove a few filters', '试着移除几个筛选条件');

    const xAt = i => c.ctr(items[i].el.querySelector('.x') || items[i].el);
    c.demo(async g => {
      reset(); say('Remove a few filters', '试着移除几个筛选条件');
      await g.wait(900);
      await g.to(...xAt(2)); await g.wait(300); await g.tap(...xAt(2)); await g.wait(700);   // Urgent: its place stays
      await g.tap(...xAt(3)); await g.wait(600);                                             // Mira: nothing moved
      await g.tap(...xAt(5)); await g.wait(1000);
      await g.tap(...c.ctr(items[3].el)); await g.wait(1400);                                // undo Mira
      await g.wait(2600);                                                                    // time is up, but the pointer is still here
      await g.to(70, 112, 700); await g.wait(1800);                                          // leave: the gaps close together
      await g.to(...xAt(0)); await g.tap(...xAt(0)); await g.wait(900);
      await g.tap(...c.ctr(items[0].el)); await g.wait(1600);
    });
  },
  ['Click × on a few chips: each leaves an undo slot and nothing moves. Move away to close the gaps. Keys: ← →, Backspace, Z undo', '点击几个标签的 ×：每个都会留下可撤销的空位，其余标签不动；移开指针后空位合拢。键盘：← →、退格、Z 撤销']);
}
