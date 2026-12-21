/* Set 05 — Instant: 36 micro-interactions, made in the manner of set 04.
   def(enName, zhName, enDescription, zhDescription, build) — build(stage) fills the card. */
{
const def = UIM.addSet({
  id: '05',
  no: '02',
  name: { en: 'Instant', zh: '瞬间' },
  credit: {
    en: 'Instant · 36 micro-interactions · plain HTML / CSS / JS',
    zh: '瞬间合集 · 36 个微交互 · 纯 HTML / CSS / JS',
  },
});

// 01
def('Orbit Dots', '轨道圆点',
  'Three satellites circle a pulsing core, each at its own speed.',
  '三颗卫星以各自的速度环绕跳动的核心。',
  s => {
    s.innerHTML = `<svg class="orb" viewBox="0 0 100 100" width="100" height="100">
      <circle cx="50" cy="50" r="16" class="o"/><circle cx="50" cy="50" r="30" class="o"/><circle cx="50" cy="50" r="44" class="o"/>
      <circle cx="50" cy="50" r="6" class="core"/>
      <g style="animation-duration:1.4s"><circle cx="50" cy="34" r="3.5" fill="#fff"/></g>
      <g style="animation-duration:2.4s;animation-direction:reverse"><circle cx="50" cy="20" r="4.5" fill="#cfcfcf"/></g>
      <g style="animation-duration:3.6s"><circle cx="50" cy="6" r="3" fill="#9a9a9a"/></g></svg>`;
  });

// 02
def('Heart Burst', '爱心迸发',
  'Liking pops the heart, fires a ring and particles, and bumps the count.',
  '点赞时爱心弹出，伴随光环与粒子，计数加一。',
  s => {
    const w = $('div', 'hb'), btn = $('div', 'hb-btn'), ring = $('i', 'hb-ring'), cnt = $('div', 'hb-n');
    btn.append(ring, $('span', 'hb-o', icon('heart', 28)), $('span', 'hb-f', icon('heart', 28, { fill: '#fff' })));
    const parts = Array.from({ length: 8 }, () => { const p = $('b', 'hb-p'); btn.append(p); return p; });
    w.append(btn, cnt);
    s.append(w);
    let on = false, n = 128;
    cnt.textContent = n;
    every(1800, () => {
      on = !on;
      n += on ? 1 : -1;
      cnt.textContent = n;
      w.classList.toggle('on', on);
      btn.animate([{ transform: 'scale(1)' }, { transform: 'scale(.88)' }, { transform: 'scale(1.06)' }, { transform: 'scale(1)' }], { duration: 420 });
      if (!on) return;
      ring.animate([{ transform: 'scale(.5)', opacity: 1 }, { transform: 'scale(1.6)', opacity: 0 }], { duration: 550, easing: 'ease-out' });
      parts.forEach((p, i) => {
        const a = i / 8 * Math.PI * 2 - Math.PI / 2, d = i % 2 ? 34 : 44;
        p.animate([{ transform: 'translate(0,0) scale(1)', opacity: 1 },
          { transform: `translate(${Math.cos(a) * d}px,${Math.sin(a) * d}px) scale(0)`, opacity: .3 }],
        { duration: 620, easing: 'cubic-bezier(.2,.7,.3,1)' });
      });
      cnt.animate([{ transform: 'translateY(6px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 300, easing: 'ease-out' });
    });
  });

// 03
def('Shape Morph', '形状变换',
  'One element springs between a square, circle, diamond, pill and bar.',
  '同一元素在方形、圆形、菱形、胶囊与竖条之间弹性变换。',
  s => {
    const e = $('div', 'smo');
    s.append(e);
    const S = [
      [52, 52, '10px', 'none'], [56, 56, '50%', 'none'], [44, 44, '8px', 'rotate(45deg)'],
      [88, 40, '20px', 'none'], [30, 72, '15px', 'none'],
    ];
    let k = 0;
    const set = () => {
      const [w, h, r, t] = S[k % S.length];
      Object.assign(e.style, { width: w + 'px', height: h + 'px', borderRadius: r, transform: t });
    };
    set();
    every(1100, () => { k++; set(); });
  });

// 04
def('Typing Bubble', '正在输入',
  'Typing dots turn into a reply bubble that springs to its size.',
  '输入中的跳动圆点变为回复气泡，并弹性撑开。',
  s => {
    s.innerHTML = `<div class="tb"><div class="tb-out">${T('Where are you?', '你在哪？')}</div>
      <div class="tb-in"><span class="tb-dots"><i></i><i></i><i></i></span><span class="tb-msg">${T('On my way!', '马上就到！')}</span></div></div>`;
    const out = s.querySelector('.tb-out'), bin = s.querySelector('.tb-in'), msg = s.querySelector('.tb-msg');
    forever(async () => {
      bin.classList.remove('msg');
      bin.style.width = '46px';
      out.animate([{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.05)', opacity: 1, offset: .7 }, { transform: 'none' }],
        { duration: 420, easing: 'ease-out' });
      await sleep(1700);
      bin.classList.add('msg');
      bin.style.width = msg.offsetWidth + 22 + 'px';
      await sleep(1900);
    });
  });

// 05
def('Segment Ring', '分段圆环',
  'Twelve segments light up one by one as progress grows.',
  '进度增长时，十二段圆环逐段点亮。',
  s => {
    const segs = Array.from({ length: 12 }, (_, i) =>
      `<circle cx="50" cy="50" r="38" pathLength="120" stroke-dasharray="7.6 112.4" stroke-dashoffset="${-i * 10 - 1.2}"/>`).join('');
    s.innerHTML = `<div class="sr"><svg viewBox="0 0 100 100" width="100" height="100">${segs}</svg><span>0%</span></div>`;
    const cs = [...s.querySelectorAll('circle')], txt = s.querySelector('span');
    let k = 0;
    every(230, () => {
      k = (k + 1) % 18;
      const lit = Math.min(k, 12);
      cs.forEach((c, i) => c.classList.toggle('on', i < lit));
      txt.textContent = Math.round(lit / 12 * 100) + '%';
    });
  });

// 06
def('Hourglass', '沙漏',
  'Sand drains, then the glass flips itself over for the next round.',
  '沙粒流尽后，沙漏自动翻转开始下一轮。',
  s => {
    s.innerHTML = `<div class="hg"><div class="hg-top"><i></i></div><div class="hg-bot"><i></i></div><b class="hg-stream"></b>
      <svg viewBox="0 0 48 70" width="48" height="70"><path d="M5 3h38M5 67h38"/>
      <path d="M9 3c0 16 13 24 13 32S9 51 9 67M39 3c0 16-13 24-13 32s13 16 13 32"/></svg></div>`;
  });

// 07
def('Tilt Slider', '倾斜滑块',
  'The value bubble leans with the thumb\'s speed and settles with a spring.',
  '数值气泡随滑块速度倾斜，再以弹簧回正。',
  s => {
    s.innerHTML = `<div class="ts"><div class="ts-track"><i></i></div><div class="ts-th"><span class="ts-bub">50</span></div></div>`;
    const fill = s.querySelector('.ts-track i'), th = s.querySelector('.ts-th'), bub = s.querySelector('.ts-bub');
    let x = .5, v = 0, tg = .5, last = 0;
    every(1300, () => (tg = rand(.06, .94)));
    tick(t => {
      const dt = Math.min(.05, t - (last || t));
      last = t;
      v += ((tg - x) * 120 - v * 14) * dt; // damped spring
      x += v * dt;
      const px = Math.max(0, Math.min(1, x)) * 130;
      th.style.transform = `translateX(${px}px)`;
      fill.style.width = px + 'px';
      bub.style.transform = `translateX(-50%) rotate(${Math.max(-28, Math.min(28, -v * 36))}deg)`;
      bub.textContent = Math.round(Math.max(0, Math.min(1, x)) * 100);
    });
  });

// 08
def('Toast Stack', '通知堆叠',
  'New notifications drop in on top and push older ones back.',
  '新通知从上方落入，把旧通知推向后层。',
  s => {
    const w = $('div', 'tst');
    s.append(w);
    const msgs = [['New message', '新消息'], ['Upload complete', '上传完成'], ['Meeting at 3 PM', '下午三点开会'], ['Payment received', '已收到付款']];
    const list = [];
    let n = 0;
    const layout = () => list.forEach((e, i) => {
      e.style.transform = `translateY(${i * 9}px) scale(${1 - i * .08})`;
      e.style.opacity = i > 2 ? 0 : 1 - i * .3;
      e.style.zIndex = 10 - i;
    });
    const add = () => {
      const [en, zh] = msgs[n++ % msgs.length];
      const e = $('div', 'tst-it', `<b>${icon('bell', 10, { sw: 2.4 })}</b><span class="tx">${T(en, zh)}<i></i></span>`);
      e.style.transform = 'translateY(-36px) scale(1.04)';
      e.style.opacity = 0;
      w.append(e);
      list.unshift(e);
      e.offsetWidth; // start the transition from the entry position
      layout();
      if (list.length > 4) { const old = list.pop(); setTimeout(() => old.remove(), 600); }
    };
    add(); add(); add();
    every(1400, add);
  });

// 09
def('PIN Entry', '密码输入',
  'Dots fill per digit; a wrong code shakes, the right one bounces.',
  '逐位填充圆点；输错时摇晃，输对时跳动。',
  s => {
    s.innerHTML = `<div class="pin"><div class="pin-dots"><i></i><i></i><i></i><i></i></div><div class="pin-lab"></div></div>`;
    const row = s.querySelector('.pin-dots'), dots = [...row.children], lab = s.querySelector('.pin-lab');
    const say = (en, zh) => (lab.innerHTML = T(en, zh));
    const clear = () => dots.forEach(d => (d.className = ''));
    let ok = false;
    forever(async () => {
      ok = !ok;
      clear();
      say('Enter PIN', '输入密码');
      await sleep(500);
      for (const d of dots) {
        d.classList.add('on');
        d.animate([{ transform: 'scale(1.4)' }, { transform: 'scale(1)' }], { duration: 220, easing: 'ease-out' });
        await sleep(220);
      }
      await sleep(250);
      if (!ok) {
        dots.forEach(d => d.classList.add('err'));
        row.animate([0, -8, 7, -5, 3, 0].map(x => ({ transform: `translateX(${x}px)` })), { duration: 420 });
        say('Try again', '请重试');
        await sleep(1000);
      } else {
        dots.forEach((d, i) => d.animate([{ transform: 'none' }, { transform: 'translateY(-8px) scale(1.2)' }, { transform: 'none' }],
          { duration: 420, delay: i * 70, easing: 'ease-out' }));
        say('Unlocked', '已解锁');
        await sleep(1300);
      }
    });
  });

// 10
def('Accordion', '折叠面板',
  'Sections expand one at a time while the chevron flips.',
  '各分区依次展开，箭头随之翻转。',
  s => {
    const w = $('div', 'acc');
    const rows = [['General', '通用'], ['Privacy', '隐私'], ['Display', '显示']].map(([en, zh]) => {
      const r = $('div', 'acc-r', `<div class="acc-h">${T(en, zh)}${icon('chevron', 10, { sw: 2.6 })}</div><div class="acc-b"><i></i><i></i></div>`);
      w.append(r);
      return r;
    });
    s.append(w);
    let k = 0;
    const set = () => rows.forEach((r, i) => r.classList.toggle('open', i === k % 3));
    set();
    every(1300, () => { k++; set(); });
  });

// 11
def('Cart Drop', '加入购物车',
  'An item arcs into the bag and the badge counts up.',
  '商品沿弧线飞入购物袋，角标数字递增。',
  s => {
    s.innerHTML = `<div class="cd"><div class="cd-item"></div><div class="cd-fly"><i></i></div>
      <div class="cd-cart">${icon('bag', 24, { sw: 1.8 })}<b class="cd-badge">0</b></div></div>`;
    const item = s.querySelector('.cd-item'), fly = s.querySelector('.cd-fly'), dot = fly.firstChild;
    const cart = s.querySelector('.cd-cart'), badge = s.querySelector('.cd-badge');
    let n = 0;
    every(1600, async () => {
      item.animate([{ transform: 'scale(1)' }, { transform: 'scale(.9)' }, { transform: 'scale(1)' }], { duration: 260 });
      fly.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(91px)' }], { duration: 700, easing: 'cubic-bezier(.4,0,.6,1)' });
      dot.animate([
        { transform: 'translateY(0) scale(1)', opacity: 1, easing: 'ease-out' },
        { transform: 'translateY(-44px) scale(.85)', opacity: 1, offset: .45, easing: 'ease-in' },
        { transform: 'translateY(0) scale(.35)', opacity: 1 },
      ], { duration: 700 });
      await sleep(690);
      n = n % 9 + 1;
      badge.textContent = n;
      badge.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.45)' }, { transform: 'scale(1)' }], { duration: 380, easing: 'ease-out' });
      cart.animate([{ transform: 'none' }, { transform: 'rotate(-8deg)' }, { transform: 'rotate(5deg)' }, { transform: 'none' }], { duration: 420 });
    });
  });

// 12
def('Skeleton Load', '骨架加载',
  'A shimmering placeholder gives way to the real content.',
  '闪烁的骨架占位逐渐替换为真实内容。',
  s => {
    s.innerHTML = `<div class="sk">
      <div class="sk-skel"><div class="sk-row"><i class="av"></i><div class="ln"><i></i><i></i></div></div><i class="pic"></i></div>
      <div class="sk-real"><div class="sk-row"><b class="av">M</b><div><strong>${T('Mia Park', '林美雅')}</strong><em>${T('2 min ago', '2 分钟前')}</em></div></div><div class="pic"></div></div>
    </div>`;
    const sk = s.querySelector('.sk');
    forever(async () => {
      sk.classList.remove('loaded');
      await sleep(2000);
      sk.classList.add('loaded');
      await sleep(1800);
    });
  });

// 13
def('Underline Tabs', '下划线标签',
  'The underline stretches from tab to tab and fits each label.',
  '下划线在标签间拉伸滑动，并贴合每个文字的宽度。',
  s => {
    const w = $('div', 'ut');
    const tabs = [['Home', '首页'], ['Explore', '发现'], ['Saved', '收藏']].map(([en, zh]) => { const t = $('span', '', T(en, zh)); w.append(t); return t; });
    const line = $('i', 'ut-line');
    w.append(line);
    s.append(w);
    let cur = 0;
    const set = (i, prev) => {
      const el = tabs[i], L0 = el.offsetLeft;
      stretch(line, L0, w.offsetWidth - L0 - el.offsetWidth, i >= prev ? 1 : -1, .25, .5);
      tabs.forEach((t, j) => t.classList.toggle('on', j === i));
    };
    requestAnimationFrame(() => set(0, 0));
    document.addEventListener('langchange', () => set(cur, cur));
    every(1200, () => { const n = pick(3, cur); set(n, cur); cur = n; });
  });

// 14
def('Battery Charge', '电池充电',
  'The level fills while the bolt pulses; a low charge shows dim.',
  '电量逐渐充满，闪电图标脉动；低电量时显示为暗色。',
  s => {
    s.innerHTML = `<div class="batw"><div class="bat"><div class="bat-body"><i class="bat-fill"></i>
      <span class="bat-bolt">${icon('bolt', 18, { fill: '#fff', stroke: 'none' })}</span></div><b class="bat-nub"></b></div>
      <div class="bat-pct">0%</div></div>`;
    const fill = s.querySelector('.bat-fill'), pct = s.querySelector('.bat-pct');
    tick(t => {
      const p = Math.min(1, (t % 4.2) / 3.4), e = easeInOut(p);
      fill.style.width = e * 100 + '%';
      fill.style.background = e < .2 ? '#7a7a7a' : '#f0f0f0';
      pct.textContent = Math.round(e * 100) + '%';
    });
  });

// 15
def('Signal Scan', '信号扫描',
  'Signal arcs light up outward from the source.',
  '信号弧线从源点向外依次点亮。',
  s => {
    const arc = r => { const d = r * Math.SQRT1_2; return `<path d="M${50 - d} ${70 - d}A${r} ${r} 0 0 1 ${50 + d} ${70 - d}"/>`; };
    s.innerHTML = `<svg class="sig" viewBox="0 0 100 84" width="100" height="84"><circle cx="50" cy="70" r="6"/>${arc(18)}${arc(34)}${arc(50)}</svg>`;
  });

// 16
def('Equalizer', '均衡器',
  'Bars bounce to their own rhythms, like live audio.',
  '各柱以独立节奏跳动，如同实时音频。',
  s => {
    const w = $('div', 'eq');
    [.9, 1.15, .75, 1.3, .85, 1.05, .7, 1.2, .95].forEach((d, i) => {
      const b = $('i');
      b.style.animationDuration = d + 's';
      b.style.animationDelay = -i * .23 + 's';
      w.append(b);
    });
    s.append(w);
  });

// 17
def('Clock Sweep', '时钟扫动',
  'Hands sweep a minimal dial while the second hand ticks.',
  '指针扫过极简表盘，秒针逐格跳动。',
  s => {
    const c = $('div', 'clk');
    for (let i = 0; i < 12; i++) { const k = $('i', i % 3 ? '' : 'q'); k.style.setProperty('--a', i * 30 + 'deg'); c.append(k); }
    c.append($('b', 'h'), $('b', 'm'), $('b', 's'), $('span', 'c'));
    s.append(c);
  });

// 18
def('Flip Date', '翻页日历',
  'A split-flap card folds over to the next day.',
  '翻页卡片翻折到下一天。',
  s => {
    s.innerHTML = `<div class="fd"><div class="fd-mon">${T('DECEMBER', '十二月')}</div><div class="fd-card">
      <div class="fd-top"><span></span></div><div class="fd-bot"><span></span></div>
      <div class="fd-ft"><span></span></div><div class="fd-fb"><span></span></div></div></div>`;
    const q = c => s.querySelector(c), top = q('.fd-top span'), bot = q('.fd-bot span'), ft = q('.fd-ft span'), fb = q('.fd-fb span');
    const ftEl = q('.fd-ft'), fbEl = q('.fd-fb');
    let n = 14;
    [top, bot, ft, fb].forEach(e => (e.textContent = n));
    every(1500, async () => {
      const nx = n % 31 + 1;
      top.textContent = nx; ft.textContent = n; fb.textContent = nx; bot.textContent = n;
      const a = ftEl.animate([{ transform: 'rotateX(0)' }, { transform: 'rotateX(-90deg)' }], { duration: 260, easing: 'ease-in', fill: 'forwards' });
      await sleep(260);
      const b = fbEl.animate([{ transform: 'rotateX(90deg)' }, { transform: 'rotateX(-14deg)', offset: .7 }, { transform: 'rotateX(0)' }],
        { duration: 420, easing: 'ease-out', fill: 'forwards' });
      await sleep(420);
      bot.textContent = nx; ft.textContent = nx;
      a.cancel(); b.cancel();
      n = nx;
    });
  });

// 19
def('Star Spark', '星标闪耀',
  'Favoriting spins the star into place with sparks at its tips.',
  '收藏时星星旋转到位，尖角迸出火花。',
  s => {
    const w = $('div', 'ss');
    w.append($('span', 'o', icon('star', 40, { sw: 1.8 })), $('span', 'f', icon('star', 40, { sw: 1.8, fill: '#fff' })));
    const sparks = Array.from({ length: 5 }, () => { const i = $('i'); w.append(i); return i; });
    s.append(w);
    let on = false;
    every(1600, () => {
      on = !on;
      w.classList.toggle('on', on);
      if (on) sparks.forEach((p, k) => p.animate([
        { transform: `rotate(${k * 72}deg) translateY(-22px) scaleY(1)`, opacity: 1 },
        { transform: `rotate(${k * 72}deg) translateY(-38px) scaleY(.2)`, opacity: 0 },
      ], { duration: 520, delay: 120, easing: 'ease-out' }));
    });
  });

// 20
def('Day Night', '日夜切换',
  'The sun slides across and is eclipsed into a moon as stars come out.',
  '太阳滑向另一侧并被遮成月亮，星星随之浮现。',
  s => {
    const rays = Array.from({ length: 8 }, (_, i) => `<path d="M26 4v5" transform="rotate(${i * 45} 26 26)"/>`).join('');
    s.innerHTML = `<div class="dn"><i class="st" style="left:16px;top:12px"></i><i class="st" style="left:30px;top:27px;animation-delay:.5s"></i>
      <i class="st" style="left:20px;top:33px;animation-delay:1s"></i>
      <div class="dn-k"><svg class="dn-rays" viewBox="0 0 52 52" width="52" height="52">${rays}</svg><b class="dn-mask"></b></div></div>`;
    const w = s.firstChild;
    every(1800, () => w.classList.toggle('night'));
  });

// 21
def('Padlock', '挂锁解锁',
  'The shackle springs open to unlock and snaps shut again.',
  '锁梁弹起解锁，再咔哒一声锁上。',
  s => {
    s.innerHTML = `<div class="pl"><svg viewBox="0 0 60 70" width="60" height="70"><path class="pl-sh" d="M18 34V22a12 12 0 0 1 24 0v12"/>
      <rect class="pl-body" x="10" y="32" width="40" height="32" rx="7"/><circle class="pl-kh" cx="30" cy="45" r="3.6"/>
      <path class="pl-kh2" d="M30 47v6"/></svg><div class="pl-lab"></div></div>`;
    const w = s.firstChild, lab = s.querySelector('.pl-lab'), svg = s.querySelector('svg');
    let open = false;
    const set = () => {
      w.classList.toggle('open', open);
      lab.innerHTML = open ? T('Unlocked', '已解锁') : T('Locked', '已锁定');
      if (!open) svg.animate([{ transform: 'none' }, { transform: 'rotate(-6deg)' }, { transform: 'rotate(4deg)' }, { transform: 'none' }],
        { duration: 380, delay: 180 });
    };
    set();
    every(1700, () => { open = !open; set(); });
  });

// 22
def('Eye Reveal', '密码可见',
  'The eye blinks, the slash retracts and the password is shown.',
  '眼睛眨动、斜线收回，密码随之显示。',
  s => {
    s.innerHTML = `<div class="er"><span class="er-txt"><span class="er-dots">••••••</span><span class="er-plain">s3cret!</span></span>
      <span class="er-eye"><svg viewBox="0 0 24 24" width="17" height="17"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/>
      <circle cx="12" cy="12" r="3"/><path class="slash" d="M4 4l16 16"/></svg></span></div>`;
    const w = s.firstChild, eye = s.querySelector('.er-eye svg');
    every(1600, () => {
      eye.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(.1)' }, { transform: 'scaleY(1)' }], { duration: 260 });
      setTimeout(() => w.classList.toggle('show'), 130);
    });
  });

// 23
def('Fingerprint', '指纹扫描',
  'A scan line sweeps upward and lights up the ridges.',
  '扫描线自下而上扫过，点亮指纹纹路。',
  s => {
    const arcs = [[4, 200, 340], [9, 150, 390], [14, 140, 400], [19, 128, 412], [24, 135, 395], [29, 150, 380]].map(([r, a0, a1]) => {
      const p = a => [40 + r * Math.cos(a * Math.PI / 180), 46 + r * Math.sin(a * Math.PI / 180)].map(v => v.toFixed(2)).join(' ');
      return `<path d="M${p(a0)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${p(a1)}"/>`;
    }).join('');
    s.innerHTML = `<div class="fp"><svg viewBox="0 0 80 84" width="80" height="84">
      <defs><clipPath id="fpClip"><rect class="fp-clip" x="0" width="80" height="84" y="84"/></clipPath></defs>
      <g class="dim">${arcs}</g><g class="lit" clip-path="url(#fpClip)">${arcs}</g>
      <rect class="fp-line" x="2" width="76" height="2" rx="1" y="84"/></svg></div>`;
    const clip = s.querySelector('.fp-clip'), line = s.querySelector('.fp-line'), w = s.firstChild;
    tick(t => {
      const ph = t % 3.2, p = Math.min(1, ph / 2), y = 84 - easeInOut(p) * 84;
      clip.setAttribute('y', y);
      line.setAttribute('y', y - 1);
      line.style.opacity = p < 1 ? 1 : 0;
      w.classList.toggle('done', ph > 2 && ph < 3);
    });
  });

// 24
def('Cloud Upload', '云端上传',
  'The arrow rises while the bar fills; the cloud fills in when done.',
  '箭头上升、进度条填充；完成后云朵被填满。',
  s => {
    s.innerHTML = `<div class="cu"><div class="cu-cloud">${icon('cloud', 66, { sw: 1.5 })}<span class="cu-arrow">${icon('up', 20, { sw: 2.4 })}</span>
      <span class="cu-ok">${icon('check', 18, { sw: 2.8 })}</span></div><div class="cu-bar"><i></i></div><div class="cu-pct">0%</div></div>`;
    const w = s.firstChild, bar = s.querySelector('.cu-bar i'), pct = s.querySelector('.cu-pct');
    forever(async () => {
      w.classList.remove('done');
      const t0 = performance.now();
      await new Promise(res => {
        const f = n => {
          const p = Math.min(1, (n - t0) / 2400), e = easeInOut(p);
          bar.style.width = e * 100 + '%';
          pct.textContent = Math.round(e * 100) + '%';
          p < 1 ? requestAnimationFrame(f) : res();
        };
        requestAnimationFrame(f);
      });
      w.classList.add('done');
      await sleep(1300);
    });
  });

// 25
def('Trash Drop', '拖入删除',
  'A file drops into the bin, the lid flaps and the can wobbles.',
  '文件落入垃圾桶，桶盖开合，桶身晃动。',
  s => {
    s.innerHTML = `<div class="td"><div class="td-file">${icon('file', 16, { sw: 1.8 })}</div>
      <div class="td-can"><b class="td-lid"></b><div class="td-body"><i></i><i></i><i></i></div></div></div>`;
  });

// 26
def('Copy Done', '复制完成',
  'The icon and label roll over to a check and a tooltip confirms.',
  '图标与文字滚动为对勾，并弹出提示确认。',
  s => {
    s.innerHTML = `<div class="cpy"><div class="cpy-tip">${T('Copied to clipboard', '已复制到剪贴板')}</div>
      <div class="cpy-btn"><span class="ic"><span class="a">${icon('copy', 14)}</span><span class="b">${icon('check', 14, { sw: 2.8 })}</span></span>
      <span class="tx"><span class="a">${T('Copy link', '复制链接')}</span><span class="b">${T('Copied', '已复制')}</span></span></div></div>`;
    const w = s.firstChild, btn = s.querySelector('.cpy-btn');
    forever(async () => {
      await sleep(1100);
      btn.animate([{ transform: 'scale(1)' }, { transform: 'scale(.93)' }, { transform: 'scale(1)' }], { duration: 260 });
      w.classList.add('done');
      await sleep(1600);
      w.classList.remove('done');
    });
  });

// 27
def('Twin Arcs', '双弧旋转',
  'Two arcs spin in opposite directions while their lengths breathe.',
  '两段弧线反向旋转，长度随呼吸伸缩。',
  s => {
    s.innerHTML = `<svg class="ta" viewBox="0 0 100 100" width="96" height="96"><circle class="a" cx="50" cy="50" r="38" pathLength="100"/>
      <circle class="b" cx="50" cy="50" r="24" pathLength="100"/><circle cx="50" cy="50" r="4" fill="#f2f2f2"/></svg>`;
  });

// 28
def('Scroll Mouse', '滚动提示',
  'The wheel dot rolls down to hint that the page scrolls.',
  '滚轮圆点向下滚动，提示页面可以滚动。',
  s => {
    s.innerHTML = `<div class="smo2"><div class="ms"><i></i></div><div class="chev">${icon('chevron', 14, { sw: 2.4 })}${icon('chevron', 14, { sw: 2.4 })}</div></div>`;
  });

// 29
def('Swipe Deck', '卡片滑动',
  'The top card is swiped left or right and the deck moves up.',
  '顶部卡片被左右滑走，下方卡片依次上移。',
  s => {
    const w = $('div', 'sd');
    const order = [0, 1, 2].map(() => {
      const c = $('div', 'sd-c', `<i></i><b></b><b class="s"></b><em class="st yes">${T('LIKE', '喜欢')}</em><em class="st no">${T('NOPE', '跳过')}</em>`);
      w.prepend(c);
      return c;
    });
    s.append(w);
    const slots = [['none', 1], ['translateY(8px) scale(.93) rotate(-4deg)', .72], ['translateY(15px) scale(.86) rotate(4deg)', .5]];
    const layout = () => order.forEach((c, i) => {
      c.style.transform = slots[i][0];
      c.style.filter = `brightness(${slots[i][1]})`;
      c.style.zIndex = 3 - i;
    });
    layout();
    every(1700, async () => {
      const c = order[0], dir = Math.random() < .5 ? -1 : 1;
      c.classList.add(dir > 0 ? 'like' : 'nope');
      const a = c.animate([
        { transform: 'none', opacity: 1 },
        { transform: `translate(${dir * 22}px,-4px) rotate(${dir * 8}deg)`, opacity: 1, offset: .35 },
        { transform: `translate(${dir * 120}px,-18px) rotate(${dir * 26}deg)`, opacity: 0 },
      ], { duration: 650, easing: 'ease-in', fill: 'forwards' });
      order.push(order.shift());
      layout();
      c.style.zIndex = 4;
      await a.finished;
      c.classList.remove('like', 'nope');
      c.style.transition = 'none';
      c.style.zIndex = 1;
      c.style.opacity = 0;
      a.cancel();
      c.offsetWidth;
      c.style.transition = '';
      c.style.opacity = 1;
    });
  });

// 30
def('Step Progress', '步骤进度',
  'The line fills to the next step and each finished step gets a check.',
  '连线填充到下一步，每完成一步就打勾。',
  s => {
    s.innerHTML = `<div class="spw"><div class="sp"><i class="sp-line"><b></b></i>
      ${[1, 2, 3, 4].map(n => `<span class="sp-s"><em>${n}</em>${icon('check', 11, { sw: 3 })}</span>`).join('')}</div><div class="sp-lab"></div></div>`;
    const st = [...s.querySelectorAll('.sp-s')], line = s.querySelector('.sp-line b'), lab = s.querySelector('.sp-lab');
    const names = [['Cart', '购物车'], ['Address', '收货地址'], ['Payment', '支付'], ['Review', '确认订单'], ['All done', '全部完成']];
    let k = -1;
    every(900, () => {
      k = (k + 1) % 7;
      const cur = Math.min(k, 4);
      st.forEach((e, i) => { e.classList.toggle('done', i < cur); e.classList.toggle('cur', i === cur); });
      line.style.width = Math.min(cur, 3) / 3 * 100 + '%';
      lab.innerHTML = T(...names[cur]);
    });
  });

// 31
def('Text Scramble', '文字解码',
  'Random glyphs settle into the next word, letter by letter.',
  '随机字符逐个落定，解码出下一个词。',
  s => {
    const w = $('div', 'tsc');
    s.append(w);
    const WORDS = { en: ['DESIGN', 'MOTION', 'DETAIL', 'RHYTHM', 'CRAFT'], zh: ['设计感', '动效', '细节', '节奏', '匠心'] };
    const GLYPHS = { en: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#%&*+', zh: '动效设计细节节奏匠心光影交互弹性层次秩序' };
    let k = 0;
    const run = () => {
      const words = WORDS[LANG], glyphs = GLYPHS[LANG], word = words[k++ % words.length];
      const t0 = performance.now(), at = [...word].map((_, i) => i * 70 + rand(80, 380));
      const f = n => {
        const dt = n - t0;
        w.innerHTML = [...word].map((ch, i) => dt >= at[i] ? ch
          : `<span class="g">${glyphs[Math.floor(Math.random() * glyphs.length)]}</span>`).join('');
        if (dt < Math.max(...at)) requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    };
    run();
    every(1900, run);
  });

// 32
def('Voice Pulse', '语音脉冲',
  'Rings ripple out from the mic while live levels bounce.',
  '麦克风向外扩散波纹，实时音量条跳动。',
  s => {
    s.innerHTML = `<div class="vp"><div class="vp-core"><i></i><i></i><i></i><div class="vp-btn">${icon('mic', 22)}</div></div>
      <div class="vp-bars">${'<i></i>'.repeat(11)}</div></div>`;
    const bars = [...s.querySelectorAll('.vp-bars i')], btn = s.querySelector('.vp-btn');
    tick(t => {
      let sum = 0;
      bars.forEach((b, i) => {
        const h = 3 + 15 * Math.abs(Math.sin(t * 5.3 + i * .9) * Math.sin(t * 2.1 + i * .45));
        sum += h;
        b.style.height = h + 'px';
      });
      btn.style.transform = `scale(${1 + sum / bars.length / 120})`;
    });
  });

// 33
def('Avatar Stack', '头像堆叠',
  'Overlapping avatars spread apart and hop in a wave.',
  '重叠的头像展开，并依次波浪式跳动。',
  s => {
    s.innerHTML = `<div class="avw"><div class="av"><span>A</span><span>K</span><span>M</span><span class="more">+5</span></div>
      <div class="av-lab">${T('8 people viewing', '8 人正在查看')}</div></div>`;
    const av = s.querySelector('.av'), items = [...av.children];
    let open = false;
    every(1600, () => {
      open = !open;
      av.classList.toggle('spread', open);
      if (open) items.forEach((e, i) => e.animate([{ transform: 'none' }, { transform: 'translateY(-7px)' }, { transform: 'none' }],
        { duration: 380, delay: 120 + i * 70, easing: 'ease-out' }));
    });
  });

// 34
def('Chip Select', '标签多选',
  'Chips toggle on with a check that slides in.',
  '标签被选中时，对勾滑入展开。',
  s => {
    const w = $('div', 'chips');
    const chips = [['Design', '设计'], ['Code', '代码'], ['Motion', '动效'], ['3D', '三维']].map(([en, zh], i) => {
      const c = $('span', 'chip' + (i % 2 ? '' : ' on'), `<b>${icon('check', 10, { sw: 3 })}</b>${T(en, zh)}`);
      w.append(c);
      return c;
    });
    s.append(w);
    let last = -1;
    every(800, () => {
      last = pick(chips.length, last);
      chips[last].classList.toggle('on');
      chips[last].animate([{ transform: 'scale(1)' }, { transform: 'scale(.9)' }, { transform: 'scale(1)' }], { duration: 300 });
    });
  });

// 35
def('Cube Spin', '立方旋转',
  'A wireframe cube tumbles a quarter turn at a time.',
  '线框立方体每次翻转四分之一圈。',
  s => (s.innerHTML = '<div class="cube-w"><div class="cube"><i></i><i></i><i></i><i></i><i></i><i></i></div><i class="cube-sh"></i></div>'));

// 36
def('Infinity Path', '无限轨迹',
  'A comet of light travels endlessly along a figure eight.',
  '一束光沿 8 字轨迹无尽穿行。',
  s => {
    const d = 'M60 40C72 22 100 18 104 40C108 62 72 58 60 40C48 22 16 18 16 40C16 62 48 58 60 40Z';
    s.innerHTML = `<svg class="inf" viewBox="0 0 120 80" width="132" height="88"><path class="bg" d="${d}"/>
      <path class="tail" d="${d}" pathLength="100"/><path class="head" d="${d}" pathLength="100"/></svg>`;
  });
}
