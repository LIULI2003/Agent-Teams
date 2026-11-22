/**
 * 概览卡仪表盘上的粒子动效（2026-11-22 从 main.jsx 抽出）
 *
 * 完全自包含：只用 useRef/useEffect + canvas 2D，不碰任何应用状态。
 * 粒子按各段占比加权，从弧端沿切向发射，然后向切向收敛（沿环带绕行，不飞散）。
 *
 * 尊重 prefers-reduced-motion：开启减少动效时不发射粒子。
 */
import { useEffect, useRef } from "react";

export function DialParticles({ segs }) {
  const ref = useRef(null);
  const segsRef = useRef(segs);
  segsRef.current = segs;

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = 0;
    let stop = false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const parts = [];
    const RADIUS = 52 / 148; // 弧半径（viewBox 148 归一化）
    const CIRC = 2 * Math.PI * 52;
    // 按占比加权随机选一段，从其弧端沿切向发射
    const spawn = () => {
      const segsNow = segsRef.current || [];
      if (!segsNow.length) return;
      const total = segsNow.reduce((a, s) => a + s.pct, 0) || 1;
      let pick = Math.random() * total;
      let seg = segsNow[0];
      for (const s of segsNow) {
        pick -= s.pct;
        if (pick <= 0) {
          seg = s;
          break;
        }
      }
      const endA = ((seg.off + seg.len) / CIRC) * Math.PI * 2; // 弧端极角（3 点钟起，顺时针）
      const a = endA + (Math.random() - 0.5) * 0.14;
      const rr = RADIUS + (Math.random() - 0.5) * 0.055;
      const speed = 0.005 + Math.random() * 0.011;
      parts.push({
        x: 0.5 + rr * Math.cos(a),
        y: 0.5 + rr * Math.sin(a),
        vx: -Math.sin(a) * speed, // 顺时针切向初速
        vy: Math.cos(a) * speed,
        r: 0.35 + Math.random() * 0.85,
        life: 1,
        decay: 0.016 + Math.random() * 0.02,
        ph: Math.random() * Math.PI * 2,
        hue: seg.hue,
      });
    };
    const draw = (t) => {
      if (stop) return;
      if (!reduced && t - last < 33) {
        raf = requestAnimationFrame(draw);
        return;
      }
      last = t;
      const w = cv.clientWidth || 10;
      const h = cv.clientHeight || 10;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      const segsNow = segsRef.current || [];
      const cap = Math.min(40, segsNow.length * 12);
      ctx.clearRect(0, 0, w, h);
      if (!reduced && segsNow.length && parts.length < cap) {
        spawn();
        if (Math.random() < 0.55 && parts.length < cap) spawn();
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        const q = parts[i];
        q.ph += 0.2;
        // 速度向切向收敛：粒子沿环带绕行而非飞散
        const dx = q.x - 0.5;
        const dy = q.y - 0.5;
        const dist = Math.hypot(dx, dy) || 1;
        q.vx += (-dy / dist * 0.014 - q.vx) * 0.055;
        q.vy += (dx / dist * 0.014 - q.vy) * 0.055;
        q.x += q.vx;
        q.y += q.vy;
        q.life -= q.decay;
        if (q.life <= 0 || dist > RADIUS + 0.1) {
          parts.splice(i, 1);
          continue;
        }
        const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(q.ph));
        ctx.beginPath();
        ctx.arc(q.x * w, q.y * h, q.r, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${q.hue}, 85%, 44%, ${0.65 * q.life * tw})`;
        ctx.fill();
      }
      if (!reduced) raf = requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    const vis = () => {
      if (document.hidden) cancelAnimationFrame(raf);
      else if (!reduced && !stop) raf = requestAnimationFrame(draw);
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", vis);
    };
  }, []);

  return <canvas ref={ref} className="ov-dial-spark" aria-hidden="true" />;
}
