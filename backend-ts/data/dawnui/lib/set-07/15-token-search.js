/* 07·15 Token Search 范围搜索 — search filters typed as words, kept as tokens.
   Problem: search scopes live in separate dropdowns beside the field, so a query is half typed and half
   clicked, and a typed filter like "in:design" is just text that Backspace eats one letter at a time.
   Mechanism: typing a known key and a colon (in:, from:, is:) turns the text into a token on the spot,
   with its possible values offered in a strip underneath; letters narrow them, ← → choose, Enter or
   Space commits. A token is one unit: the first Backspace selects it, the second removes it, and
   Backspace in an empty value turns it back into plain text. Results re-rank as you type, rows sliding
   to their places. Keyboard: type, ← →, Enter, Backspace, Esc clears. */
{
const { mk, roll, setText, clamp } = W7;
const W = 150, H = 122;
const KEYS = { in: ['Design', 'Eng', 'Sales'], from: ['Mia', 'Leo', 'Ana'], is: ['unread', 'starred'] };
const KZH = { in: '在', from: '来自', is: '状态' };
const VZH = { Design: '设计', Eng: '工程', Sales: '销售', unread: '未读', starred: '星标' };
const D = [['Launch plan', '发布计划', 'Design', 'Mia', 1, 0], ['Q4 roadmap', 'Q4 路线图', 'Eng', 'Leo', 0, 1], ['Brand fonts', '品牌字体', 'Design', 'Ana', 1, 1],
  ['Hiring loop', '招聘流程', 'Eng', 'Mia', 0, 0], ['Pricing page', '定价页', 'Sales', 'Leo', 1, 0], ['Icon set v2', '图标集 v2', 'Design', 'Leo', 0, 0],
  ['API limits', 'API 限额', 'Eng', 'Ana', 1, 0], ['Deal review', '交易复盘', 'Sales', 'Mia', 0, 1]];
const RT = 52, RH = 12.5, SHOW = 4;
const vName = v => L(v, VZH[v] || v);

W7.css(`
.ts7 .fbox { position: absolute; left: 10px; right: 10px; top: 14px; height: 19px; border-radius: 5px; background: var(--s2); box-shadow: inset 0 0 0 1px #8a8a8a; display: flex; align-items: center; gap: 3px; padding: 0 6px; overflow: hidden; white-space: nowrap; font-size: 8px; color: var(--hi); }
.ts7 .fbox > svg { flex: none; color: var(--mu); margin-right: 1px; }
.ts7 .tk { flex: none; height: 12px; padding: 0 4px; border-radius: 3px; display: inline-flex; align-items: center; gap: 2px; background: #2e2e2e; box-shadow: inset 0 0 0 .75px #4a4a4a; font-size: 6.5px; color: var(--mu); animation: ts7in .26s var(--out); transition: box-shadow .15s, background .15s; }
.ts7 .tk b { color: var(--hi); font-weight: 600; }
.ts7 .tk.pend { background: transparent; box-shadow: inset 0 0 0 .75px #8a8a8a; }
.ts7 .tk.sel { background: #e9e9e9; color: #555; box-shadow: none; }
.ts7 .tk.sel b { color: #111; }
.ts7 .tk.out { animation: ts7out .2s forwards; }
@keyframes ts7in { from { scale: .7; opacity: 0; } }
@keyframes ts7out { to { scale: .6; opacity: 0; margin-right: -30px; } }
.ts7 .crt { flex: none; width: 1px; height: 10px; background: var(--hi); margin-left: -2px; }
.ts7 .tx { flex: none; }
.ts7 .pk { position: absolute; left: 10px; right: 10px; top: 37px; height: 12px; display: flex; gap: 3px; align-items: center; opacity: 0; translate: 0 -3px; pointer-events: none; transition: opacity .15s, translate .2s var(--out); }
.ts7 .pk.on { opacity: 1; translate: 0 0; }
.ts7 .pk span { height: 11px; padding: 0 5px; border-radius: 6px; display: inline-flex; align-items: center; font-size: 7px; color: var(--dim); box-shadow: inset 0 0 0 .75px var(--ln3); transition: background .12s, color .12s; }
.ts7 .pk span.hl { background: #e9e9e9; color: #111; box-shadow: none; }
.ts7 .pk span.no { opacity: .3; }
.ts7 .cnt { position: absolute; left: 12px; top: 39px; font-size: 7px; color: var(--mu); transition: opacity .15s; }
.ts7 .cnt.hide { opacity: 0; }
.ts7 .cnt .g7s { color: var(--tx); }
.ts7 .rw { position: absolute; left: 10px; right: 10px; height: ${RH}px; display: flex; align-items: center; gap: 4px; padding: 0 2px; font-size: 8px; color: var(--tx); transition: top .32s var(--out), opacity .2s; }
.ts7 .rw.gone { opacity: 0; pointer-events: none; }
.ts7 .rw i { width: 4px; height: 4px; border-radius: 50%; flex: none; }
.ts7 .rw i.u { background: var(--hi); }
.ts7 .rw small { margin-left: auto; font-size: 6.5px; color: var(--mu); }
.ts7 .keys { position: absolute; left: 10px; bottom: 6px; display: flex; gap: 3px; align-items: center; font-size: 6.5px; color: #5a5a5a; }
.ts7 .keys span { font-family: var(--mono); height: 10px; padding: 0 4px; border-radius: 3px; display: inline-grid; place-items: center; color: var(--dim); box-shadow: inset 0 0 0 .75px var(--ln3); }
.ts7 .empty { position: absolute; left: 0; right: 0; top: 68px; text-align: center; font-size: 7.5px; color: var(--mu); opacity: 0; transition: opacity .2s; }
.ts7 .empty.on { opacity: 1; }
`);

W7.def('Token Search', '范围搜索',
  'Type in:, from: or is: and the filter becomes a token with its values offered underneath. Backspace selects a token, then removes it whole.',
  '输入 in:、from: 或 is:，文字即变成筛选标签，下方给出可选值。退格先选中标签，再整体删除。',
  s => {
    const c = mk(s, W, H, 'ts7');
    c.html(`<div class="fbox">${icon('search', 9, { sw: 2.4 })}<span class="tks"></span><span class="tx"></span><i class="crt"></i></div>
      <div class="pk"></div><div class="cnt"><span class="g7s"></span> <span class="rl2"></span></div>
      ${D.map(d => `<div class="rw"><i class="${d[4] ? 'u' : ''}"></i>${T(d[0], d[1])}<small>${T(d[2], VZH[d[2]])} · ${d[3]}</small></div>`).join('')}
      <div class="empty">${T('No documents match', '没有匹配的文档')}</div>
      <div class="keys">${T('Filters', '筛选')}<span data-k="in">in:</span><span data-k="from">from:</span><span data-k="is">is:</span></div>`);
    const tks = c.q('.tks'), tx = c.q('.tx'), pk = c.q('.pk'), cnt = c.q('.cnt'), num = c.q('.cnt .g7s'), rl2 = c.q('.rl2'), rws = c.qa('.rw'), empty = c.q('.empty'), keyEls = c.qa('.keys span');
    let toks = [], pend = null, text = '', sel = -1, shown = 0;

    const opts = () => (pend ? KEYS[pend.k].filter(v => v.toLowerCase().startsWith(pend.q.toLowerCase()) || vName(v).startsWith(pend.q)) : []);
    const drawField = () => {
      const want = [...toks.map((t, i) => `${t.k}|${t.v}|${i === sel}`), pend ? `${pend.k}|?${pend.q}|p` : ''].join(',');
      if (tks._w !== want) {
        // rebuild without replaying the entry animation on tokens that already existed
        const old = new Map([...tks.children].map(e => [e.dataset.id, e]));
        const ids = [];
        const mkTok = (id, html, cls) => { const e = old.get(id) || Object.assign(document.createElement('span'), { className: 'tk' }); e.dataset.id = id; e.innerHTML = html; e.className = `tk ${cls}`; ids.push(e); };
        toks.forEach((t, i) => mkTok(`${t.k}:${t.v}`, `${t.k}:<b>${vName(t.v)}</b>`, i === sel ? 'sel' : ''));
        if (pend) mkTok(`${pend.k}:?`, `${pend.k}:<b>${pend.q}</b>`, 'pend');
        tks.replaceChildren(...ids);
        tks._w = want;
      }
      tx.textContent = text.replace(/ /g, ' ');
      const o = opts();
      if (pend) { pend.hl = clamp(pend.hl, 0, Math.max(0, o.length - 1)); pk.innerHTML = KEYS[pend.k].map(v => `<span data-v="${v}" class="${v === o[pend.hl] ? 'hl' : ''}${o.includes(v) ? '' : ' no'}">${vName(v)}</span>`).join(''); }
      pk.classList.toggle('on', !!pend);
      cnt.classList.toggle('hide', !!pend);
      const box = c.q('.fbox'), over = box.scrollWidth - box.clientWidth;   // keep the caret in view
      box.scrollLeft = over > 0 ? over : 0;
    };
    const results = () => {
      const q = text.trim().toLowerCase();
      const ok = d => toks.every(t => (t.k === 'in' ? d[2] === t.v : t.k === 'from' ? d[3] === t.v : t.v === 'unread' ? d[4] : d[5])) && (!q || d[0].toLowerCase().includes(q) || d[1].includes(q));
      let k = 0;
      D.forEach((d, i) => {
        const m = ok(d), el = rws[i];
        if (m) { el.style.top = RT + k * RH + 'px'; el.classList.toggle('gone', k >= SHOW); k++; }
        else el.classList.add('gone');
      });
      roll(num, String(k), k >= shown ? 1 : -1); shown = k;
      rl2.textContent = k === 1 ? L('result', '个结果') : L('results', '个结果');
      empty.classList.toggle('on', k === 0);
    };
    const update = () => { drawField(); results(); };
    const begin = k => { pend = { k, q: '', hl: 0 }; sel = -1; update(); };
    const commit = v => { if (!pend) return; const v2 = v ?? opts()[pend.hl]; if (!v2) return; toks = toks.filter(t => t.k !== pend.k); toks.push({ k: pend.k, v: v2 }); pend = null; update(); };
    const removeTok = i => {
      const el = tks.children[i];
      toks.splice(i, 1); sel = -1;
      if (el && !W7.rm()) { el.classList.add('out'); tks._w = null; setTimeout(update, 180); results(); }
      else update();
    };
    const clearAll = () => { toks = []; pend = null; text = ''; sel = -1; update(); };

    c.h.key = k => {
      if (pend) {
        if (k === 'Enter' || k === 'Tab' || k === ' ') { commit(); return true; }
        if (k === 'ArrowRight' || k === 'ArrowLeft') { const n = opts().length; if (n) pend.hl = (pend.hl + (k === 'ArrowRight' ? 1 : n - 1)) % n; update(); return true; }
        if (k === 'Backspace') { if (pend.q) pend.q = pend.q.slice(0, -1); else { text += pend.k; pend = null; } update(); return true; }   // empty value: back to text
        if (k === 'Escape') { pend = null; update(); return true; }
        if (k.length === 1) { pend.q += k; pend.hl = 0; update(); return true; }
        return false;
      }
      if (k === 'Backspace') {
        if (text) text = text.slice(0, -1);
        else if (sel >= 0) { removeTok(sel); return true; }
        else if (toks.length) sel = toks.length - 1;
        update(); return true;
      }
      if (k === 'Escape') { if (sel >= 0) { sel = -1; update(); return true; } if (toks.length || text) { clearAll(); return true; } return false; }
      if (k === 'ArrowLeft' && !text && toks.length) { sel = sel < 0 ? toks.length - 1 : Math.max(0, sel - 1); update(); return true; }
      if (k === 'ArrowRight' && sel >= 0) { sel = sel + 1 < toks.length ? sel + 1 : -1; update(); return true; }
      if (k.length === 1) {
        sel = -1;
        text += k;
        const m = text.match(/(?:^|\s)(in|from|is):$/i);
        if (m) { text = text.slice(0, -m[1].length - 1); begin(m[1].toLowerCase()); return true; }
        update(); return true;
      }
      return false;
    };
    const inEl = (p, el) => { const r = c.rect(el); return r.w && p.x >= r.x - 1 && p.x <= r.x + r.w + 1 && p.y >= r.y - 1 && p.y <= r.y + r.h + 1; };
    c.h.up = p => {
      const ke = keyEls.find(e => inEl(p, e)); if (ke) { if (pend) pend = null; begin(ke.dataset.k); return; }
      const v = pend && c.qa('.pk span').find(e => inEl(p, e)); if (v) { commit(v.dataset.v); return; }
      const ti = [...tks.children].findIndex(e => inEl(p, e) && !e.classList.contains('pend'));
      if (ti >= 0) { sel = sel === ti ? -1 : ti; update(); }
    };
    document.addEventListener('langchange', () => { tks._w = null; update(); });
    update();

    c.demo(async g => {
      clearAll();
      await g.wait(700); await g.to(60, 24); await g.wait(200);
      for (const ch of 'in:') await g.key(ch, 170);
      await g.wait(600); await g.key('d', 600); await g.key('Enter', 900);
      for (const ch of 'from:') await g.key(ch, 140);
      await g.wait(500); await g.key('ArrowRight', 450); await g.key('Enter', 900);
      for (const ch of 'icon') await g.key(ch, 140);
      await g.wait(1000);
      for (let i = 0; i < 4; i++) await g.key('Backspace', 90);
      await g.wait(400); await g.key('Backspace', 700); await g.key('Backspace', 900);
      await g.tap(...c.ctr(keyEls[2])); await g.wait(600);
      await g.tap(...c.ctr(c.q('.pk span'))); await g.wait(1300);
      await g.key('Escape', 1200);
    });
  },
  ['Type in:, from: or is: to make a token; ← → and Enter pick a value; Backspace selects then removes a token', '输入 in:、from: 或 is: 生成标签；← → 和 Enter 选择值；退格先选中再删除标签']);
}
