import React, { useEffect, useRef } from "react";

/**
 * GenBackdrop —— 「汇流 Confluence Weave」生成式背景（见 design/algorithmic-philosophy.md）
 *
 * 零依赖实现（不引入 p5.js，离线 WebView2 / Electron 均可用）：
 * · 种子化：seed = hash(seedKey)（当前会话 id）→ 每个会话拥有独一无二的场，且恒定可复现；
 * · 场：两个八度的值噪声，采样域随时间缓慢漂移；
 * · 粒子：数量随画布面积缩放，沿场线滑行拖丝；黑白单色体系下按主题取灰阶带
 *   （浅色主题 = 纸上墨迹，深色主题 = 暗夜银流），外部传 colors 可覆盖；
 * · 汇流节点：3~5 个缓慢生灭的涡旋，不同色的丝迹在涡旋处短暂交叠；
 * · 丝迹：不清屏，用低透明度罩色衰减（旧迹约 20s 无声退场）；
 * · 性能：rAF 节流 ~30fps、document.hidden 暂停、prefers-reduced-motion 时只渲染静帧。
 */

/* ---------- 种子化随机 ---------- */

/** FNV-1a：字符串 → 32 位种子 */
function hashSeed(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32：确定性 PRNG */
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- 值噪声场 ---------- */

class Field {
  constructor(seed) {
    const rnd = mulberry32(seed);
    const p = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) {
      const j = (rnd() * (i + 1)) | 0;
      [p[i], p[j]] = [p[j], p[i]];
    }
    this.perm = new Uint8Array(512);
    this.vals = new Float32Array(512);
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
      this.vals[i] = rnd();
    }
  }

  /** 平滑值噪声，返回 0..1 */
  noise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const h = (X, Y) => this.vals[(this.perm[X & 255] + (Y & 255)) & 511];
    const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  /** 场角：两个八度、采样域随 t 漂移（t 单位：秒） */
  angle(x, y, t, scale) {
    const n1 = this.noise(x * scale + t * 0.35, y * scale - t * 0.22);
    const n2 = this.noise(x * scale * 0.45 - t * 0.17 + 37.2, y * scale * 0.45 + t * 0.13 + 11.8);
    return (n1 * 1.7 + n2 * 2.6) * Math.PI * 1.35;
  }
}

/* ---------- 汇流节点（涡旋） ---------- */

function makeVortices(rnd, count, w, h) {
  const list = [];
  for (let i = 0; i < count; i++) {
    list.push({
      x: w * (0.16 + rnd() * 0.68),
      y: h * (0.16 + rnd() * 0.68),
      radius: 90 + rnd() * 110,
      strength: 0.5 + rnd() * 0.5,
      dir: rnd() < 0.5 ? 1 : -1,
      period: 22 + rnd() * 18,          // 生灭周期（秒）
      phase: rnd(),                     // 生灭相位错开
    });
  }
  return list;
}

/** 涡旋包络：sin(π·progress) → 缓生缓灭 */
function vortexEnvelope(v, t) {
  const prog = ((t / v.period) + v.phase) % 1;
  return Math.sin(Math.PI * prog);
}

/* ---------- 主题色（黑白单色体系：浅色主题 = 纸上墨迹，深色主题 = 暗夜银流） ---------- */

const THEMES = {
  light: {
    paper: "244, 247, 252",
    inkAlpha: 0.3,
    strokes: ["#1a1e29", "#3d4456", "#646c80", "#8f97a9", "#b6bdc9"],
  },
  dark: {
    // ★ 底纸比「纯黑」偏蓝紫（2026-11-04）：纯黑会让整屏读作「死机」，
    //   偏冷偏紫的深色能与霓虹光效同调，不打架。
    paper: "8, 11, 24",
    inkAlpha: 0.38,
    strokes: ["#eef1f7", "#c4cad6", "#98a0b1", "#6f7789", "#4d5468"],
  },
};

function currentTheme() {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/* ---------- 组件 ---------- */

export default function GenBackdrop({ seedKey = "app", colors }) {
  const ref = useRef(null);

  // palette 只在「内容真正变化」时才重建系统（cards 每 4s 轮询会换数组引用）
  // 外部未传 colors 时使用主题各自的灰阶丝迹带（黑白单色体系）；
  // 只看内容不看引用，避免 4s 轮询换数组导致整个场重建
  const paletteKey = colors && colors.length ? colors.join(",") : "";

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const custom = paletteKey ? paletteKey.split(",") : null; // 未传则按主题灰阶带取色
    const seed = hashSeed(String(seedKey));
    const rnd = mulberry32(seed);
    const field = new Field(seed);

    let W = 0, H = 0, dpr = 1;
    let particles = [];
    let vortices = [];
    let raf = 0;
    let last = 0;
    let simT = rnd() * 1000;          // 场的时间原点也由种子决定
    let stopped = false;
    let themeName = currentTheme();

    const reduced =
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const params = {
      noiseScale: 0.0026,   // 场尺度：越大流向越细碎，0.0026 ≈ 大尺度的缓流
      speed: 34,            // 粒子速度（逻辑像素/秒）
      trailFade: 0.05,      // 罩色衰减：0.05 ≈ 丝迹约 20s 退场
      vortices: 4,
    };

    function resize() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = canvas.clientWidth || window.innerWidth;
      H = canvas.clientHeight || window.innerHeight;
      canvas.width = Math.max(1, Math.round(W * dpr));
      canvas.height = Math.max(1, Math.round(H * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintPaper(1);
      spawn();
    }

    function paintPaper(alpha) {
      const th = THEMES[themeName];
      ctx.fillStyle = `rgba(${th.paper}, ${alpha})`;
      ctx.fillRect(0, 0, W, H);
    }

    function spawn() {
      // 粒子密度随面积：1080p 下约 110 根丝，4K 不失控
      const n = Math.min(260, Math.max(60, Math.round((W * H) / 18000)));
      particles = [];
      for (let i = 0; i < n; i++) particles.push(newParticle(true));
      vortices = makeVortices(rnd, params.vortices, W, H);
    }

    function newParticle(anywhere) {
      const x = rnd() * W;
      const y = rnd() * H;
      return {
        x, y,
        px: x, py: y,
        ci: (rnd() * 5) | 0,            // 丝迹色带槽位（两条灰阶带各 5 色）
        life: 240 + rnd() * 480,        // 帧寿命（30fps 下 8~24s）
        w: 0.8 + rnd() * 0.8,           // 丝宽
      };
    }

    /** 单帧推进（dt 秒） */
    function step(dt) {
      simT += dt;
      const th = THEMES[themeName];

      // 罩色衰减：旧丝迹慢慢退场，不清屏
      ctx.fillStyle = `rgba(${th.paper}, ${params.trailFade})`;
      ctx.fillRect(0, 0, W, H);

      ctx.lineCap = "round";

      // 生灭中的涡旋快照
      const active = [];
      for (const v of vortices) {
        const e = vortexEnvelope(v, simT);
        if (e > 0.02) active.push({ v, e });
      }

      for (const p of particles) {
        const a = field.angle(p.x, p.y, simT, params.noiseScale);
        let vx = Math.cos(a), vy = Math.sin(a);

        // 涡旋：把方向往切线方向弯，形成短暂的汇聚
        for (const { v, e } of active) {
          const dx = v.x - p.x, dy = v.y - p.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > v.radius * v.radius) continue;
          const d = Math.sqrt(d2) || 1;
          const fall = Math.exp(1 - d / v.radius) * e * v.strength;
          const tx = (-dy / d) * v.dir, ty = (dx / d) * v.dir;
          vx += (tx - vx) * fall * 0.55;
          vy += (ty - vy) * fall * 0.55;
        }

        p.px = p.x; p.py = p.y;
        p.x += vx * params.speed * dt;
        p.y += vy * params.speed * dt;
        p.life -= 1;

        // 出界或寿终 → 重生
        if (p.life <= 0 || p.x < -8 || p.x > W + 8 || p.y < -8 || p.y > H + 8) {
          Object.assign(p, newParticle(false));
          continue;
        }

        const cols = custom || th.strokes;
        ctx.strokeStyle = cols[p.ci % cols.length];
        ctx.globalAlpha = th.inkAlpha;
        ctx.lineWidth = p.w;
        ctx.beginPath();
        ctx.moveTo(p.px, p.py);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    function loop(ts) {
      if (stopped) return;
      raf = requestAnimationFrame(loop);
      // ~30fps 节流：这块背景不需要 60fps
      if (ts - last < 33) return;
      const dt = Math.min(0.12, (ts - last) / 1000 || 0.033);
      last = ts;
      step(dt);
    }

    function start() {
      stopped = false;
      cancelAnimationFrame(raf);
      last = 0;
      if (reduced) {
        // 减少动态效果：只渲染一帧静场（多推进一步让丝迹累积出织体）
        for (let i = 0; i < 420; i++) step(0.033);
        return;
      }
      raf = requestAnimationFrame(loop);
    }

    function stop() {
      stopped = true;
      cancelAnimationFrame(raf);
    }

    /* 主题切换（settings.theme 改 data-theme）→ 换墨纸色，铺一次底即自然过渡 */
    const themeObs = new MutationObserver(() => {
      const t = currentTheme();
      if (t === themeName) return;
      themeName = t;
      paintPaper(1);
    });
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const onVis = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", onVis);

    // 窗口失焦也暂停（WebView2 里 document.hidden 不随 WPF/Electron 窗口失焦变化，
    // 后台空转的 rAF 会持续和前台应用抢 GPU）
    const onBlur = () => stop();
    const onFocus = () => { if (!document.hidden) start(); };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);

    resize();
    start();

    return () => {
      stop();
      ro.disconnect();
      themeObs.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
    // paletteKey 而非 colors：避免 4s 轮询换引用导致整个场重建
  }, [seedKey, paletteKey]);

  return <canvas id="gen-backdrop" ref={ref} aria-hidden="true" />;
}
