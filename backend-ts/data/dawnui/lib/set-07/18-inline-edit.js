/* 07·18 Inline Edit 就地编辑 — edit a value where it is, and undo it visibly.
   Problem: "Edit" buttons swap the page for a form, and Cancel throws the changes away in one blink,
   so you are never sure what was reverted.
   Mechanism: clicking a value turns that value into a field in place: the text does not move, a frame
   grows around it, and the caret lands between the letters you clicked. Enter (or clicking away) saves:
   the frame closes and a check is drawn. Tab saves and moves to the next value. Esc rewinds: your edit
   is un-typed back to the original, letter by letter, so you watch exactly what is being undone. An
   empty name is refused with a shake. Keyboard: Enter edit / save, ← → Home End, Backspace, Tab, Esc. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const R = [{ en: 'Name', zh: '姓名', d: ['Mia Chen', 'Mia Chen'], req: 1 }, { en: 'Role', zh: '职位', d: ['Product designer', '产品设计师'] }, { en: 'City', zh: '城市', d: ['Lisbon', '里斯本'] }];
const RY = 18, RH = 22, VX = 46;

W7.css(`
.ie7 .ro { position: absolute; left: 10px; right: 10px; height: ${RH - 2}px; border-radius: 5px; transition: background .5s; }
.ie7 .ro.fl { background: #232323; transition: none; }
.ie7 .ro .k { position: absolute; left: 3px; top: 6px; font-size: 6.5px; letter-spacing: .5px; text-transform: uppercase; color: var(--mu); }
.ie7 .v { position: absolute; left: ${VX - 10}px; top: 4px; height: 12px; display: flex; align-items: center; font-size: 8.5px; color: var(--hi); white-space: pre; }
.ie7 .v::before { content: ''; position: absolute; inset: -1px -4px; border-radius: 4px; box-shadow: inset 0 0 0 1px #8a8a8a; background: rgba(255,255,255,.03); opacity: 0; scale: .96 .7; transition: opacity .15s, scale .22s var(--out); pointer-events: none; }
.ie7 .v.ed::before { opacity: 1; scale: 1; }
.ie7 .v.hov:not(.ed) .tx { text-decoration: underline dotted #6a6a6a; text-underline-offset: 2px; }
.ie7 .v.sh { animation: ie7s .3s; }
@keyframes ie7s { 25%, 75% { translate: -2px 0; } 50% { translate: 2px 0; } }
.ie7 .v.rw .tx { color: #bdbdbd; }
.ie7 .v.emp .tx { color: #5a5a5a; font-style: italic; }
.ie7 .crt { position: absolute; top: 1px; width: 1px; height: 10px; background: var(--hi); opacity: 0; transition: left .06s; }
.ie7 .v.ed .crt { opacity: 1; }
.ie7 .ok { position: absolute; left: 100%; margin-left: 6px; top: 1.5px; width: 9px; height: 9px; opacity: 0; transition: opacity .3s; }
.ie7 .ok path { fill: none; stroke: var(--hi); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 10; stroke-dashoffset: 10; }
.ie7 .ok.on { opacity: 1; }
.ie7 .ok.on path { stroke-dashoffset: 0; transition: stroke-dashoffset .3s var(--out) .08s; }
.ie7 .st { position: absolute; left: 13px; right: 10px; top: 90px; font-size: 7px; color: var(--dim); }
.ie7 .hint { position: absolute; left: 13px; right: 10px; top: 104px; font-size: 6.5px; color: #5a5a5a; }
`);

W7.def('Inline Edit', '就地编辑',
  'Click a value to edit it where it stands, with the caret where you clicked. Enter saves with a check; Esc rewinds your edit letter by letter.',
  '点击数值即在原处编辑，光标落在你点的位置。Enter 保存并打勾；Esc 逐字倒带撤回你的修改。',
  s => {
    const c = mk(s, W, H, 'ie7');
    c.html(`${R.map((r, i) => `<div class="ro" style="top:${RY + i * RH}px"><span class="k">${T(r.en, r.zh)}</span>
      <span class="v"><span class="tx"></span><i class="crt"></i><svg class="ok" viewBox="0 0 9 9"><path d="M1.8 4.8l1.9 1.9 3.6-4.2"/></svg></span></div>`).join('')}
      <span class="st g7s"></span><span class="hint">${T('Click a value to edit · Esc to undo', '点击数值编辑 · Esc 撤回')}</span>`);
    const ros = c.qa('.ro'), vs = c.qa('.v'), txs = c.qa('.tx'), crs = c.qa('.crt'), oks = c.qa('.ok'), st = c.q('.st');
    const val = [null, null, null];   // null: the default in the current language
    const shown = i => val[i] ?? L(...R[i].d);
    let ed = null, busy = false, hl = 0;
    const draw = i => {
      const editing = !!ed && ed.i === i, t = editing ? ed.text : shown(i) || L('Add', '添加');
      if (txs[i].textContent !== t) txs[i].textContent = t;
      vs[i].classList.toggle('emp', !editing && !shown(i));
      vs[i].classList.toggle('ed', !!ed && ed.i === i);
      if (ed && ed.i === i) crs[i].style.left = bx(i, ed.caret) - .5 + 'px';
    };
    /* x of the boundary before character n, in logical px from the value's left edge */
    const bx = (i, n) => {
      const node = txs[i].firstChild, vr = vs[i].getBoundingClientRect(), k = W / c.root.getBoundingClientRect().width;
      if (!node || !node.length) return 0;
      const rg = document.createRange();
      if (n <= 0) { rg.setStart(node, 0); rg.setEnd(node, 1); return (rg.getBoundingClientRect().left - vr.left) * k; }
      n = Math.min(n, node.length);
      rg.setStart(node, n - 1); rg.setEnd(node, n);
      return (rg.getBoundingClientRect().right - vr.left) * k;
    };
    const caretAt = (i, x) => {
      const n = txs[i].textContent.length;
      let best = 0, bd = 1e9;
      for (let j = 0; j <= n; j++) { const d = Math.abs(bx(i, j) - x); if (d < bd) { bd = d; best = j; } }
      return best;
    };
    const begin = (i, caret) => {
      if (ed && ed.i !== i) save();
      if (ed) return;
      oks[i].classList.remove('on');
      ed = { i, text: shown(i), orig: shown(i), caret: caret ?? shown(i).length };
      setText(st, ''); draw(i);
    };
    const save = (next = 0) => {
      if (!ed || busy) return;
      const { i, text, orig } = ed;
      if (R[i].req && !text.trim()) { vs[i].classList.remove('sh'); void vs[i].offsetWidth; vs[i].classList.add('sh'); return false; }
      ed = null;
      if (text !== orig) {
        val[i] = text;
        ros[i].classList.add('fl'); requestAnimationFrame(() => requestAnimationFrame(() => ros[i].classList.remove('fl')));
        oks[i].classList.remove('on'); void oks[i].getBoundingClientRect(); oks[i].classList.add('on');
        setTimeout(() => oks[i].classList.remove('on'), 1800);
        setText(st, `✓ ${L(`${R[i].en} saved`, `${R[i].zh}已保存`)}`);
      }
      draw(i);
      if (next) begin((i + next + R.length) % R.length);
      return true;
    };
    /* un-type the edit back to the original, one letter at a time */
    const rewind = async () => {
      if (!ed || busy) return;
      const e = ed, i = e.i;
      busy = true; vs[i].classList.add('rw');
      let p = 0;
      while (p < e.text.length && p < e.orig.length && e.text[p] === e.orig[p]) p++;
      const step = () => new Promise(r => setTimeout(r, W7.rm() ? 0 : 24));
      while (e.text.length > p) { e.text = e.text.slice(0, -1); e.caret = e.text.length; draw(i); await step(); }
      while (e.text.length < e.orig.length) { e.text = e.orig.slice(0, e.text.length + 1); e.caret = e.text.length; draw(i); await step(); }
      busy = false; vs[i].classList.remove('rw');
      ed = null; draw(i);
      setText(st, `↺ ${L('Change undone', '修改已撤回')}`);
    };
    const inV = (p, i) => { const r = c.rect(vs[i]); return p.x >= r.x - 5 && p.x <= Math.max(r.x + r.w, 140) && p.y >= r.y - 4 && p.y <= r.y + r.h + 4; };
    c.h.hover = p => vs.forEach((v, i) => v.classList.toggle('hov', inV(p, i)));
    c.h.leave = () => vs.forEach(v => v.classList.remove('hov'));
    c.h.down = p => {
      if (busy) return;
      const i = vs.findIndex((_, j) => inV(p, j));
      if (i < 0) { if (ed) save(); return; }
      const x = p.x - c.rect(vs[i]).x;
      if (ed && ed.i === i) { ed.caret = caretAt(i, x); draw(i); return; }
      begin(i, 0); ed.caret = caretAt(i, x); draw(i);
    };
    c.h.key = (k, e) => {
      if (busy) return true;
      if (!ed) {
        if (k === 'ArrowDown' || k === 'ArrowUp') { hl = (hl + (k === 'ArrowDown' ? 1 : 2)) % 3; vs.forEach((v, i) => v.classList.toggle('hov', i === hl)); return true; }
        if (k === 'Enter') { begin(hl); return true; }
        return false;
      }
      const t = ed.text, n = ed.caret;
      if (k === 'Enter') { save(); return true; }
      if (k === 'Tab') { save(e?.shiftKey ? -1 : 1); return true; }
      if (k === 'Escape') { rewind(); return true; }
      if (k === 'ArrowLeft') ed.caret = Math.max(0, n - 1);
      else if (k === 'ArrowRight') ed.caret = Math.min(t.length, n + 1);
      else if (k === 'Home') ed.caret = 0;
      else if (k === 'End') ed.caret = t.length;
      else if (k === 'Backspace') { if (n) { ed.text = t.slice(0, n - 1) + t.slice(n); ed.caret = n - 1; } }
      else if (k === 'Delete') ed.text = t.slice(0, n) + t.slice(n + 1);
      else if (k.length === 1 && t.length < 24) { ed.text = t.slice(0, n) + k + t.slice(n); ed.caret = n + 1; }
      else return k.length === 1;
      draw(ed.i);
      return true;
    };
    c.h.idle = () => { if (ed && !busy) save(); };
    document.addEventListener('langchange', () => R.forEach((_, i) => draw(i)));
    R.forEach((_, i) => draw(i));

    const at = (i, n) => [c.rect(vs[i]).x + bx(i, n) + .5, c.rect(vs[i]).cy];
    c.demo(async g => {
      val.fill(null); ed = null; R.forEach((_, i) => draw(i)); setText(st, '');
      await g.wait(800);
      const role = shown(1), cut = role.indexOf(L(' ', '设'));
      await g.tap(...at(1, cut)); await g.wait(500);
      for (const ch of L(' & UX', '与体验')) await g.key(ch, 110);
      await g.wait(500); await g.key('Enter', 1400);
      await g.tap(...at(0, shown(0).length)); await g.wait(400);
      for (let k = 0; k < 4; k++) await g.key('Backspace', 100);
      for (const ch of 'Wong') await g.key(ch, 120);
      await g.wait(800); await g.key('Escape', 1500);
      await g.tap(...at(2, shown(2).length)); await g.wait(300);
      for (let k = shown(2).length; k > 0; k--) await g.key('Backspace', 70);
      for (const ch of L('Porto', '波尔图')) await g.key(ch, 120);
      await g.wait(400); await g.key('Enter', 1300);
      await g.tap(...at(0, shown(0).length)); await g.wait(300);
      for (let k = shown(0).length; k > 0; k--) await g.key('Backspace', 55);
      await g.key('Enter', 700); await g.key('Escape', 2000);
    });
  },
  ['Click a value to edit in place. Enter or Tab saves, Esc rewinds the edit. Keys: ↑ ↓ choose, Enter edit', '点击数值就地编辑。Enter 或 Tab 保存，Esc 倒带撤回。键盘：↑ ↓ 选择，Enter 编辑']);
}
