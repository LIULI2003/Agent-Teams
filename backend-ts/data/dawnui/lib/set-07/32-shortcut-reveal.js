/* 07·32 Shortcut Reveal 快捷键浮现 — hold the modifier and every tool shows its key.
   Problem: keyboard shortcuts live in tooltips and menus nobody reads, so people click for years.
   Mechanism: holding ⌘ (Ctrl on Windows) for a moment raises a key cap above every tool. The delay is
   drawn as a fill under the ⌘ key, and someone who presses a shortcut straight away never sees the
   caps at all, so experts are not slowed down. The caps answer the modifiers held: add Shift and the
   caps that need Shift light up while the others dim. Using a tool with the mouse teaches its
   shortcut in the status line. A shortcut used twice counts as learned and its cap turns quiet.
   ⌘Z undoes a delete. On a touch screen, press and hold the ⌘ key shown in the card. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MODK = MAC ? 'Meta' : 'Control', MODS = MAC ? '⌘' : 'Ctrl', SH = '⇧';
const DELAY = .45, BX = 12, BY = 47, BW = 21, GAP = 26;
const ACT = [
  { k: 'c', s: false, cap: 'C', ic: 'copy', en: 'Copy link', zh: '复制链接' },
  { k: 'd', s: false, cap: 'D', ic: 'star', en: 'Star', zh: '星标' },
  { k: 's', s: false, cap: 'S', ic: 'download', en: 'Download', zh: '下载' },
  { k: 's', s: true, cap: 'S', ic: 'share', en: 'Share', zh: '分享' },
  { k: 'backspace', s: false, cap: '⌫', ic: 'trash', en: 'Delete', zh: '删除' },
];
const capTxt = a => `${MODS}${MAC ? '' : ' '}${a.s ? SH : ''}${a.cap}`;

W7.css(`
.sr7 .fi { position: absolute; left: 12px; top: 12px; width: 18px; height: 22px; border-radius: 3px; display: grid; place-items: center; background: #262626; color: var(--dim); box-shadow: inset 0 0 0 .75px #3a3a3a; transition: opacity .3s; }
.sr7 .fn { position: absolute; left: 35px; top: 13px; font-size: 8px; color: var(--hi); transition: color .3s; }
.sr7 .fn s { text-decoration: none; background: linear-gradient(currentColor, currentColor) 0 55% / 0 .75px no-repeat; transition: background-size .35s var(--out); }
.sr7 .del .fn s { background-size: 100% .75px; }
.sr7 .del .fn, .sr7 .del .fi { opacity: .4; }
.sr7 .fm { position: absolute; left: 35px; top: 24px; font-size: 6.5px; color: var(--mu); display: flex; gap: 3px; align-items: center; }
.sr7 .fm svg { color: var(--hi); transition: scale .3s var(--over), opacity .2s; }
.sr7 .fm svg.off { scale: 0; opacity: 0; }
.sr7 .tool { position: absolute; top: ${BY}px; width: ${BW}px; height: 17px; border-radius: 4px; display: grid; place-items: center; background: #262626; color: var(--tx); box-shadow: inset 0 0 0 .75px #3a3a3a; overflow: hidden; transition: background .15s, scale .1s; }
.sr7 .tool.hit { scale: .88; background: #3a3a3a; }
.sr7 .tool.on { color: var(--hi); }
.sr7 .tool b { position: absolute; left: 0; bottom: 0; height: 1.5px; width: 0; background: var(--hi); }
.sr7 .kc { position: absolute; top: ${BY - 12}px; height: 10px; padding: 0 3px; min-width: 12px; border-radius: 3px; display: grid; place-items: center; font-size: 6px; font-weight: 600; white-space: nowrap; color: #111; background: #ececec; box-shadow: 0 1.5px 0 #8a8a8a; translate: -50% 6px; scale: .5; opacity: 0; transition: translate .28s var(--over), scale .28s var(--over), opacity .16s, background .2s, color .2s, box-shadow .2s; }
.sr7.rv .kc { translate: -50% 0; scale: 1; opacity: 1; }
.sr7.rv .kc.dimk { opacity: .25; }
.sr7 .kc.lrn { background: #3a3a3a; color: var(--dim); box-shadow: 0 1.5px 0 #262626; }
.sr7 .kc.prs { translate: -50% 1.5px !important; box-shadow: 0 0 0 #8a8a8a; }
.sr7 .hk2 { position: absolute; left: 12px; top: 75px; height: 15px; min-width: 18px; padding: 0 4px; border-radius: 4px; display: grid; place-items: center; font-size: 8px; font-weight: 600; color: var(--hi); background: #262626; box-shadow: inset 0 0 0 .75px #4a4a4a, 0 2px 0 #1a1a1a; overflow: hidden; transition: translate .08s, box-shadow .08s; }
.sr7 .hk2.keydn { translate: 0 1.5px; box-shadow: inset 0 0 0 .75px #6a6a6a, 0 .5px 0 #1a1a1a; }
.sr7 .hk2 i { position: absolute; left: 0; bottom: 0; height: 1.5px; width: 0; background: var(--hi); }
.sr7 .hk2 + span { position: absolute; left: 36px; top: 76px; font-size: 6.5px; color: var(--mu); line-height: 1.3; }
.sr7 .sb2 { position: absolute; left: 12px; right: 8px; top: 97px; font-size: 7px; color: var(--tx); }
.sr7 .sb2 kbd { font: inherit; font-size: 6px; font-weight: 600; padding: 0 2.5px; border-radius: 2px; background: #ececec; color: #111; }
.sr7 .lr { position: absolute; left: 12px; top: 108px; font-size: 6px; color: #6a6a6a; }
`);

W7.def('Shortcut Reveal', '快捷键浮现',
  'Hold ⌘ or Ctrl for a moment and a key cap rises above every tool; add Shift and the caps change. Quick shortcuts never trigger the reveal.',
  '按住 ⌘ 或 Ctrl 片刻，每个工具上方都会升起对应的键帽；再按 Shift，键帽随之变化。熟练的快捷操作不会触发提示。',
  s => {
    const c = mk(s, W, H, 'sr7');
    c.html(`<div class="fl2"><span class="fi">${icon('file', 11)}</span><span class="fn"><s>Q3-report.pdf</s></span>
        <span class="fm">2.4 MB · ${T('edited 2 h ago', '2 小时前编辑')} ${icon('star', 7, { fill: 'currentColor', sw: 1.5 })}</span></div>
      ${ACT.map((a, i) => `<span class="tool" role="button" style="left:${BX + i * GAP}px">${icon(a.ic, 10)}<b></b></span><span class="kc g7s" style="left:${BX + i * GAP + BW / 2}px"></span>`).join('')}
      <span class="hk2" role="button">${MODS}<i></i></span><span class="g7s hh"></span>
      <div class="sb2"></div><span class="lr g7s"></span>`);
    const fl = c.q('.fl2'), star = c.q('.fm svg'), tbs = c.qa('.tool'), kcs = c.qa('.kc'), hk = c.q('.hk2'), hkf = c.q('.hk2 i'), hh = c.q('.hh'), sb = c.q('.sb2'), lr = c.q('.lr');
    const uses = ACT.map(() => 0);
    let mod = false, shift = false, t0 = 0, used = false, shown = false, starred = true, deleted = false, ptr = false, dl = null, sbT = 0;
    const say = html => { sb.innerHTML = html; sbT = c.now; if (!W7.rm()) sb.animate([{ opacity: 0, translate: '0 2px' }, { opacity: 1, translate: '0 0' }], { duration: 220 }); };
    const kbd = a => `<kbd>${capTxt(a)}</kbd>`;
    const paintCaps = () => {
      kcs.forEach((e, i) => {
        const a = ACT[i];
        if (e._v !== capTxt(a)) setText(e, capTxt(a));
        e.classList.toggle('dimk', shift !== a.s);
        e.classList.toggle('lrn', uses[i] >= 2);
      });
      const n = uses.filter(u => u >= 2).length;
      setText(lr, n ? L(`${n} of 5 shortcuts learned`, `已掌握 ${n} / 5 个快捷键`) : '');
    };
    const paintFile = () => { fl.classList.toggle('del', deleted); star.classList.toggle('off', !starred); tbs[1].classList.toggle('on', starred); };
    const tap = i => { const b = tbs[i]; b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 120); };
    const run = (i, how) => {
      const a = ACT[i];
      if (deleted && i !== 4) { say(L(`The file is deleted · ${kbd({ s: false, cap: 'Z' })} to undo`, `文件已删除 · ${kbd({ s: false, cap: 'Z' })} 撤销`)); return; }
      tap(i);
      if (how === 'key') { uses[i]++; const e = kcs[i]; e.classList.add('prs'); setTimeout(() => e.classList.remove('prs'), 140); }
      let msg;
      if (i === 0) msg = L('Link copied', '链接已复制');
      if (i === 1) { starred = !starred; msg = starred ? L('Starred', '已加星标') : L('Star removed', '已取消星标'); }
      if (i === 2) { dl = { t0: c.now }; msg = L('Downloading…', '正在下载…'); }
      if (i === 3) msg = L('Share sheet opened', '已打开分享面板');
      if (i === 4) { if (deleted) return; deleted = true; msg = L(`Deleted · ${kbd({ s: false, cap: 'Z' })} to undo`, `已删除 · ${kbd({ s: false, cap: 'Z' })} 撤销`); }
      if (how === 'ptr' && i !== 4) msg += L(` · next time ${kbd(a)}`, ` · 下次可用 ${kbd(a)}`);
      say(msg);
      paintFile(); paintCaps();
    };
    const undo = () => { if (!deleted) return false; deleted = false; paintFile(); say(L('Restored', '已恢复')); return true; };
    const press = () => { if (!mod) { mod = true; t0 = c.now; used = false; hk.classList.add('keydn'); } };
    const release = () => { mod = false; shift = false; ptr = false; hk.classList.remove('keydn'); paintCaps(); };
    c.frame = () => {
      const want = mod && !used && c.now - t0 >= DELAY;
      if (want !== shown) { shown = want; c.root.classList.toggle('rv', shown); }
      hkf.style.width = (mod && !used ? clamp((c.now - t0) / DELAY) * 100 : 0) + '%';
      if (dl) {
        const u = clamp((c.now - dl.t0) / 1.3);
        tbs[2].querySelector('b').style.width = u * 100 + '%';
        if (u >= 1) { dl = null; tbs[2].querySelector('b').style.width = '0'; say(L('Downloaded', '已下载')); }
      }
    };
    c.h.key = (k, e) => {
      if (k === MODK) { press(); return true; }
      if (k === 'Shift') { shift = true; paintCaps(); return mod; }
      const m = e ? (MAC ? e.metaKey : e.ctrlKey) : mod, sh = e ? e.shiftKey : shift;
      if (e && !m && mod) release();
      if (!m) return false;
      const kk = k.toLowerCase();
      if (kk === 'z') { used = true; return undo(); }
      const i = ACT.findIndex(a => a.k === kk && a.s === sh);
      if (i < 0) return false;
      if (!shown) used = true;      // a straight shortcut: no reveal for people who know it
      run(i, 'key');
      return true;
    };
    c.h.keyup = k => {
      if (k === MODK) { release(); return true; }
      if (k === 'Shift') { shift = false; paintCaps(); return false; }
      return false;
    };
    window.addEventListener('blur', () => mod && release());
    const inEl = (p, e, pad = 1) => { const r = c.rect(e); return p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad; };
    c.h.down = p => {
      if (inEl(p, hk, 3)) { ptr = true; press(); return; }
      const i = tbs.findIndex(e => inEl(p, e));
      if (i >= 0) run(i, mod ? 'key' : 'ptr');
    };
    c.h.up = () => { if (ptr) release(); };
    c.h.idle = () => { if (mod) release(); };
    const hint = () => setText(hh, L(`Hold ${MODS} to see shortcuts<br>add ${SH} Shift for more`, `按住 ${MODS} 查看快捷键<br>再按 ${SH} Shift 查看更多`));
    document.addEventListener('langchange', () => { hint(); paintCaps(); sb.innerHTML = ''; });
    hint(); paintCaps(); paintFile();

    c.demo(async g => {
      starred = true; deleted = false; uses.fill(0); release(); paintFile(); paintCaps(); sb.innerHTML = '';
      await g.wait(800);
      await g.tap(...c.ctr(tbs[0])); await g.wait(1300);                      // by mouse: it teaches ⌘C
      await g.to(...c.ctr(hk)); await g.wait(200);
      await g.key(MODK, 900);                                                  // hold: the caps rise
      await g.key('d', 700); await g.key('d', 700);
      await g.key('Shift', 900); await g.keyup('Shift', 500);                  // Shift changes the caps
      await g.key('s', 1600);
      await g.keyup(MODK, 900);
      await g.key(MODK, 120); await g.key('backspace', 250); await g.keyup(MODK, 1200);   // quick: no reveal
      await g.key(MODK, 120); await g.key('z', 200); await g.keyup(MODK, 1200);
      await g.key(MODK, 1000); await g.key('d', 600); await g.key('d', 900); await g.keyup(MODK, 1400);   // ⌘D learned
    });
  },
  [`Hold ${MODS}: caps rise over the tools; add Shift. Try ${MODS}D, ${MODS}S, ${MODS}${SH}S, ${MODS}⌫, ${MODS}Z. Or hold the ${MODS} key in the card`, `按住 ${MODS}：工具上方升起键帽，再加 Shift 试试。可用 ${MODS}D、${MODS}S、${MODS}${SH}S、${MODS}⌫、${MODS}Z，或按住卡片里的 ${MODS} 键`]);
}
