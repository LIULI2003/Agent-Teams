/**
 * 缺陷工单看板（2026-11-22 从 main.jsx 抽出，原 3818-3898 行 + pickMember）
 *
 * 展示这一轮的工单（任务 / 缺陷），带状态徽章和分诊建议。
 * 依赖都在 lib 里：TICKET_STATES（状态文案与色）、SIDE_LABEL（前端/后端/契约）。
 * 内容逐字复制，只加了 export。
 */
import { SIDE_LABEL, TICKET_STATES } from "../lib/constants.js";

export function pickMember(members, side) {
  const list = members || [];
  const kw = side === "frontend" ? /前端|vue|front|ui/i : /后端|java|spring|back|api/i;
  const hit = list.find((m) => kw.test(String(m.name || "")));
  return hit ? hit.name : "";
}

export function TicketBoard({ tickets, members, onAct }) {
  const list = tickets || [];
  if (!list.length) return null;
  const openCount = list.filter((t) => t.status !== "closed" && t.status !== "rejected").length;
  return (
    <div className="tickets">
      <div className="tickets-head">
        <span className="tickets-title">
          工单
          <span className="tickets-kind">任务 {list.filter((t) => t.kind === "task").length} · 缺陷 {list.filter((t) => t.kind !== "task").length}</span>
        </span>
        <span className="tickets-meta">{openCount} 个未完成 / 共 {list.length}</span>
      </div>
      <div className="tickets-list">
        {list.map((t) => {
          const st = TICKET_STATES[t.status] || TICKET_STATES.new;
          const acts = [];
          if (t.status === "new") acts.push(["reproduced", "已复现"], ["rejected", "作废"]);
          if (t.status === "reproduced") acts.push(["assigned", "指派"]);
          if (t.status === "assigned") {
            acts.push(["fixing", t.kind === "task" ? "开始处理" : "开始修复"]);
            if (t.kind === "task") acts.push(["closed", "完成"]);
          }
          if (t.status === "fixing") {
            // 任务工单必须先过测试关卡，缺陷工单才允许直接提交回归
            if (t.kind === "task") acts.push(["testing", "提交测试"]);
            else acts.push(["verify", "提交待回归"]);
          }
          if (t.status === "testing") acts.push(["verify", "测试通过"], ["fixing", "打回开发"]);
          if (t.status === "verify") acts.push(["closed", "回归通过"], ["fixing", "打回"]);
          if (t.status === "rejected") acts.push(["new", "重新打开"]);
          return (
            <div className={"ticket t-" + t.status + (t.kind === "task" ? " t-task" : "")} key={t.id}>
              <div className="ticket-top">
                <span className="ticket-no">#{t.no}</span>
                {t.kind === "task" ? <span className="ticket-kind-tag">任务</span> : null}
                <span className="ticket-title" title={t.title}>{t.title}</span>
                <span className="ticket-badge" style={{ color: st.color, borderColor: st.color + "44", background: st.color + "12" }}>
                  {st.label}
                </span>
                {t.severity ? <span className={"ticket-sev sev-" + String(t.severity).toLowerCase()}>{t.severity}</span> : null}
                <span className="ticket-side">{SIDE_LABEL[t.side || ""] || t.side}</span>
                {t.assignee ? <span className="ticket-assignee">@{t.assignee}</span> : null}
              </div>
              {t.kind === "task" ? null : t.repro ? (
                <details className="ticket-repro">
                  <summary>复现步骤</summary>
                  <pre>{t.repro}</pre>
                  {t.expected ? <p><b>期望：</b>{t.expected}</p> : null}
                  {t.actual ? <p><b>实际：</b>{t.actual}</p> : null}
                  {t.evidence ? <p><b>证据：</b>{t.evidence}</p> : null}
                </details>
              ) : null}
              <div className="ticket-actions">
                {t.kind === "task" ? (
                  <>
                    {t.status !== "closed" ? (
                      <button className="ticket-btn" onClick={() => onAct("status", t.id, { status: "closed" })}>标记完成</button>
                    ) : null}
                    {t.status === "closed" ? (
                      <button className="ticket-btn" onClick={() => onAct("status", t.id, { status: "fixing" })}>重新打开</button>
                    ) : null}
                  </>
                ) : null}
                {t.kind !== "task" && t.status === "reproduced" ? (
                  <>
                    <button className="ticket-btn" onClick={() => onAct("assign", t.id, { side: "frontend", assignee: pickMember(members, "frontend") })}>指派前端</button>
                    <button className="ticket-btn" onClick={() => onAct("assign", t.id, { side: "backend", assignee: pickMember(members, "backend") })}>指派后端</button>
                  </>
                ) : null}
                {t.kind === "task" ? null : acts.filter(([to]) => to !== "assigned").map(([to, label]) => (
                  <button key={to} className="ticket-btn" onClick={() => onAct("status", t.id, { status: to })}>{label}</button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}