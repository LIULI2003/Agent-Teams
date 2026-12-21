/* 07·14 Ghost Complete 幽灵补全 — autocomplete that stays inside the field.
   Problem: an autocomplete dropdown covers what is underneath, and choosing from it means leaving the
   keyboard's flow for a list.
   Mechanism: the most likely completion (ranked by how often you write to that person) is typed ahead
   in grey after the caret. Tab or → accepts it, and the grey turns white in a sweep. Typing the next
   letter of the suggestion keeps it (you are typing through it); a different letter re-ranks. ↑ ↓ cycle
   the other matches in place. After Backspace no suggestion is offered until you type again, so
   deleting is never undone by the completer (as browser address bars do). Unknown names fall back to
   completing the domain. Enter adds the recipient. Keyboard: letters, Tab / →, ↑ ↓, Backspace, Enter, Esc. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const P = [['Mia Chen', 'mia.chen@studio.io', 9], ['Michael Ross', 'michael.r@acme.com', 6], ['Mia Wong', 'mia@family.me', 4],
  ['Leo Park', 'leo.park@studio.io', 7], ['Lena Kraus', 'lena.k@acme.com', 3], ['Ana Ruiz', 'ana.ruiz@studio.io', 5]];
const DOM = {};
P.forEach(p => { const d = p[1].split('@')[1]; DOM[d] = (DOM[d] || 0) + p[2]; });
const cands = t => {
  if (!t) return [];
  const q = t.toLowerCase();
  let r = P.filter(p => p[1].startsWith(q) && p[1] !== q).sort((a, b) => b[2] - a[2]).map(p => p[1]);
  if (!r.length && q.includes('@')) {
    const [loc, dom] = q.split('@');
    r = Object.keys(DOM).filter(d => d.startsWith(dom) && d !== dom).sort((a, b) => DOM[b] - DOM[a]).map(d => `${loc}@${d}`);
  }
  return r;
};
const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;

W7.css(`
.gc7 .fbox { position: absolute; left: 10px; right: 10px; top: 16px; height: 19px; border-radius: 5px; background: var(--s2); box-shadow: inset 0 0 0 1px #8a8a8a; display: flex; align-items: center; padding: 0 7px; font-size: 8.5px; white-space: nowrap; overflow: hidden; }
.gc7 .fbox.sh { animation: gc7s .3s; }
@keyframes gc7s { 25%, 75% { translate: -2px 0; } 50% { translate: 2px 0; } }
.gc7 .fbox .to { color: var(--mu); font-size: 7.5px; margin-right: 6px; }
.gc7 .ty { color: var(--hi); }
.gc7 .gh { color: #626262; }
.gc7 .gh.in { animation: gc7f .14s; }
@keyframes gc7f { from { opacity: 0; } }
.gc7 .crt { display: inline-block; width: 1px; height: 10px; margin: 0 -.5px; background: var(--hi); vertical-align: -1.5px; }
.gc7 .swp { background: linear-gradient(90deg, #fafafa 50%, #626262 50%); background-size: 200% 100%; background-position: 100% 0; -webkit-background-clip: text; background-clip: text; color: transparent; animation: gc7w .38s var(--out) forwards; }
@keyframes gc7w { to { background-position: 0 0; } }
.gc7 .hint { position: absolute; left: 12px; right: 10px; top: 40px; height: 10px; display: flex; align-items: center; gap: 4px; font-size: 6.5px; color: var(--mu); white-space: nowrap; }
.gc7 .hint kbd { font-family: var(--mono); font-size: 5.5px; padding: 0 3px; height: 8px; display: inline-grid; place-items: center; border-radius: 2px; box-shadow: inset 0 0 0 .75px #5a5a5a, 0 .75px 0 #3a3a3a; color: var(--tx); }
.gc7 .hint .g7n { color: var(--tx); }
.gc7 .rl { position: absolute; left: 10px; right: 10px; top: 63px; display: grid; gap: 3px; }
.gc7 .rc { display: flex; align-items: center; gap: 5px; height: 15px; padding: 0 4px; border-radius: 4px; transition: opacity .25s, background .4s; }
.gc7 .rc.nu { background: #242424; }
.gc7 .rc.out { opacity: 0; }
.gc7 .rc .g7a { width: 12px; height: 12px; font-size: 5.5px; }
.gc7 .rc b { font-size: 8px; font-weight: 600; color: var(--hi); }
.gc7 .rc span { font-size: 6.5px; color: var(--mu); overflow: hidden; text-overflow: ellipsis; }
.gc7 .cap3 { position: absolute; left: 12px; top: 54px; font-size: 6px; letter-spacing: .6px; text-transform: uppercase; color: #5a5a5a; }
`);

W7.def('Ghost Complete', '幽灵补全',
  'Autocomplete without a dropdown: the likeliest address is typed ahead in grey. Tab accepts, typing through refines, ↑ ↓ cycle the rest.',
  '没有下拉框的自动补全：最可能的地址以灰字预先写出。Tab 接受，继续输入即细化，↑ ↓ 切换其他候选。',
  s => {
    const c = mk(s, W, H, 'gc7');
    c.html(`<div class="fbox"><span class="to">${T('To', '收件人')}</span><span class="ty"></span><i class="crt"></i><span class="gh"></span></div>
      <div class="hint"></div><span class="cap3">${T('Recipients', '已添加')}</span><div class="rl"></div>`);
    const box = c.q('.fbox'), ty = c.q('.ty'), gh = c.q('.gh'), hint = c.q('.hint'), rl = c.q('.rl');
    let typed = '', list = [], idx = 0, suppress = false, swept = '';
    const cur = () => (!suppress && list.length ? list[idx] : '');
    const draw = (fade = false) => {
      const g = cur().slice(typed.length);
      if (swept && typed.endsWith(swept)) ty.innerHTML = `${typed.slice(0, -swept.length)}<span class="swp">${swept}</span>`;
      else ty.textContent = typed;
      if (gh.textContent !== g) { gh.textContent = g; if (fade && !W7.rm()) { gh.classList.remove('in'); void gh.offsetWidth; gh.classList.add('in'); } }
      let h;
      if (g) h = `<kbd>Tab</kbd>${L('accept', '接受')}${list.length > 1 ? ` · <kbd>↑↓</kbd><span class="g7n">${idx + 1}/${list.length}</span>` : ''}`;
      else if (EMAIL.test(typed)) h = `<kbd>Enter</kbd>${L('add', '添加')}`;
      else if (suppress && typed) h = L('No suggestion after deleting', '删除后不再自动补全');
      else h = L('Type a name or address', '输入姓名或地址');
      if (hint._h !== h) { hint._h = h; hint.innerHTML = h; }
      c.root.setAttribute('aria-label', L(`To: ${typed}${g ? `, suggestion ${cur()}` : ''}`, `收件人：${typed}${g ? `，建议 ${cur()}` : ''}`));
    };
    const shake = () => { box.classList.remove('sh'); void box.offsetWidth; box.classList.add('sh'); };
    const input = ch => {
      const was = cur();
      typed += ch; suppress = false; swept = '';
      if (was && was.toLowerCase().startsWith(typed.toLowerCase()) && was.length > typed.length) {
        list = cands(typed); idx = Math.max(0, list.indexOf(was)); draw();        // typing through: keep it
      } else { list = cands(typed); idx = 0; draw(true); }
    };
    const accept = () => {
      const g = cur();
      if (!g || g === typed) return false;
      swept = g.slice(typed.length);
      typed = g; list = []; idx = 0;
      draw();
      return true;
    };
    const add = () => {
      if (cur()) accept();
      if (!EMAIL.test(typed)) { shake(); return; }
      const p = P.find(x => x[1] === typed.toLowerCase()) || [typed.split('@')[0].replace(/^\w/, m => m.toUpperCase()), typed, 0];
      if (!P.includes(p)) P.push(p);
      p[2] += 2;  // writing to someone raises their rank
      const el = document.createElement('div');
      el.className = 'rc nu';
      el.innerHTML = `<i class="g7a">${p[0].split(/[\s.]/).map(w => w[0]).join('').slice(0, 2).toUpperCase()}</i><b>${p[0]}</b><span>${p[1]}</span>`;
      W7.flip(c, () => c.qa('.rc:not(.out)'), () => rl.prepend(el), { dur: 280 });
      setTimeout(() => el.classList.remove('nu'), 600);
      const rows = c.qa('.rc:not(.out)');
      rows.slice(3).forEach(r => { r.classList.add('out'); setTimeout(() => r.remove(), 260); });
      typed = ''; list = []; swept = '';
      draw();
    };
    c.h.key = k => {
      if (k.length === 1 && /[\w.@+-]/.test(k)) { input(k.toLowerCase()); return true; }
      if (k === 'Backspace') { if (!typed) return true; typed = typed.slice(0, -1); swept = ''; suppress = true; list = cands(typed); idx = 0; draw(); return true; }
      if (k === 'Tab' || k === 'ArrowRight') { if (accept()) return true; return k === 'Tab'; }
      if ((k === 'ArrowDown' || k === 'ArrowUp') && !suppress && list.length > 1) { idx = (idx + (k === 'ArrowDown' ? 1 : list.length - 1)) % list.length; draw(true); return true; }
      if (k === 'Enter') { add(); return true; }
      if (k === 'Escape' && cur()) { suppress = true; draw(); return true; }
      return false;
    };
    c.h.up = p => { if (p.y > 14 && p.y < 37) accept(); };   // a click on the grey text also accepts it
    document.addEventListener('langchange', () => { hint._h = null; draw(); });
    draw();

    c.demo(async g => {
      rl.replaceChildren(); typed = ''; list = []; swept = ''; suppress = false; draw();
      await g.wait(700);
      await g.to(60, 26); await g.wait(200);
      await g.key('m', 160); await g.key('i', 600);
      await g.key('ArrowDown', 700); await g.key('ArrowDown', 700); await g.key('ArrowUp', 600); await g.key('ArrowUp', 500);
      await g.key('a', 500);
      await g.key('Tab', 700); await g.key('Enter', 900);
      await g.key('l', 500); await g.key('e', 400); await g.key('n', 700);
      await g.key('Tab', 600); await g.key('Enter', 900);
      for (const ch of 'tom@ac') await g.key(ch, 120);
      await g.wait(600); await g.key('Tab', 600); await g.key('Enter', 900);
      for (const ch of 'leo') await g.key(ch, 130);
      await g.wait(300); await g.key('Backspace', 700);
      await g.key('o', 600); await g.key('Tab', 500); await g.key('Enter', 1700);
    });
  },
  ['Type an address: the grey suggestion fills in. Tab or → accepts, ↑ ↓ other matches, Enter adds', '输入地址，灰色建议自动补上。Tab 或 → 接受，↑ ↓ 其他候选，Enter 添加']);
}
