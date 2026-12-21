/* 07·17 Count Ring 字数环 — a character limit you can feel coming.
   Problem: limits are invisible until exceeded, and then a red number says "too long" without saying
   which words have to go.
   Mechanism: a ring fills as you type. In the last 15 characters it grows and shows the count left;
   past the limit the number goes negative and the text beyond the limit is marked in place, so you see
   exactly what will not fit. The field is a real textarea (so typing, IME, selection and undo are the
   browser's own) with transparent text over a mirror that draws the text and the overflow mark.
   Counting is by what you see, not by code units: an emoji counts once, and CJK characters weigh two,
   as on X. Post is disabled while over the limit. */
{
const { mk, setText, clamp } = W7;
const W = 150, H = 122;
const LIMIT = 60, WARN = 15, CX = 96, CY = 95;
const CJK = /[ᄀ-ᇿ⺀-꓏가-힯豈-﫿︰-﹏＀-￯]/;
const seg = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null;
const graphemes = t => (seg ? [...seg.segment(t)].map(x => x.segment) : [...t]);
const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

W7.css(`
.cr7 .lb { position: absolute; left: 12px; top: 13px; font-size: 7.5px; font-weight: 600; color: var(--tx); }
.cr7 .lb2 { position: absolute; right: 12px; top: 13.5px; font-size: 6.5px; color: var(--mu); }
.cr7 .box { position: absolute; left: 10px; right: 10px; top: 22px; height: 60px; border-radius: 6px; background: var(--s2); box-shadow: inset 0 0 0 .75px var(--ln3); transition: box-shadow .15s; }
.cr7 .box.f { box-shadow: inset 0 0 0 1px #8a8a8a; }
.cr7 .mir, .cr7 textarea { position: absolute; inset: 0; margin: 0; border: 0; padding: 5px 6px; font-family: inherit; font-size: 8px; line-height: 11px; font-weight: 400; letter-spacing: 0; white-space: pre-wrap; overflow-wrap: break-word; word-break: normal; overflow: hidden; box-sizing: border-box; }
.cr7 .mir { color: var(--hi); pointer-events: none; }
.cr7 .mir mark { color: #8a8a8a; background: repeating-linear-gradient(135deg, #3a3a3a 0 1.5px, transparent 1.5px 3.5px); border-radius: 1.5px; text-decoration: line-through; text-decoration-color: #6a6a6a; }
.cr7 .mir .ph { color: #5a5a5a; }
.cr7 textarea { background: transparent; color: transparent; caret-color: #fafafa; resize: none; outline: none; }
.cr7 textarea::selection { background: rgba(255,255,255,.22); color: transparent; }
.cr7 svg.rg { position: absolute; left: ${CX - 11}px; top: ${CY - 11}px; overflow: visible; }
.cr7 .rg .t { fill: none; stroke: #2e2e2e; }
.cr7 .rg .a { fill: none; stroke: var(--hi); stroke-linecap: round; }
.cr7 .rg.over .a { stroke: #8a8a8a; stroke-dasharray: none; }
.cr7 .left { position: absolute; left: ${CX - 11}px; top: ${CY - 5}px; width: 22px; text-align: center; font-size: 7px; font-weight: 600; color: var(--hi); font-variant-numeric: tabular-nums; transition: opacity .15s; }
.cr7 .left.hide { opacity: 0; }
.cr7 .post { position: absolute; right: 10px; top: ${CY - 7.5}px; height: 15px; padding: 0 8px; border-radius: 8px; display: grid; place-items: center; font-size: 7.5px; font-weight: 600; color: #111; background: #ececec; transition: opacity .2s, background .2s, scale .12s; }
.cr7 .post.off { opacity: .3; }
.cr7 .post.prs { scale: .94; }
.cr7 .note { position: absolute; left: 12px; top: ${CY - 4}px; font-size: 6.5px; color: var(--mu); }
.cr7 .flash { animation: cr7f .5s; }
@keyframes cr7f { 30% { background: #3a3a3a; } }
`);

W7.def('Count Ring', '字数环',
  'A post box whose ring fills as you type, counts down near the limit, and marks the exact words that will not fit.',
  '发帖框的圆环随输入填满，临近上限时倒数，超出时直接在文字上标出放不下的部分。',
  s => {
    const c = mk(s, W, H, 'cr7');
    c.html(`<span class="lb">${T('New post', '新帖子')}</span><span class="lb2">${T('Everyone can reply', '所有人可回复')}</span>
      <div class="box"><div class="mir"></div><textarea spellcheck="false" aria-label="Post"></textarea></div>
      <span class="note g7s"></span>
      <svg class="rg" width="22" height="22" viewBox="-11 -11 22 22"><circle class="t"/><circle class="a" transform="rotate(-90)"/></svg>
      <span class="left"></span><div class="post" role="button">${T('Post', '发布')}</div>`);
    const box = c.q('.box'), mir = c.q('.mir'), ta = c.q('textarea'), rg = c.q('.rg'), tr = c.q('.rg .t'), ar = c.q('.rg .a'), num = c.q('.left'), post = c.q('.post'), note = c.q('.note');
    const fill = new W7.Spring(0, .3, .8), rad = new W7.Spring(6, .35, .55);
    let used = 0, dirty = true, pressed = false;
    const weigh = g => (CJK.test(g) ? 2 : 1);
    const update = () => {
      const gs = graphemes(ta.value);
      let w = 0, cut = gs.length;
      gs.forEach((g, i) => { w += weigh(g); if (w > LIMIT && cut === gs.length) cut = i; });
      const ok = gs.slice(0, cut).join(''), over = gs.slice(cut).join('');
      const crossed = (used <= LIMIT) !== (w <= LIMIT) && ta.value;
      used = w;
      mir.innerHTML = ta.value ? `${esc(ok)}${over ? `<mark>${esc(over)}</mark>` : ''}​` : `<span class="ph">${L('What are you working on?', '你在忙什么？')}</span>`;
      mir.scrollTop = ta.scrollTop;
      const left = LIMIT - w;
      fill.to(clamp(w / LIMIT));
      rad.to(left <= WARN ? 8.5 : 6);
      num.textContent = left <= WARN ? String(left) : '';
      num.classList.toggle('hide', left > WARN);
      rg.classList.toggle('over', left < 0);
      post.classList.toggle('off', left < 0 || !w);
      if (crossed && !W7.rm()) rg.animate([{ scale: 1 }, { scale: 1.25 }, { scale: 1 }], { duration: 260, easing: 'ease-out' });
      setText(note, left < 0 ? L(`${-left} over`, `超出 ${-left}`) : '');
      c.root.setAttribute('aria-label', L(`${left} characters left`, `还可输入 ${left} 个字符`));
      dirty = true;
    };
    ta.addEventListener('input', () => { c.takeover(); update(); });
    ta.addEventListener('scroll', () => (mir.scrollTop = ta.scrollTop));
    ta.addEventListener('focus', () => box.classList.add('f'));
    ta.addEventListener('blur', () => box.classList.remove('f'));
    c.frame = dt => {
      if (document.activeElement === ta) c.takeover();      // never type over the user's draft
      const moving = !fill.rest || !rad.rest;
      fill.step(dt); rad.step(dt);
      if (!moving && !dirty) return;
      dirty = false;
      const r = rad.v, C = 2 * Math.PI * r;
      [tr, ar].forEach(e => { e.setAttribute('r', r); e.setAttribute('stroke-width', r > 7 ? 2 : 1.8); });
      ar.setAttribute('stroke-dasharray', `${C * fill.v} ${C}`);
    };
    const inEl = (p, el) => { const r = c.rect(el); return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h; };
    const send = () => {
      if (post.classList.contains('off')) { post.animate?.([{ translate: '-2px 0' }, { translate: '2px 0' }, { translate: '0 0' }], { duration: 200 }); return; }
      box.classList.remove('flash'); void box.offsetWidth; box.classList.add('flash');
      ta.value = ''; used = 0;
      update();
      setText(note, `✓ ${L('Posted', '已发布')}`);
    };
    c.h.down = p => { if (inEl(p, post)) { pressed = true; post.classList.add('prs'); } };
    c.h.up = p => { if (pressed) { pressed = false; post.classList.remove('prs'); if (inEl(p, post)) send(); } else if (inEl(p, box)) ta.focus(); };
    document.addEventListener('langchange', update);
    update();

    const TX = {
      en: ['Shipping the new pricing page today. Thanks to everyone who helped test it!', 37, 'Thank you, testers!'],
      zh: ['今天上线了新的定价页，感谢所有帮忙测试的朋友们！这周末请大家吃饭。', 11, '感谢每一位帮忙测试的朋友！'],
    };
    const set = v => { ta.value = v; update(); };
    c.demo(async g => {
      set('');
      const [full, keep, add] = TX[L('en', 'zh')];
      await g.wait(700);
      await g.to(60, 45); await g.wait(200);
      await g.type(set, full, L(16, 7));
      await g.wait(1400);
      const gs = graphemes(full);
      for (let n = gs.length; n > keep; n--) { set(gs.slice(0, n - 1).join('')); await g.wait(28); }
      await g.wait(300);
      await g.type(v => set(gs.slice(0, keep).join('') + v), add, L(16, 7));
      await g.wait(900);
      await g.tap(...c.ctr(post)); await g.wait(1600);
    });
  },
  ['Type in the box: the ring counts down near the limit and marks what will not fit. CJK counts as two', '在框内输入：临近上限时圆环倒数，超出部分直接标出。中日韩文字按 2 计']);
}
