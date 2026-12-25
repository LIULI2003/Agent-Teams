/**
 * 工作流程面板（2026-12-07 重做样式层）
 *
 * 头部统计条 / 三个页签（看板 · 任务图 · 验收）/ 合并与 worktree 提示 / 记忆池弹层。
 * 「看板」页签的成员与交互区在 member-board.jsx + team-interactions.jsx。
 *
 * 样式类名整体换成 wb-*：旧 fb-* / mb-* / mrg-* 在 flow.css 里叠了三十多层覆盖，
 * 视觉语言已经不一致，新样式另起一套（flow-board.css），旧规则随类名一起删除。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ask } from "../bridge.js";
import { appConfirm } from "../lib/confirm.js";
import { boardStat } from "../lib/format.js";
import { foldTickets, parseTicketMark, ticketState } from "../lib/tickets.js";
import { buildHandoffRows } from "../flowEvents.js";
import { MemberBoard } from "./member-board.jsx";
import { AgentWorkbench } from "./agent-workbench.jsx";
import { EvidenceDialog } from "./evidence-dialog.jsx";
import { TaskGraph } from "./task-graph.jsx";
import { AcceptanceTab } from "./acceptance-tab.jsx";
import { TicketDialog } from "./ticket-dialog.jsx";

const MEM_KIND = {
  plan: "计划",
  handoff: "交接",
  manual: "手动",
  progress: "进度",
  summary: "总结",
  issue: "问题",
};

export function FlowBoard({ gid, focusTask, members, messages, steps, tickets, busy, liveStreams, workerTerminal, activity, onTicketAct, onRefresh, onClose, auto, onOpenAuto, ledger }) {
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
  const setPair = useCallback((v) => {
    setPairState(v);
    if (v) setFocusNameState("");
  }, []);
  const setFocusMember = useCallback((name) => {
    setFocusNameState(name || "");
    if (name) setPairState(null);
  }, []);
  const clearFilters = () => {
    setPairState(null);
    setFocusNameState("");
  };
  const list = members || [];
  const msgs = messages || [];

  // 逻辑任务：同一件活跨轮次只算一次（折叠逻辑见 foldTickets 的注释）
  const folded = useMemo(() => foldTickets(tickets, ""), [tickets]);
  // 交接流水：工单 / 派活步骤 / @提及 三个来源合并去重（实现见 flowEvents.js）
  const flows = useMemo(
    () => buildHandoffRows({ tickets, steps, messages: msgs, members }),
    [tickets, steps, msgs, members],
  );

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
  const activeAgents = useMemo(
    () => new Set((activity || []).map((item) => String(item?.agent || "").trim()).filter(Boolean)),
    [activity],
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
  // 全屏协同工作台（2026-12-08）：面板只有半屏宽，铺不开「成员 / 协同图 / 实时动态 / 任务状态」
  const [benchOpen, setBenchOpen] = useState(false);
  const [openT, setOpenT] = useState(null);
  const [evidence, setEvidence] = useState(null);
  const [mergeInfo, setMergeInfo] = useState(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeMsg, setMergeMsg] = useState("");
  // ★ R6：任务级 worktree（Orca 对齐）：保留的树可看 diff / 合并 / 丢弃 / GC
  const [wtList, setWtList] = useState([]);
  const [wtMsg, setWtMsg] = useState("");
  const [wtDiff, setWtDiff] = useState(null);
  const [wtOpen, setWtOpen] = useState(false);

  const loadWorktrees = useCallback(async () => {
    if (!gid) return;
    try {
      const r = await ask("worktreeList", { groupId: gid });
      setWtList(Array.isArray(r?.data?.worktrees) ? r.data.worktrees : []);
    } catch {
      /* 没启用 worktree / 不是 git 仓库：不打扰 */
    }
  }, [gid]);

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
    loadWorktrees();
  }, [loadWorktrees, busy, (tickets || []).length]);
  useEffect(() => {
    if (!wtMsg) return;
    const t = setTimeout(() => setWtMsg(""), 4200);
    return () => clearTimeout(t);
  }, [wtMsg]);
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

  const viewWt = async (w) => {
    const r = await ask("worktreeDiff", { groupId: gid, path: w.path, branch: w.branch });
    if (r?.data?.ok) {
      setWtDiff({ ...w, ...r.data });
      setWtOpen(true);
    } else {
      setWtMsg(r?.error || r?.data?.error || "读取 diff 失败");
    }
  };
  const mergeWt = async (w) => {
    if (!(await appConfirm(`把任务 ${w.taskId} 的 worktree 合回主目录？\n\n${w.branch}`))) return;
    const r = await ask("worktreeMerge", { groupId: gid, path: w.path, branch: w.branch });
    const d = r?.data || {};
    if (d.ok) {
      setWtMsg(`已合并 ${w.taskId}（${(d.merged || []).length} 个文件）`);
      setWtOpen(false);
      await loadWorktrees();
      onRefresh?.();
    } else {
      setWtMsg(d.conflicts?.length ? `合并冲突：${d.conflicts.join("、")}` : r?.error || d.error || "合并失败");
    }
  };
  const discardWt = async (w) => {
    if (!(await appConfirm(`丢弃任务 ${w.taskId} 的 worktree？未合并的改动会一起删掉。`))) return;
    const r = await ask("worktreeDiscard", { groupId: gid, path: w.path, branch: w.branch });
    setWtMsg(r?.data?.ok ? `已丢弃 ${w.taskId}` : r?.error || "丢弃失败");
    setWtOpen(false);
    await loadWorktrees();
  };
  const gcWt = async () => {
    const r = await ask("worktreeGc", { groupId: gid, maxAgeDays: 7 });
    setWtMsg(r?.data?.ok ? `已清理 ${(r.data.removed || []).length} 个过期 worktree` : r?.error || "清理失败");
    await loadWorktrees();
  };

  // 2026-12-08：页签收敛成三个 ——「运行」只是模态运行面板的第二个入口（自动弹层里
  // 的「运行面板」按钮已经能开），删掉；「轨迹」搬进聊天区抽屉（看模型行为时就在对话旁边）。
  // 计数只留「看板 / 任务图」两个口径：看板含 bug 卡，任务图只数逻辑任务组。
  const TABS = [
    { k: "board", label: "看板", n: stat.total },
    { k: "dag", label: "任务图", n: folded.groups.length },
    // 2026-11-20：功能验收（通用 runner，配方驱动）
    { k: "verify", label: "验收" },
  ];

  return (
    <div className="flow-full">
      <header className="wb-head">
        <div className="wb-head-id">
          <span className="wb-title">工作流程</span>
          <span className="wb-sub">
            {lanes.length} 成员 · {(tickets || []).length} 张工单
            {folded.groups.length !== (tickets || []).length
              ? ` · ${folded.groups.length} 件活（重试已折叠）`
              : ''}
          </span>
        </div>

        <div className="wb-head-stats">
          {busy ? (
            <span className="wb-pill run"><i />{activeAgents.size ? `${activeAgents.size} 正在输出` : "团队调度中"}</span>
          ) : stat.run ? (
            <span className="wb-pill stale"><i />{stat.run} 未收口</span>
          ) : null}
          {stat.wait ? <span className="wb-pill wait"><i />{stat.wait} 待接取</span> : null}
          {stat.pending ? <span className="wb-pill done"><i />{stat.pending} 待验收</span> : null}
        </div>

        <div className="wb-head-actions">
          <button
            className={"wb-btn" + (benchOpen ? " on" : "")}
            onClick={() => setBenchOpen(true)}
            title="全屏协同工作台：成员 / 协同图 / 实时动态 / 任务状态 一起看"
          >
            <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
              <path d="M4 5h6v6H4zM14 5h6v6h-6zM4 14h6v5H4zM14 14h6v5h-6z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            </svg>
            工作台
          </button>

          <button
            className={"wb-btn auto-btn" + (auto?.auto?.enabled ? " on" : "")}
            onClick={(ev) => {
              const r = ev.currentTarget.getBoundingClientRect();
              onOpenAuto({ left: Math.max(8, Math.min(window.innerWidth - 360, r.right - 360)), top: r.bottom + 8 });
            }}
            title="自动模式：一轮结束后自动继续，直到做完 / 超预算 / 需要人决策"
          >
            <i className={"wb-auto-dot" + (auto?.running ? " live" : "")} aria-hidden="true" />
            自动
            {auto?.auto?.enabled ? <b>{auto.auto.maxRounds} 轮</b> : null}
          </button>

          <button
            className={"wb-btn" + (memOpen ? " on" : "")}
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

          <button className="wb-close" onClick={onClose} title="关闭看板，回到代码 / 文件区" aria-label="关闭看板">
            ✕
          </button>
        </div>

        {memOpen ? (
          <div className="wb-pop" role="dialog" aria-label="记忆池">
            <div className="wb-pop-head">
              <span>记忆池</span>
              <button onClick={() => setMemOpen(false)} aria-label="关闭记忆池">✕</button>
            </div>
            <div className="wb-pop-list">
              {memories.length ? memories.slice(0, 30).map((m, i) => (
                <div className="wb-mem-row" key={i}>
                  <span className="wb-mem-kind">{(MEM_KIND[m.kind] || m.kind || "记忆")}</span>
                  <span className="wb-mem-text"><b>{m.author || "—"}</b>{m.title}</span>
                </div>
              )) : <p className="wb-empty-note">还空着。负责人出计划、成员完成后都会写进来。</p>}
            </div>
          </div>
        ) : null}
      </header>

      {pendingMerge ? (
        <div className={"wb-banner" + (mergeBlocked ? " blocked" : "")}>
          <div className="wb-banner-main">
            <b>{mergeBlocked ? "验证未通过 · 改动未合并" : "本轮改动待合并"}</b>
            <span>{pendingMerge.note || pendingMerge.summary || `${mergeDiff?.files?.length ?? 0} 个文件`}</span>
          </div>
          {mergeInfo?.auto ? <span className="wb-banner-tag">自动合并已开</span> : null}
          <button className="wb-btn" onClick={() => setMergeOpen(true)}>查看改动</button>
          <button className="wb-btn primary" onClick={applyMerge}>
            {mergeBlocked ? "强制合并" : "合并"}
          </button>
          <button className="wb-btn danger" onClick={discardMerge}>丢弃</button>
        </div>
      ) : null}
      {mergeMsg ? <div className="wb-toast">{mergeMsg}</div> : null}

      {wtList.length ? (
        <div className="wb-wts">
          <div className="wb-wts-head">
            <b>任务 worktree</b>
            <span>{wtList.length} 个待处理（冲突/失败保留）</span>
            <button className="wb-btn" onClick={gcWt} title="清理超过 7 天的受管 worktree">清理过期</button>
          </div>
          {wtList.map((w) => (
            <div className="wb-banner" key={w.path}>
              <div className="wb-banner-main">
                <b>{w.taskId || "任务"}</b>
                <span>{w.branch} · {w.files ?? 0} 个文件{w.dirty ? " · 未提交" : ""}</span>
              </div>
              <button className="wb-btn" onClick={() => viewWt(w)}>查看 diff</button>
              <button className="wb-btn primary" onClick={() => mergeWt(w)}>合并</button>
              <button className="wb-btn danger" onClick={() => discardWt(w)}>丢弃</button>
            </div>
          ))}
        </div>
      ) : null}
      {wtMsg ? <div className="wb-toast">{wtMsg}</div> : null}

      <nav className="wb-tabs" role="tablist" aria-label="工作流程视图">
        {TABS.map((t) => (
          <button
            key={t.k}
            role="tab"
            aria-selected={tab === t.k}
            className={"wb-tab" + (tab === t.k ? " on" : "")}
            onClick={() => setTab(t.k)}
          >
            {t.label}
            {t.n === undefined ? null : <i>{t.n}</i>}
          </button>
        ))}
        <button
          className={"wb-btn" + (benchOpen ? " on" : "")}
          onClick={() => setBenchOpen(true)}
          title="全屏协同工作台：成员 / 协同图 / 实时动态 / 任务状态 一起看"
        >
          <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
            <path d="M4 5h6v6H4zM14 5h6v6h-6zM4 14h6v5H4zM14 14h6v5h-6z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
          工作台
        </button>

        <button
          className={"wb-btn auto-btn" + (auto?.auto?.enabled ? " on" : "")}
          onClick={(ev) => {
            const r = ev.currentTarget.getBoundingClientRect();
            onOpenAuto({ left: Math.max(8, Math.min(window.innerWidth - 360, r.right - 360)), top: r.bottom + 8 });
          }}
          title="自动模式：一轮结束后自动继续，直到做完 / 超预算 / 需要人决策"
        >
          <i className={"wb-auto-dot" + (auto?.running ? " live" : "")} aria-hidden="true" />
          自动
          {auto?.auto?.enabled ? <b>{auto.auto.maxRounds} 轮</b> : null}
        </button>

        <button
          className={"wb-btn" + (memOpen ? " on" : "")}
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

        <button className="wb-close" onClick={onClose} title="关闭看板，回到代码 / 文件区" aria-label="关闭看板">
          ✕
        </button>

        {memOpen ? (
          <div className="wb-pop" role="dialog" aria-label="记忆池">
            <div className="wb-pop-head">
              <span>记忆池</span>
              <button onClick={() => setMemOpen(false)} aria-label="关闭记忆池">✕</button>
            </div>
            <div className="wb-pop-list">
              {memories.length ? memories.slice(0, 30).map((m, i) => (
                <div className="wb-mem-row" key={i}>
                  <span className="wb-mem-kind">{(MEM_KIND[m.kind] || m.kind || "记忆")}</span>
                  <span className="wb-mem-text"><b>{m.author || "—"}</b>{m.title}</span>
                </div>
              )) : <p className="wb-empty-note">还空着。负责人出计划、成员完成后都会写进来。</p>}
            </div>
          </div>
        ) : null}
      </nav>

      {focusName || pair ? (
        <div className="wb-filters">
          {focusName ? (
            <button className="wb-filter" onClick={() => setFocusMember("")} title="清除成员筛选">
              只看 <b>{focusName}</b> <i aria-hidden="true">×</i>
            </button>
          ) : null}
          {pair ? (
            <button className="wb-filter" onClick={() => setPair(null)} title="清除协作链筛选">
              {pair.from} → {pair.to} <i aria-hidden="true">×</i>
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="wb-body">
        {tab === "board" ? (
          <MemberBoard
            lanes={lanes}
            cardsByName={cardsByName}
            members={list}
            steps={steps}
            flows={flows}
            busy={busy}
            liveStreams={liveStreams}
            workerTerminal={workerTerminal}
            activity={activity}
            pair={pair}
            onPair={setPair}
            ledger={ledger}
            onOpen={(t) => setOpenT(t)}
            onTab={setTab}
            focusName={focusName}
            onFocusMember={setFocusMember}
            gid={gid}
            runId={ledger?.runId}
          />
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
        {tab === "verify" ? <AcceptanceTab gid={gid} busy={busy} /> : null}
      </div>

      {benchOpen ? (
        <AgentWorkbench
          gid={gid}
          runId={ledger?.runId}
          lanes={lanes}
          cardsByName={cardsByName}
          members={list}
          steps={steps}
          flows={flows}
          busy={busy}
          liveStreams={liveStreams}
          workerTerminal={workerTerminal}
          activity={activity}
          ledger={ledger}
          onOpen={(t) => setOpenT(t)}
          onClose={() => setBenchOpen(false)}
        />
      ) : null}

      {wtOpen && wtDiff ? (
        <div className="wb-mrg-mask" onClick={() => setWtOpen(false)} role="presentation">
          <div className="wb-mrg-card" role="dialog" aria-modal="true" aria-label="任务 worktree diff" onClick={(e) => e.stopPropagation()}>
            <header className="wb-mrg-head">
              <b>任务 worktree</b>
              <span>{wtDiff.taskId} · {wtDiff.branch}</span>
              <button className="wb-mrg-x" onClick={() => setWtOpen(false)} aria-label="关闭">✕</button>
            </header>
            <div className="wb-mrg-meta">
              <span>文件 {(wtDiff.files || []).length}</span>
              <span className="add">+{(wtDiff.files || []).reduce((n, f) => n + (f.added || 0), 0)}</span>
              <span className="del">−{(wtDiff.files || []).reduce((n, f) => n + (f.removed || 0), 0)}</span>
            </div>
            <div className="wb-mrg-files">
              {(wtDiff.files || []).length ? wtDiff.files.map((f) => (
                <details className="wb-mrg-file" key={f.file}>
                  <summary>
                    <span className={"wb-mrg-st " + f.status}>
                      {f.status === "added" ? "新增" : f.status === "removed" ? "删除" : "修改"}
                    </span>
                    <b>{f.file}</b>
                    <em>+{f.added} −{f.removed}</em>
                  </summary>
                </details>
              )) : <p className="wb-mrg-bin">这棵树没有文件改动</p>}
            </div>
            {wtDiff.patch ? <pre className="wb-mrg-patch">{wtDiff.patch.slice(0, 20000)}</pre> : null}
            <footer className="wb-mrg-foot">
              <button className="wb-mrg-btn" onClick={() => setWtOpen(false)}>继续看看</button>
              <button className="wb-mrg-btn danger" onClick={() => discardWt(wtDiff)}>丢弃</button>
              <button className="wb-mrg-btn primary" onClick={() => mergeWt(wtDiff)}>确认合并</button>
            </footer>
          </div>
        </div>
      ) : null}

      {mergeOpen && pendingMerge ? (
        <div className="wb-mrg-mask" onClick={() => setMergeOpen(false)} role="presentation">
          <div className="wb-mrg-card" role="dialog" aria-modal="true" aria-label="本轮改动" onClick={(e) => e.stopPropagation()}>
            <header className="wb-mrg-head">
              <b>本轮改动</b>
              <span>{pendingMerge.summary || ""}</span>
              <button className="wb-mrg-x" onClick={() => setMergeOpen(false)} aria-label="关闭">✕</button>
            </header>
            <div className="wb-mrg-meta">
              <span>文件 {mergeDiff?.files?.length ?? 0}</span>
              <span className="add">+{mergeDiff?.totalAdd ?? 0}</span>
              <span className="del">−{mergeDiff?.totalDel ?? 0}</span>
              {mergeInfo?.auto ? <span className="auto">自动合并已开</span> : null}
            </div>
            <div className="wb-mrg-verify">
              <div className={"wb-mrg-verify-head" + (mergeReport ? (mergeReport.ok ? " ok" : " bad") : "")}>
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
                    <details className="wb-mrg-cmd" key={i} open={!c.ok}>
                      <summary>
                        <span className={"wb-mrg-cmd-code " + (c.ok ? "ok" : "bad")}>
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
              <div className="wb-mrg-warn">
                主目录这些文件在本轮期间也被改过，直接合并会冲突：{mergeDiff.conflicts.join("、")}
              </div>
            ) : null}
            {mergeBlocked ? (
              <div className="wb-mrg-warn">
                验证未通过：{pendingMerge.note || "构建 / 测试未过"}。确认是环境问题（比如本机缺依赖）再强制合并。
              </div>
            ) : null}
            <div className="wb-mrg-files">
              {mergeDiff?.files?.length ? mergeDiff.files.map((f) => (
                <details className="wb-mrg-file" key={f.path}>
                  <summary>
                    <span className={"wb-mrg-st " + f.status}>
                      {f.status === "added" ? "新增" : f.status === "deleted" ? "删除" : "修改"}
                    </span>
                    <b>{f.path}</b>
                    <em>+{f.add} −{f.del}</em>
                  </summary>
                  {f.preview ? <pre>{f.preview}</pre> : <p className="wb-mrg-bin">二进制或文件太大，没有文本预览</p>}
                </details>
              )) : <p className="wb-mrg-bin">这一轮没有产生文件改动</p>}
            </div>
            <footer className="wb-mrg-foot">
              <button className="wb-mrg-btn" onClick={() => setMergeOpen(false)}>继续看看</button>
              <button className="wb-mrg-btn danger" onClick={discardMerge}>丢弃本轮</button>
              <button className="wb-mrg-btn primary" onClick={applyMerge}>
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
