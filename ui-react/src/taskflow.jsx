/**
 * 任务进度 · 泳道视图（2026-11-10 重做）
 *
 * 参考 agentic UI 的通行做法（Kanopy Labs《Agentic UI Patterns》：
 * 多智能体协作界面推荐「横向泳道，每个智能体一条，任务在泳道之间流动」）：
 *   · 一行 = 一个成员（泳道），一眼看出谁在并行干活
 *   · 泳道里的小块 = 该成员的每个任务，按顺序排
 *   · 状态只用一个小圆点 + 一处蓝色，不做彩色卡片
 *
 * 数据源仍是后端 workRun（work_run_items 账本），和聊天里的分工同源。
 */
import { useEffect, useState } from "react";
import { ask } from "./bridge.js";

const ST_TEXT = { done: "完成", running: "进行中", pending: "待办", failed: "失败" };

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

  if (!run || !run.tasks || !run.tasks.length) {
    return (
      <div className="tf-empty">
        <p>还没有进行中的任务。</p>
        <p className="tf-sub">在聊天里发一个需求，负责人拆成任务后，这里会按成员分泳道显示进度。</p>
      </div>
    );
  }

  const pct = Math.round((run.done / Math.max(1, run.total)) * 100);

  // 按成员分组，保持任务原有顺序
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
        <div className="tf-progress-fill" style={{ width: pct + "%" }} />
      </div>

      <div className="tf-lanes">
        {lanes.map((lane) => (
          <div className="tf-lane" key={lane.who}>
            <div className="tf-lane-name" title={lane.who}>{lane.who}</div>
            <div className="tf-lane-track">
              {lane.tasks.map((t, i) => (
                <div
                  className={"tf-chip s-" + t.status}
                  key={t.id}
                  title={(t.title || "") + (t.output ? "\n\n" + t.output : "")}
                >
                  <span className={"tf-chip-dot s-" + t.status} />
                  <span className="tf-chip-idx">{t.seq + 1}</span>
                  <span className="tf-chip-title">{t.title || "（无描述）"}</span>
                  <span className="tf-chip-st">{ST_TEXT[t.status] || t.status}</span>
                  {i < lane.tasks.length - 1 ? <span className="tf-chip-link" /> : null}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
