/* DawnUI — shared core.
   Helpers used by every set, the EN/中文 switch, the set registry (set files register themselves
   with UIM.addSet()) and the click-to-zoom viewer. */

// ---------- helpers ----------
const $ = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};
const ICONS = {
  home: '<path d="M4 11l8-6.5 8 6.5v8.5a.5.5 0 0 1-.5.5H15v-6H9v6H4.5a.5.5 0 0 1-.5-.5z"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  heart: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.3a4.2 4.2 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z"/>',
  user: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20c1-4 4-5.5 7-5.5s6 1.5 7 5.5"/>',
  bookmark: '<path d="M6.5 3.5h11v17l-5.5-4.5-5.5 4.5z"/>',
  share: '<path d="M12 15V3.5M7.5 8L12 3.5 16.5 8M5 13v7h14v-7"/>',
  trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.8 1.8H4.2z"/><path d="M10 21a2 2 0 0 0 4 0"/>',
  plane: '<path d="M21 3L3 10.5l7.2 3.3L13.5 21z"/><path d="M21 3L10.2 13.8"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  play: '<path d="M8 5.5v13a1 1 0 0 0 1.5.9l10.4-6.5a1 1 0 0 0 0-1.7L9.5 4.6A1 1 0 0 0 8 5.5z"/>',
  pause: '<rect x="5.5" y="4.5" width="4.5" height="15" rx="1.2"/><rect x="14" y="4.5" width="4.5" height="15" rx="1.2"/>',
  bag: '<path d="M5.5 8h13l-1 12.5h-11z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V5.5a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  cloud: '<path d="M7 18.5h10a4 4 0 0 0 .6-8 5.5 5.5 0 0 0-10.7 1.3A3.4 3.4 0 0 0 7 18.5z"/>',
  up: '<path d="M12 17V8M8 11.5L12 7.5l4 4"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/>',
  chevron: '<path d="M6 9.5l6 6 6-6"/>',
  chevL: '<path d="M15 5l-7 7 7 7"/>',
  chevR: '<path d="M9 5l7 7-7 7"/>',
  expand: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  bolt: '<path d="M13 2.5L5 13.5h6l-1 8 8-11h-6z"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
};
const icon = (n, s = 16, o = {}) =>
  `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="${o.fill || 'none'}" stroke="${o.stroke || 'currentColor'}" stroke-width="${o.sw || 2}" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (n, not) => { let v; do v = Math.floor(Math.random() * n); while (v === not); return v; };
const every = (ms, fn) => setInterval(fn, ms);
const forever = fn => (async () => { for (;;) await fn(); })();
const SPRING = 'cubic-bezier(.34,1.56,.64,1)';
const easeInOut = p => (p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);
const pad2 = n => String(n).padStart(2, '0');

/* Move a pill with a "worm" stretch: the leading edge moves fast and the trailing
   edge follows later with a spring. L/R are CSS left/right in px. */
function stretch(el, L, R, dir, fast = .28, slow = .5, extra = '') {
  const e = 'cubic-bezier(.5,0,.2,1)';
  const lead = dir > 0 ? 'right' : 'left', trail = dir > 0 ? 'left' : 'right';
  el.style.transition = `${lead} ${fast}s ${e}, ${trail} ${slow}s ${SPRING} .08s${extra ? ', ' + extra : ''}`;
  el.style.left = L + 'px';
  el.style.right = R + 'px';
}

// ---------- language ----------
let LANG = localStorage.getItem('uim-lang') || (navigator.language.startsWith('zh') ? 'zh' : 'en');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/* Bilingual text as HTML: switches automatically when the language changes. */
const T = (en, zh) => `<span data-en="${esc(en)}" data-zh="${esc(zh)}">${esc(LANG === 'zh' ? zh : en)}</span>`;
/* Plain string in the current language, for text a component sets at runtime. */
const L = (en, zh) => (LANG === 'zh' ? zh : en);

// ---------- set registry + per-set animation ticks ----------
const UIM = { sets: [], active: null, building: null };
UIM.addSet = meta => {
  const set = { ...meta, items: [], grid: null };
  UIM.sets.push(set);
  // how: optional [en, zh] — how to operate an interactive component, shown in the zoom viewer
  return (en, zh, dEn, dZh, build, how) => set.items.push({ en, zh, dEn, dZh, build, how });
};

/* rAF callbacks belong to the set being built and only run while that set is shown. */
const ticks = [];
const tick = fn => ticks.push({ fn, set: UIM.building });
requestAnimationFrame(function frame(now) {
  const t = now / 1000;
  for (const k of ticks) if (k.set === UIM.active) k.fn(t);
  requestAnimationFrame(frame);
});

// ---------- zoom viewer ----------
/* The live component is moved into the viewer (so its animation keeps its state and
   timers), scaled up with CSS zoom, and moved back into its card on close. */
const Z = {
  open: false, set: null, i: 0,
  el: document.getElementById('zoom'),
  box: document.querySelector('#zoom .z-stage'),
  inner: document.querySelector('#zoom .z-inner'),
};

function lend() {
  const it = Z.set.items[Z.i];
  it.card.classList.add('lent');
  if (it.previewOnly) it.stage.inert = false;
  Z.inner.replaceChildren(it.stage);
}
function giveBack() {
  const it = Z.set.items[Z.i];
  if (it.previewOnly) it.stage.inert = true;
  it.card.insertBefore(it.stage, it.card.querySelector('.label'));
  it.card.classList.remove('lent');
}
function fillZoomInfo() {
  const it = Z.set.items[Z.i];
  Z.el.querySelector('.z-num').textContent = `${setNo(Z.set)} · ${pad2(Z.i + 1)} / ${Z.set.items.length}`;
  Z.el.querySelector('.z-title').textContent = L(it.en, it.zh);
  Z.el.querySelector('.z-alt').textContent = LANG === 'zh' ? it.en : it.zh;
  Z.el.querySelector('.z-desc').textContent = L(it.dEn, it.dZh);
  const how = Z.el.querySelector('.z-how');
  if (how) { how.hidden = !it.how; how.textContent = it.how ? L(...it.how) : ''; }
}
function fitZoom() {
  const r = Z.box.getBoundingClientRect();
  Z.inner.style.zoom = Math.max(1, Math.min(r.width / 172, r.height / 146));
}
function openZoom(set, i) {
  const wasOpen = Z.open;
  if (wasOpen) giveBack();
  Object.assign(Z, { set, i, open: true });
  lend();
  fillZoomInfo();
  Z.el.hidden = false;
  fitZoom();
  if (!wasOpen) {
    Z.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    Z.el.querySelector('.z-panel').animate(
      [{ opacity: 0, transform: 'translateY(14px) scale(.96)' }, { opacity: 1, transform: 'none' }],
      { duration: 320, easing: 'cubic-bezier(.2,.9,.3,1.15)' });
    Z.el.querySelector('.z-close').focus({ preventScroll: true });
  } else {
    Z.inner.animate([{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'ease-out' });
  }
}
function closeZoom() {
  if (!Z.open) return;
  giveBack();
  Z.open = false;
  Z.el.hidden = true;
  Z.set.items[Z.i].card.focus({ preventScroll: true });
}
const step = d => Z.open && openZoom(Z.set, (Z.i + d + Z.set.items.length) % Z.set.items.length);

// ---------- set numbers + language switch ----------
/* Set IDs in URLs and storage are independent of their public display numbers. */
const setNo = set => set.no || set.id;

/* Switch the whole page between English and 中文; the language buttons of a page call this. */
function applyLang(lang) {
  LANG = lang;
  localStorage.setItem('uim-lang', lang);
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.querySelectorAll('[data-en]').forEach(e => (e.textContent = e.dataset[lang]));
  document.querySelectorAll('#langSeg button').forEach(b => b.classList.toggle('on', b.dataset.lang === lang));
  if (Z.open) fillZoomInfo();
  document.dispatchEvent(new Event('langchange'));
}
