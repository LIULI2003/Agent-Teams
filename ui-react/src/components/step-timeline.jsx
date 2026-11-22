/**
 * 步骤时间线（2026-11-22 从 main.jsx 抽出，原 3975-4067 行）
 *
 * 把引擎的工具调用渲染成一条时间线：图标 + 动作 + 参数预览 + 耗时/状态。
 * 忙的时候每秒重绘一次，把"进行中"显示成已耗时（长命令要有进度反馈）。
 *
 * 依赖都在 lib 里：STEP_ICON（图标）、toolArgPreview（参数压成人话）。
 * 内容逐字复制，只加了 export。
 */
import { useEffect, useState } from "react";
import { STEP_ICON } from "../lib/constants.js";
import { toolArgPreview } from "../lib/tools.js";
export function StepTimeline({ steps, busy }) {
  // 长命令要有进度反馈：忙的时候每秒重绘，把"进行中"显示成已耗时
  const [, tick] = useState(0);
  useEffect(() => {
    if (!busy) return undefined;
    const t = setInterval(() => tick((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const elapsedOf = (s) => {
    if (!busy || !s.ts) return "";
    const [h, m, sec] = String(s.ts).split(":").map(Number);
    if (![h, m, sec].every((x) => Number.isFinite(x))) return "";
    const now = new Date();
    const start = new Date(now);
    start.setHours(h, m, sec, 0);
    let d = Math.round((now - start) / 1000);
    if (d < 0) d += 86400;
    return d >= 1 ? `${d}s` : "";
  };
  // 合并连续同名工具（执行命令 ×12 这种），并丢掉历史遗留的 "tool" 结果壳（那是结果事件，不是新调用）
  const raw = (steps || []).filter((s) => String(s.name || "") !== "tool");
  const list = [];
  for (const s of raw) {
    const prev = list[list.length - 1];
    const sameTool =
      prev &&
      prev.agent === s.agent &&
      prev.name === s.name &&
      s.name !== "delegate" &&
      prev.name !== "delegate" &&
      s.name !== "delegate_result" &&
      prev.name !== "delegate_result";
    if (sameTool) {
      prev.count = (prev.count || 1) + 1;
      prev.ms = (prev.ms || 0) + (s.ms || 0);
      if (s.ok === false) prev.failed = (prev.failed || 0) + 1;
      if (s.ok === null) prev.pending = (prev.pending || 0) + 1;
      prev.ok = prev.failed ? false : prev.pending ? null : true;
      continue;
    }
    list.push({ ...s, count: 1, failed: s.ok === false ? 1 : 0, pending: s.ok === null ? 1 : 0 });
  }
  if (!list.length) return null;
  const done = list.filter((x) => x.ok === true).length;
  const failed = list.filter((x) => x.ok === false).length;
  // harness 语义：一次"模型往返"(turn,step) 里可以并行多个工具调用
  const rounds = new Set(list.map((x) => `${x.turn ?? '-'}:${x.stepNo ?? '-'}`)).size;
  return (
    <div className={"steps" + (busy ? " live" : "")}>
      <div className="steps-head">
        <span className={"steps-dot" + (busy ? " on" : "")} />
        <span className="steps-title">工作流程</span>
        <span className="steps-meta">
          {rounds} 次模型往返 · {list.length} 次工具调用 · {done} 完成{failed ? ` · ${failed} 失败` : ""}
        </span>
      </div>
      <ol className="steps-list">
        {list.map((s, i) => (
          <li
            key={i}
            className={
              "step" + (s.ok === null || s.ok === undefined ? " pending" : s.ok ? " ok" : " err")
            }
          >
            <span className="step-icon">{STEP_ICON[s.name] || "•"}</span>
            <span className="step-label">
              {s.stepNo !== undefined ? <em className="step-round">T{s.turn}S{s.stepNo}</em> : null}
              {TOOL_LABEL[String(s.name || "")] && String(s.name || "").indexOf("delegate") !== 0
                ? TOOL_LABEL[String(s.name || "")]
                : s.label || TOOL_LABEL[String(s.name || "")] || s.name}
              {s.count > 1 ? <b className="step-count">×{s.count}</b> : null}
            </span>
            {s.target || s.args ? (
              <code className="step-target" title={String(s.target || s.args)}>
                {toolArgPreview(s.target || s.args)}
              </code>
            ) : null}
            <span className="step-state">
              {s.failed ? `${s.failed} 失败` : null}
              {s.ok === null || s.ok === undefined
                ? `进行中 ${elapsedOf(s)}`.trim()
                : s.ok
                  ? s.ms
                    ? s.ms + "ms"
                    : "完成"
                  : "失败"}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
