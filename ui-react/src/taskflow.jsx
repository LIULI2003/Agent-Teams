/**
 * 任务流程图 + 进度（2026-11-09）
 *
 * 用户要求：原「代码区」位置放一个"任务流程图进度图"，
 * 不是把整个看板搬进来。这里从后端 workRun 读本轮账本
 * （work_run_items），按依赖顺序画一条纵向流程：
 *   ① 节点 = 一个任务（序号 / 负责人 / 标题 / 状态）
 *   ② 连线 = 依赖关系
 *   ③ 顶部 = 进度条 + 完成数 + 当前进行中
 */
import { useEffect, useState } from "react";
import { ask } from "./bridge.js";

const ST_LABEL = { done: "完成", running: "进行中", pending: "待办", failed: "失败" };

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
        <p className="tf-sub">在聊天里发一个需求，负责人拆成任务后，这里会画出流程图和进度。</p>
      </div>
    );
  }

  const pct = Math.round((run.done / Math.max(1, run.total)) * 100);
  const runningTask = run.tasks.find((t) => t.status === "running");

  return (
    <div className="taskflow">
      <div className="tf-head">
        <div className="tf-title" title={run.request}>任务进度</div>
        <div className="tf-count">
          {pct}% · {run.done}/{run.total}
        </div>
      </div>
      <div className="tf-request" title={run.request}>
        {run.request || "（无请求摘要）"}
      </div>
      <div className="tf-progress">
        <div className="tf-progress-fill" style={{ width: pct + "%" }} />
      </div>
      {runningTask ? (
        <div className="tf-current">
          正在做：<b>{runningTask.who || "某成员"}</b> · {runningTask.title}
        </div>
      ) : null}

      <div className="tf-flow">
        {run.tasks.map((t, i) => {
          const isLast = i === run.tasks.length - 1;
          return (
            <div className="tf-row" key={t.id}>
              <div className="tf-rail">
                <span className={"tf-node s-" + t.status}>
                  {t.status === "done" ? "✓" : t.status === "running" ? "…" : t.seq + 1}
                </span>
                {!isLast ? <span className="tf-line" /> : null}
              </div>
              <div className={"tf-card s-" + t.status}>
                <div className="tf-card-top">
                  <span className="tf-who">{t.who || "待指派"}</span>
                  {t.deps && t.deps.length ? (
                    <span className="tf-deps" title={"依赖：" + t.deps.join("、")}>
                      ⤷ {t.deps.length} 个前置
                    </span>
                  ) : null}
                  <span className={"tf-badge s-" + t.status}>{ST_LABEL[t.status] || t.status}</span>
                </div>
                <div className="tf-task" title={t.title}>{t.title}</div>
                {t.output ? (
                  <div className="tf-out" title={t.output}>{t.output}</div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
