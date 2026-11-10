/**
 * 任务进度 · 荧光呼吸 + 粒子（2026-11-10 重做）
 *
 * 设计取向：深色底 + 霓虹呼吸灯 + 粒子星云背景。
 *   · 背景 canvas：漂浮粒子 + 近邻连线，像数据流在流动
 *   · 进度条 / 进行中的任务块 / 状态点：荧光呼吸（明暗 + 光晕同步跳动）
 *   · 任务按成员分泳道，一人一条，块内是任务
 *
 * 数据源仍是后端 workRun（work_run_items 账本），和聊天里的分工同源。
 * 粒子只用 ~40 个，且跟随容器尺寸；卸载时停掉 rAF，不占 CPU。
 */
import { useEffect, useRef, useState } from "react";
import { ask } from "./bridge.js";

const ST_TEXT = { done: "完成", running: "进行中", pending: "待办", failed: "失败" };

/** 粒子背景：漂浮亮点 + 近邻连线 */
function ParticleField() {
  const ref = useRef(null);

  useEffect(() => {
    const cv = ref.current;
    const host = cv && cv.parentElement;
    if (!cv || !host) return undefined;
    const ctx = cv.getContext("2d");
    if (!ctx) return undefined;

    let w = 1;
    let h = 1;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      const r = host.getBoundingClientRect();
      w = Math.max(1, r.width);
      h = Math.max(1, r.height);
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    const N = 40;
    const pts = Array.from({ length: N }, () => ({
      x: Math.random(),
      y: Math.random(),
      vx: (Math.random() - 0.5) * 0.00028,
      vy: (Math.random() - 0.5) * 0.00028,
      r: Math.random() * 1.5 + 0.7,
      ph: Math.random() * Math.PI * 2,
    }));

    let raf = 0;
    let t = 0;
    const draw = () => {
      t += 0.016;
      ctx.clearRect(0, 0, w, h);

      for (const p of pts) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0) p.x += 1;
        if (p.x > 1) p.x -= 1;
        if (p.y < 0) p.y += 1;
        if (p.y > 1) p.y -= 1;
        const a = 0.22 + 0.34 * Math.sin(t * 1.1 + p.ph);
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, p.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(125,200,255,${a.toFixed(3)})`;
        ctx.shadowBlur = 7;
        ctx.shadowColor = "rgba(56,160,255,.9)";
        ctx.fill();
      }

      ctx.shadowBlur = 0;
      const R = 104;
      for (let i = 0; i < pts.length; i += 1) {
        for (let j = i + 1; j < pts.length; j += 1) {
          const dx = (pts[i].x - pts[j].x) * w;
          const dy = (pts[i].y - pts[j].y) * h;
          const d2 = dx * dx + dy * dy;
          if (d2 > R * R) continue;
          const k = 1 - Math.sqrt(d2) / R;
          ctx.beginPath();
          ctx.moveTo(pts[i].x * w, pts[i].y * h);
          ctx.lineTo(pts[j].x * w, pts[j].y * h);
          ctx.strokeStyle = `rgba(56,160,255,${(0.16 * k).toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
      raf = requestAnimationFrame(draw);
    };
    draw();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return <canvas className="tf-particles" ref={ref} aria-hidden="true" />;
}

export default function TaskFlow({ gid = "" }) {
  const [run, setRun] = useState(null);

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const r = await ask("workRun", gid ? { groupId: gid } : {});
      if (!alive) return;
      setRun(r?.data?.run || null);
    };
    tick();
    const id = setInterval(tick, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [gid]);

  const empty = !run || !run.tasks || !run.tasks.length;
  if (empty) {
    return (
      <div className="taskflow is-empty">
        <ParticleField />
        <div className="tf-empty">
          <p>还没有进行中的任务。</p>
          <p className="tf-sub">在聊天里发一个需求，负责人拆成任务后，这里会显示每个成员的进度。</p>
        </div>
      </div>
    );
  }

  const pct = Math.round((run.done / Math.max(1, run.total)) * 100);

  const lanes = [];
  const byWho = new Map();
  for (const t of run.tasks) {
    const who = t.who || "待指派";
    if (!byWho.has(who)) {
      const lane = { who, tasks: [] };
      byWho.set(who, lane);
      lanes.push(lane);
    }
    byWho.get(who).tasks.push(t);
  }

  return (
    <div className="taskflow">
      <ParticleField />

      <div className="tf-head">
        <div className="tf-title" title={run.request}>任务进度</div>
        <div className="tf-count">
          {run.done}/{run.total} · {pct}%
        </div>
      </div>
      <div className="tf-request" title={run.request}>
        {run.request || "（无请求摘要）"}
      </div>
      <div className="tf-progress">
        <div className="tf-progress-fill" style={{ width: pct + "%" }}>
          <span className="tf-progress-glow" />
        </div>
      </div>

      <div className="tf-lanes">
        {lanes.map((lane) => (
          <div className="tf-lane" key={lane.who}>
            <div className="tf-lane-name" title={lane.who}>{lane.who}</div>
            <div className="tf-lane-track">
              {lane.tasks.map((t) => (
                <div
                  className={"tf-chip s-" + t.status}
                  key={t.id}
                  title={(t.title || "") + (t.output ? "\n\n" + t.output : "")}
                >
                  <span className={"tf-chip-dot s-" + t.status} />
                  <span className="tf-chip-idx">{t.seq + 1}</span>
                  <span className="tf-chip-title">{t.title || "（无描述）"}</span>
                  <span className="tf-chip-st">{ST_TEXT[t.status] || t.status}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
