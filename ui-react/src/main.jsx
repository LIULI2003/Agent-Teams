import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { ask, connectEvents, isHosted, onPush, bindPush } from "./bridge.js";
import { findProvider, modelsOf, normalizeBase } from "./providers.js";
import GenBackdrop from "./GenBackdrop.jsx";
import FilePanel from "./FilePanel.jsx";
import { highlightCode, highlightHtmlBlocks } from "./highlight.js";
import PtyTerminal from "./pty.jsx";
import TaskFlow from "./taskflow.jsx";
import { dedupeFlowRows, dedupeHandoffs } from "./flowEvents.js";
import "./styles.css";

// 侧边栏标题随页签切换
const SIDE_TITLES = { home: "工作区", ai: "会话", chat: "会话" };

/** 权限模式 → 输入框下方那枚标签的文案 */
const PERM_LABEL = {
  "danger-full-access": "允许完全访问",
  "workspace-write": "仅工作区可写",
  "read-only": "只读",
};

/** ISO 时间 → "4分钟 / 18小时 / 9天"（会话下拉里用） */
function relTime(iso) {
  const t = Date.parse(String(iso || ""));
  if (!t) return "";
  const d = Date.now() - t;
  if (d < 60_000) return "刚刚";
  const m = Math.floor(d / 60_000);
  if (m < 60) return m + "分钟";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "小时";
  const day = Math.floor(h / 24);
  return day + "天";
}

const FALLBACK = [
  { id: "a1", name: "deepseek", role: "推理 / 架构", status: "待命", output: "", color: "#6E8BFF" },
  { id: "a2", name: "kimi", role: "长文档 / 检索", status: "待命", output: "", color: "#111827" },
  { id: "a3", name: "GLM", role: "通用 / 代码", status: "待命", output: "", color: "#2F6BFF" },
];

function Avatar({ name, src, big }) {
  // 有联网抓到的图标就显示图标；没有则退回首字母
  const [bad, setBad] = useState(false);
  const ok = src && !bad;
  return (
    <span className={"avatar" + (big ? " big" : "") + (ok ? " img" : "")}>
      {ok ? (
        <img src={src} alt={name || ""} onError={() => setBad(true)} />
      ) : (
        (name || "?").trim().charAt(0).toUpperCase()
      )}
    </span>
  );
}

/** 群聊头像：按微信规则用成员头像拼图（1 单图 / 2 并排 / 3 上一下二 / 4 田字 / 5+ 九宫格） */
function GroupAvatar({ members = [], size = 36 }) {
  // 2026-11-09：最多拼 4 个（2×2）。以前取 9 个拼 3 列，
  // 在 26px 的小尺寸下每个格子只剩 8px，看不清是谁，还显得脏。
  const list = (members || []).filter(Boolean).slice(0, 4);
  if (!list.length) return <span className="chat-ava sm">#</span>;
  if (list.length === 1) {
    return (
      <span className="g-ava one" style={{ width: size, height: size }}>
        <span className="g-cell solo"><Avatar name={list[0].name} src={list[0].avatar} /></span>
      </span>
    );
  }
  return (
    <span
      className="g-ava"
      style={{ width: size, height: size, gridTemplateColumns: 'repeat(2, 1fr)' }}
    >
      {list.map((m, i) => (
        <span className="g-cell" key={(m.name || "") + i}>
          <Avatar name={m.name} src={m.avatar} />
        </span>
      ))}
    </span>
  );
}


/** 主题化确认弹窗：替代原生 confirm()（系统白框不跟随应用主题）。appConfirm(msg) 返回 Promise<boolean> */
let confirmListener = null;
const appConfirm = (msg) =>
  new Promise((resolve) => {
    if (confirmListener) confirmListener({ msg, resolve });
    else resolve(window.confirm(msg)); // ConfirmHost 未挂载时的兜底
  });

function ConfirmHost() {
  const [box, setBox] = useState(null);
  useEffect(() => {
    confirmListener = ({ msg, resolve }) => setBox({ msg, resolve });
    return () => { confirmListener = null; };
  }, []);
  const answer = (v) => {
    if (box) box.resolve(v);
    setBox(null);
  };
  return (
    <div className={"dlg-mask" + (box ? " on" : "")} onClick={() => answer(false)}>
      <div className="dlg" role="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dlg-msg">{box?.msg}</div>
        <div className="dlg-btns">
          <button className="dlg-btn" onClick={() => answer(false)}>取消</button>
          <button className="dlg-btn danger" onClick={() => answer(true)}>确定</button>
        </div>
      </div>
    </div>
  );
}

/** 主题化输入弹窗：替代原生 prompt()（Electron 里 prompt 不可靠） */
let promptListener = null;
const appPrompt = (title, value = "") =>
  new Promise((resolve) => {
    if (promptListener) promptListener({ title, value, resolve });
    else resolve(window.prompt(title, value));
  });

function PromptHost() {
  const [box, setBox] = useState(null);
  const [value, setValue] = useState("");
  const inputRef = useRef(null);
  useEffect(() => {
    promptListener = ({ title, value: initial, resolve }) => {
      setBox({ title, resolve });
      setValue(String(initial || ""));
    };
    return () => { promptListener = null; };
  }, []);
  useEffect(() => {
    if (box) inputRef.current?.focus();
  }, [box]);
  const answer = (ok) => {
    if (box) box.resolve(ok ? value : null);
    setBox(null);
  };
  return (
    <div className={"dlg-mask" + (box ? " on" : "")} onClick={() => answer(false)}>
      <div className="dlg" role="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dlg-msg">{box?.title}</div>
        <input
          ref={inputRef}
          className="dlg-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") answer(true);
            if (e.key === "Escape") answer(false);
          }}
        />
        <div className="dlg-btns">
          <button className="dlg-btn" onClick={() => answer(false)}>取消</button>
          <button className="dlg-btn" onClick={() => answer(true)}>确定</button>
        </div>
      </div>
    </div>
  );
}

function RunPanel({ thread, busy, onClose, onStop, onPause, onContinue, onAcceptRisk, onRetry, onVerify, onMerge, onFocusTask, embedded = false }) {
  const [events, setEvents] = useState(null);
  const [artifacts, setArtifacts] = useState(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState(null);
  const [taskReviews, setTaskReviews] = useState({});
  const [taskEvidence, setTaskEvidence] = useState(null);
  const [agentFilter, setAgentFilter] = useState("");
  const [planProbeMsg, setPlanProbeMsg] = useState("");
  const [planCap, setPlanCap] = useState(false);
  useEffect(() => {
    ask("planReviewCapability")
      .then((r) => setPlanCap(r?.data?.enabled === true))
      .catch(() => setPlanCap(false));
  }, []);
  const [replay, setReplay] = useState(null);
  const [replayPaused, setReplayPaused] = useState(false);
  const replayRef = useRef(null);
  useEffect(() => {
    if (replay === null || replayPaused) return undefined;
    const list = (events || []).slice(-80);
    if (replay >= list.length - 1) return undefined;
    replayRef.current = setTimeout(() => setReplay((n) => (n === null ? null : n + 1)), 450);
    return () => clearTimeout(replayRef.current);
  }, [replay, replayPaused, events]);
  const runId = String(thread?.ledger?.runId || "");
  useEffect(() => {
    let alive = true;
    if (!runId) return undefined;
    (async () => {
      const [ev, art] = await Promise.all([
        ask("runEvents", { runId, limit: 200 }),
        ask("artifacts", { runId }),
      ]);
      if (!alive) return;
      setEvents(ev?.data?.items || []);
      setArtifacts(art?.data?.files || []);
    })();
    return () => { alive = false; };
  }, [runId]);
  const tasks = thread?.ledger?.tasks || [];
  const phase = thread?.ledger?.phase || "—";
  const agents = useMemo(() => {
    const map = new Map();
    for (const t of tasks) {
      const name = String(t.who || "待指派");
      if (!map.has(name)) map.set(name, { name, total: 0, done: 0, current: "" });
      const a = map.get(name);
      a.total += 1;
      if (t.done) a.done += 1;
      else if (!a.current) a.current = String(t.task || "");
    }
    return [...map.values()];
  }, [tasks]);
  const visibleTasks = agentFilter ? tasks.filter((t) => String(t.who || "待指派") === agentFilter) : tasks;
  const planReview = (thread?.approvals || []).find(
    (a) => String(a.refId || "").startsWith("plan-review:") && a.status === "pending",
  );
  const autoReviewBlocked = (events || []).some((e) => e.type === "task_review_blocked");
  return (
    <div className="tk-mask run-mask" onClick={onClose} role="presentation">
      <div className="tk-card run-panel" role="dialog" aria-modal="true" aria-label="运行面板" onClick={(e) => e.stopPropagation()}>
        <header className="tk-head">
          <span className="tk-kind task">运行</span>
          <span className="tk-title">Agent 运行面板</span>
          {!embedded ? <button className="tk-x" onClick={onClose} aria-label="关闭">✕</button> : null}
        </header>
        <div className="run-summary">
          <span className={"run-dot" + (busy ? " live" : "")} />
          <b>{busy ? "运行中" : "空闲"}</b>
          <em>阶段 {phase}</em>
          <em>{tasks.filter((t) => t.done).length}/{tasks.length} 任务</em>
          {thread?.ralph ? (
            <em className="run-ralph">Ralph {thread.ralph.status} · {thread.ralph.rounds}/{thread.ralph.maxRounds}</em>
          ) : null}
          {busy ? <button className="run-pause" onClick={onPause}>暂停</button> : null}
          {busy ? <button className="run-stop" onClick={onStop}>停止全部</button> : null}
          {!busy && phase === "paused" ? (
            <button className="run-continue" onClick={onContinue}>继续</button>
          ) : null}
          {!busy && phase === "paused" && autoReviewBlocked ? (
            <button className="run-accept-risk" onClick={onAcceptRisk}>风险放行</button>
          ) : null}
          {!busy && thread?.pendingMerge ? (
            <button className="run-merge" onClick={onMerge}>
              {thread.pendingMerge.status === "blocked" ? "强制合并" : "合并本轮"}
            </button>
          ) : null}
          <button
            className="run-report"
            onClick={async () => {
              const r = await ask("runReport", { runId });
              const md = String(r?.data?.markdown || "");
              if (!md) return;
              const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = `${runId || "run"}.md`;
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 1000);
            }}
          >
            导出报告
          </button>
          {thread?.pendingPlan && planCap ? (
            <button
              className="run-plan-start"
              onClick={() => {
                setPlanProbeMsg("DSH 评审已发起，等待计划评审卡…");
                void ask("planProbe", { text: JSON.stringify(thread.pendingPlan) })
                  .then((r) => setPlanProbeMsg(r?.data?.ok ? "DSH 评审已返回" : `DSH 评审失败：${r?.data?.error || "未知错误"}`))
                  .catch((e) => setPlanProbeMsg(`DSH 评审失败：${String(e?.message || e)}`));
              }}
              title="用 DSH 原生 plan mode 评审当前计划（需 AT_PLAN_PROBE=1 与 AT_PLAN_HUMAN_REVIEW=1）"
            >
              DSH 评审
            </button>
          ) : null}
          {!busy && tasks.length && tasks.every((t) => t.done) && !thread?.pendingMerge && phase !== "done" ? (
            <button className="run-verify" onClick={onVerify}>重跑验证</button>
          ) : null}
        </div>
        {planProbeMsg ? <div className="run-plan-probe-msg">{planProbeMsg}</div> : null}
        {agents.length ? (
          <div className="run-agents">
            {agents.map((a) => (
              <button
                key={a.name}
                className={"run-agent-card" + (agentFilter === a.name ? " on" : "")}
                onClick={() => setAgentFilter((v) => (v === a.name ? "" : a.name))}
                title={a.current || "没有待执行任务"}
              >
                <Avatar name={a.name} />
                <span className="run-agent-name">{a.name}</span>
                <span className="run-agent-count">
                  {a.done}/{a.total}
                </span>
                <span className={"run-agent-state" + (!a.current && a.done === a.total ? " done" : "")}>
                  {busy && a.current ? "运行中" : a.current ? "待执行" : "已完成"}
                </span>
                {a.current ? <em>{a.current}</em> : null}
              </button>
            ))}
            {agentFilter ? (
              <button className="run-agent-clear" onClick={() => setAgentFilter("")}>全部成员</button>
            ) : null}
          </div>
        ) : null}
        <div className="run-search">
          <input
            value={q}
            placeholder="检索本会话消息 / 运行事件（回车）"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={async (e) => {
              if (e.key !== "Enter") return;
              const query = q.trim();
              if (!query) return;
              const r = await ask("search", { q: query, limit: 30 });
              setResults(r?.data?.items || []);
            }}
          />
          {results ? <button onClick={() => { setResults(null); setQ(""); }}>清除</button> : null}
        </div>
        {thread?.pendingMerge ? (
          <div className="run-merge-note">
            <span className={thread.pendingMerge.status === "blocked" ? "bad" : ""}>
              {thread.pendingMerge.status === "blocked" ? "验证未过 · 待处理" : "待合并"}
            </span>
            <em>{String(thread.pendingMerge.summary || "").split("\n")[0]}</em>
          </div>
        ) : null}
        {planReview ? (
          <div className="run-plan-review">
            <div className="run-plan-review-head">
              <b>DSH 计划评审</b>
              <span>plan mode 正在等待人工决定</span>
            </div>
            <pre>{String(planReview.payload || "").slice(0, 6000)}</pre>
            <div className="run-plan-review-act">
              <button
                className="ok"
                onClick={async () => {
                  await ask("approvalDecide", { kind: planReview.kind, refId: planReview.refId, decision: "approved" });
                  onClose?.();
                }}
              >
                批准计划
              </button>
              <button
                onClick={async () => {
                  await ask("approvalDecide", { kind: planReview.kind, refId: planReview.refId, decision: "rejected" });
                  onClose?.();
                }}
              >
                继续规划
              </button>
            </div>
          </div>
        ) : null}
        {results ? (
          <div className="run-search-results">
            {!results.length ? <p className="tk-miss">没有匹配结果。</p> : results.map((r) => (
              <div className="run-search-row" key={r.kind + r.id}>
                <span>{r.kind === "event" ? "事件" : "消息"}</span>
                <b>{r.who || "—"}</b>
                <em>{String(r.at || "").slice(0, 16).replace("T", " ")}</em>
                <p>{r.text}</p>
              </div>
            ))}
          </div>
        ) : null}
        <div className="run-body">
          <div className="run-sec">任务{agentFilter ? ` · ${agentFilter}` : ""}</div>
          {!visibleTasks.length ? <p className="tk-miss">{agentFilter ? "这个成员没有任务。" : "还没有任务。"}</p> : (
            <div className="run-tasks">
              {visibleTasks.map((t) => (
                <div className="run-task" key={t.id}>
                  <span className={"run-task-dot" + (t.done ? " done" : "")} />
                  <code>{t.id}</code>
                  <b>{t.who}</b>
                  <span className="run-task-title">{t.task}</span>
                  <em>{t.done ? "完成" : "待执行"}</em>
                  {taskReviews[t.id] ? (
                    <span className={"run-task-risk " + (taskReviews[t.id].safe === false ? "bad" : "safe")}>
                      {taskReviews[t.id].safe === false ? "风险" : "安全"}
                    </span>
                  ) : null}
                  {!busy ? (
                    <button
                      className="run-review-task"
                      onClick={async () => {
                        const r = await ask("reviewTask", { runId: thread?.ledger?.runId, taskId: t.id });
                        setTaskReviews((m) => ({ ...m, [t.id]: r?.data?.review || { safe: null, raw: r?.data?.raw } }));
                      }}
                      title="用负责人模型审查这个任务再执行"
                    >
                      审
                    </button>
                  ) : null}
                  <button
                    className="run-review-task"
                    onClick={async () => {
                      const r = await ask("runCheckpoints", { runId: thread?.ledger?.runId });
                      const items = (r?.data?.items || []).filter((c) => String(c.taskId) === String(t.id));
                      setTaskEvidence({ ticket: { no: t.id, title: t.task }, items, events: events || [] });
                    }}
                    title="查看任务证据"
                  >
                    证
                  </button>
                  {!busy ? (
                    <button className="run-retry" onClick={() => onRetry?.(t.id)} title="把任务重新标成待执行">
                      重试
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
          <div className="run-sec">项目产物</div>
          {!runId ? <p className="tk-miss">当前还没有运行账本；发起一轮任务后这里会出现产物。</p> : artifacts === null ? <p className="tk-miss">加载中…</p> : !artifacts.length ? <p className="tk-miss">还没有 PRD / ARCH / API / PROGRESS 产物。</p> : (
            <div className="run-artifacts">
              {artifacts.map((f) => (
                <details key={f.name} className="run-artifact">
                  <summary><code>{f.name}</code><em>{f.text.length} 字符</em></summary>
                  <pre className="tk-pre">{f.text}</pre>
                </details>
              ))}
            </div>
          )}
          <div className="run-sec">时间线</div>
          <div className="run-replay">
            <button
              className="run-replay-btn"
              disabled={!events?.length}
              onClick={() => {
                setReplay(replay === null ? 0 : null);
                setReplayPaused(false);
              }}
            >
              {replay === null ? "回放" : "退出回放"}
            </button>
            {replay !== null ? (
              <>
                <button className="run-replay-btn" onClick={() => setReplayPaused((v) => !v)}>
                  {replayPaused ? "继续回放" : "暂停回放"}
                </button>
                <input
                  className="run-replay-range"
                  type="range"
                  min={0}
                  max={Math.max(0, Math.min(80, events?.length || 1) - 1)}
                  value={replay}
                  onChange={(e) => {
                    setReplayPaused(true);
                    setReplay(Number(e.target.value));
                  }}
                  aria-label="回放进度"
                />
              </>
            ) : null}
            {replay !== null ? <span>事件 {replay + 1} / {Math.min(80, events?.length || 0)}</span> : null}
          </div>
          {!runId ? <p className="tk-miss">当前还没有运行事件。</p> : events === null ? <p className="tk-miss">加载中…</p> : !events.length ? <p className="tk-miss">还没有运行事件。</p> : (
            <div className="run-events">
              {events.slice(-80).map((e, i) => (
                <div
                  className={"run-event" + (replay === i ? " on" : "") + (e.taskId ? " task-link" : "")}
                  key={e.id}
                  onClick={() => {
                    if (e.taskId) onFocusTask?.(e.taskId);
                  }}
                >
                  <span>{String(e.createdAt || "").slice(11, 19)}</span>
                  <b>{e.type}</b>
                  {e.taskId ? <code>{e.taskId}</code> : null}
                  <em>{e.payload}</em>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {taskEvidence ? (
        <EvidenceDialog
          ticket={taskEvidence.ticket}
          items={taskEvidence.items}
          events={taskEvidence.events}
          onClose={() => setTaskEvidence(null)}
        />
      ) : null}
    </div>
  );
}

function PlanEditDialog({ plan, onClose, onSaved }) {
  const [goal, setGoal] = useState(plan?.goal || "");
  const [scope, setScope] = useState(plan?.scope || "");
  const [assumptions, setAssumptions] = useState((plan?.assumptions || []).join("\n"));
  const [acceptance, setAcceptance] = useState((plan?.acceptance || []).join("\n"));
  const [tasksJson, setTasksJson] = useState(JSON.stringify(plan?.tasks || [], null, 2));
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const split = (s) => String(s || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  return (
    <div className="dlg-mask on" onClick={onClose}>
      <div className="dlg plan-edit" role="dialog" aria-label="修改计划" onClick={(e) => e.stopPropagation()}>
        <div className="plan-edit-head">
          <b>修改计划</b>
          <span>只改计划，不重新规划；任务图 JSON 可直接改。</span>
        </div>
        <label>目标</label>
        <input value={goal} onChange={(e) => setGoal(e.target.value)} />
        <label>范围</label>
        <textarea rows={2} value={scope} onChange={(e) => setScope(e.target.value)} />
        <label>假设（一行一条）</label>
        <textarea rows={3} value={assumptions} onChange={(e) => setAssumptions(e.target.value)} />
        <label>验收标准（一行一条）</label>
        <textarea rows={3} value={acceptance} onChange={(e) => setAcceptance(e.target.value)} />
        <label>任务图 JSON</label>
        <textarea
          rows={7}
          className="plan-edit-tasks"
          value={tasksJson}
          onChange={(e) => { setTasksJson(e.target.value); setErr(""); }}
          spellCheck={false}
        />
        {err ? <div className="plan-edit-err">{err}</div> : null}
        <div className="plan-edit-foot">
          <button onClick={onClose}>取消</button>
          <button
            className="plan-edit-save"
            disabled={saving}
            onClick={async () => {
              let tasks;
              try {
                tasks = JSON.parse(tasksJson);
                if (!Array.isArray(tasks)) throw new Error("任务图必须是数组");
              } catch (e) {
                setErr(`任务 JSON 不合法：${String(e?.message || e)}`);
                return;
              }
              setSaving(true);
              try {
                await ask("planRevise", {
                  goal,
                  scope,
                  assumptions: split(assumptions),
                  acceptance: split(acceptance),
                  tasks,
                });
                await onSaved?.();
                onClose();
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "保存中…" : "保存修改"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ApprovalInbox({ items, history, onClose, onViewPlan, onApprovePlan, onApproveMerge, onViewMerge, onContinue, onDecide }) {
  const label = { plan: "计划", merge: "合并", blocked: "阻塞", destructive: "高危操作" };
  const statusLabel = { approved: "已批准", rejected: "已拒绝", expired: "已过期", pending: "待确认" };
  const planHistory = (history || []).filter((a) => a.kind === "plan");
  const riskOf = (raw) => {
    try {
      const v = JSON.parse(String(raw || ""));
      return typeof v?.safe === "boolean" ? v.safe : null;
    } catch {
      return null;
    }
  };
  const riskyText = (raw) => {
    try {
      const p = JSON.parse(String(raw || "{}"));
      const risks = Array.isArray(p.risks) ? p.risks.slice(0, 6).join("\n") : "";
      return [p.taskId ? `任务 ${p.taskId}` : "", risks].filter(Boolean).join("\n");
    } catch {
      return String(raw || "").slice(0, 300);
    }
  };
  const planText = (raw) => {
    try {
      const p = JSON.parse(String(raw || "{}"));
      return [
        `目标：${p.goal || ""}`,
        `范围：${p.scope || ""}`,
        `验收：${(Array.isArray(p.acceptance) ? p.acceptance : []).join("；")}`,
        `任务：${(Array.isArray(p.tasks) ? p.tasks : []).map((t) => `${t.id}→${t.to}`).join("、")}`,
      ].join("\n");
    } catch {
      return String(raw || "").slice(0, 800);
    }
  };
  return (
    <div className="dlg-mask on approval-mask" onClick={onClose}>
      <div className="dlg approval-dlg" role="dialog" aria-label="待确认" onClick={(e) => e.stopPropagation()}>
        <div className="approval-head">
          <b>待确认</b>
          <span>{items.length} 项</span>
          <button className="approval-x" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        {!items.length ? (
          <p className="approval-empty">没有待确认的事项。</p>
        ) : (
          <div className="approval-list">
            {items.map((a) => (
              <div key={a.id} className={"approval-row k-" + a.kind}>
                <div className="approval-row-main">
                  <span className="approval-kind">{label[a.kind] || a.kind}</span>
                  <span className="approval-title">{a.title}</span>
                  {a.kind === "destructive" ? <div className="approval-risk-detail">{riskyText(a.payload)}</div> : null}
                </div>
                <div className="approval-row-act">
                  {a.kind === "plan" ? (
                    <>
                      <button className="ok" onClick={onApprovePlan}>批准</button>
                      <button onClick={onViewPlan}>查看计划</button>
                    </>
                  ) : a.kind === "merge" ? (
                    <>
                      <button className="ok" onClick={() => onApproveMerge(a.refId)}>合并</button>
                      <button onClick={() => onViewMerge(a.refId)}>查看</button>
                    </>
                  ) : a.kind === "blocked" ? (
                    <button onClick={onContinue}>继续</button>
                  ) : (
                    <>
                      <button className="ok" onClick={() => onDecide(a, "approved")}>批准</button>
                      <button className="danger" onClick={() => onDecide(a, "rejected")}>拒绝</button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {history?.length ? (
          <details className="approval-history">
            <summary>审批历史（{history.length}）</summary>
            <div className="approval-history-list">
              {history.slice(0, 30).map((a) => (
                <div key={a.id} className="approval-history-row">
                  <span className="approval-kind">{label[a.kind] || a.kind}</span>
                  <span className="approval-title">{a.title}</span>
                  {riskOf(a.review) !== null ? (
                    <span className={"approval-h-risk " + (riskOf(a.review) ? "safe" : "bad")}>
                      {riskOf(a.review) ? "风险通过" : "有风险"}
                    </span>
                  ) : null}
                  <span className={"approval-h-status s-" + a.status}>{statusLabel[a.status] || a.status}</span>
                  <span className="approval-h-time">{String(a.decidedAt || a.createdAt || "").slice(0, 16).replace("T", " ")}</span>
                </div>
              ))}
            </div>
          </details>
        ) : null}
        {planHistory.length ? (
          <details className="approval-history plan-history">
            <summary>计划版本（{planHistory.length}）</summary>
            <div className="approval-history-list">
              {planHistory.slice(0, 20).map((a) => (
                <details key={a.id} className="plan-version">
                  <summary>
                    <span className="approval-title">{a.title}</span>
                    <span className={"approval-h-status s-" + a.status}>{statusLabel[a.status] || a.status}</span>
                    <span className="approval-h-time">{String(a.decidedAt || a.createdAt || "").slice(0, 16).replace("T", " ")}</span>
                  </summary>
                  <pre>{planText(a.payload)}</pre>
                </details>
              ))}
            </div>
          </details>
        ) : null}
      </div>
    </div>
  );
}

function Card({ card, onOpen, hidden }) {
  return (
    <button
      className={"card" + (hidden ? " src-hidden" : "")}
      onClick={(ev) => onOpen(card, ev)}
    >
      <div className="card-head">
        <Avatar name={card.name} src={card.avatar} />
        <span className="name">{card.name}</span>
      </div>
      {(() => {
        const body = card.output || card.lastText || "";
        return body ? (
          <div className="output">{body}</div>
        ) : (
          <div className="output empty">
            还没有输出 · 点开这张卡片开始对话
          </div>
        );
      })()}
      <div className="foot">
        <span className="chip">{card.status || "待命"}</span>
        {card.role ? <span className="role">{card.role}</span> : null}
      </div>
    </button>
  );
}

/** 原位放大：点击直接长成居中大窗；鼠标移开 / ESC / 点遮罩 → 缩小回原位后再卸载 */
function ZoomLayer({ card, from, onClose, messages }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const cardRef = useRef(null);
  // onClose 经 ref 转接：App 每次渲染都会生成新闭包，若直接依赖会反复重建
  // beginClose → 展开用的双 rAF 反复被清理，卡片永远停在静默态
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const beginClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (!from) { onCloseRef.current(); return; } // 无原位矩形（程序化打开）时无缩回动画
    setClosing(true);
    setOpen(false);                   // 移除 .open → 过渡回原卡片矩形
    setTimeout(() => onCloseRef.current(), 460); // 等缩小动画完整播完再卸载（420ms + 余量）
  }, [from]);

  useEffect(() => {
    // 先强制回流，确保「原位静默态」样式已提交；双 rAF 后再加 .open，
    // 过渡必然从原卡片矩形出发：边移动边放大，肉眼可见的连续过程
    if (cardRef.current) void cardRef.current.offsetWidth;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setOpen(true));
    });
    const onKey = (e) => e.key === "Escape" && beginClose();
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.removeEventListener("keydown", onKey);
    };
  }, [beginClose]);

  // 几何全部用内联 px 驱动：静默态 = 原卡片矩形，展开态 = 视口居中大窗。
  // px→px 过渡必然产生插值（此前 class+!important+百分比/transform 的组合会导致直接跳变）
  let style;
  if (from) {
    style = open
      ? (() => {
          const vw = window.innerWidth || 1200;
          const vh = window.innerHeight || 800;
          const w = Math.min(960, vw * 0.92);
          const h = Math.min(720, vh * 0.86);
          return { left: (vw - w) / 2, top: (vh - h) / 2, width: w, height: h };
        })()
      : { left: from.left, top: from.top, width: from.width, height: from.height };
  }

  return (
    <div className={"zoom-mask" + (closing ? " closing" : "")} onClick={beginClose}>
      <div
        ref={cardRef}
        className={"zoom-card" + (open ? " open" : "")}
        style={style}
        onClick={(e) => e.stopPropagation()}
        onMouseLeave={beginClose}
      >
        <div className="card-head">
          <Avatar name={card.name} src={card.avatar} big />
          <span className="name big">{card.name}</span>
        </div>
        <div className="output big">
          {(messages && messages.length) ? (
            messages.map((m, i) => (
              <div key={m.id || i} className="zoom-msg">
                <div className="zoom-msg-body">{m.text || ""}</div>
                {m.time ? <div className="zoom-msg-time">{m.time}</div> : null}
              </div>
            ))
          ) : (
            card.output
              ? card.output
              : card.lastText
                ? card.lastText
                : "还没有输出 · 在下面输入框里说点什么，第一条回复会显示在这里。"
          )}
        </div>
        <div className="foot">
          <span className="chip big">{card.status || "待命"}</span>
          {card.role ? <span className="role">{card.role}</span> : null}
          {card.msgCount ? <span className="hint">· {card.msgCount} 条</span> : null}
        </div>
      </div>
    </div>
  );
}

/** 工作流程看板：方形成员卡片环绕中央的协作中枢排布 */
const FLOW_SIDE_MAX = 104;   // 方形卡片最大边长
const FLOW_SIDE_MIN = 84;    // 方形卡片最小边长
const FLOW_HUB_MIN = 52;     // 中枢圆最小直径
const FLOW_HUB_MAX = 64;     // 中枢圆最大直径

// 卡片（矩形）朝向目标方向的边缘落点，避免线钻进卡片里
function rectAnchor(c, target, hw, hh) {
  const dx = target.x - c.x, dy = target.y - c.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const t = Math.min(hw / Math.max(Math.abs(ux), 1e-6), hh / Math.max(Math.abs(uy), 1e-6));
  return { x: c.x + ux * t, y: c.y + uy * t };
}

/**
 * 卡片朝向目标那一侧的边的中点。
 * axis: 'h' 只取左右边的中心；'v' 只取上下边的中心。
 * （发起方用左右、接活方用上下 —— 视觉上"从左侧出来、扎进上沿"）
 */
function edgeCenter(c, target, halfW, halfH, axis) {
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  if (axis === "h") {
    return { x: c.x + (dx >= 0 ? halfW : -halfW), y: c.y };
  }
  if (axis === "v") {
    return { x: c.x, y: c.y + (dy >= 0 ? halfH : -halfH) };
  }
  if (Math.abs(dy) >= Math.abs(dx)) {
    return { x: c.x, y: c.y + (dy >= 0 ? halfH : -halfH) };
  }
  return { x: c.x + (dx >= 0 ? halfW : -halfW), y: c.y };
}

/** 节点左上角 → 中心 */
function centerOf(n, half) {
  return { x: n.x + half, y: n.y + half };
}

// 中枢（圆）朝向目标方向的边缘落点
function circleAnchor(c, target, r) {
  const dx = target.x - c.x, dy = target.y - c.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: c.x + (dx / len) * r, y: c.y + (dy / len) * r };
}


/* ── 工单「标记 / 逻辑任务」解析 ────────────────────────────────────────────
   用户反馈：「泳道里卡片上的内容有重复的」。对着真实运行库逐条查过，根因两条：
     ① 同一件活被跨轮次重复派单 —— 每轮工作模式都会给同一个任务建一张新工单，
        库里就积成多行（同一个人的同一个产出文件集出现 2~4 次）。前端一行一卡，
        于是一列里就出现好几张一模一样的卡。
     ② 测试关卡工单带【测试】/【测试·第2轮】前缀，但前端原来用一条通配正则
        把所有前缀一把剥掉，测试单和它测的开发单变成一字不差 ——
        同样的内容横跨两列，看着还是重复。
   修法：① 按「负责人 + 产出文件集」把多轮派工折叠成一张卡，角标写明派了几轮；
        ② 【测试】不再剥掉，改成卡上的「测试」徽标，测试轮次一眼可辨。
   后端不动：跨轮次重复建单是既有业务语义，工单流水是审计链，删不得。
   ────────────────────────────────────────────────────────────────────────── */

const TICKET_MARK_RE = /^【([^】]{1,12})】\s*/;

/** 拆标题：{ mark, rest, isTest } —— mark 拿去当徽标，rest 才是任务正文 */
function parseTicketMark(title) {
  let s = String(title || "");
  let mark = "";
  let isTest = false;
  for (;;) {
    const m = TICKET_MARK_RE.exec(s);
    if (!m) break;
    const key = m[1];
    // 「产出文件路径」是派工类型标记，不是任务内容 —— 剥掉，不占徽标位
    if (key.includes("产出文件路径")) { s = s.slice(m[0].length); continue; }
    if (key.includes("测试")) isTest = true;
    if (!mark) mark = key;
    s = s.slice(m[0].length);
  }
  return { mark, rest: s.replace(/\s+/g, " ").trim(), isTest };
}

/** 逻辑任务指纹：同一个负责人 + 同一组产出文件 + 同一段标题 = 同一件活。
    跨轮次时 task 号会变、标题措辞略有差异，产出文件集合是硬证据；
    ★ 但产出文件不能单独当指纹（2026-11-13 修）：
      验证类任务的产出都是 tests/last-run.log，只按文件折叠会把
      「跑后端编译」「跑前后端构建」「验证修复」三件不同的活合成一张卡 ——
      左栏显示 kimi 1 件，右边交互流水却有 7 条，看起来就是数据不同步。
      所以即使有产出文件，也要带上标题前缀（去掉【测试】等标记后的前 24 字）。
 */
function ticketFingerprint(t, owner) {
  const files = Array.isArray(t.deliverable)
    ? Array.from(new Set(t.deliverable.map((x) => String(x).trim()).filter(Boolean)))
    : [];
  // 只取前 24 字：后端把标题截到 60 字，测试轮因为多了【测试】前缀，
  // 尾巴会被多砍一截，不截前缀的话同一件事会因为尾巴对不上而散成两张卡。
  const titleKey = parseTicketMark(t.title).rest.slice(0, 24).replace(/\s+/g, "");
  const key = files.length
    ? files.slice().sort().join("|") + "#" + titleKey
    : "@" + titleKey;
  return owner + "" + key;
}

/** 工单状态 → 泳道卡片的三档配色 + 文案 */
function ticketState(t) {
  const st = String(t.status || "");
  if (st === "verify") {
    // 任务走的是"测试通过 → 待负责人验收"，缺陷走的是"待回归"
    return t.kind === "task" ? { text: "待验收", cls: "done" } : { text: "待回归", cls: "done" };
  }
  if (st === "closed") return { text: "已完成", cls: "done" };
  if (st === "testing") return { text: "测试中", cls: "run" };
  if (st === "fixing") return { text: "进行中", cls: "run" };
  if (st === "rejected") return { text: "已作废", cls: "bad" };
  return { text: "已接取", cls: "wait" };
}

/**
 * 把工单折叠成「逻辑任务」：同一件活的多轮派工合成一张卡。
 * 返回 { byOwner, groups, total, folded }。
 */
function foldTickets(tickets, fallbackOwner) {
  const list = (tickets || [])
    .filter((t) => String(t.kind) === "task")
    .slice()
    .sort((a, b) => Number(a.no) - Number(b.no));

  // ① 分组：负责人 + 产出文件集 = 同一件活
  const groups = new Map();
  const groupOf = new Map();
  for (const t of list) {
    const owner = String(t.assignee || "").trim() || fallbackOwner || "";
    const fp = ticketFingerprint(t, owner);
    let g = groups.get(fp);
    if (!g) { g = { key: fp, owner, members: [] }; groups.set(fp, g); }
    g.members.push(t);
    groupOf.set(String(t.id), g);
  }

  // ② 代表卡与标题
  //    代表优先「还活着的那张」：进行中 > 待接取 > 待验收 > 已完成 > 已作废，
  //    同档取最新一轮；标题取组里最完整的那条（非测试轮优先）。
  const RANK = { fixing: 0, testing: 1, assigned: 2, verify: 3, closed: 4, rejected: 5 };
  for (const g of groups.values()) {
    g.members.sort(
      (a, b) => (RANK[String(a.status)] ?? 9) - (RANK[String(b.status)] ?? 9) || Number(a.no) - Number(b.no),
    );
    g.rep = g.members[0];
    let best = g.members[0];
    let bestKey = "";
    for (const m of g.members) {
      const pm = parseTicketMark(m.title);
      const k = (pm.isTest ? "1" : "0") + ":" + String(pm.rest.length).padStart(3, "0");
      if (!bestKey || k < bestKey) { bestKey = k; best = m; }
    }
    g.title = parseTicketMark(best.title).rest;
    g.isTest = g.members.some((m) => parseTicketMark(m.title).isTest);
    g.rounds = g.members.length;
    g.nos = g.members.map((m) => `#${m.no}`);
    g.firstNo = Math.min(...g.members.map((m) => Number(m.no)));
  }

  // ③ 依赖：deps 存的是「轮内任务号」（t1/t2/t3），跨轮次会撞键 ——
  //    同一个 t2 在库里能出现 9 次，之前的 Map<taskKey, rec> 后写覆盖先写，
  //    「↑N 跨列上游」指到的经常是另一轮的人。
  //    改法：按 taskKey 收成候选表再挑同轮的那条 —— 上游一定先于本任务建出来，
  //    所以取「时间不晚于本任务、且离本任务最近」的一条。
  const byKey = new Map();
  for (const t of list) {
    const k = String(t.taskKey || "");
    if (!k) continue;
    const arr = byKey.get(k) || [];
    arr.push(t);
    byKey.set(k, arr);
  }
  const ms = (t) => {
    const v = Date.parse(String(t.createdAt || ""));
    return Number.isFinite(v) ? v : 0;
  };
  const resolveDep = (dep, from) => {
    const cands = byKey.get(String(dep)) || [];
    if (!cands.length) return null;
    const ft = ms(from);
    let best = null;
    let bestD = Infinity;
    for (const c of cands) {
      const d = ft - ms(c);
      if (d < 0) continue;            // 还没建出来，不可能是上游
      if (d < bestD) { bestD = d; best = c; }
    }
    if (!best) {                     // 全都比它晚（时钟异常）→ 退而取最近的一条
      for (const c of cands) {
        const d = Math.abs(ft - ms(c));
        if (d < bestD) { bestD = d; best = c; }
      }
    }
    return best;
  };

  // ④ 每张卡的跨列上游：组内每条工单的 deps 各自按自己的时间去解，
  //    再映射回「逻辑任务组」去重 —— 同一件活跨轮次指到的是同一件上游，不该数成两个。
  for (const g of groups.values()) {
    const ups = new Map();
    for (const m of g.members) {
      for (const d of Array.isArray(m.deps) ? m.deps : []) {
        const up = resolveDep(d, m);
        if (!up) continue;
        const ug = groupOf.get(String(up.id));
        if (!ug || ug === g) continue;
        ups.set(ug.key, ug);
      }
    }
    g.upstreams = Array.from(ups.values());
    g.crossUps = g.upstreams.filter((u) => u.owner && u.owner !== g.owner);
  }

  // ⑤ 按负责人分列，列内按首次派工顺序排
  const byOwner = new Map();
  for (const g of groups.values()) {
    if (!byOwner.has(g.owner)) byOwner.set(g.owner, []);
    byOwner.get(g.owner).push(g);
  }
  for (const arr of byOwner.values()) arr.sort((a, b) => a.firstNo - b.firstNo);
  return {
    byOwner,
    groups: Array.from(groups.values()),
    total: list.length,
    folded: list.length - groups.size,
  };
}

/* ── 工作流程面板 v2（2026-11-10） ────────────────────────────────
   旧版把「泳道 / 放射」两种视图，和「AI 交互 / 缺陷工单 / 工具 / 代码 /
   任务图」五个页签摆在一起：同一张工单在三个地方各出现一次，面板却只有
   60% 宽 —— 信息重复、视线到处跳、每一块都缺一块。
   现在收敛成三块：
     · 看板   = 谁在做什么（按成员分列；点卡片直接看工单详情）
     · 动态   = 交接 / 工具 / 代码合成一条时间线
     · 任务图 = 同一批任务的依赖关系（来自工单 deps，不再单开一套"项目"）
   ──────────────────────────────────────────────────────────────── */

/** 工单时间戳 → HH:MM（"2026-11-10T10:57:12" 与 "10:57:12" 都认） */
const hhmm = (v) => {
  const m = /(\d{2}):(\d{2})/.exec(String(v || ""));
  return m ? `${m[1]}:${m[2]}` : "";
};

/** 记忆池条目类型 → 中文短标签 */
const MEM_KIND = {
  plan: "计划",
  handoff: "交接",
  result: "结论",
  done: "完成",
  note: "备注",
  memory: "记忆",
};

/** 一列卡片的状态统计 */
function boardStat(cards) {
  const s = { run: 0, wait: 0, done: 0, pending: 0, bad: 0, total: cards.length };
  for (const c of cards) {
    if (c.cls === "run") s.run++;
    else if (c.cls === "done") {
      s.done++;
      // 「待验收/待回归」还没有真正结束；「已完成」才是闭环。
      // 两个数分开，左栏标题才不会一边写"已完成"、下面又写"待验收 4"。
      if (String(c.text || "").includes("待")) s.pending++;
    } else if (c.cls === "bad") s.bad++;
    else s.wait++;
  }
  return s;
}

/**
 * 成员看板：一列一位 AI。
 * 卡片 = 折叠后的逻辑任务（同一件活跨轮次只出现一次） + 未关闭的缺陷单。
 */
/** 工具名 → 一句人话（成员状态、最近动作共用） */
const STEP_ACT = {
  write: '写文件', edit: '改文件', read: '读文件', bash: '跑命令', pwsh: '跑命令',
  shell: '跑命令', terminal: '跑命令', bash_persistent: '跑命令', glob: '找文件',
  grep: '搜代码', web_search: '查资料', web_fetch: '读网页', task: '派活',
  delegate: '派活', delegate_result: '交活',
  mcp__agentteams__task_complete: '报完成',
  mcp__agentteams__task_claim: '接活',
  mcp__agentteams__board_list: '看任务板',
  mcp__agentteams__board_post: '留言',
  mcp__agentteams__memory_add: '写记忆',
};
function stepText(st) {
  if (!st) return { act: '', target: '' };
  const act = STEP_ACT[String(st.name || '')] || String(st.label || st.name || '');
  // target 可能是 JSON（MCP 调用的参数）或整段结论：去掉换行、压成一句、限长
  let target = String(st.target || '').replace(/\s+/g, ' ').trim();
  if (/^[{\[]/.test(target)) target = '';
  if (act === '报完成' || act === '接活') target = '';
  if (target.length > 26) target = target.slice(0, 26) + '…';
  return { act, target };
}

function MemberBoard({ lanes, cardsByName, members, onOpen, edges, steps, flows, pair, onPair, ledger, onTab, focusName, onFocusMember }) {
  const filter = pair;
  const [openName, setOpenName] = useState("");
  // 悬停联动：鼠标停在成员上 → 高亮他的交接；停在交接上 → 点亮两端的人
  const [hoverName, setHoverName] = useState("");
  const [hoverFlow, setHoverFlow] = useState(null);
  const focus = new Set();
  if (hoverName) focus.add(hoverName);
  if (focusName) focus.add(focusName);
  if (hoverFlow) {
    if (hoverFlow.from) focus.add(hoverFlow.from);
    if (hoverFlow.to) focus.add(hoverFlow.to);
  }
  const hasFocus = focus.size > 0;  // 任务结论：工单 id → 账本里的 output（交互流水的"结果"列）
  const outOf = useMemo(() => {
    const m = new Map();
    for (const t of ledger?.tasks || []) if (t.ticketId) m.set(t.ticketId, String(t.output || ""));
    return m;
  }, [ledger]);
  const liveOf = useMemo(() => {
    const m = new Map();
    for (const st of steps || []) {
      const who = String(st?.agent || "");
      if (who) m.set(who, st);
    }
    return m;
  }, [steps]);
  const runningCount = lanes.filter((n) => liveOf.get(n)).length;

  // 交互流水：谁把哪张工单交给了谁（created_by → assignee），按时间倒序
  const flowRows = useMemo(() => {
    return (flows || []).filter((f) => {
      if (filter) return f.from === filter.from && f.to === filter.to;
      if (focusName) return f.from === focusName || f.to === focusName;
      return true;
    });
  }, [flows, filter, focusName]);
  const flowTotal = flowRows.length;
  const list = flowRows.slice(0, 40);

  return (
    <div className="mb-wrap">
      {/* 协作链：点一条就只看这两人的交互 */}
      {edges && edges.length ? (
        <div className="mb-edges">
          <span className="mb-edges-label">协作</span>
          <button
            className={"mb-edge" + (filter ? "" : " on")}
            onClick={() => onPair(null)}
            title="显示全部交互"
          >
            全部 <em>{flows?.length || 0}</em>
          </button>
          {edges.map((e) => {
            const on = filter && filter.from === e.from && filter.to === e.to;
            return (
              <button
                className={"mb-edge" + (on ? " on" : "")}
                key={e.from + "→" + e.to}
                onClick={() =>
                  onPair(on ? null : { from: e.from, to: e.to })
                }
                title={`${e.from} 的产出被 ${e.to} 接走 ${e.n} 次`}
              >
                <b>{e.from}</b>
                <i aria-hidden="true">→</i>
                <b>{e.to}</b>
                <em>×{e.n}</em>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="mb-split">
        {/* 左：成员一行一个 —— 谁在干什么、手上几张活 */}
        <div className="mb-members">
          <div className="mb-mhead">
            <span className="mb-mhead-title">成员 <b>{lanes.length}</b></span>
            <span className={"mb-mhead-state" + (runningCount ? " live" : "")}>
              <i aria-hidden="true" />
              {runningCount ? `${runningCount} 人在执行` : "全部待命"}
            </span>
          </div>
          {lanes.map((name, mi) => {
            const info = (members || []).find((m) => m.name === name) || {};
            const cards = cardsByName.get(name) || [];
            const st = boardStat(cards);
            // 件活 vs 派工次数：卡是按"逻辑任务"折叠的，交互流水按"每次交接"记；
            // 把两个数都摆出来，才不会出现"左边 kimi 1、右边 7 条"的错觉。
            const rounds = cards.reduce((n, c) => n + Number(c.rounds || 1), 0);
            const last = liveOf.get(name);
            const sx = stepText(last);
            const liveAct = sx.act ? sx.act + (sx.target ? "：" + sx.target : "") : "";
            const stateCls = liveAct ? "on" : st.run ? "s-run" : st.wait ? "s-wait" : st.pending ? "s-done" : cards.length ? "s-closed" : "";
            // 只有一种状态时，状态行已经说清楚了，不再重复第二行/进度条；
            // 混合状态才需要分段条 + 明细（避免打印"4 待验收 … 待验收 4"两遍）。
            const activeKinds = [st.pending, st.run, st.wait].filter((n) => n > 0).length;
            const showBar = activeKinds > 1 || st.run > 0 || st.wait > 0;
            // 卡片底部补一句"最近做了什么"：比只放一个数字更有信息量，
            // 也让左侧一列不至于空荡荡（有实时动作时状态行已经在说，不重复）。
            const recent = liveAct ? null : (steps || []).slice().reverse().find((x) => x.agent === name);
            const recentTxt = recent ? stepText(recent) : null;
            return (
              <div
                className={
                  "mb-mrow" +
                  (cards.length ? "" : " idle") +
                  (openName === name ? " open" : "") +
                  (hasFocus ? (focus.has(name) ? " lit" : " dim") : "")
                }
                key={name}
                role="button"
                tabIndex={0}
                style={{ animationDelay: `${Math.min(mi, 5) * 45}ms` }}
                onMouseEnter={() => setHoverName(name)}
                onMouseLeave={() => setHoverName("")}
                onClick={() => setOpenName(openName === name ? "" : name)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") setOpenName(openName === name ? "" : name);
                }}
              >
                <Avatar name={name} src={info.avatar || ""} />
                <div className="mb-mmain">
                  <div className="mb-mtop">
                    <b title={name}>{name}</b>
                    <span className={"mb-mlive" + (stateCls ? " " + stateCls : "")}>
                      {liveAct || (st.run ? `${st.run} 进行中` : st.wait ? `${st.wait} 待接取` : st.pending ? `${st.pending} 待验收` : cards.length ? "已完成" : "空闲")}
                    </span>
                    <em title={`${cards.length} 件活 / 共 ${rounds} 次派工`}>
                      {cards.length}<span className="mb-munit">件</span>
                      {rounds > cards.length ? <i className="mb-mround">×{rounds}</i> : null}
                    </em>
                    <button
                      className={"mb-mpin" + (focusName === name ? " on" : "")}
                      title={focusName === name ? "取消只看" : `只看 ${name} 的交接`}
                      aria-label={focusName === name ? "取消只看" : `只看 ${name} 的交接`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusMember?.(focusName === name ? "" : name);
                      }}
                    >
                      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                        <path d="M9.8 2.2 13.8 6.2 11.9 6.7 9.3 9.3 9.2 12 7.5 10.3 4.2 13.6 2.4 11.8 5.7 8.5 4 6.8 6.7 6.7 9.3 4.1z" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                      </svg>
                    </button>
                    <span className={"mb-mchev" + (openName === name ? " open" : "")} aria-hidden="true">
                      <svg viewBox="0 0 10 10" width="10" height="10">
                        <path d="M3 1.5 6.5 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                  </div>
                  {showBar ? (
                    <div className="mb-mbar" aria-hidden="true">
                      {st.pending ? <i className="s-done" style={{ flex: st.pending }} /> : null}
                      {st.run ? <i className="s-run" style={{ flex: st.run }} /> : null}
                      {st.wait ? <i className="s-wait" style={{ flex: st.wait }} /> : null}
                    </div>
                  ) : null}
                  {activeKinds > 1 ? (
                    <div className="mb-mmeta">
                      {st.pending ? <span className="m-done"><i />{st.pending} 待验收</span> : null}
                      {st.run ? <span className="m-run"><i />{st.run} 进行中</span> : null}
                      {st.wait ? <span className="m-wait"><i />{st.wait} 待接取</span> : null}
                    </div>
                  ) : null}
                  {recentTxt && (recentTxt.act || recentTxt.target) ? (
                    <div className="mb-mlast">
                      <span>最近</span>
                      {recentTxt.act || "动作"}
                      {recentTxt.target ? `：${recentTxt.target}` : ""}
                    </div>
                  ) : null}
                  {openName === name ? (
                    <div className="mb-mexp">
                      {cards.slice(0, 6).map((c) => (
                        <button
                          className="mb-exp-task"
                          key={c.key}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpen(c.rep);
                          }}
                          title={c.title}
                        >
                          <span className={"mb-dot " + c.cls} />
                          <span>{c.title || "（无标题）"}</span>
                          <em>#{c.rep.no}</em>
                        </button>
                      ))}
                      {!cards.length ? <div className="mb-exp-sec">这个成员还没有任务</div> : null}
                      <div className="mb-exp-sec">最近动作</div>
                      {(steps || [])
                        .filter((x) => x.agent === name)
                        .slice(-6)
                        .reverse()
                        .map((x, i) => {
                          const t = stepText(x);
                          return (
                            <div className={"mb-exp-step" + (x.ok === false ? " bad" : "")} key={i}>
                              <span>{t.act || x.name}</span>
                              <i>{t.target}</i>
                            </div>
                          );
                        })}
                      {!(steps || []).some((x) => x.agent === name) ? (
                        <div className="mb-exp-sec">这一轮还没有动作</div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
          <div className="mb-mhint">悬停成员可聚焦他的交接 · 点击展开任务与最近动作</div>
        </div>

        {/* 右：交互流水 —— 谁把什么交给了谁，什么时候，现在什么状态 */}
        <div className="mb-flows">
          <div className="mb-flows-head">
            <b>交互</b>
            <span>
              {filter
                ? `${filter.from} → ${filter.to}`
                : focusName
                  ? `只看 ${focusName} 的交接`
                  : "全部成员的交接记录"}
              {` · ${
                flowTotal > list.length ? `最近 ${list.length} / ${flowTotal}` : flowTotal
              } 条`}
            </span>
            {filter || focusName ? (
              <button
                onClick={() => {
                  onPair(null);
                  onFocusMember?.("");
                }}
              >
                清除筛选
              </button>
            ) : null}
          </div>
          <div className="mb-flows-list">
            {list.length ? (
              list.map((f, fi) => {
                // 结果里常带 ✅/⛔ 前缀：图标已经由状态点表达，正文只留文字
                const raw = String(outOf.get(f.rep?.id || "") || "")
                  .replace(/\s+/g, " ")
                  .replace(/^[✅⛔🟡]\s*/, "")
                  .trim();
                const title = f.title || "（无标题）";
                // 结果经常只是把标题复述一遍（成员回复"已完成：<任务名>"），
                // 开头十几个字一样就不占一列了，右侧留给真正的新信息。
                const redundant = Boolean(raw) && raw.slice(0, 12) === title.slice(0, 12);
                const rel = hoverName
                  ? f.from === hoverName || f.to === hoverName
                  : hoverFlow
                    ? hoverFlow.key === f.key
                    : false;
                return (
                  <button
                    className={"mb-flow" + (hasFocus ? (rel ? " rel" : " dim") : "")}
                    key={f.key}
                    style={{ animationDelay: `${Math.min(fi, 8) * 32}ms` }}
                    onMouseEnter={() => setHoverFlow(f)}
                    onMouseLeave={() => setHoverFlow(null)}
                    onClick={() => f.rep && onOpen(f.rep)}
                    title={f.title}
                  >
                    <span className="mb-flow-top">
                      <span className="mb-flow-time">{f.time || "--:--"}</span>
                      <span className="mb-flow-hop">
                        <b>{f.from || "负责人"}</b>
                        <i aria-hidden="true">→</i>
                        <b>{f.to || "待指派"}</b>
                      </span>
                      <span className={"mb-flow-state " + f.cls}>
                        <i aria-hidden="true" />
                        {f.text}
                      </span>
                    </span>
                    <span className="mb-flow-bottom">
                      <span className="mb-flow-title">{title}</span>
                      {raw && !redundant ? (
                        <span className="mb-flow-result" title={raw}>
                          {raw.slice(0, 60)}
                          {raw.length > 60 ? "…" : ""}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="mb-flows-empty">
                <div className="mb-empty-anim" aria-hidden="true">
                  <span className="mb-node a" />
                  <span className="mb-beam"><i /></span>
                  <span className="mb-node b" />
                </div>
                <b>{focusName ? `${focusName} 还没有交接记录` : "还没有交接记录"}</b>
                <span>
                  {focusName
                    ? "可以点上面的「清除筛选」看全部成员，或者等负责人把活派给他。"
                    : "负责人派活之后，这里会一条条长出“谁交给谁、做了什么、什么状态”。"}
                </span>
                {focusName ? (
                  <button className="mb-empty-more" onClick={() => onFocusMember?.("")}>
                    看全部成员的交接
                  </button>
                ) : null}
                {(steps || []).length ? (
                  <button className="mb-empty-more" onClick={() => onTab?.("feed")}>
                    先看动态里的 {(steps || []).length} 条工具 / 代码动作
                  </button>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
function EvidenceDialog({ ticket, items, events, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="tk-mask" onClick={onClose} role="presentation">
      <div className="tk-card evidence-card" role="dialog" aria-modal="true" aria-label="运行证据" onClick={(e) => e.stopPropagation()}>
        <header className="tk-head">
          <span className="tk-kind task">证据</span>
          <span className="tk-no">#{ticket.no}</span>
          <span className="tk-title">{ticket.title || "任务证据"}</span>
          <button className="tk-x" onClick={onClose} aria-label="关闭">✕</button>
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
                          <em>+{ch.added} −{ch.removed}</em>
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

function TicketDialog({ t, members, onClose, onAct, onEvidence }) {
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
function FeedTab({ handoffs, toolSteps, codeSteps }) {
  const [kind, setKind] = useState("all");
  const items = useMemo(() => {
    const rows = [];
    const codeSet = new Set(codeSteps || []);
    handoffs.forEach((x) => rows.push({ k: "handoff", t: x.time || "", ...x }));
    // codeSteps 是 toolSteps 的子集：先排除掉，否则同一笔写文件会同时以
    // 「工具」和「代码」出现两次，列表比页签计数多出一倍。
    (toolSteps || []).filter((x) => !codeSet.has(x)).forEach((x) =>
      rows.push({ k: "tool", t: String(x.ts || ""), ...x }),
    );
    (codeSteps || []).forEach((x) => rows.push({ k: "code", t: String(x.ts || ""), ...x }));
    rows.sort((a, b) => String(b.t).localeCompare(String(a.t)));
    return rows;
  }, [handoffs, toolSteps, codeSteps]);
  const shown = kind === "all" ? items : items.filter((x) => x.k === kind);
  const count = (k) => (k === "all" ? items.length : items.filter((x) => x.k === k).length);
  const viaLabel = (v) => (v === "ticket" ? "工单指派" : v === "delegate" ? "调派" : v === "mention" ? "@提及" : "");

  return (
    <div className="fd-wrap">
      <div className="fd-filter">
        {[["all", "全部"], ["handoff", "交接"], ["tool", "工具"], ["code", "代码"]].map(([k, label]) => (
          <button
            key={k}
            className={"fd-chip" + (kind === k ? " on" : "")}
            onClick={() => setKind(k)}
          >
            {label}<i>{count(k)}</i>
          </button>
        ))}
      </div>
      <div className={"fd-list" + (shown.length ? "" : " empty")}>
        {shown.length ? shown.slice(0, 200).map((x, i) => (
          <div
            className={"fd-row k-" + x.k}
            key={i}
            title={
              x.k === "handoff" && x.sources?.length
                ? `来源：${x.sources.map(viaLabel).filter(Boolean).join(" / ")}`
                : undefined
            }
          >
            <span className="fd-time">{hhmm(x.t)}</span>
            <span className={"fd-tag " + x.k}>
              {x.k === "handoff" ? "交接" : x.k === "tool" ? "工具" : "代码"}
            </span>
            {x.k === "handoff" ? (
              <span className="fd-main">
                <b>{x.from || "—"}</b>
                <span className="fd-arrow" aria-hidden="true">→</span>
                <b>{x.to || "—"}</b>
                {x.no ? <span className="fd-no">#{x.no}</span> : null}
                <span className="fd-sub">{x.text}</span>
              </span>
            ) : x.k === "tool" ? (
              <span className="fd-main">
                <b>{x.agent || "—"}</b>
                <code className="fd-code">{x.name || x.label || "工具"}</code>
                {x.ok === false ? <span className="fd-err">失败</span> : null}
                {x.target ? <span className="fd-sub">{x.target}</span> : null}
              </span>
            ) : (
              <span className="fd-main">
                <b>{x.agent || "—"}</b>
                <span>{x.label || "修改"}</span>
                <span className="fd-sub mono">{x.target || "—"}</span>
              </span>
            )}
          </div>
        )) : (
          <p className="fd-empty">这里会实时显示 AI 之间的交接、工具调用和代码改动。</p>
        )}
      </div>
    </div>
  );
}

/** 任务图：这些任务之间的依赖（来自工单 deps，跨轮次已按逻辑任务折叠） */
/** 任务图：按依赖层级排（来自工单 deps，跨轮次已按逻辑任务折叠） */
/**
 * 任务图（分层 DAG，2026-11-11 重做）
 *
 * 上一版用 getBoundingClientRect + ResizeObserver 量卡片位置来画连线，
 * 结果所有节点被量到同一个矩形（宽度撑满容器），图上叠成一坨。
 * 这一版**完全不算 DOM**：卡片固定尺寸、按层和序号算出坐标，
 * 连线由几何推导 —— 布局不可能再塌，滚动/换宽度也不影响。
 */
const TG_COL_W = 244;
const TG_GAP_X = 44;
const TG_CARD_H = 100;
const TG_GAP_Y = 12;
const TG_TOP = 34;

function TaskGraph({ gid, runId, highlightTask, groups: allGroups, onOpen, pair, focusName, onClearFilters, onDepsChanged }) {
  const [scope, setScope] = useState("all");
  const [foldMembers, setFoldMembers] = useState(false);
  const [foldPhase, setFoldPhase] = useState(false);
  const [zoom, setZoom] = useState(1);
  // 节点拖动：只改本地坐标，不写回任务图；重置按钮恢复自动布局
  const [moved, setMoved] = useState({});
  const [moveHistory, setMoveHistory] = useState([]);
  const [connectMode, setConnectMode] = useState(false);
  const [connectFrom, setConnectFrom] = useState("");
  const [extraEdges, setExtraEdges] = useState([]);
  const [depMsg, setDepMsg] = useState("");
  const dragRef = useRef(null);
  const draggedRef = useRef(false);
  const posKey = gid ? `at.tg.pos.${gid}` : "";
  const edgeKey = gid ? `at.tg.edges.${gid}` : "";
  useEffect(() => {
    if (!edgeKey) return;
    try {
      const raw = localStorage.getItem(edgeKey);
      setExtraEdges(raw ? JSON.parse(raw) : []);
    } catch {
      setExtraEdges([]);
    }
    setConnectFrom("");
  }, [edgeKey]);
  useEffect(() => {
    if (!edgeKey) return;
    try {
      localStorage.setItem(edgeKey, JSON.stringify(extraEdges));
    } catch {
      /* ignore */
    }
  }, [edgeKey, extraEdges]);
  useEffect(() => {
    if (!posKey) return;
    try {
      const raw = localStorage.getItem(posKey);
      setMoved(raw ? JSON.parse(raw) : {});
    } catch {
      setMoved({});
    }
    setMoveHistory([]);
  }, [posKey]);
  useEffect(() => {
    if (!posKey) return;
    try {
      localStorage.setItem(posKey, JSON.stringify(moved));
    } catch {
      /* localStorage 满了也不影响运行 */
    }
  }, [posKey, moved]);
  const scrollRef = useRef(null);
  // 协作链 + 固定成员筛选（两者已在 FlowBoard 互斥）
  const scopedBase = useMemo(() => {
    let list = allGroups || [];
    if (focusName) {
      list = list.filter(
        (g) => g.owner === focusName || (g.upstreams || []).some((u) => u.owner === focusName),
      );
    }
    if (pair) {
      const hit = (n) => n === pair.from || n === pair.to;
      list = list.filter(
        (g) => hit(g.owner) || (g.upstreams || []).some((u) => hit(u.owner)),
      );
    }
    return list;
  }, [allGroups, pair, focusName]);
  const groups = useMemo(() => {
    if (scope === "open") {
      return scopedBase.filter((g) => !["closed", "rejected"].includes(String(g.rep?.status || "")));
    }
    if (scope === "run") {
      return scopedBase.filter((g) => ticketState(g.rep).cls === "run");
    }
    return scopedBase;
  }, [scopedBase, scope]);
  // 按成员折叠：每个成员收成一张汇总卡，点开恢复大图
  const viewGroups = useMemo(() => {
    if (foldPhase) {
      const buckets = new Map([
        ["dev", { label: "开发", list: [] }],
        ["test", { label: "测试", list: [] }],
      ]);
      for (const g of groups) buckets.get(g.isTest ? "test" : "dev").list.push(g);
      return [...buckets.entries()]
        .filter(([, b]) => b.list.length)
        .map(([key, b]) => {
          const counts = { run: 0, wait: 0, done: 0, bad: 0 };
          for (const g of b.list) {
            const cls = ticketState(g.rep).cls;
            counts[cls] = (counts[cls] || 0) + 1;
          }
          return {
            key: `foldphase:${key}`,
            owner: b.label,
            title: `${b.list.length} 个${b.label}任务`,
            rep: { no: 0, status: "open", deliverable: [] },
            upstreams: [],
            fold: { total: b.list.length, ...counts },
          };
        });
    }
    if (!foldMembers) return groups;
    const byOwner = new Map();
    for (const g of groups) {
      const owner = g.owner || "待指派";
      if (!byOwner.has(owner)) byOwner.set(owner, []);
      byOwner.get(owner).push(g);
    }
    return [...byOwner.entries()].map(([owner, list]) => {
      const counts = { run: 0, wait: 0, done: 0, bad: 0 };
      for (const g of list) {
        const cls = ticketState(g.rep).cls;
        counts[cls] = (counts[cls] || 0) + 1;
      }
      return {
        key: `fold:${owner}`,
        owner,
        title: `${list.length} 个任务`,
        rep: { no: 0, status: "open", deliverable: [] },
        upstreams: [],
        fold: { total: list.length, ...counts },
      };
    });
  }, [groups, foldMembers, foldPhase]);
  const hiddenByScope = scopedBase.length - groups.length;
  const countOf = (k) =>
    k === "all"
      ? scopedBase.length
      : k === "open"
        ? scopedBase.filter((g) => !["closed", "rejected"].includes(String(g.rep?.status || ""))).length
        : scopedBase.filter((g) => ticketState(g.rep).cls === "run").length;
  const clampZoom = (z) => Math.min(1.4, Math.max(0.55, Math.round(z * 100) / 100));
  // 依赖层级：上游层 + 1（环用 guard 兜底）
  const levels = useMemo(() => {
    const byKey = new Map(viewGroups.map((g) => [g.key, g]));
    const depth = new Map();
    const depthOf = (g, guard = 0) => {
      if (depth.has(g.key)) return depth.get(g.key);
      if (guard > 20) return 0;
      const ups = (g.upstreams || []).filter((u) => byKey.has(u.key));
      const d = ups.length
        ? Math.max(...ups.map((u) => depthOf(byKey.get(u.key), guard + 1))) + 1
        : 0;
      depth.set(g.key, d);
      return d;
    };
    viewGroups.forEach((g) => depthOf(g));
    const map = new Map();
    viewGroups.forEach((g) => {
      const d = depth.get(g.key) || 0;
      if (!map.has(d)) map.set(d, []);
      map.get(d).push(g);
    });
    return [...map.keys()].sort((a, b) => a - b).map((d) => ({ depth: d, items: map.get(d) }));
  }, [viewGroups]);

  // 每个任务的坐标 + 每条依赖的连线（纯几何，量都不量）
  const layout = useMemo(() => {
    const pos = new Map();
    // 卡片少的列相对最多的列上下居中（不然第 2 层孤零零挂在顶上）
    const maxRows = Math.max(1, ...levels.map((l) => l.items.length));
    for (const l of levels) {
      const offset = ((maxRows - l.items.length) * (TG_CARD_H + TG_GAP_Y)) / 2;
      l.items.forEach((g, i) => {
        pos.set(g.key, {
          x: l.depth * (TG_COL_W + TG_GAP_X),
          y: TG_TOP + offset + i * (TG_CARD_H + TG_GAP_Y),
          d: l.depth,
        });
      });
    }
    const edges = [];
    for (const g of viewGroups) {
      const to = pos.get(g.key);
      if (!to) continue;
      for (const u of g.upstreams || []) {
        const from = pos.get(u.key);
        if (!from) continue;
        const x1 = from.x + TG_COL_W;
        const y1 = from.y + TG_CARD_H / 2;
        const x2 = to.x;
        const y2 = to.y + TG_CARD_H / 2;
        const dx = Math.max(28, (x2 - x1) / 2);
        edges.push({
          key: `${u.key}>${g.key}`,
          d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`,
        });
      }
    }
    const cols = levels.length;
    const rows = Math.max(1, ...levels.map((l) => l.items.length));
    const w = cols * TG_COL_W + Math.max(0, cols - 1) * TG_GAP_X;
    const h = TG_TOP + rows * TG_CARD_H + Math.max(0, rows - 1) * TG_GAP_Y + 8;
    return { pos, edges, w, h };
  }, [viewGroups, levels]);

  const posOf = useCallback(
    (g) => {
      const p = layout.pos.get(g.key);
      if (!p) return null;
      const m = moved[g.key];
      return m ? { ...p, x: p.x + m.x, y: p.y + m.y } : p;
    },
    [layout.pos, moved],
  );

  // 拖动后连线跟着节点走
  const movedEdges = useMemo(() => {
    const byKey = new Map(viewGroups.map((g) => [g.key, g]));
    const out = [];
    for (const g of viewGroups) {
      const to = posOf(g);
      if (!to) continue;
      for (const u of g.upstreams || []) {
        const up = byKey.get(u.key);
        const from = up ? posOf(up) : null;
        if (!from) continue;
        const x1 = from.x + TG_COL_W;
        const y1 = from.y + TG_CARD_H / 2;
        const x2 = to.x;
        const y2 = to.y + TG_CARD_H / 2;
        const dx = Math.max(28, (x2 - x1) / 2);
        out.push({
          key: `${u.key}>${g.key}`,
          d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`,
        });
      }
    }
    return out;
  }, [viewGroups, posOf]);

  const extraEdgePaths = useMemo(() => {
    const byKey = new Map(viewGroups.map((g) => [g.key, g]));
    return extraEdges
      .map((e) => {
        const from = byKey.get(e.from);
        const to = byKey.get(e.to);
        if (!from || !to) return null;
        const a = posOf(from);
        const b = posOf(to);
        if (!a || !b) return null;
        const x1 = a.x + TG_COL_W;
        const y1 = a.y + TG_CARD_H / 2;
        const x2 = b.x + TG_COL_W;
        const y2 = b.y + TG_CARD_H / 2;
        const dx = Math.max(28, Math.abs(x2 - x1) / 2);
        return {
          key: `${e.from}>${e.to}`,
          d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`,
        };
      })
      .filter(Boolean);
  }, [extraEdges, viewGroups, posOf]);

  const fit = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !layout.w) return;
    setZoom(clampZoom(Math.min(1, (el.clientWidth - 24) / layout.w)));
  }, [layout.w]);
  // 图比可视区宽时自动适应一次；用户手动缩放后不再强制
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el && layout.w > el.clientWidth - 24) fit();
    });
    return () => cancelAnimationFrame(raf);
  }, [layout.w, groups.length, fit]);

  const depCount = groups.reduce((n, g) => n + ((g.upstreams || []).length), 0);
  const applyExtraEdges = async () => {
    if (!runId || !extraEdges.length) return;
    const byKey = new Map(viewGroups.map((g) => [g.key, g]));
    const wanted = new Map();
    for (const e of extraEdges) {
      const from = byKey.get(e.from);
      const to = byKey.get(e.to);
      const fromKey = String(from?.rep?.taskKey || "");
      const toKey = String(to?.rep?.taskKey || "");
      if (!fromKey || !toKey || fromKey === toKey) continue;
      if (!wanted.has(toKey)) wanted.set(toKey, new Set(Array.isArray(to.rep.deps) ? to.rep.deps : []));
      wanted.get(toKey).add(fromKey);
    }
    try {
      for (const [taskKey, deps] of wanted) {
        await ask("taskSetDeps", { runId, taskKey, deps: [...deps] });
      }
      setExtraEdges([]);
      setDepMsg("已写入依赖");
      setTimeout(() => setDepMsg(""), 3000);
      await onDepsChanged?.();
    } catch (e) {
      setDepMsg(`写入失败：${String(e?.message || e)}`);
    }
  };
  const counts = groups.reduce(
    (acc, g) => {
      const c = ticketState(g.rep).cls;
      acc[c] = (acc[c] || 0) + 1;
      return acc;
    },
    {},
  );

  return (
    <div className="tg-wrap">
      <div className="tg-head">
        <b>{groups.length} 个任务</b>
        <span>{depCount ? `${depCount} 条依赖 · ${levels.length} 层` : "彼此没有依赖，可以并行"}</span>
        {pair ? <span className="tg-filter">{pair.from} → {pair.to}</span> : null}
        {focusName ? <span className="tg-filter">只看 {focusName}</span> : null}
        {connectFrom ? <span className="tg-filter">已选起点，再点一个节点连线</span> : null}
        {depMsg ? <span className="tg-filter">{depMsg}</span> : null}
        <span className="tg-legend">
          <i className="tg-lg run" />进行中 {counts.run || 0}
          <i className="tg-lg done" />待验收 {counts.done || 0}
          <i className="tg-lg wait" />待接取 {counts.wait || 0}
        </span>
      </div>

      {scopedBase.length ? (
        <div className="tg-tools">
          <div className="tg-scope">
            {[["all", "全部"], ["open", "未完成"], ["run", "进行中"]].map(([k, label]) => (
              <button
                key={k}
                className={"tg-chip" + (scope === k ? " on" : "")}
                onClick={() => setScope(k)}
              >
                {label}<i>{countOf(k)}</i>
              </button>
            ))}
          </div>
          <button
            className={"tg-chip tg-fold" + (foldMembers ? " on" : "")}
            onClick={() => {
              setFoldPhase(false);
              setFoldMembers((v) => !v);
            }}
            title="把同一成员的任务收成一张卡；点汇总卡展开"
          >
            {foldMembers ? "展开大图" : "按成员折叠"}
          </button>
          <button
            className={"tg-chip tg-fold" + (foldPhase ? " on" : "")}
            onClick={() => {
              setFoldMembers(false);
              setFoldPhase((v) => !v);
            }}
            title="按开发/测试阶段折叠任务"
          >
            {foldPhase ? "展开大图" : "按阶段折叠"}
          </button>
          <button
            className={"tg-chip" + (connectMode ? " on" : "")}
            onClick={() => {
              setConnectMode((v) => !v);
              setConnectFrom("");
            }}
            title="布局连线（仅视图，不改变任务依赖）"
          >
            {connectMode ? "结束连线" : "布局连线"}
          </button>
          {extraEdges.length ? (
            <button className="tg-chip tg-apply-deps" onClick={applyExtraEdges} disabled={!runId} title="把虚线写入账本依赖">
              应用为依赖
            </button>
          ) : null}
          {runId ? (
            <button
              className="tg-chip"
              onClick={async () => {
                try {
                  await ask("taskDepsUndo", { runId });
                  setDepMsg("已撤销上次依赖");
                  setTimeout(() => setDepMsg(""), 3000);
                  await onDepsChanged?.();
                } catch (e) {
                  setDepMsg(`撤销失败：${String(e?.message || e)}`);
                }
              }}
              title="恢复最近一次 taskSetDeps 之前的依赖"
            >
              撤销依赖
            </button>
          ) : null}
          {moveHistory.length ? (
            <button
              className="tg-chip"
              onClick={() => {
                setMoved(moveHistory[moveHistory.length - 1] || {});
                setMoveHistory((h) => h.slice(0, -1));
              }}
              title="撤销上一次节点拖动"
            >
              撤销
            </button>
          ) : null}
          {Object.keys(moved).length ? (
            <button
              className="tg-chip"
              onClick={() => {
                setMoved({});
                setMoveHistory([]);
              }}
              title="恢复自动布局"
            >
              重置布局
            </button>
          ) : null}
          {hiddenByScope > 0 ? (
            <button className="tg-hidden" onClick={() => setScope("all")}>
              已隐藏 {hiddenByScope} 个已完成 · 显示全部
            </button>
          ) : null}
          <div className="tg-zoom" role="group" aria-label="缩放">
            <button className="tg-zbtn" onClick={() => setZoom((z) => clampZoom(z - 0.1))} title="缩小">−</button>
            <button className="tg-zval" onClick={() => setZoom(1)} title="恢复 100%">{Math.round(zoom * 100)}%</button>
            <button className="tg-zbtn" onClick={() => setZoom((z) => clampZoom(z + 0.1))} title="放大">＋</button>
            <button className="tg-zbtn wide" onClick={fit} title="适应面板宽度">适应</button>
          </div>
        </div>
      ) : null}

      {!groups.length ? (
        <div className="tg-empty">
          {allGroups?.length ? (
            <>
              <b>当前筛选下没有任务</b>
              <span>清除协作链/成员筛选，或切回「全部」状态。</span>
              <button
                className="tg-empty-btn"
                onClick={() => {
                  setScope("all");
                  onClearFilters?.();
                }}
              >
                清除筛选
              </button>
            </>
          ) : (
            <>
              <b>还没有任务图</b>
              <ol>
                <li>在输入框里描述目标，让负责人拆成工单。</li>
                <li>负责人把工单指派给成员，任务就会出现在节点里。</li>
                <li>有依赖关系的任务会自动连线；点节点可以看工单详情。</li>
              </ol>
            </>
          )}
        </div>
      ) : (
        <div className="tg-scroll" ref={scrollRef}>
          <div className="tg-zoom-space" style={{ width: layout.w * zoom, height: layout.h * zoom }}>
            <div
              className="tg-canvas"
              style={{
                width: layout.w,
                height: layout.h,
                transform: `scale(${zoom})`,
                transformOrigin: "top left",
              }}
            >
            <svg className="tg-edges" width={layout.w} height={layout.h} aria-hidden="true">
              {movedEdges.map((e) => (
                <path key={e.key} d={e.d} fill="none" stroke="rgba(47,107,255,.35)" strokeWidth="1.4" strokeLinecap="round" />
              ))}
              {extraEdgePaths.map((e) => (
                <path
                  key={"x-" + e.key}
                  d={e.d}
                  className="tg-extra-edge"
                  fill="none"
                  stroke="rgba(154,91,0,.55)"
                  strokeWidth="1.3"
                  strokeDasharray="5 4"
                  style={{ pointerEvents: "stroke", cursor: "pointer" }}
                  onClick={() => setExtraEdges((list) => list.filter((x) => `${x.from}>${x.to}` !== e.key))}
                >
                  <title>布局连线（仅视图），点击删除</title>
                </path>
              ))}
            </svg>
            {levels.map((l) => (
              <div
                className="tg-col-head"
                key={"h" + l.depth}
                style={{ left: l.depth * (TG_COL_W + TG_GAP_X), top: 4, width: TG_COL_W }}
              >
                <i className="tg-col-dot" aria-hidden="true" />
                第 {l.depth + 1} 层
                <em>{l.items.length}</em>
                {l.depth === 0 ? <span>可并行</span> : null}
              </div>
            ))}
            {viewGroups.map((g) => {
              const p = posOf(g);
              if (!p) return null;
              if (g.fold) {
                return (
                  <button
                    className="tg-node fold"
                    key={g.key}
                    style={{ left: p.x, top: p.y, width: TG_COL_W, height: TG_CARD_H }}
                    onClick={() => { setFoldMembers(false); setFoldPhase(false); }}
                    title={`${g.owner} 的任务已折叠，点击展开`}
                  >
                    <span className="tg-node-top">
                      <Avatar name={g.owner || "?"} />
                      <b>{g.owner || "待指派"}</b>
                      <span className="tg-no">{g.fold.total} 个</span>
                    </span>
                    <span className="tg-node-title">{g.title} · 点击展开</span>
                    <span className="tg-node-foot">
                      {g.fold.run ? <span>进行中 {g.fold.run}</span> : null}
                      {g.fold.done ? <span>待验收 {g.fold.done}</span> : null}
                      {g.fold.wait ? <span>待接取 {g.fold.wait}</span> : null}
                      {g.fold.bad ? <span>受阻 {g.fold.bad}</span> : null}
                    </span>
                  </button>
                );
              }
              const st = ticketState(g.rep);
              const ups = g.upstreams || [];
              const files = Array.isArray(g.rep.deliverable) ? g.rep.deliverable.length : 0;
              const isFocus = !!highlightTask && String(g.rep.taskKey || "") === String(highlightTask);
              return (
                <button
                  className={"tg-node " + st.cls + (isFocus ? " focus" : "")}
                  key={g.key}
                  style={{ left: p.x, top: p.y, width: TG_COL_W, height: TG_CARD_H }}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    dragRef.current = {
                      key: g.key,
                      x: e.clientX,
                      y: e.clientY,
                      ox: moved[g.key]?.x || 0,
                      oy: moved[g.key]?.y || 0,
                      before: moved,
                    };
                    draggedRef.current = false;
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    const d = dragRef.current;
                    if (!d) return;
                    const dx = e.clientX - d.x;
                    const dy = e.clientY - d.y;
                    if (Math.abs(dx) + Math.abs(dy) > 3) draggedRef.current = true;
                    setMoved((prev) => ({ ...prev, [d.key]: { x: d.ox + dx, y: d.oy + dy } }));
                  }}
                  onPointerUp={(e) => {
                    const d = dragRef.current;
                    if (draggedRef.current && d?.before) {
                      setMoveHistory((h) => [...h, d.before].slice(-30));
                    }
                    dragRef.current = null;
                    e.currentTarget.releasePointerCapture?.(e.pointerId);
                    setTimeout(() => { draggedRef.current = false; }, 0);
                  }}
                  onClick={(e) => {
                    if (draggedRef.current) {
                      e.preventDefault();
                      e.stopPropagation();
                      return;
                    }
                    if (connectMode) {
                      if (!connectFrom) {
                        setConnectFrom(g.key);
                      } else if (connectFrom !== g.key) {
                        setExtraEdges((list) =>
                          list.some((x) => x.from === connectFrom && x.to === g.key)
                            ? list
                            : [...list, { from: connectFrom, to: g.key }],
                        );
                        setConnectFrom("");
                      }
                      return;
                    }
                    onOpen(g.rep);
                  }}
                  title={g.title}
                >
                  <span className="tg-node-top">
                    <Avatar name={g.owner || "?"} />
                    <b>{g.owner || "待指派"}</b>
                    <span className={"tg-pill " + st.cls}>{st.text}</span>
                    <span className="tg-no">{`#${g.rep.no}${g.rounds > 1 ? ` ×${g.rounds}` : ""}`}</span>
                  </span>
                  <span className="tg-node-title">{g.title || "（无标题）"}</span>
                  <span className="tg-node-foot">
                    {files ? <span>{files} 个文件</span> : null}
                    {ups.length ? <span className="tg-deps">↑ {ups.map((u) => `#${u.rep.no}`).join(" ")}</span> : null}
                    {!files && !ups.length ? <span>独立任务</span> : null}
                  </span>
                </button>
              );
            })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
function FlowBoard({ gid, focusTask, members, messages, steps, tickets, busy, onTicketAct, onRefresh, onClose, auto, onOpenAuto, ledger, renderRunPanel }) {
  // 协作链筛选 + 固定成员：两者互斥，按团队持久化，切页签/重开面板/刷新都保留
  const [pair, setPairState] = useState(null);
  const [focusName, setFocusNameState] = useState("");
  const filterKey = gid ? `at.flow.filters.${gid}` : "";
  const [filtersHydrated, setFiltersHydrated] = useState("");
  useEffect(() => {
    setFiltersHydrated("");
    setPairState(null);
    setFocusNameState("");
    if (!filterKey) return;
    try {
      const raw = localStorage.getItem(filterKey);
      const v = raw ? JSON.parse(raw) : null;
      if (v && typeof v === "object") {
        const p = v.pair;
        if (p && typeof p.from === "string" && typeof p.to === "string" && p.from && p.to) {
          setPairState({ from: p.from, to: p.to });
        } else if (typeof v.focusName === "string" && v.focusName.trim()) {
          setFocusNameState(v.focusName.trim());
        }
      }
    } catch {
      /* 损坏/禁用 localStorage：从空筛选开始 */
    }
    setFiltersHydrated(filterKey);
  }, [filterKey]);
  useEffect(() => {
    if (!filterKey || filtersHydrated !== filterKey) return;
    try {
      localStorage.setItem(filterKey, JSON.stringify({ pair, focusName }));
    } catch {
      /* 忽略配额/禁用 */
    }
  }, [filterKey, pair, focusName, filtersHydrated]);
  const setPair = (v) => {
    setPairState(v);
    if (v) setFocusNameState("");
  };
  const setFocusMember = (name) => {
    setFocusNameState(name || "");
    if (name) setPairState(null);
  };
  const clearFilters = () => {
    setPairState(null);
    setFocusNameState("");
  };
  const list = members || [];
  const msgs = messages || [];

  // 逻辑任务：同一件活跨轮次只算一次（折叠逻辑见 foldTickets 的注释）
  const folded = useMemo(() => foldTickets(tickets, ""), [tickets]);
  // 协作边：上游的负责人 → 下游的负责人（跨成员依赖），看板顶部用一排小胶囊展示
  const edges = useMemo(() => {
    const m = new Map();
    for (const g of folded.groups) {
      const to = String(g.owner || "").trim();
      for (const u of g.crossUps || []) {
        const from = String(u.owner || "").trim();
        if (!from || !to || from === to) continue;
        const k = from + "\u0000" + to;
        m.set(k, (m.get(k) || 0) + 1);
      }
    }
    return [...m.entries()]
      .map(([k, n]) => {
        const [from, to] = k.split("\u0000");
        return { from, to, n };
      })
      .sort((a, b) => b.n - a.n)
      .slice(0, 8);
  }, [folded]);
  // 交互流水：谁把哪张工单交给了谁（created_by → assignee），按工单号倒序
  const flows = useMemo(() => {
    const rows = (tickets || []).map((t) => {
      const st = ticketState(t);
      const raw = String(t.created_at || t.createdAt || '');
      const m = /(\d{2}):(\d{2})/.exec(raw);
      return {
        key: String(t.id || t.no),
        no: Number(t.no) || 0,
        from: String(t.created_by || '').replace(/（负责人）$/, ''),
        to: String(t.assignee || '').trim() || '待指派',
        title: parseTicketMark(t.title).rest,
        cls: st.cls,
        text: st.text,
        time: m ? m[1] + ':' + m[2] : '',
        rep: t,
        via: 'ticket',
      };
    });
    // 派活事件：负责人把活交给某人（steps 里的 delegate）
    let seq = 0;
    for (const st of steps || []) {
      if (String(st?.name ?? '') !== 'delegate') continue;
      const label = String(st.label ?? '');
      const to = label.includes('→') ? label.split('→').pop().trim() : '';
      const raw = String(st.at ?? st.time ?? '');
      const m = /(\d{2}):(\d{2})/.exec(raw);
      rows.push({
        key: 'd' + seq++,
        no: 1e9 - seq,
        from: String(st.agent ?? ''),
        to: to || '成员',
        title: String(st.target ?? '派活'),
        cls: 'run',
        text: '派活',
        time: m ? m[1] + ':' + m[2] : '',
        rep: null,
        via: 'delegate',
      });
    }
    // 消息里的 @队友 也算一次交接（否则看板"交互"比"动态"少一截）
    const names = (members || []).map((m) => m.name).filter(Boolean).sort((a, b) => b.length - a.length);
    let mseq = 0;
    for (const msg of msgs || []) {
      const from = String(msg.author || "");
      const text = String(msg.text || "");
      for (let i = 0; i < text.length; i++) {
        if (text[i] !== "@" && text[i] !== "＠") continue;
        const rest = text.slice(i + 1, i + 25).replace(/^\s+/, "");
        const hit = names.find((n) => rest.startsWith(n));
        if (!hit || hit === from) continue;
        const raw = String(msg.time || "");
        const tm = /(\d{2}):(\d{2})/.exec(raw);
        rows.push({
          key: "m" + mseq++,
          no: 1e9 - mseq,
          from,
          to: hit,
          title: text.slice(0, 120),
          cls: "run",
          text: "提及",
          time: tm ? tm[1] + ":" + tm[2] : "",
          rep: null,
          via: "mention",
        });
        i += hit.length;
      }
    }
    return dedupeFlowRows(rows).sort((a, b) => b.no - a.no);
  }, [tickets, steps, members, msgs]);

  const bugs = useMemo(
    () => (tickets || []).filter((t) => String(t.kind) === "bug" && !["closed", "rejected"].includes(String(t.status))),
    [tickets],
  );

  // 一个负责人一列；顺手把「没指派」的收进最后一列，别让它们凭空消失
  const lanes = useMemo(() => {
    const names = [];
    const push = (n) => {
      const s = String(n || "").trim();
      if (s && !names.includes(s)) names.push(s);
    };
    list.forEach((m) => push(m.name));
    folded.byOwner.forEach((_, owner) => push(owner));
    bugs.forEach((b) => push(b.assignee));
    const hasOrphan = (folded.byOwner.get("") || []).length > 0 || bugs.some((b) => !String(b.assignee || "").trim());
    if (hasOrphan) names.push("待指派");
    return names;
  }, [list, folded, bugs]);

  const cardsByName = useMemo(() => {
    const make = (groups, bugList) => [
      ...groups.map((g) => Object.assign({
        key: g.key,
        rep: g.rep,
        title: g.title,
        rounds: g.rounds || 1,
        files: Array.isArray(g.rep.deliverable) ? g.rep.deliverable.length : 0,
        ups: (g.crossUps || []).length,
        // 上游是谁：跨成员依赖的上游负责人（去重），卡片上直接写出名字
        upNames: Array.from(new Set((g.crossUps || []).map((u) => String(u.owner || "").trim()).filter(Boolean))),
        isTest: g.isTest,
        kind: "task",
      }, ticketState(g.rep))),
      ...bugList.map((t) => Object.assign({
        key: "b" + t.id,
        rep: t,
        title: parseTicketMark(t.title).rest,
        rounds: 1,
        files: Array.isArray(t.deliverable) ? t.deliverable.length : 0,
        ups: 0,
        isTest: false,
        kind: "bug",
      }, ticketState(t))),
    ].sort((a, b) => Number(a.rep.no) - Number(b.rep.no));

    const m = new Map();
    folded.byOwner.forEach((groups, owner) => {
      const key = owner || "待指派";
      m.set(key, make(groups, []));
    });
    bugs.forEach((b) => {
      const key = String(b.assignee || "").trim() || "待指派";
      const arr = m.get(key) || [];
      arr.push(...make([], [b]));
      arr.sort((a, b2) => Number(a.rep.no) - Number(b2.rep.no));
      m.set(key, arr);
    });
    return m;
  }, [folded, bugs]);

  const allCards = useMemo(() => [...cardsByName.values()].flat(), [cardsByName]);
  const stat = useMemo(() => boardStat(allCards), [allCards]);

  // 交接：工单指派 + 调派步骤 + 回复里的 @队友
  const handoffs = useMemo(() => {
    const out = [];
    const seen = new Set();
    const push = (it) => {
      if (it.ticket) {
        if (seen.has(it.ticket)) return;
        seen.add(it.ticket);
      }
      out.push(it);
    };
    (tickets || []).forEach((t) => {
      const to = String(t.assignee || "").trim();
      if (!to) return;
      const ev = (t.history || []).find((h) => String(h.to) === "assigned");
      const ts = String(ev?.ts || t.createdAt || "");
      push({
        from: String(t.createdBy || "").trim() || "调度者",
        to,
        time: ts,
        text: `#${t.no} ${String(t.title || "").trim()}`.trim(),
        ticket: String(t.id),
        no: t.no,
        via: "ticket",
      });
    });
    (steps || []).forEach((st) => {
      if (String(st.name || "") !== "delegate") return;
      const to = String(st.label || "").replace(/^调派\s*→\s*/, "").trim();
      if (!to) return;
      const m = /^tk:([^:]+):/.exec(String(st.detail || ""));
      push({
        from: String(st.agent || "").trim() || "调度者",
        to,
        time: String(st.ts || ""),
        text: String(st.target || "已派发任务"),
        ticket: m ? m[1] : "",
        via: "delegate",
      });
    });
    const names = list.map((m) => m.name).filter(Boolean).sort((a, b) => b.length - a.length);
    msgs.forEach((m) => {
      const from = m.author || "";
      const text = String(m.text || "");
      for (let i = 0; i < text.length; i++) {
        if (text[i] !== "@" && text[i] !== "＠") continue;
        const rest = text.slice(i + 1, i + 25).replace(/^\s+/, "");
        const hit = names.find((n2) => rest.startsWith(n2));
        if (!hit || hit === from) continue;
        push({ from, to: hit, time: String(m.time || ""), text: text.slice(0, 120), via: "mention" });
        i += hit.length;
      }
    });
    return dedupeHandoffs(out);
  }, [tickets, steps, msgs, list]);

  const toolSteps = steps || [];
  const codeSteps = toolSteps.filter((x) =>
    /^(write_file|edit_file|notebook_edit|notebook)$/.test(String(x.name || "")),
  );

  // 记忆池：头部一枚计数，点开看最近几条
  const [memories, setMemories] = useState([]);
  const [memOpen, setMemOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    ask("memoryList", {})
      .then((r) => { if (alive) setMemories((r?.data?.items || []).slice()); })
      .catch(() => {});
    return () => { alive = false; };
  }, [msgs.length]);

  const [tab, setTab] = useState("board");
  const [openT, setOpenT] = useState(null);
  const [evidence, setEvidence] = useState(null);
  const [mergeInfo, setMergeInfo] = useState(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeMsg, setMergeMsg] = useState("");

  const loadMerge = useCallback(async () => {
    if (!gid) return;
    try {
      const r = await ask("mergeList", { groupId: gid });
      if (r?.data) setMergeInfo(r.data);
    } catch {
      /* 没有待合并 / 不是工作团队：不打扰 */
    }
  }, [gid]);
  useEffect(() => {
    loadMerge();
  }, [loadMerge, busy, (tickets || []).length, (messages || []).length]);
  useEffect(() => {
    if (!mergeMsg) return;
    const t = setTimeout(() => setMergeMsg(""), 4200);
    return () => clearTimeout(t);
  }, [mergeMsg]);

  const pendingMerge = mergeInfo?.pending || null;
  const mergeBlocked = pendingMerge?.status === "blocked";
  const mergeDiff = useMemo(() => {
    if (!pendingMerge?.diff) return null;
    try {
      return JSON.parse(pendingMerge.diff);
    } catch {
      return null;
    }
  }, [pendingMerge]);
  const mergeReport = useMemo(() => {
    if (!pendingMerge?.report) return null;
    if (typeof pendingMerge.report === "object") return pendingMerge.report;
    try {
      const r = JSON.parse(pendingMerge.report);
      return r && typeof r === "object" ? r : null;
    } catch {
      return null;
    }
  }, [pendingMerge]);
  const applyMerge = async () => {
    if (!pendingMerge) return;
    if (!(await appConfirm(`把这轮改动合并回主目录？\n\n${pendingMerge.summary || ""}`))) return;
    const r = await ask("mergeApply", { groupId: gid, mergeId: pendingMerge.id });
    if (r?.data?.ok) {
      setMergeOpen(false);
      setMergeMsg(r.data.summary ? `已合并：${r.data.summary}` : "已合并");
      await loadMerge();
      onRefresh?.();
    } else {
      setMergeMsg(r?.error || r?.data?.error || "合并失败");
    }
  };
  const discardMerge = async () => {
    if (!pendingMerge) return;
    if (!(await appConfirm("丢弃这一轮的改动？暂存区会一起删掉，无法恢复。"))) return;
    const r = await ask("mergeDiscard", { groupId: gid, mergeId: pendingMerge.id });
    setMergeOpen(false);
    setMergeMsg(r?.data?.ok ? "已丢弃这一轮改动" : r?.error || "丢弃失败");
    await loadMerge();
  };

  const TABS = [
    { k: "board", label: "看板", n: stat.total },
    { k: "feed", label: "动态", n: handoffs.length + toolSteps.length },
    { k: "dag", label: "任务图", n: folded.groups.length },
    { k: "run", label: "运行", n: (ledger?.tasks || []).length },
  ];

  // 页签滑块：按真实宽度量，不强行三等分（"看板/动态/任务图"宽度本来就不一样）
  const tabRefs = useRef({});
  const [tabInk, setTabInk] = useState(null);
  useLayoutEffect(() => {
    const el = tabRefs.current[tab];
    if (!el) return;
    const measure = () => setTabInk({ left: el.offsetLeft, width: el.offsetWidth });
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [tab, stat.total, handoffs.length, toolSteps.length, folded.groups.length]);

  return (
    <div className="flow-full">
      <header className="fb-head">
        <span className="fb-name">工作流程</span>
        <span className="fb-sub">
          {lanes.length} 成员 · {(tickets || []).length} 张工单
          {folded.groups.length !== (tickets || []).length
            ? ` · ${folded.groups.length} 件活（重试已折叠）`
            : ''}
        </span>

        <div className="fb-stats">
          {stat.run ? <span className="fb-stat run"><i />{stat.run} 进行中</span> : null}
          {stat.wait ? <span className="fb-stat wait"><i />{stat.wait} 待接取</span> : null}
          {stat.pending ? <span className="fb-stat done"><i />{stat.pending} 待验收</span> : null}
        </div>

        <button
          className={"fb-auto auto-btn" + (auto?.auto?.enabled ? " on" : "")}
          onClick={(ev) => {
            const r = ev.currentTarget.getBoundingClientRect();
            onOpenAuto({ left: Math.max(8, Math.min(window.innerWidth - 360, r.right - 360)), top: r.bottom + 8 });
          }}
          title="自动模式：一轮结束后自动继续，直到做完 / 超预算 / 需要人决策"
        >
          <i className={"auto-dot" + (auto?.running ? " live" : "")} aria-hidden="true" />
          自动
          {auto?.auto?.enabled ? <b>{auto.auto.maxRounds} 轮</b> : null}
        </button>

        <button
          className={"fb-mem" + (memOpen ? " on" : "")}
          onClick={() => setMemOpen((v) => !v)}
          title="团队共享记忆：负责人出计划、成员完成后都会写进来"
          aria-expanded={memOpen}
        >
          <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
            <path d="M12 3c-3.3 0-6 2.2-6 5 0 1.4.7 2.6 1.8 3.5-.3.9-1 1.8-2 2.5 1.7.3 3.1-.2 4-.9.7.2 1.4.3 2.2.3 3.3 0 6-2.2 6-5s-2.7-5-6-5z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
          记忆池
          <b>{memories.length}</b>
        </button>

        <button className="flow-close" onClick={onClose} title="关闭看板，回到代码 / 文件区" aria-label="关闭看板">
          ✕
        </button>

        {memOpen ? (
          <div className="fb-mem-pop" role="dialog" aria-label="记忆池">
            <div className="fb-mem-pop-head">
              <span>记忆池</span>
              <button onClick={() => setMemOpen(false)} aria-label="关闭记忆池">✕</button>
            </div>
            <div className="fb-mem-pop-list">
              {memories.length ? memories.slice(0, 30).map((m, i) => (
                <div className="fb-mem-row" key={i}>
                  <span className="fb-mem-kind">{(MEM_KIND[m.kind] || "记忆")}</span>
                  <span className="fb-mem-text"><b>{m.author || "—"}</b>{m.title}</span>
                </div>
              )) : <p className="fd-empty">还空着。负责人出计划、成员完成后都会写进来。</p>}
            </div>
          </div>
        ) : null}
      </header>

      {pendingMerge ? (
        <div className={"fb-merge" + (mergeBlocked ? " blocked" : "")}>
          <div className="fb-merge-main">
            <b>{mergeBlocked ? "验证未通过 · 改动未合并" : "本轮改动待合并"}</b>
            <span>{pendingMerge.note || pendingMerge.summary || `${mergeDiff?.files?.length ?? 0} 个文件`}</span>
          </div>
          {mergeInfo?.auto ? <span className="fb-merge-auto">自动合并已开</span> : null}
          <button className="fb-merge-btn" onClick={() => setMergeOpen(true)}>查看改动</button>
          <button className="fb-merge-btn primary" onClick={applyMerge}>
            {mergeBlocked ? "强制合并" : "合并"}
          </button>
          <button className="fb-merge-btn danger" onClick={discardMerge}>丢弃</button>
        </div>
      ) : null}
      {mergeMsg ? <div className="fb-merge-msg">{mergeMsg}</div> : null}

      <nav className="fb-tabs" role="tablist" aria-label="工作流程视图">
        {tabInk ? (
          <span
            className="fb-tab-ink"
            aria-hidden="true"
            style={{ left: tabInk.left, width: tabInk.width }}
          />
        ) : null}
        {TABS.map((t) => (
          <button
            key={t.k}
            ref={(el) => {
              tabRefs.current[t.k] = el;
            }}
            role="tab"
            aria-selected={tab === t.k}
            className={"fb-tab" + (tab === t.k ? " on" : "")}
            onClick={() => setTab(t.k)}
          >
            {t.label}
            <i>{t.n}</i>
          </button>
        ))}
      </nav>

      {focusName || pair ? (
        <div className="fb-filters">
          {focusName ? (
            <button className="fb-filter" onClick={() => setFocusMember("")} title="清除成员筛选">
              只看 <b>{focusName}</b> <i aria-hidden="true">×</i>
            </button>
          ) : null}
          {pair ? (
            <button className="fb-filter" onClick={() => setPair(null)} title="清除协作链筛选">
              {pair.from} → {pair.to} <i aria-hidden="true">×</i>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="fb-body">
        {tab === "board" ? (
          <MemberBoard
            lanes={lanes}
            cardsByName={cardsByName}
            members={list}
            edges={edges}
            steps={steps}
            flows={flows}
            pair={pair}
            onPair={setPair}
            ledger={ledger}
            onOpen={(t) => setOpenT(t)}
            onTab={setTab}
            focusName={focusName}
            onFocusMember={setFocusMember}
          />
        ) : null}
        {tab === "feed" ? (
          <FeedTab handoffs={handoffs} toolSteps={toolSteps} codeSteps={codeSteps} />
        ) : null}
        {tab === "dag" ? (
          <TaskGraph
            gid={gid}
            runId={ledger?.runId}
            highlightTask={focusTask}
            onDepsChanged={onRefresh}
            groups={folded.groups}
            onOpen={(t) => setOpenT(t)}
            pair={pair}
            focusName={focusName}
            onClearFilters={clearFilters}
          />
        ) : null}
        {tab === "run" ? <div className="flow-run">{renderRunPanel?.()}</div> : null}
      </div>

      {mergeOpen && pendingMerge ? (
        <div className="mrg-mask" onClick={() => setMergeOpen(false)} role="presentation">
          <div className="mrg-card" role="dialog" aria-modal="true" aria-label="本轮改动" onClick={(e) => e.stopPropagation()}>
            <header className="mrg-head">
              <b>本轮改动</b>
              <span>{pendingMerge.summary || ""}</span>
              <button className="mrg-x" onClick={() => setMergeOpen(false)} aria-label="关闭">✕</button>
            </header>
            <div className="mrg-meta">
              <span>文件 {mergeDiff?.files?.length ?? 0}</span>
              <span className="add">+{mergeDiff?.totalAdd ?? 0}</span>
              <span className="del">−{mergeDiff?.totalDel ?? 0}</span>
              {mergeInfo?.auto ? <span className="auto">自动合并已开</span> : null}
            </div>
            <div className="mrg-verify">
              <div className={"mrg-verify-head" + (mergeReport ? (mergeReport.ok ? " ok" : " bad") : "")}>
                <b>验证结果</b>
                <span>
                  {mergeReport
                    ? mergeReport.ok
                      ? "构建 / 测试通过"
                      : mergeReport.skipped
                        ? "没有可执行的验证命令（已跳过）"
                        : mergeReport.unknown
                          ? "环境原因，无法判定"
                          : "构建 / 测试未通过"
                    : "这条旧记录没有验证报告"}
                </span>
                {mergeReport?.reason ? <em>{mergeReport.reason}</em> : null}
              </div>
              {mergeReport?.commands?.length
                ? mergeReport.commands.map((c, i) => (
                    <details className="mrg-cmd" key={i} open={!c.ok}>
                      <summary>
                        <span className={"mrg-cmd-code " + (c.ok ? "ok" : "bad")}>
                          {c.ok ? "✓" : "✕"} {c.code}
                        </span>
                        <b>{c.label || c.cmd}</b>
                        <code>{c.cmd}</code>
                        {c.missing ? <i className="warn">命令不存在</i> : null}
                        {c.environmental ? <i className="warn">环境性失败</i> : null}
                        {c.timedOut ? <i className="warn">超时</i> : null}
                      </summary>
                      <pre>{c.tail || "（没有输出）"}</pre>
                    </details>
                  ))
                : null}
            </div>
            {mergeDiff?.conflicts?.length ? (
              <div className="mrg-warn">
                主目录这些文件在本轮期间也被改过，直接合并会冲突：{mergeDiff.conflicts.join("、")}
              </div>
            ) : null}
            {mergeBlocked ? (
              <div className="mrg-warn">
                验证未通过：{pendingMerge.note || "构建 / 测试未过"}。确认是环境问题（比如本机缺依赖）再强制合并。
              </div>
            ) : null}
            <div className="mrg-files">
              {mergeDiff?.files?.length ? mergeDiff.files.map((f) => (
                <details className="mrg-file" key={f.path}>
                  <summary>
                    <span className={"mrg-st " + f.status}>
                      {f.status === "added" ? "新增" : f.status === "deleted" ? "删除" : "修改"}
                    </span>
                    <b>{f.path}</b>
                    <em>+{f.add} −{f.del}</em>
                  </summary>
                  {f.preview ? <pre>{f.preview}</pre> : <p className="mrg-bin">二进制或文件太大，没有文本预览</p>}
                </details>
              )) : <p className="mrg-bin">这一轮没有产生文件改动</p>}
            </div>
            <footer className="mrg-foot">
              <button className="mrg-btn" onClick={() => setMergeOpen(false)}>继续看看</button>
              <button className="mrg-btn danger" onClick={discardMerge}>丢弃本轮</button>
              <button className="mrg-btn primary" onClick={applyMerge}>
                {mergeBlocked ? "强制合并" : "确认合并"}
              </button>
            </footer>
          </div>
        </div>
      ) : null}

      {openT ? (
        <TicketDialog
          t={openT}
          members={list}
          onClose={() => setOpenT(null)}
          onAct={onTicketAct}
          onEvidence={async () => {
            const runId = String(ledger?.runId || "");
            if (!runId) return;
            const [r, ev] = await Promise.all([
              ask("runCheckpoints", { groupId: gid, runId }),
              ask("runEvents", { groupId: gid, runId, limit: 300 }),
            ]);
            const key = String(openT.taskKey || "");
            const items = (r?.data?.items || []).filter(
              (c) => String(c.taskId) === key || String(c.taskId) === String(openT.id),
            );
            setEvidence({ ticket: openT, items, events: ev?.data?.items || [] });
          }}
        />
      ) : null}
      {evidence ? (
        <EvidenceDialog ticket={evidence.ticket} items={evidence.items} events={evidence.events} onClose={() => setEvidence(null)} />
      ) : null}
    </div>
  );
}

/** 工作模式选择：按钮 → 卡片（与「新建身份」同一套 morph 动画） */
const MODE_LIST = [
  { k: "Parallel", t: "并行", d: "所有人同时回答，各自给各自的观点。" },
  { k: "Sequential", t: "串行", d: "依次回答，后一个人能看到前一个人的结论。" },
  { k: "Host", t: "主持人", d: "成员先各自答，主持人汇总成一条结论。" },
  { k: "Work", t: "工作", d: "负责人先判断：自己答，还是拆成任务派下去；派出去的活由成员来做，最后他收口。" },
];

/** 模型连通性自检：放在"工作"模式按钮左边，点一下逐个打一次最小请求 */
function ModelCheck() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState(null);
  const run = async () => {
    setOpen(true);
    setBusy(true);
    try {
      const r = await ask("testModels", {});
      setItems(r?.data?.items || []);
    } catch (e) {
      setItems([{ name: "自检失败", model: "", ok: false, ms: 0, status: 0, error: String(e).slice(0, 120) }]);
    } finally {
      setBusy(false);
    }
  };
  const okCount = (items || []).filter((x) => x.ok).length;
  return (
    <span className="mcheck">
      <button className="mcheck-btn" onClick={run} title="逐个模型打一次最小请求，看谁通谁不通">
        {busy ? "自检中…" : "自检"}
      </button>
      {open ? (
        <div className="mcheck-pop" role="dialog">
          <div className="mcheck-head">
            <span>模型连通性</span>
            {items ? (
              <span className={"mcheck-sum" + (okCount === items.length ? " ok" : "")}>
                {okCount}/{items.length} 正常
              </span>
            ) : null}
            <button className="mcheck-close" onClick={() => setOpen(false)} title="关闭">
              ×
            </button>
          </div>
          <div className="mcheck-body">
            {busy && !items ? <div className="mcheck-hint">正在逐个请求…</div> : null}
            {(items || []).map((it) => (
              <div className={"mcheck-row" + (it.ok ? " ok" : " bad")} key={String(it.name) + String(it.model)}>
                <span className="mcheck-dot" />
                <span className="mcheck-name">{it.name}</span>
                <span className="mcheck-model">{it.model}</span>
                <span className="mcheck-ms">{it.ok ? `${it.ms}ms` : it.status ? `HTTP ${it.status}` : "失败"}</span>
                {!it.ok && it.error ? <span className="mcheck-err" title={it.error}>{it.error}</span> : null}
              </div>
            ))}
            {items && !items.length ? <div className="mcheck-hint">还没有配置任何模型</div> : null}
          </div>
        </div>
      ) : null}
    </span>
  );
}

function ModePicker({ groupId, mode, onSaved }) {
  const [open, setOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [btnRect, setBtnRect] = useState(null);
  const [busy, setBusy] = useState("");
  const btnRef = useRef(null);

  const cur = MODE_LIST.find((m) => m.k === mode) || MODE_LIST[0];

  const start = () => {
    const r = btnRef.current?.getBoundingClientRect?.();
    if (r) setBtnRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    setOpen(true);
  };
  useEffect(() => {
    if (!open) { setCardOpen(false); return; }
    const t = setTimeout(() => setCardOpen(true), 20);
    return () => clearTimeout(t);
  }, [open]);
  const close = () => {
    setClosing(true);
    setCardOpen(false);
    setTimeout(() => { setOpen(false); setClosing(false); }, 420);
  };

  const pick = async (k) => {
    setBusy(k);
    await ask("saveTeam", { groupId, mode: k });
    setBusy("");
    onSaved?.();
    close();
  };

  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const cw = Math.min(420, vw * 0.86);
  const ch = Math.min(360, vh * 0.7);
  // 原地展开：以按钮为原点向下/向右长出来（不是飞到屏幕中间）
  const base = btnRect || { left: Math.max(12, vw - cw - 12), top: 80, width: 60, height: 24 };
  let left = base.left;
  if (left + cw > vw - 12) left = Math.max(12, vw - cw - 12);
  let top = base.top + base.height + 6;
  if (top + ch > vh - 12) top = Math.max(12, base.top - ch - 6);
  const cardRect = { left, top, width: cw, height: ch };
  const from = btnRect || cardRect;
  const shrink = closing || !cardOpen;
  const geo = {
    position: "fixed", boxSizing: "border-box", margin: 0,
    padding: shrink ? 0 : "16px 18px",
    left: shrink ? from.left : cardRect.left,
    top: shrink ? from.top : cardRect.top,
    width: shrink ? from.width : cardRect.width,
    height: shrink ? from.height : cardRect.height,
    borderRadius: shrink ? 10 : 14,
    zIndex: 90, overflow: "hidden",
  };

  return (
    <>
      <button
        ref={btnRef}
        className={"mode-btn" + (open ? " is-open" : "")}
        onClick={start}
        title="选择工作模式"
      >
        {cur.t}
        <svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? createPortal((
        <div className="nt-mask open" onClick={(e) => { e.stopPropagation(); close(); }}>
          <div
            className={"new-team-card mode-card" + (cardOpen ? " open" : "") + (closing ? " closing" : "")}
            style={geo}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="nt-ghost" aria-hidden="true">{cur.t}</span>
            <div className={"nt-body" + (cardOpen ? " on" : "")}>
              <div className="mode-form">
                <h4>工作模式</h4>
                {MODE_LIST.map((m) => (
                  <button
                    key={m.k}
                    className={"mode-opt" + (mode === m.k ? " on" : "")}
                    onClick={() => pick(m.k)}
                    disabled={!!busy}
                  >
                    <span className="mo-title">
                      {m.t}
                      {mode === m.k ? <span className="mo-cur">当前</span> : null}
                    </span>
                    <span className="mo-desc">{m.d}</span>
                  </button>
                ))}
                <div className="mode-actions">
                  <button className="ws-pick" onClick={close}>取消</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ), document.body) : null}
    </>
  );
}

/** 缺陷工单看板：状态流转 + 指派（测试报单 → 负责人分诊 → 开发修复 → 回归关闭） */
const TICKET_STATES = {
  new: { label: "新建", color: "#6B7280" },
  reproduced: { label: "已复现", color: "#B26A00" },
  assigned: { label: "已指派", color: "#2F6BFF" },
  fixing: { label: "修复中", color: "#7C3AED" },
  testing: { label: "测试中", color: "#C2410C" },
  verify: { label: "待回归", color: "#0E7490" },
  closed: { label: "已关闭", color: "#15803D" },
  rejected: { label: "已作废", color: "#9AA3AF" },
};
const SIDE_LABEL = { frontend: "前端", backend: "后端", contract: "契约", "": "待定" };
// 各状态下允许的流转（右侧看板里一键推进）
// 任务工单（kind=task）必须先过「测试中」才能进验收；缺陷工单走回归流程。
const TICKET_ACTIONS = {
  new: [["reproduced", "已复现"], ["rejected", "作废"]],
  reproduced: [["assigned", "指派"], ["rejected", "作废"]],
  assigned: [["fixing", "开始修复"]],
  fixing: [["testing", "提交测试"], ["verify", "提交待回归"]],
  testing: [["verify", "测试通过"], ["fixing", "打回开发"]],
  verify: [["closed", "回归通过"], ["fixing", "打回"]],
  closed: [],
  rejected: [["new", "重新打开"]],
};

/** 按工单类型取可执行动作：任务不许跳过测试直接进验收 */
function ticketActions(t) {
  const acts = TICKET_ACTIONS[t.status] || [];
  if (t.kind === "task" && t.status === "fixing") {
    return [["testing", "提交测试"]];
  }
  return acts;
}

function TicketBoard({ tickets, members, onAct }) {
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

/** 按名字猜一个成员（前端/后端），猜不到就留空让人自己点 */
function pickMember(members, side) {
  const list = members || [];
  const kw = side === "frontend" ? /前端|vue|front|ui/i : /后端|java|spring|back|api/i;
  const hit = list.find((m) => kw.test(String(m.name || "")));
  return hit ? hit.name : "";
}

/** 工作流程：把引擎的工具调用渲染成一条时间线（读取/修改/运行…） */
const STEP_ICON = {
  read_file: "◍",
  write_file: "✎",
  edit_file: "✎",
  glob_search: "⌕",
  grep_search: "⌕",
  run_command: "▸",
  bash: "▸",
  Bash: "▸",
  todo_write: "☑",
  web_fetch: "☁",
  notebook_edit: "▤",
  delegate: "⇢",
  delegate_result: "⇠",
};


/** 工具名 → 人话（工作流程面板里别直接甩英文工具名） */
const TOOL_LABEL = {
  pwsh: "执行命令",
  powershell: "执行命令",
  bash: "执行命令",
  shell: "执行命令",
  tool: "工具调用",
  web_fetch: "抓取网页",
  web_search: "联网搜索",
  read_file: "读文件",
  write_file: "写文件",
  edit_file: "改文件",
  str_replace_editor: "改文件",
  list_dir: "列目录",
  glob_workspace: "找文件",
  grep_workspace: "搜内容",
  grep_search: "搜内容",
  delegate: "派出任务",
  delegate_result: "交付结果",
  present: "产出交付物",
  ask_user_question: "询问用户",
  todo_write: "记录待办",
};

/** 从工具参数里挑出"人要看的那一句"（命令 / 网址 / 路径 / 关键词） */
function toolArgPreview(raw) {
  const text = String(raw || "");
  if (!text) return "";
  try {
    const v = JSON.parse(text);
    const pick =
      v.command ?? v.cmd ?? v.url ?? v.query ?? v.path ?? v.file_path ?? v.pattern ?? v.prompt ?? v.text;
    if (typeof pick === "string" && pick.trim()) {
      const one = pick.replace(/\s+/g, " ").trim();
      return one.length > 72 ? one.slice(0, 72) + "…" : one;
    }
    const first = Object.values(v).find((x) => typeof x === "string" && x.trim());
    if (first) {
      const one = String(first).replace(/\s+/g, " ").trim();
      return one.length > 72 ? one.slice(0, 72) + "…" : one;
    }
  } catch {
    /* 不是 JSON 就原样截断 */
  }
  return text.length > 72 ? text.slice(0, 72) + "…" : text;
}


/** 接活的成员卡片：状态 / 正在处理的任务 / 进度 / 实时输出（不占聊天区） */
function WorkerCards({ thread, members }) {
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

function StepTimeline({ steps, busy }) {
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

/** 输入坞：固定在 AI 卡片区底部，输入直接与当前群聊的 AI 模型对话 */
function Composer({ busy, onSend, onStop, mode = "cards", onMode, workDir, sandbox, wsTab, permBtn, mergeBtn, approvalBtn }) {
  const taRef = useRef(null);
  const [text, setText] = useState("");
  const [models, setModels] = useState(null);
  const [model, setModel] = useState("");
  const [slashItems, setSlashItems] = useState([]);
  const [slashResult, setSlashResult] = useState("");
  // ★ 正在停止：点了终止之后、后端确认之前，按钮显示"停止中"并禁用。
  //   不这样的话，用户会以为没点上（按钮纹丝不动），连点好几下。
  const [stopping, setStopping] = useState(false);
  // ★ 停止后的结果提示（"已停止所有任务"之类）
  const [stopNote, setStopNote] = useState("");

  useEffect(() => {
    // 后端说闲下来了（轮询回来了）→ 解除"停止中"
    if (!busy) setStopping(false);
  }, [busy]);

  // 停止提示条：显示几秒后自己收起来（别一直占着输入框上方的位置）
  useEffect(() => {
    if (!stopNote) return;
    const t = setTimeout(() => setStopNote(""), 6000);
    return () => clearTimeout(t);
  }, [stopNote]);

  // 模型清单：claw 的 aliases + 本应用已配置的 AI 模型（后端 models 命令）
  useEffect(() => {
    ask("models").then((r) => {
      if (r?.data) {
        setModels(r.data);
        setModel(r.data.current || "");
      }
    });
  }, []);

  const pickModel = async (value) => {
    setModel(value);
    await ask("setModel", { model: value });
  };

  // 自适应高度（1 行起，最高 140px）；抽成 fit 供宽度变化时复用
  const fit = useCallback(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 140) + "px";
  }, []);
  useEffect(fit, [text, fit]);

  // 聊天区宽度变化（如打开文件/代码面板）时重算高度，避免 placeholder
  // 换行后被裁掉半行：只盯宽度变化，防止自身高度改动引发观察死循环
  useEffect(() => {
    const el = taRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastW = el.offsetWidth;
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth !== lastW) {
        lastW = el.offsetWidth;
        fit();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);

  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    // 斜杠命令：交给后端执行，不发给 AI
    if (t.startsWith("/") && !t.includes("\n")) {
      const r = await ask("slashRun", { command: t });
      const d = r?.data || {};
      setSlashResult(
        d.kind === "list" ? (d.items || []).join("\n") : (d.text || d.error || "没有输出"),
      );
      setText("");
      setSlashItems([]);
      return;
    }
    onSend(t, model);
    setText("");
  };

  return (
    <div className="dock">
      {/* 停止提示条：告诉用户"已经全部停了"，而不是让按钮静默变回箭头 */}
      {stopNote ? (
        <div className="stop-bar" role="status">
          <span className="stop-bar-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 14 14">
              <rect x="2.5" y="2.5" width="9" height="9" rx="2.2" fill="currentColor" />
            </svg>
          </span>
          <span className="stop-bar-text">{stopNote}</span>
          <button className="stop-bar-x" onClick={() => setStopNote("")} title="知道了">
            ✕
          </button>
        </div>
      ) : null}
      {/* 上一轮未完成的提示条（.resume-bar）已于 2026-11-05 移除：
          它跟停止条同位置、同为浮层，两层叠在一起很乱，还盖住聊天区最后一行。
          续跑能力本身没丢 —— 后端 isResumeIntent 仍认「继续 / 接着干」这类短指令，
          用户手打一句就能从断点接着跑。 */}
      <div className="dock-stack">
        {/* 工作空间：贴在输入框左上角，像从框上沿延伸出来的一小块 */}
        {wsTab || null}
        <div className="dock-box">
        {/* 对话模式切换（集成在输入框内）：工作台（卡片墙）↔ 列表（微信式会话列表） */}
        <button
          className="dock-mode"
          onClick={() => onMode?.(mode === "cards" ? "list" : "cards")}
          title={mode === "cards" ? "切换为列表模式" : "切换为工作台模式"}
          aria-label="切换对话模式"
        >
        {mode === "cards" ? (
          /* 当前是工作台 → 点击去列表：对话气泡 */
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M13.5 7.7a5.5 5.5 0 0 1-8.1 4.8L2.5 13.5l1-2.9A5.5 5.5 0 1 1 13.5 7.7z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          /* 当前是列表 → 点击回工作台：四宫格 */
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <g fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="2.4" y="2.4" width="4.7" height="4.7" rx="1.4" />
              <rect x="8.9" y="2.4" width="4.7" height="4.7" rx="1.4" />
              <rect x="2.4" y="8.9" width="4.7" height="4.7" rx="1.4" />
              <rect x="8.9" y="8.9" width="4.7" height="4.7" rx="1.4" />
            </g>
          </svg>
        )}
        </button>
        {permBtn || null}
        {mergeBtn || null}
        {approvalBtn || null}
        {slashResult ? (
          <div className="slash-result">
            <div className="slash-result-text">{slashResult}</div>
            <button className="send ghost tiny" onClick={() => setSlashResult("")}>关闭</button>
          </div>
        ) : null}
        {slashItems.length ? (
          <div className="slash-pop">
            {slashItems.map((s) => (
              <button
                key={s}
                className="slash-item"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setText(s + " ");
                  setSlashItems([]);
                  taRef.current?.focus();
                }}
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}
        <textarea
          ref={taRef}
          value={text}
          rows={1}
          placeholder="输入消息 · Enter 发送 / Shift+Enter 换行"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />

        {busy ? (
          <button
            className={"dock-send stop" + (stopping ? " stopping" : "")}
            onClick={async () => {
              if (stopping) return;
              setStopping(true);
              const note = await onStop();
              // 后端回来说明停了几个 → 告诉用户"确实停了"
              if (note) setStopNote(note);
              // ★ 兜底：3 秒后如果本地还认为在跑，强制复位（2026-11-08）
              //   以前停止没生效时，界面会一直 busy → 发送键变成停止键 → 发不出去。
              setTimeout(async () => {
                try {
                  await ask("resetRun");
                } catch {
                  /* 后端不在就算了 */
                }
              }, 3000);
            }}
            disabled={stopping}
            title={stopping ? "正在停止…" : "停止生成（所有任务）"}
          >
            {stopping ? (
              <span className="stop-spin" aria-hidden="true" />
            ) : (
              <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true">
                <rect x="2.5" y="2.5" width="9" height="9" rx="2.2" fill="currentColor" />
              </svg>
            )}
          </button>
        ) : (
          <button className="dock-send" onClick={send} disabled={!text.trim()} title="发送">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        </div>
      </div>
    </div>
  );
}


/** 设置面板（v38.0）：外观 / 引擎 / 知识库 / 身份库 / 授权 / 关于 */
/**
 * 应用主题偏好：light / dark / system。
 *
 * 写三处：body[data-at-theme]（CSS 令牌切换）、html.colorScheme（原生控件配色）、
 * localStorage（首屏脚本读它，避免深色模式下白闪）。
 * system 时监听系统切换，跟随变化。
 */
/**
 * 应用主题偏好 —— 语义照 DeepSeek Harness 的 theme 插件：
 *   · 偏好三档 light / dark / system，默认 system
 *   · <html data-ds-theme-source> 记录"偏好来源"（调试与样式区分用）
 *   · <body data-ds-dark-theme>   是唯一的深色开关（令牌表靠它切层）
 *   · 再补 html 的 color-scheme，让原生控件/滚动条跟着变
 *   · system 时监听系统切换
 *   · localStorage 镜像给首屏脚本用（DB 是异步的，赶不上首屏）
 */
let themeMedia = null;
function applyTheme(pref) {
  const p = ["light", "dark", "system"].includes(String(pref)) ? String(pref) : "system";
  const mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const systemDark = p === "system" && !!mq?.matches;
  const dark = p === "dark" || systemDark;
  document.documentElement.dataset.dsThemeSource = p;
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  document.body.toggleAttribute("data-ds-dark-theme", dark);
  // 兼容历史遗留：老版开关是 :root[data-theme]（本仓库早期规则仍在用）
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  try {
    localStorage.setItem("at.theme", p);
  } catch (e) {}
  if (themeMedia) {
    themeMedia.removeEventListener("change", themeMedia._fn);
    themeMedia = null;
  }
  if (p === "system" && mq) {
    const fn = () => applyTheme("system");
    mq.addEventListener("change", fn);
    themeMedia = mq;
    themeMedia._fn = fn;
  }
}

function SettingsPanel({ onClose, from }) {
  const [cfg, setCfg] = useState(null);
  const [msg, setMsg] = useState("");
  const [engine, setEngine] = useState("claw");
  const [probe, setProbe] = useState(null);
  const [lic, setLic] = useState(null);
  const [licText, setLicText] = useState(""); // 授权导入：粘贴的 .lic 内容
  const [rag, setRag] = useState("");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState(null);
  const [busy, setBusy] = useState("");
  const [sec, setSec] = useState("appearance"); // 分栏设置：当前分类页

  // FLIP 展开：从「设置」按钮原位矩形向弹窗矩形生长，缩回互为逆过程（与概览同款动效）
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const cardRef = useRef(null);

  useEffect(() => {
    if (cardRef.current) void cardRef.current.offsetWidth; // 强制静默态提交
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setOpen(true));
    });
    const onKey = (e) => e.key === "Escape" && beginClose();
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const beginClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (!from) {
      onClose();
      return;
    }
    setClosing(true);
    setOpen(false);
    setTimeout(onClose, 460); // 等缩回动画播完再卸载（420ms + 余量）
  }, [from, onClose]);
  const [clawOut, setClawOut] = useState("");
  // v46.0
  const [perm, setPerm] = useState("workspace-write");
  const [memList, setMemList] = useState([]);
  const [memText, setMemText] = useState("");
  const [kbCard, setKbCard] = useState("");
  const [kbDocs, setKbDocs] = useState([]);
  const [kbText, setKbText] = useState("");
  const [kbName, setKbName] = useState("");
  const [backs, setBacks] = useState([]);
  const [doctorOut, setDoctorOut] = useState("");
  const [mods, setMods] = useState(null);   // v47：模块状态
  const [plugs, setPlugs] = useState(null);  // v47：插件
  const [provList, setProvList] = useState([]);
  const [balMap, setBalMap] = useState({});
  const [usage, setUsage] = useState(null);
  // 用量 自动加载（2026-11-07）：以前要手点「刷新」，进来一片空白像没实现
  useEffect(() => {
    if (sec !== "usage" || usage) return;
    let alive = true;
    (async () => {
      try {
        const r = await ask("usageReport");
        if (alive) setUsage(r?.data || null);
      } catch {
        /* 拿不到就保持空态 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [sec, usage]); // usage 自动加载
  const [dataMsg, setDataMsg] = useState("");
  const [mcpRaw, setMcpRaw] = useState("[]");
  const [mcpProbe, setMcpProbe] = useState([]);
  const [mcpMsg, setMcpMsg] = useState("");
  const [mcpTools, setMcpTools] = useState({});
  const [hooksMsg, setHooksMsg] = useState("");

  useEffect(() => {
    ask("settings").then((r) => {
      if (!r?.data) return;
      setCfg(r.data);
      applyTheme(r.data.theme || "system");
    });
    ask("engine").then((r) => r?.data && setEngine(r.data.engine));
    ask("license").then((r) => r?.data && setLic(r.data));
    ask("clawProbe").then((r) => r?.data && setProbe(r.data));
    ask("ragStats").then((r) => r?.data && setRag(r.data.stats || ""));
    ask("groupPerm").then((r) => r?.data?.mode && setPerm(r.data.mode));
    ask("memories", { query: "" }).then((r) => r?.data && setMemList(r.data.items || []));
    ask("backupList").then((r) => r?.data && setBacks(r.data.items || []));
    ask("modules").then((r) => r?.data && setMods(r.data));
    ask("plugins").then((r) => r?.data && setPlugs(r.data));
    ask("providerInventory").then((r) => r?.data && setProvList(r.data.items || []));
    ask("usageReport").then((r) => r?.data && setUsage(r.data));
    ask("mcp").then((r) => {
      if (r?.data) { setMcpRaw(r.data.raw || "[]"); setMcpProbe(r.data.probe || []); }
    });
  }, []);

  const save = async (key, value) => {
    await ask("save", { key, value: String(value) });
    setCfg((c) => (c ? { ...c, [key]: value } : c));
    flash("已保存");
    if (key === "theme") applyTheme(String(value));
  };

  const flash = (t) => {
    setMsg(t);
    setTimeout(() => setMsg(""), 1600);
  };

  const setPermission = async (mode) => {
    const r = await ask("groupPerm", { mode });
    if (r?.data?.mode) setPerm(r.data.mode);
    flash("权限模式：" + (r?.data?.mode || mode));
  };

  // 授权导入：粘贴 .lic / .json 全文 → 后端校验入库，成功后刷新授权状态
  const importLicense = async () => {
    const raw = licText.trim();
    if (!raw) { flash("把授权文件内容粘贴进来"); return; }
    const r = await ask("importLicense", { json: raw });
    const d = r?.data || {};
    if (d.ok) {
      setLicText("");
      flash(`授权成功：${d.customer}（${d.edition}）`);
      ask("license").then((x) => x?.data && setLic(x.data));
    } else {
      flash("导入失败：" + (d.error || "文件无效"));
    }
  };

  const copyMachine = async () => {
    try {
      await navigator.clipboard.writeText(lic?.machine || "");
      flash("机器码已复制");
    } catch {
      flash("复制失败，请手动选中复制");
    }
  };

  const loadMemories = async (q = "") => {
    const r = await ask("memories", { query: q });
    setMemList(r?.data?.items || []);
  };

  const addMemory = async () => {
    const text = memText.trim();
    if (!text) return;
    await ask("memoryAdd", { kind: "fact", key: "manual", content: text });
    setMemText("");
    await loadMemories();
    flash("已记住");
  };

  const clearMemories = async () => {
    if (!(await appConfirm("清空全部长期记忆？不可恢复"))) return;
    await ask("memoryClear");
    await loadMemories();
    flash("记忆已清空");
  };

  const loadKb = async (cardId) => {
    setKbCard(cardId);
    if (!cardId) { setKbDocs([]); return; }
    const r = await ask("kdocs", { cardId });
    setKbDocs(r?.data?.items || []);
  };

  const ingestKb = async () => {
    const text = kbText.trim();
    if (!kbCard) { flash("先选一张身份卡"); return; }
    if (!text) { flash("粘贴文档内容"); return; }
    const r = await ask("kIngest", { cardId: kbCard, name: kbName || "手写文档", text });
    if (r?.data?.ok) { setKbText(""); setKbName(""); await loadKb(kbCard); flash("已入库 " + r.data.chunks + " 段"); }
    else flash("入库失败");
  };

  const delKb = async (docId) => {
    await ask("kDelete", { docId });
    await loadKb(kbCard);
  };

  const clearKb = async () => {
    if (!kbCard) return;
    if (!(await appConfirm("清空这张身份卡的知识库？"))) return;
    await ask("kClear", { cardId: kbCard });
    await loadKb(kbCard);
    flash("已清空");
  };

  const runDoctor = async () => {
    setDoctorOut("诊断中…");
    const r = await ask("doctor");
    setDoctorOut(r?.data?.output || "（没有输出）");
  };

  const doBackup = async () => {
    const r = await ask("backupNow");
    if (r?.data?.ok) {
      setBacks((await ask("backupList"))?.data?.items || []);
      flash("已备份：" + String(r.data.path).split("\\").pop());
    } else flash("备份失败");
  };

  const switchEngine = async (name) => {
    const r = await ask("engine", { useLocal: name === "local" });
    setEngine(r?.data?.engine || name);
    flash(name === "claw" ? "已切到 claw 引擎" : "已切回本地客户端");
  };

  const doIngest = async () => {
    setBusy("ingest");
    const r = await ask("ragIngest", {});
    setBusy("");
    setRag(r?.data?.output || "（无输出）");
    flash(r?.data?.ok ? "索引完成" : "索引失败");
  };

  const doQuery = async () => {
    if (!q.trim()) return;
    setBusy("query");
    const r = await ask("ragQuery", { query: q.trim(), topK: Number(cfg?.rag_topk) || 5 });
    setBusy("");
    setHits(r?.data?.hits || []);
  };

  const reveal = (target) => {
    if (window.agentTeams?.fs?.reveal && target) window.agentTeams.fs.reveal(target);
  };

  // FLIP 几何：布局一次到位（固定最终矩形），动画全靠 GPU 合成 transform——
  // 静默态把整卡压缩回按钮矩形（origin 左下角，与概览一致），展开即向右上长大，缩回互为逆过程
  let style;
  let startT = "none";
  if (from) {
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const w = Math.min(880, vw * 0.94);
    const h = Math.min(760, vh * 0.92);
    const left = Math.max(12, (vw - w) / 2);
    const top = Math.max(12, (vh - h) / 2);
    style = { left, top, width: w, height: h };
    startT = `translate(${from.left - left}px, ${from.top + from.height - (top + h)}px) scale(${from.width / w}, ${from.height / h})`;
    // 圆角补偿：静默态压扁后要正好渲染出按钮的 12px 圆角；展开态与外层框架大卡（r-lg）一致
    style.borderRadius = open
      ? "var(--r-lg)"
      : `${(12 / (from.width / w)).toFixed(2)}px / ${(12 / (from.height / h)).toFixed(2)}px`;
  }

  return (
    <div className={"ov-mask set-mask" + (open ? " open" : "") + (closing ? " closing" : "")} onClick={beginClose}>
      <div
        ref={cardRef}
        className={"ov-card set-card" + (open ? " open" : "")}
        style={{ ...style, transform: open ? "none" : startT, transformOrigin: "left bottom" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 静默态镜像层：与齿轮按钮外观一致，实现按钮原地长大的无感顶替 */}
        <span className="ov-ghost" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M8 1.6v1.9M8 12.5v1.9M1.6 8h1.9M12.5 8h1.9M3.5 3.5l1.35 1.35M11.15 11.15l1.35 1.35M12.5 3.5l-1.35 1.35M4.85 11.15 3.5 12.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </span>

        <header className="sheet-head">
          <span>设置</span>
          <button className="x" onClick={beginClose}>✕</button>
        </header>

        {!cfg ? (
          <div className="empty">读取中…</div>
        ) : (
          <div className="sheet-body set-split">
            {/* 分栏式设置：左侧分类导航 + 右侧内容页 */}
            <nav className="set-nav">
              {[
                ["appearance", "外观"],
                ["engine", "扩展"],
                ["providers", "供应商"],
                ["models", "模型"],
                ["usage", "用量"],
                ["data", "数据"],
                ["privacy", "权限"],
                ["knowledge", "知识"],
                ["about", "关于"],
              ].map(([id, label]) => (
                <button key={id} className={"set-nav-item" + (sec === id ? " on" : "")} onClick={() => setSec(id)}>
                  {label}
                </button>
              ))}
            </nav>
            <div className="set-page">
            {sec === "appearance" && (
            <section>
              <h4>外观</h4>
              <label className="row">
                <span>主题</span>
                <MenuSelect
                  value={cfg.theme || "system"}
                  options={[
                    { value: "light", label: "浅色" },
                    { value: "dark", label: "深色" },
                    { value: "system", label: "跟随系统" },
                  ]}
                  onChange={(v) => {
                    applyTheme(v);
                    save("theme", v);
                  }}
                />
              </label>
            </section>
            )}

            {sec === "engine" && (
            <>
            <section>
              {/* 引擎选择器 / claw 就绪状态 / 模块状态列表已移除（2026-11-08）
                  原因：claw 是早期 Rust 引擎，包里根本没有 claw.exe；
                  真正跑的是 inproc（DSH 引擎），这些条目只会误导。
                  下面只保留真正有效的两块：MCP 服务器 + 插件。 */}
              <h4>MCP 服务器</h4>
              <textarea
                className="prompt-area"
                style={{ minHeight: 84, fontFamily: "Consolas, monospace", fontSize: 12 }}
                value={mcpRaw}
                onChange={(e) => setMcpRaw(e.target.value)}
                placeholder={'[{"name":"filesystem","command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","."]}]'}
              />
              <div className="row">
                <button className="send tiny" onClick={async () => {
                  const r = await ask("saveMcp", { raw: mcpRaw });
                  if (!r?.data?.ok) { setMcpMsg(r?.data?.error || "保存失败"); return; }
                  const p = await ask("mcp");
                  if (p?.data) { setMcpProbe(p.data.probe || []); setMcpRaw(p.data.raw || mcpRaw); }
                  const m = await ask("modules");
                  if (m?.data) setMods(m.data);
                  setMcpMsg("已保存");
                  setTimeout(() => setMcpMsg(""), 2000);
                }}>
                  保存 MCP
                </button>
                <span className="hint" style={{ flex: 1 }}>{mcpMsg || "格式：数组，每项 {name, command, args}"}</span>
              </div>
              <div className="memo-list">
                {mcpProbe.map((s) => (
                  <div key={s.name + s.command}>
                    <div className="memo">
                      <span className={"mod-dot" + (s.found ? " on" : "")} />
                      <span style={{ flex: 1 }}>{s.name || "(未命名)"} → {s.command}</span>
                      <button className="send ghost tiny" onClick={async () => {
                        setMcpMsg("握手中…");
                        const r = await ask("mcpTools", { name: s.name });
                        if (r?.data?.ok) {
                          setMcpTools((prev) => ({ ...prev, [s.name]: r.data.tools || [] }));
                          setMcpMsg(`${s.name}: ${r.data.count} 个工具`);
                        } else {
                          setMcpMsg(r?.data?.error || "握手失败");
                        }
                        setTimeout(() => setMcpMsg(""), 3000);
                      }}>
                        列出工具
                      </button>
                    </div>
                    {(mcpTools[s.name] || []).length ? (
                      <div className="memo-list" style={{ marginLeft: 16 }}>
                        {mcpTools[s.name].map((t) => (
                          <div className="memo" key={t.name}>
                            <span style={{ flex: 1 }}>{t.name}</span>
                            <span className="hint">{(t.description || "").slice(0, 40)}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
                {!mcpProbe.length && <p className="hint">还没有配置 MCP 服务器</p>}
              </div>
            </section>


            <section>
              <h4>插件</h4>
              <div className="row">
                <button className="send ghost tiny" onClick={async () => {
                  const r = await ask("plugins");
                  if (r?.data) setPlugs(r.data);
                  flash("已重新扫描");
                }}>
                  重新扫描
                </button>
                <span className="hint" style={{ flex: 1 }}>
                  放插件到这个目录：{plugs?.dir || "data\\plugins"}
                </span>
              </div>
              <div className="memo-list">
                {(plugs?.items || []).map((p) => (
                  <div className="memo" key={p.path}>
                    <span style={{ flex: 1 }}>
                      {p.name} {p.version ? "v" + p.version : ""} · {p.tools} 个工具
                    </span>
                    <span className="hint">{p.valid ? "manifest 正常" : "manifest 解析失败"}</span>
                  </div>
                ))}
                {plugs && !(plugs.items || []).length && (
                  <p className="hint">
                    还没有插件。新建 <code>data\plugins\我的插件\.claw-plugin\plugin.json</code>，
                    里面写 {"{"}"name":"我的插件","version":"1.0.0","tools":[]{"}"} 再点「重新扫描」。
                  </p>
                )}
              </div>
            </section>


            <section>
              <h4>引擎诊断</h4>
              <div className="row">
                <button className="send ghost tiny" onClick={async () => {
                  const r = await ask("clawStatus");
                  setClawOut(r?.data?.output || "（没有输出）");
                }}>
                  查看引擎状态
                </button>
                <span className="hint" style={{ flex: 1 }}>
                  引擎即本应用的底层（claw）：模型、权限、工作区、沙箱
                </span>
              </div>
              {clawOut ? <pre className="claw-out" style={{ maxHeight: 180 }}>{clawOut}</pre> : null}
              <div className="row">
                <button className="send ghost tiny" onClick={runDoctor}>跑 claw doctor</button>
                <span className="hint" style={{ flex: 1 }}>auth / config / MCP / 沙箱 诊断</span>
              </div>
              {doctorOut ? <pre className="claw-out" style={{ maxHeight: 220 }}>{doctorOut}</pre> : null}
            </section>
            </>
            )}

            {sec === "providers" && (
            <section>
              <h4>供应商与模型</h4>
              <p className="hint">按接入地址聚合。点「测连通」打一次最小请求；点「查余额」只在厂商有公开接口时才返回。</p>
              <div className="memo-list">
                {(provList || []).map((p) => (
                  <div className="memo" key={p.baseUrl} style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <b style={{ flex: 1 }}>{p.label}</b>
                      <span className="hint">{p.agents} 个 AI · {p.hasKey ? "已配 Key" : "缺 Key"}</span>
                    </div>
                    <div className="hint" style={{ wordBreak: "break-all" }}>{p.baseUrl}</div>
                    <div className="hint">{(p.models || []).map((m) => `${m.name}(${m.model || "默认"})`).join("、")}</div>
                    <div className="row">
                      <button
                        className="send ghost tiny"
                        onClick={async () => {
                          const r = await ask("providerBalance", { baseUrl: p.baseUrl });
                          const d = r?.data || {};
                          setBalMap((m) => ({ ...m, [p.baseUrl]: d.ok ? `余额 ${d.balance} ${d.currency || ""}` : d.note || "查不到" }));
                        }}
                      >
                        查余额
                      </button>
                      <span className="hint" style={{ flex: 1 }}>{balMap[p.baseUrl] || ""}</span>
                    </div>
                  </div>
                ))}
                {!(provList || []).length && <p className="hint">还没有配置任何 AI</p>}
              </div>
            </section>
            )}

            {sec === "models" && (
              /* 模型：把原来「编辑 AI」那个面板搬进设置里（2026-11-07）
                 以前它是个独立弹层，用户点侧栏的「编辑」才看到；
                 现在设置里有独立一页，改完直接保存。 */
              <div className="set-embed">
                <AgentPanel onClose={() => {}} embedded />
              </div>
            )}

            {sec === "usage" && (
            <section>
              <h4>Token 用量与成本</h4>
              <div className="row">
                <button
                  className="send tiny"
                  onClick={async () => {
                    const r = await ask("usageReport");
                    setUsage(r?.data || null);
                  }}
                >
                  刷新
                </button>
                <span className="hint" style={{ flex: 1 }}>数据来自 token_usage（按 会话·成员·天 记录）</span>
              </div>
              {usage ? (
                <div className="memo-list">
                  <div className="memo"><span style={{ flex: 1 }}>今天</span><span className="hint">入 {usage.today?.tin || 0} · 出 {usage.today?.tout || 0} · {usage.today?.req || 0} 次</span></div>
                  <div className="memo"><span style={{ flex: 1 }}>最近 7 天</span><span className="hint">入 {usage.week?.tin || 0} · 出 {usage.week?.tout || 0} · {usage.week?.req || 0} 次</span></div>
                  <div className="memo"><span style={{ flex: 1 }}>累计</span><span className="hint">入 {usage.total?.tin || 0} · 出 {usage.total?.tout || 0} · {usage.total?.req || 0} 次</span></div>
                  {(usage.byAgent || []).map((a) => (
                    <div className="memo" key={"a" + a.agent}>
                      <span style={{ flex: 1 }}>{a.agent}</span>
                      <span className="hint">入 {a.tin} · 出 {a.tout} · {a.req} 次</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="hint">点「刷新」加载用量</p>
              )}
            </section>
            )}


            {sec === "data" && (
            <section>
              <h4>数据备份</h4>
              <div className="row">
                <button className="send tiny" onClick={doBackup}>立即备份</button>
                <span className="hint" style={{ flex: 1 }}>把 data 目录打成 zip（会话/身份卡/知识库/设置）</span>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <button
                  className="send ghost tiny"
                  onClick={async () => {
                    const r = await ask("exportDiagnostics");
                    setDataMsg(r?.data?.ok ? "诊断包已导出：" + r.data.path : r?.data?.error || "导出失败");
                  }}
                >
                  导出诊断包
                </button>
                <span className="hint" style={{ flex: 1 }}>日志 + 脱敏配置 + 版本，出错时发给我</span>
              </div>
              {dataMsg ? <p className="hint">{dataMsg}</p> : null}
              <div className="memo-list">
                {backs.slice(0, 8).map((b) => (
                  <div className="memo" key={b.name}>
                    <span style={{ flex: 1 }}>{b.name}</span>
                    <span className="hint" style={{ marginRight: 8 }}>{b.time}</span>
                    <button
                      className="send ghost tiny"
                      onClick={async () => {
                        if (!window.confirm("恢复会用这个备份覆盖当前数据，且会先自动存一份当前状态。继续？")) return;
                        const r = await ask("backupRestore", { name: b.name });
                        setDataMsg(r?.data?.ok ? "已恢复，请重启应用" : r?.data?.error || "恢复失败");
                      }}
                    >
                      恢复
                    </button>
                  </div>
                ))}
                {!backs.length && <p className="hint">还没有备份</p>}
              </div>
            </section>
            )}

            {sec === "privacy" && (
            <section>
              <h4>当前会话权限</h4>
              <label className="row">
                <span>权限模式</span>
                <select value={perm} onChange={(e) => setPermission(e.target.value)}>
                  <option value="read-only">只读（不许写文件、不许跑命令）</option>
                  <option value="workspace-write">工作区可写（推荐）</option>
                  <option value="danger-full-access">完全权限（不弹批准，谨慎）</option>
                </select>
              </label>
              <p className="hint">
                这个模式会作为 --permission-mode 交给引擎；只读模式下只开放 read_file / glob_search / grep_search。
              </p>
            </section>
            )}

            {sec === "knowledge" && (
            <>
            <section>
              <h4>长期记忆（{memList.length}）</h4>
              <div className="row">
                <input
                  type="text"
                  placeholder="手动记一条，例如：本项目后端用 .NET 8"
                  value={memText}
                  onChange={(e) => setMemText(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && addMemory()}
                />
                <button className="send ghost tiny" onClick={addMemory}>记下</button>
                <button className="send ghost tiny" onClick={clearMemories}>清空</button>
              </div>
              <div className="memo-list">
                {memList.slice(0, 20).map((m, i) => (
                  <div className="memo" key={i}>{m.content}</div>
                ))}
                {!memList.length && <p className="hint">还没有记忆（对话后会自动抽取，也可以手动记）</p>}
              </div>
            </section>

            {/* 身份卡知识库已下线（2026-11-09 去身份卡）：角色用「项目技能 + 负责人派活」，
               知识库功能合并到下面的「知识库」节。保留代码块，需要时放开即可。 */}
            {false ? (
            <section>
              <h4>身份卡知识库</h4>
              <label className="row">
                <span>身份卡</span>
                <select value={kbCard} onChange={(e) => loadKb(e.target.value)}>
                  <option value="">（选择一张卡）</option>
                  {(cfg.identity_cards || []).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
              {kbCard ? (
                <>
                  <div className="row">
                    <input
                      type="text"
                      placeholder="文档名（可选）"
                      value={kbName}
                      onChange={(e) => setKbName(e.target.value)}
                    />
                    <button className="send ghost tiny" onClick={clearKb}>清空这张卡</button>
                  </div>
                  <textarea
                    className="prompt-area"
                    style={{ minHeight: 70 }}
                    placeholder="把文档内容粘进来，点「入库」→ 分块 + 向量化，之后提问会检索到这里"
                    value={kbText}
                    onChange={(e) => setKbText(e.target.value)}
                  />
                  <div className="row">
                    <button className="send tiny" onClick={ingestKb}>入库</button>
                    <span className="hint">已有 {kbDocs.length} 份文档</span>
                  </div>
                  <div className="memo-list">
                    {kbDocs.map((d) => (
                      <div className="memo" key={d.id}>
                        <span style={{ flex: 1 }}>{d.name} · {d.chunks} 段</span>
                        <button className="send ghost tiny" onClick={() => delKb(d.id)}>删除</button>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="hint">先选一张身份卡，再往它的知识库里放文档</p>
              )}
            </section>
            ) : null}

            <section>
              <h4>知识库（他的 claw-rag-service）</h4>
              <label className="row">
                <span>启用检索</span>
                <input
                  type="checkbox"
                  checked={cfg.rag_enabled === "1" || cfg.rag_enabled === true}
                  onChange={(e) => save("rag_enabled", e.target.checked ? "1" : "0")}
                />
              </label>
              <label className="row">
                <span>检索条数 top-K</span>
                <input
                  type="number"
                  min="1"
                  max="20"
                  value={cfg.rag_topk}
                  onChange={(e) => save("rag_topk", e.target.value)}
                />
              </label>
              <label className="row">
                <span>Embedding 模型</span>
                <input
                  type="text"
                  value={cfg.embedding_model || ""}
                  onChange={(e) => save("embedding_model", e.target.value)}
                />
              </label>
              <p className="hint">
                向量化需要支持 /v1/embeddings 的供应商（DeepSeek 不支持，实测 404；Qwen 的 text-embedding-v3 可用）。
              </p>
              <div className="row">
                <button className="send tiny" onClick={doIngest} disabled={busy === "ingest"}>
                  {busy === "ingest" ? "索引中…" : "重建当前工作区索引"}
                </button>
                <button className="send ghost tiny" onClick={() => ask("ragStats").then((r) => setRag(r?.data?.stats || ""))}>
                  刷新统计
                </button>
              </div>
              {rag ? <pre className="claw-out" style={{ maxHeight: 120 }}>{rag}</pre> : null}
              <div className="row">
                <input
                  type="text"
                  placeholder="试检索：输入一句话"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && doQuery()}
                />
                <button className="send ghost tiny" onClick={doQuery} disabled={busy === "query"}>检索</button>
              </div>
              {hits ? (
                hits.length === 0 ? (
                  <p className="hint">没有命中（先重建索引，或换个说法）</p>
                ) : (
                  <div className="hits">
                    {hits.map((h, i) => (
                      <div className="hit" key={i}>
                        <div className="hit-head">
                          <span className="hit-path" title={h.path}>{h.path}</span>
                          {h.score != null ? <span className="hit-score">{Number(h.score).toFixed(3)}</span> : null}
                        </div>
                        <div className="hit-text">{(h.snippet || "").slice(0, 240)}</div>
                      </div>
                    ))}
                  </div>
                )
              ) : null}
            </section>
            </>
            )}

            {sec === "about" && (
            <>

            <section>
              <h4>授权</h4>
              <div className={"lic-state " + (!lic ? "" : lic.valid ? "good" : lic.isTrial ? "warn" : "bad")}>
                <div className="lic-title">
                  {!lic ? "读取中…" : lic.valid
                    ? `已授权：${lic.customer}（${lic.edition}）`
                    : lic.isTrial
                    ? `试用中：还剩 ${lic.trialDaysLeft} 天（共 ${lic.trialTotal} 天）`
                    : lic.error ? "授权校验失败：" + lic.error : "试用已结束"}
                </div>
                <div className="lic-sub">
                  {!lic ? "" : lic.valid
                    ? (lic.expires ? `有效期至 ${lic.expires}` : "有效期：永久")
                    : lic.isTrial ? "试用期内功能完整；到期后需要导入授权文件。" : "把机器码发给卖家，拿到 .lic 后导入。"}
                </div>
              </div>
              <div className="row">
                <code className="machine">{lic?.machine || ""}</code>
                <button className="send ghost tiny" onClick={copyMachine}>复制</button>
              </div>
              <textarea
                className="prompt-area"
                style={{ minHeight: 70 }}
                placeholder="把 .lic / .json 授权文件内容整段粘贴到这里"
                value={licText}
                onChange={(e) => setLicText(e.target.value)}
              />
              <div className="row">
                <span className="hint" style={{ flex: 1 }}>买授权时把机器码发给卖家</span>
                <button className="send tiny" onClick={importLicense}>导入授权</button>
              </div>
            </section>

            <section>
              <h4>关于</h4>
              <div className="row">
                <span className="hint" style={{ flex: 1 }}>
                  Agent Teams · React 界面 · claw 引擎 · 无 WPF
                </span>
                <button
                  className="send ghost tiny"
                  onClick={() => reveal(document.body.dataset.dataDir || "")}
                  disabled
                >
                  数据目录
                </button>
              </div>
            </section>
            </>
            )}

            {msg ? <div className="toast">{msg}</div> : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
function TeamPanel({ onClose, workspaces, teams, onOpenTeam, onCreated }) {
  // ★ 团队页自己取全量分组（2026-11-08）
  //   以前用的是侧栏传进来的 teams，那份列表已经按"显示位置"过滤过，
  //   绑在当前工作区下的实例拿不到 → 团队页少一条子团队。
  const [ownTeams, setOwnTeams] = React.useState(null);
  // ★ 抽成函数：创建团队后要能**立刻**重新拉一次（2026-11-09）
  //   以前只在挂载时拉一次，所以"创建完列表不出现，退出再进来才有"。
  const loadTeams = React.useCallback(async () => {
    try {
      const r = await ask("groups");
      // 后端可能返回 { items } 也可能直接是数组，两种都接住
      const arr = r?.data?.items || (Array.isArray(r?.data) ? r.data : []);
      setOwnTeams(arr.filter((g) => g.kind === "work"));
    } catch {
      /* 拉不到就用外部传的 */
    }
  }, []);
  React.useEffect(() => { loadTeams(); }, [loadTeams]);
  const [expanded, setExpanded] = useState({});
  const [creating, setCreating] = useState(false);
  const [wsPick, setWsPick] = useState(workspaces?.[0]?.path || "");
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState("👥");
  const [prompt, setPrompt] = useState("");
  const [agents, setAgents] = useState([]);
  const [agentAvatar, setAgentAvatar] = useState({});
  const [picked, setPicked] = useState({});     // agentId -> true（只记"选没选"）
  const [tags, setTags] = useState({});         // agentId -> 标签（后端="角色"，派活用）
  // ★ 去身份卡（2026-11-09）：成员只记录"选了谁"；负责人/技能在左侧选
  const [skill, setSkill] = useState("");       // 项目技能（单选，只给负责人）
  const [skills, setSkills] = useState([]);     // 技能库清单
  const [hostId, setHostId] = useState("");     // 负责人（可留空=第一个成员）
  const [testerId, setTesterId] = useState(""); // 测试员（可空=跳过固定测试关卡）
  const [chooseFor, setChooseFor] = useState(null); // 展开/收起（现在没用，保留占位）
  const [msg, setMsg] = useState("");
  const [btnEnter, setBtnEnter] = useState(false); // 取消后按钮淡入
  const [cardOpen, setCardOpen] = useState(false);  // FLIP：静默态 → 展开态
  const [closing, setClosing] = useState(false);    // 缩回中
  const btnRef = useRef(null);      // 「＋ 新增团队」按钮
  const cardRef = useRef(null);     // 展开后的悬浮卡片
  const [btnRect, setBtnRect] = useState(null);     // 占位元素（按钮外形）的矩形
  const [slotReady, setSlotReady] = useState(false); // 面板入场动画结束后再显示按钮

  // 加载 AI 成员与技能（2026-11-09 去身份卡：不再拉 identityCards）
  useEffect(() => {
    if (!creating) return;
    (async () => {
      const [a, sk] = await Promise.all([ask("agents"), ask("skillList")]);
      const list = (a?.data?.items || a?.data || []).map((x) => ({ id: x.id, name: x.name, avatar: x.avatar }));
      setAgents(list);
      setAgentAvatar(Object.fromEntries(list.map((x) => [x.id, x.avatar || ""])));
      setSkills((sk?.data?.items || []).slice());
    })();
  }, [creating]);

  // 点击按钮：记录起点 → 渲染卡片
  // 量占位元素的矩形：常驻元素收起时就是长在这里、这么大
  // 占位位置会随面板入场、列表变化而变，所以多次重测（含展开/收起切换后）
  const measureSlot = useCallback(() => {
    const r = btnRef.current?.getBoundingClientRect?.();
    if (!r || !r.width) return;
    if (creating) return;   // 卡片展开期间冻结，避免重测把卡片拽走
    setBtnRect((prev) => {
      if (prev && Math.abs(prev.left - r.left) < 0.5 && Math.abs(prev.top - r.top) < 0.5
          && Math.abs(prev.width - r.width) < 0.5 && Math.abs(prev.height - r.height) < 0.5) {
        return prev;   // 没变就不触发渲染
      }
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
  }, []);

  useLayoutEffect(() => {
    // 面板自身有入场动画，占位位置在动 —— 逐帧跟到位，按钮才不会滞后跳一下
    let raf = 0;
    const stopAt = performance.now() + 800;
    const tick = () => {
      measureSlot();
      if (performance.now() < stopAt) raf = requestAnimationFrame(tick);
    };
    tick();
    const t1 = setTimeout(measureSlot, 400);
    const t2 = setTimeout(measureSlot, 900);
    window.addEventListener("resize", measureSlot);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t1); clearTimeout(t2);
      window.removeEventListener("resize", measureSlot);
    };
  }, [measureSlot, creating, (ownTeams || ownTeams || teams || []).length]);

  const startCreate = () => {
    // 面板此时已经稳定，直接量按钮真实位置作为动画起点（不用跨帧跟随，天然不跳）
    const r = btnRef.current?.getBoundingClientRect?.();
    if (r) setBtnRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    setCreating(true);
  };

  // 卡片挂载后：从按钮位置/尺寸平滑长成卡片
  // 展开：先以「压缩到按钮」的静默态挂载，两帧后切到展开态，交给 CSS transition 平滑过渡
  useEffect(() => {
    if (!creating) return;
    // 与设置面板一致：先强制提交「压缩到按钮」的静默态，否则浏览器会把
    // 静默态与展开态合并成一帧，transition 直接没有起点（表现为瞬间出现）
    if (cardRef.current) void cardRef.current.offsetWidth;
    let r2 = 0;
    const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => setCardOpen(true)); });
    return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); };
  }, [creating]);

  // 展开：挂载后一帧再置 open，让 CSS transition 从「压缩到按钮」的静默态开始
  useEffect(() => {
    if (!creating) { setCardOpen(false); return; }   // 关闭时复位，保证下次从按钮尺寸起步
    const t = setTimeout(() => setCardOpen(true), 20);
    return () => clearTimeout(t);
  }, [creating]);

  // 收起：先反向过渡回按钮尺寸，过渡结束再卸载（按钮本来就在流里，卸载瞬间正好接上）
  const closeMorph = () => {
    setClosing(true);
    setCardOpen(false);      // 让 .open 撤掉，尺寸/位置过渡反向
    setTimeout(() => {
      setCreating(false);
      setClosing(false);
    }, 420);
  };

  const create = async () => {
    if (!name.trim()) { setMsg("先给团队起个名字"); return; }
    // 成员 = 选中的人 + 各自标签（后端存到 group_agents.role，派活/测试关卡都用它）
    const members = Object.keys(picked).map((agentId) => ({
      agentId,
      tag: String(tags[agentId] || "").trim(),
    }));
    if (!members.length) { setMsg("至少选择一个 AI"); return; }
    const r = await ask("createTeam", {
      name: name.trim(),
      avatar: avatar.trim() || "👥",
      prompt: prompt.trim(),
      members,
      hostAgentId: hostId || "",
      testerAgentId: testerId || "",
      projectSkill: skill || "",
    });
    if (r?.data?.ok) {
      onCreated?.();
      await loadTeams();
      setMsg("团队「" + name.trim() + "」已创建");
      setName(""); setAvatar("👥"); setPrompt(""); setPicked({}); setChooseFor(null);
      setTags({}); setSkill(""); setHostId(""); setTesterId("");
      closeMorph();
      setTimeout(() => setMsg(""), 2400);
    } else setMsg(r?.error || r?.data?.error || "创建失败");
  };

  // 尺寸动画：卡片矩形 ↔ 按钮矩形（直接动 left/top/width/height，不用 scale）
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const cw = Math.min(620, vw * 0.86);
  const ch = Math.min(400, vh * 0.8);
  const cardRect = {
    left: Math.max(12, (vw - cw) / 2),
    top: Math.max(12, (vh - ch) / 2),
    width: cw,
    height: ch,
    borderRadius: 14,
  };
  const slotRect = btnRect || cardRect;
  const shrink = closing || !cardOpen;
  const geo = {
    position: "fixed",
    boxSizing: "border-box",
    margin: 0,
    padding: shrink ? 0 : "16px 18px",
    left: shrink ? slotRect.left : cardRect.left,
    top: shrink ? slotRect.top : cardRect.top,
    width: shrink ? slotRect.width : cardRect.width,
    height: shrink ? slotRect.height : cardRect.height,
    borderRadius: shrink ? 12 : 14,
    transition:
      "left 420ms cubic-bezier(.33,0,.2,1), top 420ms cubic-bezier(.33,0,.2,1), " +
      "width 420ms cubic-bezier(.33,0,.2,1), height 420ms cubic-bezier(.33,0,.2,1), " +
      "border-radius 420ms ease, background-color 200ms ease, box-shadow 200ms ease",
    overflow: "hidden",
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet wide" style={{ height: "min(760px, 90vh)" }} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>团队（{(ownTeams || ownTeams || teams || []).length}）</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          <>
            <section>
              <h4>已创建的团队</h4>
              {(() => {
                const list = ownTeams || teams || [];
                // 壳子 = 没有 workspace 且没有 templateId；是否"像团队"由身份卡决定
                // （这里过滤壳子，但**不要**过滤子团队 —— 子团队可能没有身份卡，
                //   过滤掉就会导致壳子下面少一条工作区）
                // 主团队 = 不是别人的实例
                // 以前的过滤把"已绑工作区、又不是克隆"的团队直接藏了 ——
                // 于是「团队（3）」下面只显示 1 个（2026-11-08 修复）
                // 壳子必须是"像团队"的：有成员 + 有身份卡 + 没绑工作区 + 不是克隆
                // ——空工作区(0/0)、没发卡的群聊、克隆实例都不算壳子
                // 壳子 = 没绑工作区 + 不是克隆实例 + 有成员
                // （不再要求"有身份卡"：刚建好还没发卡的团队也要能出现在这里）
                // 判定（写死，别再凭感觉加条件）：
                //   团队 = 有成员 + 不是克隆实例（2026-11-09 去身份卡后不再要求 identity）
                //   同名只留一条，优先留"没绑工作区"的那条（壳子）
                //   空工作区(成员0)、克隆实例都不算
                const hasKid = (g) =>
                  list.some(
                    (x) =>
                      x.id !== g.id &&
                      String(x.ws || "").trim() !== "" &&
                      String(x.name || "").trim() === String(g.name || "").trim(),
                  );
                const byName = new Map();
                for (const g of list) {
                  if (String(g.templateId || "").trim()) continue;
                  if ((g.members || 0) <= 0) continue;
                  // ★ 这里以前还有一条 `hasIdentity || identityCount>0 || hasKid`
                  //   身份卡已经废弃（2026-11-09 改标签→去标签），
                  //   新建的团队 identityCount=0、也没有子团队 → 被这条条件整条过滤掉，
                  //   表现就是"创建成功但列表里看不到"。现在只看"有没有成员"。
                  void hasKid;
                  const key = String(g.name || "").trim() || g.id;
                  const prev = byName.get(key);
                  // 优先保留没有 workspace 的那条（壳子）
                  if (!prev || (String(prev.ws || "").trim() && !String(g.ws || "").trim())) {
                    byName.set(key, g);
                  }
                }
                const shells = [...byName.values()];
                // 子团队 = 已经绑到工作区的克隆实例；未绑定的孤儿克隆不算（否则会出现一堆同名空子团队）
    // 子团队 = 克隆实例（templateId 指回壳子）
    // ⚠ 但历史数据里有些"直接绑定"的团队没有 templateId（早期 bindTeam 留下的），
    //   它们同样是某个团队绑到某个工作区的实例 → 按**同名 + 有工作区**兜底认回来，
    //   否则壳子下面永远显示"还没有子团队"（2026-11-08 修复）
    const kidsOf = (shell) =>
      list.filter((x) => {
        if (x.id === shell.id) return false;
        if (String(x.ws || "").trim() === "") return false;
        if (String(x.templateId || "").trim()) return x.templateId === shell.id;
        return String(x.name || "").trim() === String(shell.name || "").trim();
      });
                if (!shells.length) return <p className="hint">还没有团队 —— 点下面的「＋ 新增团队」</p>;
                return (
                  <div className="team-grid">
                    {shells.map((g) => {
                      const kids = kidsOf(g);
                      const open = !!expanded[g.id];
                      return (
                        <div className={"ws-card team-shell" + (open ? " open" : "")} key={g.id}>
                          <button
                            className="ws-card-head"
                            onClick={() => setExpanded((m) => ({ ...m, [g.id]: !m[g.id] }))}
                            title="主团队：点开管理子团队与负责人"
                          >
                            <svg
                              className={"ws-caret" + (open ? " open" : "")}
                              width="10"
                              height="10"
                              viewBox="0 0 10 10"
                              aria-hidden="true"
                            >
                              <path
                                d="M3 1.5 6.5 5 3 8.5"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.5"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                            <GroupAvatar members={g.avatars || []} size={20} />
                            <span className="ws-card-name" title={g.name}>{g.name}</span>
                            <span className="team-mini" title={`${g.members || 0} 人 · ${kids.length} 个子团队`}>
                              {g.members || 0}/{kids.length}
                            </span>
                            <span
                              className="sh-inline"
                              onClick={(e) => e.stopPropagation()}
                              title="这个团队的负责人（会继承给所有子团队）"
                            >
                              <span className="sh-label">负责人</span>
                              <select
                                className="sh-select"
                                value={g.host || ""}
                                onClick={(e) => e.stopPropagation()}
                                onChange={async (e) => {
                                  e.stopPropagation();
                                  const want = e.target.value;
                                  const r = await ask("saveTeam", { groupId: g.id, host: want });
                                  if (r?.error || (r?.data && r.data.ok === false)) {
                                    setMsg("保存负责人失败：" + String(r?.error || r?.data?.error || "未知原因"));
                                  } else {
                                    setMsg("负责人已更新");
                                    setTimeout(() => setMsg(""), 2000);
                                  }
                                  // ★ 必须重拉自己这份列表（2026-11-09）
                                  //   以前只调 onCreated()（父组件的 pull），
                                  //   TeamPanel 里的 ownTeams 还是旧快照 → 下拉框看起来"选了没反应"。
                                  await loadTeams();
                                  onCreated?.();
                                }}
                              >
                                <option value="">自动</option>
                                {(g.memberList || []).map((m) => (
                                  <option key={m.id} value={m.id}>{m.name}</option>
                                ))}
                              </select>
                            </span>
                          </button>

                          {/* ★ 删除团队（2026-11-09）
                              以前团队卡片上**没有删除入口**，只能在「选择群聊/团队」里删，
                              用户找不到就以为"不能删团队"。这里补一个，悬停显形。 */}
                          <button
                            className="team-del"
                            title="彻底删除这个团队（含对话、工单、记忆）"
                            onClick={async (e) => {
                              e.stopPropagation();
                              const okDel = await appConfirm(
                                `彻底删除团队「${g.name}」？\n\n它的对话、工单、记忆都会被清空，无法恢复。`,
                              );
                              if (!okDel) return;
                              const r = await ask("deleteGroup", { groupId: g.id });
                              if (r?.error || (r?.data && r.data.ok === false)) {
                                setMsg("删除失败：" + String(r?.error || r?.data?.error || "未知原因"));
                                return;
                              }
                              setMsg("已删除团队「" + g.name + "」");
                              await loadTeams();
                              onCreated?.();
                              setTimeout(() => setMsg(""), 2400);
                            }}
                          >
                            ✕
                          </button>

                          <div className="ws-card-kids">
                            <div className="ws-card-clip">
                              <div className="ws-card-inner">
                                {kids.length ? (
                                  kids.map((k) => (
                                    <div className="side-item team-item kid-row" key={k.id}>
                                      <GroupAvatar members={k.avatars || []} size={24} />
                                      <span className="side-name">{k.name}</span>
                                      <span className="side-tag ok" title={k.ws}>
                                        {(k.ws || "").split("\\").pop() || "工作区"}
                                      </span>
                                    </div>
                                  ))
                                ) : (
                                  <p className="hint kid-empty">
                                    还没有子团队：在工作区里「选择群聊/团队」加入后会出现在这里
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
              </section>
            <div className="nt-add-row">
              <p className="hint">新增团队：选 AI 组队 → 指定负责人与项目技能；不设测试员则跳过功能测试</p>
                {/* 占位：保留按钮布局尺寸；真正的按钮由常驻元素扮演 */}
                {!creating ? (
                  <button ref={btnRef} className="ws-pick new-team-btn" onClick={startCreate}>＋ 新增团队</button>
                ) : null}
            </div>
          </>

          {creating ? createPortal((
            <div
              className={"nt-mask" + (creating ? " open" : "")}
              onClick={(e) => {
                e.stopPropagation();   // 关键：portal 的事件会沿 React 树冒泡，不拦住会把整个面板一起关掉
                if (creating) closeMorph();
              }}
            >
            <div
              className={"new-team-card" + (creating ? " open" : "") + (closing ? " closing" : "")}
              ref={cardRef}
              style={geo}
              onClick={(e) => { e.stopPropagation(); if (!creating) startCreate(); }}
            >
              {/* 静默态镜像层：缩到按钮大小时显示的是按钮外观，而不是被压扁的表单 */}
              <span className="nt-ghost" aria-hidden="true">＋ 新增团队</span>
              <div className={"nt-body" + (creating ? " on" : "")}>
              <div className="team-split">
                <div className="ts-left">
                  <div className="row">
                    <span>头像</span>
                    <input type="text" value={avatar} maxLength={4} style={{ width: 64 }} onChange={(e) => setAvatar(e.target.value)} />
                  </div>
                  <label className="row">
                    <span>名称</span>
                    <input type="text" value={name} placeholder="例如：前端攻坚组" onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label className="row">
                    <span>用途</span>
                    <input type="text" value={prompt} placeholder="这个团队用来做什么 + 成员必须遵守的规矩（会发给每个成员）" onChange={(e) => setPrompt(e.target.value)} />
                  </label>
                  {/* 项目技能：单选，只发给负责人（它据此定规范、写契约） */}
                  <label className="row">
                    <span>项目技能</span>
                    <select className="sh-select" value={skill} onChange={(e) => setSkill(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
                      <option value="">不指定</option>
                      {skills.map((s) => (
                        <option key={s.name} value={s.name}>{s.name}{s.desc ? ` · ${s.desc}` : ""}</option>
                      ))}
                    </select>
                  </label>
                  {/* 负责人：从已勾选的成员里挑 */}
                  <label className="row">
                    <span>负责人</span>
                    <select className="sh-select" value={hostId} onChange={(e) => setHostId(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
                      <option value="">第一个成员</option>
                      {agents.filter((a) => Object.prototype.hasOwnProperty.call(picked, a.id)).map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </select>
                  </label>
                  {/* 测试员：可选；不指定时跳过固定测试关卡（由负责人派的测试任务承担） */}
                  <label className="row">
                    <span>测试员</span>
                    <select className="sh-select" value={testerId} onChange={(e) => setTesterId(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
                      <option value="">不指定（跳过固定测试）</option>
                      {agents.filter((a) => Object.prototype.hasOwnProperty.call(picked, a.id)).map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="ts-right">
                  <h4>选择 AI 成员（选中后可填标签；负责人与测试员在左边指定）</h4>
                  <div className="pick-grid vert">
                {agents.map((a) => {
                  const on = Object.prototype.hasOwnProperty.call(picked, a.id);
                  return (
                    <div className={"pick-card" + (on ? " on has-tag" : "")} key={a.id}>
                      <div className="pick-row">
                        <button
                          className="pick-main"
                          onClick={() => setPicked((p) => {
                            const n = { ...p };
                            if (on) {
                              delete n[a.id];
                              setTags((t) => {
                                const x = { ...t };
                                delete x[a.id];
                                return x;
                              });
                            } else {
                              n[a.id] = true;
                              setTags((t) => ({ ...t, [a.id]: t[a.id] || "" }));
                            }
                            return n;
                          })}
                        >
                          <Avatar name={a.name} src={a.avatar} />
                          <span className="pick-name">{a.name}</span>
                        </button>
                      </div>
                      {on ? (
                        <input
                          className="pick-tag-input"
                          value={tags[a.id] || ""}
                          maxLength={12}
                          placeholder="标签：后端 / 前端 / 测试"
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) =>
                            setTags((t) => ({ ...t, [a.id]: e.target.value }))
                          }
                        />
                      ) : null}
                    </div>
                  );
                })}
                {!agents.length && <p className="hint">还没有 AI</p>}
                  </div>
                </div>
              </div>

              <div className="row">
                <span className="hint">{msg}</span>
                <button className="ws-pick sm" onClick={closeMorph}>取消</button>
                <button className="send" onClick={create}>创建团队</button>
              </div>
              </div>
            </div>
            </div>
          ), document.body) : null}
        </div>
      </div>
    </div>
  );
}

// ── 文件图标：Trae / VS Code Material Icon Theme 风格（覆盖常见文件类型）──
const ICON_STYLE = "trae";   // trae = 线性彩色图标；idea = 字母徽标

// 文件名优先匹配（同一扩展名但含义不同的文件）
const SPECIAL_FILES = {
  "dockerfile": ["docker", "#2496ED"],
  "docker-compose.yml": ["docker", "#2496ED"],
  "docker-compose.yaml": ["docker", "#2496ED"],
  ".dockerignore": ["docker", "#2496ED"],
  ".gitignore": ["git", "#F14E32"],
  ".gitattributes": ["git", "#F14E32"],
  ".gitmodules": ["git", "#F14E32"],
  ".editorconfig": ["config", "#9C4221"],
  ".env": ["config", "#F1E05A"],
  ".env.local": ["config", "#F1E05A"],
  "makefile": ["make", "#6D8086"],
  "cmakelists.txt": ["make", "#6D8086"],
  "license": ["license", "#D4A017"],
  "license.txt": ["license", "#D4A017"],
  "readme": ["md", "#519ABA"],
  "package.json": ["npm", "#CB3837"],
  "package-lock.json": ["npm", "#CB3837"],
  "pnpm-lock.yaml": ["npm", "#CB3837"],
  "yarn.lock": ["npm", "#CB3837"],
  "pom.xml": ["maven", "#C71A36"],
  "build.gradle": ["gradle", "#02303A"],
  "build.gradle.kts": ["gradle", "#02303A"],
  "settings.gradle": ["gradle", "#02303A"],
  "cargo.toml": ["rust", "#DEA584"],
  "cargo.lock": ["rust", "#DEA584"],
  "go.mod": ["go", "#00ADD8"],
  "go.sum": ["go", "#00ADD8"],
  "requirements.txt": ["python", "#3572A5"],
  "pyproject.toml": ["python", "#3572A5"],
  "vite.config.js": ["js", "#F1E05A"],
  "vite.config.ts": ["ts", "#3178C6"],
  "tsconfig.json": ["ts", "#3178C6"],
};

// 扩展名 → [图标种类, 颜色]
const FILE_TYPES = {
  // JVM
  java: ["java", "#E76F00"], jar: ["archive", "#8B949E"], war: ["archive", "#8B949E"],
  kt: ["kotlin", "#A97BFF"], kts: ["kotlin", "#A97BFF"], groovy: ["code", "#4298B8"], scala: ["code", "#DC322F"],
  // 系统/后端
  rs: ["rust", "#DEA584"], go: ["go", "#00ADD8"], py: ["python", "#3572A5"], pyi: ["python", "#3572A5"],
  rb: ["ruby", "#CC342D"], php: ["php", "#777BB4"], cs: ["csharp", "#68217A"],
  c: ["code", "#555555"], h: ["code", "#A074C4"], cpp: ["code", "#F34B7D"], hpp: ["code", "#A074C4"],
  cc: ["code", "#F34B7D"], swift: ["swift", "#F05138"], m: ["code", "#438EFF"], mm: ["code", "#438EFF"],
  dart: ["code", "#00B4AB"], lua: ["code", "#000080"], r: ["code", "#198CE7"], pl: ["code", "#0298C3"],
  // 前端
  ts: ["ts", "#3178C6"], tsx: ["ts", "#3178C6"], mts: ["ts", "#3178C6"], cts: ["ts", "#3178C6"],
  js: ["js", "#E8C547"], jsx: ["js", "#E8C547"], mjs: ["js", "#E8C547"], cjs: ["js", "#E8C547"],
  vue: ["vue", "#41B883"], svelte: ["svelte", "#FF3E00"], astro: ["astro", "#FF5D01"],
  html: ["html", "#E44D26"], htm: ["html", "#E44D26"],
  css: ["css", "#42A5F5"], scss: ["css", "#CD6799"], sass: ["css", "#CD6799"], less: ["css", "#1D365D"], styl: ["css", "#C0C0C0"],
  // 数据/文档
  json: ["json", "#CBCB41"], jsonc: ["json", "#CBCB41"], json5: ["json", "#CBCB41"],
  md: ["md", "#519ABA"], markdown: ["md", "#519ABA"], mdx: ["md", "#519ABA"],
  xml: ["xml", "#E37933"], xsd: ["xml", "#E37933"], xsl: ["xml", "#E37933"],
  yml: ["yaml", "#CB171E"], yaml: ["yaml", "#CB171E"],
  toml: ["config", "#9C4221"], ini: ["config", "#9C4221"], conf: ["config", "#9C4221"],
  cfg: ["config", "#9C4221"], properties: ["config", "#CBCB41"], env: ["config", "#F1E05A"],
  sql: ["sql", "#E38C00"], db: ["sql", "#E38C00"], sqlite: ["sql", "#E38C00"],
  csv: ["csv", "#4CAF50"], tsv: ["csv", "#4CAF50"],
  pdf: ["pdf", "#E04F5F"],
  doc: ["word", "#2B579A"], docx: ["word", "#2B579A"],
  xls: ["excel", "#217346"], xlsx: ["excel", "#217346"], xlsm: ["excel", "#217346"],
  ppt: ["ppt", "#D24726"], pptx: ["ppt", "#D24726"],
  // 脚本 / 构建 / 配置
  sh: ["shell", "#4EAA25"], bash: ["shell", "#4EAA25"], zsh: ["shell", "#4EAA25"],
  ps1: ["shell", "#5391FE"], psm1: ["shell", "#5391FE"], bat: ["shell", "#C1F12E"], cmd: ["shell", "#C1F12E"],
  dockerfile: ["docker", "#2496ED"], gradle: ["gradle", "#02303A"], cmake: ["make", "#6D8086"],
  lock: ["lock", "#8B949E"], gitignore: ["git", "#F14E32"],
  // 资源
  png: ["image", "#A074C4"], jpg: ["image", "#A074C4"], jpeg: ["image", "#A074C4"], gif: ["image", "#A074C4"],
  webp: ["image", "#A074C4"], bmp: ["image", "#A074C4"], ico: ["image", "#A074C4"], tiff: ["image", "#A074C4"],
  svg: ["svg", "#FFB13B"],
  mp4: ["video", "#E04F5F"], mov: ["video", "#E04F5F"], avi: ["video", "#E04F5F"], mkv: ["video", "#E04F5F"],
  mp3: ["audio", "#E04F5F"], wav: ["audio", "#E04F5F"], flac: ["audio", "#E04F5F"],
  ttf: ["font", "#8B949E"], otf: ["font", "#8B949E"], woff: ["font", "#8B949E"], woff2: ["font", "#8B949E"],
  zip: ["archive", "#8B949E"], tar: ["archive", "#8B949E"], gz: ["archive", "#8B949E"],
  rar: ["archive", "#8B949E"], "7z": ["archive", "#8B949E"],
  exe: ["binary", "#8B949E"], dll: ["binary", "#8B949E"], so: ["binary", "#8B949E"], dylib: ["binary", "#8B949E"],
  // 文本
  txt: ["text", "#9AA3AF"], log: ["text", "#8B949E"], out: ["text", "#8B949E"], rst: ["md", "#519ABA"],
};

// 代码类文件按文件名给一个稳定色（Trae 里同名不同色的观感）
const CODE_TINTS = ["#E76F00", "#2FA8A0", "#4CAF50", "#7E57C2", "#D9534F", "#519ABA", "#C77D3A", "#2F6BFF"];
function tintFor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 997;
  return CODE_TINTS[h % CODE_TINTS.length];
}

function fileMeta(name) {
  const raw = String(name || "");
  const lower = raw.toLowerCase();
  if (SPECIAL_FILES[lower]) return { ext: "", kind: SPECIAL_FILES[lower][0], color: SPECIAL_FILES[lower][1] };
  const ext = lower.split(".").pop().toLowerCase();
  const hit = FILE_TYPES[ext];
  if (!hit) return { ext, kind: "text", color: "#8B949E" };
  const [kind, color] = hit;
  const tinted = ["java", "kotlin", "ts", "js", "vue", "python", "go", "rust", "code", "ruby", "php", "swift", "csharp", "svelte", "astro"].includes(kind)
    ? tintFor(raw)
    : color;
  return { ext, kind, color: tinted };
}

/** Trae 风格图标：SVG + Material 配色 */
function FileGlyph({ kind, color = "#8B949E", size = 15 }) {
  const p = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": "true" };
  const stroke = { fill: "none", stroke: color, strokeWidth: 1.3, strokeLinecap: "round", strokeLinejoin: "round" };

  if (kind === "term") {
    // 终端：方框 + >_ （和工具栏里那个图标同族）
    return (
      <svg {...p} {...st}>
        <rect x="1.8" y="3" width="12.4" height="10" rx="2" />
        <path d="M4.4 6.4 6.6 8.2 4.4 10" />
        <path d="M8.2 10.2h3.2" />
      </svg>
    );
  }
  if (kind === "folder") {
    // 2026-11-10：改成「开口文件夹」线性图标（和参考图一致）——
    // 灰色描边是普通文件夹，淡蓝色描边表示正在展开。
    return (
      <svg {...p} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M1.8 12.2V4.4c0-.5.4-.9.9-.9h3.1l1.3 1.5h6.2c.5 0 .9.4.9.9v6.3"
          fill="none"
          stroke={color}
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M1.8 7.1h12.4v5.1c0 .5-.4.9-.9.9H2.7c-.5 0-.9-.4-.9-.9z"
          fill="none"
          stroke={color}
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === "java") {
    return (
      <svg {...p} {...stroke}>
        <path d="M9.6 1.8c1.4 1-.4 1.9-1 2.6" />
        <path d="M4.2 7.6h8.2v3.1a2.8 2.8 0 0 1-2.8 2.8H7a2.8 2.8 0 0 1-2.8-2.8z" />
        <path d="M12.4 8.8h.7a1.4 1.4 0 0 1 0 2.8h-.7" />
      </svg>
    );
  }
  if (kind === "kotlin") {
    return (<svg {...p}><path d="M2 2h12L8 8l6 6H2z" fill={color} /></svg>);
  }
  if (kind === "python") {
    return (
      <svg {...p} {...stroke}>
        <path d="M8 1.8c-2 0-2.6.7-2.6 1.7v1.3h4.4v.8H4.3c-1.4 0-2.4.9-2.4 2.6s.9 2.6 1.9 2.6h1v-1.6c0-1.4 1-2.2 2.4-2.2h2.6c1.2 0 2-.8 2-2V3.5c0-1-1.2-1.7-2.6-1.7z" />
        <circle cx="6.6" cy="3.1" r=".6" fill={color} stroke="none" />
      </svg>
    );
  }
  if (kind === "go") {
    return (
      <svg {...p} {...stroke}>
        <circle cx="5.4" cy="8" r="3" />
        <circle cx="11.4" cy="8" r="2.4" />
      </svg>
    );
  }
  if (kind === "rust") {
    return (
      <svg {...p} {...stroke}>
        <circle cx="8" cy="8" r="5.4" />
        <path d="M6.2 5.4h2.2a1.6 1.6 0 0 1 0 3.2H6.2v-3.2zm0 3.2v2.4m2.2-2.4 1.8 2.4" />
      </svg>
    );
  }
  if (kind === "ruby") {
    return (<svg {...p}><path d="M3 5.4 8 1.8l5 3.6-5 8.8z" fill="none" stroke={color} strokeWidth="1.3" strokeLinejoin="round" /><path d="M3 5.4h10L8 14.2z" fill={color} opacity=".25" /></svg>);
  }
  if (kind === "php") {
    return (<svg {...p}><ellipse cx="8" cy="8" rx="6.6" ry="4" fill="none" stroke={color} strokeWidth="1.2" /><text x="8" y="8.4" textAnchor="middle" fontSize="5" fontWeight="700" fill={color} fontFamily="ui-monospace, monospace">php</text></svg>);
  }
  if (kind === "swift") {
    return (<svg {...p}><path d="M2.4 11.6c3.4 1.4 7.6.4 9.8-2.4-2.2.6-4.6.2-6.4-1.2 2 .4 3.8 0 5-1-2.6-.2-5.4-1.8-6.6-3.8 1.6 1 3.4 1.6 5 1.6-1.6-1.2-2.8-2.4-3.2-3.6 2.6 2 5.4 5.4 5.8 8.4" fill="none" stroke={color} strokeWidth="1.2" strokeLinecap="round" /></svg>);
  }
  if (kind === "csharp") {
    return (<svg {...p}><text x="8" y="8" textAnchor="middle" dominantBaseline="central" fontSize="8" fontWeight="700" fill={color} fontFamily="ui-monospace, monospace">C#</text></svg>);
  }
  if (kind === "md") {
    return (
      <svg {...p}>
        <rect x="1.3" y="3.6" width="13.4" height="8.8" rx="1.4" fill="#519ABA" />
        <path d="M4 10.6V5.6l1.7 2.1 1.7-2.1v5" stroke="#fff" strokeWidth="1.1" fill="none" strokeLinecap="round" />
        <path d="M10.6 5.6v5m0 0-1.3-1.4m1.3 1.4 1.3-1.4" stroke="#fff" strokeWidth="1.1" fill="none" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "json") {
    return (
      <svg {...p} {...stroke} strokeWidth="1.3">
        <path d="M6 3.2c-1.4 0-1.6.8-1.6 1.7 0 1.2-.4 1.9-1.5 2.1 1.1.2 1.5.9 1.5 2.1 0 .9.2 1.7 1.6 1.7" />
        <path d="M10 3.2c1.4 0 1.6.8 1.6 1.7 0 1.2.4 1.9 1.5 2.1-1.1.2-1.5.9-1.5 2.1 0 .9-.2 1.7-1.6 1.7" />
      </svg>
    );
  }
  if (kind === "vue") {
    return (<svg {...p}><path d="M1.6 3.4h3.2L8 8.6l3.2-5.2h3.2L8 13.4z" fill={color} /><path d="M4.9 3.4h1.7L8 5.9l1.4-2.5h1.7L8 8.6z" fill="#fff" opacity=".9" /></svg>);
  }
  if (kind === "svelte") {
    return (<svg {...p}><path d="M12.4 3.6c-1.4-2-4.4-2.2-6.2-.6L4 4.8c-1.4 1.2-1.4 3.2 0 4.4" fill="none" stroke={color} strokeWidth="1.4" strokeLinecap="round" /><path d="M6.6 15c1.4 2 4.4 2.2 6.2.6l2.2-1.8" fill="none" stroke={color} strokeWidth="1.4" strokeLinecap="round" /></svg>);
  }
  if (kind === "astro") {
    return (<svg {...p} {...stroke}><path d="M8 1.8 2.6 13h10.8z" /><circle cx="8" cy="9.6" r="1.4" fill={color} stroke="none" /></svg>);
  }
  if (kind === "ts" || kind === "js") {
    return (
      <svg {...p}>
        <rect x="1.6" y="1.6" width="12.8" height="12.8" rx="2" fill={kind === "ts" ? "#3178C6" : "#E8C547"} />
        <text x="8" y="8.2" textAnchor="middle" dominantBaseline="central" fontSize="6.6" fontWeight="700" fill={kind === "ts" ? "#fff" : "#3B3B1A"} fontFamily="ui-monospace, monospace">
          {kind === "ts" ? "TS" : "JS"}
        </text>
      </svg>
    );
  }
  if (kind === "html" || kind === "xml") {
    return (<svg {...p} {...stroke} strokeWidth="1.4"><path d="M5.6 4.6 2.6 8l3 3.4M10.4 4.6 13.4 8l-3 3.4" /></svg>);
  }
  if (kind === "svg") {
    return (<svg {...p} {...stroke}><path d="M8 1.8 3 4.4v4.2c0 3 2.2 5 5 5.6 2.8-.6 5-2.6 5-5.6V4.4z" /><path d="M5.6 8.4 7.4 10l3-3.2" /></svg>);
  }
  if (kind === "css") {
    return (<svg {...p} {...stroke} strokeWidth="1.4"><path d="M3.4 3.4h9.2l-1 9.2H4.4z" /><path d="M5.6 6.2h4.8" /></svg>);
  }
  if (kind === "yaml") {
    return (<svg {...p} {...stroke}><path d="M3.4 4.2 6.6 8v4m0 0v-4l3.2-3.8" /><circle cx="6.6" cy="12" r="1" fill={color} stroke="none" /></svg>);
  }
  if (kind === "sql") {
    return (<svg {...p} {...stroke}><ellipse cx="8" cy="4.2" rx="5.2" ry="2.1" /><path d="M2.8 4.2v7.4c0 1.2 2.3 2.1 5.2 2.1s5.2-.9 5.2-2.1V4.2" /><path d="M2.8 7.9c0 1.2 2.3 2.1 5.2 2.1s5.2-.9 5.2-2.1" /></svg>);
  }
  if (kind === "shell") {
    return (<svg {...p} {...stroke}><rect x="1.8" y="3" width="12.4" height="10" rx="1.5" /><path d="M4.4 6.4 6.4 8l-2 1.6M8.6 10h3" /></svg>);
  }
  if (kind === "docker") {
    return (<svg {...p}><rect x="2.4" y="7" width="2.4" height="2.4" fill={color} /><rect x="5.4" y="7" width="2.4" height="2.4" fill={color} /><rect x="5.4" y="4.2" width="2.4" height="2.4" fill={color} /><rect x="8.4" y="7" width="2.4" height="2.4" fill={color} /><path d="M1.6 9.8h12.2c-.4 2.3-2.6 3.8-5.6 3.8-2.8 0-4.8-1.2-5.4-3.2z" fill={color} opacity=".55" /></svg>);
  }
  if (kind === "git") {
    return (<svg {...p} {...stroke}><circle cx="4.4" cy="3.8" r="1.6" /><circle cx="4.4" cy="12.2" r="1.6" /><circle cx="11.6" cy="6.2" r="1.6" /><path d="M4.4 5.4v5.2M11.6 7.8c0 2.4-2.6 2.6-4.4 2.9" /></svg>);
  }
  if (kind === "make" || kind === "gradle") {
    return (<svg {...p} {...stroke}><path d="M2.6 12.4 8 3.2l5.4 9.2z" /><path d="M5.6 9.6h4.8" /></svg>);
  }
  if (kind === "npm" || kind === "maven" || kind === "license") {
    const label = kind === "npm" ? "npm" : kind === "maven" ? "mvn" : "©";
    return (<svg {...p}><rect x="1.4" y="3" width="13.2" height="10" rx="1.6" fill="none" stroke={color} strokeWidth="1.2" /><text x="8" y="8.4" textAnchor="middle" dominantBaseline="central" fontSize="5.4" fontWeight="700" fill={color} fontFamily="ui-monospace, monospace">{label}</text></svg>);
  }
  if (kind === "config") {
    return (<svg {...p} {...stroke}><circle cx="8" cy="8" r="2" /><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M12.4 3.6 11 5M5 11l-1.4 1.4" /></svg>);
  }
  if (kind === "image") {
    return (<svg {...p} {...stroke}><rect x="2" y="3" width="12" height="10" rx="1.6" /><circle cx="5.6" cy="6.3" r="1.1" fill={color} stroke="none" /><path d="M2.6 11.2 6 8.2l2.2 2 1.8-1.6 3.2 2.6" /></svg>);
  }
  if (kind === "video") {
    return (<svg {...p} {...stroke}><rect x="1.8" y="3.6" width="12.4" height="8.8" rx="1.6" /><path d="M6.6 6.2 10.4 8l-3.8 1.8z" fill={color} /></svg>);
  }
  if (kind === "audio") {
    return (<svg {...p} {...stroke}><path d="M6 11.4V4.6l5.4-1.2v6.6" /><circle cx="4.6" cy="11.6" r="1.5" fill={color} /><circle cx="10" cy="10" r="1.5" fill={color} /></svg>);
  }
  if (kind === "pdf" || kind === "word" || kind === "excel" || kind === "ppt") {
    const label = kind === "pdf" ? "PDF" : kind === "word" ? "W" : kind === "excel" ? "X" : "P";
    return (<svg {...p}><path d="M4 1.8h5l3 3v9.4H4z" fill="none" stroke={color} strokeWidth="1.2" strokeLinejoin="round" /><text x="8" y="10" textAnchor="middle" fontSize="4.6" fontWeight="700" fill={color} fontFamily="ui-monospace, monospace">{label}</text></svg>);
  }
  if (kind === "csv") {
    return (<svg {...p} {...stroke}><rect x="2" y="3.4" width="12" height="9.2" rx="1.2" /><path d="M2 6.6h12M2 9.4h12M6 3.4v9.2M10 3.4v9.2" /></svg>);
  }
  if (kind === "font") {
    return (<svg {...p}><text x="8" y="8.4" textAnchor="middle" dominantBaseline="central" fontSize="9" fontWeight="700" fill={color} fontFamily="serif">A</text></svg>);
  }
  if (kind === "archive") {
    return (<svg {...p} {...stroke}><rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.4" /><path d="M2.2 6.2h11.6M8 2.6v3.6" /><rect x="6.8" y="8" width="2.4" height="3" fill={color} stroke="none" /></svg>);
  }
  if (kind === "binary") {
    return (<svg {...p} {...stroke}><rect x="2" y="2.4" width="12" height="11.2" rx="1.4" /><path d="M5.4 6h.01M10.6 6h.01M5.4 10h5.2" /></svg>);
  }
  if (kind === "lock") {
    return (<svg {...p} {...stroke}><rect x="3.4" y="7" width="9.2" height="6.6" rx="1.4" /><path d="M5.8 7V5.2a2.2 2.2 0 0 1 4.4 0V7" /></svg>);
  }
  if (kind === "code") {
    return (<svg {...p} {...stroke} strokeWidth="1.35"><path d="M5.4 4.4 3 8l2.4 3.6M10.6 4.4 13 8l-2.4 3.6" /></svg>);
  }
  // text / 未知
  return (
    <svg {...p} fill="none" stroke={color} strokeWidth="1.3" strokeLinejoin="round">
      <path d="M4 1.9h5l3 3v9.2H4z" />
      <path d="M9 1.9v3.2h3" />
    </svg>
  );
}

// ── 代码配色：把引擎（syntect）的调色板映射到 IDEA Darcula ──
const DARCULA = {
  "#b48ead": "#0033B3", // 关键字
  "#8fa1b3": "#00627A", // 函数 / 方法名
  "#c0c5ce": "#1A1A1A", // 普通文本
  "#a3be8c": "#067D17", // 字符串
  "#65737e": "#8C8C8C", // 注释
  "#d08770": "#1750EB", // 数字
  "#bf616a": "#0033B3", // 常量 / 类型
  "#96b5b4": "#7A3E9D", // 类名
  "#ebcb8b": "#1750EB", // 数字（备用）
  "#4f5b66": "#8C8C8C",
};
function darculaize(html) {
  // 配色由引擎侧的 Syntect 主题决定（render.rs 里换成 InspiredGitHub 浅色），
  // 前端不再改写颜色，避免"映射表没收录就变色"的问题。
  return String(html || "");
}

/** 侧栏文件面板：浏览工作区文件夹；点文件 → 标记当前文件并转到代码面板 */
function TreeRows({ path, depth, tree, open, toggle, onOpenFile, probs }) {
  const entries = tree[path] || [];
  return (
    <>
      {entries.map((e) => {
        const isOpen = !!open[e.path];
        const m = fileMeta(e.name);
        return (
          <div key={e.path}>
            <button
              className={"tree-item" + (e.dir ? " dir" : "")}
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={() => (e.dir ? toggle(e.path) : e.pending ? null : onOpenFile(e))}
              title={e.path}
            >
              {e.dir ? (
                <span className="tree-caret">{isOpen ? "▾" : "▸"}</span>
              ) : (
                <span className="tree-caret" />
              )}
              {e.dir ? (
                <span className="tree-folder">
                  {/* 2026-11-10：改成和参考图一致的「开口文件夹」线性图标。
                      展开中的文件夹用淡蓝色，其余用灰色。 */}
                  <FileGlyph kind="folder" size={15} color={isOpen ? "#3F7EF5" : "#9AA3B2"} />
                </span>
              ) : (
                <span className="ft-icon" style={{ color: m.color }}>
                  <FileGlyph kind={m.kind} color={m.color} size={15} />
                </span>
              )}
              <span className="tree-name" style={e.dir ? undefined : { color: m.color }}>{e.name}</span>
              {!e.dir && (
                <span className="tree-badge-wrap">
                  {(() => {
                    const hit = (probs || []).filter((p) => String(p.file || "").split(/[\\/]/).pop() === e.name);
                    const errs = hit.filter((p) => p.severity === "error").length;
                    const warns = hit.filter((p) => p.severity === "warning").length;
                    if (!errs && !warns) return null;
                    return (
                      <>
                        {errs ? <span className="tree-badge-e">{errs}</span> : null}
                        {warns ? <span className="tree-badge-w">{warns}</span> : null}
                      </>
                    );
                  })()}
                </span>
              )}
              {/* 「写入中」角标已移除（2026-11-07 用户要求）：
                  目录/文件只反映磁盘真实状态，不显示推测中的条目 */}
              {!e.dir && (e.pending ? <span className="tree-pending">隔离区</span> : <span className="tree-size">{Math.max(1, Math.round(e.size / 1024))}K</span>)}
            </button>
            {e.dir && isOpen ? (
              <TreeRows
                path={e.path}
                depth={depth + 1}
                tree={tree}
                open={open}
                toggle={toggle}
                onOpenFile={onOpenFile}
                probs={probs}
              />
            ) : null}
          </div>
        );
      })}
    </>
  );
}

/** 侧栏文件面板：分级浏览工作区文件夹；点文件 → 代码面板打开标签 */
/** 文件区工具栏图标：统一 16×16 线性图标，替代原先的 emoji / 汉字字符。
    原来的 📂 是彩色 emoji（跟旁边单色字符混排，基线和视觉重量都对不齐），
    ⟳ / ⚠ 在不同系统上字形也不同 —— 统一成 SVG 才能保证每个平台长得一样。 */
function FpIcon({ kind, size = 14 }) {
  const p = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": "true" };
  const st = { fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" };
  if (kind === "term") {
    return (
      <svg {...p} {...st}>
        <rect x="1.8" y="3.2" width="12.4" height="9.6" rx="2" />
        <path d="M4.6 6.8 6.6 8.4 4.6 10" />
        <path d="M8.4 10.2h3" />
      </svg>
    );
  }
  if (kind === "folder") {
    return (
      <svg {...p} {...st}>
        <path d="M1.6 12.2V4.1c0-.6.5-1 1-1h3.2l1.3 1.5h5.2c.6 0 1 .4 1 1v6.6c0 .6-.4 1-1 1H2.6c-.5 0-1-.4-1-1z" />
      </svg>
    );
  }
  if (kind === "up") {
    return (
      <svg {...p} {...st}>
        <path d="M8 12.6V3.4" />
        <path d="M4.2 7.2 8 3.4l3.8 3.8" />
      </svg>
    );
  }
  if (kind === "refresh") {
    return (
      <svg {...p} {...st}>
        <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7" />
        <path d="M13.4 2.6v3.1h-3.1" />
      </svg>
    );
  }
  if (kind === "diagnose") {
    return (
      <svg {...p} {...st}>
        <path d="M8 2.6 14.2 13H1.8z" />
        <path d="M8 6.6v3.1" />
        <path d="M8 11.6h.01" strokeWidth="1.7" />
      </svg>
    );
  }
  if (kind === "more") {
    return (
      <svg {...p} fill="currentColor" stroke="none">
        <circle cx="3.4" cy="8" r="1.15" />
        <circle cx="8" cy="8" r="1.15" />
        <circle cx="12.6" cy="8" r="1.15" />
      </svg>
    );
  }
  /* 下拉菜单里的四个动作图标：同样是 16×16 线性，跟工具栏图标一套画法 */
  if (kind === "build") {
    return (
      <svg {...p} {...st}>
        <path d="M9.4 2.6 13.4 6.6l-1.7 1.7-4-4z" />
        <path d="M8.2 3.8 5.9 6.1l1.3 1.3L9.5 5z" />
        <path d="M2.6 13.4 7.9 8.1l1.4 1.4-5.3 5.3H2.6z" />
      </svg>
    );
  }
  if (kind === "test") {
    return (
      <svg {...p} {...st}>
        <path d="M2.8 8.4 6 11.6l7.2-7.2" />
      </svg>
    );
  }
  if (kind === "run") {
    return (
      <svg {...p} {...st}>
        <path d="M5.2 3.4 12.4 8l-7.2 4.6z" />
      </svg>
    );
  }
  if (kind === "stop") {
    return (
      <svg {...p} {...st}>
        <rect x="4" y="4" width="8" height="8" rx="1.4" />
      </svg>
    );
  }
  /* ⑲ 收起面板：圆角矩形 + 右侧一道竖线（示意"把右侧这一条折回去"）。
     几何照着用户给的参考图标 1:1 描出来（24×20 栅格，实测像素）：
       外框 x=0..23 / y=0..19，圆角 rx=4，线宽 2
       竖线 x=17..18（线宽 2），上下贯穿，距右边框留 3px 间隙
     所以这个图标画的是"右边一条窄栏"—— 面板在窗口右侧，折回去的方向对得上。 */
  if (kind === "panel") {
    return (
      <svg {...p} width={Math.round(size * 1.2)} height={size} viewBox="0 0 24 20" {...st} strokeWidth={2}>
        <rect x="1" y="1" width="22" height="18" rx="4" />
        <path d="M17 2v16" />
      </svg>
    );
  }
  /* 代码：一对尖括号 + 中间一道斜线，示意"代码编辑区" */
  if (kind === "code") {
    return (
      <svg {...p} {...st}>
        <path d="M5.4 4.4 2.6 8l2.8 3.6" />
        <path d="M10.6 4.4 13.4 8l-2.8 3.6" />
        <path d="M9 3.2l-2 9.6" />
      </svg>
    );
  }
  /* 任务图：三个节点用两条边连起来，示意依赖 DAG */
  if (kind === "dag") {
    return (
      <svg {...p} {...st}>
        <circle cx="3.2" cy="4.4" r="1.5" />
        <circle cx="12.8" cy="4.4" r="1.5" />
        <circle cx="8" cy="12.2" r="1.5" />
        <path d="M4.6 5.2 11.4 5.2" />
        <path d="M4.2 5.7 7.3 10.8" />
        <path d="M11.8 5.7 8.7 10.8" />
      </svg>
    );
  }
  return null;
}

function FilesPane({ onOpenCode, rev = 0, workDir = "", sandbox = false, livePaths = null, onClose = null ,
  onToggleTerm,
  termOpen,
  onToggleCode,
  onToggleBoard,
  codeOpen,
  boardOpen,
  mergePending = null,
  isolatedWrite = null,
  filesOpen = true,
  onToggleFiles}) {
  const [moreOpen, setMoreOpen] = useState(false);   // 更多操作下拉
  const [morePos, setMorePos] = useState(null);
  const moreCloseTimer = useRef(null);
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = (e) => {
      if (e.target?.closest?.(".fp-more, .fp-more-wrap")) return;
      setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [moreOpen]);
  const [root, setRoot] = useState("");
  const [tree, setTree] = useState({});
  const [open, setOpen] = useState({});
  const [msg, setMsg] = useState("");
  const [probs, setProbs] = useState(null);
  const [probsOut, setProbsOut] = useState("");
  const [runOut, setRunOut] = useState("");
  // ★ 启动过程（2026-11-06）：点「运行」后不能只给一行 pid，
  //   要把每个进程的真实输出（npm install / vite ready / mvn 构建）实时贴出来。
  const [runLive, setRunLive] = useState([]);
  const [running, setRunning] = useState("");

  // 启动过程实时贴出来：输出区显示"已启动"时，每 1.5 秒拉一次 runStatus
  useEffect(() => {
    if (!runOut || !/已启动|启动中/.test(runOut)) return undefined;
    let stop = false;
    const tick = async () => {
      const r = await ask("runStatus");
      if (stop) return;
      if (r?.error) return; // 旧后端没有这个命令，安静跳过
      setRunLive(r?.data?.items || []);
    };
    tick();
    const t = setInterval(tick, 1500);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [runOut]);

  const parseProblems = (text) => {
    const out = [];
    for (const line of String(text || "").split("\n")) {
      const t = line.trim();
      if (!t) continue;
      const isErr = t.startsWith("error") || /: error/.test(t);
      const isWarn = t.startsWith("warning") || /: warning/.test(t);
      if (!isErr && !isWarn) continue;
      const m = t.match(/^([^:\s]+\.(?:rs|cs|ts|tsx|js|jsx|py|go|java)):(\d+)/);
      out.push({
        file: m ? m[1] : "",
        line: m ? Number(m[2]) : 0,
        severity: isErr ? "error" : "warning",
        message: t.slice(0, 300),
      });
      if (out.length >= 200) break;
    }
    return out;
  };

  const load = useCallback(
    async (path) => {
      const payload = path ? { path } : {};
      if (root) payload.root = root;
      const r = await ask("files", payload);
      const d = r?.data;
      if (!d) return null;
      // 保留还在写入中的条目（90 秒内），别让每 3 秒的轮询把"写入中"刷没
      setTree((t) => {
        const disk = d.entries || [];
        const now = Date.now();
        const keep = (t[d.path] || []).filter(
          (e) => e && e.pending && now - (e.pendingAt || 0) < 90000,
        );
        const have = new Set(disk.map((e) => String(e.path).toLowerCase()));
        const extra = keep.filter((e) => !have.has(String(e.path).toLowerCase()));
        const merged = extra.length ? [...disk, ...extra] : disk;
        return { ...t, [d.path]: merged };
      });
      return d;
    },
    [root],
  );

  /**
   * ★ 文件树自动同步（2026-11-07）
   *
   * 用户踩的坑：代码区已经打开了 pom.xml / application.yml，
   * 右侧文件树却只有 .agentctx 和 AGENTS.md —— 因为树只在 rev 变化时重载，
   * 而成员写文件时不一定触发 rev。
   *
   * 这里加一个轻量轮询：面板开着且窗口可见时，每 3 秒把
   * 根目录 + 已展开的目录重列一次。本地 readdir，几乎零成本，
   * 换来"文件一落盘，树里立刻出现"。
   */
  useEffect(() => {
    if (!root) return undefined;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      if (document.visibilityState !== "visible") return;
      try {
        await load(root);
        for (const dir of Object.keys(open) || []) {
          if (stop) return;
          await load(dir);
        }
      } catch {
        /* 目录被删了就跳过 */
      }
    };
    const t = setInterval(tick, 3000);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, open]);

  // 引擎改过文件 → 重新列一次目录，新增/删除的文件能立刻看到
  useEffect(() => {
    if (!rev) return;
    (async () => {
      const w = (await ask("workspace"))?.data || {};
      const base = root || w.path || "";
      if (base) await load(base);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev]);

  // 实时写入：文件还没落盘就先把节点插进树里 → 用户能看着文件一个个长出来，
  // 而不是等整批写完后"一下子全跳出来"。
  const insertedRef = useRef(new Set());
  useEffect(() => {
    // ★ 不再把"正在写"的路径插进树（2026-11-07）
    //   用户要求：目录/文件只由真实落盘决定。写入过程中的内容在代码区看，
    //   树里 1 秒后自然出现（有 busy 轮询）。
    return;
    // eslint-disable-next-line no-unreachable
    if (!livePaths || !livePaths.length) return;
    const rootNow = root;
    if (!rootNow) return;
    // 统一成正斜杠 + 小写做比较：路径分隔符可能是 / 也可能是 \，
    // 不统一的话同一个目录会算出两个 key，插入就落到不存在的节点上。
    const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const rootN = norm(rootNow);
    const toAbs = (p) => {
      const s = String(p || "");
      if (!s) return "";
      const isAbs = /^[a-zA-Z]:[\\/]/.test(s) || s.startsWith("\\\\") || s.startsWith("/");
      if (isAbs) return s;
      return rootNow.replace(/[\\/]+$/, "") + "/" + s.replace(/^[\\/]+/, "");
    };
    const fresh = livePaths.filter((p) => {
      const n = norm(toAbs(p));
      if (!n.startsWith(rootN + "/") && n !== rootN) return false;
      if (insertedRef.current.has(n)) return false;
      insertedRef.current.add(n);
      return true;
    });
    if (!fresh.length) return;

    // 按父目录分组，逐个补进对应的目录节点
    const byParent = new Map();
    for (const p of fresh) {
      // 用后端给的原始路径做 key（它和树节点的 path 同一格式）
      const full = String(p);
      const idx = Math.max(full.lastIndexOf("\\"), full.lastIndexOf("/"));
      if (idx < 0) continue;
      const parent = full.slice(0, idx);
      const name = full.slice(idx + 1);
      if (!name) continue;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push({ name, path: full, dir: false, size: 0, pending: true, pendingAt: Date.now() });
    }
    if (!byParent.size) return;

    setTree((t) => {
      const next = { ...t };
      // ★ 先补齐中间目录（2026-11-07）
      //
      // 实测：成员正在写 backend/src/main/java/.../Foo.java 时，代码区已经在滚，
      // 但文件树里连 backend/ 这一层都不存在（磁盘上还没落盘），
      // byParent 只把条目塞进"已存在的父节点" → 一个都塞不进去 → 树看起来是空的。
      // 所以这里按路径逐级补出目录节点，文件就能一层层长出来。
      const ensureDir = (absDir) => {
        const parts = String(absDir).split(/[\\/]/).filter(Boolean);
        let cur2 = /^[a-zA-Z]:$/.test(parts[0] || "") ? parts[0] + "\\\\" : "";
        let startIdx = /^[a-zA-Z]:$/.test(parts[0] || "") ? 1 : 0;
        for (let i = startIdx; i < parts.length; i += 1) {
          const parent2 = cur2.replace(/[\\/]$/, "");
          const childName = parts[i];
          const childPath = (parent2 ? parent2 + "\\\\" : "") + childName;
          if (!next[parent2]) next[parent2] = [];
          if (!next[parent2].some((e) => norm(e.path) === norm(childPath))) {
            next[parent2] = [...next[parent2], { name: childName, path: childPath, dir: true, size: 0 }].sort(
              (a, b) => {
                if (a.dir !== b.dir) return a.dir ? -1 : 1;
                return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
              },
            );
          }
          cur2 = childPath + "\\\\";
        }
      };
      for (const parent of byParent.keys()) ensureDir(parent);
      for (const [parent, items] of byParent) {
        const cur = next[parent] || [];
        const have = new Set(cur.map((e) => norm(e.path)));
        const add = items.filter((it) => !have.has(norm(it.path)));
        if (!add.length) continue;
        // 目录优先、名字序（跟后端 files 命令一致）
        next[parent] = [...cur, ...add].sort((a, b) => {
          if (a.dir !== b.dir) return a.dir ? -1 : 1;
          return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
        });
      }
      return next;
    });
  }, [livePaths, root]);

  // 最新的会话目录：兜底请求晚回来时用它判断「是不是已经有目录了」
  const workDirRef = useRef(workDir);
  workDirRef.current = workDir;

  useEffect(() => {
    // ★ 只有「会话还没有目录」时才用全局 workspace 兜底（2026-11-11）
    //   以前这个请求固定跑：在 AI / 群聊会话里 workspace 返回空路径，
    //   它比下面那个「按 workDir 加载」的请求晚回来，会把已经设好的根目录
    //   又覆盖成空 —— 表现就是「只有工作区能看见文件，AI/群聊里什么都没有」。
    if (workDir) return;
    let alive = true;
    (async () => {
      const w = (await ask("workspace"))?.data || {};
      const start = w.path || "";
      if (!alive || workDirRef.current) return;
      setRoot(start);
      const r = await ask("files", start ? { path: start } : {});
      if (!alive || workDirRef.current) return;
      const d = r?.data;
      if (!d) { setMsg("无法读取目录"); return; }
      setTree({ [d.path]: d.entries || [] });
      if (!d.exists) setMsg("当前会话还没有绑定工作文件夹");
      else setMsg("");
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workDir]);

  // 切换会话 / 切换工作区 → 文件树跟着跳到该工作区的目录
  useEffect(() => {
    if (!workDir) return;
    let alive = true;
    (async () => {
      setRoot(workDir);
      setTree({});
      setOpen({});
      setProbs(null);
      const r = await ask("files", { path: workDir });
      const d = r?.data;
      if (!alive || !d) return;
      setTree({ [d.path]: d.entries || [] });
      setMsg(
        !d.exists
          ? "这个工作区目录不存在：" + workDir
          : sandbox
            ? "会话沙盒：" + workDir
            : "",
      );
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workDir]);

  const toggle = async (path) => {
    const willOpen = !open[path];
    setOpen((o) => ({ ...o, [path]: willOpen }));
    if (willOpen && !tree[path]) await load(path);
  };

  const openFile = async (e) => {
    const r = await ask("readFile", { path: e.path });
    if (!r?.data) return;
    await ask("fileOpen", { path: e.path });
    onOpenCode({ path: e.path, name: e.name, text: r.data.text || "", tooBig: !!r.data.tooBig, line: e.line || 0 });
  };

  const rootPath = Object.keys(tree)[0] || "";

  // 隔离区正在写的文件：按 task worktree → 主工作区相对路径映射成 pending 节点，
  // 让用户看到“文件正在长出来”，但明确标成隔离区，不是真实落盘。
  useEffect(() => {
    const iw = isolatedWrite;
    if (!iw?.path || !iw.root) return;
    const base = rootPath || root || workDir;
    if (!base) return;
    const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const rootN = norm(iw.root);
    const pathN = norm(iw.path);
    if (pathN !== rootN && !pathN.startsWith(rootN + "/")) return;
    const rel = String(iw.path).slice(String(iw.root).length).replace(/^[\\/]+/, "");
    if (!rel) return;
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    if (!parts.length) return;
    const join = (a, b) => a.replace(/[\\/]+$/, "") + "\\" + b;
    const rootDir = base.replace(/[\\/]+$/, "");
    setTree((prev) => {
      const next = { ...prev };
      if (!next[rootDir]) next[rootDir] = [];
      let cur = rootDir;
      for (let i = 0; i < parts.length - 1; i++) {
        const abs = join(cur, parts[i]);
        if (!next[cur].some((e) => e.path === abs)) {
          next[cur] = [...next[cur], { name: parts[i], path: abs, dir: true, size: 0 }];
        }
        if (!next[abs]) next[abs] = [];
        cur = abs;
      }
      const fileAbs = join(cur, parts[parts.length - 1]);
      const existing = next[cur].find((e) => e.path === fileAbs);
      if (existing) {
        next[cur] = next[cur].map((e) =>
          e.path === fileAbs ? { ...e, pending: true, pendingAt: Date.now(), size: iw.chars || 0 } : e,
        );
      } else {
        next[cur] = [
          ...next[cur],
          { name: parts[parts.length - 1], path: fileAbs, dir: false, size: iw.chars || 0, pending: true, pendingAt: Date.now() },
        ];
      }
      return next;
    });
    // 展开父目录，让 pending 文件可见
    setOpen((prev) => {
      const next = { ...prev };
      let cur = rootDir;
      for (let i = 0; i < parts.length - 1; i++) {
        cur = join(cur, parts[i]);
        next[cur] = true;
      }
      return next;
    });
  }, [isolatedWrite?.path, isolatedWrite?.root, rootPath, root, workDir]);

  const runCmd = async (cmd, label) => {
    setRunning(label);
    const t0 = Date.now();
    const tick = setInterval(() => setRunOut(label + "… 已 " + Math.round((Date.now() - t0) / 1000) + "s"), 1000);
    setRunOut(label + "… 已 0s");
    const r = await ask("exec", { command: cmd, dir: rootPath });
    clearInterval(tick);
    const out = r?.data?.output || r?.data?.error || "(无输出)";
    setRunOut("[" + Math.round((Date.now() - t0) / 1000) + "s] " + out);
    setProbs(parseProblems(out));
    setRunning("");
  };

  return (
    <>
      <div className="pane-tools fp-rootbar">
        {/* 单行工具栏：目录 + 收起；所有动作在下方一行按钮里，低频动作收进「…」 */}
        <div className="fp-rootline">
          <input
            className="fp-rootinput"
            value={root}
            onChange={(e) => setRoot(e.target.value)}
            placeholder="目录（留空=当前会话工作区）"
            title={root || "目录（留空=当前会话工作区）"}
            spellCheck={false}
          />
          {onClose ? (
            <button className="icon-btn fp-btn fp-close" title="收起面板" onClick={onClose}>
              <FpIcon kind="panel" size={16} />
            </button>
          ) : null}
        </div>

        {isolatedWrite ? (
          <div className="fp-isolated" title={isolatedWrite.path}>
            <i aria-hidden="true" />
            <span>隔离区写入中</span>
            <b>{String(isolatedWrite.path || "").split(/[\\/]/).pop()}</b>
            <em>
              {isolatedWrite.chars ? `${isolatedWrite.chars} 字符` : ""}
              {isolatedWrite.truncated ? " · 预览已截断" : ""}
              {" · 任务结束同步"}
            </em>
          </div>
        ) : null}

        <div className="fp-actions">
          <button className="icon-btn fp-btn" title="打开目录" onClick={async () => { setTree({}); setOpen({}); await load(root || null); }}><FpIcon kind="folder" /></button>
          <button className="icon-btn fp-btn" title="上一级" onClick={async () => { const p = rootPath.replace(/[\\/][^\\/]+$/, ""); setRoot(p); setTree({}); setOpen({}); await load(p); }}><FpIcon kind="up" /></button>
          <button className="icon-btn fp-btn" title="刷新" onClick={async () => { setTree({}); setOpen({}); await load(rootPath || null); }}><FpIcon kind="refresh" /></button>
          <button
            className="icon-btn fp-btn"
            title="运行当前工作区（自动识别 npm / maven / cargo）"
            disabled={!!running}
            onClick={async () => {
              const r = await ask("fileRun", rootPath ? { path: rootPath } : {});
              if (r?.data?.ok) {
                setRunOut("");
                onToggleTerm && onToggleTerm(true);
              } else {
                setRunOut("启动失败：" + (r?.data?.error || ""));
              }
            }}
          >
            <FpIcon kind="run" size={16} />
          </button>
          <button
            className={"icon-btn fp-btn" + (boardOpen ? " on" : "")}
            title={
              mergePending
                ? mergePending.status === "blocked"
                  ? "工作流程：验证未通过，有待处理的改动"
                  : "工作流程：有一轮改动待确认合并"
                : boardOpen
                  ? "收起工作流程"
                  : "打开工作流程 / 任务图"
            }
            onClick={() => onToggleBoard && onToggleBoard()}
          >
            <FpIcon kind="dag" size={16} />
            {mergePending ? (
              <span className={"fp-merge-dot" + (mergePending.status === "blocked" ? " bad" : "")} aria-hidden="true" />
            ) : null}
          </button>
          <div className="fp-more-wrap">
            <button
              className="icon-btn fp-btn"
              title="更多操作（构建 / 测试 / 停止 / 工作流程 / 终端 / 诊断）"
              onClick={(e) => {
                e.stopPropagation();
                const r = e.currentTarget.getBoundingClientRect();
                const width = 112;
                const left = Math.min(window.innerWidth - width - 8, Math.max(8, r.left + r.width / 2 - width / 2));
                setMorePos({ left, top: r.bottom + 7, arrow: r.left + r.width / 2 - left });
                setMoreOpen((v) => !v);
              }}
            >
              <FpIcon kind="more" />
            </button>
            {moreOpen ? createPortal(
              <div
                className="fp-more fp-more-fixed"
                style={{
                  left: morePos?.left,
                  top: morePos?.top,
                  ["--arrow-x"]: `${morePos?.arrow ?? 66}px`,
                }}
                onClick={(e) => e.stopPropagation()}
                onMouseEnter={() => {
                  if (moreCloseTimer.current) clearTimeout(moreCloseTimer.current);
                }}
                onMouseLeave={() => {
                  if (moreCloseTimer.current) clearTimeout(moreCloseTimer.current);
                  moreCloseTimer.current = setTimeout(() => setMoreOpen(false), 160);
                }}
              >
                <button
                  className="fp-more-item"
                  disabled={!!running}
                  onClick={() => { setMoreOpen(false); runCmd("cargo build -p agentteams-server --release", "构建"); }}
                >
                  <FpIcon kind="build" />
                  构建
                </button>
                <button
                  className="fp-more-item"
                  disabled={!!running}
                  onClick={() => { setMoreOpen(false); runCmd("cargo test -p agentteams-server", "测试"); }}
                >
                  <FpIcon kind="test" />
                  测试
                </button>
                <button
                  className="fp-more-item"
                  onClick={async () => {
                    setMoreOpen(false);
                    const r = await ask("fileStop");
                    setRunOut(r?.data?.ok ? "已停止 pid " + r.data.pid : "没有正在运行的进程");
                  }}
                >
                  <FpIcon kind="stop" />
                  停止
                </button>
                <button
                  className="fp-more-item"
                  onClick={() => { setMoreOpen(false); onToggleTerm && onToggleTerm(); }}
                >
                  <FpIcon kind="term" />
                  终端
                </button>
                <button
                  className="fp-more-item"
                  disabled={!!running}
                  onClick={async () => {
                    setMoreOpen(false);
                    const r = await ask("problems", rootPath ? { path: rootPath } : {});
                    setProbs(r?.data?.problems || []);
                    setProbsOut(r?.data?.output || r?.data?.error || "");
                  }}
                >
                  <FpIcon kind="diagnose" />
                  诊断
                </button>
              </div>,
              document.body,
            ) : null}
          </div>
        </div>
      </div>

      {probs && probs.length ? (
        <div className="fp-problems">
          {probs.slice(0, 30).map((p, i) => (
            <div key={i} className={"fp-prob " + (p.severity || "")}
              style={{ cursor: p.file ? "pointer" : "default" }}
              title={p.file ? "打开 " + p.file : ""}
              onClick={() => p.file && openFile({ path: p.file, name: String(p.file).split(/[\\/]/).pop(), line: p.line || 0 })}
            >
              <span className="fp-prob-pos">{String(p.file || "").split(/[\\/]/).pop()}:{p.line || 0}</span>
              <span className="fp-prob-msg">{p.message || ""}</span>
            </div>
          ))}
        </div>
      ) : null}

      {/* 运行输出统一进下方终端；这里只保留"启动失败"这类必须当场看见的一句话 */}
      {runOut ? (
        <div className="fp-runout">
          <div className="fp-runout-head">
            <span>输出</span>
            <button className="icon-btn" onClick={() => setRunOut("")}>✕</button>
          </div>
          <pre className="fp-runout-body">{runOut}</pre>
        </div>
      ) : null}

      <div className="pane-scroll">
        <TreeRows path={rootPath} depth={0} tree={tree} open={open} toggle={toggle} onOpenFile={openFile} probs={probs} />
        {msg ? <div className="hint" style={{ padding: 12 }}>{msg}</div> : null}
      </div>
    </>
  );
}


/** 侧栏代码面板：查看 / 编辑「文件」里点开的文件（Ctrl+S 保存） */
function ActivityStrip({ items, busy }) {
  const keep = new Set(["tool", "exec", "lsp", "error", "model"]);
  const list = (items || []).filter((a) => keep.has(a.kind)).slice(-10);
  if (!list.length) return null;
  return (
    <div className="activity-strip">
      <span className={"act-dot" + (busy ? " on" : "")} />
      {list.map((a, i) => (
        <span key={i} className={"act-item " + (a.kind || "")}>
          <span className="act-ts">{a.ts}</span>
          <span className="act-text">{a.text}</span>
        </span>
      ))}
    </div>
  );
}

/** 去掉 <think>…</think>（流式文本里也要洗：有些网关把思考写进正文） */
function cleanThink(input) {
  let t = String(input || "");
  t = t.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "");
  t = t.replace(/<think\b[^>]*>[\s\S]*$/i, "");   // 还没收尾的思考段
  t = t.replace(/<\/think>/gi, "");
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

function StreamBubble({ text, name, showTag = false }) {
  const body = cleanThink(text);
  if (!body.trim()) return null;
  return (
    <div className="bubble ai streaming">
      {/* 「生成中」蓝块只在工作区显示；群聊/单聊就是普通气泡，不挂标签（2026-11-07） */}
      <div className="bubble-who">{name || "AI"}{showTag ? <span className="stream-tag">生成中</span> : null}</div>
      <div className="bubble-text stream-text">{body.slice(-2000)}<span className="stream-caret" /></div>
    </div>
  );
}


/** 思考框：内部轮次（规划书/重试）的原文只在这里出现，思考结束自动消失 */

/** 输入框上方的迷你坞：执行中 / 工单收成一条，点开才展开详情 */
function MiniDock({ thread, members, workerNames, onTicketAct }) {
  const [open, setOpen] = useState(null); // null | 'worker' | 'ticket'
  const [from, setFrom] = useState(null); // 卡片原位矩形（FLIP 起点）
  const [mounted, setMounted] = useState(false); // false=停在卡片位置，true=展开到中间
  // 展开范围 = 聊天区（.thread-pane），不是整个窗口
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [anchor, setAnchor] = useState(null); // 按钮组在屏幕上的位置

  const close = useCallback(() => {
    setMounted(false);
    // 先把面板缩回卡片，再真正卸载
    setTimeout(() => setOpen(null), 190);
  }, []);

  // 打开时量一下视口（窗口大小变化时重新摆）
  useEffect(() => {
    if (!open) return undefined;
    const read = () => {
      const host =
        document.querySelector(".thread-pane") ||
        document.querySelector(".list-wrap") ||
        document.body;
      const r = host.getBoundingClientRect();
      setBox({ left: r.left, top: r.top, width: r.width, height: r.height });
      const dock = document.querySelector(".dock-cards");
      if (dock) {
        const d = dock.getBoundingClientRect();
        setAnchor({ left: d.left, top: d.top, width: d.width, height: d.height });
      }
    };
    read();
    const raf = requestAnimationFrame(() => setMounted(true));
    window.addEventListener("resize", read);
    const onKey = (e) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", read);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  const steps = thread?.steps || [];
  const tickets = (thread?.tickets || []).filter((t) => t.status !== "closed" && t.status !== "rejected");
  // 只有这一轮真的在跑，才把工单算成"执行中"；否则那只是排着的活
  const workers = (thread?.busy ? tickets : []).filter(
    (t) => String(t.assignee || "").trim() && ["assigned", "fixing"].includes(String(t.status)),
  );
  const runningNames = [...workerNames];
  const undone = tickets.filter((t) => t.status !== "verify").length;
  const failedSteps = steps.filter((x) => x.ok === false).length;
  if (!tickets.length && !workers.length && !steps.length) return null;

  const pick = (kind, ev) => {
    if (open === kind) {
      close();
      return;
    }
    const r = ev.currentTarget.getBoundingClientRect();
    // 同步量好聊天区与卡片组的位置再 setState：
    // 只靠 useEffect 里异步写入的话，展开动画第一帧会拿到旧值，
    // 面板就停在卡片原位不长开。
    const pane =
      document.querySelector(".thread-pane") ||
      document.querySelector(".list-wrap") ||
      document.body;
    const pr = pane.getBoundingClientRect();
    setBox({ left: pr.left, top: pr.top, width: pr.width, height: pr.height });
    const dock = document.querySelector(".dock-cards");
    if (dock) {
      const d = dock.getBoundingClientRect();
      setAnchor({ left: d.left, top: d.top, width: d.width, height: d.height });
    }
    setFrom({ left: r.left, top: r.top, width: r.width, height: r.height });
    setOpen(kind);
    setMounted(false);
  };

  // 目标尺寸：从卡片长大，但始终待在聊天区内部
  const pad = 10;
  const gap = 8; // 面板顶边离按钮的间距
  const W = Math.max(280, Math.min(open === "worker" ? 620 : 820, box.width - pad * 2));
  // 卡片现在挂在标题栏（聊天区顶部），面板改为向下展开：
  // 可用高度 = 按钮下方到聊天区底部之间
  // 注意 anchor/box 里存的是 top+height，没有 bottom 字段，要自己加出来
  const below = anchor
    ? box.top + box.height - (anchor.top + anchor.height) - gap - pad
    : box.height * 0.6;
  const H = Math.max(200, Math.min(open === "ticket" ? 520 : 420, Math.round(below)));
  const leftBase = anchor ? anchor.left : box.left + pad;
  const target = {
    left: Math.round(Math.min(Math.max(box.left + pad, leftBase), box.left + box.width - W - pad)),
    top: Math.round(anchor ? anchor.top + anchor.height + gap : box.top + pad + 36),
    width: Math.round(W),
    height: Math.round(H),
    borderRadius: 16,
  };
  const startRect = from
    ? { left: from.left, top: from.top, width: from.width, height: from.height, borderRadius: 12 }
    : target;
  const boxStyle = mounted ? target : startRect;

  return (
    <>
      <div className="dock-host">
        <div className="dock-cards">
          {workers.length ? (
            <button
              className={"dock-card" + (open === "worker" ? " on" : "")}
              style={open === "worker" ? { visibility: "hidden" } : undefined}
              onClick={(e) => pick("worker", e)}
              title="点开看执行中的成员"
            >
              <span className="dock-dot run" />
              <b>执行中 {workers.length}</b>
              <span className="dock-names">{runningNames.slice(0, 3).join("、")}</span>
            </button>
          ) : null}
          {tickets.length ? (
            <button
              className={"dock-card" + (open === "ticket" ? " on" : "")}
              style={open === "ticket" ? { visibility: "hidden" } : undefined}
              onClick={(e) => pick("ticket", e)}
              title="点开看任务清单（原「工单」）"
            >
              <span className="dock-dot" />
              <b>任务 {tickets.length}</b>
              <span className="dock-names">未完成 {undone}</span>
            </button>
          ) : null}
          {steps.length ? (
            <button
              className={"dock-card" + (open === "flow" ? " on" : "")}
              style={open === "flow" ? { visibility: "hidden" } : undefined}
              onClick={(e) => pick("flow", e)}
              title="点开看工作流程"
            >
              <span className="dock-dot" />
              <b>工作流程 {steps.length}</b>
              <span className="dock-names">{failedSteps ? `${failedSteps} 失败` : "全部成功"}</span>
            </button>
          ) : null}
        </div>
      </div>
      {open
        ? createPortal(
            <div className={"dock-mask" + (mounted ? " in" : "")} onMouseDown={close}>
              <div
                className="dock-modal"
                role="dialog"
                style={{
                  left: boxStyle.left,
                  top: boxStyle.top,
                  width: boxStyle.width,
                  height: boxStyle.height,
                  borderRadius: boxStyle.borderRadius,
                }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="dock-modal-head">
                  <span>{open === "worker" ? "执行中" : open === "ticket" ? "工单" : "工作流程"}</span>
                  <span className="dock-modal-sub">
                    {open === "worker"
                      ? `${workers.length} 个成员在跑`
                      : open === "ticket"
                        ? `${tickets.length} 张 · 未完成 ${undone}`
                        : `${steps.length} 步 · ${failedSteps ? `${failedSteps} 步失败` : "全部成功"}`}
                  </span>
                  <button className="dock-close" onClick={close} title="收起">
                    ×
                  </button>
                </div>
                <div className="dock-modal-body">
                  {open === "worker" ? <WorkerCards thread={thread} members={members} /> : null}
                  {open === "ticket" ? (
                    <TicketBoard tickets={thread?.tickets} members={members} onAct={onTicketAct} />
                  ) : null}
                  {open === "flow" ? <StepTimeline steps={steps} busy={!!thread?.busy} /> : null}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function ThinkingBox({ thinking, reasoning, busy }) {
  const entries = Object.entries(thinking || {}).filter(([, v]) => String(v || "").trim());
  const re = Object.entries(reasoning || {}).filter(([, v]) => String(v || "").trim());
  if (!busy || (!entries.length && !re.length)) return null;
  // 每个成员分开显示：之前把所有成员拼成一个大字符串再 slice(-2400)，
  // 结果只看得到最后一个成员的最后一点，而且谁的标签都被切掉了 ——
  // 看起来像"一个人在思考"，实际是几个人同时在思考。
  const reasonBlocks = re.map(([nm, v]) => ({
    name: String(nm).split("::").pop(),
    text: String(v),
  }));
  const reasonChars = reasonBlocks.reduce((n, b) => n + b.text.length, 0);
  const text = entries.map(([nm, v]) => String(v)).join("\n\n");
  return (
    <div className="think-box">
      <div className="think-box-head">
        <span className="dot-pulse"><i /><i /><i /></span>
        <span>思考中…</span>
        <span className="think-box-meta">完成即收起</span>
      </div>
      {reasonBlocks.length ? (
        <details className="think-reason" open>
          <summary>
            思考原文（{reasonChars} 字
            {reasonBlocks.length > 1 ? ` · ${reasonBlocks.length} 人` : ""}）
          </summary>
          {reasonBlocks.map((b) => (
            <div className="think-reason-item" key={b.name}>
              <div className="think-reason-name">{b.name}</div>
              <pre className="think-box-body reason">
                {b.text.length > 2400 ? "…" + b.text.slice(-2400) : b.text}
              </pre>
            </div>
          ))}
        </details>
      ) : null}
      {text.trim() ? (
        <pre className="think-box-body">{text.length > 1600 ? "…" + text.slice(-1600) : text}</pre>
      ) : null}
    </div>
  );
}

function ThinkingBubbles({ activity }) {
  // 巡检给的activity长这样："GLM 正在思考…（5s，5s 无新内容）"/"kimi 正在调用工具…（…）"
  // 只要"正在…"的条目就出一个占位气泡，名字取 agent 字段（没有就取第一个词）
  const list = (activity || []).filter((a) => String(a.text || "").includes("正在"));
  if (!list.length) return null;
  const seen = new Set();
  const out = [];
  for (const a of list) {
    const name = String(a.agent || String(a.text || "").split(" ")[0] || "AI");
    if (seen.has(name)) continue;
    seen.add(name);
    const detail = String(a.text || "").replace(name, "").trim();
    out.push(
      <div className="bubble ai thinking" key={"thinking-" + name}>
        <div className="bubble-who">{name}</div>
        <div className="bubble-text">
          <span className="dot-pulse"><i /><i /><i /></span>
          {detail || "正在思考…"}
        </div>
      </div>,
    );
  }
  return out;
}

function CodePane({ file, onOpenCode, onOpenFile, rev = 0 }) {
  const [html, setHtml] = useState("");
  const [msg, setMsg] = useState("");
  const [hover, setHover] = useState(null);   // {x,y,text}
  const [diags, setDiags] = useState([]);   // LSP 诊断：按行显示红黄标记
  const [comps, setComps] = useState(null);   // {x,y,items}
  const ref = useRef(null);
  const hoverTimer = useRef(null);
  const scrollRef = useRef(null);        // 代码区滚动容器
  const stickRef = useRef(true);         // 是否贴着底部（用户往上翻就停止跟随）

  // 引擎刚改过文件 → 重新读盘并重新高亮
  useEffect(() => {
    if (!rev || !file?.path) return;
    let alive = true;
    (async () => {
      const r = await ask("readFile", { path: file.path });
      const t = r?.data?.text;
      if (alive && typeof t === "string") {
        await fetchHtml(t);
        setMsg("已更新 · " + new Date().toLocaleTimeString().slice(0, 5));
        setTimeout(() => setMsg(""), 2000);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev]);

  // 本地转义 + 本地高亮。
  // 以前这里每次流式更新都把全文发回后端要一次，是纯粹的 IPC + JSON 往返开销，
  // 文件越大越明显（O(N²)）。本地做，零往返。
  //
  // 高亮也补回来了：Rust 版后端有一条 highlight 命令，走 claw 渲染器把
  // ANSI 颜色转成带颜色的 span。换成 TS 后端后那条链路没了，代码区域变成
  // 一片纯黑。现在前端本地跑 highlight.js，零往返也带颜色。
  const escapeHtml = useCallback((s) =>
    String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), []);

  // 超过这个体积就不做语法高亮：highlight.js 是逐 token 解析，
  // 大文件每次流式刷新都要重算一遍，会把主线程拖住。纯转义保底，至少不卡。
  const HL_MAX = 200 * 1024;

  const fetchHtml = useCallback(async (text) => {
    if (!file) return;
    const lang = String(file.name || "").split(".").pop().toLowerCase();
    const body = String(text ?? "");
    let inner;
    if (body.length <= HL_MAX) {
      const hl = highlightCode(body, lang);
      inner = hl === null ? escapeHtml(body) : hl;
    } else {
      inner = escapeHtml(body);
    }
    setHtml(`<pre class="code-block"><code class="language-${lang}">${inner}</code></pre>`);
  }, [file?.path, escapeHtml]);

  // 流式写入：正文在变但路径没变 → 单独重新渲染（否则界面停在第一帧）
  const liveText = file?.live ? file.text || "" : null;
  // 已经渲染到哪了：流式正文只会变长，记住长度就能只渲染新增的一段
  const renderedRef = useRef(0);
  useEffect(() => {
    if (liveText === null) return;
    // 换文件了（或不是流式）：从头渲染
    if (liveText.length < renderedRef.current) renderedRef.current = 0;
    const from = renderedRef.current;
    if (from === liveText.length) return;
    let alive = true;
    // 节流：正文可能一秒钟推来几十次，逐次渲染会拖慢界面。
    // 120ms 是权衡：比 90ms 少一半的渲染次数，又不至于让肉眼觉得卡。
    const timer = setTimeout(async () => {
      if (!alive) return;
      await fetchHtml(liveText);
      if (alive) renderedRef.current = liveText.length;
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveText]);

  // 流式追加时自动滚到底部：跟着代码一起"长"
  // 用户主动往上翻就不跟随了（stickRef 变 false），免得抢走阅读位置
  useEffect(() => {
    if (liveText === null) return;
    const el = scrollRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [liveText, html]);

  // 监听滚动：判断用户是否还贴着底部
  const onCodeScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickRef.current = gap < 40;
  };

  useEffect(() => {
    if (!file) return;
    // 换文件了：重新贴着底部跟随
    stickRef.current = true;
    fetchHtml(file.text || "");
    // 打开即诊断：先给个提示，再把 LSP 结果填进来
    setMsg("诊断中…");
    (async () => {
      const r = await ask("lsp", { action: "diagnostics", file: file.path, text: file.text || "" });
      const out = r?.data?.result;
      const items = (out && out.items) || [];
      const mapped = items
        .map((d) => ({
          line: ((d.range && d.range.start && d.range.start.line) || 0) + 1,
          severity: d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info",
          message: d.message || "",
        }))
        .filter((d) => d.line > 0);
      setDiags(mapped);
      setMsg(mapped.length ? mapped.length + " 条诊断" : "");
      setTimeout(() => setMsg(""), 2500);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.path]);

  /** 当前光标在代码里的绝对偏移 + 行列（1-based） */
  const caret = () => {
    const pre = ref.current;
    if (!pre) return null;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!pre.contains(range.startContainer)) return null;
    const before = range.cloneRange();
    before.selectNodeContents(pre);
    before.setEnd(range.startContainer, range.startOffset);
    const text = before.toString();
    const offset = text.length;
    const upto = (pre.innerText || "").slice(0, offset);
    const line = upto.split("\n").length;
    const col = offset - upto.lastIndexOf("\n");
    return { offset, line, col };
  };

  /** 鼠标位置 → 行列（用于悬停） */
  const pointToPos = (x, y) => {
    const pre = ref.current;
    if (!pre) return null;
    let range = null;
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(x, y);
    if (!range) return null;
    const before = range.cloneRange();
    before.selectNodeContents(pre);
    before.setEnd(range.startContainer, range.startOffset);
    const offset = before.toString().length;
    const upto = (pre.innerText || "").slice(0, offset);
    return { offset, line: upto.split("\n").length, col: offset - upto.lastIndexOf("\n") };
  };

  const doHover = async (x, y) => {
    const pos = pointToPos(x, y);
    if (!pos || !file) return setHover(null);
    const r = await ask("lsp", { action: "hover", file: file.path, line: pos.line, column: pos.col });
    const res = r?.data?.result;
    const val = res?.result?.contents?.value || res?.contents?.value || (typeof res?.contents === "string" ? res.contents : "");
    if (!val) return setHover(null);
    setHover({ x, y, text: val });
  };

  const doDefinition = async () => {
    const pos = caret();
    if (!pos || !file) return;
    const r = await ask("lsp", { action: "definition", file: file.path, line: pos.line, column: pos.col });
    const res = r?.data?.result;
    const out = res?.result ?? res;
    const loc = Array.isArray(out) ? out[0] : out;
    if (!loc) return setMsg("没有找到定义");
    const uri = loc.targetUri || loc.uri || "";
    const line = (loc.targetRange || loc.range)?.start?.line ?? 0;
    const path = decodeURIComponent(String(uri).replace(/^file:\/\/\/?/, "")).replace(/\//g, "\\");
    const rd = await ask("readFile", { path });
    if (!rd?.data) return setMsg("无法打开定义所在文件");
    await ask("fileOpen", { path });
    if (onOpenFile) onOpenFile({ path, name: path.split(/[\\/]/).pop(), text: rd.data.text || "", tooBig: false, line: line + 1 });
  };

  const doCompletion = async () => {
    const pos = caret();
    if (!pos || !file) return;
    const r = await ask("lsp", { action: "completion", file: file.path, line: pos.line, column: pos.col });
    const res = r?.data?.result;
    const out = res?.result ?? res;
    const items = Array.isArray(out) ? out : out?.items || [];
    if (!items.length) return setMsg("没有补全项");
    const sel = window.getSelection();
    const rect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    setComps({
      x: rect ? rect.left : 120,
      y: rect ? rect.bottom + 4 : 120,
      items: items.slice(0, 50).map((it) => ({ label: it.label, insert: it.insertText || it.label, detail: it.detail || "" })),
    });
  };

  const insertCompletion = (it) => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(it.insert);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    setComps(null);
  };

  const runDiagnostics = useCallback(async (text) => {
    if (!file) return;
    const r = await ask("lsp", { action: "diagnostics", file: file.path, text });
    const out = r?.data?.result;
    const items = (out && out.items) || [];
    const mapped = items.map((d) => {
      const sev = d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info";
      const line = (d.range?.start?.line ?? 0) + 1;
      return { line, severity: sev, message: d.message || "" };
    }).filter((d) => d.line > 0);
    setDiags(mapped);
  }, [file?.path]);

  const save = async () => {
    if (!ref.current) return;
    const text = (ref.current.innerText || "").replace(/\u00a0/g, " ");
    const r = await ask("fileSave", { text });
    const ok = r?.data?.ok;
    setMsg(ok ? "已保存" : "保存失败：" + (r?.data?.error || "未知错误"));
    setTimeout(() => setMsg(""), 1500);
    if (ok) {
      await fetchHtml(text);
      runDiagnostics(text);   // 保存后自动诊断（对应 C# 的 ScheduleDiagnostics）
    }
  };

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); save(); }
      if ((e.ctrlKey || e.metaKey) && e.key === " ") { e.preventDefault(); doCompletion(); }
      if (e.key === "F12") { e.preventDefault(); doDefinition(); }
      if (e.key === "Escape") { setComps(null); setHover(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!file) {
    return <div className="empty" style={{ padding: 16, textAlign: "center" }}>在「文件」里点一个文件，代码会显示在这里</div>;
  }

  return (
    <>
      <div className="pane-tools">
        <span className="pane-file" title={file.path}>{file.name}</span>
        {file.live ? (
          <span className="live-badge" title="AI 正在写入这个文件，内容会实时刷新">
            <span className="live-dot" />实时生成中
          </span>
        ) : null}
        {file.truncated ? (
          <span className="live-truncated" title="单文件实时预览有上限，完整内容以落盘文件为准">
            预览已截断{file.chars ? ` · ${file.chars} 字符` : ""}
          </span>
        ) : null}
        <span className={"hint" + (msg.startsWith("保存失败") ? " bad" : "")}>
          {msg || (file.line ? "第 " + file.line + " 行 · 可直接编辑" : "直接改 · Ctrl+S 保存 · Ctrl+Space 补全 · F12 跳转")}
        </span>
      </div>
      <div className="pane-scroll code-scroll-wrap" ref={scrollRef} onScroll={onCodeScroll}>
        {diags.length ? (
          <div className="code-gutter">
            {diags.map((d, i) => (
              <span
                key={i}
                className={"gut-mark " + d.severity}
                style={{ top: (d.line - 1) * 20 }}
                title={d.severity + " 第 " + d.line + " 行: " + d.message}
              />
            ))}
          </div>
        ) : null}
        {file.tooBig ? (
          <div className="empty">文件超过 512KB，暂不支持编辑</div>
        ) : (
          <pre
            ref={ref}
            className="code-pre code-hl code-live"
            contentEditable
            suppressContentEditableWarning
            spellCheck={false}
            onBlur={save}
            onMouseMove={(e) => {
              if (hoverTimer.current) clearTimeout(hoverTimer.current);
              const { clientX, clientY } = e;
              hoverTimer.current = setTimeout(() => doHover(clientX, clientY), 600);
            }}
            onMouseLeave={() => { setHover(null); if (hoverTimer.current) clearTimeout(hoverTimer.current); }}
            onMouseDown={(e) => { if (e.ctrlKey) { e.preventDefault(); } }}
            onClick={(e) => { if (e.ctrlKey) doDefinition(); }}
            onKeyDown={(e) => {
              if (e.key === "Tab") { e.preventDefault(); document.execCommand("insertText", false, "    "); }
            }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </div>
      {diags.length ? (
        <div className="code-diag-list">
          {diags.slice(0, 12).map((d, i) => (
            <div key={i} className={"code-diag " + d.severity}>
              <span className="code-diag-pos">第 {d.line} 行</span>
              <span className="code-diag-msg">{d.message}</span>
            </div>
          ))}
        </div>
      ) : null}
      {hover ? (
        <div className="lsp-hover" style={{ left: Math.min(hover.x, window.innerWidth - 460), top: hover.y + 14 }}>
          <pre>{hover.text.slice(0, 1200)}</pre>
        </div>
      ) : null}
      {comps ? (
        <div className="lsp-comps" style={{ left: Math.min(comps.x, window.innerWidth - 320), top: comps.y }}>
          {comps.items.map((it, k) => (
            <button key={k} className="lsp-comp" onClick={() => insertCompletion(it)} title={it.detail}>
              <span className="lsp-comp-label">{it.label}</span>
              <span className="lsp-comp-detail">{it.detail}</span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}


/** 环形计量盘粒子流：各弧段末端沿切向发射能量微粒，绕环漂移、相位闪烁，
 *  密度随模型占比加权；粒子被束缚在弧带附近，飘出环带即消亡。
 *  （上限 ~40 粒、30fps 节流、页面隐藏暂停、reduced-motion 静帧） */
function DialParticles({ segs }) {
  const ref = useRef(null);
  const segsRef = useRef(segs);
  segsRef.current = segs;

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = 0;
    let stop = false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const parts = [];
    const RADIUS = 52 / 148; // 弧半径（viewBox 148 归一化）
    const CIRC = 2 * Math.PI * 52;
    // 按占比加权随机选一段，从其弧端沿切向发射
    const spawn = () => {
      const segsNow = segsRef.current || [];
      if (!segsNow.length) return;
      const total = segsNow.reduce((a, s) => a + s.pct, 0) || 1;
      let pick = Math.random() * total;
      let seg = segsNow[0];
      for (const s of segsNow) {
        pick -= s.pct;
        if (pick <= 0) { seg = s; break; }
      }
      const endA = ((seg.off + seg.len) / CIRC) * Math.PI * 2; // 弧端极角（3 点钟起，顺时针）
      const a = endA + (Math.random() - 0.5) * 0.14;
      const rr = RADIUS + (Math.random() - 0.5) * 0.055;
      const speed = 0.005 + Math.random() * 0.011;
      parts.push({
        x: 0.5 + rr * Math.cos(a),
        y: 0.5 + rr * Math.sin(a),
        vx: -Math.sin(a) * speed, // 顺时针切向初速
        vy: Math.cos(a) * speed,
        r: 0.35 + Math.random() * 0.85,
        life: 1,
        decay: 0.016 + Math.random() * 0.02,
        ph: Math.random() * Math.PI * 2,
        hue: seg.hue,
      });
    };
    const draw = (t) => {
      if (stop) return;
      if (!reduced && t - last < 33) {
        raf = requestAnimationFrame(draw);
        return;
      }
      last = t;
      const w = cv.clientWidth || 10;
      const h = cv.clientHeight || 10;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      const segsNow = segsRef.current || [];
      const cap = Math.min(40, segsNow.length * 12);
      ctx.clearRect(0, 0, w, h);
      if (!reduced && segsNow.length && parts.length < cap) {
        spawn();
        if (Math.random() < 0.55 && parts.length < cap) spawn();
      }
      for (let i = parts.length - 1; i >= 0; i--) {
        const q = parts[i];
        q.ph += 0.2;
        // 速度向切向收敛：粒子沿环带绕行而非飞散
        const dx = q.x - 0.5;
        const dy = q.y - 0.5;
        const dist = Math.hypot(dx, dy) || 1;
        q.vx += (-dy / dist * 0.014 - q.vx) * 0.055;
        q.vy += (dx / dist * 0.014 - q.vy) * 0.055;
        q.x += q.vx;
        q.y += q.vy;
        q.life -= q.decay;
        if (q.life <= 0 || dist > RADIUS + 0.1) {
          parts.splice(i, 1);
          continue;
        }
        const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(q.ph));
        ctx.beginPath();
        ctx.arc(q.x * w, q.y * h, q.r, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${q.hue}, 85%, 44%, ${0.65 * q.life * tw})`;
        ctx.fill();
      }
      if (!reduced) raf = requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    const vis = () => {
      if (document.hidden) cancelAnimationFrame(raf);
      else if (!reduced && !stop) raf = requestAnimationFrame(draw);
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", vis);
    };
  }, []);

  return <canvas ref={ref} className="ov-dial-spark" aria-hidden="true" />;
}

/** 概览：点击「概览」按钮原位展开为悬浮数据卡（FLIP 内联 px + 科技感粒子面板） */
function OverviewCard({ cards, from, onClose }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const cardRef = useRef(null);
  const [data, setData] = useState(null);

  useEffect(() => {
    if (cardRef.current) void cardRef.current.offsetWidth; // 强制静默态提交
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setOpen(true));
    });
    const onKey = (e) => e.key === "Escape" && beginClose();
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const beginClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (!from) {
      onClose();
      return;
    }
    setClosing(true);
    setOpen(false);
    setTimeout(onClose, 460);
  }, [from, onClose]);

  // 用量数据：宿主就绪走 bridge，未就绪用「按模型名种子」的稳定演示数据
  useEffect(() => {
    const load = () => ask("usageStats").then((r) => r?.data && setData(r.data));
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, []);

  const seed = (s) => {
    let h = 7;
    for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) % 9973;
    return h;
  };
  const mock = (() => {
    const rows = (cards || []).map((c) => {
      const v = 8 + (seed(c.id || c.name) % 130); // K
      return { name: c.name, total: v + "K", v };
    });
    const sum = rows.reduce((a, b) => a + b.v, 0) || 1;
    rows.forEach((b) => {
      b.width = Math.max(4, Math.round((b.v / sum) * 100));
      b.share = Math.round((b.v / sum) * 100) + "%";
    });
    return { rows, sum };
  })();

  const fmt = (n) => {
    const v = Number(n) || 0;
    if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + "M";
    if (v >= 1000) return (v / 1000).toFixed(1) + "K";
    return String(v);
  };
  const live = !!data?.hasData;
  const today = data?.today || { total: 0, input: 0, output: 0, requests: 0 };
  const bars = live
    ? (data.agents || []).map((a) => ({
        name: a.name,
        total: fmt(a.tokens),
        v: a.tokens,
        width: Math.max(3, a.share || 0),
        share: (a.share || 0).toFixed(1) + "%",
        tokensText: fmt(a.tokens) + " tokens",
        // 思维链 token：推理模型的思考按输出计费，
        // 占比高说明钱主要花在"想"上而不是"写"上。
        thinking: Number(a.thinking || 0),
      }))
    : mock.rows;
  const totalText = live ? fmt(today.total) : (mock.sum >= 1000 ? (mock.sum / 1000).toFixed(2) + "K" : String(mock.sum));
  const thinkTotal = Number(today.thinking || data?.thinkingTotal || 0);
  const subtitle = live
    ? `今日 ${today.requests} 次请求 · 输入 ${fmt(today.input)} / 输出 ${fmt(today.output)}` +
      (thinkTotal > 0 ? ` · 其中思维链 ${fmt(thinkTotal)}` : "") +
      (data?.estimated ? " · 按字符估算" : "")
    : "还没有用量数据 · 发一条消息后这里开始统计";
  const HUES = [188, 152, 262, 42, 328, 210];
  const delta = live ? Number(data?.deltaPct || 0) : 0;
  const [ts, setTs] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setTs(new Date()), 3000);
    return () => clearInterval(t);
  }, []);

  // 环形计量盘分段：各模型按占比分配弧长（留 3px 段间隙）
  const R = 52;
  const CIRC = 2 * Math.PI * R;
  const segs = (() => {
    const vals = bars.map((b, i) => ({ pct: Math.max(2, b.width || 0), hue: HUES[i % HUES.length] }));
    const sum = vals.reduce((a, s) => a + s.pct, 0) || 1;
    let acc = 0;
    return vals.map((s) => {
      const len = Math.max(5, (s.pct / sum) * CIRC - 3);
      const seg = { ...s, len, off: acc };
      acc += (s.pct / sum) * CIRC;
      return seg;
    });
  })();

  // 高度贴合内容：固定高会在 body 下方留下大片空白。在展开宽度下实测内容
  // 自然高度（useLayoutEffect 保证测量发生在绘制前，静默态不闪动），行数变化时重测
  const [natH, setNatH] = useState(0);
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const prevW = el.style.width;
    const prevH = el.style.height;
    el.style.width = Math.min(400, (window.innerWidth || 1200) * 0.9) + "px";
    el.style.height = "auto";
    const h = el.offsetHeight;
    el.style.width = prevW;
    el.style.height = prevH;
    setNatH((old) => (old === h ? old : h));
  }, [bars.length]);

  // FLIP 几何：布局一次到位（固定最终矩形），生长动画全靠 GPU 合成的 transform——
  // 静默态把整卡压缩回按钮矩形（origin 左下角），展开即向「右上斜向」长大，缩回互为逆过程
  let style;
  let startT = "none";
  if (from) {
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const w = Math.min(400, vw * 0.9);
    const h = Math.min(natH || 226, vh * 0.84); // 展开高 = 内容自然高，不留底部空白
    const left = Math.max(12, Math.min(from.left, vw - w - 12));
    const top = Math.max(12, Math.min(from.top - h + 6, vh - h - 12)); // 向上生长，空间不够再下压
    style = { left, top, width: w, height: h };
    startT = `translate(${from.left - left}px, ${from.top + from.height - (top + h)}px) scale(${from.width / w}, ${from.height / h})`;
    // 圆角补偿：静默态压扁后要正好渲染出按钮的 12px 圆角（水平/垂直缩放比不同，用 slash 语法分别除）；
    // 展开态圆角与外层框架大卡（.grid，r-lg=18px）一模一样
    style.borderRadius = open
      ? "var(--r-lg)"
      : `${(12 / (from.width / w)).toFixed(2)}px / ${(12 / (from.height / h)).toFixed(2)}px`;
  }

  return (
    <div className={"ov-mask" + (closing ? " closing" : "")} onClick={beginClose}>
      <div
        ref={cardRef}
        className={"ov-card" + (open ? " open" : "")}
        style={{ ...style, transform: open ? "none" : startT, transformOrigin: "left bottom" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 静默态镜像层：与信号图标按钮外观完全一致，实现按钮原地长大的无感顶替 */}
        <span className="ov-ghost" aria-hidden="true">
          <svg className="sig-ico" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="1.6" y="9.6" width="2.6" height="4.4" rx="1.3" fill="currentColor" />
            <rect x="6.7" y="6.4" width="2.6" height="7.6" rx="1.3" fill="currentColor" />
            <rect x="11.8" y="3.2" width="2.6" height="10.8" rx="1.3" fill="currentColor" />
          </svg>
        </span>

        <header className="ov-head">
          <span className="ov-title">TOKENS 计量</span>
          <span className={"ov-live" + (live ? "" : " off")}>
            <i aria-hidden="true" />{live ? "LIVE" : "暂无数据"}
          </span>
          <button className="x ov-x" onClick={beginClose} title="关闭">✕</button>
        </header>

        <div className="ov-body">
          {/* 左：环形计量盘（60 刻度环 + 各模型分段弧 + 弧端粒子流 + 环心读数） */}
          <div className="ov-dial" aria-hidden="true">
            <svg viewBox="0 0 148 148">
              <g className="ov-ticks">
                {Array.from({ length: 60 }, (_, i) => {
                  const a = (i * 6 * Math.PI) / 180;
                  const r1 = i % 5 === 0 ? 69 : 71;
                  const r2 = 74;
                  return (
                    <line
                      key={i}
                      x1={74 + r1 * Math.sin(a)}
                      y1={74 - r1 * Math.cos(a)}
                      x2={74 + r2 * Math.sin(a)}
                      y2={74 - r2 * Math.cos(a)}
                    />
                  );
                })}
              </g>
              <g className="ov-arcs">
                {segs.map((s, i) => (
                  <circle
                    key={i}
                    cx="74"
                    cy="74"
                    r={R}
                    fill="none"
                    stroke={`hsl(${s.hue}, 85%, 46%)`}
                    strokeWidth="10"
                    strokeDasharray={`${s.len} ${CIRC - s.len}`}
                    strokeDashoffset={-s.off}
                    strokeLinecap="round"
                  />
                ))}
              </g>
            </svg>
            <DialParticles segs={segs} />
            <div className="ov-hub">
              <div className="ov-big">{totalText}</div>
              <div className="ov-hublabel">TOKENS · 今日</div>
              {data?.yesterday?.total > 0 ? (
                <div className={"ov-delta " + (delta >= 0 ? "up" : "down")}>
                  {delta >= 0 ? "▲" : "▼"} {Math.abs(delta)}% 较昨日
                </div>
              ) : (
                <div className="ov-delta flat">{live ? "今日累计" : "等待数据"}</div>
              )}
            </div>
          </div>

          {/* 右：模型清单（图例 + 名称 + 大占比 + 细进度条） */}
          <div className="ov-list">
            {bars.map((b, i) => {
              const hue = HUES[i % HUES.length];
              const pct = Math.max(3, Math.min(100, b.width || 0));
              return (
                <div className="ov-row" key={b.name} style={{ animationDelay: 400 + i * 60 + "ms" }}>
                  <div className="ov-rowtop">
                    <span className="ov-legend" style={{ "--h": hue }} />
                    <span className="ov-name">{b.name}</span>
                    <span className="ov-tokens">
                      {b.tokensText || b.total || ""}
                      {b.thinking > 0 ? (
                        <span className="ov-think" title="思维链 token（推理模型的思考，按输出计费）">
                          思 {fmt(b.thinking)}
                        </span>
                      ) : null}
                    </span>
                    <span className="ov-pct">{b.share}</span>
                  </div>
                  <div className="ov-trackbox">
                    <div className="ov-track">
                      <div className="ov-fill" style={{ width: pct + "%", "--h": hue }} />
                    </div>
                  </div>
                </div>
              );
            })}
            {!bars.length && <div className="ov-empty">暂无模型用量数据</div>}
          </div>
        </div>

        <footer className="ov-foot">
          <span>{subtitle}</span>
          <span className="ov-time">UPDATED {ts.toLocaleTimeString("zh-CN", { hour12: false })}</span>
        </footer>
      </div>
    </div>
  );
}


/** 身份库（独立面板）：身份卡 = 一段可复用的角色设定 */
/**
 * 内嵌终端（2026-11-06）
 *
 * 用户要求：终端不是弹窗，要贴在「文件 / 代码」区域下方。
 * 所以这里只做内容，不带遮罩、不带 sheet —— 由 stage-pane 决定它挂在哪。
 */
function DockTerminal({ onClose, wsPath = "" }) {
  const [items, setItems] = useState([]);
  const [sel, setSel] = useState(0);
  const [showShell, setShowShell] = useState(false);   // 真终端默认不自动开（先给日志，点 Shell 才连 PTY）
  const [msg, setMsg] = useState("");
  const [auto, setAuto] = useState(true);
  // ★ 可调高度（2026-11-06）：默认 300px，拖上边缘可以往上拉，记在 localStorage
  const [height, setHeight] = useState(() => {
    const n = Number(window.localStorage?.getItem("at.dockTermH"));
    return Number.isFinite(n) && n >= 160 ? n : 300;
  });
  const dragRef = useRef(null);
  const onGripDown = (e) => {
    e.preventDefault();
    dragRef.current = { y: e.clientY, h: height };
    const move = (ev) => {
      const d = dragRef.current;
      if (!d) return;
      const next = Math.min(760, Math.max(160, d.h + (d.y - ev.clientY)));
      setHeight(next);
    };
    const up = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      try {
        window.localStorage?.setItem("at.dockTermH", String(heightRef.current));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const heightRef = useRef(height);
  heightRef.current = height;

  // 打开过的地址记下来，避免每次轮询都弹浏览器
  const openedUrls = useRef(new Set());
  const pull = async () => {
    const r = await ask("runStatus");
    if (r?.error) {
      setMsg("当前后端版本较旧，重启应用后这里才能显示运行输出");
      return;
    }
    const list = (r?.data?.items || []).slice();
    setItems(list);
    // ★ 发现 dev server 地址就自动开浏览器（2026-11-08）
    for (const it of list) {
      const u = String(it?.url || "").trim();
      if (!u || openedUrls.current.has(u)) continue;
      openedUrls.current.add(u);
      try {
        window.agentTeams?.app?.openExternal?.(u);
      } catch {
        /* 浏览器打不开就算了 */
      }
    }
  };

  useEffect(() => {
    pull();
    if (!auto) return undefined;
    const t = setInterval(pull, 1500);
    return () => clearInterval(t);
  }, [auto]);

  const cur = items[sel] || null;
  // ★ 从输出里认出"本地地址"（2026-11-06）
  //
  // 用户踩过的坑：项目 vite 被别的东西占了 5173，实际起在 5174，
  // 他去开 5173 看到的是 Agent Teams 自己的界面 —— 以为"跑的不是我的项目"。
  // 所以把日志里的 Local:/http://localhost:PORT 抓出来，直接在头部给个可点的地址。
  const url = (() => {
    const t = String(cur?.tail || '');
    const hits = t.match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+\/?/g);
    return hits && hits.length ? hits[hits.length - 1] : '';
  })();

  return (
    <div className="dock-term" style={{ height }}>
      <div className="dock-term-grip" title="拖动调整终端高度" onMouseDown={onGripDown} />
      <div className="dock-term-head">
        <span className="dock-term-title">终端</span>
        <div className="dock-term-tabs">
          {/* 真终端页签：背后是 node-pty，可输入、有颜色 */}
          <button
            className={"dock-term-tab" + (showShell ? " on" : "")}
            onClick={() => setShowShell(true)}
            title="真终端（可输入命令）"
          >
            <span className={"term-dot" + (showShell ? " live" : "")} />
            Shell
          </button>
          {items.map((it, i) => (
            <button
              key={it.pid + it.label}
              className={"dock-term-tab" + (i === sel ? " on" : "")}
              onClick={() => { setSel(i); setShowShell(false); }}
              title={it.log || ""}
            >
              <span className={"term-dot" + (it.alive ? " live" : "")} />
              {it.label}
              {!it.alive ? <span className="dock-term-dead">已退出</span> : null}
            </button>
          ))}
          {!items.length ? <span className="dock-term-empty">还没有启动进程 —— 在「文件」里点「运行」</span> : null}
        </div>
        {url ? (
          <a
            className="dock-term-url"
            href={url}
            title={"在浏览器打开 " + url}
            onClick={(e) => {
              e.preventDefault();
              try {
                window.open(url, "_blank");
              } catch {
                /* ignore */
              }
            }}
          >
            {url.replace(/^https?:\/\//, "").replace(/\/$/, "")} ↗
          </a>
        ) : null}
        <button className="dock-term-btn" onClick={pull} title="立即刷新一次">刷新</button>
        <button
          className="dock-term-btn danger"
          title="停止全部进程"
          onClick={async () => {
            const r = await ask("fileStop");
            setMsg(r?.data?.ok ? "已停止全部" : "没有在跑的进程");
            setTimeout(pull, 400);
          }}
        >
          停止
        </button>
        <button className="dock-term-btn icon" title="收起终端" onClick={onClose}>
          ✕
        </button>
      </div>
      {showShell ? (
        // 真终端：背后是 node-pty 的 shell，可输入命令、有 ANSI 颜色
        <div className="dock-term-pty">
          <PtyTerminal cwd={wsPath} height={Math.max(120, height - 70)} />
        </div>
      ) : (
        <pre className="dock-term-out">{cur ? (cur.tail || "（等待输出…）") : msg || "选择一个进程查看输出"}</pre>
      )}
    </div>
  );
}

/**
 * 终端面板（2026-11-06）
 *
 * 用户要求："做一个终端窗口页面" —— 把 Release/data/run-*.log 的内容
 * 直接在界面里看，不用去翻文件夹。
 *
 * 数据来自后端 runStatus：当前跑起来的进程（pid / 标签 / 是否存活）+ 各自动日志尾部。
 * 每 1.5 秒拉一次，相当于 tail -f。
 */
function TerminalPanel({ onClose }) {
  const [items, setItems] = useState([]);
  const [sel, setSel] = useState(0);
  const [msg, setMsg] = useState("");
  const [auto, setAuto] = useState(true);

  const pull = async () => {
    const r = await ask("runStatus");
    if (r?.error) {
      // 后端还是旧版本（没有 runStatus）时别显示"没有进程"，要给可执行的提示
      setMsg("当前后端版本较旧，重启应用后这里才能显示运行输出");
      return;
    }
    const list = (r?.data?.items || []).slice();
    setItems(list);
  };

  useEffect(() => {
    pull();
    if (!auto) return;
    const t = setInterval(pull, 1500);
    return () => clearInterval(t);
  }, [auto]);

  const cur = items[sel] || null;

  const stopAll = async () => {
    const r = await ask("fileStop");
    setMsg(r?.data?.ok ? "已停止全部进程" : "当前没有在跑的进程");
    setTimeout(pull, 400);
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet term-sheet" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>终端 · 运行输出</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>

        <div className="term-wrap">
          <aside className="term-list">
            {items.length === 0 ? (
              <div className="term-empty">还没有启动任何进程。<br />在「文件」面板里点「运行」，这里就会显示输出。</div>
            ) : (
              items.map((it, i) => (
                <button
                  key={it.pid + it.label}
                  className={"term-item" + (i === sel ? " on" : "")}
                  onClick={() => setSel(i)}
                  title={it.log || ""}
                >
                  <span className={"term-dot" + (it.alive ? " live" : "")} />
                  <span className="term-label">{it.label}</span>
                  <span className="term-pid">{it.pid}</span>
                </button>
              ))
            )}
          </aside>

          <pre className="term-out">
            {cur ? (cur.tail || "（这个进程还没有输出）") : "选择左边的进程查看输出"}
          </pre>
        </div>

        <footer className="term-foot">
          <label className="term-auto">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            自动刷新
          </label>
          <button className="ws-pick sm" onClick={pull}>刷新</button>
          <button className="ws-pick sm del" onClick={stopAll}>停止全部</button>
          <span className="term-msg">{msg}</span>
        </footer>
      </div>
    </div>
  );
}

function IdentityPanel({ onClose, onRefresh }) {
  const [zoomCard, setZoomCard] = useState(null);   // 原地展开的卡片
  const [zoomOpen, setZoomOpen] = useState(false);  // 两段式：先出现在原位，再放大
  const [zoomRule, setZoomRule] = useState("");     // 卡片里直接改的规则文档
  const [zoomSkill, setZoomSkill] = useState("");   // 卡片里直接改的 skill 列表
  const [zoomRect, setZoomRect] = useState(null);   // 动画起点（卡片矩形）
  const [refreshing, setRefreshing] = useState(false);
        const [refreshingSkill, setRefreshingSkill] = useState(false); // 正在从磁盘刷新（按钮图标转圈）
  const [syncMsg, setSyncMsg] = useState("");
  const [cards, setCards] = useState([]);
  const [name, setName] = useState("");
  const [rules, setRules] = useState("");   // 规则文档内容
  const [docNames, setDocNames] = useState([]);  // 已导入的规则文档文件名
  const [skill, setSkill] = useState("");       // 手动输入/已选 skill（逗号分隔）
  const [localSkills, setLocalSkills] = useState([]); // 本机扫描到的 skill
  const [msg, setMsg] = useState("");
  const [editing, setEditing] = useState(null);        // 正在编辑的身份卡（null=新建）

  // 与「新建团队」完全同款的一套：按钮 → 卡片 → 按钮
  const [creating, setCreating] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [btnRect, setBtnRect] = useState(null);
  const btnRef = useRef(null);
  const cardRef = useRef(null);

  const load = useCallback(async () => {
    const r = await ask("identityCards");
    const raw = r?.data?.items || [];
    setCards(raw.map((x) => ({ id: x.Id || x.id, name: x.Name || x.name || "未命名", prompt: x.Prompt || x.prompt || "" })));
  }, []);
  useEffect(() => { load(); }, [load]);

  const loadSkills = async () => {
    try {
      const list = await window.agentTeams?.skills?.list?.([]);
      const arr = Array.isArray(list) ? list : [];
      setLocalSkills(arr);
      return arr;
    } catch {
      setLocalSkills([]);
      return [];
    }
  };

  // 重新扫描 skill（新放进目录的、刚导入的，点一下就能看到）
  const refreshSkills = async () => {
    const arr = await loadSkills();
    setMsg("已刷新：" + arr.length + " 个 skill");
    setTimeout(() => setMsg(""), 2000);
  };

  // 把已存的设定拆回「规则文档 / Skill」，供编辑时回填
  const parseCardPrompt = (raw) => {
    const text = String(raw || "");
    const skills = [...text.matchAll(/## Skill: ([^\n]+)/g)].map((m) => m[1].trim());
    const m = text.match(/## 规则文档\n([\s\S]*?)(?=\n## Skill: |$)/);
    if (m) return { rules: m[1].trim(), skill: skills.join(", ") };
    if (skills.length) return { rules: "", skill: skills.join(", ") };
    return { rules: text.trim(), skill: "" };
  };

  const startEdit = (card) => {
    const parsed = parseCardPrompt(card.prompt);
    setEditing(card);
    setName(card.name);
    setRules(parsed.rules);
    setDocNames(parsed.rules ? ["已有规则文档"] : []);
    setSkill(parsed.skill);
    setMsg("");
    loadSkills();
    const r = btnRef.current?.getBoundingClientRect?.();
    if (r) setBtnRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    setCreating(true);
  };

  const startCreate = () => {
    setEditing(null);
    setName(""); setRules(""); setDocNames([]); setSkill(""); setMsg("");
    loadSkills();
    const r = btnRef.current?.getBoundingClientRect?.();
    if (r) setBtnRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    setCreating(true);
  };
  useEffect(() => {
    if (!creating) { setCardOpen(false); return; }
    const t = setTimeout(() => setCardOpen(true), 20);
    return () => clearTimeout(t);
  }, [creating]);
  const closeMorph = () => {
    setClosing(true);
    setCardOpen(false);
    setTimeout(() => { setCreating(false); setClosing(false); }, 420);
  };

  // 导入文本文件到某个字段（规则文档 / skill）
  const importInto = async (kind) => {
    const fsApi = window.agentTeams?.fs;
    if (!fsApi?.pickFile) { setMsg("当前环境不支持选文件"); return; }
    const paths = await fsApi.pickFile({ multi: kind === "skill" });
    if (!paths || !paths.length) return;
    for (const p of paths) {
      const r = await fsApi.readText(p);
      if (!r?.ok) { setMsg(r?.error || "读取失败"); return; }
      if (kind === "rules") {
        setRules((prev) => (prev ? prev + "\n\n" : "") + r.text.trim());
        setDocNames((prev) => (prev.includes(r.name) ? prev : [...prev, r.name]));
      } else {
        // skill：把一个文件当作一个 skill 名（取文件名去扩展名），追加到逗号列表
        const base = String(r.name || p).replace(/\.[^.]+$/, "");
        setSkill((prev) => {
          const items = prev.split(",").map((x) => x.trim()).filter(Boolean);
          if (!items.includes(base)) items.push(base);
          return items.join(", ");
        });
      }
    }
    setMsg("已导入 " + paths.length + " 个文件");
    setTimeout(() => setMsg(""), 1500);
  };

  // 从任意位置导入 skill 文件：自动建成 ~/.dsh/skills/<name>/SKILL.md
  const importSkill = async () => {
    const fsApi = window.agentTeams?.fs;
    const skApi = window.agentTeams?.skills;
    if (!fsApi?.pickFile || !skApi?.importFiles) { setMsg("当前环境不支持导入 skill"); return; }
    const paths = await fsApi.pickFile({ multi: true });
    if (!paths || !paths.length) return;
    const res = await skApi.importFiles(paths);
    const ok = (res || []).filter((x) => x.ok).map((x) => x.name);
    const bad = (res || []).filter((x) => !x.ok);
    await loadSkills();
    if (ok.length) {
      setSkill((prev) => {
        const items = prev.split(",").map((x) => x.trim()).filter(Boolean);
        ok.forEach((n) => { if (!items.includes(n)) items.push(n); });
        return items.join(", ");
      });
    }
    setMsg(ok.length ? "已导入：" + ok.join("、") + (bad.length ? `（${bad.length} 个失败）` : "") : "导入失败：" + (bad[0]?.error || "未知错误"));
    setTimeout(() => setMsg(""), 2500);
  };

  const create = async () => {
    if (!name.trim()) { setMsg("先给身份卡起个名字"); return; }
    // 一张卡 = 规则文档 + 每个选中 skill 的完整 SKILL.md 正文（不截断）
    const names = skill.split(",").map((x) => x.trim()).filter(Boolean);
    const blocks = [];
    if (rules.trim()) blocks.push("## 规则文档\n" + rules.trim());
    for (const n of names) {
      const meta = localSkills.find((x) => x.name === n);
      let body = "";
      if (meta?.path) {
        const r = await window.agentTeams?.fs?.readText?.(meta.path);
        body = r?.ok ? r.text.trim() : "";
      }
      blocks.push(body ? "## Skill: " + n + "\n" + body : "## Skill: " + n);
    }
    const composed = blocks.join("\n\n");
    if (editing) {
      await ask("saveCard", { cardId: editing.id, name: name.trim(), prompt: composed });
    } else {
      await ask("saveCard", { name: name.trim(), prompt: composed });
    }
    setName(""); setRules(""); setDocNames([]); setSkill(""); setMsg(""); setEditing(null);
    closeMorph();
    load();
  };
  const del = async (id) => {
    if (!(await appConfirm("删除这张身份卡？"))) return;
    await ask("deleteCard", { cardId: id });
    load();
  };

  // 规则文档 / SKILL.md 在磁盘上改过后，点一下把这卡重新读一遍（并回填编辑框）
  const refreshCard = async (c, setRule, setSkill) => {
    try {
      const r = await ask("refreshCard", { cardId: c.id });
      const d = r?.data || {};
      const kb = d.bytes ? `（${Math.round(d.bytes / 1024)} KB）` : "";
      const fresh = await ask("identityCards");
      const hit = (fresh?.data?.items || []).find((x) => (x.Id || x.id) === c.id);
      if (hit && setRule) {
        const p = String(hit.Prompt || hit.prompt || "");
        const rm = p.match(/##\s*规则文档\n([\s\S]*?)(?=\n##\s*Skill:|$)/);
        const sm = p.match(/##\s*Skill:\s*([^\n]+)/);
        setRule((rm ? rm[1] : p).trim());
        if (setSkill) setSkill(sm ? sm[1].trim() : "");
      }
      setMsg(`已从磁盘重新读取「${c.name}」的规则与 Skill${kb}`);
      await load();
    } catch (e) {
      setMsg("刷新失败：" + String(e?.message || e).slice(0, 120));
    }
  };

  // 卡名 → 桌面规则文档文件名（和 backend refreshCard 的映射保持一致）
  const RULE_FILE_OF = {
    后端: "java-springboot-backend.md",
    前端: "vue-frontend.md",
    测试: "springboot-vue-testing.md",
    负责人: "springboot-vue-lead.md",
  };

  // 几何：按钮矩形 ↔ 居中的卡片矩形
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const cw = Math.min(560, vw * 0.86);
  const ch = Math.min(420, vh * 0.8);
  const cardRect = {
    left: Math.max(12, (vw - cw) / 2),
    top: Math.max(12, (vh - ch) / 2),
    width: cw,
    height: ch,
  };
  const shrink = closing || !cardOpen;
  const from = btnRect || cardRect;
  const geo = {
    position: "fixed",
    boxSizing: "border-box",
    margin: 0,
    padding: shrink ? 0 : "18px 20px",
    left: shrink ? from.left : cardRect.left,
    top: shrink ? from.top : cardRect.top,
    width: shrink ? from.width : cardRect.width,
    height: shrink ? from.height : cardRect.height,
    borderRadius: shrink ? 12 : 14,
    zIndex: 80,
    overflow: "hidden",
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet wide" style={{ height: "min(680px, 86vh)" }} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>身份库（{cards.length}）</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          <section>
            <h4>现有身份卡</h4>
            {cards.length ? (
              <div className="id-grid">
                {cards.map((c) => (
                  <div
                    className={"id-card id-card-edit" + (zoomCard && zoomCard.id === c.id ? " is-zoom-src" : "")}
                    key={c.id}
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setZoomRect({ left: r.left, top: r.top, width: r.width, height: r.height });
                      setZoomOpen(false);
                      setZoomCard(c);
                      {
                        const p = String(c.prompt || "");
                        const rm = p.match(/##\s*规则文档\n([\s\S]*?)(?=\n##\s*Skill:|$)/);
                        const sm = p.match(/##\s*Skill:\s*([^\n]+)/);
                        setZoomRule((rm ? rm[1] : p).trim());
                        setZoomSkill(sm ? sm[1].trim() : "");
                      }
                      // 展开后要能点 skill 胶囊 → 确保已扫描本机 skill
                      if (!localSkills.length) refreshSkills();
                      requestAnimationFrame(() => setZoomOpen(true));
                    }}
                    title="点击展开：规则文档 / Skill"
                  >
                    <span className="id-name">{c.name}</span>
                    <span className="id-skill">
                      {(() => {
                        const m = String(c.prompt || "").match(/##\s*Skill:\s*([^\n]+)/);
                        return m ? m[1].trim() : (c.prompt ? "有规则" : "空卡");
                      })()}
                    </span>
                    <button
                      className="id-del"
                      onClick={(e) => { e.stopPropagation(); del(c.id); }}
                      title="删除这张卡"
                    >✕</button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="hint">还没有身份卡 —— 点下面的「＋ 新建身份」</p>
            )}
          </section>

          <div className="nt-add-row">
            <p className="hint">身份卡在这里统一管理；团队里只负责给成员选卡</p>
            {!creating ? (
              <button ref={btnRef} className="ws-pick new-team-btn" onClick={startCreate}>＋ 新建身份</button>
            ) : null}
          </div>
        </div>
      </div>

      {zoomCard ? createPortal((
        <div
          className="idz-mask"
          onClick={(e) => {
            e.stopPropagation();          // 关键：portal 事件会沿 React 树冒泡，不拦住会把身份库一起关掉
            setZoomOpen(false);
            setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440);
          }}
        >
          <div
            className={"idz-card" + (zoomOpen ? " open" : " closing")}
            style={(() => {
              const vw = window.innerWidth, vh = window.innerHeight;
              const w = Math.min(470, vw - 40);
              const h = Math.min(392, vh - 40);
              // 原地向外放大：以被点卡片的中心为锚点，向四周撑开（不是飞到屏幕正中）
              const from = zoomRect || { left: (vw - w) / 2, top: (vh - h) / 2, width: w, height: h };
              const cx = from.left + from.width / 2;
              const cy = from.top + from.height / 2;
              const left = Math.max(12, Math.min(vw - w - 12, cx - w / 2));
              const top = Math.max(12, Math.min(vh - h - 12, cy - h / 2));
              const target = { left, top, width: w, height: h };
              const shrunk = !zoomRect || !zoomOpen;
              return {
                position: "fixed",
                left: shrunk ? from.left : target.left,
                top: shrunk ? from.top : target.top,
                width: shrunk ? from.width : target.width,
                height: shrunk ? from.height : target.height,
                padding: shrunk ? 0 : 18,
                borderRadius: shrunk ? 14 : 16,
              };
            })()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="idz-head">
              <span className="idz-name">{zoomCard.name}</span>
              <button
                className="idz-x"
                onClick={(e) => { e.stopPropagation(); setZoomOpen(false); setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440); }}
              >✕</button>
            </div>
            <div className="idz-field">
              <span className="idz-k">规则文档</span>
              {/* 规则文档以"文件"的形式呈现：文件名 + 大小，右边是刷新 */}
              <div className="idz-file">
                <span className="idz-file-ico" aria-hidden="true">📄</span>
                <span className="idz-file-name">
                  {RULE_FILE_OF[zoomCard.name] || `${zoomCard.name}.md`}
                </span>
                <span className="idz-file-size">
                  {zoomRule.trim() ? `${(zoomRule.trim().length / 1024).toFixed(1)} KB` : "空文件"}
                </span>
                <button
                  className={"idz-file-refresh" + (refreshing ? " busy" : "")}
                  title="规则文档改过了？点一下从磁盘重新读取"
                  disabled={refreshing}
                  onClick={async () => {
                    // 刷新本身几十毫秒就完了，让圈至少转够 600ms，眼睛才看得见"动了一下"
                    const t0 = Date.now();
                    setRefreshing(true);
                    try {
                      await refreshCard(zoomCard, setZoomRule, setZoomSkill);
                    } finally {
                      const rest = 600 - (Date.now() - t0);
                      if (rest > 0) await new Promise((r) => setTimeout(r, rest));
                      setRefreshing(false);
                    }
                  }}
                >
                  <span className="idz-spin" aria-hidden="true">↻</span>
                  {refreshing ? "刷新中…" : "刷新"}
                </button>
              </div>
              <textarea
                className="idz-rule-input"
                value={zoomRule}
                onChange={(e) => setZoomRule(e.target.value)}
                placeholder="粘贴或输入这个身份的规则文档"
                rows={5}
              />
            </div>
            <div className="idz-field">
              <span className="idz-k">Skill</span>
              <div className="idz-skill-row">
                <input
                  className="idz-skill-input"
                  value={zoomSkill}
                  onChange={(e) => setZoomSkill(e.target.value)}
                  placeholder="逗号分隔，如 springboot-backend"
                />
                <button
                  className={"idz-file-refresh" + (refreshingSkill ? " busy" : "")}
                  title="SKILL.md 改过了？点一下从磁盘重新读取（只刷新 Skill，不动你正在改的规则文档）"
                  disabled={refreshingSkill}
                  onClick={async () => {
                    const t0 = Date.now();
                    setRefreshingSkill(true);
                    try {
                      const names = zoomSkill.split(",").map((x) => x.trim()).filter(Boolean);
                      let bodies = "";
                      for (const n of names) {
                        const hit = localSkills.find((x) => x.name === n);
                        if (!hit?.path) continue;
                        try {
                          const rd = await window.agentTeams.fs.readText(hit.path);
                      const txt = typeof rd === "string" ? rd : (rd && rd.text) || "";
                          const body = String(txt || "").replace(/^---[\s\S]*?---\s*/, "").trim();
                          if (body) bodies += `\n\n### ${n}\n${body}`;
                        } catch (e) {}
                      }
                      const prompt =
                        `## 规则文档\n${zoomRule.trim()}\n\n## Skill: ${names.join(", ") || "(无)"}${bodies}`;
                      await ask("saveCard", { cardId: zoomCard.id, name: zoomCard.name, prompt });
                      onRefresh?.();
                    } finally {
                      const rest = 600 - (Date.now() - t0);
                      if (rest > 0) await new Promise((r) => setTimeout(r, rest));
                      setRefreshingSkill(false);
                    }
                  }}
                >
                  <span className="idz-spin" aria-hidden="true">↻</span>
                  {refreshingSkill ? "刷新中…" : "刷新"}
                </button>
              </div>
            </div>
            <div className="idz-chips">
              {localSkills.map((sk) => {
                const on = zoomSkill.split(",").map((x) => x.trim()).includes(sk.name);
                return (
                  <button
                    key={sk.name}
                    className={"id-skill" + (on ? " on" : "")}
                    onClick={() => {
                      const items = zoomSkill.split(",").map((x) => x.trim()).filter(Boolean);
                      setZoomSkill((on ? items.filter((x) => x !== sk.name) : [...items, sk.name]).join(", "));
                    }}
                  >{sk.name}</button>
                );
              })}
            </div>
            <div className="idz-acts">
              <button
                className="ws-pick sm"
                onClick={async () => {
                  const names = zoomSkill.split(",").map((x) => x.trim()).filter(Boolean);
                  let bodies = "";
                  for (const n of names) {
                    const hit = localSkills.find((x) => x.name === n);
                    if (!hit?.path) continue;
                    try {
                      const rd = await window.agentTeams.fs.readText(hit.path);
                      const txt = typeof rd === "string" ? rd : (rd && rd.text) || "";
                      const body = String(txt || "").replace(/^---[\s\S]*?---\s*/, "").trim();
                      if (body) bodies += `\n\n### ${n}\n${body}`;
                    } catch (e) {}
                  }
                  const prompt =
                    `## 规则文档\n${zoomRule.trim()}\n\n## Skill: ${names.join(", ") || "(无)"}${bodies}`;
                  await ask("saveCard", { cardId: zoomCard.id, name: zoomCard.name, prompt });
                  onRefresh?.();
                  setZoomOpen(false);
                  setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440);
                }}
              >
                保存
              </button>
              <button
                className="ws-pick sm"
                onClick={() => {
                  setZoomOpen(false);
                  setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440);
                }}
              >
                取消
              </button>
              <button
                className="ws-pick sm del"
                onClick={async () => {
                  const c = zoomCard;
                  setZoomOpen(false);
                  setTimeout(() => { setZoomCard(null); setZoomRect(null); }, 440);
                  await del(c.id);
                }}
              >
                删除
              </button>
            </div>
          </div>
        </div>
      ), document.body) : null}

      {creating ? createPortal((
        <div
          className="nt-mask open"
          onClick={(e) => {
            e.stopPropagation();   // 同上：只让卡片缩回，不关闭身份库面板
            closeMorph();
          }}
        >
          <div
            ref={cardRef}
            className={"new-team-card" + (cardOpen ? " open" : "") + (closing ? " closing" : "")}
            style={geo}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="nt-ghost" aria-hidden="true">＋ 新建身份</span>
            <div className={"nt-body" + (cardOpen ? " on" : "")}>
              <div className="id-form">
                <div className="row">
                  <span>名称</span>
                  <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：前端架构师" />
                </div>
                <div className="row id-form-body">
                  <span>规则文档</span>
                  <div className="id-doc-wrap">
                    <button className="id-import" onClick={() => importInto("rules")}>
                      {editing ? "导入替换" : "导入文档"}
                    </button>
                    {editing && rules ? (
                      <pre className="id-doc-preview" title="当前规则文档内容">{rules}</pre>
                    ) : null}
                    <div className="id-doc-list">
                      {docNames.length ? docNames.map((n) => (
                        <span className="id-doc" key={n}>📄 {n}</span>
                      )) : <span className="hint">还没导入（支持 .md / .txt 等文本）</span>}
                    </div>
                  </div>
                </div>
                <div className="row id-form-body">
                  <span>Skill</span>
                  <div className="id-skill-box">
                    <div className="id-skill-top">
                      <input
                        type="text"
                        value={skill}
                        onChange={(e) => setSkill(e.target.value)}
                        placeholder="可选：点下面的本机 skill，或手动输入逗号分隔的名字"
                      />
                      <button className="id-import" onClick={importSkill} title="从本机导入 SKILL.md">导入 Skill</button>
                      <button className="id-import id-refresh" onClick={refreshSkills} title="重新扫描 skill 目录">刷新</button>
                    </div>
                    <div className="id-skill-list">
                      {localSkills.length ? localSkills.map((sk) => {
                        const on = skill.split(",").map((x) => x.trim()).includes(sk.name);
                        return (
                          <button
                            key={sk.name}
                            className={"id-skill" + (on ? " on" : "")}
                            title={sk.description || sk.path}
                            onClick={() => {
                              const items = skill.split(",").map((x) => x.trim()).filter(Boolean);
                              const next = on ? items.filter((x) => x !== sk.name) : [...items, sk.name];
                              setSkill(next.join(", "));
                            }}
                          >{sk.name}</button>
                        );
                      }) : <span className="hint">本机没有扫描到 skill（~/.dsh/skills 等目录）</span>}
                    </div>
                  </div>
                </div>
                <div className="id-form-actions">
                  <span className="hint">{msg}</span>
                  <button className="ws-pick" onClick={closeMorph}>取消</button>
                  <button className="send" onClick={create}>{editing ? "保存修改" : "保存"}</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ), document.body) : null}
    </div>
  );
}

/** 新建团队（工作区快捷入口）：名称 / 头像 / 用途 / 成员（去身份卡，2026-11-09） */
function NewTeamPanel({ workspace, onClose, onCreated }) {
  const [agents, setAgents] = useState([]);
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState("👥");
  const [prompt, setPrompt] = useState("");
  const [picked, setPicked] = useState({});   // agentId -> true
  const [msg, setMsg] = useState("");

  useEffect(() => {
    (async () => {
      const a = await ask("agents");
      const list = (a?.data?.items || a?.data || []).map((x) => ({ id: x.id, name: x.name }));
      setAgents(list);
    })();
  }, []);

  const create = async () => {
    if (!name.trim()) { setMsg("先给团队起个名字"); return; }
    const ids = Object.keys(picked);
    const members = ids.map((agentId) => ({ agentId }));
    if (!members.length) { setMsg("至少选一个成员"); return; }
    const r = await ask("createTeam", {
      workspacePath: workspace?.path || "",
      name: name.trim(),
      avatar: avatar.trim() || "👥",
      prompt: prompt.trim(),
      members,
      hostAgentId: ids[0] || "",
    });
    if (r?.data?.ok) {
      onCreated?.();
      onClose?.();
    } else {
      setMsg(r?.error || r?.data?.error || "创建失败");
    }
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>新建团队{workspace?.name ? " · " + workspace.name : ""}</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          <label className="row">
            <span>头像</span>
            <input type="text" value={avatar} onChange={(e) => setAvatar(e.target.value)} maxLength={4} style={{ width: 60 }} />
            <span className="hint">填一个 emoji 或 1~2 个字</span>
          </label>
          <label className="row">
            <span>名称</span>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：前端攻坚组" />
          </label>
          <section>
            <h4>这个团队用来做什么（会作为团队共享提示）</h4>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="例如：负责 Vue3 + Vite 前端重构，产出可直接运行的代码与改动说明。"
            />
          </section>
          <section>
            <h4>成员（{Object.keys(picked).length} 人，第一个为负责人）</h4>
            <div className="member-picker">
              {agents.map((a) => (
                <label className="pick" key={a.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={Object.prototype.hasOwnProperty.call(picked, a.id)}
                    onChange={() => {
                      setPicked((p) => {
                        const n = { ...p };
                        if (Object.prototype.hasOwnProperty.call(n, a.id)) delete n[a.id];
                        else n[a.id] = true;
                        return n;
                      });
                    }}
                  />
                  <span>{a.name}</span>
                </label>
              ))}
              {!agents.length && <span className="hint">还没有 AI，先去 AI 页签添加</span>}
            </div>
          </section>
          <div className="row">
            <span className="hint">{msg}</span>
            <button className="send" onClick={create}>创建团队</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 群设置（v24.0）：名称 / 描述 / 共享提示 / 成员 */
function GroupPanel({ onClose, onSaved, groupId }) {
  const [cfg, setCfg] = useState(null);
  const [draft, setDraft] = useState(null);
  const [msg, setMsg] = useState("");

  const [cards, setCards] = useState([]);
  const [roles, setRoles] = useState({});

  useEffect(() => {
    ask("groupSettings").then((r) => {
      if (r?.data) {
        setCfg(r.data);
        setRoles(Object.fromEntries(((r.data.members || []).map((x) => [x.id, x.role || ""]))));
        setDraft({
          name: r.data.name,
          description: r.data.description,
          systemPrompt: r.data.systemPrompt,
          members: (r.data.members || []).map((x) => x.id),
          avatar: r.data.avatar || "",
          mode: r.data.mode || "Parallel",
          host: r.data.host || "",
        });
      }
    });
  }, []);

  const toggle = (id) => {
    setDraft((d) => {
      const has = d.members.includes(id);
      return { ...d, members: has ? d.members.filter((x) => x !== id) : [...d.members, id] };
    });
  };

  useEffect(() => {
    ask("team").then((r) => {
      const raw = r?.data?.cards || [];
      setCards(raw.map((c) => ({ id: c.Id || c.id, name: c.Name || c.name || "未命名", prompt: c.Prompt || c.prompt || "" })));
    });
  }, []);

  const save = async () => {
    await ask("saveGroup", {
      name: draft.name,
      description: draft.description,
      systemPrompt: draft.systemPrompt,
      members: draft.members,
      mode: draft.mode,
      hostAgentId: draft.host || "",
      avatar: draft.avatar || "",
    });
    setMsg("已保存");
    setTimeout(() => setMsg(""), 1200);
    onSaved?.();
  };

  const delTeam = async () => {
    const id = groupId || cfg?.id
    if (!id) return
    const nm = String(draft?.name || cfg?.name || "这个团队")
    if (
      !(await appConfirm(
        `彻底删除团队「${nm}」？\n\n它的对话、工单、记忆都会被清空，无法恢复。\n（工作区本身不会删，只会少一个团队）`,
      ))
    )
      return
    const r = await ask("deleteGroup", { groupId: id })
    if (r?.error || (r?.data && r.data.ok === false)) {
      setMsg("删除失败：" + String(r?.error || r?.data?.error || "未知原因"))
      return
    }
    onSaved?.()
    onClose?.()
  }

  const readonly = cfg?.kind === "work";

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>会话设置{cfg?.name ? " · " + cfg.name : ""}</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>

        {!draft ? (
          <div className="empty">读取中…</div>
        ) : (
          <div className="sheet-body">
            {readonly ? (
              <p className="hint">工作区会话的名称与成员跟随源群，这里只能改共享提示。</p>
            ) : null}

            <label className="row">
              <span>工作模式</span>
              <select
                value={draft.mode || "Parallel"}
                onChange={(e) => setDraft({ ...draft, mode: e.target.value })}
              >
                <option value="Parallel">并行 —— 每个 AI 同时答，最快</option>
                <option value="Sequential">串行 —— 一个接一个答，后者能看到前者</option>
                <option value="Host">主持人 —— 成员答完，负责人汇总</option>
                <option value="Team">团队 —— 负责人先出计划，成员按计划执行</option>
              </select>
            </label>

            {draft.mode === "Host" || draft.mode === "Team" ? (
              <label className="row">
                <span>负责人</span>
                <select
                  value={draft.host || ""}
                  onChange={(e) => setDraft({ ...draft, host: e.target.value })}
                >
                  <option value="">（默认第一个成员）</option>
                  {(cfg?.available || [])
                    .filter((a) => (draft.members || []).includes(a.id))
                    .map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                </select>
              </label>
            ) : null}

            <label className="row">
              <span>头像</span>
              <input
                type="text"
                value={draft.avatar || ""}
                disabled={readonly}
                placeholder="emoji / 图片 URL / data:image"
                onChange={(e) => setDraft({ ...draft, avatar: e.target.value })}
              />
            </label>

            <label className="row">
              <span>名称</span>
              <input
                type="text"
                value={draft.name}
                disabled={readonly}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>

            <label className="row">
              <span>描述</span>
              <input
                type="text"
                value={draft.description || ""}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </label>

            <section>
              <h4>群共享提示（拼到每个成员上下文）</h4>
              <textarea
                className="prompt-area"
                value={draft.systemPrompt || ""}
                placeholder="例如：回答尽量给出可执行步骤；涉及代码时给出完整文件路径。"
                onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
              />
            </section>

            <section>
              <h4>成员（{(draft.members || []).length}）</h4>
              <div className="member-picker">
                {(cfg?.available || []).map((a) => (
                  <label className="pick" key={a.id}>
                    <input
                      type="checkbox"
                      checked={draft.members.includes(a.id)}
                      disabled={readonly}
                      onChange={() => toggle(a.id)}
                    />
                    {a.name}
                  </label>
                ))}
                {(!cfg?.available || cfg.available.length === 0) && (
                  <span className="hint">还没有 AI</span>
                )}
              </div>
            </section>

            <div className="row">
              <span className="hint">{msg}</span>
              <button className="send ghost del-team" onClick={delTeam}>删除团队</button>
              <button className="send" onClick={save}>保存</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}


/** 群聊选择弹窗：从工作区卡片直接点选群聊（点选即完成，无需跳转页签） */
function PickGroupPanel({ groups, agents, current, onPick, onPickAgent, onDeleted, onClose }) {
  // 团队 = kind==='work'（2026-11-09 去身份卡：不再用 hasIdentity 判断）
  const isTeam = (g) => g.kind === "work";
  // 只列壳子（没绑工作区的模板）：已绑定的实例不出现，避免同一个团队重复显示
  // 团队壳子 = 工作区/群组里没绑工作区、也不是克隆实例的
  // 不再要求"必须有身份卡"——否则刚建好还没发卡的团队在弹窗里根本看不到
  // 团队（壳子）：同名只出现一张卡；已经绑到**当前工作区**的不再出现，
  // 绑到别的工作区仍然可以选（选中会给当前工作区克隆一份，互不影响）。
  // 团队 = 有成员 + 有身份卡 + 不是克隆实例（这才是"团队面板里的团队"）
  // 排掉：空工作区壳子(0卡0AI)、普通群聊(0卡)、克隆子团队(templateId)
  // 这里列的就是"壳子"（团队本身），和当前工作区绑没绑无关：
  // 选中后弹窗内容不变，只在「团队」页里给这个团队增加一条工作区实例。
  const byName = new Map();
  for (const g of groups || []) {
    // 2026-11-09：只认 kind==='work'。
    // 以前这里还带上了 kind==='group'（老数据团队也存 group），
    // 结果普通群聊（比如 "Test"）也被当成团队列进来。
    if (g.kind !== "work") continue;
    if (String(g.templateId || "").trim()) continue; // 克隆实例不是壳子
    if ((g.members || 0) <= 0) continue;
    const key = String(g.name || "").trim() || String(g.id);
    if (!byName.has(key)) byName.set(key, g);
  }
  const teamGroups = [...byName.values()];

  const Row = ({ id, name, sub, onPick: pick, isCur }) => (
    <button className={"pick-row" + (isCur ? " on" : "")} onClick={() => pick(id)}>
      <span className="pick-name">{name}</span>
      {sub ? <span className="pick-sub">{sub}</span> : null}
      {isCur ? <span className="pick-cur">当前</span> : null}
    </button>
  );

  return (
    <div className="sheet-mask pick-mask" onClick={onClose}>
      <div className="sheet sm" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>选择要放进这个工作区的团队</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          {/* 只有团队可以放进工作区（2026-11-09）：AI 与群聊不再列在这里 */}
          <div className="pick-cols">
            <div className="pick-col">
              <h4>团队<span className="pick-n">{teamGroups.length}</span></h4>
              <div className="pick-tiles">
                {teamGroups.map((g) => (
                  <div className="pick-tile-wrap" key={g.id}>
                    <button
                      className={"pick-tile" + (g.id === current ? " on" : "")}
                      onClick={() => onPick(g.id)}
                      title={g.ws || "未加入工作区"}
                    >
                      <GroupAvatar members={g.avatars || []} size={26} />
                      <span className="pt-name">{g.name}</span>
                      <span className="pt-sub">{(g.members || 0)} AI</span>
                      {/* 工作区 / 未绑定 标签只出现在「团队」页，弹窗里不显示（2026-11-08） */}
                    </button>
                    <button
                      className="pick-del"
                      title="彻底删除这个团队（含对话、工单、记忆）"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!(await appConfirm(`彻底删除团队「${g.name}」？\n\n它的对话、工单、记忆都会被清空，无法恢复。`))) return;
                        await ask("deleteGroup", { groupId: g.id });
                        onDeleted?.();
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                {!teamGroups.length ? <p className="hint">还没有团队</p> : null}
              </div>
            </div>

          </div>
        </div>
      </div>
    </div>
  );
}

/** 新建群聊（v26.1）：命名 + 勾选 AI 成员拉进群 */
function NewGroupPanel({ onClose, onCreated }) {
  const [name, setName] = useState("");
  const [agents, setAgents] = useState([]);
  const [picked, setPicked] = useState([]);

  useEffect(() => {
    ask("agents").then((r) => r?.data && setAgents(r.data));
  }, []);

  const toggle = (id) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const create = async () => {
    await ask("createGroup", { name: name || "新群聊", members: picked });
    onCreated?.();
    onClose();
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>新建群聊</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          <label className="row">
            <span>群名称</span>
            <input type="text" value={name} placeholder="例如：产品需求评审"
                   onChange={(e) => setName(e.target.value)} />
          </label>
          <section>
            <h4>拉 AI 成员进群（{picked.length}）</h4>
            <div className="member-picker">
              {agents.map((a) => (
                <label className="pick" key={a.id}>
                  <input type="checkbox" checked={picked.includes(a.id)} onChange={() => toggle(a.id)} />
                  {a.name}
                </label>
              ))}
              {agents.length === 0 && <span className="hint">还没有 AI，先去「AI」页签里新增一个</span>}
            </div>
          </section>
          <div className="row">
            <span className="hint">建好后可在「会话设置」里继续调整成员与共享提示</span>
            <button className="send" onClick={create}>创建群聊</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** AI 管理（v24.2）：列表 + 编辑表单 */
function AgentPanel({ onClose, pickName, embedded = false }) {
  const [list, setList] = useState([]);
  const [cur, setCur] = useState(null);
  const [msg, setMsg] = useState("");
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState("");
  const [fetching, setFetching] = useState(false);
  // 厂商目录：BaseUrl / 模型两个下拉框的数据源
  const [catalog, setCatalog] = useState([]);
  // 当前选中的厂商 id（'' = 未匹配任何厂商 / 手动自定义）
  const [vendor, setVendor] = useState("");
  // 从网关实时拉到的模型列表（按厂商 id 存）
  const [liveModels, setLiveModels] = useState({});
  const [pulling, setPulling] = useState(false);

  const load = useCallback(async () => {
    const r = await ask("agents");
    if (r?.data) {
      setList(r.data);
      // pickName：从 AI 卡「编辑」进来时，直接选中那个 AI（找不到就回落到第一个）
      setCur((c) =>
        c ||
        // pickName = "__new__"：从「＋ → 新建 AI」进来，直接给一张空白表单
        (pickName === "__new__" ? { ...blank } : null) ||
        r.data.find((a) => a.name === pickName) ||
        r.data[0] ||
        null,
      );
    }
  }, [pickName]);

  useEffect(() => {
    load();
  }, [load]);

  // 厂商目录：只读一次
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await ask("providers");
        const ps = r?.data?.providers;
        if (alive && Array.isArray(ps)) setCatalog(ps);
      } catch {
        /* 目录拿不到就退回纯文本输入 */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  /**
   * 选中某个 AI 时，反推它属于哪个厂商（按 baseUrl 匹配）。
   * 匹配到就把 vendor 设成该厂商，模型下拉就会只显示它的模型。
   */
  useEffect(() => {
    const b = String(cur?.baseUrl ?? "").trim().replace(/\/+$/, "").toLowerCase();
    if (!catalog.length || !b) return;
    let hit = catalog.find((p) => String(p.baseUrl).replace(/\/+$/, "").toLowerCase() === b);
    if (!hit) {
      // 退一步按主机名匹配（路径可能带兼容前缀）
      const hostOf = (u) => {
        try {
          return new URL(u).host.toLowerCase();
        } catch {
          return String(u).split("/")[0].toLowerCase();
        }
      };
      const bh = hostOf(b);
      hit = catalog.find((p) => hostOf(p.baseUrl) === bh);
    }
    if (hit) setVendor((v) => (v === hit.id ? v : hit.id));
  }, [cur?.baseUrl, catalog]);

  /** 当前厂商的对象 */
  const vendorObj = useMemo(
    () => catalog.find((p) => p.id === vendor) || null,
    [catalog, vendor],
  );

  /**
   * 当前可选的模型列表：
   * 优先用从网关实时拉的（最新），没有就用目录里的。
   */
  const modelOptions = useMemo(() => {
    if (!vendorObj) return [];
    const live = liveModels[vendorObj.id];
    if (Array.isArray(live) && live.length) {
      return live.map((id) => {
        const meta = vendorObj.models.find((m) => m.id === id);
        return { id, name: meta?.name ?? id, reasoning: meta?.reasoning ?? false };
      });
    }
    return vendorObj.models ?? [];
  }, [vendorObj, liveModels]);

  /**
   * 厂商下拉分组：国产直连 / 聚合中转 / 海外直连。
   * 靠 baseUrl 的域名判断归属，判不了就归到「其他」。
   */
  const vendorGroups = useMemo(() => {
    const isCN = (u) =>
      /(bigmodel|deepseek|moonshot|minimax|qianwen|dashscope|aliyun|volces|stepfun|baichuan|xf-yun|siliconflow|qianfan|xiaomimimo|ant-ling)/i.test(u);
    const isAgg = (u) =>
      /(openrouter|siliconflow|opencode|together|baseten|huggingface|cloudflare|vercel|githubcopilot|fireworks|nvidia)/i.test(u);
    const g = { cn: [], agg: [], intl: [], other: [] };
    for (const p of catalog) {
      if (isCN(p.baseUrl)) g.cn.push(p);
      else if (isAgg(p.baseUrl)) g.agg.push(p);
      else if (/\.(ai|com|io|net|org|cn|co)\b/i.test(p.baseUrl)) g.intl.push(p);
      else g.other.push(p);
    }
    return [
      { id: "cn", label: "国产直连", items: g.cn },
      { id: "agg", label: "聚合 / 中转", items: g.agg },
      { id: "intl", label: "海外直连", items: g.intl },
      { id: "other", label: "其他", items: g.other },
    ].filter((x) => x.items.length);
  }, [catalog]);

  const blank = { id: "", name: "", baseUrl: "https://api.deepseek.com", model: "", hasKey: false,
                  systemPrompt: "", color: "#4A6BF5", thinking: "low", contextWindow: 131072 };

  /**
   * 选厂商 → 自动填 BaseUrl + 切到该厂商的模型
   * （保留同厂商内的当前模型，若不在则取第一个）
   */
  const pickVendor = (id) => {
    setVendor(id);
    const p = catalog.find((x) => x.id === id);
    if (!p) return;
    const live = liveModels[p.id];
    const models =
      Array.isArray(live) && live.length
        ? live.map((mid) => ({ id: mid, name: p.models?.find((m) => m.id === mid)?.name ?? mid }))
        : (p.models ?? []);
    setCur((c) => {
      if (!c) return c;
      const stillThere = models.some((m) => m.id === c.model);
      return {
        ...c,
        baseUrl: p.baseUrl,
        model: stillThere ? c.model : (models[0]?.id ?? ""),
      };
    });
  };

  /** 选模型 → 模型名写进 cur；baseUrl 不动（已由厂商决定） */
  const pickModel = (id) => {
    setCur((c) => (c ? { ...c, model: id } : c));
  };

  /** 从网关实时拉模型列表（厂商上新/下架模型时用） */
  const pullModels = async () => {
    if (!cur?.baseUrl) return;
    setPulling(true);
    setTestMsg("");
    try {
      const r = await ask("agentModels", {
        agentId: cur.id,
        baseUrl: cur.baseUrl,
        apiKey: cur.apiKey || "",
      });
      const d = r?.data;
      if (d?.ok && Array.isArray(d.models) && d.models.length) {
        const vid = vendorObj?.id ?? vendor;
        if (vid) setLiveModels((m) => ({ ...m, [vid]: d.models }));
        setTestMsg(
          cur.model && !d.models.includes(cur.model)
            ? `网关返回 ${d.models.length} 个模型，但当前模型 ${cur.model} 不在其中（可能已下架）`
            : `网关返回 ${d.models.length} 个模型`,
        );
      } else {
        setTestMsg("拉取失败：" + (d?.error || "未知原因"));
      }
    } catch (e) {
      setTestMsg("拉取失败：" + String(e?.message ?? e).slice(0, 80));
    } finally {
      setPulling(false);
    }
    setTimeout(() => setTestMsg(""), 2600);
  };

  const save = async () => {
    if (!cur) return;
    await ask("saveAgent", {
      agentId: cur.id,
      name: cur.name,
      baseUrl: cur.baseUrl,
      model: cur.model,
      apiKey: cur.apiKey || "",
      systemPrompt: cur.systemPrompt,
      color: cur.color || "#4A6BF5",
      thinking: cur.thinking ?? "low",
      // 上下文窗口（2026-11-07）：DSH 的 compaction 阈值按它算
      contextWindow: Number(cur.contextWindow) || 131072,
      // 头像一起存（后端 UPDATE 里以前没有 avatar 这一列，会被丢掉）
      avatar: cur.avatar || "",
    });
    setMsg("已保存");
    setTimeout(() => setMsg(""), 1200);
    await load();
  };

  const fetchAvatar = async () => {
    if (!cur?.id) return;
    setFetching(true);
    setTestMsg("");
    // try/finally：之前没有保护，ask 一旦抛异常（后端挂了/桥断了），
    // setFetching(false) 就不执行 → 按钮永久卡在"联网查找中…"。
    let r = null;
    try {
      r = await ask("avatarResolve", { agentId: cur.id });
    } catch (e) {
      setTestMsg("头像抓取失败：" + String(e?.message ?? e).slice(0, 80));
      setTimeout(() => setTestMsg(""), 2200);
      return;
    } finally {
      setFetching(false);
    }
    const d = r?.data;
    // ★ 后端返回的字段是 avatar（Rust 契约 BridgeHandler.cs:395），
    //   之前后端写成 data、前端读 d.avatar → 抓到也显示不出来。
    if (d?.ok && d.avatar) {
      setCur((c) => (c ? { ...c, avatar: d.avatar } : c));
      setTestMsg("头像已更新（" + (d.domain || "") + "）");
      await load();
    } else {
      setTestMsg("没找到头像：" + (d?.error || d?.domain || "未知原因"));
    }
    setTimeout(() => setTestMsg(""), 2200);
  };

  const test = async () => {
    if (!cur?.id) return;
    setTesting(true);
    setTestMsg("");
    let r = null;
    try {
      r = await ask("agentTest", { agentId: cur.id });
    } catch (e) {
      setTestMsg("连接失败：" + String(e?.message ?? e).slice(0, 80));
      return;
    } finally {
      setTesting(false);
    }
    const d = r?.data;
    // 后端成功时返回 { ok, ms, reply }（**没有 status 字段**），
    // 之前这里拼的是 "HTTP " + d.status → 成功也显示 "HTTP undefined"。
    // 改成显示真实耗时；status 只在失败时有意义。
    setTestMsg(
      d?.ok
        ? "连接正常" + (d.ms != null ? `（${d.ms}ms）` : "")
        : "连接失败：" + (d?.error || ("HTTP " + (d?.status ?? "?"))) + (d?.body ? " " + String(d.body).slice(0, 80) : "")
    );
  };

  const del = async () => {
    if (!cur?.id) return;
    if (!(await appConfirm(`删除 AI「${cur.name}」？`))) return;
    await ask("deleteAgent", { agentId: cur.id });
    setCur(null);
    await load();
  };

  return (
    <div className={embedded ? "agent-embed" : "sheet-mask"} onClick={embedded ? undefined : onClose}>
      <div className={embedded ? "agent-embed-inner" : "sheet wide"} onClick={(e) => e.stopPropagation()}>
        {embedded ? (
          <div className="agent-embed-head">
            <span>AI 管理（{list.length}）</span>
            <button className="send tiny" onClick={() => setCur(null)}>
              + 新建 AI
            </button>
          </div>
        ) : (
          <header className="sheet-head">
            <span>AI 管理（{list.length}）</span>
            <button className="x" onClick={onClose}>✕</button>
          </header>
        )}

        <div className="agent-body">
          <aside className="agent-list">
            {list.map((a) => (
              <button
                key={a.id || a.name}
                className={"agent-item" + (cur && cur.name === a.name && cur.baseUrl === a.baseUrl ? " on" : "")}
                onClick={() => setCur(a)}
              >
                <span className="agent-dot" />
                {a.name}
              </button>
            ))}
            <button className="agent-item add" onClick={() => setCur({ ...blank })}>＋ 新建 AI</button>
          </aside>

          <div className="agent-form">
            {!cur ? (
              <div className="empty">选一个 AI 或新建</div>
            ) : (
              <>
                <label className="row">
                  <span>名称</span>
                  <input type="text" value={cur.name || ""} onChange={(e) => setCur({ ...cur, name: e.target.value })} />
                </label>
                {/* 厂商：选了就自动填 BaseUrl，并把模型下拉切到该厂商的清单 */}
                <label className="row">
                  <span>厂商</span>
                  <select
                    value={vendor}
                    onChange={(e) => pickVendor(e.target.value)}
                    title="选厂商后自动填 BaseUrl 与模型清单"
                  >
                    <option value="">— 自定义 / 未匹配 —</option>
                    {vendorGroups.map((g) => (
                      <optgroup key={g.id} label={g.label}>
                        {g.items.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}（{p.totalModels ?? p.models?.length ?? 0} 个模型）
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
                <label className="row">
                  <span>BaseUrl</span>
                  <input
                    type="text"
                    value={cur.baseUrl || ""}
                    onChange={(e) => setCur({ ...cur, baseUrl: e.target.value })}
                    placeholder="https://api.example.com/v1"
                  />
                </label>
                {/* 模型：按当前厂商过滤，同厂商的多个模型可自由切换 */}
                <label className="row">
                  <span>模型</span>
                  <div className="row-model">
                    <select
                      value={cur.model || ""}
                      onChange={(e) => pickModel(e.target.value)}
                      disabled={!vendorObj || !modelOptions.length}
                      title={vendorObj ? "同一厂商的模型可以直接在这里切换" : "先选厂商，或在下方手动填写"}
                    >
                      <option value="">
                        {vendorObj ? "— 选择模型 —" : "— 选厂商后可选 —"}
                      </option>
                      {/* 当前模型不在清单里（自定义填的 / 厂商新上的）→ 保留它，别被下拉框吞掉 */}
                      {cur.model && !modelOptions.some((m) => m.id === cur.model) ? (
                        <option value={cur.model}>{cur.model}（不在清单里）</option>
                      ) : null}
                      {modelOptions.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}（{m.id}）
                        </option>
                      ))}
                    </select>
                    <button
                      className="send ghost tiny"
                      onClick={pullModels}
                      disabled={pulling || !cur.baseUrl}
                      title="实时问网关要一份真实可用模型列表"
                    >
                      {pulling ? "拉取中…" : "从网关拉"}
                    </button>
                  </div>
                </label>
                {/* 手填模型：目录会过时，厂商新上的模型目录里可能还没有 */}
                <label className="row">
                  <span>模型 ID</span>
                  <input
                    type="text"
                    value={cur.model || ""}
                    onChange={(e) => setCur({ ...cur, model: e.target.value })}
                    placeholder="也可直接手填模型 id，如 glm-5.3"
                  />
                </label>
                <label className="row">
                  <span>API Key</span>
                  <input type="password" placeholder={cur.hasKey ? "已保存（留空不修改）" : "粘贴密钥"}
                         value={cur.apiKey || ""} onChange={(e) => setCur({ ...cur, apiKey: e.target.value })} />
                </label>
                <div className="row">
                  <span>头像</span>
                  <div className="row-actions" style={{ marginLeft: "auto" }}>
                    <Avatar name={cur.name} src={cur.avatar} big />
                    <button className="send ghost tiny" onClick={fetchAvatar} disabled={fetching || !cur.id}>
                      {fetching ? "联网查找中…" : "自动获取头像"}
                    </button>
                    {cur.apiKey || cur.hasKey ? null : null}
                  </div>
                </div>
                <section>
                  <h4>思考强度</h4>
                  <div className="think-level">
                    {[
                      { v: "low", t: "低（默认）", d: "思维链最短，最省 token、响应最快" },
                      { v: "medium", t: "中", d: "适度推理，复杂任务更稳" },
                      { v: "high", t: "高", d: "深度推理，最慢最费 token" },
                    ].map((o) => (
                      <button
                        key={o.v || "auto"}
                        className={"think-opt" + ((cur.thinking ?? "low") === o.v ? " on" : "")}
                        onClick={() => setCur({ ...cur, thinking: o.v })}
                        title={o.d}
                      >
                        <b>{o.t}</b>
                        <span>{o.d}</span>
                      </button>
                    ))}
                  </div>
                </section>
                <section>
                  {/* 上下文窗口（2026-11-07）：DSH 的 compaction 阈值 = 0.5 x 它 */}
                  <h4>上下文窗口</h4>
                  <div className="row">
                    <span>tokens</span>
                    <input
                      type="number"
                      min={8192}
                      max={2000000}
                      step={1024}
                      style={{ width: 140 }}
                      value={cur.contextWindow ?? 131072}
                      onChange={(e) =>
                        setCur({ ...cur, contextWindow: Number(e.target.value) || 0 })
                      }
                    />
                    <span className="hint" style={{ marginLeft: 8 }}>
                      超过它就会被压缩（实际阈值约 50%）
                    </span>
                  </div>
                  <div className="row">
                    <span className="hint">
                      常见值：DeepSeek / GLM / Qwen 128K → 131072 · kimi 256K → 262144 ·
                      不确定就留 131072（保守，更省钱也更快）
                    </span>
                  </div>
                </section>
                {/* 系统提示已移除（2026-11-07）；身份卡已废弃（2026-11-09）
                    这个 AI 在团队里的分工由负责人派活决定，规范来自「项目技能 + 契约」，
                    不再由一张身份卡决定。 */}
                <section>
                  <p className="hint">
                    这个 AI 在团队里的角色由负责人在规划时按人数派定；技术规范来自团队选定的「项目技能」。
                  </p>
                </section>
                <div className="row">
                  <span className="hint">
                    {cur.id ? "密钥：" + (cur.hasKey || cur.apiKey ? "已配置" : "未配置") : "新建后保存即生效"}
                    {testMsg ? " · " + testMsg : msg ? " · " + msg : ""}
                  </span>
                  <div className="row-actions">
                    {cur.id ? (
                      <button className="send ghost tiny" onClick={test} disabled={testing}>
                        {testing ? "测试中…" : "测试连接"}
                      </button>
                    ) : null}
                    {cur.id ? <button className="send ghost" onClick={del}>删除</button> : null}
                    <button className="send" onClick={save}>保存</button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}


/** Claw 面板（v27.0）：集成开源 claw-code（ultraworkers/claw-code，MIT）
 *  探测版本 / 工作区快照 / 输入任务运行 / 实时输出 / 停止 */
function DialogQueue() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const timer = setInterval(async () => {
      const r = await ask("dialogs");
      const list = r?.data;
      if (Array.isArray(list) && list.length > 0) {
        setItems((prev) => prev.concat(list));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  if (items.length === 0) return null;
  const cur = items[0];
  return (
    <div className="sheet-mask" onClick={() => setItems((p) => p.slice(1))}>
      <div className="sheet" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>{cur.title || "提示"}</span>
          <button className="x" onClick={() => setItems((p) => p.slice(1))}>✕</button>
        </header>
        <div className="sheet-body">
          <p style={{ whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{cur.message}</p>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button className="send" onClick={() => setItems((p) => p.slice(1))}>知道了</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 下拉选择：不用原生 <select>（原生选项是系统样式，蓝色高亮，跟界面格格不入）
 * 这里做成工作区文件树/菜单那种卡片弹出层（2026-11-07）。
 */
function MenuSelect({ value, options, onChange, minWidth = 140 }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const cur = options.find((o) => o.value === value) || options[0];
  return (
    <div className="menu-select" ref={ref} style={{ minWidth }}>
      <button type="button" className={"menu-select-btn" + (open ? " on" : "")} onClick={() => setOpen((v) => !v)}>
        <span>{cur ? cur.label : ""}</span>
        <span className="menu-select-caret">▾</span>
      </button>
      {open ? (
        <div className="menu-select-pop">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              className={"menu-select-item" + (o.value === value ? " on" : "")}
              onClick={() => {
                onChange(o.value);
                setOpen(false);
              }}
            >
              <span className="menu-select-check">{o.value === value ? "✓" : ""}</span>
              <span>{o.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function App() {

  // ★ 聊天里的文件链接不要导航（2026-11-07）
  //
  // 成员按 DSH 的写法在回复里写 [pom.xml](backend/pom.xml)，
  // 服务端会渲染成 <a href="backend/pom.xml">。在 Electron 里点它会把整个窗口
  // 导航到一个不存在的相对 URL —— 应用直接白屏。
  // 这里统一拦下来：http(s) 走外部浏览器，其余当作工作区相对路径，不导航。
  useEffect(() => {
    const onClick = (e) => {
      const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
      if (!a) return;
      const href = String(a.getAttribute("href") || "");
      if (!href) return;
      if (/^https?:\/\//i.test(href)) return;   // 外链交给默认行为/浏览器
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  const [cards, setCards] = useState([]);
  const [thread, setThread] = useState(null);
  const [sidebar, setSidebar] = useState(null);
  // 多会话（2026-11-11）：当前团队的会话列表 + 会话下拉是否展开
  const [sessions, setSessions] = useState([]);
  const [sessPop, setSessPop] = useState(false);
  // 自动模式 / 目标 / 触发器（2026-11-11）
  const [auto, setAuto] = useState(null);
  const [autoPop, setAutoPop] = useState(false);
  const autoBtnRef = useRef(null);
  const [autoPos, setAutoPos] = useState({ left: Math.max(8, window.innerWidth - 392), top: 72 });
  // 下拉用 portal 渲染到 body（线程面板里有层叠/裁剪，直接放在头部会被气泡盖住）
  const sessBtnRef = useRef(null);
  const [sessPos, setSessPos] = useState({ left: 0, top: 0 });
  // 「新会话」后的短暂提示（几秒后自己消失）
  const [newSessNote, setNewSessNote] = useState("");
  const [zoom, setZoom] = useState(null);
  // 侧边栏收起 / 展开（左上角那枚按钮，替代原来的「看板」入口）
  const [sideOpen, setSideOpen] = useState(true);
  // 侧边栏两页：工作区（工作区 + 团队）/ 会话（单聊 + 群聊）
  const [sideView, setSideView] = useState("ws");
  // 输入框下面那行：工作空间 / 权限（点开向上弹出）
  const [wsPop, setWsPop] = useState(false);
  const [wsClosing, setWsClosing] = useState(false);
  const [permPop, setPermPop] = useState(false);
  // 侧边栏「＋」的下拉：新建 AI / 新建群聊
  const [newPop, setNewPop] = useState(false);
  // 工作空间：标签本身就是弹层的来源，点开时标签自己"长大"成面板（FLIP）
  const wsTabRef = useRef(null);
  const wsPopRef = useRef(null);
  /** 标签 → 面板：从标签的屏幕矩形放大到面板的真实矩形 */
  const morphWsOpen = useCallback(() => {
    const el = wsPopRef.current;
    const tab = wsTabRef.current;
    if (!el || !tab) return;
    const from = tab.getBoundingClientRect();
    const to = el.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const sx = from.width / to.width;
    const sy = from.height / to.height;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    el.style.transformOrigin = "0 0";
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.55, borderRadius: "22px" },
        { transform: "none", opacity: 1, borderRadius: "16px" },
      ],
      { duration: 260, easing: "cubic-bezier(.22, 1, .36, 1)" },
    );
  }, []);
  // 收起：面板缩回标签的位置，再卸载
  const closeWs = useCallback(() => {
    const el = wsPopRef.current;
    const tab = wsTabRef.current;
    if (!el || !tab) {
      setWsPop(false);
      return;
    }
    const from = el.getBoundingClientRect();
    const to = tab.getBoundingClientRect();
    const sx = Math.max(0.04, to.width / from.width);
    const sy = Math.max(0.04, to.height / from.height);
    const dx = to.left - from.left;
    const dy = to.top - from.top;
    setWsClosing(true);
    const anim = el.animate(
      [
        { transform: "none", opacity: 1, borderRadius: "16px" },
        { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.25, borderRadius: "22px" },
      ],
      { duration: 190, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" },
    );
    const done = () => {
      setWsPop(false);
      setWsClosing(false);
    };
    anim.onfinish = done;
    // 兜底：动画事件没来也要收回去
    window.setTimeout(done, 260);
  }, []);
  // 面板挂载后立刻从标签位置展开（同一帧内测量，避免先闪一下再动）
  useLayoutEffect(() => {
    if (!wsPop || wsClosing) return;
    morphWsOpen();
  }, [wsPop, wsClosing, morphWsOpen]);
  const [filesRev, setFilesRev] = useState(0);

  // ★ 跑任务期间持续刷新文件树（2026-11-07 用户反馈"文件夹比代码慢"）
  //   以前只有"写入步骤完成"才刷一次 → 代码区已经在流式显示内容，
  //   文件树还是空的。现在只要有任务在跑，每秒重列一次目录。
  useEffect(() => {
    if (!thread?.busy) return undefined;
    const t = setInterval(() => setFilesRev((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, [thread?.busy]);
  const lastTouchRef = useRef("");
  const [zoomSrc, setZoomSrc] = useState("grid"); // 放大来源表面：grid | side
  const [stageMode, setStageMode] = useState("list"); // 固定为对话列表模式（卡片墙已去掉）
  const [listSel, setListSel] = useState(null); // 列表模式下选中的 AI（微信式的"当前会话"）
  // ★ 输入框已改成悬浮（绝对定位，不占布局高度）→ 滚动区要按输入框实际高度让位，
  //   否则最后一条消息会永久压在输入框底下。高度会随内容/续跑条变化，所以要实测。
  const composerRef = useRef(null);
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const apply = () => {
      const host = el.closest(".stage-main");
      if (host) host.style.setProperty("--composer-h", Math.ceil(el.offsetHeight) + "px");
    };
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 当前会话类型：group=群聊（看全群流水）| direct=单聊（只看这个 AI）
  const curKind = (sidebar?.items || []).find((g) => g.id === sidebar?.current)?.kind;
  // 是否真的选中了一条存在的会话（current 可能指向已删除的组）
  const hasSession = !!(sidebar?.current && (sidebar?.items || []).some((g) => g.id === sidebar.current));
  // 选中项已经变了、thread 还是上一个团队的：不要先渲染"没有消息"的空页
  const threadLoading = !!sidebar?.current
    && (!thread || (!!thread.gid && thread.gid !== sidebar.current));
  // 群聊与工作区团队都是"多成员会话"：头部显示团队名 + 成员 + 工作模式
  const isMulti = curKind === "group" || curKind === "work";
  const curMode = (sidebar?.items || []).find((g) => g.id === sidebar?.current)?.mode || "Parallel";
  // 接活中的成员集合：他们的实时输出放到"执行中"卡片，不在聊天区单独占气泡
  const workerNames = useMemo(() => {
    const set = new Set();
    (thread?.tickets || []).forEach((t) => {
      const who = String(t.assignee || "").trim();
      if (who && ["assigned", "fixing"].includes(String(t.status))) set.add(who);
    });
    return set;
  }, [thread?.tickets]);
  const curName = (sidebar?.items || []).find((g) => g.id === sidebar?.current)?.name;
  const [from, setFrom] = useState(null);
  const [hosted, setHosted] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const [showTeam, setShowTeam] = useState(false);
  const [showIdentity, setShowIdentity] = useState(false); // 身份库独立面板
  // ★ 布局诊断（2026-11-10）：每 2 秒把真实测量值发回后端 trace，
  //   连续 30 次（约 1 分钟），覆盖"打开面板 / 点代码"等各种状态。
  useEffect(() => {
    let n = 0;
    const report = () => {
      try {
        const info = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            x: Math.round(r.x), w: Math.round(r.width),
            flex: cs.flex, order: cs.order, pos: cs.position,
            disp: cs.display, mw: cs.minWidth, xw: cs.maxWidth,
          };
        };
        ask("diagLayout", {
          data: {
            n: n,
            win: window.innerWidth,
            grid: info(".grid"),
            main: info(".grid > .stage-main"),
            pane: info(".grid > .stage-pane"),
            split: info(".stage-pane .pane-split"),
            code: info(".stage-pane .pane-code"),
            files: info(".stage-pane .pane-files"),
          },
        });
      } catch {
        /* ignore */
      }
    };
    const id = setInterval(() => {
      report();
      n += 1;
      if (n > 30) clearInterval(id);
    }, 2000);
    report();
    return () => clearInterval(id);
  }, []);
  const [codeOpen] = useState(true);                  // 代码区固定展开：和文件区始终左右分栏
  const [filesOpen, setFilesOpen] = useState(true);   // 文件区域是否展开
  const [dockTerm, setDockTerm] = useState(false);           // 终端（贴文件/代码区下方）
  const [stagePane, setStagePane] = useState(null); // 主区右侧面板："files" | "code" | "board" | null
  // 右侧面板宽度（可拖动改变；null = 用默认 560）
  // 面板宽度：默认 null（走 CSS 的 560px）。不再读 localStorage 旧值 ——
  // 之前存进去的超大值会把聊天区挤成 0，整屏只剩代码区。
  const [paneW, setPaneW] = useState(null);
  // 文件区宽度（px；null = 用默认 25%）。可拖动代码区/文件区之间的分隔条。
  const [filesW, setFilesW] = useState(null);
  const filesDragRef = useRef(null);
  const onFilesResizeDown = (e) => {
    e.preventDefault();
    const filesEl = e.currentTarget.parentElement?.querySelector(".pane-files");
    const startW = filesEl ? filesEl.getBoundingClientRect().width : 260;
    filesDragRef.current = { x: e.clientX, w: startW };
    const move = (ev) => {
      const d = filesDragRef.current;
      if (!d) return;
      const next = Math.round(Math.min(560, Math.max(140, d.w - (ev.clientX - d.x))));
      setFilesW(next);
    };
    const up = () => {
      filesDragRef.current = null;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  // 拖左边缘改宽度
  const paneDragRef = useRef(null);
  const onPaneResizeDown = (e) => {
    e.preventDefault();
    const el = e.currentTarget.parentElement;
    const startW = el ? el.getBoundingClientRect().width : 560;
    paneDragRef.current = { x: e.clientX, w: startW };
    const move = (ev) => {
      const d = paneDragRef.current;
      if (!d) return;
      const next = Math.round(Math.min(720, Math.max(320, d.w - (ev.clientX - d.x))));
      setPaneW(next);
    };
    const up = () => {
      paneDragRef.current = null;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setPaneW((w) => w);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const [codeFile, setCodeFile] = useState(null);
  const [showTree, setShowTree] = useState(true);    // 代码模式默认并排显示文件树（占 1/3）
  const [treePct, setTreePct] = useState(33);        // 文件栏占比（可拖动调整）
  const splitDragRef = useRef(null);                 // 拖动中：{ startX, startPct, total }
  const splitterRef = useRef(null);                  // 分隔条 DOM（用原生事件绑定拖动）
  const [writeError, setWriteError] = useState("");   // 最近一次写文件失败的原因
  const lastLivePathRef = useRef("");                 // 实时写入：上次渲染的文件
  const lastLiveCharsRef = useRef(-1);                // 实时写入：上次渲染的字符数
  const [codeTabs, setCodeTabs] = useState([]);   // 已打开的文件标签
  const threadBodyRef = useRef(null);   // 消息区：新消息/思考气泡出现时自动滚到底
  const [sbThumb, setSbThumb] = useState({ top: 0, height: 0, show: false }); // 自绘细滚动条
  useEffect(() => {
    const el = threadBodyRef.current;
    if (!el) return;
    const sync = () => {
      const sh = el.scrollHeight, ch = el.clientHeight;
      if (sh <= ch + 2) { setSbThumb((p) => (p.show ? { top: 0, height: 0, show: false } : p)); return; }
      const h = Math.max(28, Math.round((ch / sh) * ch));
      const maxTop = ch - h;
      const top = Math.round((el.scrollTop / (sh - ch)) * maxTop);
      setSbThumb({ top, height: h, show: true });
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    const t = setTimeout(sync, 120);
    return () => { el.removeEventListener("scroll", sync); ro.disconnect(); clearTimeout(t); };
  }, [thread?.messages?.length, listSel, curKind]);   // 代码面板当前展示的文件 { path, name, text, tooBig }
  const [agentList, setAgentList] = useState([]);   // 侧栏 AI 页签：全部 AI

  const [showOverview, setShowOverview] = useState(false);
  const [ovFrom, setOvFrom] = useState(null); // 「概览」按钮原位矩形（FLIP 起点）
  const [settingsFrom, setSettingsFrom] = useState(null); // 「设置」按钮原位矩形（FLIP 起点，与概览同款动效）
  const [showGroup, setShowGroup] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [sidePage, setSidePage] = useState("home"); // 工作区页签：home | ai | chat
  // 当前右侧打开的是不是"群聊"（决定要不要用气泡版式）
  const [chatSel, setChatSel] = useState(false);
  const [selKind, setSelKind] = useState(null); // 当前会话的类型：work | direct | group
  // 工作区卡片（底层 = 绑定真实文件夹的 work 群组）：初始长条形，点击向下展开
  // 工作区卡片：真实来源是数据库里 kind=work 且有 workspace_path 的会话（按路径去重）
  const [wsExtra, setWsExtra] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem("at.wsExtra") || "[]");
      return Array.isArray(s) ? s : [];
    } catch { return []; }
  });
  const [wsHidden, setWsHidden] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem("at.wsHidden") || "[]");
      return Array.isArray(s) ? s : [];
    } catch { return []; }
  });
  // 工作区显示名（路径 → 自定义名字）：只改显示，不动物理文件夹和绑定
  const [wsNames, setWsNames] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem("at.wsNames") || "{}");
      return s && typeof s === "object" && !Array.isArray(s) ? s : {};
    } catch { return {}; }
  });
  const [wsMenu, setWsMenu] = useState(null); // 当前打开「⋯」菜单的工作区 id
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approvalHistory, setApprovalHistory] = useState([]);
  const [planEditOpen, setPlanEditOpen] = useState(false);
  const [planReview, setPlanReview] = useState(null);
  const [runPanelOpen, setRunPanelOpen] = useState(false);
  const [focusTask, setFocusTask] = useState("");
  const [ralphObjective, setRalphObjective] = useState("");
  const [ralphRounds, setRalphRounds] = useState(8);
  const [ralphAgent, setRalphAgent] = useState("");
  const wsSeq = useRef(1);
  const [openWs, setOpenWs] = useState(null); // 当前展开的工作区卡片 id
  const [wsShowAll, setWsShowAll] = useState(() => new Set()); // 这些工作区展开"其余会话"
  const [newTeamFor, setNewTeamFor] = useState(null);   // 正在为哪个工作区新建团队
  useEffect(() => {
    localStorage.setItem("at.wsExtra", JSON.stringify(wsExtra));
  }, [wsExtra]);
  useEffect(() => {
    localStorage.setItem("at.wsHidden", JSON.stringify(wsHidden));
  }, [wsHidden]);
  useEffect(() => {
    localStorage.setItem("at.wsNames", JSON.stringify(wsNames));
  }, [wsNames]);
  useEffect(() => {
    if (!wsMenu) return;
    const onDown = (e) => {
      if (!e.target.closest?.(".ws-menu, .ws-act-more")) setWsMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [wsMenu]);
  const addWorkspace = async () => {
    // 新建工作区 = 让用户选一个真实文件夹（AI 之后就在这个文件夹里干活）
    let picked = null;
    // ① Electron 原生对话框：能拿到真实绝对路径（唯一可靠的方式）
    if (window.agentTeams?.fs?.pickFolder) {
      const r = await window.agentTeams.fs.pickFolder();
      // ★ 主进程返回的是**路径字符串**（取消时为 null），不是 {ok,path}。
      //   以前这里按对象判断 → 永远拿不到路径 → 选完文件夹毫无反应（2026-11-08 修复）
      const asName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);
      if (typeof r === 'string' && r.trim()) {
        picked = { path: r.trim(), name: asName(r) };
      } else if (r && typeof r === 'object' && r.path) {
        picked = { path: r.path, name: r.name || asName(r.path) };
      }
    }
    // ② 后端（无窗口模式拿不到系统对话框，返回 headless）
    if (!picked) {
      const r = await ask("pickFolder");
      if (r?.data?.ok && r.data.path) picked = { path: r.data.path, name: r.data.name };
    }
    // ③ 浏览器兜底：只有文件夹名，没有盘符路径
    if (!picked && window.showDirectoryPicker) {
      try {
        const dir = await window.showDirectoryPicker();
        picked = { path: dir.name, name: dir.name };
      } catch {
        return; // 用户取消
      }
    }
    // ④ 手输兜底（2026-11-08）
    //    Electron 的文件夹对话框如果拿不到（IPC 没注册/被拦），
    //    showDirectoryPicker 在 Electron 里也不可用 → 以前会**静默返回**，
    //   用户看到的就是"点＋没反应"。这里给一条手输路径的兜底。
    if (!picked) {
      const typed = window.prompt(
        '请输入工作区文件夹的绝对路径（例如 D:\\MyProject）\n留空则取消',
        '',
      );
      if (!typed || !typed.trim()) return;
      const p = typed.trim();
      picked = { path: p, name: p.split(/[\\/]/).filter(Boolean).pop() || p };
    }
    // 底层：创建绑定该文件夹的 work 群组（宿主端会落库并切换过去）
    const created = await ask("createGroup", {
      name: picked.name || "新工作区",
      members: [],
      workspacePath: picked.path,
    });
    wsSeq.current += 1;
    const id = created?.data?.id || `ws-${Date.now()}`;
    setWsHidden((list) => list.filter((p) => p !== String(picked.path || "").toLowerCase()));
    setWsExtra((w) => {
      const key = String(picked.path || "").toLowerCase();
      if (w.some((x) => String(x.path || "").toLowerCase() === key)) return w;
      return [...w, { id: "ws:" + key || id, name: picked.name || `工作区 ${wsSeq.current}`, path: picked.path }];
    });
    pull();
  };
  const [showPick, setShowPick] = useState(false); // 群聊选择弹窗（工作区卡片内「选择群聊」）
  const [pickWs, setPickWs] = useState(null);     // 从哪个工作区点开的（决定生成哪个“团队”会话）
  const pickGroup = (w) => {
    setPickWs(w || null);
    setShowPick(true);
  };
  const [showAgents, setShowAgents] = useState(false);
  const [agentPick, setAgentPick] = useState(null); // 从 AI 卡「编辑」进管理面板时预选的 AI 名
  const [aiEditOpen, setAiEditOpen] = useState(null); // AI 页签里向下展开了「编辑 / 删除」的单聊行 id
  const [grpEditOpen, setGrpEditOpen] = useState(null); // 群聊页签里向下展开了「设置 / 删除」的群行 id
  // 顶栏功能收纳：「⋯」菜单聚合所有面板入口，保持界面极简
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  // 窗口最大化状态：悬浮控制簇按钮的图标随系统状态切换（Electron IPC / WPF 桥双通道）
  const [maxed, setMaxed] = useState(false);
  useEffect(() => {
    const w = window.agentTeams?.win;
    if (w) {
      w.state().then(setMaxed).catch(() => {});
      // 双击拖拽区 / Win11 贴靠等系统行为改变最大化状态时同步图标
      return onPush((m) => { if (m?.push === "win") setMaxed(!!m.data?.max); });
    }
    ask("win.state").then((r) => r?.data && setMaxed(!!r.data.max)).catch(() => {});
  }, []);
  const winCmd = (cmd) => {
    const w = window.agentTeams?.win;
    if (w) {
      if (cmd === "min") w.minimize();
      else if (cmd === "max") w.toggleMax().then((m) => typeof m === "boolean" && setMaxed(m));
      else if (cmd === "close") w.close();
      return;
    }
    ask("win." + cmd).then((r) => {
      if (cmd === "max" && r?.data) setMaxed(!!r.data.max);
    }).catch(() => {});
  };
  const toggleMax = () => winCmd("max");

  // 空白处按下拖动窗口 / 双击切换最大化（WPF 无边框壳走桥命令；Electron 用控制簇的 app-region）
  const onChromeMouseDown = (e) => {
    if (e.button !== 0) return;
    if (window.agentTeams) return; // Electron：拖拽交给 -webkit-app-region
    if (e.target.closest("button, input, select, textarea, a, .card, .side, .dock, .bar-pop, .ws-card, .sheet, .float-ctrl, .ov-card, .zoom-card")) return;
    ask("win.drag").catch(() => {});
  };
  const onChromeDoubleClick = (e) => {
    if (window.agentTeams) return;
    if (e.target.closest("button, input, select, textarea, a, .card, .side, .dock, .bar-pop, .ws-card, .sheet, .float-ctrl, .ov-card, .zoom-card")) return;
    winCmd("max");
  };
  useEffect(() => {
    if (!menuOpen) return;
    return; // 长条不再自动收回：只允许点右侧箭头手动收起
    const onDown = (e) => {
      if (!menuRef.current?.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const pull = useCallback(async () => {
    const [c, t, g, a, ss, au] = await Promise.all([
      ask("cards"),
      ask("thread"),
      ask("groups"),
      ask("agents"),
      ask("sessions"),
      ask("autoState"),
    ]);
    if (c?.data) setCards(c.data);
    if (t?.data) setThread(t.data);
    if (g?.data) setSidebar(g.data);
    if (a?.data) setAgentList(a.data);
    if (ss?.data?.items) setSessions(ss.data.items);
    if (au?.data) setAuto(au.data);
  }, []);

  /**
   * 手动「新会话」（2026-11-11，对齐 DSH）：
   * 唯一会重置成员上下文的地方 —— 聊天记录 / 工单 / 记忆都保留，
   * 只让每个成员从干净的会话重新开始；长度不再按轮数自动轮换。
   */
  const newSessionNow = useCallback(async () => {
    if (
      !(await appConfirm(
        "新建一条会话？\n\n当前的会话会留在列表里（随时可以切回来）；新会话从干净的上下文开始。",
      ))
    )
      return;
    setSessPop(false);
    const r = await ask("newSession", { groupId: sidebar?.current });
    await pull();
    if (r?.data?.ok) {
      setNewSessNote("已新建会话");
      window.setTimeout(() => setNewSessNote(""), 2200);
    }
  }, [sidebar?.current, pull]);

  // /events 订阅：thread 变了立刻上屏（轮询继续兜底其它数据）
  useEffect(() => {
    const gid = sidebar?.current;
    if (!gid) return;
    const conn = connectEvents(gid, {
      onThread: (value) => value && setThread(value),
      onSteps: (value) =>
        setThread((t) => (t ? { ...t, steps: value.steps || [], busy: Boolean(value.busy) } : t)),
    });
    return () => conn.close();
  }, [sidebar?.current]);

  const selectGroup = useCallback(
    async (gid) => {
      await ask("select", { groupId: gid });
      await pull();
    },
    [pull]
  );

  /**
   * 启动/刷新后如果后端没有"当前会话"（current_group 为空，或被删的组指空），
   * 自动接上最近的一个 —— 否则一进来就是空屏，看着像坏了。
   * 只自动接一次，之后一切以用户点选为准。
   */
  const autoPickedRef = useRef(false);
  const suppressAutoPickRef = useRef(0);
  useEffect(() => {
    if (!sidebar) return;
    if (Date.now() < suppressAutoPickRef.current) return;
    const items = sidebar.items || [];
    // 已经有选中的会话：把"这次自动接过了"的锁复位，下次没有会话时还能再接
    if (sidebar.current && items.some((g) => g.id === sidebar.current)) {
      autoPickedRef.current = false;
      return;
    }
    if (autoPickedRef.current) {
      // 上次自动接的会话没有真正变成 current（比如 select 没落库）：
      // 不能永久锁死在这里，下一次 sidebar 更新时重新接一次。
      autoPickedRef.current = false;
    }
    // current 指向一个已经不存在的会话（比如刚把当前团队删了）也算"没选中"
    if (!items.length) return;
    // ★ 只自动接"绑定了工作区的团队"（2026-11-14）：
    //   解绑/删工作区后，自动接单聊或空团队会把界面跳到一段旧对话，
    //   用户看到的是"明明删了还停在 kimi 聊天"。
    //   没有可接的团队就停在空状态，让工作区自己显示"还没有团队"。
    const selectable = items.filter((g) => g.kind === "work" && String(g.ws || "").trim());
    if (!selectable.length) return;
    autoPickedRef.current = true;
    // 优先接"有人"的团队；空团队接上去也是空屏
    const pool = selectable.filter((g) => (g.members || 0) > 0);
    const target = pool[0] || selectable[0];
    setSidePage("home");
    ask("select", { groupId: target.id })
      .then((r) => {
        // 没真正落库就放开锁，避免永远停在"没选中"
        if (r?.data?.current) pull();
        else autoPickedRef.current = false;
      })
      .catch(() => {
        autoPickedRef.current = false;
      });
  }, [sidebar, pull]);

  // ★ 关掉原生 title 提示框（2026-11-14 用户要求）
  //   卡片/按钮上大量 title= 原本是为了说明和无障碍，但桌面端悬停会弹原生小黄框，
  //   很干扰。这里统一把 title 挪到 data-title：
  //     · 纯图标按钮补 aria-label，屏幕阅读器仍然知道它是什么；
  //     · MutationObserver 兜住后续渲染出来的节点（React 重新渲染会再写 title）。
  useEffect(() => {
    const absorb = (el) => {
      if (!el || el.nodeType !== 1) return;
      const t = el.getAttribute && el.getAttribute("title");
      if (!t) return;
      if (!el.getAttribute("aria-label") && !String(el.textContent || "").trim()) {
        el.setAttribute("aria-label", t);
      }
      el.setAttribute("data-title", t);
      el.removeAttribute("title");
    };
    const scan = (root) => {
      if (!root || (root.nodeType !== 1 && root.nodeType !== 9)) return;
      if (root.nodeType === 1) absorb(root);
      root.querySelectorAll?.("[title]").forEach(absorb);
    };
    scan(document);
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === "attributes" && m.attributeName === "title") absorb(m.target);
        else if (m.type === "childList") m.addedNodes.forEach((n) => scan(n));
      }
    });
    mo.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["title"],
    });
    return () => mo.disconnect();
  }, []);

  // 点 AI 行：打开它已有的单聊，没有就用这个 AI 建一个（成员的 name 匹配）
  const openDirect = useCallback(
    async (agent) => {
      suppressAutoPickRef.current = Date.now() + 4000;
      // 先切到 AI 页签，避免 selectGroup 拉回数据时被工作区页的兜底逻辑当成“非团队”清掉
      setSidePage("ai");
      setChatSel(false);
      const hit = (sidebar?.items || []).find(
        (g) => g.kind === "direct" && (g.name === agent.name || g.name.indexOf(agent.name) === 0)
      );
      if (hit) {
        tabSelRef.current.ai = hit.id;
        await selectGroup(hit.id);
        setListSel(hit.id);
        setSelKind("direct");
        setSidePage("ai");
        return;
      }
      const r = await ask("createGroup", { name: agent.name, members: [agent.id], kind: "direct" });
      const gid = r?.data?.id;
      if (gid) {
        tabSelRef.current.ai = gid;
        await ask("select", { groupId: gid });
        await pull();
        setListSel(gid);
        setSelKind("direct");
        setSidePage("ai");
      }
    },
    [sidebar, selectGroup, pull]
  );

  useEffect(() => {
    if (!isHosted()) return;
    setHosted(true);
    pull();
    ask("settings").then((r) => {
      if (r?.data?.theme) applyTheme(r.data.theme);
    });

    // Electron 外壳：把主进程的推送通道接上（WebView2 模式走 postMessage，不需要）
    if (window.agentTeams?.onPush) bindPush({ onPush: window.agentTeams.onPush });

    // 服务端推送：流式输出逐字到达
    const off = onPush((msg) => {
      if (msg.push === "thread" && msg.data) setThread(msg.data);
      if (msg.push === "cards" && msg.data) setCards(msg.data);
    });

    // 兜底轮询（推送断了也能恢复）
    const timer = setInterval(pull, 4000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [pull]);

  // 列表模式：默认选中第一个成员；成员变了就纠正
  useEffect(() => {
    if (stageMode !== "list") return;
    if (!cards.length) { if (listSel) setListSel(null); return; }
    if (!cards.some((c) => c.name === listSel)) setListSel(cards[0].name);
  }, [stageMode, cards, listSel]);

  // 实时写入：AI 一边写，代码面板一边刷新（不必等文件写完）
  useEffect(() => {
    const lw = thread?.liveWrite;
    if (!lw || !lw.path) return;
    // 同一个文件、同样的长度 → 没新内容，跳过（避免重复渲染）
    if (lw.path === lastLivePathRef.current && lw.chars === lastLiveCharsRef.current) return;
    lastLivePathRef.current = lw.path;
    lastLiveCharsRef.current = lw.chars;
    const f = {
      path: lw.path,
      name: String(lw.path).split(/[\\/]/).pop() || lw.path,
      text: lw.content || "",
      live: true,
      truncated: Boolean(lw.truncated),
      chars: Number(lw.chars || 0),
    };
    setCodeFile(f);
    setCodeTabs((ts) =>
      ts.some((t) => t.path === f.path) ? ts.map((t) => (t.path === f.path ? f : t)) : [...ts, f],
    );
    setStagePane("code");
  }, [thread?.liveWrite]);

  // 分隔条拖动：在 document 上做事件委托（不依赖 ref 时机），拖动时直接改 DOM 宽度
  useEffect(() => {
    let drag = null;
    const onDown = (e) => {
      const handle = e.target.closest && e.target.closest(".pane-splitter");
      if (!handle) return;
      const parent = handle.parentElement;
      if (!parent) return;
      const total = parent.getBoundingClientRect().width || 1;
      const files = parent.querySelector(".pane-files");
      const code = parent.querySelector(".pane-code");
      drag = {
        startX: e.clientX,
        startPct: files ? (files.getBoundingClientRect().width / total) * 100 : 33,
        total,
        files,
        code,
      };
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!drag) return;
      const deltaPct = ((e.clientX - drag.startX) / drag.total) * 100;
      const next = Math.min(62, Math.max(16, drag.startPct - deltaPct));
      if (drag.files) {
        drag.files.style.flex = `0 0 ${next}%`;
        drag.files.style.width = `${next}%`;
      }
      const host = drag.files ? drag.files.parentElement : null;
      if (host) host.style.setProperty("--tree-pct", `${next}%`);
      drag.lastPct = next;
      e.preventDefault();
    };
    const onUp = () => {
      if (drag && typeof drag.lastPct === "number") setTreePct(Math.round(drag.lastPct));
      drag = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("mouseup", onUp, true);
    document.addEventListener("pointerup", onUp, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("mouseup", onUp, true);
      document.removeEventListener("pointerup", onUp, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const host = document.querySelector(".stage-pane .pane-split");
    if (host) host.style.setProperty("--tree-pct", `${treePct}%`);
  }, [treePct, stagePane]);

  // 拖动时读取最新占比（避免闭包拿到旧值）
  const splitPctRef = useRef(33);
  useEffect(() => { splitPctRef.current = treePct; }, [treePct]);

  useEffect(() => {
    const steps = thread?.steps || [];
    const touched = steps.filter(
      (x) =>
        x.ok === true &&
        /^(write|edit|str_replace_editor|write_file|edit_file|notebook_edit|notebook)$/.test(String(x.name || "")),
    );
    if (!touched.length) return;
    const last = touched[touched.length - 1];
    const key = String(last.ts || "") + "|" + touched.length + "|" + String(last.target || "");
    if (key !== lastTouchRef.current) {
      lastTouchRef.current = key;
      setFilesRev((v) => v + 1);
      // 实时预览：把刚写入的文件直接打开到代码区（不用再手动点目录）
      // target 现在就是"文件路径或命令"：只把像路径的拿去打开
      const rawTarget = String(last.target || "").trim().replace(/^["']|["']$/g, "");
      const looksLikePath = /[\\/]/.test(rawTarget) || /\.[a-z0-9]{1,5}$/i.test(rawTarget);
      const path = looksLikePath ? rawTarget : "";
      const okStep = last.ok !== false;
      if (!okStep) {
        // 写失败：把原因（后端 tools detail）显示出来，而不是让代码区空白
        const failed = touched.filter((x) => x.ok === false).slice(-1)[0] || last;
        setWriteError(
          "写入失败：" + (failed.target || "") + (failed.detail ? " — " + failed.detail : ""),
        );
      } else if (path) {
        setWriteError("");
        ask("readFile", { path })
          .then((r) => {
            if (!r?.data) return;
            const f = {
              path,
              name: path.split(/[\\/]/).pop() || path,
              text: r.data.text || "",
              tooBig: !!r.data.tooBig,
            };
            setCodeFile(f);
            setCodeTabs((ts) =>
              ts.some((t) => t.path === path) ? ts.map((t) => (t.path === path ? f : t)) : [...ts, f],
            );
            setStagePane("code");
          })
          .catch(() => {});
      }
    }
  }, [thread?.steps]);

  const open = (card, ev) => {
    // 防御：事件缺失（如程序化调用）时不取原位矩形，放大窗直接居中打开
    const r = ev?.currentTarget?.getBoundingClientRect();
    if (r) setFrom({ left: r.left, top: r.top, width: r.width, height: r.height });
    // 记录来源表面：放大期间隐藏「原卡片本身」（iOS 图标展开效果）
    const src = ev?.currentTarget?.closest?.(".grid") ? "grid" : "side";
    setZoomSrc(src);
    setZoom(card);
  };

  const send = async (text, model, opts = {}) => {
    // ★ 工作区还没有团队：先别发，提示去加人（2026-11-11）
    //   以前这种工作区点进去直接弹"选团队"，取消后就是空屏、还没输入框；
    //   现在能进来，但发消息时给一句明确提示。
    if (sidePage === "home" && !(thread?.members || []).length) {
      await appConfirm("这个工作区还没有团队。\n\n先点「＋ 新建团队」或「加入已有团队」，加好之后再发。");
      return;
    }
    // 工作区 = 真派活；AI / 群聊 = 纯聊天（2026-11-07）
    // 以前两者都走 runMode，于是群聊里会冒出来"计划书/任务板/派卡"那套工作模式的话。
    const chatOnly = sidePage !== "home";
    // ★ 发送期间持续轮询（2026-11-07）
    // 以前 send 要等所有成员都说完才返回，界面在这 5~20 秒里一片空白。
    // 实际上每个成员说完就落库了，这里每 300ms 拉一次 → 谁说完谁先上屏。
    // 工作模式：job 化（Step 3）—— 立刻返回 jobId，进度靠 /events 推送，
    // 不用再把这次请求挂住十几秒。纯聊天仍然同步拿回复。
    // 聊天与工作都走 job 化：立刻返回，回复靠 /events 推送（2026-11-11）
    const r = await ask(
      "sendAsync",
      model ? { text, model, chatOnly, ...opts } : { text, chatOnly, ...opts },
    );
    if (!r?.data?.ok) return;
    // 卡片模式看不到对话气泡 → 发送后自动切到列表模式
    if (stageMode === "cards") {
      setStageMode("list");
      if (sidebar?.current) setListSel(sidebar.current);
    }
    setTimeout(pull, 300);
    // Rust 后端：send 只表示"已提交"，结果靠推送/轮询补上
    if (r.data.queued) {
      let n = 0;
      const t = setInterval(() => {
        pull();
        if (++n > 180) clearInterval(t);
      }, 700);
    }
  };

  // ★ 终止所有任务（2026-11-05）
  //
  // 用户点输入框那颗蓝色终止按钮时的语义：**所有任务全部停下，不许在后台跑**。
  // 后端已经把它升级成全局停止（所有组 + 调度器取消 + 不重试 + 不换人替补），
  // 这里负责：
  //   ① 把当前会话 id 一起带上（后端要按组收尾看板条目）
  //   ② 停完立刻拉一次 thread，让界面马上回到空闲（不等轮询的下一拍）
  const stopAll = useCallback(async () => {
    const gid = listSel || sidebar?.current || "";
    let note = "";
    try {
      const r = await ask("stop", gid ? { groupId: gid } : {});
      const n = String(r?.data?.note ?? "");
      note = n ? `已停止：${n.replace(/^已停止[：:]\s*/, "")}` : "已停止所有任务";
    } catch {
      /* 后端没响应也照样拉一次，让界面复位 */
      note = "已发送停止指令";
    }
    await pull();
    // 再拉一次：后端的收尾是异步的，第一次拉可能还看到 busy=true
    setTimeout(pull, 400);
    return note;
  }, [listSel, sidebar?.current, pull]);

  // v42.0：三种会话相互独立 —— 每个页签记住自己上次打开的会话
  const tabSelRef = useRef({ home: null, ai: null, chat: null });
  const kindOf = (id) => {
    const g = (sidebar?.items || []).find((x) => x.id === id);
    return g ? g.kind : null;
  };
  const tabOfKind = (k) => (k === "work" ? "home" : k === "direct" ? "ai" : "chat");
  // 切页签：左侧列表跟着换，并且**右侧会话也换到该页签自己的那个**
  // （三种聊天相互独立：工作区只看工、AI 只看单、群聊只看群）
  // 切页签：只换左侧列表，不动右侧聊天窗口（用户点了列表项才切会话）
  // 新消息或“正在思考”气泡出现时，自动滚到底
  useEffect(() => {
    const el = threadBodyRef.current;
    if (!el) return;
    // 两帧后再滚：切会话时消息是异步渲染的，只滚一次会停在顶部
    const jump = () => { el.scrollTop = el.scrollHeight; };
    jump();
    const raf = requestAnimationFrame(jump);
    const t = setTimeout(jump, 60);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
  }, [thread?.messages?.length, thread?.busy, thread?.activity?.length, listSel, thread?.gid]);

  // 切到「工作区」时：如果当前会话不是"已绑定工作区的团队"（比如是群聊/单聊残留），
  // 就清掉它——否则会出现"工作区里没有团队，聊天区还挂着旧群聊"的错位
  const switchTab = (page) => {
    setSidePage(page);
    // 只有"打开的是群聊"才套气泡；切到工作区/AI 一律取消
    if (page !== "chat") setChatSel(false);
    if (page !== "home") return;
    const items = sidebar?.items || [];
    const cur = items.find((x) => x.id === (listSel || sidebar?.current));
    const isBoundTeam = !!cur && cur.kind === "work" && String(cur.ws || "").trim() !== "";
    if (!isBoundTeam) {
      setThread(null);
      setListSel(null);
      // 后端也要把"当前会话"清掉，否则下一次轮询又把旧会话读回来（这就是"解绑后聊天区还有记录"）
      ask("select", { groupId: "" }).catch(() => {});
    }
  };
  // 兜底：聊天区里的会话必须和当前页签匹配（工作区只显示已绑定的团队）。
  // 否则解绑团队后，聊天区还会挂着上一次的会话 —— 看起来像"删了还在"。
  useEffect(() => {
    // 名单还没加载完时别做判断：否则会把"暂时查不到"当成"已删除"，误清会话
    if (!sidebar || !(sidebar.items || []).length) return;
    const activeGid = thread?.gid || sidebar?.current || listSel;
    if (!activeGid) return;
    const item = (sidebar?.items || []).find((x) => x.id === activeGid);
    const want = sidePage === "home" ? "work" : sidePage === "ai" ? "direct" : "group";
    // 工作区页只认"已绑定工作区"的团队；解绑团队（ws 为空）也在这里被踢回空状态
    const mismatch =
      !item ||
      item.kind !== want ||
      (want === "work" && !String(item.ws || "").trim());
    if (mismatch) {
      setThread(null);
      setListSel(null);
      ask("select", { groupId: "" }).catch(() => {});
    }
  }, [sidePage, sidebar, thread?.gid, listSel]);

  // ★ 团队已从工作区解绑（工作区被删）：右栏不该继续挂着旧看板/旧文件。
  //   后端 thread 已经不再返回 tickets/ledger/steps，这里把面板也收掉（2026-11-14）。
  useEffect(() => {
    if (thread?.unbound) setStagePane(null);
  }, [thread?.unbound]);

  const enterTeam = useCallback(
    async (gid) => {
      // 不要在这里用 switchTab("home")：它闭包里的 sidebar/listSel 是点击前的旧值，
      // await 之后会把刚选中的团队又当成"非绑定会话"清掉，主区就会闪一下空页。
      await selectGroup(gid);
      setListSel(gid);
      setSelKind("work");
      setSidePage("home");
      setChatSel(false);
    },
    [selectGroup]
  );

  // 主动选会话时，把它记到对应页签
  const openChat = useCallback(
    async (gid) => {
      const k = kindOf(gid);
      if (k) {
        tabSelRef.current[tabOfKind(k)] = gid;
        setSelKind(k);
      }
      await selectGroup(gid);
    },
    [kindOf, selectGroup]
  );

  // 会话分流：单（直聊）→ AI 页签；工（工作区会话）→ 工作区页签；群聊页签只留群
  const allGroups = sidebar?.items || [];
  const workChats = allGroups.filter((g) => g.kind === "work");

  // 由数据库里绑定过真实目录的会话派生出工作区卡片（同一路径只出现一张卡）
  const workspaces = useMemo(() => {
    const byPath = new Map();
    const hidden = new Set((wsHidden || []).map((p) => String(p).toLowerCase()));
    const lastSeg = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || p;
    for (const g of workChats) {
      const path = String(g.ws || "").trim();
      if (!path) continue;
      const key = path.toLowerCase();
      if (hidden.has(key) || byPath.has(key)) continue;
      byPath.set(key, { id: "ws:" + key, path, name: wsNames[key] || lastSeg(path) });
    }
    for (const w of wsExtra || []) {
      const path = String(w.path || "").trim();
      if (!path) continue;
      const key = path.toLowerCase();
      if (hidden.has(key) || byPath.has(key)) continue;
      byPath.set(key, { id: "ws:" + key, path, name: wsNames[key] || w.name || lastSeg(path) });
    }
    return [...byPath.values()];
  }, [workChats, wsExtra, wsHidden, wsNames]);

  // 文件面板的根目录（2026-11-11）：
  //   工作区会话 = 自己的工作目录；
  //   AI / 群聊 / 未选中会话 = 最近的工作区（否则会落到 Release/data/groups/<gid>
  //   这种空沙盒上，看起来就是「只有工作区能看见文件」）。
  const filesRoot =
    curKind === "work"
      ? (thread?.workDir || "")
      : (workspaces[0]?.path || thread?.workDir || "");

  // 输入框那枚工作区胶囊的数据：当前工作区 + 它下面的团队 + 其他工作区
  const curWs = useMemo(() => {
    // ★ 优先看"当前这条会话绑定的工作区"（groups.workspace_path），而不是 thread.workDir：
    //   workDir 在文件夹不存在/引擎回退时可能是空的，会一路回落到 workspaces[0]，
    //   表现就是"切了会话，面板还停在上一个工作区"。
    const cur = (sidebar?.items || []).find((g) => g.id === sidebar?.current);
    const p = String(cur?.ws || filesRoot || "").toLowerCase();
    return (
      workspaces.find((w) => String(w.path || "").toLowerCase() === p) ||
      workspaces.find((w) => String(w.path || "").toLowerCase() === String(filesRoot || "").toLowerCase()) ||
      workspaces[0] ||
      null
    );
  }, [sidebar?.items, sidebar?.current, filesRoot, workspaces]);
  const wsTeams = useMemo(
    () =>
      workChats.filter(
        (g) => curWs && String(g.ws || "").toLowerCase() === String(curWs.path || "").toLowerCase(),
      ),
    [workChats, curWs],
  );
  // 只有"有成员"的团队才算数：0 人的空壳不显示，也不计数
  const wsLiveTeams = useMemo(() => wsTeams.filter((g) => (g.members || 0) > 0), [wsTeams]);
  const otherWs = useMemo(
    () => workspaces.filter((w) => !curWs || w.id !== curWs.id),
    [workspaces, curWs],
  );
  // 当前会话的权限模式（danger-full-access / workspace-write / read-only）
  const perm = thread?.permission || (thread?.sandbox ? "workspace-write" : "danger-full-access");
  // 点空白处 / 按 Esc 收起弹层
  useEffect(() => {
    if (!wsPop && !permPop) return;
    const onDown = (e) => {
      if (!e.target.closest) return;
      if (
        !e.target.closest(".ws-tabchip") &&
        !e.target.closest(".perm-pill") &&
        !e.target.closest(".ws-pop") &&
        !e.target.closest(".perm-pop")
      ) {
        closeWs();
        setPermPop(false);
      }
    };
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      closeWs();
      setPermPop(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [wsPop, permPop, closeWs]);

  // 侧边栏「＋」下拉：点空白 / Esc 收起
  useEffect(() => {
    if (!newPop) return;
    const onDown = (e) => {
      if (!e.target.closest || !e.target.closest(".head-add")) setNewPop(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setNewPop(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [newPop]);

  // 会话下拉：点空白 / Esc 收起
  useEffect(() => {
    if (!sessPop) return;
    const onDown = (e) => {
      if (!e.target.closest || (!e.target.closest(".sess-wrap") && !e.target.closest(".sess-pop"))) setSessPop(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setSessPop(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [sessPop]);

  // 自动模式面板：点空白 / Esc 收起
  useEffect(() => {
    if (!autoPop) return;
    const onDown = (e) => {
      if (!e.target.closest || (!e.target.closest(".auto-pop") && !e.target.closest(".auto-btn"))) setAutoPop(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setAutoPop(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [autoPop]);
  // 工会话归属：后端 groups 数据带 ws（WorkspacePath）时按路径匹配工作区卡片；
  // 匹配不上（含「默认工作区」这种无路径卡）就全部归第一个工作区
  // 只按真实路径归属；路径不在任何卡片里就返回 null（不再一股脑塞进第一张卡）
  const wsIdOf = (g) => {
    const p = String(g.ws || "").trim().toLowerCase();
    if (!p) return null;
    const hit = workspaces.find((w) => String(w.path || "").toLowerCase() === p);
    return hit ? hit.id : null;
  };
  const directChats = allGroups.filter((g) => g.kind === "direct");
  const groupChats = allGroups.filter((g) => g.kind !== "work" && g.kind !== "direct");

  const groupItem = (g) => (
    <button
      key={g.id}
      className={"side-item" + (sidebar.current === g.id ? " on" : "")}
      style={
        sidebar.current === g.id
          ? { background: "rgba(47,107,255,0.05)", borderColor: "rgba(47,107,255,0.22)" }
          : undefined
      }
      onClick={() => openChat(g.id)}
      title={g.name}
    >
      {g.kind === "direct" ? (
        <span className="side-badge">单</span>
      ) : (
        <GroupAvatar members={g.avatars || []} size={30} />
      )}
      <span className="side-name">{g.name}</span>
      <span className="side-count">{g.members}</span>
      <span
        className="side-del"
        title="从工作区移除（不删除团队）"
        onClick={async (e) => {
          e.stopPropagation();
          const msg =
            `从工作区移出「${g.name}」并结束这一轮？\n\n` +
            `聊天记录、工单、看板、运行账本、记忆和项目数据都会保留；` +
            `团队成员与身份卡绑定也保留，之后可在「选择群聊/团队」里重新加入并继续。`;
          if (await appConfirm(msg)) {
            ask("unbindTeam", { groupId: g.id }).then(() => {
          // 解绑后立刻把聊天区清空，别等下一次刷新还显示旧对话
          setThread(null);
          setListSel(null);
          // 右栏面板也一起收掉：团队都移出工作区了，看板不该还挂着
          setStagePane(null);
          return pull();
        });
          }
        }}
      >
        ✕
      </span>
    </button>
  );

  // 删除 AI：单聊行的名字就是 AI 名，先查 agents 拿到真实 id 再删
  const deleteCard = async (c) => {
    if (!(await appConfirm(`删除 AI「${c.name}」？`))) return;
    const r = await ask("agents");
    const found = (r?.data || []).find((a) => a.name === c.name);
    if (found) await ask("deleteAgent", { agentId: found.id });
    setAiEditOpen(null);
    pull();
  };

  // 运行面板：模态入口和「工作流程 → 运行」内嵌页共用同一套实现
  const renderRunPanel = (embedded = false, onClose = () => setRunPanelOpen(false)) => (
    <RunPanel
      embedded={embedded}
      thread={thread}
      busy={!!thread?.busy}
      onClose={onClose}
      onStop={async () => {
        await stopAll();
        await pull();
      }}
      onPause={async () => {
        await ask("runPause", { runId: thread?.ledger?.runId });
        await pull();
        onClose();
      }}
      onContinue={() => {
        onClose();
        send("继续");
      }}
      onAcceptRisk={() => {
        onClose();
        send("继续", null, { __acceptRisk: true });
      }}
      onMerge={async () => {
        await ask("mergeApply", { mergeId: thread?.pendingMerge?.id });
        await pull();
        onClose();
      }}
      onFocusTask={(taskId) => {
        setFocusTask(taskId);
        onClose();
        setStagePane("board");
      }}
      onRetry={async (taskId) => {
        await ask("runRetry", { runId: thread?.ledger?.runId, taskId });
        await pull();
      }}
      onVerify={async () => {
        await ask("resumeVerify", { runId: thread?.ledger?.runId });
        await pull();
      }}
    />
  )

  const renderFlowBoard = () => (
    <FlowBoard
      gid={thread?.gid}
      focusTask={focusTask}
      auto={auto}
      ledger={thread?.ledger}
      onRefresh={pull}
      onOpenAuto={(pos) => {
        if (pos) setAutoPos(pos);
        setAutoPop((v) => !v);
      }}
      members={cards.length ? cards : thread?.members}
      renderRunPanel={() => renderRunPanel(true)}
      messages={thread?.messages}
      steps={thread?.steps}
      tickets={thread?.tickets}
      onTicketAct={async (kind, ticketId, patch) => {
        if (kind === "assign") {
          await ask("ticketAssign", { ticketId, ...patch });
        } else {
          await ask("ticketStatus", { ticketId, ...patch });
        }
        await pull();
      }}
      onClose={() => setStagePane(null)}
    />
  )

  // 「汇流」背景：以当前会话 id 为种子 → 每个会话拥有独一无二的场。
  // 黑白单色体系：不传 colors，GenBackdrop 使用主题各自的灰阶丝迹带（纸上墨 / 暗夜银）
  return (
    <div className="app" onMouseDown={onChromeMouseDown} onDoubleClick={onChromeDoubleClick}>
      {!sidebar ? (
        <div className="app-boot" role="status" aria-live="polite">
          <i aria-hidden="true" />
          <b>正在加载工作区…</b>
        </div>
      ) : null}
      <GenBackdrop seedKey={sidebar?.current || "app"} />
      {/* 赛博底纹（2026-11-04）：数字网格 + 渐变暗纹 + 呼吸光斑 + 扫描线。
          只在暗色主题出现（浅色主题下 display:none）——
          深色界面若只有纯色底就会读作「屏幕坏了」，得给底子加纹理。 */}
      <div className="cyber-veil" aria-hidden="true">
        <div className="cyber-pulse p1" />
        <div className="cyber-pulse p2" />
        <div className="cyber-pulse p3" />
        <div className="cyber-scan" />
      </div>
      <ConfirmHost />
      <PromptHost />
      {approvalOpen ? (
        <ApprovalInbox
          items={thread?.approvals || []}
          history={approvalHistory}
          onClose={() => setApprovalOpen(false)}
          onViewPlan={() => setApprovalOpen(false)}
          onApprovePlan={async () => {
            const p = thread?.pendingPlan;
            if (!p) return;
            let acceptRisk = false;
            const ap = (thread?.approvals || []).find((a) => a.kind === "plan" && a.refId === p.planId);
            try {
              const rv = ap?.review ? JSON.parse(ap.review) : null;
              if (rv?.safe === false) {
                const risks = Array.isArray(rv.risks) ? rv.risks.slice(0, 5).join("\n") : "";
                if (!(await appConfirm(`计划风险检查未通过：\n${risks || "（未列出原因）"}\n\n仍要批准？`))) return;
                acceptRisk = true;
              }
            } catch {
              /* 旧审批没有 review */
            }
            setApprovalOpen(false);
            send(p.request, null, {
              __approvePlan: p.planId,
              __acceptRisk: acceptRisk || undefined,
            });
          }}
          onApproveMerge={async (mergeId) => {
            setApprovalOpen(false);
            await ask("mergeApply", { mergeId });
            await pull();
          }}
          onViewMerge={() => {
            setApprovalOpen(false);
            setStagePane("board");
          }}
          onContinue={() => {
            setApprovalOpen(false);
            send("继续");
          }}
          onDecide={async (a, decision) => {
            await ask("approvalDecide", { kind: a.kind, refId: a.refId, decision });
            setApprovalOpen(false);
            if (decision === "approved" && String(a.refId || "").startsWith("task-review:")) {
              send("继续", null, { __acceptRisk: true });
            }
            await pull();
          }}
        />
      ) : null}
      {planEditOpen && thread?.pendingPlan ? (
        <PlanEditDialog plan={thread.pendingPlan} onClose={() => setPlanEditOpen(false)} onSaved={pull} />
      ) : null}
      {runPanelOpen ? renderRunPanel() : null}
      {/* 悬浮控制簇：功能行（向左生长）+ 箭头 + 窗口控制（无边框壳的标题栏职责），卡片区域直通到顶 */}
      <div className="float-ctrl">
        <div className="bar-menu" ref={menuRef}>
          <div className={"fc-row" + (menuOpen ? " open" : "")}>
            <div className="fc-clip">
              <div className="fc-in">
                <button
                  className={"send ghost" + (stagePane === "files" ? " on" : "")}
                  onClick={() => setStagePane(stagePane === "files" ? null : "files")}
                >
                  {/* 文件：文件夹 */}
                  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.6 3.9a1 1 0 0 0-.8-.4H2.5a1 1 0 0 0-1 1z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                  </svg>文件
                </button>
                <button className="send ghost" onClick={() => setShowTeam(true)}>
                  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="5.8" cy="5.3" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.4" />
                    <path d="M1.7 13.2c.4-2.4 2-3.7 4.1-3.7s3.7 1.3 4.1 3.7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    <path d="M10.5 3.4a2.3 2.3 0 0 1 0 3.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    <path d="M11.7 9.8c1.4.5 2.3 1.7 2.6 3.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  </svg>团队
                </button>
                {/* 身份库已下线（2026-11-09 标签制）：角色改用「标签」，规范改用「项目技能 + 契约」。
                    组件代码保留，需要时把这一行放开即可恢复入口。 */}
                {false ? (
                  <button className="send ghost" onClick={() => setShowIdentity(true)}>
                    身份库
                  </button>
                ) : null}
              </div>
            </div>
          </div>
          <button className={"mini chev" + (menuOpen ? " on" : "")}
            style={{ transform: menuOpen ? "translateX(26px)" : "translateX(0)" }}
            onClick={() => setMenuOpen((v) => !v)} title="功能菜单">
            {/* 向左箭头：展开后转 180° 指向右侧（收回） */}
            <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        {/* 窗口控制：无边框壳的系统级最小化 / 最大化 / 关闭（Electron IPC / WPF 桥） */}
        <div className="win-ctrl">
          <button className="wbtn" onClick={() => winCmd("min")} title="最小化">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <rect x="1.5" y="5.2" width="9" height="1.6" rx="0.8" fill="currentColor" />
            </svg>
          </button>
          <button className="wbtn" onClick={toggleMax} title={maxed ? "向下还原" : "最大化"}>
            {maxed ? (
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="1.2" y="3.6" width="6.4" height="6.4" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <path d="M4 3.4V2.6a1.4 1.4 0 0 1 1.4-1.4h4A1.4 1.4 0 0 1 10.8 2.6v4A1.4 1.4 0 0 1 9.4 8h-.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="1.8" y="1.8" width="8.4" height="8.4" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            )}
          </button>
          <button className="wbtn close" onClick={() => winCmd("close")} title="关闭">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M2.5 2.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      <div className={"layout" + (sideOpen ? "" : " side-collapsed")}>
        <aside className="side">
          <div className="side-head">
            <div className="side-head-left">
              <button
                className="side-toggle"
                onClick={() => setSideOpen(false)}
                title="收起侧边栏"
                aria-label="收起侧边栏"
                aria-expanded="true"
              >
                <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
                  <line x1="9.5" y1="4" x2="9.5" y2="20" stroke="currentColor" strokeWidth="1.7" />
                  <polyline points="16 9.5 13 12 16 14.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <span className="side-title">{sideView === "ws" ? "工作区" : "会话"}</span>
            </div>
            <div className="head-add">
              <button
                className={"mini" + (newPop ? " on" : "")}
                onClick={() => setNewPop((v) => !v)}
                title="新建"
                aria-label="新建"
                aria-expanded={newPop}
              >
                ＋
              </button>
              {newPop ? (
                <div className="new-pop" role="menu">
                  <button
                    className="new-pop-item"
                    onClick={() => {
                      setNewPop(false);
                      setAgentPick("__new__");
                      setShowAgents(true);
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                      <rect x="3" y="4.5" width="10" height="8" rx="2.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
                      <path d="M8 2.6v2M5.6 8h.02M10.4 8h.02" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                    新建 AI
                  </button>
                  <button
                    className="new-pop-item"
                    onClick={() => {
                      setNewPop(false);
                      setShowNew(true);
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                      <path d="M13.4 7.7a5.4 5.4 0 0 1-7.9 4.7L2.6 13.4l1-2.8A5.4 5.4 0 1 1 13.4 7.7z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                    </svg>
                    新建群聊
                  </button>
                  {/* 设置入口：原来行尾的「⋯」并到这里（单聊 = 编辑 AI，群聊/团队 = 会话设置） */}
                  {sidebar?.current ? (
                    <button
                      className="new-pop-item"
                      onClick={() => {
                        setNewPop(false);
                        if (isMulti) { selectGroup(sidebar.current); setShowGroup(true); }
                        else { setAgentPick(listSel); setShowAgents(true); }
                      }}
                    >
                      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                        <circle cx="8" cy="8" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                        <path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.7 3.7l1.2 1.2M11.1 11.1l1.2 1.2M12.3 3.7l-1.2 1.2M4.9 11.1l-1.2 1.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                      </svg>
                      当前会话设置
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* 两页切换：工作区 / 会话（2026-11-11 恢复） */}
          <div className="side-tabs" role="tablist">
            <button
              className={"side-tab" + (sideView === "ws" ? " on" : "")}
              role="tab"
              aria-selected={sideView === "ws"}
              onClick={() => setSideView("ws")}
            >
              工作区
            </button>
            <button
              className={"side-tab" + (sideView === "talk" ? " on" : "")}
              role="tab"
              aria-selected={sideView === "talk"}
              onClick={() => setSideView("talk")}
            >
              会话
            </button>
          </div>

          {sideView === "talk" ? (
          <>
              {/* 会话列表（2026-11-11）：只留头像 + 名字；群聊用深一点的底色区分。
                  行上不挂任何按钮 —— 编辑 AI / 群设置都在「＋」和设置里。 */}
              {agentList.map((a) => (
                <button
                  className="talk-row"
                  key={"a" + a.id}
                  onClick={() => { switchTab("ai"); openDirect(a); }}
                  title={a.name}
                >
                  <Avatar name={a.name} src={a.avatar} />
                  <span className="talk-name">{a.name}</span>
                </button>
              ))}

              {groupChats.map((g) => (
                <button
                  className="talk-row group"
                  key={"g" + g.id}
                  onClick={() => { switchTab("chat"); setChatSel(true); openChat(g.id); }}
                  title={g.name}
                >
                  {g.avatar ? (
                    <Avatar name={g.name} src={g.avatar} />
                  ) : (
                    <span className="talk-ava dark">{(g.name || "#").trim().charAt(0).toUpperCase()}</span>
                  )}
                  <span className="talk-name">{g.name}</span>
                </button>
              ))}

              {!agentList.length && !groupChats.length && (
                <div className="empty" style={{ padding: "10px 0" }}>还没有会话，点右上角 ＋ 新建</div>
              )}
            </>
          ) : (
            <div className="ws-cards">
              {workspaces.map((w) => {
                const teams = workChats.filter((g) => g.kind === "work" && wsIdOf(g) === w.id);
                // 只有"有成员的团队"才能代表工作区。绑定工作区时常会留下一个
                // 同名 0 人空壳（Agent Project），把它当成主团队会让用户点工作区
                // 后看到"还没有团队"—— 但旁边明明就有 us（4 人）。
                const liveTeams = teams.filter((g) => (g.members || 0) > 0);
                const sameName =
                  teams.find(
                    (g) =>
                      (g.members || 0) > 0 &&
                      String(g.name || "").trim() === String(w.name || "").trim(),
                  ) || null;
                const shellSameName =
                  !sameName
                    ? teams.find(
                        (g) =>
                          (g.members || 0) === 0 &&
                          String(g.name || "").trim() === String(w.name || "").trim(),
                      ) || null
                    : null;
                const soloTeam = liveTeams.length === 1 && sameName ? sameName : null;
                const childTeams = teams.filter(
                  (g) => g.id !== sameName?.id && g.id !== shellSameName?.id,
                );
                const open = !soloTeam && openWs === w.id;
                const on = sameName ? sidebar?.current === sameName.id : curWs?.id === w.id;
                const showAll = wsShowAll.has(w.id);
                const shown = showAll ? childTeams : childTeams.slice(0, 5);
                const rest = childTeams.length - shown.length;
                const activate = async () => {
                  if (sameName) {
                    // 工作区行就是同名团队的入口：点它先进入团队，再展开其余团队
                    await enterTeam(sameName.id);
                    if (!soloTeam) setOpenWs(open ? null : w.id);
                    return;
                  }
                  // 没有同名主团队：工作区行只负责展开/收起，不切换当前会话。
                  // 否则点一下展开就会异步 select 团队、刷新 thread，主区闪一下空页。
                  setOpenWs(open ? null : w.id);
                };
                return (
                  <div key={w.id} className={"ws-card" + (open ? " open" : "") + (on ? " on" : "")}>
                    <div
                      className="ws-card-head"
                      role="button"
                      tabIndex={0}
                      onClick={activate}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void activate();
                        }
                      }}
                      aria-expanded={soloTeam ? undefined : open}
                      title={w.path || w.name}
                    >
                      <svg className="ws-folder" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.6 3.9a1 1 0 0 0-.8-.4H2.5a1 1 0 0 0-1 1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                      </svg>
                      <span className="ws-card-name">{w.name}</span>
                      <span className="ws-acts">
                        <button
                          className="ws-act"
                          title="添加团队"
                          aria-label="添加团队"
                          onClick={(e) => {
                            e.stopPropagation();
                            pickGroup(w);
                          }}
                        >
                          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                            <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.25" />
                            <path d="M8 5.2v5.6M5.2 8h5.6" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
                          </svg>
                        </button>
                        <button
                          className="ws-act ws-act-more"
                          title="更多"
                          aria-label="更多"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (wsMenu?.id === w.id) {
                              setWsMenu(null);
                              return;
                            }
                            const r = e.currentTarget.getBoundingClientRect();
                            const left = Math.max(8, Math.min(r.left - 4, window.innerWidth - 184));
                            const top =
                              r.bottom + 6 + 112 > window.innerHeight
                                ? Math.max(8, r.top - 112)
                                : r.bottom + 6;
                            setWsMenu({ id: w.id, left, top });
                          }}
                        >
                          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                            <circle cx="3.5" cy="8" r="1.1" fill="currentColor" />
                            <circle cx="8" cy="8" r="1.1" fill="currentColor" />
                            <circle cx="12.5" cy="8" r="1.1" fill="currentColor" />
                          </svg>
                        </button>
                      </span>
                      {wsMenu?.id === w.id
                        ? createPortal(
                            <div
                              className="ws-menu"
                              style={{ left: wsMenu.left, top: wsMenu.top }}
                              onClick={(e) => e.stopPropagation()}
                            >
                          <button
                            onClick={async (e) => {
                              e.stopPropagation();
                              const next = await appPrompt(
                                "重命名工作区（只改显示名，不重命名文件夹）",
                                w.name,
                              );
                              if (next === null) return;
                              const name = String(next).trim();
                              if (!name) return;
                              const key = String(w.path || "").toLowerCase();
                              setWsNames((prev) => ({ ...prev, [key]: name }));
                              setWsMenu(null);
                            }}
                          >
                            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                              <path d="M3 11.8V13h1.2l6.9-6.9-1.2-1.2L3 11.8zM12.7 4.1l-.8-.8a.9.9 0 0 0-1.2 0l-.8.8 2 2 .8-.8a.9.9 0 0 0 0-1.2z" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                            </svg>
                            重命名
                          </button>
                          <button
                            className="danger"
                            onClick={async (e) => {
                              e.stopPropagation();
                              setWsMenu(null);
                              const p = String(w.path || "").toLowerCase();
                              const bound = workChats.filter(
                                (g) => (g.members || 0) > 0 && String(g.ws || "").toLowerCase() === p,
                              );
                              if (
                                !(await appConfirm(
                                  `把工作区「${w.name}」从列表里移除？\n\n` +
                                    `它下面的 ${bound.length} 个团队会保留（只是解绑），之后还能重新加回来；\n` +
                                    `但团队的聊天记录、工单、看板、运行账本、记忆和项目数据都会被清空。\n` +
                                    `磁盘上的文件夹不会被删除。`,
                                ))
                              )
                                return;
                              const r = await ask("deleteWorkspace", { workspacePath: w.path });
                              if (r?.data?.ok) {
                                setWsHidden((list) => [...new Set([...list, p])]);
                                setWsExtra((list) =>
                                  list.filter((x) => String(x.path || "").toLowerCase() !== p),
                                );
                                setWsNames((prev) => {
                                  const next = { ...prev };
                                  delete next[p];
                                  return next;
                                });
                                if (openWs === w.id) setOpenWs(null);
                                const curGid = String(sidebar?.current || listSel || "");
                                if (bound.some((g) => g.id === curGid)) {
                                  setThread(null);
                                  setListSel(null);
                                  setStagePane(null);
                                  await ask("select", { groupId: "" }).catch(() => {});
                                }
                                await pull();
                              }
                            }}
                          >
                            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                              <path d="M3.2 5h9.6M6.2 5V3.6h3.6V5M4.4 5l.6 8.1h6l.6-8.1M6.8 7.2v3.9M9.2 7.2v3.9" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            删除工作区
                          </button>
                            </div>,
                            document.body,
                          )
                        : null}
                    </div>
                    {!soloTeam ? (
                    <div className="ws-card-kids">
                      <div className="ws-card-clip">
                        <div className="ws-card-inner">
                          {childTeams.length ? (
                            <div className="ws-card-sessions">
                              {shown.map((g) => (
                                <button
                                  key={g.id}
                                  className={"ws-side-team" + (sidebar?.current === g.id ? " on" : "")}
                                  title={g.name}
                                  onClick={async () => {
                                    // 等 thread 真正切过去，再更新选中/页签；
                                    // 不能调 switchTab（闭包里的 sidebar 还是旧值）
                                    await enterTeam(g.id);
                                  }}
                                >
                                  <i
                                    className={
                                      "ws-side-dot" +
                                      (sidebar?.current === g.id && thread?.busy ? " live" : "")
                                    }
                                    aria-hidden="true"
                                  />
                                  <span>{g.name}</span>
                                  <em>{relTime(g.lastAt)}</em>
                                </button>
                              ))}
                              {rest > 0 ? (
                                <button
                                  className="ws-more"
                                  onClick={() => {
                                    setWsShowAll((prev) => {
                                      const next = new Set(prev);
                                      next.add(w.id);
                                      return next;
                                    });
                                  }}
                                >
                                  展开其余 {rest} 个团队
                                </button>
                              ) : null}
                            </div>
                          ) : (
                            <div className="ws-row-empty">
                              {teams.length ? "没有其他团队" : "这个工作区还没有团队"}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    ) : null}
                  </div>
                );
              })}
              {!workspaces.length ? (
                <div className="empty" style={{ padding: "10px 0" }}>还没有工作区，点右上角 ＋ 新建</div>
              ) : null}
            </div>
          )}

          {/* 侧边栏底部角落：概览入口 + 设置入口（概览按钮旁边） */}
          <div className="side-foot">
            <button
              className={"side-ov" + (showOverview ? " src-hidden" : "")}
              onClick={(ev) => {
                const r = ev.currentTarget.getBoundingClientRect();
                setOvFrom({ left: r.left, top: r.top, width: r.width, height: r.height });
                setShowOverview(true);
              }}
              title="模型用量概览"
            >
              {/* 信号图标：三根信号柱，模拟实时用量脉冲 */}
              <svg className="sig-ico" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="1.6" y="9.6" width="2.6" height="4.4" rx="1.3" fill="currentColor" />
                <rect x="6.7" y="6.4" width="2.6" height="7.6" rx="1.3" fill="currentColor" />
                <rect x="11.8" y="3.2" width="2.6" height="10.8" rx="1.3" fill="currentColor" />
              </svg>
            </button>
            {/* 设置入口：侧边栏底部另一角（右下），浮动手感与弹出动效与概览按钮一致 */}
            <button
              className={"side-set" + (showSettings ? " src-hidden" : "")}
              onClick={(ev) => {
                const r = ev.currentTarget.getBoundingClientRect();
                setSettingsFrom({ left: r.left, top: r.top, width: r.width, height: r.height });
                setShowSettings(true);
              }}
              title="设置"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <path d="M8 1.6v1.9M8 12.5v1.9M1.6 8h1.9M12.5 8h1.9M3.5 3.5l1.35 1.35M11.15 11.15l1.35 1.35M12.5 3.5l-1.35 1.35M4.85 11.15 3.5 12.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </aside>

        {/* AI 卡片舞台：一张大卡 = 滚动卡墙 + 底部左下角的输入坞 */}
        <main className="stage">
          <div className="grid">
            <div className="stage-main">
            <div className={"grid-scroll" + (stageMode === "list" ? " as-list" : "")}>
              {!sidebar?.current && (
                <div className="empty" style={{ padding: 40, textAlign: "center" }}>
                  <p style={{ fontSize: 15, marginBottom: 8 }}>
                    {sidePage === "home"
                      ? curWs
                        ? wsLiveTeams.length
                          ? `工作区「${curWs.name}」还没有选中团队`
                          : `工作区「${curWs.name}」还没有绑定团队`
                        : "点左侧任意会话，或从右上角 ＋ 新建"
                      : sidePage === "ai"
                        ? "点左侧任意 AI 开始对话"
                        : "点左侧任意群聊，或从右上角 ＋ 新建群聊"}
                  </p>
                  <p className="hint">
                    {sidePage === "home"
                      ? curWs
                        ? wsLiveTeams.length
                          ? "点左侧的团队进入；也可以从工作区卡片上的「添加团队」把其他团队加进来"
                          : "在左侧工作区卡片里点「添加团队」，把已有团队绑到这个工作区"
                        : "工作区与团队在输入框上方的工作区标签里管理"
                      : sidePage === "ai"
                        ? "左侧点任意 AI 即可开始"
                        : "右上角「＋ → 新建群聊」，把多个 AI 拉进来"}
                  </p>
                  {sidePage === "home" && curWs && wsLiveTeams.length ? (
                    <button
                      className="empty-cta"
                      onClick={async () => {
                        const t = wsLiveTeams[0];
                        await enterTeam(t.id);
                      }}
                    >
                      进入团队「{wsLiveTeams[0].name}」
                    </button>
                  ) : null}
                </div>
              )}
              {stageMode === "list" && hasSession ? (
                /* 列表模式（微信式）：左侧会话行 + 右侧当前会话的消息气泡
                   没有选中会话时不要渲染这层 —— 否则 listSel 还是旧值，
                   会出现"外层空状态 + 会话面板空状态"两条提示叠在一起 */
                <div className="list-wrap">
                  <div className="thread-pane">
                    {listSel ? (
                      <>
                        <div className="thread-head">
                          {/* 群名放最前，后面才是「群成员 + 头像」 */}
                          {isMulti ? (
                            <span className="thread-title">
                              {curName || (curKind === "work" ? "团队" : "群聊")}
                            </span>
                          ) : (
                            <span className="chat-ava sm">
                              {(listSel || "?").trim().charAt(0).toUpperCase()}
                            </span>
                          )}
                          {isMulti ? (
                            <span className="thread-members">
                              <span className="tm-label">成员</span>
                              {(thread?.members || []).map((m, i) => (
                                <span className="tm-ava" key={(m.name || "") + i} title={m.name}>
                                  <Avatar name={m.name} src={m.avatar} />
                                </span>
                              ))}
                            </span>
                          ) : (
                            <span className="thread-title">{listSel}</span>
                          )}
                          {isMulti ? (
                            <>
                            <span className="chip">{cards.length} 人</span>
                            {thread?.busy ? (
                              <span className="chip working-chip">
                                <i className="work-dot" aria-hidden="true" />
                                正在工作
                              </span>
                            ) : null}
                            <ModelCheck />
                            <ModePicker
                              groupId={sidebar?.current}
                              mode={curMode}
                              onSaved={pull}
                            />
                            {/* 执行中 / 工单 / 工作流程：只在工作区显示（2026-11-07）
                                AI / 群聊是纯聊天，不显示工单、工作流程、执行中 */}
                            <div className="thread-tools">
                              <button
                                className="thread-clear"
                                title="清空这个会话的聊天记录（不动记忆与工单）"
                                onClick={async () => {
                                  if (!(await appConfirm("清空这个会话的聊天记录？\n\n只删消息，记忆与工单不受影响；不可恢复。"))) return;
                                  const r = await ask("clearMessages", { groupId: sidebar?.current });
                                  await pull();
                                  void r;
                                }}
                              >
                                清空
                              </button>
                              {/* 多会话下拉：标题 + 相对时间，切换即换上下文（2026-11-11） */}
                              <span className="sess-wrap">
                                <button
                                  ref={sessBtnRef}
                                  className={"thread-clear sess-btn" + (sessPop ? " on" : "")}
                                  title="切换这个团队的会话（每条会话 = 一套独立上下文）"
                                  onClick={() => {
                                    const r = sessBtnRef.current?.getBoundingClientRect();
                                    if (r) setSessPos({ left: Math.max(8, r.right - 260), top: r.bottom + 6 });
                                    setSessPop((v) => !v);
                                  }}
                                >
                                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                                    <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
                                    <path d="M8 5v3.2l2.1 1.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                                  </svg>
                                  <span className="sess-btn-title">
                                    {sessions.find((s) => s.current)?.title || "会话"}
                                  </span>
                                  <i className="sess-caret" aria-hidden="true">▾</i>
                                </button>
                              </span>
                              {sessPop
                                ? createPortal(
                                    <div
                                      className="sess-pop"
                                      style={{ position: "fixed", left: sessPos.left, top: sessPos.top }}
                                    >
                                      <div className="sess-pop-head">这个团队的会话</div>
                                      <div className="sess-list">
                                        {sessions.map((s) => (
                                          <button
                                            key={s.id}
                                            className={"sess-item" + (s.current ? " on" : "")}
                                            onClick={async () => {
                                              if (s.current) { setSessPop(false); return; }
                                              setSessPop(false);
                                              await ask("selectSession", { sessionId: s.id });
                                              await pull();
                                            }}
                                            title={s.title}
                                          >
                                            <span className="sess-title">{s.title || "未命名会话"}</span>
                                            <span className="sess-meta">{relTime(s.updatedAt || s.createdAt)}</span>
                                          </button>
                                        ))}
                                        {!sessions.length ? <div className="sess-empty">还没有会话</div> : null}
                                      </div>
                                      <button className="sess-new" onClick={newSessionNow}>＋ 新会话</button>
                                    </div>,
                                    document.body,
                                  )
                                : null}
                              {autoPop
                                ? createPortal(
                                    <div
                                      className="auto-pop"
                                      style={{ position: "fixed", left: autoPos.left, top: autoPos.top }}
                                    >
                                      <div className="auto-head">
                                        <b>自动模式</b>
                                        <button
                                          className={"auto-switch" + (auto?.auto?.enabled ? " on" : "")}
                                          role="switch"
                                          aria-checked={auto?.auto?.enabled ? "true" : "false"}
                                          onClick={async () => {
                                            const next = { enabled: !auto?.auto?.enabled };
                                            const r = await ask("autoSet", { auto: next });
                                            if (r?.data?.auto) setAuto((a) => ({ ...(a || {}), auto: r.data.auto }));
                                            await pull();
                                          }}
                                        >
                                          <i />
                                        </button>
                                      </div>

                                      <div className="auto-grid">
                                        <label>
                                          <span>最多轮数</span>
                                          <select
                                            value={auto?.auto?.maxRounds || 5}
                                            onChange={async (e) => {
                                              const r = await ask("autoSet", { auto: { maxRounds: Number(e.target.value) } });
                                              if (r?.data?.auto) setAuto((a) => ({ ...(a || {}), auto: r.data.auto }));
                                            }}
                                          >
                                            {[3, 5, 10, 20].map((n) => (
                                              <option key={n} value={n}>{n} 轮</option>
                                            ))}
                                          </select>
                                        </label>
                                        <label>
                                          <span>预算</span>
                                          <select
                                            value={auto?.auto?.budgetTokens || 1200000}
                                            onChange={async (e) => {
                                              const r = await ask("autoSet", { auto: { budgetTokens: Number(e.target.value) } });
                                              if (r?.data?.auto) setAuto((a) => ({ ...(a || {}), auto: r.data.auto }));
                                            }}
                                          >
                                            <option value={600000}>60 万 token</option>
                                            <option value={1200000}>120 万</option>
                                            <option value={3000000}>300 万</option>
                                          </select>
                                        </label>
                                      </div>

                                      <div className="auto-sec">目标</div>
                                      <textarea
                                        className="auto-input"
                                        rows={2}
                                        placeholder="这个团队要做成什么（自动模式用它判断要不要继续）"
                                        defaultValue={auto?.goal?.objective || ""}
                                        onBlur={async (e) => {
                                          const v = e.target.value.trim();
                                          if (v === (auto?.goal?.objective || "")) return;
                                          await ask("goalSet", { objective: v });
                                          await pull();
                                        }}
                                      />
                                      <div className="auto-sec">验收标准</div>
                                      <textarea
                                        className="auto-input"
                                        rows={2}
                                        placeholder="怎样算做完（例：npm run build 通过、页面能打开）"
                                        defaultValue={auto?.goal?.acceptance || ""}
                                        onBlur={async (e) => {
                                          const v = e.target.value.trim();
                                          if (v === (auto?.goal?.acceptance || "")) return;
                                          await ask("goalSet", { acceptance: v });
                                          await pull();
                                        }}
                                      />
                                      <div className="auto-sec">目标轮数 / 同一阻塞阈值</div>
                                      <div className="auto-two">
                                        <label>
                                          <span>轮数（0=跟随自动模式）</span>
                                          <input
                                            className="auto-input auto-num"
                                            type="number"
                                            min={0}
                                            max={50}
                                            defaultValue={auto?.goal?.maxRounds || 0}
                                            onBlur={async (e) => {
                                              const v = Math.max(0, Math.min(50, Number(e.target.value) || 0));
                                              if (v === (auto?.goal?.maxRounds || 0)) return;
                                              await ask("goalSet", { maxRounds: v });
                                              await pull();
                                            }}
                                          />
                                        </label>
                                        <label>
                                          <span>同一阻塞几轮 blocked</span>
                                          <input
                                            className="auto-input auto-num"
                                            type="number"
                                            min={1}
                                            max={20}
                                            defaultValue={auto?.goal?.blockedAfterRounds || 3}
                                            onBlur={async (e) => {
                                              const v = Math.max(1, Math.min(20, Number(e.target.value) || 3));
                                              if (v === (auto?.goal?.blockedAfterRounds || 3)) return;
                                              await ask("goalSet", { blockedAfterRounds: v });
                                              await pull();
                                            }}
                                          />
                                        </label>
                                      </div>
                                      <div className={"goal-block-state" + (auto?.goal?.status === "blocked" ? " bad" : "")}>
                                        同一阻塞条件连续 {auto?.goal?.blockedRounds || 0} / {auto?.goal?.blockedAfterRounds || 3} 轮
                                        {auto?.goal?.status === "blocked" ? " · 已 blocked" : ""}
                                      </div>

                                      <div className="auto-sec">Ralph（单目标，每轮全新上下文）</div>
                                      <textarea
                                        className="auto-input"
                                        rows={2}
                                        placeholder="不可变目标（留空则用上面的目标）"
                                        value={ralphObjective}
                                        onChange={(e) => setRalphObjective(e.target.value)}
                                      />
                                      <div className="ralph-row">
                                        <label className="ralph-agent">
                                          <span>Worker</span>
                                          <select value={ralphAgent} onChange={(e) => setRalphAgent(e.target.value)}>
                                            <option value="">负责人</option>
                                            {(cards.length ? cards : thread?.members || []).map((m) => (
                                              <option key={m.id} value={m.id}>{m.name}</option>
                                            ))}
                                          </select>
                                        </label>
                                        <label>
                                          <span>轮数</span>
                                          <input
                                            className="auto-input auto-num"
                                            type="number"
                                            min={1}
                                            max={50}
                                            value={ralphRounds}
                                            onChange={(e) => setRalphRounds(Math.max(1, Math.min(50, Number(e.target.value) || 8)))}
                                          />
                                        </label>
                                        <button
                                          className="ralph-start"
                                          disabled={thread?.ralph?.status === "running"}
                                          onClick={async () => {
                                            const objective = ralphObjective.trim() || auto?.goal?.objective || "";
                                            if (!objective) return;
                                            const r = await ask("ralphStart", { objective, maxRounds: ralphRounds, agentId: ralphAgent || "" });
                                            if (r?.data?.ok) {
                                              setRalphObjective(objective);
                                              await pull();
                                            }
                                          }}
                                        >
                                          {thread?.ralph?.status === "running" ? "运行中…" : "启动 Ralph"}
                                        </button>
                                        {thread?.ralph?.status === "running" ? (
                                          <button
                                            className="ralph-stop"
                                            onClick={async () => {
                                              await ask("ralphStop", { runId: thread.ralph.id });
                                              await pull();
                                            }}
                                          >
                                            停止
                                          </button>
                                        ) : null}
                                      </div>
                                      {thread?.ralph ? (
                                        <div className="ralph-state">
                                          <span className={"ralph-status s-" + thread.ralph.status}>
                                            {thread.ralph.status} · {thread.ralph.rounds}/{thread.ralph.maxRounds}
                                          </span>
                                          <pre>{String(thread.ralph.lastReport || "").slice(-600)}</pre>
                                        </div>
                                      ) : null}

                                      <div className="auto-run">
                                        <span className={"auto-dot" + (auto?.running ? " live" : "")} />
                                        <span>
                                          {thread?.ledger?.phase === "paused"
                                            ? "已暂停 · 回复「继续」"
                                            : auto?.running
                                              ? "自动进行中"
                                              : auto?.busy
                                                ? "这一轮在跑"
                                                : auto?.auto?.enabled
                                                  ? "待命"
                                                  : "已关闭"}
                                        </span>
                                        <em>
                                          {auto?.done ?? 0}/{auto?.total ?? 0} 任务
                                          {thread?.ledger?.phase ? ` · ${thread.ledger.phase}` : ""}
                                          {auto?.stopReason ? ` · ${auto.stopReason}` : ""}
                                        </em>
                                        {auto?.goal?.status === "blocked" ? (
                                          <em className="auto-blocked" title={auto.goal.note || ""}>
                                            · blocked
                                          </em>
                                        ) : null}
                                        {auto?.running ? (
                                          <button
                                            className="auto-stop"
                                            onClick={async () => {
                                              await ask("autoStop", {});
                                              await pull();
                                            }}
                                          >
                                            停止
                                          </button>
                                        ) : null}
                                        <button className="auto-panel-btn" onClick={() => setRunPanelOpen(true)}>
                                          运行面板
                                        </button>
                                      </div>

                                      <div className="auto-sec">定时触发</div>
                                      <div className="auto-trig">
                                        {(auto?.triggers || []).map((t) => (
                                          <div className="auto-trig-row" key={t.id}>
                                            <b>
                                              {t.kind === "daily"
                                                ? `每天 ${t.spec}`
                                                : t.kind === "watch"
                                                  ? "监听文件"
                                                  : `每 ${t.spec} 分钟`}
                                            </b>
                                            <span title={t.text}>{t.text}</span>
                                            <button
                                              onClick={async () => {
                                                await ask("triggerDel", { id: t.id });
                                                await pull();
                                              }}
                                              title="删除这条定时"
                                            >
                                              ✕
                                            </button>
                                          </div>
                                        ))}
                                        <div className="auto-trig-add">
                                          <input
                                            className="auto-input"
                                            placeholder="到点要发的话（例：继续把没做完的做完）"
                                            onKeyDown={async (e) => {
                                              if (e.key !== "Enter") return;
                                              const text = e.currentTarget.value.trim();
                                              if (!text) return;
                                              e.currentTarget.value = "";
                                              await ask("triggerAdd", { kind: "interval", spec: "60", text });
                                              await pull();
                                            }}
                                          />
                                          <span>回车 = 每小时一次</span>
                                        </div>
                                        <div className="auto-trig-add">
                                          <input
                                            className="auto-input"
                                            placeholder="监听文件：粘贴路径，回车开始监听（改动就触发）"
                                            onKeyDown={async (e) => {
                                              if (e.key !== "Enter") return;
                                              const spec = e.currentTarget.value.trim();
                                              if (!spec) return;
                                              e.currentTarget.value = "";
                                              await ask("triggerAdd", {
                                                kind: "watch",
                                                spec,
                                                text: `${spec} 有改动，先看变了什么，再决定要不要调整当前任务。`,
                                              });
                                              await pull();
                                            }}
                                          />
                                          <span>回车 = 添加文件监听</span>
                                        </div>
                                      </div>
                                    </div>,
                                    document.body,
                                  )
                                : null}
                                                          </div>
                            </>
                          ) : (
                            <>
                              <span className="chip">
                                {(cards.find((c) => c.name === listSel)?.status) || "待命"}
                              </span>
                              {/* 单聊没有工单/巡检那套工具条，但"新会话"对单聊同样有用 */}
                              <button
                                className="thread-clear thread-new"
                                title="开新会话：保留聊天记录，只重置这个 AI 的上下文"
                                onClick={newSessionNow}
                              >
                                新会话
                              </button>
                              {newSessNote ? <span className="thread-note">{newSessNote}</span> : null}
                            </>
                          )}
                        </div>
                        {(() => {
                          // 巡检条只属于工作区（2026-11-07）：群聊/单聊不显示
                          if (sidePage !== "home") return null;
                          const wd = thread?.watchdog;
                          if (!wd) return null;
                          const runs = wd.runs || [];
                          // 巡检条只在「真的卡住」时才显示（2026-11-07）
                          // 平时它是纯噪音：一排绿块用户看不懂，还挡视线。
                          if (!runs.some((r) => r.phase === 'stalled')) return null;
                          const evs = (wd.events || []).slice(-3).reverse();
                          const now = Date.now();
                          if (!runs.length && !evs.length) return null;
                          return (
                            <div className="watchdog-bar" title={`卡死判定：${Math.round((wd.stallMs || 25000) / 1000)} 秒无进展`}>
                              <span className="wd-title">
                                <i className={"wd-dot" + (runs.length ? " live" : "")} aria-hidden="true" />
                                巡检
                              </span>
                              {runs.map((r) => {
                                const idle = Math.round((now - r.lastProgressAt) / 1000);
                                const phaseText =
                                  r.phase === "starting" ? "等待首字"
                                  : r.phase === "thinking" ? "思考中"
                                  : r.phase === "tooling" ? "调用工具"
                                  : r.phase === "streaming" ? "输出中"
                                  : r.phase === "stalled" ? "卡住"
                                  : r.phase === "done" ? "完成"
                                  : r.phase === "failed" ? "失败"
                                  : r.phase;
                                return (
                                  <span className={"wd-run" + (r.phase === "stalled" ? " bad" : "")} key={r.member}>
                                    <b>{r.member}</b>
                                    <span className="wd-phase">{phaseText}</span>
                                    {idle >= 3 ? <span className="wd-idle">{idle}s</span> : null}
                                  </span>
                                );
                              })}
                              {evs.map((e, i) => (
                                <span className={"wd-ev k-" + e.kind} key={i}>
                                  {e.kind === "stall" ? "卡死" : e.kind === "retry" ? "重试" : e.kind === "recover" ? "恢复" : e.kind === "end" ? "结束" : "开始"}
                                  ·{e.member}
                                </span>
                              ))}
                            </div>
                          );
                        })()}
                        {stagePane === "board" ? (
                          <div className="flow-top">{renderFlowBoard()}</div>
                        ) : null}
                        <div
                          className={
                            // 气泡版式：群聊页签 + 当前打开的确实是群聊
                            // （点页签本身不切换内容，所以不能只看页签）
                            "thread-body" + (sidePage === "chat" && chatSel ? " chat-mode" : "")
                          }
                          ref={threadBodyRef}
                        >
                          {thread?.pendingPlan ? (
                            <div className="plan-card" role="region" aria-label="待批准的项目计划">
                              <div className="plan-card-head">
                                <span className="plan-card-kicker">待批准</span>
                                <b>{thread.pendingPlan.goal || "项目计划"}</b>
                              </div>
                              {thread.pendingPlan.scope ? (
                                <p className="plan-card-line">
                                  <em>范围</em>
                                  {thread.pendingPlan.scope}
                                </p>
                              ) : null}
                              {thread.pendingPlan.assumptions?.length ? (
                                <div className="plan-card-line">
                                  <em>假设</em>
                                  <span>
                                    {thread.pendingPlan.assumptions.map((x, i) => (
                                      <span key={i} className="plan-card-chip">{x}</span>
                                    ))}
                                  </span>
                                </div>
                              ) : null}
                              {thread.pendingPlan.acceptance?.length ? (
                                <div className="plan-card-line">
                                  <em>验收</em>
                                  <span>
                                    {thread.pendingPlan.acceptance.map((x, i) => (
                                      <span key={i} className="plan-card-chip ok">{x}</span>
                                    ))}
                                  </span>
                                </div>
                              ) : null}
                              {thread.pendingPlan.tasks?.length ? (
                                <div className="plan-card-tasks">
                                  {thread.pendingPlan.tasks.map((t) => (
                                    <div key={t.id} className="plan-card-task">
                                      <b>{t.id}</b>
                                      <span>{t.to}</span>
                                      <span>{t.ask}</span>
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                              <div className="plan-card-foot">
                                <button
                                  className="plan-approve"
                                  onClick={async () => {
                                    const review = planReview?.review;
                                    let acceptRisk = false;
                                    if (review && review.safe === false) {
                                      const risks = (review.risks || []).slice(0, 5).join("\n");
                                      if (!(await appConfirm(`计划风险检查未通过：\n${risks || "（未列出原因）"}\n\n仍要批准并开始？`))) return;
                                      acceptRisk = true;
                                    }
                                    send(thread.pendingPlan.request, null, {
                                      __approvePlan: thread.pendingPlan.planId,
                                      __acceptRisk: acceptRisk || undefined,
                                    });
                                  }}
                                >
                                  批准并开始
                                </button>
                                <button className="plan-edit-btn" onClick={() => setPlanEditOpen(true)}>
                                  修改计划
                                </button>
                                <button
                                  className="plan-edit-btn"
                                  onClick={async () => {
                                    setPlanReview({ loading: true });
                                    const r = await ask("reviewPlan", { groupId: thread.pendingPlan ? undefined : undefined });
                                    setPlanReview(r?.data || { error: r?.error || "审查失败" });
                                  }}
                                >
                                  审查计划
                                </button>
                                <span>要改计划，直接在下面说哪里要改；发送后会重新规划。</span>
                              </div>
                              {planReview ? (
                                <div className="plan-review">
                                  {planReview.loading ? "审查中…" : planReview.error ? `审查失败：${planReview.error}` : (
                                    <>
                                      <b className={planReview.review?.safe ? "safe" : "unsafe"}>
                                        {planReview.review?.safe ? "风险检查通过" : "发现风险"}
                                      </b>
                                      {(planReview.review?.risks || []).map((x, i) => <span key={"r" + i}>⚠ {x}</span>)}
                                      {(planReview.review?.suggestions || []).map((x, i) => <span key={"s" + i}>建议：{x}</span>)}
                                      {!planReview.review ? <span>{String(planReview.raw || "").slice(0, 500)}</span> : null}
                                    </>
                                  )}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                          {(() => {
                            const all = thread?.messages || [];
                            const msgs = isMulti
                              ? all                                   // 群聊/团队：全流水
                              : all.filter((m) => m.role === "user" || m.author === listSel);
                            if (threadLoading) {
                              return <p className="hint">正在打开团队…</p>;
                            }
                            if (!msgs.length) {
                              return (
                                <p className="hint">
                                  {isMulti
                                    ? "这个团队还没有消息，在下面输入框里说点什么"
                                    : "这个 AI 还没有消息，在下面输入框里说点什么"}
                                </p>
                              );
                            }
                            return msgs.map((m) => (
                              <div key={m.id} className={"bubble " + (m.role === "user" ? "me" : "ai")}>
                                {m.role !== "user" ? (
                                  <div className="bubble-who">
                                    {(() => {
                                      const mem = (thread?.members || []).find((x) => x.name === m.author);
                                      return (
                                        <>
                                          <Avatar name={m.author} src={mem?.avatar} />
                                          <span>{m.author}</span>
                                        </>
                                      );
                                    })()}
                                  </div>
                                ) : null}
                                {m.role !== "user" && m.html ? (
                                  <div
                                    className="bubble-text md"
                                    dangerouslySetInnerHTML={{ __html: highlightHtmlBlocks(m.html) }}
                                  />
                                ) : (
                                  <div className="bubble-text">{m.text}</div>
                                )}
                                {m.time ? <div className="bubble-time">{m.time}</div> : null}
                              </div>
                            ));
                          })()}
                          {/* 思考框：规划书等内部输出只在这里出现 */}
                          {sidePage === "home" ? (
                            <ThinkingBox thinking={thread?.thinking} reasoning={thread?.reasoning} busy={!!thread?.busy} />
                          ) : null}

                          {/* 工作流程：收进输入框上方的「工作流程」小卡片里，不再占聊天区 */}

                          {thread?.busy ? (
                            <>

                              {/* 流式气泡：接活的成员不在聊天区单独占一条，他们在"执行中"卡片里 */}
                              {Object.entries(thread?.streams || {})
                                .map(([rawNm, txt]) => ({ nm: String(rawNm).split("::").pop(), txt }))
                                .filter((x) => !workerNames.has(x.nm))
                                // 该成员已经有落库消息 → 不再显示流式气泡（去重，2026-11-07）
                                // 用"清洗过思考"的文本比较：思考段会让尾巴对不上，导致去重失效
                                .filter((x) => {
                                  const msgs = thread?.messages || [];
                                  const last = [...msgs].reverse().find((m) => m.role !== "user" && m.author === x.nm);
                                  if (!last) return true;
                                  const tail = cleanThink(x.txt);
                                  const saved = cleanThink(last.text);
                                  if (!tail || !saved) return true;
                                  return !(saved.includes(tail.slice(-40)) || tail.includes(saved.slice(-40)));
                                })
                                .map((x) => (
                                  <StreamBubble key={x.nm} text={x.txt} name={x.nm} showTag={sidePage === "home"} />
                                ))}
                              {/* 「正在思考…（2s，无新内容）」这种占位只在工作区出现（2026-11-07）
                                  AI / 群聊就是纯聊天：没内容就空着，有内容直接流进气泡 */}
                              {sidePage === "home" ? (
                                <ThinkingBubbles
                                  activity={(thread?.activity || []).filter((a) => {
                                    const nm = String(a.text || "").split(" ")[0];
                                    return !(thread?.streams && thread.streams[nm]);
                                  })}
                                />
                              ) : null}
                            </>
                          ) : null}
                        </div>
                        {sbThumb.show ? (
                          <div className="tsb" aria-hidden="true">
                            <div className="tsb-thumb" style={{ top: sbThumb.top + "px", height: sbThumb.height + "px" }} />
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p className="hint" style={{ padding: 20 }}>
                        {sidePage === "home"
                          ? "这个工作区里还没有团队 —— 点输入框上方的工作区标签，再「＋ 加入」"
                          : sidePage === "ai"
                            ? "左边选一个 AI 开始对话"
                            : "群聊页签里还没有群"}
                      </p>
                    )}
                  </div>
                </div>
              ) : hasSession && sidePage === "home" && !(thread?.members || []).length ? (
                <p className="hint" style={{ padding: 20 }}>
                  这个团队里还没有成员 —— 在左侧选一个有成员的团队，或点输入框上方的工作区标签「＋ 加入」
                </p>
              ) : (
                cards.map((c) => (
                  <div key={c.id} className="slot">
                    <Card card={c} onOpen={open} hidden={zoom?.id === c.id && zoomSrc === "grid"} />
                  </div>
                ))
              )}
            </div>
            {/* 输入框 + 下面一行：工作空间 / 权限（参考 DSH 的排法，标签贴在框下面）
                没选中会话时不显示：发出去也不知道发给谁 */}
            <div
              className="composer-wrap"
              ref={composerRef}
              style={hasSession ? undefined : { display: "none" }}
            >
              {/* 活动流 + 执行中/工单：浮在输入框上边，聊天文字从下面穿过去 */}
              <div className="chat-overlay">
                {thread?.activity && thread.activity.length ? (
                  <ActivityStrip items={thread.activity} busy={!!thread?.busy} />
                ) : null}
              </div>

              <Composer
                busy={!!thread?.busy}
                onSend={send}
                onStop={stopAll}
                mode={stageMode}
                onMode={setStageMode}
                workDir={thread?.workDir}
                sandbox={thread?.sandbox}
                wsTab={
                  <button
                    ref={wsTabRef}
                    className={"ws-tabchip" + (wsPop ? " open" : "")}
                    onClick={() => { setPermPop(false); wsPop ? closeWs() : setWsPop(true); }}
                    title={curWs?.path || "还没有绑定工作区"}
                    aria-expanded={wsPop}
                  >
                    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                      <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.6 3.9a1 1 0 0 0-.8-.4H2.5a1 1 0 0 0-1 1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                    </svg>
                    <span>{curWs?.name || "选择工作空间"}</span>
                    <i className="ws-chip-caret" aria-hidden="true">
                      <svg viewBox="0 0 10 10" width="9" height="9">
                        <path d="M2 6.5 5 3.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </i>
                  </button>
                }
                permBtn={
                  <button
                    className={"perm-pill" + (perm === "danger-full-access" ? " full" : "") + (permPop ? " on" : "")}
                    onClick={() => { setWsPop(false); setWsClosing(false); setPermPop((v) => !v); }}
                    title="当前会话的权限模式（点开可改）"
                    aria-expanded={permPop}
                  >
                    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
                      <path d="M8 4.6v4.2M8 11.2v.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                    <span>{PERM_LABEL[perm] || "权限"}</span>
                    <i className="ws-chip-caret" aria-hidden="true">
                      <svg viewBox="0 0 10 10" width="9" height="9">
                        <path d="M2 6.5 5 3.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </i>
                  </button>
                }
                mergeBtn={
                  thread?.pendingMerge ? (
                    <button
                      className={"merge-chip" + (thread.pendingMerge.status === "blocked" ? " blocked" : "")}
                      onClick={() => setStagePane("board")}
                      title={thread.pendingMerge.note || "这一轮的改动还在隔离区，点开确认合并"}
                    >
                      <i aria-hidden="true" />
                      {thread.pendingMerge.status === "blocked" ? "验证未过 · 待处理" : "待合并"}
                    </button>
                  ) : null
                }
                approvalBtn={
                  thread?.approvals?.length ? (
                    <button
                      className="approval-chip"
                      onClick={async () => {
                        setApprovalOpen(true);
                        const r = await ask("approvals");
                        setApprovalHistory(r?.data?.history || []);
                      }}
                    >
                      待确认 {thread.approvals.length}
                    </button>
                  ) : null
                }
              />

              {permPop ? (
                <div className="perm-pop" role="menu" aria-label="权限模式">
                  <div className="perm-pop-head">权限模式</div>
                  {[
                    ["danger-full-access", "允许完全访问", "可读写任意路径、可执行命令"],
                    ["workspace-write", "仅工作区可写", "只能改工作区里的文件"],
                    ["read-only", "只读", "只能看，不能改"],
                  ].map(([k, t, d]) => (
                    <button
                      key={k}
                      className={"perm-opt" + (perm === k ? " on" : "")}
                      onClick={async () => {
                        setPermPop(false);
                        await ask("groupPerm", { mode: k });
                        await pull();
                      }}
                    >
                      <b>{t}</b>
                      <span>{d}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {wsPop ? (
                <div ref={wsPopRef} className={"ws-pop" + (wsClosing ? " closing" : "")} role="dialog" aria-label="工作区与团队">
                  <div className="ws-pop-head">
                    <span>工作区</span>
                    <button className="ws-pop-x" onClick={() => closeWs()} aria-label="关闭">✕</button>
                  </div>

                  {/* 全部工作区：一行一个，点一下就切过去（切到它名下的第一个团队） */}
                  <div className="ws-list">
                    {workspaces.map((w) => {
                      const teams = workChats.filter((g) => g.kind === "work" && wsIdOf(g) === w.id);
                      // 0 人的空壳团队不算"有团队"
                      const liveTeams = teams.filter((g) => (g.members || 0) > 0);
                      const live = liveTeams.length;
                      const label = live ? `${live} 团队` : "没团队";
                      const on = curWs?.id === w.id;
                      return (
                        <button
                          key={w.id}
                          className={"ws-row" + (on ? " on" : "") + (live ? "" : " zero")}
                          title={w.path || w.name}
                          onClick={async () => {
                            if (on) { closeWs(); return; }
                            // 有人的团队优先；只有空壳团队也进去（能看空态+输入框）
                            const t = liveTeams[0] || teams[0];
                            closeWs();
                            // 连团队记录都没有：直接开「新建团队」（比弹"选团队"更顺），
                            // 想复用已有团队时面板里还有「＋ 加入团队」
                            if (!t) { setSidePage("home"); setNewTeamFor(w); return; }
                            await enterTeam(t.id);
                          }}
                        >
                          <span className="ws-row-mark" aria-hidden="true" />
                          <span className="ws-row-main">
                            <b>{w.name}</b>
                            <span>{w.path || "没有绑定文件夹"}</span>
                          </span>
                          <span className={"ws-row-n" + (live ? "" : " zero")}>{label}</span>
                        </button>
                      );
                    })}
                    {!workspaces.length ? <div className="ws-pop-empty">还没有工作区，点下面新建</div> : null}
                  </div>

                  {/* 只有"真有人"的团队才列出来；一个都没有就只留一个「＋ 加入团队」 */}
                  {wsLiveTeams.length ? (
                    <>
                      <div className="ws-pop-sec">
                        团队 <i>{wsLiveTeams.length}</i>
                        <button
                          className="ws-pop-add"
                          onClick={() => { setWsPop(false); pickGroup(curWs); }}
                          title="把已有的群聊/团队加入这个工作区"
                        >
                          ＋ 加入
                        </button>
                      </div>
                      {wsLiveTeams.map((g) => (
                        <div className="ws-pop-team" key={g.id}>
                          <button
                            className="ws-pop-team-main"
                            onClick={async () => { closeWs(); await enterTeam(g.id); }}
                            title={"打开团队：" + g.name}
                          >
                            <span className="ws-pop-team-dot" aria-hidden="true" />
                            <span className="ws-pop-team-name">{g.name}</span>
                            <span className="ws-pop-team-meta">{g.members} 人</span>
                          </button>
                          {/* 从工作区解绑：保留团队本身，不彻底删除 */}
                          <button
                            className="ws-pop-team-del"
                            title="从工作区移除团队（保留团队本身）"
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (!(await appConfirm(`从工作区移除团队「${g.name}」？\n\n聊天记录、工单、运行账本和记忆都会保留；团队仍在「团队」里，之后可重新加入。`))) return;
                              const r = await ask("unbindTeam", { groupId: g.id });
                              if (r?.error || (r?.data && r.data.ok === false)) return;
                              // 移除的可能是当前会话：允许自动重选一个，别停在白屏
                              autoPickedRef.current = false;
                              await pull();
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </>
                  ) : (
                    <button
                      className="ws-add-team"
                      onClick={() => { setWsPop(false); pickGroup(curWs); }}
                      title="把已有的群聊/团队加入这个工作区"
                    >
                      <span aria-hidden="true">＋</span> 加入团队
                    </button>
                  )}

                  <div className="ws-pop-acts">
                    <button className="ws-act" onClick={() => { closeWs(); setStagePane("files"); }}>
                      <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                        <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.6 3.9a1 1 0 0 0-.8-.4H2.5a1 1 0 0 0-1 1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                      </svg>
                      打开文件
                    </button>
                    <button className="ws-act primary" onClick={() => { closeWs(); addWorkspace(); }}>
                      ＋ 新建工作区
                    </button>
                  </div>
                  {/* 以前删掉的工作区会被记住并隐藏：这里可以一次性恢复，避免"我明明建过却看不到" */}
                  {wsHidden.length ? (
                    <button
                      className="ws-restore"
                      onClick={() => { setWsHidden([]); }}
                      title="把之前移除的工作区重新显示出来"
                    >
                      恢复已移除的 {wsHidden.length} 个工作区
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            </div>
            {/* 右侧面板：文件 / 代码。关闭时用等宽占位，保证聊天区宽度不变、间距为 0 */}
            {stagePane && stagePane !== "board" ? (
              <div
                className={"stage-pane mode-" + stagePane + (codeOpen ? "" : " code-closed")}
                style={paneW ? { ["--pane-w"]: paneW + "px" } : undefined}
              >
                <div className="pane-resizer" title="拖动调整面板宽度" onMouseDown={onPaneResizeDown} />
                {stagePane === "board" ? (
                  // ★ 工作流程看板（2026-11-10）：把看板的全部功能（AI 交互 / 缺陷工单 /
                  //   工具·MCP / 代码变更 / 任务图 + 泳道/放射视图）搬进右侧面板，
                  //   和代码区共用同一个位置，不再单独开一个浮层。
                  <div className="pane-board">
                    <FlowBoard
                      gid={thread?.gid}
                      focusTask={focusTask}
                      auto={auto}
                      ledger={thread?.ledger}
                      onRefresh={pull}
                      onOpenAuto={(pos) => {
                        if (pos) setAutoPos(pos);
                        setAutoPop((v) => !v);
                      }}
                      members={cards.length ? cards : thread?.members}
                      renderRunPanel={() => renderRunPanel(true)}
                      messages={thread?.messages}
                      steps={thread?.steps}
                      tickets={thread?.tickets}
                      onTicketAct={async (kind, ticketId, patch) => {
                        if (kind === "assign") {
                          await ask("ticketAssign", { ticketId, ...patch });
                        } else {
                          await ask("ticketStatus", { ticketId, ...patch });
                        }
                        await pull();
                      }}
                      onClose={() => setStagePane(codeOpen ? "code" : "files")}
                    />
                  </div>
                ) : (
                  <>
                <div className={"pane-split" + (codeOpen ? "" : " no-code")}>
                  <div className="pane-code">
                    <div className="code-tabs" style={codeTabs.length ? undefined : { display: "none" }}>
                      {codeTabs.map((t) => (
                        <button
                          key={t.path}
                          className={"code-tab" + (codeFile?.path === t.path ? " on" : "")}
                          onClick={() => setCodeFile(t)}
                          title={t.path}
                        >
                          {(() => {
                            const fm = fileMeta(t.name);
                            return (
                              <>
                                <span className="ft-icon" style={{ color: fm.color }}>
                                  <FileGlyph kind={fm.kind} color={fm.color} size={14} />
                                </span>
                                <span className="code-tab-name" style={{ color: fm.color }}>{t.name}</span>
                              </>
                            );
                          })()}
                          <span
                            className="code-tab-x"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCodeTabs((ts) => {
                                const rest = ts.filter((x) => x.path !== t.path);
                                if (codeFile?.path === t.path) setCodeFile(rest[rest.length - 1] || null);
                                return rest;
                              });
                            }}
                          >✕</span>
                        </button>
                      ))}
                      {/* 文件区关闭后，这里留一个恢复按钮 —— 否则关掉就找不回来了 */}
                      {!filesOpen ? (
                        <button
                          className="icon-btn fp-btn code-files-restore"
                          title="打开文件区域"
                          onClick={() => setFilesOpen(true)}
                        >
                          <FpIcon kind="folder" size={14} />
                        </button>
                      ) : null}
                    </div>
                    {writeError ? (
                      <div className="code-write-error" role="status">
                        {writeError}
                        <button className="cwe-x" onClick={() => setWriteError("")}>✕</button>
                      </div>
                    ) : null}
                    <CodePane
      rev={filesRev}
      file={codeFile}
      onOpenFile={(f) => {
        setCodeFile(f);
        setCodeTabs((ts) =>
          ts.some((t) => t.path === f.path) ? ts.map((t) => (t.path === f.path ? f : t)) : [...ts, f],
        );
      }}
    />
                  </div>

                  <div
                    className="pane-files"
                  >
                    <FilesPane
        rev={filesRev}
        workDir={filesRoot}
        sandbox={!!thread?.sandbox}
        livePaths={thread?.livePaths || null}
        isolatedWrite={thread?.isolatedWrite || null}
        onClose={() => setStagePane(null)}
        termOpen={dockTerm}
        onToggleTerm={(force) => setDockTerm((v) => (typeof force === 'boolean' ? force : !v))}
        onOpenCode={(f) => {
          setCodeFile(f);
          setCodeTabs((ts) =>
            ts.some((t) => t.path === f.path) ? ts.map((t) => (t.path === f.path ? f : t)) : [...ts, f],
          );
        }}
        onToggleBoard={() => setStagePane((v) => (v === "board" ? null : "board"))}
        codeOpen={codeOpen}
        boardOpen={stagePane === "board"}
        mergePending={thread?.pendingMerge || null}
        filesOpen={filesOpen}
        onToggleFiles={() => setFilesOpen((v) => !v)}
      />
                  </div>
                </div>
                  </>
                )}
                {dockTerm ? <DockTerminal onClose={() => setDockTerm(false)} wsPath={(chats.find((g) => g.id === chatSel) || {}).ws || ""} /> : null}
              </div>
            ) : null}
          </div>
        </main>
      </div>

      {!sideOpen ? (
        <button
          className="side-toggle floating"
          onClick={() => setSideOpen(true)}
          title="展开侧边栏"
          aria-label="展开侧边栏"
          aria-expanded="false"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
            <line x1="9.5" y1="4" x2="9.5" y2="20" stroke="currentColor" strokeWidth="1.7" />
            <polyline points="13 9.5 16 12 13 14.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : null}

      {zoom ? (
          <ZoomLayer
            card={zoom}
            from={from}
            onClose={() => setZoom(null)}
            messages={(thread?.messages || []).filter((m) => m.author === zoom?.name)}
          />
        ) : null}
      {showSettings ? <SettingsPanel onClose={() => setShowSettings(false)} from={settingsFrom} /> : null}
      {showFiles ? <FilePanel onClose={() => setShowFiles(false)} /> : null}
      {showTeam ? (
        <TeamPanel
          workspaces={workspaces}
          teams={workChats}
          onOpenTeam={(id) => openChat(id)}
          onCreated={() => pull()}
          onClose={() => setShowTeam(false)}
        />
      ) : null}
      {showIdentity ? <IdentityPanel onClose={() => setShowIdentity(false)} onRefresh={pull} /> : null}
      {newTeamFor ? (
        <NewTeamPanel
          workspace={newTeamFor}
          onClose={() => setNewTeamFor(null)}
          onCreated={() => { setNewTeamFor(null); pull(); }}
        />
      ) : null}
      {showOverview ? (
        <OverviewCard cards={cards} from={ovFrom} onClose={() => setShowOverview(false)} />
      ) : null}
      <DialogQueue />
      {showNew ? <NewGroupPanel onClose={() => setShowNew(false)} onCreated={pull} /> : null}
      {showPick ? (
        <PickGroupPanel
          onDeleted={() => { autoPickedRef.current = false; pull(); }}
          groups={sidebar?.items || []}
          agents={agentList}
          current={sidebar?.current}
          onPick={async (gid) => {
            // 团队（kind=work）：直接把这条会话绑到工作区（单向选择，不复制）
            const picked = (sidebar?.items || []).find((x) => x.id === gid);
            const pickedIsTeam = !!(picked && picked.kind === "work");
            if (pickWs?.path && pickedIsTeam) {
              const b = await ask("bindTeam", { groupId: gid, workspacePath: pickWs.path });
              if (b?.data?.ok) {
                // 后端每次加入工作区都会复制出一个全新实例 → 打开的是实例 id
                await openChat(b.data.id || gid);
                setShowPick(false);
                pull();
                return;
              }
            }
            // 工作区里的群聊 = 独立的「团队」会话（记忆与群聊隔离）
            if (pickWs?.path) {
              const r = await ask("ensureTeam", { groupId: gid, workspacePath: pickWs.path });
              const teamId = r?.data?.id;
              if (teamId) {
                await openChat(teamId);
                setShowPick(false);
                pull();
                return;
              }
            }
            await openChat(gid);
            setShowPick(false);
          }}
          onPickAgent={async (a) => {
            await openDirect(a);
            setShowPick(false);
          }}
          onClose={() => setShowPick(false)}
        />
      ) : null}
      {showAgents ? <AgentPanel onClose={() => setShowAgents(false)} pickName={agentPick} /> : null}
      {showGroup ? (
        <GroupPanel
          groupId={sidebar?.current}
          onClose={() => setShowGroup(false)}
          onSaved={() => { autoPickedRef.current = false; pull(); }}
        />
      ) : null}
    </div>
  );
}

/**
 * 错误边界（2026-11-10）
 *
 * 以前任何一个组件在渲染时抛错，整个应用就白屏 —— 屏幕上什么都没有，
 * 也没法知道哪里错了。这里接住错误：界面显示一句话，同时把堆栈写进后端 trace。
 */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { err: null };
  }
  static getDerivedStateFromError(err) {
    return { err };
  }
  componentDidCatch(err, info) {
    try {
      ask("diagLayout", {
        data: {
          jsError: String((err && (err.stack || err.message)) || err).slice(0, 900),
          where: String((info && info.componentStack) || "").slice(0, 400),
        },
      });
    } catch {
      /* ignore */
    }
  }
  render() {
    if (this.state.err) {
      return (
        <div className="fatal-error">
          <h3>界面出错了</h3>
          <p>{String((this.state.err && this.state.err.message) || this.state.err)}</p>
          <p className="fatal-hint">错误已记录。刷新（Ctrl+R）可恢复；把这句话发给开发者能定位问题。</p>
          <button className="send" onClick={() => this.setState({ err: null })}>重试</button>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")).render(<ErrorBoundary><App /></ErrorBoundary>);
