/**
 * 工单详情弹窗（2026-11-22 从 main.jsx 抽出，原 482-565 行）
 *
 * 单张工单的详情：状态流转、分诊建议、指派。
 * 内容逐字复制，只加了 export。
 */
import { useEffect } from "react";
import { SIDE_LABEL, TICKET_STATES } from "../lib/constants.js";
import { hhmm } from "../lib/format.js";
import { ticketActions, ticketState } from "../lib/tickets.js";
import { pickMember } from "./ticket-board.jsx";

export function TicketDialog({ t, members, onClose, onAct, onEvidence }) {
  const isTask = (t.kind || "bug") === "task" || (!t.repro && !t.expected && !t.actual);
  const state = ticketState(t);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const act = async (kind, patch) => {
    await onAct?.(kind, t.id, patch);
    onClose();
  };
  return (
    <div className="tk-mask" onClick={onClose} role="presentation">
      <div className="tk-card" role="dialog" aria-modal="true" aria-label={`工单 #${t.no}`} onClick={(e) => e.stopPropagation()}>
        <header className="tk-head">
          <span className={"tk-kind " + (isTask ? "task" : "bug")}>{isTask ? "任务" : "缺陷"}</span>
          <span className="tk-no">#{t.no}</span>
          <span className="tk-title">{t.title || "（无标题）"}</span>
          <button className="tk-x" onClick={onClose} aria-label="关闭">✕</button>
        </header>

        <div className="tk-meta">
          <span><em>状态</em><b className={"tk-state " + state.cls}>{state.text}</b></span>
          <span><em>指派</em>{t.assignee || "未指派"}</span>
          <span><em>归属</em>{SIDE_LABEL[t.side || ""] || "未定"}</span>
          <span><em>级别</em>{t.severity || "未定"}</span>
        </div>

        <div className="tk-body">
          <section>
            <h5>复现步骤</h5>
            <p className={t.repro ? "" : "tk-miss"}>{t.repro || "未填写"}</p>
          </section>
          {t.expected ? <section><h5>期望</h5><p>{t.expected}</p></section> : null}
          {t.actual ? <section><h5>实际</h5><p>{t.actual}</p></section> : null}
          {t.impact ? <section><h5>影响</h5><p>{t.impact}</p></section> : null}
          {t.evidence ? (
            <section>
              <h5>证据</h5>
              <pre className="tk-pre">{t.evidence}</pre>
            </section>
          ) : null}
          {Array.isArray(t.deliverable) && t.deliverable.length ? (
            <section>
              <h5>产物（{t.deliverable.length}）</h5>
              <ul className="tk-files">
                {t.deliverable.slice(0, 20).map((f) => <li key={f} title={f}>{f}</li>)}
              </ul>
            </section>
          ) : null}
          <section>
            <h5>流转</h5>
            {Array.isArray(t.history) && t.history.length ? (
              <div className="tk-hist">
                {t.history.map((h, i) => (
                  <span key={i} className="tk-hist-row">
                    <i>{hhmm(h.ts)}</i>
                    {TICKET_STATES[h.from]?.label || h.from || "新建"} → {TICKET_STATES[h.to]?.label || h.to}
                    <b>{h.by || "—"}</b>
                  </span>
                ))}
              </div>
            ) : <p className="tk-miss">还没有状态变更</p>}
            <p className="tk-times">创建 {String(t.createdAt || "—").slice(0, 19).replace("T", " ")} · 更新 {String(t.updatedAt || "—").slice(0, 19).replace("T", " ")}</p>
          </section>
        </div>

        <footer className="tk-acts">
          {onEvidence ? (
            <button className="tk-btn tk-evidence-btn" onClick={onEvidence}>运行证据</button>
          ) : null}
          {(ticketActions(t) || []).map(([to, label]) => (
            <button key={to} className="tk-btn" onClick={() => act("status", { status: to })}>{label}</button>
          ))}
          <button className="tk-btn" onClick={() => act("assign", { side: "frontend", assignee: pickMember(members, "frontend") })}>指派前端</button>
          <button className="tk-btn" onClick={() => act("assign", { side: "backend", assignee: pickMember(members, "backend") })}>指派后端</button>
        </footer>
      </div>
    </div>
  );
}

/** 动态：交接 / 工具 / 代码三条流合成一条时间线（同一件事只出现一次） */
