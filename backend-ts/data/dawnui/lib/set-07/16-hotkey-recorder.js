/* 07·16 Hotkey Recorder 快捷键录制 — a shortcut field that shows what it heard.
   Problem: shortcut fields capture on the first keydown, so holding ⌘ alone records "⌘", a mistake is
   saved before you see it, and clashes with existing shortcuts are found later.
   Mechanism: while recording, each key appears as a key cap and sinks while it is held, so you watch the
   combination being built. Nothing is saved until every key is released. Then the combination is
   checked: it needs a modifier, browser-reserved combinations are refused, and a clash names the
   command that already uses it and points at that row. Only a clean combination is saved. Modifiers
   are always shown in the platform's order (⌃⌥⇧⌘ on a Mac). Keyboard: Enter records, Esc cancels,
   Backspace clears. */
{
const { mk, setText } = W7;
const W = 150, H = 122;
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const PRI = MAC ? 'Meta' : 'Control';
const MODS = ['Control', 'Alt', 'Shift', 'Meta'];   // display order: ⌃⌥⇧⌘ on a Mac, Ctrl Alt Shift Win elsewhere
const GLY = MAC ? { Control: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' } : { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Win' };
const CODE = { Backslash: '\\', Slash: '/', Period: '.', Comma: ',', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`', Space: 'Space', Enter: '↵', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
const keyName = (k, e) => {
  if (MODS.includes(k)) return k;
  const code = e?.code;
  if (code) { if (/^Key[A-Z]$/.test(code)) return code.slice(3); if (/^Digit\d$/.test(code)) return code.slice(5); if (CODE[code]) return CODE[code]; if (/^F\d+$/.test(code)) return code; }
  return CODE[k] || (k.length === 1 ? k.toUpperCase() : k);
};
const combo = (mods, key) => [...MODS.filter(m => mods.includes(m)), key].join('+');
const INUSE = [
  { en: 'Command palette', zh: '命令面板', c: combo([PRI], 'K') },
  { en: 'Toggle sidebar', zh: '切换侧栏', c: combo([PRI], '\\') },
  { en: 'Copy', zh: '复制', c: combo([PRI], 'C') },
];
const RESERVED = ['W', 'T', 'N', 'Q', 'R', 'L'].map(k => combo([PRI], k));

W7.css(`
.hk7 .lb { position: absolute; left: 12px; top: 13px; font-size: 7.5px; color: var(--tx); font-weight: 600; }
.hk7 .lb2 { position: absolute; right: 12px; top: 13.5px; font-size: 6.5px; color: var(--mu); }
.hk7 .well { position: absolute; left: 10px; right: 10px; top: 23px; height: 25px; border-radius: 6px; display: flex; align-items: center; justify-content: center; gap: 3px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3); transition: box-shadow .2s, background .2s; }
.hk7 .well.rec { background: #161616; box-shadow: inset 0 0 0 1px #8a8a8a; }
.hk7 .well.rec::before { content: ''; position: absolute; left: 7px; top: 10px; width: 5px; height: 5px; border-radius: 50%; background: var(--hi); animation: hk7p 1.1s ease-in-out infinite; }
@keyframes hk7p { 50% { opacity: .25; } }
.hk7 .well.sh { animation: hk7s .32s; }
@keyframes hk7s { 25%, 75% { translate: -2.5px 0; } 50% { translate: 2.5px 0; } }
.hk7 .kc { min-width: 15px; height: 15px; padding: 0 3px; border-radius: 3px; display: inline-grid; place-items: center; font-size: 7.5px; font-weight: 600; color: var(--hi); background: #2c2c2c; box-shadow: inset 0 0 0 .75px #4e4e4e, 0 2px 0 #050505; transition: translate .07s, box-shadow .07s, background .1s, opacity .2s; animation: hk7in .16s var(--out); }
.hk7 .kc.held { translate: 0 1.6px; background: #3a3a3a; box-shadow: inset 0 0 0 .75px #7a7a7a, 0 .4px 0 #050505; }
.hk7 .kc.saved { background: #ececec; color: #111; box-shadow: 0 2px 0 #7a7a7a; }
@keyframes hk7in { from { scale: .6; opacity: 0; } }
.hk7 .ph { font-size: 7.5px; color: var(--mu); }
.hk7 .msg { position: absolute; left: 12px; right: 10px; top: 52px; font-size: 7px; color: var(--dim); white-space: nowrap; }
.hk7 .msg b { color: var(--hi); font-weight: 600; }
.hk7 .cap3 { position: absolute; left: 12px; top: 67px; font-size: 6px; letter-spacing: .6px; text-transform: uppercase; color: #5a5a5a; }
.hk7 .ro { position: absolute; left: 10px; right: 10px; height: 13px; display: flex; align-items: center; padding: 0 2px; border-radius: 4px; font-size: 7.5px; color: var(--dim); transition: background .3s, color .3s; }
.hk7 .ro.hit { background: #2c2c2c; color: var(--hi); }
.hk7 .ro span:last-child { margin-left: auto; display: flex; gap: 2px; }
.hk7 .ro kbd { font-family: inherit; min-width: 9px; height: 9px; padding: 0 2px; border-radius: 2px; display: inline-grid; place-items: center; font-size: 6px; color: var(--tx); box-shadow: inset 0 0 0 .75px #4a4a4a; }
`);

W7.def('Hotkey Recorder', '快捷键录制',
  'A shortcut field that shows each key cap sinking as you hold it, saves only on release, and names the command a clash belongs to.',
  '快捷键输入框：按住的每个键帽都会下沉，全部松开才保存，冲突时直接点出占用它的命令。',
  s => {
    const c = mk(s, W, H, 'hk7');
    c.html(`<span class="lb">${T('Focus mode', '专注模式')}</span><span class="lb2">${T('Shortcut', '快捷键')}</span>
      <div class="well" role="button"></div><div class="msg g7s"></div>
      <span class="cap3">${T('In use', '已占用')}</span>
      ${INUSE.map((u, i) => `<div class="ro" style="top:${76 + i * 14}px"><span>${T(u.en, u.zh)}</span><span>${u.c.split('+').map(k => `<kbd>${GLY[k] || k}</kbd>`).join('')}</span></div>`).join('')}`);
    const well = c.q('.well'), msg = c.q('.msg'), rows = c.qa('.ro');
    let bound = combo([PRI, 'Shift'], 'F'), rec = false, held = [], cand = null, lastMsg = null, tried = null;   // tried: the refused attempt, kept on show
    const caps = (keys, downSet, saved) => keys.map(k => `<span class="kc${downSet?.has(k) ? ' held' : ''}${saved ? ' saved' : ''}">${GLY[k] || k}</span>`).join('');
    const say = (key, extra = '') => { lastMsg = [key, extra]; setText(msg, MSG[key](extra)); };
    const MSG = {
      idle: () => L('Click or press Enter to record', '点击或按 Enter 开始录制'),
      hold: () => L('Hold modifiers, then a key', '按住修饰键，再按一个键'),
      saved: () => `<b>✓</b> ${L('Saved', '已保存')}`,
      none: () => L('Shortcut cleared', '已清除快捷键'),
      mod: () => (MAC ? L('Add ⌘, ⌥ or ⌃', '请加上 ⌘、⌥ 或 ⌃') : L('Add Ctrl or Alt', '请加上 Ctrl 或 Alt')),
      res: () => L('Reserved by the browser', '已被浏览器占用'),
      used: n => L(`Already used by <b>${n.en}</b>`, `已被<b>${n.zh}</b>使用`),
    };
    const draw = () => {
      if (rec) {
        const show = cand ? [...MODS.filter(m => cand.mods.includes(m)), cand.key] : held.length ? MODS.filter(m => held.includes(m)) : tried || [];
        well.innerHTML = show.length ? caps(show, new Set(held)) : `<span class="ph">${L('Press a shortcut…', '请按下快捷键…')}</span>`;
      } else well.innerHTML = bound ? caps(bound.split('+'), null, false) : `<span class="ph">${L('None', '未设置')}</span>`;
      well.classList.toggle('rec', rec);
      well.setAttribute('aria-label', L(`Focus mode shortcut: ${bound || 'none'}`, `专注模式快捷键：${bound || '未设置'}`));
    };
    const shake = () => { well.classList.remove('sh'); void well.offsetWidth; well.classList.add('sh'); };
    const start = () => { rec = true; held = []; cand = null; tried = null; rows.forEach(r => r.classList.remove('hit')); say('hold'); draw(); };
    const stop = () => { rec = false; held = []; cand = null; draw(); };
    const judge = () => {
      const cb = combo(cand.mods, cand.key);
      const needsMod = !/^F\d+$/.test(cand.key) && cand.mods.every(m => m === 'Shift');   // Shift alone only types
      const clash = INUSE.findIndex(u => u.c === cb);
      tried = cb.split('+');
      cand = null;
      if (needsMod) { say('mod'); shake(); }
      else if (RESERVED.includes(cb)) { say('res'); shake(); }
      else if (clash >= 0) { say('used', INUSE[clash]); shake(); rows.forEach((r, i) => r.classList.toggle('hit', i === clash)); }
      else {
        bound = cb; rec = false; held = []; tried = null; say('saved'); draw();
        c.qa('.kc').forEach((k, i) => k.animate?.([{ translate: '0 1.6px' }, { translate: '0 0' }], { duration: 220, delay: i * 40, easing: 'cubic-bezier(.3,1.6,.6,1)' }));
        c.qa('.kc').forEach(k => k.classList.add('saved'));
        setTimeout(() => !rec && c.qa('.kc').forEach(k => k.classList.remove('saved')), 900);
        return;
      }
      draw();
    };
    c.h.key = (k, e) => {
      if (!rec) {
        if (k === 'Enter' || k === ' ') { start(); return true; }
        if (k === 'Backspace' || k === 'Delete') { bound = null; say('none'); draw(); return true; }
        return false;
      }
      if (e?.repeat) return true;
      const n = keyName(k, e);
      if (!held.length && (n === 'Escape' || k === 'Escape')) { stop(); say('idle'); return true; }
      if (!held.length && k === 'Backspace') { bound = null; stop(); say('none'); return true; }
      if (!held.includes(n)) held.push(n);
      tried = null;
      if (!MODS.includes(n)) cand = { mods: held.filter(m => MODS.includes(m)), key: n };
      else if (cand) cand = { mods: held.filter(m => MODS.includes(m)), key: cand.key };
      rows.forEach(r => r.classList.remove('hit'));
      draw();
      return true;
    };
    c.h.keyup = (k, e) => {
      if (!rec) return false;
      const n = keyName(k, e);
      held = held.filter(x => x !== n);
      if (MODS.includes(n) && !held.some(x => MODS.includes(x))) held = [];   // macOS drops keyups of keys pressed with ⌘
      if (!held.length && cand) judge(); else draw();
      return true;
    };
    c.h.up = p => { if (p.y > 21 && p.y < 50) { if (rec) { stop(); say('idle'); } else start(); } };
    c.h.idle = () => { if (rec && held.length) { held = []; cand = null; draw(); } };
    document.addEventListener('langchange', () => { if (lastMsg) say(...lastMsg); draw(); });
    say('idle'); draw();

    const press = async (g, keys, hold = 500) => { for (const k of keys) await g.key(k, 140); await g.wait(hold); for (const k of [...keys].reverse()) await g.keyup(k, 90); };
    c.demo(async g => {
      bound = combo([PRI, 'Shift'], 'F'); stop(); say('idle');
      await g.wait(800);
      await g.tap(75, 35); await g.wait(600);
      await press(g, [PRI, 'k']); await g.wait(1300);
      await press(g, [PRI, 'w']); await g.wait(1200);
      await press(g, ['j'], 250); await g.wait(1200);
      await press(g, [PRI, 'Shift', '.'], 700); await g.wait(1800);
    });
  },
  ['Click the field, then hold a combination and release it. Clashes are named. Keys: Enter record, Esc cancel, Backspace clear', '点击输入框，按住组合键后松开；冲突会被点名。键盘：Enter 录制、Esc 取消、退格清除']);
}
