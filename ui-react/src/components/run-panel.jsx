/**
 * 运行面板（2026-11-22 从 main.jsx 抽出，原 136-1070 行）
 *
 * 成员运行态 / 任务卡片 / 交互记录（看板右侧那块）。依赖 Avatar、EvidenceDialog、ask。
 * 内容逐字复制，只加了 export。
 */
import { useMemo, useEffect, useRef, useState } from "react";
import { handoffPairs } from "../flowEvents.js";
import { ask } from "../bridge.js";
import { EVENT_LABEL } from "../lib/constants.js";
import { fmtMs, hhmm } from "../lib/format.js";
import { taskStateLabel } from "../lib/taskState.js";
import {
  buildCollaborationInteractions,
  interactionLabel,
  layoutCollaborationNodes,
} from "../lib/collaborationGraph.js";
import { Avatar } from "./avatar.jsx";
import { EvidenceDialog } from "./evidence-dialog.jsx";
import { UsageVial } from "./usage-vial.jsx";

export function RunPanel({ thread, busy, onClose, onStop, onPause, onContinue, onAcceptRisk, onRetry, onVerify, onMerge, onFocusTask }) {
  const [events, setEvents] = useState(null);
  const [artifacts, setArtifacts] = useState(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState(null);
  const [taskReviews, setTaskReviews] = useState({});
  const [taskEvidence, setTaskEvidence] = useState(null);
  const [agentFilter, setAgentFilter] = useState("");
  const [runSection, setRunSection] = useState("overview");
  const runContentRef = useRef(null);
  const [replay, setReplay] = useState(null);
  const [replayPaused, setReplayPaused] = useState(false);
  const [workBrief, setWorkBrief] = useState(null);
  const replayRef = useRef(null);
  useEffect(() => {
    if (replay === null || replayPaused) return undefined;
    const list = (events || []).slice(-120);
    if (replay >= list.length - 1) return undefined;
    replayRef.current = setTimeout(() => setReplay((n) => (n === null ? null : n + 1)), 450);
    return () => clearTimeout(replayRef.current);
  }, [replay, replayPaused, events]);
  useEffect(() => {
    runContentRef.current?.scrollTo?.({ top: 0 });
  }, [runSection]);
  const runId = String(thread?.ledger?.runId || "");
  useEffect(() => {
    let alive = true;
    if (!runId) return undefined;
    (async () => {
      const [ev, art] = await Promise.all([
        ask("runEvents", { runId, limit: 600 }),
        ask("artifacts", { runId }),
      ]);
      if (!alive) return;
      setEvents(ev?.data?.items || []);
      setArtifacts(art?.data?.files || []);
    })();
    return () => { alive = false; };
  }, [runId]);
  // 跨轮任务时间线：runEvents 只回答"这一轮发生了什么"，这里回答
  // "项目此前做完了哪些任务、留下了哪些验证证据和未关闭问题"。
  useEffect(() => {
    let alive = true;
    ask("workBrief", { runId, maxRuns: 8, maxChars: 12000 })
      .then((r) => {
        if (alive) setWorkBrief(r?.data || null);
      })
      .catch(() => {
        if (alive) setWorkBrief(null);
      });
    return () => {
      alive = false;
    };
  }, [runId, busy, events?.length]);
  // ★ B 档第 2 条：待回答的问题 —— 成员问完就结束回合，答案投回它的信箱
  useEffect(() => {
    let alive = true;
    if (!runId) {
      setQuestions([]);
      return undefined;
    }
    ask("questionList", { runId, status: "pending" })
      .then((r) => {
        if (alive) setQuestions(r?.data?.items || []);
      })
      .catch(() => {
        if (alive) setQuestions([]);
      });
    return () => {
      alive = false;
    };
  }, [runId, busy, events?.length]);
  // ★ 返工欠账：任务行上的红点数据源（跨轮也能看到，后端按 gid 查）
  useEffect(() => {
    let alive = true;
    if (!runId) {
      setFeedback([]);
      return undefined;
    }
    ask("runFeedback", { runId })
      .then((r) => {
        if (alive) setFeedback(r?.data?.items || []);
      })
      .catch(() => {
        if (alive) setFeedback([]);
      });
    return () => {
      alive = false;
    };
  }, [runId, busy, events?.length]);
  const answerQuestion = async (q) => {
    const text = String(answerDraft[q.id] || "").trim();
    if (!text) return;
    try {
      await ask("questionAnswer", { questionId: q.id, answer: text, by: "负责人" });
      setQuestions((list) => list.filter((x) => x.id !== q.id));
      setAnswerDraft((m) => ({ ...m, [q.id]: "" }));
    } catch {
      /* 回答失败保持原样，让人再试一次 */
    }
  };
  const tasks = thread?.ledger?.tasks || [];
  const phase = thread?.ledger?.phase || "—";
  // ★ 2026-11-21「轨迹」：把 run_events 摊成一条按时间排的流（LangSmith Trajectories 的思路）——
  //   每一行是一个动作（开跑 / 接活 / 工具调用 / 交活），带相对上一行的间隔和耗时，
  //   比原来"灰色小字一行行"好扫。tool 事件的 payload 是 JSON，这里就地解析。
  const traceRows = useMemo(() => {
    // 按时间排序（事件是按自增 id 读的；补写/修复过的行 id 和时间会对不上）
    const list = [...(events || [])]
      .sort(
        (a, b) =>
          (Date.parse(String(a.createdAt || "")) || 0) - (Date.parse(String(b.createdAt || "")) || 0),
      )
      .slice(-120);
    let prev = 0;
    return list.map((e) => {
      const isTool = String(e.type) === "tool";
      let p = null;
      if (isTool) {
        try {
          p = JSON.parse(e.payload || "{}");
        } catch {
          p = null;
        }
      }
      const iso = String(e.createdAt || "");
      const t = Date.parse(iso) || 0;
      const delta = prev && t && t > prev ? fmtMs(t - prev) : "";
      if (t) prev = t;
      return {
        id: String(e.id),
        type: String(e.type || ""),
        kind: isTool ? "tool" : "event",
        taskId: String(e.taskId || ""),
        payload: isTool ? "" : String(e.payload || "").replace(/\s+/g, " ").slice(0, 180),
        agent: String(p?.agent || ""),
        name: String(p?.name || ""),
        target: String(p?.target || ""),
        ok: p?.ok,
        ms: Number(p?.ms) || 0,
        hms: iso.slice(11, 19) || String(p?.ts || ""),
        delta,
      };
    });
  }, [events]);
  const agents = useMemo(() => {
    // ★ 2026-11-21：成员头像用**大模型自己的 logo**（库里 agents.avatar 存的就是品牌图标），
    //   以前这里只传了名字 → Avatar 退回首字母 G/Q/K，看着像占位符。
    const avatarOf = (name) => {
      const list = thread?.members || [];
      const hit = list.find((m) => String(m.name) === String(name));
      return hit?.avatar || "";
    };
    const map = new Map();
    for (const t of tasks) {
      const name = String(t.who || "待指派");
      if (!map.has(name)) map.set(name, { name, total: 0, done: 0, current: "", avatar: avatarOf(name) });
      const a = map.get(name);
      a.total += 1;
      if (t.done) a.done += 1;
      else if (!a.current) a.current = String(t.task || "");
    }
    return [...map.values()];
  }, [tasks, thread?.members]);
  const visibleTasks = agentFilter ? tasks.filter((t) => String(t.who || "待指派") === agentFilter) : tasks;
  // ★ 2026-11-21「耗时分布」：把 task_start/task_end 和带 ms 的工具事件还原成时间条。
  //   参考 Langfuse / Phoenix 的 trace 瀑布：横轴是时间，一眼看出串行、并行和瓶颈。
  const spans = useMemo(() => {
    const tools = [];
    const tasks = [];
    // 按 task_start → task_end 配对（一个任务的多次尝试就成多段，不会把两次尝试
    // 之间隔的空档也算成耗时 —— 之前用"首个 start / 最后一个 end"会算出几小时）。
    // ★ 先按时间排序：事件是按自增 id 读出来的，补写/乱序时不能假定 id 顺序 = 时间顺序。
    const ordered = [...(events || [])].sort(
      (a, b) => (Date.parse(String(a.createdAt || "")) || 0) - (Date.parse(String(b.createdAt || "")) || 0),
    );
    const open = new Map();
    for (const e of ordered) {
      const t = Date.parse(String(e.createdAt || "")) || 0;
      if (!t) continue;
      const tid = String(e.taskId || "");
      const type = String(e.type || "");
      if (type === "tool") {
        let p = null;
        try {
          p = JSON.parse(e.payload || "{}");
        } catch {
          p = null;
        }
        const ms = Number(p?.ms) || 0;
        tools.push({
          taskId: tid,
          agent: String(p?.agent || ""),
          name: String(p?.name || ""),
          target: String(p?.target || ""),
          ok: p?.ok,
          ms,
          start: ms ? t - ms : t,
          end: t,
        });
      } else if (type === "task_start") {
        if (!open.has(tid)) open.set(tid, t);
      } else if (type === "task_end") {
        const s = open.get(tid);
        if (s) {
          tasks.push({ taskId: tid, start: s, end: t, ms: t - s });
          open.delete(tid);
        }
      }
    }
    // 还在跑的任务：用最后一个工具结束时间兜底（画到时间轴末尾）
    for (const [tid, s] of open) {
      const mine = tools.filter((x) => x.taskId === tid);
      const e = Math.max(s, ...mine.map((x) => x.end));
      tasks.push({ taskId: tid, start: s, end: e, ms: e - s });
    }
    const all = [...tasks.map((x) => x.start), ...tools.map((x) => x.start)];
    const allEnd = [...tasks.map((x) => x.end), ...tools.map((x) => x.end)];
    const t0 = all.length ? Math.min(...all) : 0;
    const t1 = allEnd.length ? Math.max(...allEnd) : 0;
    const ok = t1 > t0;
    return { tools, tasks, t0: ok ? t0 : 0, t1: ok ? t1 : 0, total: ok ? t1 - t0 : 0 };
  }, [events]);
  // ★ 2026-11-21：工具调用按任务归因（run_events.type='tool' 里带了 taskId）。
  //   GitHub Actions 的 run 页是"job → step 可展开"，这里等价于"任务 → 工具调用可展开"。
  const toolsByTask = useMemo(() => {
    const m = new Map();
    for (const e of events || []) {
      if (String(e.type) !== "tool") continue;
      const tid = String(e.taskId || "");
      if (!tid) continue;
      let p = null;
      try {
        p = JSON.parse(e.payload || "{}");
      } catch {
        p = null;
      }
      const row = {
        agent: String(p?.agent || ""),
        name: String(p?.name || ""),
        target: String(p?.target || ""),
        ok: p?.ok,
        ms: Number(p?.ms) || 0,
        ts: String(p?.ts || String(e.createdAt || "").slice(11, 19)),
      };
      if (!m.has(tid)) m.set(tid, []);
      m.get(tid).push(row);
    }
    return m;
  }, [events]);
  const [openTask, setOpenTask] = useState("");
  // ★ B 档第 2 条：待回答的问题（成员问完就结束回合，这里由人/负责人回答，
  //   答案作为一封信投回去，成员下一轮开场读到 —— 等于被唤醒）
  const [questions, setQuestions] = useState([]);
  const [answerDraft, setAnswerDraft] = useState({});
  // ★ 返工欠账（task_feedback）：这项任务上一轮没过，欠了什么
  const [feedback, setFeedback] = useState([]);
  // 返工欠账：按任务分组（必须放在 feedback 声明之后，否则 TDZ 崩页）
  const feedbackByTask = useMemo(() => {
    const m = new Map();
    for (const f of feedback) {
      const k = String(f.taskId || "");
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(f);
    }
    return m;
  }, [feedback]);
  const FEEDBACK_LABEL = { build: "构建失败", test: "测试打回", verify: "验收失败", retry: "重试", gate: "闸门" };
  const failedTools = useMemo(() => {
    const out = [];
    for (const [tid, rows] of toolsByTask) for (const r of rows) if (r.ok === false) out.push({ tid, ...r });
    return out;
  }, [toolsByTask]);

  // 每个成员的工具用量（状态卡用）—— 必须定义在 toolsByTask 之后（useMemo 回调渲染期就执行）
  const toolsByAgent = useMemo(() => {
    const m = new Map();
    for (const [, rows] of toolsByTask) {
      for (const r of rows) {
        const k = r.agent || "—";
        if (!m.has(k)) m.set(k, { count: 0, fails: 0, ms: 0 });
        const a = m.get(k);
        a.count += 1;
        if (r.ok === false) a.fails += 1;
        a.ms += r.ms || 0;
      }
    }
    return m;
  }, [toolsByTask]);

  // ★ 2026-11-21 B 档第 4 条（照 Orca 的 needsYou/working/idle/failed 四组）：
  //   状态由"有没有在跑 → 有没有失败的工具 → 空闲"依次判定。
  //   （2026-11-25：决策闸门下线，原来的 needsYou 分支随 openGates 一起删了）
  const agentStatus = useMemo(() => {
    const m = new Map();
    for (const a of agents) {
      const fails = toolsByAgent.get(a.name)?.fails ?? 0;
      const status = busy && a.current ? "working" : fails ? "failed" : "idle";
      m.set(a.name, status);
    }
    return m;
  }, [agents, busy, toolsByAgent]);
  const agentGroupCounts = useMemo(() => {
    const c = { needsYou: 0, working: 0, idle: 0, failed: 0 };
    for (const [, s] of agentStatus) c[s] += 1;
    return c;
  }, [agentStatus]);
  const AGENT_STATUS_LABEL = { needsYou: "需要你", working: "运行中", idle: "空闲", failed: "有失败" };

  // 成员之间的交活（后端测试关卡写的 run_events type=handoff）：聚合实现在 flowEvents.js
  const handoffEdges = useMemo(() => handoffPairs(events), [events]);
  const collaborationInteractions = useMemo(
    () => buildCollaborationInteractions(tasks, handoffEdges),
    [tasks, handoffEdges],
  );
  const collaborationNames = useMemo(() => {
    const names = new Set(agents.map((a) => a.name));
    for (const edge of collaborationInteractions) {
      names.add(edge.from);
      names.add(edge.to);
    }
    return [...names];
  }, [agents, collaborationInteractions]);
  const collaborationPos = useMemo(
    () => layoutCollaborationNodes(collaborationNames),
    [collaborationNames],
  );
  const collaborationPaths = useMemo(() => {
    const pairSeen = new Map();
    return collaborationInteractions.map((edge) => {
      const from = collaborationPos.get(edge.from) || { x: 50, y: 50 };
      const to = collaborationPos.get(edge.to) || { x: 50, y: 50 };
      const pair = `${edge.from}\u0000${edge.to}`;
      const lane = pairSeen.get(pair) || 0;
      pairSeen.set(pair, lane + 1);
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const len = Math.hypot(dx, dy) || 1;
      const bend = (lane % 2 === 0 ? 1 : -1) * (1.4 + Math.floor(lane / 2) * 1.6);
      const cx = (from.x + to.x) / 2 + (-dy / len) * bend;
      const cy = (from.y + to.y) / 2 + (dx / len) * bend;
      return { ...edge, fromPos: from, toPos: to, path: `M${from.x},${from.y} Q${cx},${cy} ${to.x},${to.y}` };
    });
  }, [collaborationInteractions, collaborationPos]);
  const autoReviewBlocked = (events || []).some((e) => e.type === "task_review_blocked");
  return (
    <div className="tk-mask run-mask" onClick={onClose} role="presentation">
      <div
        className="tk-card run-panel"
        role="dialog"
        aria-modal="true"
        aria-label="运行面板"
        data-section={runSection}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="tk-head">
          <span className="tk-kind task">运行</span>
          <span className="tk-title">Agent 运行面板</span>
          <button className="tk-x" onClick={onClose} aria-label="关闭">✕</button>
        </header>
        <div className="run-summary">
          <span className={"run-dot" + (busy ? " live" : "")} />
          <b>{busy ? "运行中" : "空闲"}</b>
          <em>阶段 {phase}</em>
          <em>{tasks.filter((t) => t.done).length}/{tasks.length} 任务</em>
          {/* 进度条：GitHub Actions 那种一条细线，一眼看出跑到哪了 */}
          <span className="run-progress" aria-hidden="true">
            <i style={{ width: `${tasks.length ? Math.round((tasks.filter((t) => t.done).length / tasks.length) * 100) : 0}%` }} />
          </span>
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
          {!busy && tasks.length && tasks.every((t) => t.done) && !thread?.pendingMerge && phase !== "done" ? (
            <button className="run-verify" onClick={onVerify}>重跑验证</button>
          ) : null}
        </div>
        <UsageVial />
        {/* 失败注解：GitHub Actions 把 error/warning 汇总在页头，不用翻日志 */}
        {failedTools.length ? (
          <div className="run-notes">
            <b>⚠ {failedTools.length} 个工具调用失败</b>
            <span>
              {failedTools[0].agent} {failedTools[0].name} · {failedTools[0].target || "（无目标）"}
              {failedTools.length > 1 ? ` 等 ${failedTools.length} 处` : ""}
            </span>
            <button onClick={() => setOpenTask(String(failedTools[0].tid))}>定位到任务 {String(failedTools[0].tid)}</button>
          </div>
        ) : null}
        <nav className="run-tabs" role="tablist" aria-label="运行面板分区">
          {[
            ["overview", "总览"],
            ["tasks", `任务 ${tasks.length}`],
            ["events", `事件 ${traceRows.length}`],
            ["artifacts", `产物 ${artifacts?.length || 0}`],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={runSection === key ? "on" : ""}
              role="tab"
              aria-selected={runSection === key}
              onClick={() => setRunSection(key)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="run-content" ref={runContentRef}>
        {agents.length ? (
          <>
        {/* ★ 待回答的问题（B 档第 2 条）：成员问完就结束回合，回答后它会收到一封"回答你的问题"的信 */}
        {questions.length ? (
          <div className="run-gates">
            {questions.map((q) => (
              <div className="run-question" key={q.id}>
                <b>{q.asked_by || "成员"} 在问</b>
                {q.task_id ? <code>{q.task_id}</code> : null}
                <span>{q.question}</span>
                <input
                  value={answerDraft[q.id] || ""}
                  placeholder="回答（回车即发送）"
                  onChange={(e) => setAnswerDraft((m) => ({ ...m, [q.id]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") answerQuestion(q);
                  }}
                />
                <button onClick={() => answerQuestion(q)}>回答</button>
              </div>
            ))}
          </div>
        ) : null}
            {/* 四组状态摘要（照 Orca）：需要你 → 运行中 → 空闲 → 有失败，只显示非零的 */}
            <div className="run-agent-groups">
              {["needsYou", "working", "failed", "idle"].map((g) =>
                agentGroupCounts[g] ? (
                  <span className={"rag " + g} key={g}>
                    <i />
                    {agentGroupCounts[g]} {AGENT_STATUS_LABEL[g]}
                  </span>
                ) : null,
              )}
            </div>
            <div className="run-agents">
            {agents.map((a) => {
              const st = toolsByAgent.get(a.name) || { count: 0, fails: 0, ms: 0 };
              const status = agentStatus.get(a.name) || "idle";
              return (
              <button
                key={a.name}
                className={"run-agent-card s-" + status + (agentFilter === a.name ? " on" : "")}
                onClick={() => setAgentFilter((v) => (v === a.name ? "" : a.name))}
                title={a.current || "没有待执行任务"}
              >
                <Avatar name={a.name} src={a.avatar} />
                <span className="run-agent-name">
                  <i className={"rag-dot " + status} aria-hidden="true" />
                  {a.name}
                </span>
                <span className="run-agent-count">
                  {a.done}/{a.total}
                </span>
                <span className={"run-agent-state" + (!a.current && a.done === a.total ? " done" : "")}>
                  {status === "needsYou"
                    ? "等你决定"
                    : status === "failed"
                      ? "有失败"
                      : busy && a.current
                        ? "运行中"
                        : a.current
                          ? "待执行"
                          : "已完成"}
                </span>
                {/* 状态卡：这一轮调了多少次工具、失败几次、累计多久（ADK 的 state inspection 思路） */}
                {st.count ? (
                  <span className="run-agent-tools">
                    {st.count} 工具
                    {st.fails ? <i className="bad"> · {st.fails} 失败</i> : null}
                    <i> · {fmtMs(st.ms)}</i>
                  </span>
                ) : null}
                {a.current ? <em>{a.current}</em> : null}
              </button>
              );
            })}
              {agentFilter ? (
                <button className="run-agent-clear" onClick={() => setAgentFilter("")}>全部成员</button>
              ) : null}
            </div>
          </>
        ) : null}

        {/* 协作流向：任务依赖 + 真实交接；负责人派发只作为汇总，不再冒充协作关系 */}
        {agents.length > 1 || (agents[0] && agents[0].name !== "待指派") ? (
          <>
            <div className="run-sec run-sec-collab">
              协作
              <span className="run-sec-meta">
                {agents.length} 成员 · {agents.reduce((n, a) => n + a.total, 0)} 件活
                {collaborationInteractions.length
                  ? ` · ${collaborationInteractions.length} 个交互`
                  : " · 成员间暂无跨人依赖"}
              </span>
            </div>
            <div className="run-collab-map">
              <div className="rc-cap">任务分配</div>
              <div className="rc-assigns">
                {agents.map((a) => (
                  <button
                    key={"rc-" + a.name}
                    className={"rc-assign" + (agentFilter === a.name ? " on" : "")}
                    onClick={() => setAgentFilter((v) => (v === a.name ? "" : a.name))}
                    title={`只看 ${a.name} 的任务`}
                  >
                    <Avatar name={a.name} src={a.avatar} />
                    <b>{a.name}</b>
                    <em>{a.total} 件</em>
                    {toolsByAgent.get(a.name)?.fails ? <i className="bad">有失败</i> : null}
                  </button>
                ))}
              </div>
              <div className="rc-cap">交互网络</div>
              <div className="rc-network" aria-label="成员交互网络">
                <svg className="rc-network-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                  <defs>
                    <marker id="rc-arrow" markerWidth="5" markerHeight="5" refX="4.2" refY="2.5" orient="auto">
                      <path d="M0,0 L5,2.5 L0,5 z" fill="currentColor" />
                    </marker>
                  </defs>
                  {collaborationPaths.map((edge) => (
                    <g className={"rc-network-edge k-" + edge.kind + (edge.fails ? " bad" : "")} key={edge.key}>
                      <title>{`${edge.from} → ${edge.to} · ${interactionLabel(edge.kind)}${edge.task ? ` · ${edge.task}` : ""}`}</title>
                      <path d={edge.path} markerEnd="url(#rc-arrow)" vectorEffect="non-scaling-stroke" />
                      <circle r="1" className="rc-network-pulse" vectorEffect="non-scaling-stroke">
                        <animateMotion dur="1.9s" repeatCount="indefinite" path={edge.path} />
                      </circle>
                    </g>
                  ))}
                </svg>
                {collaborationNames.map((name) => {
                  const pos = collaborationPos.get(name) || { x: 50, y: 50 };
                  const a = agents.find((x) => x.name === name);
                  return (
                    <button
                      className={"rc-network-node" + (agentFilter === name ? " on" : "")}
                      style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                      key={name}
                      onClick={() => setAgentFilter((v) => (v === name ? "" : name))}
                    >
                      <Avatar name={name} src={a?.avatar} />
                      <b>{name}</b>
                      <em>{a?.total || 0} 件</em>
                    </button>
                  );
                })}
              </div>
              {!collaborationInteractions.length ? (
                <div className="rc-collab-empty">
                  负责人分别给成员派了活，但当前任务之间没有依赖、审查或交接路径。
                </div>
              ) : null}
            </div>
          </>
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
        <div className="run-sec run-sec-context">
          项目任务时间线
          {workBrief?.brief?.runs?.length ? (
            <span className="run-sec-meta">最近 {workBrief.brief.runs.length} 轮</span>
          ) : null}
        </div>
        {!workBrief?.brief?.runs?.length ? (
          <p className="tk-miss run-context-miss">还没有跨轮任务账本。</p>
        ) : (
          <details className="run-artifact run-context">
            <summary>
              <code>工作上下文</code>
              <span className="ra-bar" aria-hidden="true"><i style={{ width: "100%" }} /></span>
              <em>{workBrief.text.length} 字符</em>
            </summary>
            <pre className="tk-pre">{workBrief.text}</pre>
          </details>
        )}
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
          <div className="run-sec run-sec-tasks">任务{agentFilter ? ` · ${agentFilter}` : ""}</div>
          {!visibleTasks.length ? <p className="tk-miss run-tasks-miss">{agentFilter ? "这个成员没有任务。" : "还没有任务。"}</p> : (
            <div className="run-tasks">
              {visibleTasks.map((t) => {
                const rows = toolsByTask.get(String(t.id)) || [];
                const fails = rows.filter((r) => r.ok === false).length;
                const totalMs = rows.reduce((a, r) => a + (r.ms || 0), 0);
                const open = openTask === String(t.id);
                const fb = feedbackByTask.get(String(t.id)) || [];
                return (
                <div className={"run-task-wrap" + (open ? " open" : "")} key={t.id}>
                <div className="run-task">
                  <span className={"run-task-dot" + (t.done ? " done" : "")} />
                  {/* ★ 返工欠账红点：这项上一轮没过，点开看欠了什么 */}
                  {fb.length ? (
                    <button
                      className={"run-task-fb" + (open ? " on" : "")}
                      onClick={() => setOpenTask(open ? "" : String(t.id))}
                      title={`${fb.length} 条返工欠账：${fb.map((f) => FEEDBACK_LABEL[f.kind] || f.kind).join("、")}`}
                    >
                      <i aria-hidden="true" />
                      {fb.length}
                    </button>
                  ) : null}
                  <code>{t.id}</code>
                  <b>{t.who}</b>
                  <span className="run-task-title">{t.task}</span>
                  {rows.length ? (
                    <button
                      className="run-task-tools"
                      onClick={() => setOpenTask(open ? "" : String(t.id))}
                      title="展开这个任务调用了哪些工具（GitHub Actions 的 step 展开）"
                    >
                      {rows.length} 工具{fails ? ` · ${fails} 失败` : ""} · {fmtMs(totalMs)} {open ? "▾" : "▸"}
                    </button>
                  ) : null}
                  <em title={t.state ? `状态：${t.state}` : undefined}>{taskStateLabel(t)}</em>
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
                {open && (fb.length || rows.length) ? (
                  <>
                    {fb.length ? (
                      <div className="run-feedback-list">
                        {fb.map((f, i) => (
                          <div className={"run-feedback-row " + (f.kind || "")} key={i}>
                            <b>{FEEDBACK_LABEL[f.kind] || f.kind}</b>
                            <span title={f.detail}>{f.detail}</span>
                            <em>{String(f.createdAt || "").slice(5, 16).replace("T", " ")}</em>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {rows.length ? (
                      <div className="run-tool-list">
                        {rows.map((r, i) => (
                          <div className={"run-tool-row" + (r.ok === false ? " bad" : "")} key={i}>
                            <span className="run-tool-ts">{r.ts}</span>
                            <b>{r.agent}</b>
                            <code>{r.name}</code>
                            <span className="run-tool-ms">{fmtMs(r.ms)}</span>
                            <span className={"run-tool-ok" + (r.ok === false ? " bad" : r.ok === true ? " ok" : "")}>
                              {r.ok === false ? "✗" : r.ok === true ? "✓" : "…"}
                            </span>
                            <em title={r.target}>{r.target}</em>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </>
                ) : null}
                </div>
                );
              })}
            </div>
          )}
          {/* 耗时分布：按时间轴画条（Langfuse / Phoenix 的 trace 瀑布思路） */}
          <div className="run-sec run-sec-spans">
            耗时分布
            {spans.total > 0 ? (
              <span className="run-sec-meta">
                {spans.tasks.length} 段 · 总 {fmtMs(spans.total)}
                {spans.tools.length ? ` · ${spans.tools.length} 次工具` : ""}
              </span>
            ) : null}
          </div>
          {spans.total > 0 && (spans.tasks.length || spans.tools.length) ? (
            <div className="run-wf">
              {spans.tasks.map((t) => {
                const left = ((t.start - spans.t0) / spans.total) * 100;
                const width = Math.max(0.6, ((t.end - t.start) / spans.total) * 100);
                const tools = spans.tools.filter((x) => x.taskId === t.taskId);
                return (
                  <div className="wf-group" key={"wf-" + t.taskId}>
                    <div className="wf-row wf-task">
                      <span className="wf-label"><code>{t.taskId}</code></span>
                      <span className="wf-track">
                        <i style={{ left: `${left}%`, width: `${width}%` }} />
                      </span>
                      <span className="wf-ms">{fmtMs(t.ms)}</span>
                    </div>
                    {tools.map((x, i) => {
                      const l = ((x.start - spans.t0) / spans.total) * 100;
                      const w = Math.max(0.4, ((x.end - x.start) / spans.total) * 100);
                      return (
                        <div className={"wf-row wf-tool" + (x.ok === false ? " bad" : "")} key={"wft-" + t.taskId + i}>
                          <span className="wf-label">
                            <b>{x.agent}</b>
                            <code>{x.name}</code>
                          </span>
                          <span className="wf-track">
                            <i style={{ left: `${l}%`, width: `${w}%` }} />
                          </span>
                          <span className="wf-ms">{fmtMs(x.ms)}</span>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
              <div className="wf-axis">
                <span>{hhmm(new Date(spans.t0).toISOString())}</span>
                <span>{fmtMs(spans.total)}</span>
                <span>{hhmm(new Date(spans.t1).toISOString())}</span>
              </div>
            </div>
          ) : (
            <p className="tk-miss run-spans-miss">这一轮还没有可用的时间数据（要有 task_start / 工具耗时）。</p>
          )}
          <div className="run-sec run-sec-artifacts">
            项目产物
            {artifacts?.length ? <span className="run-sec-meta">{artifacts.length} 份</span> : null}
          </div>
          {!runId ? <p className="tk-miss run-artifacts-miss">当前还没有运行账本；发起一轮任务后这里会出现产物。</p> : artifacts === null ? <p className="tk-miss run-artifacts-miss">加载中…</p> : !artifacts.length ? <p className="tk-miss run-artifacts-miss">还没有 PRD / ARCH / API / PROGRESS 产物。</p> : (
            <div className="run-artifacts">
              {artifacts.map((f) => {
                const maxLen = Math.max(...artifacts.map((x) => x.text.length), 1);
                const pct = Math.max(4, Math.round((f.text.length / maxLen) * 100));
                return (
                  <details key={f.name} className="run-artifact">
                    <summary>
                      <code>{f.name}</code>
                      <span className="ra-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>
                      <em>{f.text.length} 字符</em>
                    </summary>
                    <pre className="tk-pre">{f.text}</pre>
                  </details>
                );
              })}
            </div>
          )}
          <div className="run-sec run-sec-events">
            时间线
            {traceRows.length ? <span className="run-sec-meta">{traceRows.length} 条</span> : null}
          </div>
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
                  max={Math.max(0, Math.min(120, events?.length || 1) - 1)}
                  value={replay}
                  onChange={(e) => {
                    setReplayPaused(true);
                    setReplay(Number(e.target.value));
                  }}
                  aria-label="回放进度"
                />
              </>
            ) : null}
            {replay !== null ? <span>事件 {replay + 1} / {Math.min(120, events?.length || 0)}</span> : null}
          </div>
          {!runId ? <p className="tk-miss run-events-miss">当前还没有运行事件。</p> : events === null ? <p className="tk-miss run-events-miss">加载中…</p> : !events.length ? <p className="tk-miss run-events-miss">还没有运行事件。</p> : (
            <div className="run-trace">
              {traceRows.map((r, i) => (
                <div
                  className={
                    "rt-row rt-" + r.kind + (r.ok === false ? " bad" : "") + (replay === i ? " on" : "") + (r.taskId ? " task-link" : "")
                  }
                  key={r.id}
                  onClick={() => {
                    if (r.taskId) onFocusTask?.(r.taskId);
                  }}
                >
                  <span className="rt-time">{r.hms}</span>
                  <span className="rt-rail" aria-hidden="true">
                    <i />
                  </span>
                  <span className="rt-body">
                    {r.kind === "tool" ? (
                      <>
                        <b className="rt-agent">{r.agent || "—"}</b>
                        <code className="rt-tool">{r.name}</code>
                        <span className="rt-label">{r.target || "（无目标）"}</span>
                      </>
                    ) : (
                      <>
                        <b className="rt-type">{EVENT_LABEL[r.type] || r.type}</b>
                        {r.taskId ? <code className="rt-task">{r.taskId}</code> : null}
                        <span className="rt-label">{r.payload}</span>
                      </>
                    )}
                  </span>
                  {r.delta ? <span className="rt-delta">+{r.delta}</span> : <span className="rt-delta" />}
                  {r.kind === "tool" && r.ok === false ? (
                    <span className="rt-ms bad">✗ {fmtMs(r.ms)}</span>
                  ) : r.kind === "tool" && r.ms ? (
                    <span className="rt-ms">{fmtMs(r.ms)}</span>
                  ) : (
                    <span className="rt-ms" />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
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
