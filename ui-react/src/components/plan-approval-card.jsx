/**
 * 计划评审卡（2026-11-24：旧的 PlanApprovalCard 已删除）
 *
 * 计划审批现在只有一条路：DSH plan mode 的 exit_plan_mode →
 * pending_questions(kind=plan-review) → 这张卡（Approve / Keep planning）。
 *
 * 照 DSH 的 composer takeover：有待确认交互时，输入框整块被卡片接管。
 */
import { useMemo, useState } from "react";
import { MarkdownText } from "../markdown/MarkdownText.tsx";
import { parsePlanTable } from "../lib/planTable.js";

/**
 * Markdown 文案：引用稳定（DSH 的 MarkdownText 会按 identity 丢流式缓存）。
 */
const REVIEW_LABELS = {
  code: { copyLabel: "复制", copiedLabel: "已复制" },
  footnotes: "脚注",
};

/**
 * 计划评审 · 输入框接管卡（2026-11-24，DSH plan mode）。
 *
 * 和 DSH 的 exit_plan_mode 审批评审一致：
 *   · 正文是模型提交的**整份 Markdown 计划**（不是任务 JSON）；
 *   · 底部只有两个决定 —— Approve（批准并开始）/ Keep planning（继续规划）；
 *   · 「继续规划」可以把“要改哪里”写在反馈框里，反馈会回到模型，改完再提交。
 *
 * 数据来自 pending_questions（kind=plan-review）；点按钮 = 回答那个问题，
 * 规划轮会当场解冻继续跑 —— 不需要用户再发一条“开始”。
 */
export function PlanReviewCard({ question, busy, onAnswer, onCancel }) {
  const [feedback, setFeedback] = useState("");
  const plan = String(question?.detail || question?.question || "");
  // 结构化分工（照 CrewVela 计划卡）：每行显示负责人/依赖/写入/验收/审查；
  // 完整 Markdown 折叠保留 —— 批准的和执行的是同一份东西。
  const { tasks } = useMemo(() => parsePlanTable(plan), [plan]);
  if (!question) return null;
  const send = (answer) => {
    if (busy) return;
    onAnswer(answer);
  };
  const keepPlanning = () => send(feedback.trim() || "Keep planning");

  return (
    <section className="plan-takeover plan-review" role="region" aria-label="计划评审">
      <div className="plan-takeover-strip">
        <span className="plan-takeover-dot" aria-hidden="true" />
        <span className="plan-takeover-kicker">计划评审</span>
        <span className="plan-review-hint">
          批准后按这份计划派活；「角色」列会写进成员档案，不在团队里的人会自动入队。要改就先写反馈，再点「继续规划」
        </span>
        {onCancel ? (
          <button type="button" className="plan-review-cancel" onClick={onCancel} disabled={busy}>
            停止本轮
          </button>
        ) : null}
      </div>

      <div className="plan-review-scroll">
        {tasks.length ? (
          <div className="plan-rows" role="table" aria-label="待确认分工">
            <div className="plan-rows-head">
              <span>待确认分工</span>
              <em>{tasks.length} 项任务</em>
            </div>
            {tasks.map((t) => (
              <div className="plan-row" role="row" key={t.id}>
                <div className="plan-row-main">
                  <b>{t.ask}</b>
                  <span className="plan-row-owner">
                    {t.owner}
                    {t.role ? ` · ${t.role}` : ""}
                    {t.phase === "test" ? " · 审查" : ""}
                  </span>
                </div>
                <dl className="plan-row-meta">
                  <div>
                    <dt>依赖</dt>
                    <dd>{t.deps.join("、") || "无"}</dd>
                  </div>
                  <div>
                    <dt>写入</dt>
                    <dd>{t.files.join("、") || "未指定"}</dd>
                  </div>
                  <div>
                    <dt>验收</dt>
                    <dd>{t.verify || "未指定"}</dd>
                  </div>
                  <div>
                    <dt>审查</dt>
                    <dd>{t.reviewer || "—"}</dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
        ) : null}
        <details className="plan-review-full">
          <summary>查看完整计划</summary>
          <MarkdownText text={plan} labels={REVIEW_LABELS} />
        </details>
      </div>

      <div className="plan-takeover-foot plan-review-foot">
        <input
          className="plan-review-feedback"
          value={feedback}
          placeholder="要改哪里？写在这里（可留空），再点「继续规划」"
          onChange={(e) => setFeedback(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              keepPlanning();
            }
          }}
          disabled={busy}
        />
        <div className="plan-takeover-secondary plan-review-actions">
          <button type="button" className="plan-review-action" onClick={keepPlanning} disabled={busy}>
            继续规划
          </button>
          <button
            type="button"
            className="plan-review-action plan-takeover-primary"
            onClick={() => send("Approve")}
            disabled={busy}
          >
            {busy ? "提交中…" : "批准并开始"}
          </button>
        </div>
      </div>
    </section>
  );
}
