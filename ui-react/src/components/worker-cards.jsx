/**
 * 接活的成员卡片（2026-11-22 从 main.jsx 抽出，原 3914-3974 行）
 *
 * 状态 / 正在处理的任务 / 进度 / 实时输出（不占聊天区）。
 * 内容逐字复制，只加了 export。
 */
import { Avatar } from "./avatar.jsx";

export function WorkerCards({ thread, members }) {
  const tickets = (thread?.tickets || []).filter(
    (t) => String(t.assignee || "").trim() && ["assigned", "fixing", "verify"].includes(String(t.status)),
  );
  if (!tickets.length) return null;
  const steps = thread?.steps || [];
  const streams = thread?.streams || {};
  const activity = thread?.activity || [];
  const colorOf = (name) => {
    const hit = (members || []).find((m) => m.name === name);
    return (hit && hit.color) || "#2F6BFF";
  };
  const avatarOf = (name) => (members || []).find((m) => m.name === name)?.avatar || "";
  const stateOf = (t) => {
    const nm = String(t.assignee);
    const live = activity.find((a) => String(a.text || "").startsWith(nm));
    if (String(t.status) === "verify") {
      return t.kind === "task" ? { text: "待验收", tone: "done" } : { text: "已完成", tone: "done" };
    }
    if (live) return { text: String(live.text).includes("工具") ? "调用工具中" : "正在处理", tone: "run" };
    if (String(t.status) === "testing") return { text: "测试中", tone: "run" };
    if (String(t.status) === "fixing") return { text: "处理中", tone: "run" };
    return { text: "已接取", tone: "wait" };
  };
  const progressOf = (t) => {
    const nm = String(t.assignee);
    const mine = steps.filter((x) => x.agent === nm);
    const done = mine.filter((x) => x.ok === true).length;
    return { done, total: mine.length };
  };
  return (
    <div className="workers">
      <div className="workers-head">
        <span className="workers-title">执行中</span>
        <span className="workers-meta">{tickets.length} 个成员接了活</span>
      </div>
      <div className="workers-list">
        {tickets.map((t) => {
          const st = stateOf(t);
          const pg = progressOf(t);
          const nm = String(t.assignee);
          const live = String(streams[nm] || streams[Object.keys(streams).find((k) => String(k).split("::").pop() === nm)] || "");
          return (
            <div className={"worker-card tone-" + st.tone} key={t.id}>
              <div className="worker-top">
                <Avatar name={nm} src={avatarOf(nm)} />
                <span className="worker-name" style={{ color: colorOf(nm) }}>{nm}</span>
                <span className="worker-state">{st.text}</span>
                <span className="worker-progress">
                  {pg.total ? `${pg.done}/${pg.total} 步` : "未开始"}
                </span>
              </div>
              <div className="worker-task" title={t.title}>{t.title}</div>
              {live ? <div className="worker-live">{live.slice(-160)}</div> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}