/* 07·13 Format Mask 格式化输入 — a card field where the format is typeset around you, not typed by you.
   Problem: masked inputs insert spaces and slashes as characters, so the caret jumps, Backspace
   deletes a space instead of a digit, and pasting a number with spaces breaks the mask.
   Mechanism: digits are the only characters. Each one drops into a fixed slot; the grouping is spacing
   between slots, so there is nothing to jump over or delete. The brand is read from the first digits
   and the grouping re-flows to match (Amex is 4 · 6 · 5), the slots sliding to their new places. Pasted
   numbers fly from the clipboard into their slots one after another. The number is checked (Luhn) when
   it is complete; the expiry accepts only real months (typing 4 means 04) and dates still in the future.
   Typing past the end of a field carries on in the next. Keyboard: digits, Backspace, Tab, Ctrl / ⌘ V, Esc. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122, CW = 5.6;
const PAT = { visa: [4, 4, 4, 4], mc: [4, 4, 4, 4], amex: [4, 6, 5], none: [4, 4, 4, 4] };
const BN = { visa: 'VISA', mc: 'MASTERCARD', amex: 'AMEX', none: '' };
const brandOf = s => (/^3[47]/.test(s) ? 'amex' : /^4/.test(s) ? 'visa' : /^(5[1-5]|2[2-7])/.test(s) ? 'mc' : 'none');
const luhn = s => { let t = 0; for (let i = 0; i < s.length; i++) { let d = +s[s.length - 1 - i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } t += d; } return t % 10 === 0; };
const NOWYM = [26, 12];   // the demo's clock: December 2026
const AMEX = '378282246310005';

W7.css(`
.fm7 .lb { position: absolute; font-size: 7px; color: var(--mu); letter-spacing: .3px; }
.fm7 .bd { position: absolute; right: 12px; top: 13px; font-size: 6.5px; font-weight: 700; letter-spacing: .8px; color: var(--hi); }
.fm7 .fx { position: absolute; height: 18px; border-radius: 5px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3); transition: box-shadow .15s; }
.fm7 .fx.on { box-shadow: inset 0 0 0 1px #9a9a9a; }
.fm7 .fx.bad { box-shadow: inset 0 0 0 1px #6a6a6a; background: repeating-linear-gradient(135deg, #1d1d1d 0 3px, #232323 3px 6px); }
.fm7 .fx.sh { animation: fm7s .3s; }
@keyframes fm7s { 25%, 75% { translate: -2px 0; } 50% { translate: 2px 0; } }
.fm7 .sl { position: absolute; top: 0; height: 18px; width: ${CW}px; display: grid; place-items: center; font-family: var(--mono); font-size: 9px; color: var(--hi); transition: left .32s var(--over), opacity .2s; }
.fm7 .sl.ph { color: #4a4a4a; }
.fm7 .sl i { font-style: normal; }
.fm7 .sep { position: absolute; top: 0; height: 18px; display: grid; place-items: center; font-family: var(--mono); font-size: 8px; color: #5a5a5a; }
.fm7 .cr { position: absolute; width: 1px; height: 11px; background: var(--hi); border-radius: 1px; transition: left .12s var(--out), top .2s var(--out), opacity .15s; }
.fm7 .msg { position: absolute; left: 12px; right: 10px; top: 83px; font-size: 7.5px; color: var(--dim); display: flex; align-items: center; gap: 4px; }
.fm7 .msg b { color: var(--hi); font-weight: 600; }
.fm7 .pc { position: absolute; left: 10px; top: 99px; height: 14px; padding: 0 7px; border-radius: 7px; display: flex; align-items: center; gap: 4px; font-size: 7px; color: var(--tx); box-shadow: inset 0 0 0 .75px var(--ln3); transition: background .15s, scale .12s; }
.fm7 .pc.hov { background: var(--s3); }
.fm7 .pc.prs { scale: .95; }
.fm7 .pc .kb { font-family: var(--mono); font-size: 6px; color: var(--mu); }
`);

W7.def('Format Mask', '格式化输入',
  'A card field whose spaces and slashes are layout, not characters: digits drop into slots, the grouping follows the card brand, and pastes fly in.',
  '空格和斜杠是排版而不是字符：数字落进固定的格子，分组随卡种变化，粘贴的数字依次飞入。',
  s => {
    const c = mk(s, W, H, 'fm7');
    const FX = [{ x: 10, y: 22, w: 130, max: 16 }, { x: 10, y: 57, w: 62, max: 4 }, { x: 78, y: 57, w: 62, max: 4 }];
    c.html(`<span class="lb" style="left:12px;top:13px">${T('Card number', '卡号')}</span><span class="bd g7s"></span>
      <span class="lb" style="left:12px;top:48px">${T('Expiry', '有效期')}</span><span class="lb" style="left:80px;top:48px">${T('CVC', '安全码')}</span>
      ${FX.map(f => `<div class="fx" style="left:${f.x}px;top:${f.y}px;width:${f.w}px">${'<span class="sl"><i></i></span>'.repeat(f.max)}</div>`).join('')}
      <i class="cr"></i><div class="msg g7s"></div>
      <div class="pc">${icon('copy', 8, { sw: 2.4 })}${T('Paste test Amex', '粘贴测试卡')}<span class="kb">⌘V</span></div>`);
    const fx = c.qa('.fx'), cr = c.q('.cr'), bd = c.q('.bd'), msg = c.q('.msg'), pc = c.q('.pc');
    const slots = fx.map(f => [...f.querySelectorAll('.sl')]);
    const sep = document.createElement('span'); sep.className = 'sep'; sep.textContent = '/'; fx[1].append(sep);
    const val = ['', '', ''];
    let fi = 0, brand = 'none';
    const pat = i => (i === 0 ? PAT[brand] : i === 1 ? [2, 2] : [brand === 'amex' ? 4 : 3]);
    const max = i => pat(i).reduce((a, b) => a + b, 0);
    const PH = ['•', 'MMYY', '•'];
    const slotX = (i, k) => {
      const p = pat(i), gap = i === 1 ? 9 : 5.5;
      let g = 0, n = 0;
      while (g < p.length - 1 && k >= n + p[g]) { n += p[g]; g++; }
      const tot = max(i) * CW + (p.length - 1) * gap;
      const x0 = i === 0 ? 7 : (FX[i].w - tot) / 2;
      return x0 + k * CW + g * gap;
    };
    const layout = () => {
      fx.forEach((f, i) => {
        const m = max(i);
        slots[i].forEach((sl, k) => {
          sl.style.left = slotX(i, Math.min(k, m - 1)) + 'px';
          sl.style.opacity = k < m ? 1 : 0;
          const ch = val[i][k];
          sl.classList.toggle('ph', ch == null);
          const t = ch ?? (i === 1 ? PH[1][k] : PH[i]);
          const inner = sl.firstChild;
          if (inner.textContent !== t) inner.textContent = t;
        });
        f.classList.toggle('on', i === fi);
      });
      sep.style.left = slotX(1, 2) - 4.5 - 2 + 'px';   // centred in the 9 px gap between month and year
      sep.style.width = '4px';
      const k = Math.min(val[fi].length, max(fi) - 1), after = val[fi].length >= max(fi);
      cr.style.left = FX[fi].x + slotX(fi, k) + (after ? CW + .5 : -.5) + 'px';
      cr.style.top = FX[fi].y + 3.5 + 'px';
      status();
    };
    const status = () => {
      const b = brandOf(val[0]);
      if (b !== brand) { const was = PAT[brand].join(), now = PAT[b].join(); brand = b; if (was !== now) layout(); }
      roll(bd, BN[brand] || '', 1);
      const full0 = val[0].length === max(0), ok0 = full0 && luhn(val[0]);
      fx[0].classList.toggle('bad', full0 && !ok0);
      let m;
      if (full0 && !ok0) m = L('Check the card number', '请检查卡号');
      else if (ok0 && val[1].length === 4 && val[2].length === max(2)) m = `<b>✓</b> ${L('Ready to pay', '可以支付')}`;
      else if (fi === 1) m = L('Month, then year', '先月份，后年份');
      else if (fi === 2) m = brand === 'amex' ? L('4 digits on the front', '卡正面的 4 位数') : L('3 digits on the back', '卡背面的 3 位数');
      else m = val[0].length ? `${val[0].length} / ${max(0)}` : L('Type or paste a number', '输入或粘贴卡号');
      if (msg._v !== m) setText(msg, m);
    };
    const shake = i => { const f = fx[i]; f.classList.remove('sh'); void f.offsetWidth; f.classList.add('sh'); };
    const pop = (i, k, from) => {
      const el = slots[i][k].firstChild;
      if (W7.rm()) return;
      if (from) el.animate([{ transform: `translate(${from[0]}px, ${from[1]}px) scale(.6)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, delay: k * 26, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
      else el.animate([{ transform: 'translateY(45%)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)' });
    };
    /* returns false if the digit was refused */
    const accept = (i, d) => {
      const v = val[i];
      if (i === 1) {
        if (v.length === 0 && d > '1') { val[1] = '0' + d; layout(); pop(1, 0); pop(1, 1); return true; }   // 4 means April
        if (v.length === 1 && ((v === '1' && d > '2') || (v === '0' && d === '0'))) return false;
        if (v.length === 3) {
          const yy = +(v[2] + d), mm = +v.slice(0, 2);
          if (yy < NOWYM[0] || (yy === NOWYM[0] && mm < NOWYM[1])) return false;   // already expired
        }
        if (v.length === 2 && d < String(NOWYM[0])[0]) return false;
      }
      val[i] = v + d;
      layout(); pop(i, val[i].length - 1);
      return true;
    };
    const type = d => {
      if (val[fi].length >= max(fi)) { if (fi < 2) fi++; else { shake(2); return; } }
      if (!accept(fi, d)) { shake(fi); return; }
      if (val[fi].length >= max(fi) && fi < 2 && !(fi === 0 && !luhn(val[0]))) fi++;
      layout();
    };
    const back = () => {
      if (!val[fi].length && fi > 0) fi--;
      val[fi] = val[fi].slice(0, -1);
      if (fi === 1 && val[1] === '0') val[1] = '';
      layout();
    };
    const paste = (text, fromEl) => {
      const d = (text.match(/\d/g) || []).join('');
      if (!d) return;
      val[0] = ''; val[1] = ''; val[2] = '';
      brand = brandOf(d);
      val[0] = d.slice(0, max(0));
      fi = val[0].length === max(0) && luhn(val[0]) ? 1 : 0;
      layout();
      const o = fromEl ? c.rect(fromEl) : { cx: 20, cy: 32 };
      for (let k = 0; k < val[0].length; k++) pop(0, k, [o.cx - (FX[0].x + slotX(0, k) + CW / 2), o.cy - (FX[0].y + 9)]);
    };
    const reset = () => { val[0] = val[1] = val[2] = ''; fi = 0; brand = 'none'; layout(); };

    const inEl = (p, el) => { const r = c.rect(el); return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h; };
    let pressed = false;
    c.h.hover = p => pc.classList.toggle('hov', inEl(p, pc));
    c.h.leave = () => pc.classList.remove('hov');
    c.h.down = p => {
      if (inEl(p, pc)) { pressed = true; pc.classList.add('prs'); return; }
      const i = fx.findIndex(f => inEl(p, f));
      if (i >= 0) { fi = i; if (i > 0 && val[0].length < max(0)) fi = 0; layout(); }
    };
    c.h.up = p => { if (pressed) { pressed = false; pc.classList.remove('prs'); if (inEl(p, pc)) paste(AMEX, pc); } };
    c.h.key = (k, e) => {
      if ((e?.ctrlKey || e?.metaKey) && (k === 'v' || k === 'V')) return false;   // let the real paste event through
      if (/^\d$/.test(k)) { type(k); return true; }
      if (k === 'Backspace') { back(); return true; }
      if (k === 'Tab') { fi = clamp(fi + (e?.shiftKey ? -1 : 1), 0, 2); layout(); return true; }
      if (k === 'Escape' && (val[0] || val[1] || val[2])) { reset(); return true; }
      return k.length === 1;   // swallow letters: digits only
    };
    c.root.addEventListener('paste', e => { e.preventDefault(); paste(e.clipboardData?.getData('text') || ''); });
    document.addEventListener('langchange', () => { msg._v = null; status(); });
    layout();

    c.demo(async g => {
      reset();
      await g.wait(700);
      await g.to(70, 31); await g.down(); await g.up(); await g.wait(200);
      for (const d of '4242424242424242') { await g.key(d, 75 + Math.random() * 60); }
      await g.wait(300);
      await g.key('4', 260); await g.key('2', 140); await g.key('7', 260);
      await g.key('1', 140); await g.key('2', 140); await g.key('3', 140);
      await g.wait(1600);
      await g.tap(...c.ctr(pc)); await g.wait(1300);
      await g.key('1', 200); await g.key('3', 200); await g.key('2', 160); await g.key('9', 300);
      for (const d of '7311') await g.key(d, 150);
      await g.wait(1800);
    });
  },
  ['Type a card number, expiry and CVC; Backspace, Tab, paste a number. Keys: digits, Backspace, Tab, Esc', '输入卡号、有效期和安全码，可退格、Tab 切换、粘贴卡号。键盘：数字、退格、Tab、Esc']);
}
