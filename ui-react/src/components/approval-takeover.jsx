/**
 * 待确认 · 输入框接管卡（2026-11-27）
 *
 * 和计划评审一致：有待确认操作时，输入框整块被这张卡接管，不再弹居中对话框。
 * 每一项一行：类型 / 标题 / 风险详情 + 批准、拒绝；合并/阻塞保留专门动作。
 * 审批历史折叠在底部，按需展开。
 */
import { useState } from "react";

const KIND_LABEL = { plan: "计划", merge: "合并", blocked: "阻塞", destructive: "高危操作" };
const STATUS_LABEL = { approved: "已批准", rejected: "已拒绝", expired: "已过期", pending: "待确认" };

function riskOf(raw) {
  try {
    const value = JSON.parse(String(raw || ""));
    return typeof value?.safe === "boolean" ? value.safe : null;
  } catch {
    return null;
  }
}

function riskyText(raw) {
  try {
    const p = JSON.parse(String(raw || "{}"));
    const risks = Array.isArray(p.risks) ? p.risks.slice(0, 6).join("\n") : "";
    const command = p?.args?.command ? String(p.args.command).slice(0, 240) : "";
    return [p.taskId ? `任务 ${p.taskId}` : "", command, risks].filter(Boolean).join("\n");
  } catch {
    return String(raw || "").slice(0, 300);
  }
}

export function ApprovalTakeover({
  items = [],
  history = [],
  onApproveMerge,
  onViewMerge,
  onContinue,
  onDecide,
}) {
  const [sending, setSending] = useState("");
  if (!items.length) return null;

  const run = async (key, fn) => {
    if (sending) return;
    setSending(key);
    try {
      await fn?.();
    } finally {
      setSending("");
    }
  };

  return (
    <section className="plan-takeover approval-takeover" role="region" aria-label="待确认">
      <div className="plan-takeover-strip">
        <span className="plan-takeover-dot" aria-hidden="true" />
        <span className="plan-takeover-kicker">待确认</span>
        <span className="approval-hint">
          {items.length} 项操作在等你的决定；批准后成员继续，拒绝会中止这次操作
        </span>
      </div>

      <div className="approval-takeover-body">
        <div className="approval-list">
          {items.map((a) => (
            <div key={a.id} className={"approval-row k-" + a.kind}>
              <div className="approval-row-main">
                <span className="approval-kind">{KIND_LABEL[a.kind] || a.kind}</span>
                <span className="approval-title" title={a.title}>{a.title}</span>
                {a.kind === "destructive" && riskyText(a.payload) ? (
                  <div className="approval-risk-detail">{riskyText(a.payload)}</div>
                ) : null}
              </div>
              <div className="approval-row-act">
                {a.kind === "merge" ? (
                  <>
                    <button
                      className="ok"
                      disabled={!!sending}
                      onClick={() => run(a.id + ":merge", () => onApproveMerge?.(a.refId))}
                    >
                      合并
                    </button>
                    <button
                      disabled={!!sending}
                      onClick={() => run(a.id + ":view", () => onViewMerge?.(a.refId))}
                    >
                      查看
                    </button>
                  </>
                ) : a.kind === "blocked" ? (
                  <button disabled={!!sending} onClick={() => run(a.id + ":continue", () => onContinue?.())}>
                    继续
                  </button>
                ) : (
                  <>
                    <button
                      className="ok"
                      disabled={!!sending}
                      onClick={() => run(a.id + ":ok", () => onDecide?.(a, "approved"))}
                    >
                      批准
                    </button>
                    <button
                      className="danger"
                      disabled={!!sending}
                      onClick={() => run(a.id + ":no", () => onDecide?.(a, "rejected"))}
                    >
                      拒绝
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>

        {history?.length ? (
          <details className="approval-history">
            <summary>审批历史（{history.length}）</summary>
            <div className="approval-history-list">
              {history.slice(0, 30).map((a) => (
                <div key={a.id} className="approval-history-row">
                  <span className="approval-kind">{KIND_LABEL[a.kind] || a.kind}</span>
                  <span className="approval-title">{a.title}</span>
                  {riskOf(a.review) !== null ? (
                    <span className={"approval-h-risk " + (riskOf(a.review) ? "safe" : "bad")}>
                      {riskOf(a.review) ? "风险通过" : "有风险"}
                    </span>
                  ) : null}
                  <span className={"approval-h-status s-" + a.status}>
                    {STATUS_LABEL[a.status] || a.status}
                  </span>
                  <span className="approval-h-time">
                    {String(a.decidedAt || a.createdAt || "").slice(0, 16).replace("T", " ")}
                  </span>
                </div>
              ))}
            </div>
          </details>
        ) : null}
      </div>
    </section>
  );
}
