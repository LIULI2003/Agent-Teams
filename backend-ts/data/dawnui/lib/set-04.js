/* Set 04 — "Elastic" (弹性), shown as 01 (36 micro-interactions).
   def(enName, zhName, enDescription, zhDescription, build) — build(stage) fills the card. */
{
const def = UIM.addSet({
  id: '04',
  no: '01',
  name: { en: 'Elastic', zh: '弹性' },
  credit: {
    en: 'Elastic · 36 micro-interactions · plain HTML / CSS / JS · loaders after SVG Spinners / Utkarsh Verma (MIT)',
    zh: '弹性 · 36 个微交互 · 纯 HTML / CSS / JS · 加载动画参考 SVG Spinners / Utkarsh Verma（MIT）',
  },
});

// 01
def('Merge Drops', '融合水滴',
  'Two droplets orbit, merge and pull apart through a gooey filter.',
  '两颗水滴环绕、融合、再分离（粘滞滤镜）。',
  s => {
  s.innerHTML = `<svg width="120" height="110" viewBox="0 0 120 110">
    <defs><filter id="goo"><feGaussianBlur stdDeviation="5"/><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"/></filter></defs>
    <g filter="url(#goo)" fill="#fff"><circle class="a" r="20"/><circle class="b" r="13"/></g></svg>`;
  const a = s.querySelector('.a'), b = s.querySelector('.b');
  tick(t => {
    const ang = t * 1.3, d = 24 + 10 * Math.sin(t * 2.1), cx = 60, cy = 55;
    a.setAttribute('cx', cx - Math.cos(ang) * d * .3);
    a.setAttribute('cy', cy - Math.sin(ang) * d * .3);
    b.setAttribute('cx', cx + Math.cos(ang) * d * .85);
    b.setAttribute('cy', cy + Math.sin(ang) * d * .85);
  });
});

// 02
def('Rubber Search', '橡皮搜索框',
  'The search pill stretches open like rubber.',
  '搜索框像橡皮一样弹性展开。',
  s => (s.innerHTML = `<div class="rs"><span>${icon('search', 11, { sw: 2.6 })}</span><em>${T('Search', '搜索')}</em></div>`));

// 03
def('Rocker Switch', '翘板开关',
  'A physical rocker that tilts in perspective between I and O.',
  '实体翘板开关在 I 与 O 之间透视倾斜。',
  s => {
  const w = $('div', 'rk', '<div class="rk-in"><span>I</span><span>O</span></div>');
  s.append(w);
  setInterval(() => w.classList.toggle('o'), 1600);
});

// 04
def('Leaf Tabs', '数据标签页',
  'Switching ranges re-grows the bar chart with a staggered spring.',
  '切换时间范围，柱状图以错落弹簧重新生长。',
  s => {
  const w = $('div', 'lt'), seg = $('div', 'lt-seg'), ind = $('i', 'lt-ind'), bars = $('div', 'lt-bars');
  seg.append(ind);
  const labs = [...'DWMY'].map(c => { const sp = $('span', '', c); seg.append(sp); return sp; });
  const data = [[10, 7, 7, 14, 24, 32, 38], [34, 38, 30, 22, 8, 6, 6], [14, 8, 6, 16, 26, 34, 40], [22, 30, 38, 34, 24, 14, 8]];
  const bs = Array.from({ length: 7 }, (_, i) => { const b = $('i'); b.style.transitionDelay = i * 35 + 'ms'; bars.append(b); return b; });
  w.append(seg, bars);
  s.append(w);
  const W = 140, cw = (W - 6) / 4, iw = 26, L = i => 3 + i * cw + (cw - iw) / 2;
  let cur = 0;
  const set = (i, prev) => {
    stretch(ind, L(i), W - L(i) - iw, i >= prev ? 1 : -1, .25, .45);
    labs.forEach((l, j) => l.classList.toggle('on', j === i));
    data[i].forEach((h, j) => { bs[j].style.height = h + 'px'; bs[j].style.background = h > 18 ? '#f2f2f2' : '#777'; });
  };
  set(0, 0);
  setInterval(() => { const n = pick(4, cur); set(n, cur); cur = n; }, 1400);
});

// 05
def('Tide Progress', '潮汐进度',
  'A wavy liquid level shows progress.',
  '以起伏的液面表示进度。',
  s => {
  // A wave tile 116px wide, repeated twice so it can scroll seamlessly.
  let d = 'M0 140 L0 8';
  for (let x = 0; x <= 232; x += 4) d += ` L${x} ${8 + 5 * Math.sin((x / 116) * Math.PI * 2)}`;
  d += ' L232 140 Z';
  const wave = cls => `<svg class="${cls}" viewBox="0 0 232 140" width="232" height="140"><path d="${d}" fill="#f0f0f0"/></svg>`;
  s.innerHTML = `<div class="tide"><div class="tide-w">${wave('back')}${wave('')}</div><span>0%</span></div>`;
  const w = s.querySelector('.tide-w'), txt = s.querySelector('span');
  let p = 84, target = 84;
  setInterval(() => (target = rand(8, 92)), 1600);
  tick(() => {
    p += (target - p) * .045;
    w.style.transform = `translateY(${(1 - p / 100) * 116 - 8}px)`;
    txt.textContent = Math.round(p) + '%';
  });
});

// 06
def('Swipe Confirm', '滑动确认',
  'Slide the knob to the end of the track to confirm.',
  '将滑块拖到轨道尽头以确认操作。',
  s => {
  s.innerHTML = `<div class="sw"><div class="sw-fill"></div><span class="sw-hint">›››</span>
    <div class="sw-k"><span class="a">${icon('arrow', 12, { sw: 2.6 })}</span><span class="c">${icon('check', 12, { sw: 2.8 })}</span></div></div>`;
});

// 07
def('Dot Revolve', '圆点公转',
  'A dot circles a thick ring.',
  '一个圆点沿粗圆环公转。',
  s => {
  s.innerHTML = `<svg class="drv" viewBox="0 0 100 100" width="100" height="100">
    <circle cx="50" cy="50" r="38" fill="none" stroke="#3a3a3a" stroke-width="9"/><g><circle cx="50" cy="12" r="5.5" fill="#fff"/></g></svg>`;
});

// 08
def('Blocks Scale', '方块缩放',
  'Four blocks breathe in a clockwise wave.',
  '四个方块按顺时针波浪式呼吸缩放。',
  s => s.append($('div', 'blk', '<i></i><i></i><i></i><i></i>')));

// 09
def('Worm Dots', '蠕虫指示点',
  'A page indicator that crawls between dots like a worm.',
  '页码指示器像蠕虫一样在圆点间爬行。',
  s => {
  const w = $('div', 'worm'), cx = i => 16 + i * 26.5;
  for (let i = 0; i < 5; i++) { const d = $('i'); d.style.left = cx(i) + 'px'; w.append(d); }
  const worm = $('b');
  w.append(worm);
  s.append(w);
  let cur = 1;
  worm.style.left = cx(cur) - 11 + 'px';
  worm.style.right = 138 - cx(cur) - 11 + 'px';
  setInterval(() => {
    const n = pick(5, cur);
    stretch(worm, cx(n) - 11, 138 - cx(n) - 11, n > cur ? 1 : -1, .3, .55);
    cur = n;
  }, 900);
});

// 10
def('Flip Coin', '抛硬币',
  'A coin is tossed, spins in the air and lands.',
  '硬币被抛起、空中翻转后落地。',
  s => (s.innerHTML = '<div class="coin-w"><div class="coin-y"><div class="coin"></div></div><i class="coin-sh"></i></div>'));

// 11
def('Eclipse Half', '半月蚀',
  'A spinning crescent as a lightweight spinner.',
  '一弯新月旋转，作为轻量加载指示。',
  s => s.append($('div', 'ecl')));

// 12
def('Checklist', '待办清单',
  'Tasks get checked and struck through in order.',
  '任务依次被勾选并划线。',
  s => {
  const w = $('div', 'ck');
  const rows = [['Gather requirements', '梳理需求'], ['Sketch wireframes', '绘制线框'], ['Write the handoff', '编写交付文档']].map(([en, zh]) => {
    const r = $('div', 'ck-row', `<b class="ck-box">${icon('check', 9, { sw: 3.4 })}</b><span>${T(en, zh)}</span>`);
    w.append(r);
    return r;
  });
  s.append(w);
  const steps = [[0, 1], [1, 1], [2, 1], null, null, [0, 0], [1, 0], [2, 0], null];
  let k = 0;
  setInterval(() => {
    const st = steps[k++ % steps.length];
    if (!st) return;
    const r = rows[st[0]];
    r.classList.toggle('on', !!st[1]);
    r.animate([{ transform: 'none' }, { transform: 'translateX(5px)' }, { transform: 'translateX(-2px)' }, { transform: 'none' }],
      { duration: 450, easing: 'ease-out' });
  }, 650);
});

// 13
def('Magnet Grid', '磁力点阵',
  'Dots are drawn toward a moving magnet and grow.',
  '点阵被移动的磁点吸引并放大。',
  s => {
  const W = 130, H = 84, dpr = 5, c = $('canvas'); // high DPR so it stays sharp in the zoom view
  c.width = W * dpr; c.height = H * dpr; c.style.width = W + 'px'; c.style.height = H + 'px';
  s.append(c);
  const g = c.getContext('2d');
  g.scale(dpr, dpr);
  const cols = 10, rows = 6, sx = W / cols, sy = H / rows;
  tick(t => {
    g.clearRect(0, 0, W, H);
    const mx = W / 2 + 48 * Math.sin(t * .8), my = H / 2 + 24 * Math.sin(t * 1.27 + 1);
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const x0 = (i + .5) * sx, y0 = (j + .5) * sy, dx = mx - x0, dy = my - y0;
      const k = Math.exp(-(dx * dx + dy * dy) / (2 * 26 * 26));
      const x = x0 + dx * k * .55, y = y0 + dy * k * .55, r = 1.1 + 3.2 * k;
      g.fillStyle = `rgba(255,255,255,${.35 + .65 * k})`;
      g.beginPath();
      g.roundRect(x - r, y - r, 2 * r, 2 * r, r * .45);
      g.fill();
    }
  });
});

// 14
def('Download Ring', '下载进度环',
  'The button collapses into a progress ring, then confirms with a check.',
  '按钮收缩成进度环，完成后以对勾确认。',
  s => {
  const b = $('div', 'dr');
  b.innerHTML = `<span class="dr-txt">${icon('download', 15, { sw: 2.2 })}${T('Download', '下载')}</span>
    <svg class="dr-ring" viewBox="0 0 40 40" width="40" height="40"><circle cx="20" cy="20" r="13" class="bg"/><circle cx="20" cy="20" r="13" class="fg"/></svg>
    <span class="dr-ok">${icon('check', 20, { sw: 2.6 })}</span>`;
  s.append(b);
  const fg = b.querySelector('.fg'), CIRC = 2 * Math.PI * 13;
  fg.style.strokeDasharray = CIRC;
  (async () => {
    for (;;) {
      b.className = 'dr';
      fg.style.strokeDashoffset = CIRC;
      await sleep(1300);
      b.className = 'dr load';
      await sleep(400);
      const t0 = performance.now();
      await new Promise(res => {
        const f = n => {
          const p = Math.min(1, (n - t0) / 1500);
          fg.style.strokeDashoffset = CIRC * (1 - easeInOut(p));
          p < 1 ? requestAnimationFrame(f) : res();
        };
        requestAnimationFrame(f);
      });
      b.className = 'dr load done';
      await sleep(1200);
    }
  })();
});

// 15
def('Squash Play', '挤压播放',
  'A chunky button squashes on press and swaps play and pause.',
  '厚实按钮按下时被挤压，并切换播放与暂停。',
  s => {
  s.innerHTML = `<div class="sq"><div class="sq-base"></div><div class="sq-face">
    <span class="pl off">${icon('play', 36, { fill: '#111', stroke: 'none' })}</span>
    <span class="pa">${icon('pause', 34, { fill: '#111', stroke: 'none' })}</span></div></div>`;
  const face = s.querySelector('.sq-face'), pl = s.querySelector('.pl'), pa = s.querySelector('.pa');
  setInterval(() => {
    face.animate([
      { transform: 'translateY(0)' },
      { transform: 'translateY(9px) scale(1.05,.93)', offset: .3 },
      { transform: 'translateY(-4px) scale(.97,1.04)', offset: .65 },
      { transform: 'translateY(0)' },
    ], { duration: 620, easing: 'ease-out' });
    setTimeout(() => { pl.classList.toggle('off'); pa.classList.toggle('off'); }, 170);
  }, 1500);
});

// 16
def('Ripple Pad', '涟漪面板',
  'Concentric ripples spread across a pad.',
  '同心涟漪在面板上不断扩散。',
  s => {
  const rings = [0, 1, 2, 3].map(i => `<circle cx="71" cy="48" r="44" style="animation-delay:${-i * .75}s"/>`).join('');
  s.innerHTML = `<div class="rp"><svg viewBox="0 0 142 96" width="142" height="96">${rings}</svg></div>`;
});

// 17
def('Bookmark', '书签收藏',
  'Tap to save: the icon fills with a pop; tap again to clear.',
  '点击收藏，图标弹出填充；再次点击取消。',
  s => {
  s.innerHTML = `<div class="bm"><span class="o">${icon('bookmark', 22, { sw: 2.2 })}</span>
    <span class="f">${icon('bookmark', 22, { sw: 2.2, fill: '#fff' })}</span></div>`;
});

// 18
def('Stretch Toggle', '拉伸开关',
  'The knob elongates while it travels, then settles into place.',
  '开关滑块在移动中拉长，到位后回弹。',
  s => {
  const t = $('div', 'stog'), k = $('div', 'stog-k');
  t.append(k);
  s.append(t);
  let on = true;
  const set = () => {
    stretch(k, on ? 92 : 4, on ? 4 : 92, on ? 1 : -1, .3, .55, 'background .35s');
    t.classList.toggle('on', on);
  };
  set();
  setInterval(() => { on = !on; set(); }, 1500);
});

// 19
def('Elastic String', '弹性琴弦',
  'A plucked string vibrates and settles with damping.',
  '被拨动的琴弦振动，并在阻尼下逐渐平息。',
  s => {
  s.innerHTML = `<svg width="160" height="120" viewBox="0 0 160 120"><path fill="none" stroke="#f2f2f2" stroke-width="2"/>
    <circle cx="6" cy="60" r="4.5" fill="#fff"/><circle cx="154" cy="60" r="4.5" fill="#fff"/></svg>`;
  const p = s.querySelector('path');
  let t0 = -1, amp = 0, px = 80;
  tick(t => {
    if (t0 < 0 || t - t0 > 2.4) { t0 = t; amp = (Math.random() < .5 ? -1 : 1) * rand(50, 76); px = rand(60, 100); }
    const dt = t - t0, pull = .35;
    const y = dt < pull
      ? amp * (1 - Math.pow(1 - dt / pull, 3))
      : amp * Math.exp(-2.6 * (dt - pull)) * Math.cos(10 * (dt - pull));
    p.setAttribute('d', `M6 60 Q${px} ${60 + y} 154 60`);
  });
});

// 20
def('Pebble Rating', '卵石评分',
  'Pebbles pop to life as the rating changes.',
  '评分变化时，卵石逐个弹出点亮。',
  s => {
  const w = $('div', 'peb'), row = $('div', 'peb-row'), lab = $('div', 'peb-lab');
  const ps = [26, 23, 21, 19, 18].map((z, i) => {
    const p = $('i');
    p.style.width = z + 'px';
    p.style.height = z * .82 + 'px';
    p.style.transitionDelay = i * 45 + 'ms';
    row.append(p);
    return p;
  });
  w.append(row, lab);
  s.append(w);
  let r = 5;
  const set = () => { ps.forEach((p, i) => p.classList.toggle('on', i < r)); lab.textContent = `${r} / 5`; };
  set();
  setInterval(() => { r = pick(5, r - 1) + 1; set(); }, 1000);
});

// 21
def('Radial Menu', '径向菜单',
  'Actions fan out from a plus button along an arc.',
  '操作按钮沿弧线从加号中展开。',
  s => {
  const w = $('div', 'rm');
  const items = ['heart', 'bookmark', 'share', 'trash'].map(n => { const b = $('b', 'rm-it', icon(n, 11, { sw: 2.2 })); w.append(b); return b; });
  w.append($('div', 'rm-main', icon('plus', 18, { sw: 2.6 })));
  s.append(w);
  const angles = [195, 245, 295, 345], R = 40;
  let open = false;
  const set = () => {
    w.classList.toggle('open', open);
    items.forEach((b, i) => {
      const a = angles[i] * Math.PI / 180;
      b.style.transitionDelay = (open ? i : items.length - 1 - i) * 55 + 'ms';
      b.style.transform = open ? `translate(${Math.cos(a) * R}px,${Math.sin(a) * R}px)` : 'scale(.3)';
      b.style.opacity = open ? 1 : 0;
    });
  };
  set();
  setInterval(() => { open = !open; set(); }, 1600);
});

// 22
def('Snap Grid', '网格吸附',
  'A tile jumps between grid slots and snaps in with a spring overshoot.',
  '方块在九宫格间跳跃，以弹簧回弹吸附到位。',
  s => {
  const g = $('div', 'snap');
  for (let i = 0; i < 9; i++) g.append($('i'));
  const tile = $('b', 'snap-tile');
  g.append(tile);
  s.append(g);
  let cur = 4;
  const place = i => (tile.style.transform = `translate(${(i % 3) * 41}px,${Math.floor(i / 3) * 41}px)`);
  place(cur);
  setInterval(() => { cur = pick(9, cur); place(cur); }, 1100);
});

// 23
def('Scrub Wave', '波形拖动',
  'The waveform lights up as the playhead moves.',
  '播放头移动时，波形逐段点亮。',
  s => {
  const w = $('div', 'scrub');
  const btn = $('div', 'scrub-btn', icon('pause', 12, { fill: '#111', stroke: 'none' }));
  const bars = $('div', 'scrub-bars');
  const N = 30;
  const hs = Array.from({ length: N }, (_, i) => 5 + 26 * Math.abs(Math.sin(i * .55) * Math.sin(i * .21 + 1)) + rand(0, 4));
  const bs = hs.map(h => { const b = $('i'); b.style.height = h + 'px'; bars.append(b); return b; });
  w.append(btn, bars);
  s.append(w);
  tick(t => {
    const p = (t % 4) / 4 * N;
    bs.forEach((b, i) => {
      const near = Math.max(0, 1 - Math.abs(i - p) / 3);
      b.style.background = i < p ? '#f4f4f4' : '#5a5a5a';
      b.style.transform = `scaleY(${1 + near * .25})`;
    });
  });
});

// 24
def('Depth Stack', '景深堆叠',
  'Window cards cycle through depth layers.',
  '窗口卡片在不同景深层之间轮换。',
  s => {
  const w = $('div', 'ds');
  const slots = [
    { x: 10, y: -16, s: 1, z: 4, b: 1 },
    { x: -14, y: -8, s: .92, z: 3, b: .72 },
    { x: 14, y: 12, s: .84, z: 2, b: .52 },
    { x: -12, y: 16, s: .8, z: 1, b: .4 },
  ];
  const cards = slots.map(() => {
    const c = $('div', 'ds-card', '<i></i><span><b></b><b></b></span>');
    w.append(c);
    return c;
  });
  s.append(w);
  let off = 0;
  const set = () => cards.forEach((c, i) => {
    const p = slots[(i + off) % 4];
    c.style.transform = `translate(${p.x}px,${p.y}px) scale(${p.s})`;
    c.style.filter = `brightness(${p.b})`;
    c.style.zIndex = p.z;
  });
  set();
  setInterval(() => { off = (off + 3) % 4; set(); }, 1300); // back card comes to the front
});

// 25
def('Gooey Tab Bar', '粘滞标签栏',
  'The active pill stretches toward the next tab before its tail catches up.',
  '选中胶囊先向目标拉伸，尾部随后跟上。',
  s => {
  const bar = $('div', 'gtab'), ind = $('div', 'gtab-ind'), ic = $('div', 'gtab-icons');
  ['home', 'search', 'heart', 'user'].forEach(n => ic.append($('span', '', icon(n, 13, { sw: 2.2 }))));
  bar.append(ind, ic);
  s.append(bar);
  const W = 146, slot = (W - 8) / 4, iw = 36;
  const L = i => 4 + i * slot + (slot - iw) / 2;
  let cur = 0;
  ind.style.left = L(0) + 'px';
  ind.style.right = W - L(0) - iw + 'px';
  setInterval(() => {
    const n = pick(4, cur);
    stretch(ind, L(n), W - L(n) - iw, n > cur ? 1 : -1);
    cur = n;
  }, 1000);
});

// 26
def('Domino Row', '多米诺',
  'Bars topple left to right, rest on each other, then stand back up.',
  '竖条从左到右依次倒下、相互倚靠，再重新立起。',
  s => {
  const w = $('div', 'dom');
  for (let i = 0; i < 8; i++) {
    const b = $('i');
    b.style.animationDelay = i * .09 + 's';
    b.style.setProperty('--fa', 22 + (7 - i) * 7 + 'deg');
    w.append(b);
  }
  s.append(w);
});

// 27
def('Jelly Pad', '果冻按钮',
  'A soft pad hops side to side with squash and stretch.',
  '软糖按钮左右跳跃，伴随挤压与拉伸。',
  s => (s.innerHTML = '<div class="jelly"><i class="jelly-sh"></i><div class="jelly-pad"></div></div>'));

// 28
def('Bars Fade', '条形渐隐',
  'Three bars flash and fade in sequence — a minimal loading rhythm.',
  '三根竖条依次闪亮、渐隐，极简的加载节奏。',
  s => s.append($('div', 'bars', '<i></i><i></i><i></i>')));

// 29
def('Menu Morph', '菜单变形',
  'Hamburger lines morph into a close icon and an arrow.',
  '汉堡菜单线条变形为关闭图标和箭头。',
  s => {
  const b = $('div', 'mm');
  const L = [0, 1, 2].map(() => { const l = $('i'); b.append(l); return l; });
  s.append(b);
  const S = {
    menu: ['translate(0,-11px)', 'translate(0,0)', 'translate(0,11px)'],
    x: ['rotate(45deg)', 'scaleX(0)', 'rotate(-45deg)'],
    arrow: ['translate(7px,-7px) rotate(32deg) scaleX(.55)', 'translate(0,0)', 'translate(7px,7px) rotate(-32deg) scaleX(.55)'],
  };
  const order = [['menu', 0], ['x', -6], ['menu', 0], ['arrow', -10]];
  let k = 0;
  const set = () => {
    const [st, tilt] = order[k % order.length];
    S[st].forEach((tf, i) => (L[i].style.transform = tf));
    b.style.transform = `rotate(${tilt}deg)`;
  };
  set();
  setInterval(() => { k++; set(); }, 1100);
});

// 30
def('Bloom Toggle', '花开开关',
  'Petals spring open from a bud and close again with a twist.',
  '花瓣从花苞中弹性绽放，再旋转收拢。',
  s => {
  const petals = Array.from({ length: 6 }, (_, i) =>
    `<ellipse cx="50" cy="26" rx="14" ry="22" transform="rotate(${i * 60} 50 50)"/>`).join('');
  s.innerHTML = `<svg class="bloom" viewBox="0 0 100 100" width="100" height="100">
    <defs><radialGradient id="bloomC" cx=".4" cy=".35"><stop offset="0" stop-color="#3a3a3a"/><stop offset="1" stop-color="#0e0e0e"/></radialGradient></defs>
    <g class="petals">${petals}</g><circle cx="50" cy="50" r="14" fill="url(#bloomC)"/></svg>`;
});

// 31
def('Bell Toggle', '铃铛通知',
  'The bell swings and the badge pops when notifications arrive.',
  '新通知到来时铃铛摇摆、角标弹出。',
  s => {
  s.innerHTML = `<div class="bell"><div class="bell-btn"><span class="bell-ic">${icon('bell', 30, { sw: 1.8 })}</span>
    <b class="bell-badge">3</b></div><div class="bell-txt">${T('Notifications on', '通知已开启')}</div></div>`;
});

// 32
def('Detent Dial', '档位旋钮',
  'A knob clicks between detents while nearby ticks light up.',
  '旋钮按档位跳动，附近刻度随之点亮。',
  s => {
  const w = $('div', 'dial');
  const tk = Array.from({ length: 12 }, (_, i) => {
    const e = $('i', 'dial-tick');
    e.style.setProperty('--a', i * 30 + 'deg');
    w.append(e);
    return e;
  });
  const knob = $('div', 'dial-knob', '<b class="dial-ptr"></b>'), num = $('div', 'dial-num');
  w.append(knob, num);
  s.append(w);
  let v = 8;
  const set = () => {
    const a = -150 + v * 30;
    knob.style.transform = `rotate(${a}deg)`;
    num.textContent = v;
    tk.forEach((e, i) => {
      const d = Math.abs(((i * 30 - a) % 360 + 540) % 360 - 180);
      e.classList.toggle('cur', d < 1);
      e.classList.toggle('on', d > 1 && d <= 31);
    });
  };
  set();
  setInterval(() => { v = pick(11, v); set(); }, 900);
});

// 33
def('Ink Switch', '墨水开关',
  'Turning on floods the track with ink from the knob.',
  '打开时，墨水从滑块处向整个轨道晕开。',
  s => {
  const w = $('div', 'ink', '<b class="ink-dot2"></b><div class="ink-k"><i></i></div>');
  s.append(w);
  setInterval(() => w.classList.toggle('on'), 1500);
});

// 34
def('Odometer', '滚轮计数器',
  'Digits roll like a mechanical counter.',
  '数字像机械计数器一样滚动。',
  s => {
  s.innerHTML = `<div class="od"><b class="od-btn m">${icon('minus', 14, { sw: 2.4 })}</b><div class="od-num"></div><b class="od-btn p">${icon('plus', 14, { sw: 2.4 })}</b></div>`;
  const num = s.querySelector('.od-num'), m = s.querySelector('.m'), p = s.querySelector('.p');
  const cols = [0, 1].map(() => {
    const c = $('span', 'od-col'), inner = $('span', '', [...'0123456789'].map(d => `<span>${d}</span>`).join(''));
    c.append(inner);
    num.append(c);
    return inner;
  });
  let v = 53;
  const set = () => String(v).padStart(2, '0').split('').forEach((d, i) => (cols[i].style.transform = `translateY(${-d * 30}px)`));
  set();
  setInterval(() => {
    const n = pick(100, v), btn = n > v ? p : m;
    v = n;
    set();
    btn.classList.add('hit');
    setTimeout(() => btn.classList.remove('hit'), 300);
  }, 1400);
});

// 35
def('Card Fan', '卡片扇形',
  'A stack of cards fans out from a shared pivot, then gathers back.',
  '一叠卡片围绕同一支点扇形展开，再收拢。',
  s => {
  const w = $('div', 'fan');
  [-34, -20, -6, 8].forEach((r, i) => {
    const c = $('div', 'fan-card', '<i></i><b></b><b></b>');
    c.style.setProperty('--r', r + 'deg');
    c.style.setProperty('--x', (i - 1.5) * 6 + 'px');
    c.style.setProperty('--d', (3 - i) * .04 + 's');
    w.append(c);
  });
  s.append(w);
});

// 36
def('Paper Plane', '纸飞机',
  'Pressing Send launches a plane across the button; it lands as Sent.',
  '点击发送，纸飞机掠过按钮飞出，状态变为已发送。',
  s => {
  s.innerHTML = `<div class="pp"><div class="pp-btn"><span class="pp-send">${T('Send', '发送')}</span><span class="pp-sent">${T('Sent', '已发送')}</span></div>
    <div class="pp-plane">${icon('plane', 22, { sw: 1.8 })}</div></div>`;
});
}
