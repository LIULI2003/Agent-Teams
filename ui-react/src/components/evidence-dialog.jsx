/**
 * 运行证据弹窗（2026-11-22 从 main.jsx 抽出）
 *
 * 展示某一轮任务的检查点（产物 / 验收 / 改动 diff）和运行时间线。
 * 完全自包含：只吃 props（ticket / items / events / onClose）+ 一个 Escape 监听。
 */
import { useEffect } from "react";

export function EvidenceDialog({ ticket, items, events, onClose }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="tk-mask" onClick={onClose} role="presentation">
      <div
        className="tk-card evidence-card"
        role="dialog"
        aria-modal="true"
        aria-label="运行证据"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="tk-head">
          <span className="tk-kind task">证据</span>
          <span className="tk-no">#{ticket.no}</span>
          <span className="tk-title">{ticket.title || "任务证据"}</span>
          <button className="tk-x" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </header>
        <div className="evidence-list">
          {!items.length ? (
            <p className="tk-miss">还没有这轮任务的检查点。任务跑完后会有产物/验收/改动证据。</p>
          ) : (
            items.map((c) => (
              <div key={`${c.phase}-${c.taskId}-${c.attempt}`} className="evidence-block">
                <div className="evidence-head">
                  <b>{c.phase}</b>
                  <span className={"evidence-status " + (c.status || "")}>{c.status || "—"}</span>
                  <span>{String(c.updatedAt || "").slice(0, 19).replace("T", " ")}</span>
                </div>
                {c.verifyReport ? (
                  <details>
                    <summary>验收输出</summary>
                    <pre className="tk-pre">{c.verifyReport}</pre>
                  </details>
                ) : null}
                {Array.isArray(c.changes) && c.changes.length ? (
                  <div className="evidence-changes">
                    {c.changes.map((ch) => (
                      <details key={ch.file}>
                        <summary>
                          <span className={"ev-file " + ch.status}>{ch.status}</span>
                          <code>{ch.file}</code>
                          <em>
                            +{ch.added} −{ch.removed}
                          </em>
                        </summary>
                        <pre className="tk-pre">{ch.diff || "（无 diff）"}</pre>
                      </details>
                    ))}
                  </div>
                ) : null}
                {c.output ? <pre className="tk-pre evidence-output">{c.output}</pre> : null}
              </div>
            ))
          )}
        </div>
        {events?.length ? (
          <div className="evidence-events">
            <div className="evidence-events-head">运行时间线</div>
            {events.slice(-120).map((e) => (
              <div key={e.id} className="evidence-event">
                <span className="ev-time">{String(e.createdAt || "").slice(11, 19)}</span>
                <span className={"ev-type t-" + e.type}>{e.type}</span>
                {e.taskId ? <code>{e.taskId}</code> : null}
                <span className="ev-payload">{e.payload}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
