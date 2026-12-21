/* Set 09 — Dashboard: the widgets of the Relay agent-operations dashboard, each cut down to one card
   that fits the 160 × 136 stage. Lime on near-black; numbers count, charts redraw, tasks move along.
   Every card plays on its own; in the zoom viewer a click does the card's one job.
   Classes start with d9- so no older rule can reach them.
   def(enName, zhName, enDescription, zhDescription, build, how) — build(stage) fills the card. */
{
const def = UIM.addSet({
  id: '09',
  no: '06',
  name: { en: 'Dashboard', zh: '仪表盘' },
  sub: { en: '7 Components', zh: '7 个组件' },
  tag: { en: 'DATA WIDGETS', zh: '数据组件' },
  credit: {
    en: 'Dashboard · 7 widgets from the Relay agent dashboard · plain HTML / CSS / JS',
    zh: '仪表盘 · 来自 Relay 智能体面板的 7 个组件 · 纯 HTML / CSS / JS',
  },
});

const now = () => performance.now();
const zoomed = s => !!s.closest('#zoom');
/* fn(e) runs on a click, but only in the zoom viewer: in a tile a click opens the viewer. */
const onTap = (s, fn) => s.addEventListener('click', e => { if (zoomed(s)) fn(e); });
/* step(false) plays every ms; a click runs step(true, e) and the loop waits 5 s before it carries on. */
function run(s, ms, step) {
  let hold = 0;
  every(ms, () => { if (now() > hold) step(false); });
  onTap(s, e => { hold = now() + 5000; step(true, e); });
}
const fmt = (v, dec = 0) => v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
/* Count el's text from the value it shows to v. */
function countTo(el, v, { dec = 0, ms = 700, pre = '' } = {}) {
  const from = el._v ?? v, t0 = now();
  el._v = v;
  cancelAnimationFrame(el._raf);
  const step = () => {
    const k = Math.min(1, (now() - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    el.textContent = pre + fmt(from + (v - from) * e, dec);
    if (k < 1) el._raf = requestAnimationFrame(step);
  };
  step();
}
/* Roll the number in box (class d9-roll) to v; d = 1 rolls up, -1 down. */
function roll(box, v, d = 1) {
  const o = box.lastElementChild, n = $('span', '', String(v));
  box.append(n);
  const e = { duration: 360, easing: 'cubic-bezier(.3,.7,.3,1)' };
  o.animate([{ transform: 'none' }, { transform: `translateY(${-d * 100}%)`, opacity: 0 }], e).onfinish = () => o.remove();
  n.animate([{ transform: `translateY(${d * 100}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], e);
}
const head = (en, zh) => `<div class="d9-h">${T(en, zh)}<svg viewBox="0 0 16 16" width="9" height="9"><path d="M5 11 11 5M6 5h5v5"/></svg></div>`;
const SVG = 'http://www.w3.org/2000/svg';

// 01
def('Run Counters', '运行计数',
  'Running and failed runs side by side; the counts roll as runs start, finish and fail.',
  '运行中与失败的任务并排显示；任务开始、结束或失败时，数字随之滚动。',
  s => {
    const b = $('div', 'd9-rc', `
      <div class="d9 d9-st"><div class="d9-st-t"><i class="d9-dot"><svg viewBox="0 0 16 16"><path d="m4.3 8.3 2.4 2.3 5-5"/></svg></i><b class="d9-roll"><span>12</span></b></div><span>${T('Running', '运行中')}</span></div>
      <div class="d9 d9-st"><div class="d9-st-t"><i class="d9-dot bad"><svg viewBox="0 0 16 16"><path d="M8 4.6 11.4 10.8H4.6Z"/></svg></i><b class="d9-roll"><span>3</span></b></div><span>${T('Failed', '失败')}</span></div>`);
    s.append(b);
    const [ok, bad] = b.querySelectorAll('.d9-roll');
    const badCard = b.querySelectorAll('.d9-st')[1];
    let r = 12, f = 3;
    run(s, 1500, user => {
      if (user || Math.random() < 0.65) {
        const d = user ? 1 : (r <= 9 ? 1 : r >= 15 ? -1 : Math.random() < 0.55 ? 1 : -1);
        r += d; roll(ok, r, d);
      } else {
        const d = f >= 4 ? -1 : 1;
        f += d; roll(bad, f, d);
        if (d > 0) badCard.animate([{ boxShadow: 'inset 0 0 0 1px #ff5a5a, 0 0 18px -4px rgba(255,80,80,.55)' }, { boxShadow: 'inset 0 0 0 1px #2a2a2e' }], { duration: 1100, easing: 'ease-out' });
      }
    });
  }, ['Click to start a run.', '点击开始一个任务。']);

// 02
def('Success Rate', '成功率',
  'The success rate counts to its new value while the step line draws itself and the hatched bars rise.',
  '成功率数字滚到新值，阶梯折线重新描出，斜纹柱同时升起。',
  s => {
    const c = $('div', 'd9 d9-sr', `${head('Run success rate', '任务成功率')}
      <div class="d9-big"><span>96.4</span><small>%</small></div>
      <svg viewBox="0 0 128 58">
        <defs><pattern id="d9hatch" width="3.2" height="3.2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="3.2" height="3.2" fill="#1b1b1e"/><line x1="0" y1="0" x2="0" y2="3.2" stroke="#8a8a90" stroke-width=".8"/></pattern></defs>
        <g class="g"><line x1="0" x2="128" y1="4" y2="4"/><line x1="0" x2="128" y1="20" y2="20"/><line x1="0" x2="128" y1="36" y2="36"/><line x1="0" x2="128" y1="52" y2="52"/></g>
        <rect class="bar" x="63" y="4" width="13" height="48" fill="url(#d9hatch)"/>
        <rect class="bar" x="106" y="4" width="13" height="48" fill="url(#d9hatch)"/>
        <path class="stp" pathLength="1" d="M0 30h6v2h5v-4h5v11h6v-6h4v-3h6v-2h6v-2h7v-5h4v-3h6v4h6v3h6v-2h7v-3h4v-4h10v4h3v-1h6v-3h5v-1h6v-1h20"/>
        <circle class="amb" cx="19" cy="39" r="1.7"/>
      </svg>`);
    s.append(c);
    const val = c.querySelector('.d9-big span'), path = c.querySelector('.stp'), bars = c.querySelectorAll('.bar');
    val._v = 96.4;
    run(s, 4200, () => {
      countTo(val, 95 + Math.random() * 2.9, { dec: 1, ms: 1100 });
      path.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 1300, easing: 'cubic-bezier(.45,0,.2,1)' });
      bars.forEach((b, i) => b.animate([{ transform: 'scaleY(0)' }, { transform: 'none' }], { duration: 700, delay: 350 + i * 160, easing: SPRING, fill: 'backwards' }));
    });
  }, ['Click to redraw.', '点击重新绘制。']);

// 03
def('Agent Sparkline', '智能体走势',
  'An agent\'s recent runs as a sparkline: a new point slides in from the right and the lime dot keeps the latest.',
  '用迷你折线展示智能体最近的运行：新数据点从右侧滑入，青柠色圆点始终标出最新一次。',
  s => {
    const c = $('div', 'd9 d9-sa', `${head('Support Agent', '客服智能体')}
      <svg viewBox="0 0 128 44">
        <defs><pattern id="d9dots" width="7" height="7" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".55" fill="#34343a"/></pattern></defs>
        <rect width="128" height="44" fill="url(#d9dots)"/>
        <g class="ln"></g>
        <circle class="ring" r="3.2"/>
      </svg>
      <div class="d9-meta"><span class="d9-pill"><i></i>${T('Running', '运行中')}</span><span class="d9-mono"><b>48</b>k tok · 1.2s</span></div>
      <div class="d9-ruler"><i></i></div>`);
    s.append(c);
    const g = c.querySelector('.ln'), ring = c.querySelector('.ring'), knob = c.querySelector('.d9-ruler i'), tok = c.querySelector('.d9-meta b');
    const X = i => 4 + i * 24;
    const data = [39, 13, 27, 4, 22, 7];
    let k = 0.45, toks = 48;
    function draw() {
      const pts = data.map((y, i) => `${X(i)},${y}`).join(' ');
      g.innerHTML = `<polyline points="${pts}"/>` + data.map((y, i) =>
        `<circle cx="${X(i)}" cy="${y}" r="${i === data.length - 1 ? 2.1 : 1.6}"${i === data.length - 1 ? ' class="lime"' : ''}/>`).join('');
    }
    function place() { ring.setAttribute('cx', X(5)); ring.setAttribute('cy', data[5]); }
    draw(); place();
    run(s, 1700, () => {
      data.push(4 + Math.random() * 36);
      draw();
      g.querySelectorAll('circle')[5].classList.remove('lime');
      ring.style.opacity = 0;
      g.animate([{ transform: 'none' }, { transform: 'translateX(-24px)' }], { duration: 650, easing: 'cubic-bezier(.5,0,.2,1)' }).onfinish = () => {
        data.shift(); draw(); place();
        ring.style.opacity = '';
      };
      k = k >= 0.9 ? 0.05 : k + 0.06;
      knob.style.left = (k * 100).toFixed(1) + '%';
      toks += 1 + Math.round(Math.random() * 2);
      countTo(tok, toks);
    });
    tok._v = 48;
  }, ['Click to add a run.', '点击添加一次运行。']);

// 04
def('Budget Gauge', '预算仪表',
  'Spend climbs round a dotted arc in lime ticks; at the alert line the gauge turns amber, then the day resets.',
  '花费沿点状弧线以青柠色刻度攀升；到达提醒线时仪表转为琥珀色，随后进入新的一天重新开始。',
  s => {
    const c = $('div', 'd9 d9-bg', `${head('Budget used', '预算已用')}
      <svg viewBox="0 0 200 130"><g class="dots"></g><g class="tk"></g><g class="ends"></g></svg>
      <div class="d9-gv"><span>78</span><small>%</small></div>
      <div class="d9-gl"><b>$390</b> ${T('of $500 today', '/ 今日 $500')}</div>`);
    s.append(c);
    const C = { x: 100, y: 100, r: 82, a0: 200, a1: -20 };
    const P = (a, r) => { const t = a * Math.PI / 180; return [C.x + r * Math.cos(t), C.y - r * Math.sin(t)]; };
    let dots = '';
    for (let a = C.a0; a >= C.a1 - 0.01; a -= 3.6) { const [x, y] = P(a, C.r); dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.1"/>`; }
    c.querySelector('.dots').innerHTML = dots;
    c.querySelector('.ends').innerHTML = [[C.a0, '+'], [C.a1, '−']].map(([a, t]) => {
      const [x, y] = P(a, C.r);
      return `<circle cx="${x}" cy="${y}" r="9"/><text x="${x}" y="${y + 4}">${t}</text>`;
    }).join('');
    const tk = c.querySelector('.tk'), val = c.querySelector('.d9-gv span'), spent = c.querySelector('.d9-gl b');
    const mix = (a, b, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k));
    let shown = 78;
    function draw(v, alert) {
      const end = C.a0 - (C.a0 - C.a1) * v / 100, tail = 72, hot = alert ? [255, 178, 30] : [212, 255, 28];
      let h = '';
      for (let a = end + tail; a >= end; a -= 1.8) {
        if (a > C.a0) continue;
        const k = 1 - (a - end) / tail, [x1, y1] = P(a, C.r - 9), [x2, y2] = P(a, C.r - 9 - 6 - k * 9);
        h += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="rgb(${mix([58, 58, 64], hot, k * k)})" stroke-opacity="${(0.25 + 0.75 * k).toFixed(2)}"/>`;
      }
      tk.innerHTML = h;
    }
    function to(v, ms = 650) {
      const from = shown, t0 = now(), alert = v >= 90;
      c.classList.toggle('alert', alert);
      cancelAnimationFrame(c._raf);
      const step = () => {
        const k = Math.min(1, (now() - t0) / ms), e = 1 - Math.pow(1 - k, 3);
        shown = from + (v - from) * e;
        draw(shown, alert);
        val.textContent = Math.round(shown);
        spent.textContent = '$' + Math.round(shown * 5);
        if (k < 1) c._raf = requestAnimationFrame(step);
      };
      step();
    }
    draw(78, false);
    let v = 78, pause = 0;
    run(s, 900, user => {
      if (pause > 0) { if (--pause === 0) { v = 52; to(v, 900); } return; }
      v = Math.min(96, v + (user ? 6 : 1 + Math.random() * 2.5));
      to(v);
      if (v >= 90) pause = 3;
    });
  }, ['Click to spend more.', '点击增加花费。']);

// 05
def('Live Tasks', '实时任务',
  'A running task spins, then checks off and slides up while the next one starts; the refund waits for approval.',
  '运行中的任务转圈，完成后打勾并上移，下一个任务随即开始；退款请求停在底部等待审批。',
  s => {
    const TASKS = [
      ['Resolve ticket #8841', '处理工单 #8841'], ['Draft reply to Acme', '起草回复给 Acme'],
      ['Summarise call notes', '整理通话纪要'], ['Tag 42 new leads', '标记 42 条新线索'],
      ['Sync CRM contacts', '同步 CRM 联系人'], ['Check refund policy', '核对退款政策'],
    ];
    const IC = {
      done: '<svg viewBox="0 0 16 16"><path d="m5 8.2 2 2 4-4"/></svg>',
      run: '<svg class="spin" viewBox="0 0 16 16"><path d="M11.5 5.5A4.2 4.2 0 1 0 12.2 9"/></svg>',
      wait: '<svg viewBox="0 0 16 16"><path d="M6.4 5.5v5M9.6 5.5v5"/></svg>',
    };
    const c = $('div', 'd9 d9-lt', `${head('Live tasks', '实时任务')}<div class="d9-rows"></div>`);
    s.append(c);
    const rows = c.querySelector('.d9-rows');
    let n = 0;
    const row = (kind, en, zh, tag) => {
      const r = $('div', 'd9-row ' + kind, `<i>${IC[kind]}</i><span class="tx">${T(en, zh)}</span><span class="tag">${tag}</span>`);
      return r;
    };
    const next = () => TASKS[n++ % TASKS.length];
    const tags = { done: T('Done', '完成'), run: T('Running', '运行中'), wait: T('Needs approval', '待审批'), ok: T('Approved', '已批准') };
    rows.append(row('done', ...next(), tags.done), row('run', ...next(), tags.run));
    const wait = row('wait', 'Refund $10,000', '退款 $10,000', tags.wait);
    rows.append(wait);
    every(2300, () => {
      const r = rows.querySelector('.d9-row.run');
      r.className = 'd9-row done';
      r.querySelector('i').innerHTML = IC.done;
      r.querySelector('.tag').innerHTML = tags.done;
      r.querySelector('i').animate([{ transform: 'scale(.4)' }, { transform: 'none' }], { duration: 420, easing: SPRING });
      setTimeout(() => {
        const old = rows.firstElementChild;
        old.animate([{ height: '22px', opacity: 1 }, { height: '0px', marginBottom: '-4px', opacity: 0 }], { duration: 380, easing: 'ease-in-out' }).onfinish = () => old.remove();
        const nr = row('run', ...next(), tags.run);
        rows.insertBefore(nr, wait);
        nr.animate([{ height: '0px', marginBottom: '-4px', opacity: 0 }, { height: '22px', opacity: 1 }], { duration: 420, easing: 'ease-out' });
      }, 700);
    });
    let back;
    onTap(s, () => {
      if (wait.classList.contains('ok')) return;
      wait.classList.add('ok');
      wait.querySelector('i').innerHTML = IC.done;
      wait.querySelector('.tag').innerHTML = tags.ok;
      wait.animate([{ transform: 'scale(.96)' }, { transform: 'none' }], { duration: 380, easing: SPRING });
      clearTimeout(back);
      back = setTimeout(() => {
        wait.classList.remove('ok');
        wait.querySelector('i').innerHTML = IC.wait;
        wait.querySelector('.tag').innerHTML = tags.wait;
      }, 2600);
    });
  }, ['Click to approve the refund.', '点击批准退款。']);

// 06
def('Run Latency', '运行延迟',
  'Median latency counts to its new value and the per-agent deltas flip over, lime when slower than usual.',
  '延迟中位数滚到新值，各智能体的差值逐格翻转，比平时慢的显示为青柠色。',
  s => {
    const AG = [['Support', '客服'], ['Billing', '账单'], ['Research', '调研']];
    const V = [[-0.4, 1.2, 2.1], [-0.2, -0.8, 3.4]];
    const chip = v => `<span class="d9-chip${v > 0 ? ' up' : ''}">${v > 0 ? '+' : ''}${v.toFixed(1)}s</span>`;
    const c = $('div', 'd9 d9-rl', `${head('Run latency', '运行延迟')}
      <div class="d9-big"><span>1.8</span><small>${T('sec', '秒')}</small></div>
      <div class="d9-lg"><span></span>${AG.map(a => `<span class="d9-lh">${T(...a)}</span>`).join('')}
        ${V.map((r, i) => `<span class="d9-chip k">p${i ? 95 : 50}</span>${r.map(chip).join('')}`).join('')}</div>`);
    s.append(c);
    const big = c.querySelector('.d9-big span');
    big._v = 1.8;
    const chips = [...c.querySelectorAll('.d9-chip:not(.k)')];
    run(s, 1800, () => {
      countTo(big, 1.3 + Math.random() * 1.1, { dec: 1, ms: 800 });
      const ch = chips[(Math.random() * chips.length) | 0];
      const v = Math.round((Math.random() * 4.4 - 1) * 10) / 10 || 0.1;
      ch.animate([{ transform: 'none' }, { transform: 'rotateX(90deg)' }], { duration: 160, easing: 'ease-in' }).onfinish = () => {
        ch.textContent = `${v > 0 ? '+' : ''}${v.toFixed(1)}s`;
        ch.classList.toggle('up', v > 0);
        ch.animate([{ transform: 'rotateX(-90deg)' }, { transform: 'none' }], { duration: 260, easing: SPRING });
      };
    });
  }, ['Click for a new reading.', '点击获取新读数。']);

// 07
def('Spend Today', '今日花费',
  'The day\'s spend ticks up cent by cent while new bars push in from the right.',
  '今日花费一分一分往上跳，新的柱条从右侧推入。',
  s => {
    const c = $('div', 'd9 d9-sp', `${head('Spend today', '今日花费')}
      <div class="d9-money">$1,483.31</div>
      <div class="d9-sub"><b>+12%</b> ${T('vs yesterday', '较昨日')}</div>
      <div class="d9-bars"></div>`);
    s.append(c);
    const m = c.querySelector('.d9-money'), bars = c.querySelector('.d9-bars');
    m._v = 1483.31;
    let total = 1483.31;
    const bar = h => { const b = $('i'); b.style.height = h + 'px'; return b; };
    for (let i = 0; i < 34; i++) bars.append(bar(4 + Math.random() * 20));
    run(s, 750, user => {
      total += user ? 25 : 0.08 + Math.random() * 0.9;
      countTo(m, total, { dec: 2, pre: '$', ms: user ? 900 : 500 });
      if (user) m.animate([{ transform: 'scale(1.08)', textShadow: '0 0 14px rgba(212,255,28,.7)' }, { transform: 'none' }], { duration: 600, easing: SPRING });
      const nb = bar(user ? 26 : 4 + Math.random() * 20);
      nb.className = 'new';
      bars.append(nb);
      nb.animate([{ transform: 'scaleY(0)' }, { transform: 'none' }], { duration: 450, easing: SPRING });
      setTimeout(() => nb.classList.remove('new'), 1200);
      const old = bars.firstElementChild;
      old.animate([{ width: '2px', marginRight: '1.6px' }, { width: '0px', marginRight: '0px', opacity: 0 }], { duration: 450, easing: 'ease-in-out' }).onfinish = () => old.remove();
    });
  }, ['Click to add a $25 charge.', '点击添加一笔 $25 的费用。']);
}
