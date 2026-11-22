/**
 * 工作流程看板（2026-11-22 从 main.jsx 抽出，原 484-1151 行）
 *
 * 看板主体：统计条 / 成员卡 / 动态 / 任务图 / 运行 / 验收五个标签。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { appConfirm } from "../lib/confirm.js";
import { boardStat } from "../lib/format.js";
import { foldTickets, parseTicketMark, ticketState } from "../lib/tickets.js";
import { dedupeFlowRows } from "../flowEvents.js";
import { MemberBoard } from "./member-board.jsx";
import { EvidenceDialog } from "./evidence-dialog.jsx";
import { TaskGraph } from "./task-graph.jsx";
import { FeedTab } from "./feed-tab.jsx";
import { AcceptanceTab } from "./acceptance-tab.jsx";
import { TicketDialog } from "./ticket-dialog.jsx";

export function FlowBoard({ gid, focusTask, members, messages, steps, tickets, busy, onTicketAct, onRefresh, onClose, auto, onOpenAuto, ledger, renderRunPanel }) {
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

  // ★ 2026-11-21：落库的工具流水（run_events.type='tool'）。
  //   实时 steps 只活到这一轮/这次刷新；落库的这些才是"还能回看的执行日志"。
  const [persistedTools, setPersistedTools] = useState([]);
  useEffect(() => {
    let alive = true;
    const runId = String(ledger?.runId || "");
    if (!gid || !runId) {
      setPersistedTools([]);
      return () => {};
    }
    ask("runEvents", { groupId: gid, runId, limit: 800 })
      .then((r) => {
        if (!alive) return;
        const items = r?.data?.items || [];
        const rows = [];
        for (const e of items) {
          if (String(e?.type || "") !== "tool") continue;
          try {
            const p = JSON.parse(e.payload || "{}");
            rows.push({
              agent: String(p.agent || ""),
              name: String(p.name || ""),
              label: String(p.name || ""),
              target: String(p.target || ""),
              ok: p.ok === false ? false : p.ok === true ? true : null,
              ms: Number(p.ms) || 0,
              ts: String(p.ts || String(e.createdAt || "").slice(11, 19)),
              fromDb: true,
            });
          } catch {
            /* 老数据/损坏的行跳过 */
          }
        }
        setPersistedTools(rows);
      })
      .catch(() => {
        if (alive) setPersistedTools([]);
      });
    return () => {
      alive = false;
    };
    // 一轮结束时 busy 会翻回 false —— 那时再把刚落库的工具流水读回来
  }, [gid, ledger?.runId, busy]);

  // 逻辑任务：同一件活跨轮次只算一次（折叠逻辑见 foldTickets 的注释）
  const folded = useMemo(() => foldTickets(tickets, ""), [tickets]);
  // ★ 2026-11-20：协作链胶囊改成从「交接记录」聚合（工单的 created_by → assignee）。
  //   以前这里用的是任务依赖（crossUps），但点开胶囊却去过滤交接记录 ——
  //   两个数据源不一样，于是出现「GLM → kimi ×2」点进去 0 条、看着像数据丢了。
  //   现在胶囊和列表同源（同一批工单），点哪条都必然有内容。
  //   想看"谁依赖谁"去「任务图」页签，那边才是依赖视图。
  const edges = useMemo(() => {
    const m = new Map();
    for (const t of tickets || []) {
      // created_by 可能为空（老数据/负责人自己创建）—— 界面上一直显示成"负责人"，
      // 这里用同一个兜底值，否则这类交接永远进不了协作链。
      const from = String(t.created_by || '').replace(/（负责人）$/, '').trim() || '负责人';
      const to = String(t.assignee || '').trim();
      if (!to || from === to || to === '待指派') continue;
      const k = from + "\u0000" + to;
      m.set(k, (m.get(k) || 0) + 1);
    }
    return [...m.entries()]
      .map(([k, n]) => {
        const [from, to] = k.split("\u0000");
        return { from, to, n };
      })
      .sort((a, b) => b.n - a.n)
      .slice(0, 8);
  }, [tickets]);
  // 老筛选自愈：改版前存下来的 pair（按"依赖"生成的那对）现在可能已经没有任何交接了，
  // 留着只会让面板永久显示 0 条。数据到位后对不上就自己清掉。
  useEffect(() => {
    if (!pair || !edges.length) return;
    if (edges.some((e) => e.from === pair.from && e.to === pair.to)) return;
    setPairState(null);
  }, [pair, edges]);
  // 交互流水：谁把哪张工单交给了谁（created_by → assignee），按工单号倒序
  const flows = useMemo(() => {
    const rows = (tickets || []).map((t) => {
      const st = ticketState(t);
      const raw = String(t.created_at || t.createdAt || '');
      const m = /(\d{2}):(\d{2})/.exec(raw);
      return {
        key: String(t.id || t.no),
        no: Number(t.no) || 0,
        // ★ 2026-11-19：带上工单 id，delegate 那条（detail 里的 tk:<id>:<no>）才能
        //   跟这条并成一行。否则「派活」和「已接取」各占一行，同一件事看起来像两件。
        ticket: String(t.id || ""),
        // 兜底成"负责人"：界面一直这么显示，筛选时 from 才能对上
        from: String(t.created_by || '').replace(/（负责人）$/, '') || '负责人',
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
      // 派活这一步的 detail 是 tk:<工单id>:<工单号>（见后端 pushAssignStep）。
      // 带上它，dedupeEvents 才能用 t:<id>|<人> 把「派活」和工单的「已接取」合成一条。
      const tk = /^tk:([^:]+):/.exec(String(st.detail ?? ''));
      rows.push({
        key: 'd' + seq++,
        no: 1e9 - seq,
        ticket: tk ? tk[1] : '',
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


  // ★ 2026-11-21：工具流水现在落库了（run_events.type='tool'）。
  //   内存里的 steps 只活到这一轮/这次刷新，落库的才是"还能回看的执行日志"。
  //   两者合并（live 优先，按 成员+工具+目标+时间 去重），刷新后依然看得到。
  const mergedToolSteps = useMemo(() => {
    const live = steps || [];
    const seen = new Set(
      live.map((s) => `${s.agent}|${s.name}|${String(s.target || "").slice(0, 40)}|${s.ts || ""}`),
    );
    const out = [...live];
    for (const p of persistedTools) {
      const k = `${p.agent}|${p.name}|${String(p.target || "").slice(0, 40)}|${p.ts || ""}`;
      if (!seen.has(k)) out.push(p);
    }
    return out;
  }, [steps, persistedTools]);

  const toolSteps = mergedToolSteps;
  // 「代码」= 写文件类工具。★ 名字表要和真实工具名对齐：
  //   DSH 运行时用的是 write / edit / str_replace_editor，
  //   只认 write_file/edit_file 的话永远匹配不到（原来就是这个 bug）。
  const codeSteps = toolSteps.filter((x) =>
    /^(write|edit|str_replace_editor|write_file|edit_file|notebook_edit|notebook)$/.test(String(x.name || "")),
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
    { k: "feed", label: "动态", n: toolSteps.length },
    { k: "dag", label: "任务图", n: folded.groups.length },
    { k: "run", label: "运行", n: (ledger?.tasks || []).length },
    // 2026-11-20：功能验收（通用 runner，配方驱动，和「运行」并列）
    { k: "verify", label: "验收" },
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
  }, [tab, stat.total, toolSteps.length, folded.groups.length]);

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
            {t.n === undefined ? null : <i>{t.n}</i>}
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
          <FeedTab toolSteps={toolSteps} codeSteps={codeSteps} />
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
        {tab === "verify" ? <AcceptanceTab gid={gid} busy={busy} /> : null}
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

/** 工作模式选择：按钮 → 卡片（与「新建身份」同一套 morph 动画）
 *  2026-11-22 重做：每个模式配一个图标（一眼能分清四种协作方式），
 *  当前项改成右侧对勾（不再用色块强调），顶部加一行说明 + 右上角关闭。
 */
