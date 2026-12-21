/* 07·09 Split Button 拆分按钮 — a default action with its alternatives one step away.
   Problem: split buttons hide the alternatives behind a caret that looks like part of the button, and
   choosing an alternative is forgotten the next time.
   Mechanism: when the menu opens, the caret physically separates from the main button (a gap opens and
   the inner corners round), so it reads as its own control. Choosing an option runs it and makes it the
   new default: the main label rolls to the new format. The action shows progress inside the button,
   then a check and the result; clicks during a run are refused with a small shake rather than queued
   silently. Keyboard: Enter runs, ↓ opens, ↑ ↓ Enter choose, Esc closes. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const F = [{ k: 'PNG', kb: 248 }, { k: 'SVG', kb: 36 }, { k: 'PDF', kb: 412 }];
const BY = 30, BX = 22, BW = 82, CW = 22;

W7.css(`
.sb7 .grp { position: absolute; left: ${BX}px; top: ${BY}px; height: 22px; display: flex; gap: 0; transition: gap .28s var(--over); }
.sb7.open .grp { gap: 3px; }
.sb7 .mb, .sb7 .cb { position: relative; height: 22px; display: flex; align-items: center; justify-content: center; overflow: hidden; background: #ececec; color: #111; font-size: 9px; font-weight: 600; transition: border-radius .28s var(--out), background .15s, scale .12s; }
.sb7 .mb { width: ${BW}px; border-radius: 6px 0 0 6px; gap: 4px; }
.sb7 .cb { width: ${CW}px; border-radius: 0 6px 6px 0; box-shadow: inset .75px 0 0 #bdbdbd; }
.sb7.open .mb { border-radius: 6px; }
.sb7.open .cb { border-radius: 6px; box-shadow: none; background: #fafafa; }
.sb7 .cb svg { transition: rotate .28s var(--out); }
.sb7.open .cb svg { rotate: 180deg; }
.sb7 .hov { background: #fafafa; }
.sb7 .prs { scale: .96; }
.sb7 .mb .pg { position: absolute; left: 0; top: 0; bottom: 0; width: 100%; background: #bfbfbf; transform-origin: 0 50%; scale: 0 1; }
.sb7 .mb .lbl { position: relative; display: flex; gap: 3px; align-items: center; }
.sb7 .mb .lbl .g7s { min-width: 18px; }
.sb7 .sh { animation: sb7s .3s; }
@keyframes sb7s { 25%, 75% { translate: -2px 0; } 50% { translate: 2px 0; } }
.sb7 .menu { position: absolute; left: ${BX + BW - 34}px; top: ${BY + 26}px; width: 62px; padding: 3px; border-radius: 6px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3), 0 4px 10px rgba(0,0,0,.45); transform-origin: 85% 0; opacity: 0; scale: .92; translate: 0 -3px; pointer-events: none; transition: opacity .15s, scale .22s var(--out), translate .22s var(--out); }
.sb7.open .menu { opacity: 1; scale: 1; translate: 0 0; }
.sb7 .op { height: 15px; padding: 0 5px; border-radius: 4px; display: flex; align-items: center; justify-content: space-between; font-size: 8.5px; color: var(--tx); }
.sb7 .op small { font-size: 6.5px; color: var(--mu); }
.sb7 .op.hl { background: #e9e9e9; color: #111; }
.sb7 .op.hl small { color: #555; }
.sb7 .res { position: absolute; left: ${BX}px; right: 10px; top: ${BY + 30}px; font-size: 7.5px; color: var(--dim); display: flex; align-items: center; gap: 4px; transition: opacity .2s; }
.sb7.open .res { opacity: 0; }
.sb7 .res i { width: 10px; height: 13px; border-radius: 1.5px; box-shadow: inset 0 0 0 .75px var(--ln3); display: grid; place-items: center; font-style: normal; font-size: 4.5px; color: var(--mu); }
.sb7 .cap2 { position: absolute; left: ${BX}px; top: 16px; font-size: 7px; color: var(--mu); letter-spacing: .6px; text-transform: uppercase; }
`);

W7.def('Split Button', '拆分按钮',
  'A default action with its alternatives one step away. The caret separates when opened, and the format you pick becomes the new default.',
  '默认操作与备选项只差一步：展开时箭头与按钮分离，选中的格式会成为新的默认。',
  s => {
    const c = mk(s, W, H, 'sb7');
    c.html(`<span class="cap2">${T('Frame 12', '画框 12')}</span>
      <div class="grp"><div class="mb" role="button"><i class="pg"></i><span class="lbl"><span class="ic0">${icon('download', 10, { sw: 2.4 })}</span>${T('Export', '导出')} <b class="g7s"></b></span></div>
      <div class="cb" role="button" aria-haspopup="menu">${icon('chevron', 10, { sw: 2.6 })}</div></div>
      <div class="menu" role="menu">${F.map((f, i) => `<div class="op" data-i="${i}" role="menuitem">${f.k}<small>${f.kb} KB</small></div>`).join('')}</div>
      <div class="res"></div>`);
    const mb = c.q('.mb'), cb = c.q('.cb'), pg = c.q('.pg'), fmt = c.q('.lbl .g7s'), res = c.q('.res'), ops = c.qa('.op'), ico = c.q('.ic0');
    let def = 0, open = false, busy = false, hl = -1, prog = 0, run = null;
    setText(fmt, F[def].k);
    cb.setAttribute('aria-label', L('More export formats', '更多导出格式'));

    const setOpen = o => { open = o; c.root.classList.toggle('open', o); hl = o ? def : -1; ops.forEach((x, i) => x.classList.toggle('hl', i === hl)); };
    const exec = i => {
      if (busy) { mb.classList.remove('sh'); void mb.offsetWidth; mb.classList.add('sh'); return; }
      if (i !== def) { roll(fmt, F[i].k, i > def ? 1 : -1); def = i; }
      busy = true;
      run = { t0: c.now, i };
      res.innerHTML = `<span class="mu">${T('Exporting…', '正在导出…')}</span>`;
    };
    c.frame = () => {
      if (!run) return;
      const u = clamp((c.now - run.t0) / .9);
      prog = 1 - Math.pow(1 - u, 2.2);
      pg.style.scale = `${prog} 1`;
      if (u >= 1) {
        const f = F[run.i];
        run = null;
        busy = false;
        ico.innerHTML = icon('check', 10, { sw: 2.6 });
        res.innerHTML = `<i>${f.k}</i><span>frame-12.${f.k.toLowerCase()} · ${f.kb} KB</span>`;
        pg.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, fill: 'forwards' }).onfinish = () => { pg.style.scale = '0 1'; pg.getAnimations().forEach(a => a.cancel()); };
        setTimeout(() => { if (!busy) ico.innerHTML = icon('download', 10, { sw: 2.4 }); }, 1400);
      }
    };
    const inEl = (p, el) => { const r = c.rect(el); return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h; };
    let pressed = null;
    c.h.hover = p => {
      mb.classList.toggle('hov', inEl(p, mb)); cb.classList.toggle('hov', inEl(p, cb));
      if (open) { hl = ops.findIndex(o => inEl(p, o)); if (hl < 0) hl = -1; ops.forEach((x, i) => x.classList.toggle('hl', i === hl)); }
    };
    c.h.down = p => {
      pressed = inEl(p, mb) ? mb : inEl(p, cb) ? cb : open && ops.find(o => inEl(p, o)) || null;
      pressed?.classList.add('prs');
    };
    c.h.move = p => c.h.hover(p);
    c.h.up = p => {
      const was = pressed; pressed?.classList.remove('prs'); pressed = null;
      if (!was || !inEl(p, was)) { if (open && !was) setOpen(false); return; }
      if (was === cb) setOpen(!open);
      else if (was === mb) { setOpen(false); exec(def); }
      else { const i = +was.dataset.i; setOpen(false); exec(i); }
    };
    c.h.leave = () => { mb.classList.remove('hov'); cb.classList.remove('hov'); };
    c.h.key = k => {
      if (open) {
        if (k === 'ArrowDown' || k === 'ArrowUp') { hl = (hl + (k === 'ArrowDown' ? 1 : 2)) % 3; ops.forEach((x, i) => x.classList.toggle('hl', i === hl)); return true; }
        if (k === 'Enter' || k === ' ') { const i = hl; setOpen(false); exec(i < 0 ? def : i); return true; }
        if (k === 'Escape') { setOpen(false); return true; }
        return false;
      }
      if (k === 'ArrowDown') { setOpen(true); return true; }
      if (k === 'Enter' || k === ' ') { exec(def); return true; }
      return false;
    };

    c.demo(async g => {
      await g.wait(700);
      await g.tap(...c.ctr(mb)); await g.wait(1500);
      await g.tap(...c.ctr(cb)); await g.wait(500);
      await g.to(...c.ctr(ops[1])); await g.wait(300);
      await g.tap(...c.ctr(ops[1])); await g.wait(1600);
      await g.tap(...c.ctr(mb)); await g.wait(200); await g.tap(...c.ctr(mb)); await g.wait(1500);
      await g.tap(...c.ctr(cb)); await g.wait(400);
      await g.tap(...c.ctr(ops[0])); await g.wait(1800);
    });
  },
  ['Click Export to run the default; open the caret to pick another format, which becomes the default', '点击“导出”执行默认格式；展开箭头选择其他格式，它会成为新的默认']);
}
