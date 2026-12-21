/* Set 08 — Essentials: 36 everyday UI components in the manner of sets 04 and 05.
   One element and one motion per card. Every card plays on its own; in the zoom viewer a click
   does the component's one job. Classes start with e8- so no older rule can reach them.
   def(enName, zhName, enDescription, zhDescription, build, how) — build(stage) fills the card. */
{
const def = UIM.addSet({
  id: '08',
  no: '05',
  name: { en: 'Essentials', zh: '精简' },
  sub: { en: '36 Components', zh: '36 个组件' },
  tag: { en: 'EVERYDAY UI', zh: '常用界面' },
  credit: {
    en: 'Essentials · 36 everyday UI components · plain HTML / CSS / JS',
    zh: '精简 · 36 个常用界面组件 · 纯 HTML / CSS / JS',
  },
});

const now = () => performance.now();
const clamp01 = v => Math.max(0, Math.min(1, v));
const zoomed = s => !!s.closest('#zoom');
/* fn(e) runs on a click, but only in the zoom viewer: in a tile a click opens the viewer. */
const onTap = (s, fn) => s.addEventListener('click', e => { if (zoomed(s)) fn(e); });
/* step(false) plays every ms; a click runs step(true, e) and the loop waits 5 s before it carries on. */
function run(s, ms, step) {
  let hold = 0;
  every(ms, () => { if (now() > hold) step(false); });
  onTap(s, e => { hold = now() + 5000; step(true, e); });
}
/* Share of el's width at the pointer (works under the viewer's CSS zoom). */
const fracX = (el, e) => { const r = el.getBoundingClientRect(); return clamp01((e.clientX - r.left) / r.width); };
/* Start every CSS animation inside el from the beginning. */
const restart = el => el.getAnimations({ subtree: true }).forEach(a => (a.currentTime = 0));
/* Roll the number in box (class e8-roll) to v; d = 1 rolls up, -1 down. */
function roll(box, v, d = 1) {
  const o = box.lastElementChild, n = $('span', '', String(v));
  box.append(n);
  const e = { duration: 320, easing: 'cubic-bezier(.3,.7,.3,1)' };
  o.animate([{ transform: 'none' }, { transform: `translateY(${-d * 100}%)`, opacity: 0 }], e).onfinish = () => o.remove();
  n.animate([{ transform: `translateY(${d * 100}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], e);
}
const later = () => { let ts = []; return { at: (ms, f) => ts.push(setTimeout(f, ms)), clear: () => { ts.forEach(clearTimeout); ts = []; } }; };

// 01
def('Follow Button', '关注按钮',
  'The plus turns into a check and the button springs to fit the new word.',
  '加号变成对勾，按钮宽度随新文字弹性收放。',
  s => {
    const b = $('div', 'e8 e8-fo', `<svg viewBox="0 0 24 24" width="15" height="15"><path d="M12 5L12 19M5 12L19 12"/></svg>
      <span class="e8-fo-a">${T('Follow', '关注')}</span><span class="e8-fo-b">${T('Following', '已关注')}</span>`);
    s.append(b);
    const p = b.querySelector('path');
    run(s, 1900, () => {
      const w0 = b.offsetWidth;
      const on = b.classList.toggle('on');
      p.style.d = on ? 'path("M5 12.5L9.5 17M9.5 17L19 7.5")' : '';
      b.animate([{ width: w0 + 'px' }, { width: b.offsetWidth + 'px' }], { duration: 520, easing: SPRING });
      b.animate([{ transform: 'scale(.93)' }, { transform: 'none' }], { duration: 320, easing: 'ease-out' });
    });
  }, ['Click to follow or unfollow.', '点击关注或取消关注。']);

// 02
def('Newton Dots', '牛顿摆',
  'A loader with weight: the end dots swing out and knock in turn while the middle ones only shiver.',
  '有重量感的加载：两端的圆点轮流摆出、撞击，中间的只轻轻一颤。',
  s => {
    const xs = [31, 43, 55, 67, 79];
    s.innerHTML = `<svg class="e8 e8-nw" viewBox="0 0 110 90" width="110" height="90"><path class="bar" d="M19 8H91"/>${xs.map((x, i) =>
      `<g class="${i === 0 ? 'l' : i === 4 ? 'r' : 'm'}" style="transform-origin:${x}px 8px"><path d="M${x} 8V56"/><circle cx="${x}" cy="62" r="6"/></g>`).join('')}</svg>`;
    const root = s.firstElementChild;
    let t;
    onTap(s, () => { root.classList.add('hard'); clearTimeout(t); t = setTimeout(() => root.classList.remove('hard'), 3900); });
  }, ['Click for a harder knock.', '点击用力撞一下。']);

// 03
def('Password Strength', '密码强度',
  'As the password grows, the meter fills one segment at a time and brightens from weak to strong.',
  '密码变长时，强度条逐段填满，由弱到强逐渐变亮。',
  s => {
    const w = $('div', 'e8 e8-pw', '<div class="e8-pw-f"><span></span><i></i></div><div class="e8-pw-m"><b></b><b></b><b></b><b></b></div>');
    s.append(w);
    const dots = w.querySelector('span'), segs = [...w.querySelectorAll('b')];
    const level = n => (n >= 11 ? 4 : n >= 8 ? 3 : n >= 5 ? 2 : n >= 1 ? 1 : 0);
    let n = 0;
    const show = () => {
      dots.textContent = '•'.repeat(Math.min(n, 12));
      const lv = level(Math.min(n, 12));
      w.dataset.lv = lv;
      segs.forEach((b, i) => {
        if (i < lv && !b.classList.contains('on')) b.animate([{ transform: 'scaleY(2.4)' }, { transform: 'none' }], { duration: 380, easing: SPRING });
        b.classList.toggle('on', i < lv);
      });
    };
    every(190, () => { n = n >= 21 ? 0 : n + 1; show(); }); // types 12 characters, holds, clears
    onTap(s, () => { n = 0; show(); });
  }, ['Click to type it again.', '点击重新输入。']);

// 04
def('Badge', '角标',
  'The count grows with each notification, then the badge pops away when it is read.',
  '每来一条通知计数就长大一点，读过后角标啪地消失。',
  s => {
    const w = $('div', 'e8 e8-bd', `${icon('bell', 42, { sw: 1.7 })}<b class="e8-roll"><span>1</span></b>${'<i></i>'.repeat(5)}`);
    s.append(w);
    const b = w.querySelector('b'), drops = [...w.querySelectorAll('i')];
    let n = 0, k = 0;
    const add = () => {
      n++;
      if (n === 1) { b.lastElementChild.textContent = '1'; } else roll(b, n);
      b.classList.add('on');
      b.style.transform = `scale(${1 + (n - 1) * .1})`;
    };
    const pop = () => {
      n = 0;
      b.classList.remove('on');
      b.style.transform = '';
      drops.forEach((d, i) => {
        const a = -Math.PI / 2 + (i - 2) * .6;
        d.animate([
          { transform: 'none', opacity: 1 },
          { transform: `translate(${Math.cos(a) * 15}px,${Math.sin(a) * 15}px) scale(.9)`, opacity: 1, offset: .4 },
          { transform: `translate(${Math.cos(a) * 22}px,${Math.sin(a) * 6 + 24}px) scale(.3)`, opacity: 0 }],
        { duration: 720, delay: 120, easing: 'cubic-bezier(.3,.6,.6,1)' });
      });
    };
    run(s, 650, user => {
      if (user) { if (n) pop(); else add(); return; }
      k = (k + 1) % 8;
      if (k >= 1 && k <= 3) add(); else if (k === 5 && n) pop();
    });
  }, ['Click to read, or to bring a new one.', '点击标为已读，或来一条新通知。']);

// 05
def('Bottom Sheet', '底部弹层',
  'A sheet rises from the bottom, snaps to half height, then to full, while the page behind dims.',
  '弹层从底部升起，先停在一半，再到全屏，背后的页面随之变暗。',
  s => {
    const w = $('div', 'e8 e8-bs', `<div class="e8-bs-c">${'<i></i>'.repeat(5)}</div><div class="e8-bs-d"></div><div class="e8-bs-s"><b></b><i></i><i></i><i></i></div>`);
    s.append(w);
    const H = [0, .5, .88];
    let k = 0;
    run(s, 1300, () => { k = (k + 1) % 3; w.style.setProperty('--h', H[k]); });
  }, ['Click to move the sheet one step.', '点击让弹层移动一档。']);

// 06
def('Mic Mute', '麦克风静音',
  'A slash draws across the mic and the live level bars fall to rest.',
  '斜线划过麦克风，跳动的音量条随之落下。',
  s => {
    const w = $('div', 'e8 e8-mic', `<div class="e8-mic-b">${icon('mic', 26, { sw: 1.9 })}<svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 4L20 20" pathLength="1"/></svg></div><div class="e8-mic-l">${'<i></i>'.repeat(5)}</div>`);
    s.append(w);
    const bars = [...w.querySelectorAll('.e8-mic-l i')];
    let muted = false;
    tick(t => {
      if (muted) return;
      bars.forEach((b, i) => {
        const v = Math.abs(Math.sin(t * (3.1 + i * .7) + i * 1.3) * Math.sin(t * 1.7 + i));
        b.style.height = (4 + v * 18).toFixed(1) + 'px';
      });
    });
    run(s, 2200, () => {
      muted = !muted;
      w.classList.toggle('off', muted);
      if (muted) bars.forEach(b => (b.style.height = ''));
    });
  }, ['Click to mute or unmute.', '点击静音或取消静音。']);

// 07
def('Pin Drop', '地图选点',
  'The map moves under a lifted pin; when it stops, the pin drops and rings the spot.',
  '地图在抬起的图钉下移动；停下时图钉落下，地面泛起一圈。',
  s => {
    const blocks = [[80, 70, 40, 26], [190, 90, 50, 40], [20, 150, 40, 36], [120, 150, 46, 30], [200, 20, 40, 30], [20, 80, 36, 40], [120, 10, 40, 30]]
      .map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4"/>`).join('');
    const w = $('div', 'e8 e8-pd', `<svg class="e8-pd-m" viewBox="0 0 260 200" width="260" height="200">${blocks}<path d="M0 60H260M0 140H260M70 0V200M180 0V200M0 20L260 190"/></svg>
      <i class="e8-pd-r"></i><i class="e8-pd-sh"></i><svg class="e8-pd-p" viewBox="0 0 24 32" width="26" height="34"><path d="M12 31C12 31 2 19 2 11.5a10 10 0 0 1 20 0C22 19 12 31 12 31z"/><circle cx="12" cy="11.5" r="3.8"/></svg>`);
    s.append(w);
    const map = w.firstElementChild, ring = w.querySelector('.e8-pd-r');
    map.style.transform = 'translate(-68px,-52px)';
    run(s, 2600, () => {
      w.classList.add('up');
      map.style.transform = `translate(${Math.round(-15 - Math.random() * 115)}px,${Math.round(-10 - Math.random() * 90)}px)`;
      setTimeout(() => {
        w.classList.remove('up');
        ring.animate([{ transform: 'scale(.2)', opacity: .9 }, { transform: 'scale(1.7)', opacity: 0 }], { duration: 700, delay: 140, easing: 'ease-out' });
      }, 1000);
    });
  }, ['Click to move the map and drop again.', '点击移动地图并重新落点。']);

// 08
def('Story Bars', '故事进度',
  'Segments fill one after another; each new story arrives with a small jump.',
  '分段依次填满，每个新故事都带着轻轻一跳出现。',
  s => {
    const N = 4;
    const w = $('div', 'e8 e8-st', `<div class="e8-st-bars">${'<b><i></i></b>'.repeat(N)}</div><div class="e8-st-art"><i></i><b></b><b></b></div>`);
    s.append(w);
    const fills = [...w.querySelectorAll('.e8-st-bars i')], art = w.querySelector('.e8-st-art');
    let k = -1, timer;
    const go = () => {
      k = (k + 1) % N;
      fills.forEach((f, i) => { f.style.transition = 'none'; f.style.width = i < k ? '100%' : '0%'; });
      void w.offsetWidth;
      fills[k].style.transition = 'width 1.6s linear';
      fills[k].style.width = '100%';
      art.dataset.k = k;
      art.animate([{ transform: 'scale(.93)', opacity: .3 }, { transform: 'none', opacity: 1 }], { duration: 420, easing: SPRING });
      clearTimeout(timer);
      timer = setTimeout(go, 1750);
    };
    go();
    onTap(s, go);
  }, ['Click to skip to the next story.', '点击跳到下一个故事。']);

// 09
def('Emoji Reactions', '表情回应',
  'Reactions pop up in a wave, one grows under the pointer, and the chosen one flies down to the message.',
  '表情波浪式弹出，指到的那个放大，选中的飞落到消息上。',
  s => {
    const E = ['👍', '❤️', '😂', '😮', '😢'];
    const w = $('div', 'e8 e8-er', `<div class="e8-er-bar">${E.map(e => `<span>${e}</span>`).join('')}</div><div class="e8-er-msg"><i></i><i></i><b></b></div>`);
    s.append(w);
    const bar = w.firstElementChild, msg = w.querySelector('.e8-er-msg'), items = [...bar.children], chip = msg.querySelector('b');
    let k = 0, busy = false;
    const play = async p => {
      if (busy) return;
      busy = true;
      w.classList.add('open');
      items.forEach((it, i) => it.animate([{ transform: 'translateY(10px) scale(.3)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, delay: i * 45, easing: SPRING, fill: 'backwards' }));
      await sleep(560);
      for (let i = 0; i <= p; i++) { items.forEach((it, j) => it.classList.toggle('hov', j === i)); await sleep(150); }
      await sleep(260);
      const it = items[p], f = $('span', 'e8-er-fly', E[p]);
      const x0 = bar.offsetLeft + it.offsetLeft, y0 = bar.offsetTop + it.offsetTop;
      const dx = msg.offsetLeft + chip.offsetLeft + chip.offsetWidth / 2 - (x0 + it.offsetWidth / 2);
      const dy = msg.offsetTop + chip.offsetTop + chip.offsetHeight / 2 - (y0 + it.offsetHeight / 2);
      Object.assign(f.style, { left: x0 + 'px', top: y0 + 'px' });
      w.append(f);
      it.classList.remove('hov');
      w.classList.remove('open');
      await f.animate([
        { transform: 'scale(1.35)' },
        { transform: `translate(${dx * .5}px,${dy * .5 - 16}px) scale(1.1)`, offset: .5 },
        { transform: `translate(${dx}px,${dy}px) scale(.6)` }], { duration: 520, easing: 'cubic-bezier(.4,0,.3,1)' }).finished;
      f.remove();
      chip.textContent = E[p];
      chip.classList.add('on');
      chip.animate([{ transform: 'scale(.4)' }, { transform: 'none' }], { duration: 420, easing: SPRING });
      busy = false;
    };
    run(s, 3400, () => play(k = (k + 1) % E.length));
  }, ['Click to react.', '点击回应。']);

// 10
def('Edge Chase', '描边加载',
  'A line runs round the edge; its tail speeds up to catch the head, then lets it go again.',
  '一条线沿边框奔跑，尾部加速追上头部，又再放开。',
  s => (s.innerHTML = `<svg class="e8 e8-ec" viewBox="0 0 80 80" width="86" height="86"><rect class="t" x="6" y="6" width="68" height="68" rx="20"/>
    <rect class="h" x="6" y="6" width="68" height="68" rx="20" pathLength="100"/><svg x="26" y="25" width="28" height="28" viewBox="0 0 24 24">${ICONS.user}</svg></svg>`));

// 11
def('Field Check', '输入校验',
  'The underline fills as you type; a valid entry draws a check, an invalid one shakes once.',
  '输入时下划线随之填充；有效时画出对勾，无效时轻轻一摇。',
  s => {
    const w = $('div', 'e8 e8-fc', '<div class="e8-fc-t"></div><svg viewBox="0 0 24 24" width="22" height="22"><path d="M5 12.5L9.5 17L19 7.5" pathLength="1"/></svg><b><i></i></b>');
    s.append(w);
    const txt = w.querySelector('.e8-fc-t'), line = w.querySelector('b i'), T8 = later();
    let good = true;
    const go = () => {
      T8.clear();
      w.className = 'e8 e8-fc';
      txt.innerHTML = '';
      line.style.transition = 'none';
      line.style.width = '0';
      const n = good ? 10 : 6, ok = good;
      for (let i = 0; i < n; i++) T8.at(110 * i + 200, () => { txt.append($('i')); line.style.transition = 'width .14s'; line.style.width = (i + 1) * 10 + '%'; });
      T8.at(110 * n + 450, () => w.classList.add(ok ? 'ok' : 'bad'));
      good = !good;
    };
    go();
    run(s, 2800, go);
  }, ['Click to type again.', '点击重新输入。']);

// 12
def('Presence Dot', '在线状态',
  'The status dot morphs between online, away and offline instead of swapping.',
  '状态点在在线、离开、离线之间变形过渡，而不是直接替换。',
  s => {
    const w = $('div', 'e8 e8-pr', `<div>${icon('user', 36, { sw: 1.6 })}</div><b></b>`);
    s.append(w);
    const S = ['on', 'away', 'off'];
    let k = 0;
    w.dataset.s = 'on';
    run(s, 1700, () => (w.dataset.s = S[k = (k + 1) % 3]));
  }, ['Click to change status.', '点击切换状态。']);

// 13
def('Searching', '搜索中',
  'A lens looks along the lines and settles on the match, which lights up.',
  '放大镜沿着文字行查找，停在匹配的一行，那行随之点亮。',
  s => {
    const w = $('div', 'e8 e8-se', '<i></i><i></i><i></i><i></i><b></b>');
    s.append(w);
    const lines = [...w.querySelectorAll('i')], lens = w.querySelector('b'), T8 = later();
    const P = [[22, 3], [80, 19], [40, 35], [60, 51]]; // where the lens looks on each line
    const go = () => {
      T8.clear();
      lines.forEach(l => l.classList.remove('on'));
      const hit = Math.floor(Math.random() * 4);
      const path = [0, 1, 2, 3].filter(i => i !== hit).sort(() => Math.random() - .5).slice(0, 2).concat(hit);
      path.forEach((li, j) => T8.at(j * 520, () => {
        lens.style.transform = `translate(${P[li][0] - 14}px,${P[li][1] - 14}px)`;
        if (j === path.length - 1) T8.at(480, () => lines[li].classList.add('on'));
      }));
    };
    go();
    run(s, 2600, go);
  }, ['Click to search again.', '点击重新搜索。']);

// 14
def('Radio Hop', '单选跳跃',
  'The selected dot jumps in an arc to the next option, stretching in the air and squashing as it lands.',
  '选中的圆点沿弧线跳到下一个选项，空中拉长，落地压扁。',
  s => {
    const w = $('div', 'e8 e8-rh', '<i class="on"></i><i></i><i></i><b></b>');
    s.append(w);
    const rings = [...w.querySelectorAll('i')], dot = w.querySelector('b'), X = i => i * 42;
    let k = 0;
    const up = 'cubic-bezier(.3,.6,.5,1)', down = 'cubic-bezier(.5,0,.8,.5)';
    const hop = to => {
      if (to === k) return;
      const a = X(k), b = X(to), m = (a + b) / 2, h = 12 + Math.abs(to - k) * 6, r = b > a ? 18 : -18;
      rings[k].classList.remove('on');
      dot.animate([
        { transform: `translateX(${a}px)`, easing: up },
        { transform: `translate(${a}px,2px) scale(1.25,.75)`, offset: .12, easing: up },
        { transform: `translate(${m}px,${-h}px) scale(.85,1.2) rotate(${r}deg)`, offset: .5, easing: down },
        { transform: `translate(${b}px,1px) scale(1.3,.7)`, offset: .84, easing: up },
        { transform: `translateX(${b}px)` }], { duration: 560 });
      dot.style.transform = `translateX(${b}px)`;
      setTimeout(() => rings[to].classList.add('on'), 470);
      k = to;
    };
    run(s, 1300, (user, e) => hop(user ? Math.round(fracX(w, e) * 2) : (k + 1) % 3));
  }, ['Click an option to pick it.', '点击选项进行选择。']);

// 15
def('Face ID', '面容识别',
  'The face is drawn, a scan line passes, and the frame closes in on a check.',
  '画出面孔，扫描线扫过，取景框收拢成一个对勾。',
  s => {
    s.innerHTML = `<svg class="e8 e8-fi" viewBox="0 0 80 80" width="86" height="86">
      <path class="br" d="M6 22V14a8 8 0 0 1 8-8h8M58 6h8a8 8 0 0 1 8 8v8M74 58v8a8 8 0 0 1-8 8h-8M22 74h-8a8 8 0 0 1-8-8v-8"/>
      <path class="f" d="M28 30v5M52 30v5M41 31v12h-4M31 52q9 7 18 0" pathLength="1"/>
      <path class="sc" d="M14 0H66"/><path class="chk" d="M25 41L35.5 51.5L56 30" pathLength="1"/></svg>`;
    onTap(s, () => restart(s.firstElementChild));
  }, ['Click to scan again.', '点击重新扫描。']);

// 16
def('Show More', '展开全文',
  'The fade at the bottom slides down with the opening block while the chevron turns over.',
  '底部的渐隐随段落展开一起下移，箭头同时翻转。',
  s => {
    const w = $('div', 'e8 e8-sm', `<div class="e8-sm-t">${'<i></i>'.repeat(7)}</div><b>${icon('chevron', 16, { sw: 2.4 })}</b>`);
    s.append(w);
    run(s, 2000, () => w.classList.toggle('open'));
  }, ['Click to expand or collapse.', '点击展开或收起。']);

// 17
def('Upvote', '顶',
  'The arrow crouches, jumps and fills, and the count rolls up by one.',
  '箭头先蹲后跳并填满，计数向上滚动加一。',
  s => {
    const w = $('div', 'e8 e8-uv', '<svg viewBox="0 0 24 24" width="40" height="40"><path d="M12 3.5L20.5 12.5H15.5V20.5H8.5V12.5H3.5Z"/></svg><b class="e8-roll"><span>128</span></b>');
    s.append(w);
    const arrow = w.querySelector('svg'), num = w.querySelector('b');
    let on = false;
    run(s, 1900, () => {
      on = !on;
      w.classList.toggle('on', on);
      roll(num, on ? 129 : 128, on ? 1 : -1);
      if (on) arrow.animate([
        { transform: 'none' }, { transform: 'translateY(3px) scale(1.12,.84)', offset: .25 },
        { transform: 'translateY(-10px) scale(.92,1.08)', offset: .6 }, { transform: 'none' }], { duration: 540, easing: 'ease-out' });
    });
  }, ['Click to vote or take it back.', '点击顶或取消。']);

// 18
def('Volume', '音量',
  'Bars light from low to high and the speaker waves appear with them.',
  '音量条由低到高逐格点亮，喇叭的声波随之出现。',
  s => {
    const w = $('div', 'e8 e8-vo', `<svg viewBox="0 0 24 24" width="34" height="34"><path class="spk" d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path class="w1" d="M15.5 9.2a4 4 0 0 1 0 5.6"/><path class="w2" d="M18.3 6.6a7.8 7.8 0 0 1 0 10.8"/></svg><div>${'<i></i>'.repeat(5)}</div>`);
    s.append(w);
    const box = w.querySelector('div'), bars = [...box.children];
    const SEQ = [1, 2, 3, 4, 5, 4, 2, 0];
    let q = 2, lv = 0;
    const set = v => {
      bars.forEach((b, i) => {
        if (i < v && !b.classList.contains('on')) b.animate([{ transform: 'scaleY(1.3)' }, { transform: 'none' }], { duration: 320, delay: Math.max(0, i - lv) * 45, easing: SPRING });
        b.classList.toggle('on', i < v);
      });
      lv = v;
      w.dataset.v = v;
    };
    set(3);
    run(s, 650, (user, e) => set(user ? Math.ceil(fracX(box, e) * 5) : SEQ[q = (q + 1) % SEQ.length]));
  }, ['Click a bar to set the level; click the speaker to mute.', '点击音量条设定音量；点击喇叭静音。']);

// 19
def('Back to Top', '回顶部',
  'The ring fills as the page scrolls; at the end the arrow shoots up and the page returns to the top.',
  '页面滚动时圆环逐渐填满；到底时箭头向上射出，页面回到顶部。',
  s => {
    const w = $('div', 'e8 e8-bt', `<div class="e8-bt-pg">${'<i></i>'.repeat(14)}</div><div class="e8-bt-b"><svg viewBox="0 0 36 36" width="36" height="36"><circle class="t" cx="18" cy="18" r="16"/><circle class="p" cx="18" cy="18" r="16" pathLength="1"/></svg>
      <svg class="a" viewBox="0 0 24 24" width="16" height="16"><path d="M12 19V5M6 11l6-6 6 6"/></svg></div>`);
    s.append(w);
    const pg = w.firstElementChild, ring = w.querySelector('.p'), arrow = w.querySelector('.a');
    let p = 0, phase = 0, last = 0; // 0 scrolling, 1 at the end, 2 going back up
    const apply = () => { pg.style.transform = `translateY(${-easeInOut(p) * 100}px)`; ring.style.strokeDashoffset = 1 - p; };
    const top = () => {
      if (phase === 2) return;
      phase = 2;
      arrow.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(-22px)', opacity: 0, offset: .4 },
        { transform: 'translateY(14px)', opacity: 0, offset: .41 }, { transform: 'none', opacity: 1 }], { duration: 900, easing: 'cubic-bezier(.4,0,.2,1)' });
      pg.style.transition = ring.style.transition = 'transform .6s cubic-bezier(.6,0,.2,1), stroke-dashoffset .6s cubic-bezier(.6,0,.2,1)';
      p = 0;
      apply();
      setTimeout(() => { pg.style.transition = ring.style.transition = ''; phase = 0; }, 1300);
    };
    tick(t => {
      const dt = Math.min(.05, t - last);
      last = t;
      if (phase) return;
      p = Math.min(1, p + dt / 2.8);
      apply();
      if (p >= 1) { phase = 1; setTimeout(top, 300); }
    });
    onTap(s, top);
  }, ['Click to go to the top.', '点击回到顶部。']);

// 20
def('Drop Zone', '拖放上传',
  'The dashed border marches faster as a file comes near, then turns solid when it lands.',
  '文件靠近时虚线边框越走越快，落下后变成实线。',
  s => {
    const w = $('div', 'e8 e8-dz', `<svg viewBox="0 0 120 84" width="120" height="84"><rect x="2" y="2" width="116" height="80" rx="14"/></svg><div class="f">${icon('file', 30, { sw: 1.7 })}</div><div class="u">${icon('up', 24, { sw: 2.2 })}</div>`);
    s.append(w);
    const rect = w.querySelector('rect'), file = w.querySelector('.f'), T8 = later();
    let off = 0, speed = 12, target = 12, last = 0;
    tick(t => {
      const dt = Math.min(.05, t - last);
      last = t;
      speed += (target - speed) * Math.min(1, dt * 4);
      off -= speed * dt;
      rect.style.strokeDashoffset = off.toFixed(1);
    });
    const go = () => {
      T8.clear();
      w.classList.remove('in', 'done');
      target = 12;
      file.getAnimations().forEach(a => a.cancel());
      T8.at(300, () => {
        w.classList.add('in');
        target = 70;
        file.animate([
          { transform: 'translate(36px,-72px) rotate(16deg)', opacity: 0 },
          { transform: 'translate(18px,-36px) rotate(8deg)', opacity: 1, offset: .4 },
          { transform: 'translate(0,-8px) rotate(-3deg)', opacity: 1, offset: .8 },
          { transform: 'none', opacity: 1 }], { duration: 1100, easing: 'cubic-bezier(.4,0,.3,1)', fill: 'forwards' });
      });
      T8.at(1420, () => {
        w.classList.add('done');
        target = 0;
        w.animate([{ transform: 'scale(1.05)' }, { transform: 'none' }], { duration: 420, easing: SPRING });
      });
    };
    go();
    run(s, 3400, go);
  }, ['Click to drop another file.', '点击再放入一个文件。']);

// 21
def('Flip Knob', '翻面开关',
  'The knob turns over like a coin as it crosses: outlined when off, filled when on.',
  '滑块像硬币一样边移动边翻面：关时是空心，开时是实心。',
  s => {
    const w = $('div', 'e8 e8-fk', '<b><i></i><i></i></b>');
    s.append(w);
    run(s, 1500, () => w.classList.toggle('on'));
  }, ['Click to switch.', '点击切换。']);

// 22
def('Sync', '同步',
  'Two arrows chase round, speed up, slow down, and join into a check.',
  '两支箭头追逐旋转，先加速再减速，最后合成一个对勾。',
  s => {
    const arc = 'M13.2 25.2A20 20 0 0 1 49.3 22M51.1 15.2L49.3 22L42.5 20.2';
    s.innerHTML = `<svg class="e8 e8-sy" viewBox="0 0 64 64" width="76" height="76"><g class="rot"><path d="${arc}"/><path d="${arc}" transform="rotate(180 32 32)"/></g>
      <circle class="ring" cx="32" cy="32" r="20"/><path class="chk" d="M22 32.5L29 39.5L43 25.5" pathLength="1"/></svg>`;
    onTap(s, () => restart(s.firstElementChild));
  }, ['Click to sync again.', '点击重新同步。']);

// 23
def('Signature', '签名板',
  'A signature writes itself in one stroke, fast and slow like a hand, then clears.',
  '签名一笔写成，快慢如真手书写，然后清空。',
  s => {
    s.innerHTML = `<svg class="e8 e8-sg" viewBox="0 0 130 70" width="130" height="70"><path class="ln" d="M8 58H122"/><path class="x" d="M10 46l6 6M16 46l-6 6"/>
      <path class="pen" pathLength="1" d="M22 46C26 30 34 14 38 22S32 48 36 50S46 34 50 36S48 50 54 50S62 36 66 38S64 52 72 50S82 30 88 32S86 50 94 48S106 38 110 40S110 50 116 47M30 55C56 51 86 53 120 45"/></svg>`;
    onTap(s, () => restart(s.firstElementChild));
  }, ['Click to sign again.', '点击重新签名。']);

// 24
def('Blur-up Image', '图片渐显',
  'A blurred placeholder clears into the picture from the centre out.',
  '模糊的占位图从中心向外逐渐清晰，显出图片。',
  s => {
    const art = '<rect width="116" height="84" fill="#262626"/><circle cx="84" cy="24" r="9" fill="#ededed"/><path d="M0 84L34 36L58 62L74 46L116 84Z" fill="#8c8c8c"/><path d="M0 84L22 60L44 84Z" fill="#5c5c5c"/><path d="M40 84L82 56L116 74V84Z" fill="#3c3c3c"/>';
    s.innerHTML = `<div class="e8 e8-bu"><svg class="lo" viewBox="0 0 116 84" width="116" height="84">${art}</svg><svg class="hi" viewBox="0 0 116 84" width="116" height="84">${art}</svg></div>`;
    onTap(s, () => restart(s.firstElementChild));
  }, ['Click to load it again.', '点击重新加载。']);

// 25
def('Warning', '警示',
  'The triangle wobbles, then the “!” drops in and bounces — and the triangle feels the weight.',
  '三角形先晃动，感叹号随后落入并弹跳，三角形也被压得一沉。',
  s => {
    s.innerHTML = `<svg class="e8 e8-wn" viewBox="0 0 80 80" width="86" height="86"><path class="tri" d="M40 11L72 66H8Z"/>
      <g class="ex"><path d="M40 31V47"/><circle cx="40" cy="56" r="3.2"/></g></svg>`;
    onTap(s, () => restart(s.firstElementChild));
  }, ['Click to play it again.', '点击再播放一次。']);

// 26
def('Fullscreen', '全屏切换',
  'The four corners push out to the edges one after another, and pull back in.',
  '四个角依次向外推到边缘，再依次收回。',
  s => {
    const w = $('div', 'e8 e8-fs', '<div></div><i></i><i></i><i></i><i></i>');
    s.append(w);
    run(s, 1600, () => w.classList.toggle('big'));
  }, ['Click to enter or leave full screen.', '点击进入或退出全屏。']);

// 27
def('Satisfaction', '满意度',
  'A face moves from sad to happy along a five-step scale; mouth and eyes change together.',
  '面孔沿五级量表由难过变为开心，嘴角与眼睛一起变化。',
  s => {
    const w = $('div', 'e8 e8-sa', `<svg viewBox="0 0 64 64" width="66" height="66"><circle cx="32" cy="32" r="29"/><g class="e"><ellipse cx="23" cy="26" rx="2.8" ry="3.4"/><ellipse cx="41" cy="26" rx="2.8" ry="3.4"/></g><path class="m" d="M20 44Q32 44 44 44"/></svg><div>${'<i></i>'.repeat(5)}</div>`);
    s.append(w);
    const m = w.querySelector('.m'), scale = w.querySelector('div'), dots = [...scale.children];
    let v = 2, dir = 1;
    const set = () => {
      const y1 = 44 - (v - 2), y2 = 44 + (v - 2) * 5;
      m.style.d = `path("M20 ${y1}Q32 ${y2} 44 ${y1}")`;
      w.dataset.v = v;
      dots.forEach((d, i) => d.classList.toggle('on', i === v));
    };
    set();
    run(s, 900, (user, e) => {
      if (user) v = Math.round(fracX(scale, e) * 4);
      else { if (v + dir > 4 || v + dir < 0) dir = -dir; v += dir; }
      set();
    });
  }, ['Click the scale to rate.', '点击量表打分。']);

// 28
def('New Messages', '新消息提示',
  'A pill with the count slides up from below; the count rolls as more arrive, and it scrolls you down.',
  '带数字的提示从下方滑入，新消息来时数字滚动，点一下就滚到最新。',
  s => {
    const w = $('div', 'e8 e8-nm', `<div class="e8-nm-l">${'<i></i>'.repeat(9)}</div><b>${icon('chevron', 12, { sw: 3 })}<span class="e8-roll"><span>2</span></span></b>`);
    s.append(w);
    const list = w.firstElementChild, pill = w.querySelector('b'), num = pill.querySelector('.e8-roll'), T8 = later();
    let n = 2;
    const jump = () => {
      if (!pill.classList.contains('on')) return false;
      T8.clear();
      list.style.transition = 'transform .7s cubic-bezier(.5,0,.2,1)';
      list.style.transform = 'translateY(-66px)';
      pill.classList.remove('on');
      T8.at(1400, go);
      return true;
    };
    const go = () => {
      T8.clear();
      list.style.transition = 'none';
      list.style.transform = '';
      list.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
      n = 2;
      num.lastElementChild.textContent = n;
      T8.at(500, () => pill.classList.add('on'));
      T8.at(1600, () => roll(num, ++n));
      T8.at(2800, jump);
    };
    go();
    onTap(s, () => jump() || go());
  }, ['Click the pill to jump to the newest.', '点击提示跳到最新消息。']);

// 29
def('Progress Bar', '线性加载',
  'A bar of unknown length runs across in two strokes at different speeds, so it never looks repeated.',
  '长度未知的进度条以两段不同速度穿过，看起来从不重复。',
  s => s.append($('div', 'e8 e8-pb', '<div class="e8-pb-top"><u></u><u></u><u></u></div><b><i></i><i></i></b><div class="e8-pb-c"><i></i><i></i><i></i><i></i></div>')));

// 30
def('Pin to Top', '置顶',
  'A pushpin strikes the item, then it lifts to the top of the list as the others make room.',
  '图钉钉住这一项，它随即升到列表顶部，其他项让出位置。',
  s => {
    const pin = '<svg viewBox="0 0 24 24" width="18" height="18"><path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z"/><path d="M12 14v7"/></svg>';
    const w = $('div', 'e8 e8-pt', `<div><i></i></div><div><i></i></div><div><i></i>${pin}</div>`);
    s.append(w);
    const rows = [...w.children], icon8 = rows[2].querySelector('svg');
    const place = order => order.forEach((r, i) => (rows[r].style.transform = `translateY(${i * 30}px)`));
    place([0, 1, 2]);
    let on = false;
    run(s, 2400, () => {
      on = !on;
      w.classList.toggle('on', on);
      if (!on) { place([0, 1, 2]); return; }
      icon8.animate([{ transform: 'translate(14px,-22px) rotate(40deg)', opacity: 0 }, { transform: 'translate(1px,-3px) rotate(-8deg)', opacity: 1, offset: .75 },
        { transform: 'translateY(1px) scale(1.1,.85)', offset: .88 }, { transform: 'none' }], { duration: 440, easing: 'cubic-bezier(.5,0,.7,.4)' });
      setTimeout(() => place([2, 0, 1]), 480);
    });
  }, ['Click to pin or unpin.', '点击置顶或取消置顶。']);

// 31
def('Brightness', '亮度',
  'The sun’s rays grow one after another as the slider moves up, and shrink as it moves down.',
  '滑块调高时，太阳的光芒一根接一根伸长；调低时依次收短。',
  s => {
    const rays = Array.from({ length: 8 }, (_, i) => `<line x1="32" y1="14" x2="32" y2="6" style="--a:${i * 45}deg;transition-delay:${i * 35}ms"/>`).join('');
    const w = $('div', 'e8 e8-br', `<svg viewBox="0 0 64 64" width="66" height="66"><circle cx="32" cy="32" r="9"/>${rays}</svg><div><b></b><i></i></div>`);
    s.append(w);
    const track = w.querySelector('div');
    let v = .6;
    const set = () => w.style.setProperty('--v', v.toFixed(2));
    set();
    run(s, 1400, (user, e) => { v = user ? fracX(track, e) : v > .55 ? .1 + Math.random() * .3 : .7 + Math.random() * .3; set(); });
  }, ['Click the slider to set the brightness.', '点击滑块调节亮度。']);

// 32
def('Sidebar Toggle', '侧栏收起',
  'The sidebar folds into a rail of icons and opens again; the button’s icon mirrors it.',
  '侧栏收成一列图标再展开，按钮上的图标同步变化。',
  s => {
    const w = $('div', 'e8 e8-sb', `<div class="e8-sb-top"><b><i></i></b></div><div class="e8-sb-nav">${'<p><u></u><i></i></p>'.repeat(4)}</div><div class="e8-sb-main">${'<i></i>'.repeat(4)}</div>`);
    s.append(w);
    run(s, 1800, () => w.classList.toggle('mini'));
  }, ['Click to collapse or expand.', '点击收起或展开。']);

// 33
def('Next Track', '下一首',
  'The cover slides away as the next one slides in over it; the skip icon nudges and the bar restarts.',
  '当前封面滑走，下一张叠着滑入；跳过图标轻推，进度条重新开始。',
  s => {
    const w = $('div', 'e8 e8-nt', '<div class="e8-nt-c"><div class="e8-nt-a a0"></div></div><div class="e8-nt-row"><div><b></b></div><svg viewBox="0 0 24 24" width="20" height="20"><path d="M5 5.5v13l9-6.5zM18 5v14"/></svg></div>');
    s.append(w);
    const covers = w.firstElementChild, bar = w.querySelector('b'), skip = w.querySelector('svg');
    let k = 0;
    run(s, 2600, () => {
      const old = covers.lastElementChild, nw = $('div', 'e8-nt-a a' + (k = (k + 1) % 4));
      covers.append(nw);
      old.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateX(-44px) scale(.86) rotate(-5deg)', opacity: 0 }], { duration: 480, easing: 'cubic-bezier(.4,0,.2,1)' }).onfinish = () => old.remove();
      nw.animate([{ transform: 'translateX(44px) scale(.86) rotate(5deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 540, delay: 60, easing: 'cubic-bezier(.2,.9,.3,1.12)', fill: 'backwards' });
      skip.animate([{ transform: 'none' }, { transform: 'translateX(5px)' }, { transform: 'none' }], { duration: 320, easing: 'ease-out' });
      restart(bar);
    });
  }, ['Click to skip to the next track.', '点击切到下一首。']);

// 34
def('Drag Reorder', '拖动排序',
  'A row lifts and moves through the list; each row it passes slides out of the way at the halfway point.',
  '一行被拿起并在列表中移动；经过的行在过半时让开。',
  s => {
    const w = $('div', 'e8 e8-dr', '<div><u></u><i></i></div>'.repeat(4));
    s.append(w);
    const rows = [...w.children], H = 24;
    const order = [0, 1, 2, 3];
    const put = (r, slot) => (rows[r].style.transform = `translateY(${slot * H}px)`);
    order.forEach(put);
    let busy = false;
    const drag = async () => {
      if (busy) return;
      busy = true;
      const from = Math.floor(Math.random() * 4);
      let to;
      do to = Math.floor(Math.random() * 4); while (Math.abs(to - from) < 2);
      const r = order[from], el = rows[r], d = to > from ? 1 : -1, steps = Math.abs(to - from), T = 300 * steps;
      el.classList.add('lift');
      el.style.transform = `translateY(${from * H}px) scale(1.05)`;
      await sleep(240);
      el.style.transition = `transform ${T}ms cubic-bezier(.45,0,.4,1), background .2s, box-shadow .2s`;
      el.style.transform = `translateY(${to * H}px) scale(1.05)`;
      for (let k = 1; k <= steps; k++) setTimeout(() => put(order[from + d * k], from + d * (k - 1)), T * (k - .5) / steps);
      await sleep(T + 60);
      order.splice(from, 1);
      order.splice(to, 0, r);
      el.style.transition = '';
      el.classList.remove('lift');
      put(r, to);
      await sleep(320);
      busy = false;
    };
    run(s, 2600, drag);
  }, ['Click to move a row.', '点击移动一行。']);

// 35
def('Locate Me', '定位',
  'The crosshair pulses while it searches; when found, the pulse shrinks onto the point and it fills.',
  '搜索时准星不断脉动；找到后脉动收拢到中心，准星被填满。',
  s => {
    const w = $('div', 'e8 e8-lm', `<svg class="map" viewBox="0 0 120 96" width="120" height="96"><path d="M0 30L120 18M0 70L120 84M38 0L30 96M86 0L96 96"/></svg><i></i>
      <svg class="x" viewBox="0 0 48 48" width="48" height="48"><circle cx="24" cy="24" r="12"/><path d="M24 4v8M24 36v8M4 24h8M36 24h8"/><circle class="c" cx="24" cy="24" r="4.5"/></svg>`);
    s.append(w);
    const pulse = w.querySelector('i'), T8 = later();
    const go = () => {
      T8.clear();
      w.className = 'e8 e8-lm seek';
      T8.at(1800, () => {
        w.className = 'e8 e8-lm found';
        pulse.animate([{ transform: 'scale(2)', opacity: 0 }, { transform: 'scale(1.2)', opacity: .9, offset: .5 }, { transform: 'scale(.25)', opacity: 0 }], { duration: 520, easing: 'cubic-bezier(.5,0,.3,1)' });
      });
    };
    go();
    run(s, 3800, go);
  }, ['Click to locate again.', '点击重新定位。']);

// 36
def('Eyedropper', '取色器',
  'The dropper dips into a tone, fills up, and squeezes it into the swatch, which fills from the bottom.',
  '滴管蘸取一种色调、吸满，再挤入色块，色块自下而上被填满。',
  s => {
    const w = $('div', 'e8 e8-ed', `<i></i><i></i><i></i><div class="swt"><b></b></div>
      <svg class="dp" viewBox="0 0 16 46" width="16" height="46"><rect x="3" y="0" width="10" height="12" rx="5"/><rect x="1" y="11" width="14" height="3" rx="1.5"/>
      <rect class="tube" x="5" y="14" width="6" height="26" rx="2"/><rect class="liq" x="6.5" y="20" width="3" height="19"/><path d="M6.5 40L8 46L9.5 40Z"/></svg>`);
    s.append(w);
    const TONES = ['#f0f0f0', '#9a9a9a', '#5a5a5a'], SX = [30, 60, 90], SY = 30;
    const dp = w.querySelector('.dp'), liq = dp.querySelector('.liq'), sw = w.querySelector('.swt'), fill = sw.firstElementChild;
    const move = (x, y) => (dp.style.transform = `translate(${x - 8}px,${y - 46}px)`);
    move(108, 64);
    let k = -1, busy = false;
    const go = async () => {
      if (busy) return;
      busy = true;
      k = (k + 1) % 3;
      liq.style.fill = TONES[k];
      move(SX[k], SY - 6); await sleep(460);
      move(SX[k], SY + 2); liq.classList.add('full'); await sleep(480);
      move(60, 66); await sleep(520);
      sw.style.background = getComputedStyle(fill).backgroundColor;
      fill.style.transition = 'none';
      fill.style.transform = 'scaleY(0)';
      fill.style.background = TONES[k];
      void fill.offsetWidth;
      fill.style.transition = '';
      fill.style.transform = 'scaleY(1)';
      liq.classList.remove('full');
      dp.animate([{ scale: '1 1' }, { scale: '1.12 .9' }, { scale: '1 1' }], { duration: 360, easing: 'ease-out' });
      await sleep(620);
      move(108, 64);
      await sleep(300);
      busy = false;
    };
    run(s, 3200, go);
  }, ['Click to pick another tone.', '点击换一种色调。']);
}
