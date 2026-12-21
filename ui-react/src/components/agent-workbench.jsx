/**
 * 多 agent 协同工作台（2026-12-08 新增，同日按「浅色大屏」需求重排）
 *
 * 全屏只读面板，五块：
 *   顶部  标题 / 全局状态 / 时间 / 运行摘要
 *   左    Agent 列表 —— 状态灯、任务数、成功率、Token、最近活动
 *   中    协同图     —— 网络（圆形节点 + 呼吸光晕 + 定向连线 + 流光粒子）/ 接力
 *   右    任务详情 / Agent 信息
 *   底部  日志流 / 任务队列 / 统计图表
 *
 * 只读：不改任何状态，点任务仍然走工单详情弹窗（onOpen）。
 * 数据来自 FlowBoard 已有的 props + 三个只读 RPC（runEvents / mailboxList / usageStats），
 * 和看板页签用的是同一批数据，所以两边不会"各说各话"。
 *
 * 纯计算在 lib/workbench.js（可被 verify-agent-workbench.mjs 直接跑）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ask } from "../bridge.js";
import { Avatar } from "./avatar.jsx";
import { layoutCollaborationNodes } from "../lib/collaborationGraph.js";
import {
  KIND_LABEL,
  buildInteractionEdges,
  cleanResult,
  filterInteractionRows,
  leadMemberName,
  mergeInteractionRows,
  orderNames,
} from "../lib/teamInteractions.js";
import {
  AGENT_STATES,
  RECENT_MS,
  TASK_BUCKETS,
  agentState,
  bucketBars,
  bucketCards,
  fmtTokens,
  kindBars,
  logRows,
  memberMetrics,
  memberRows,
  netPaths,
  overviewStats,
  queueCards,
  runSummary,
  timelineLayout,
  tokenBars,
} from "../lib/workbench.js";

const GRAPHS = [
  { k: "net", label: "网络" },
  { k: "time", label: "接力" },
];

const SIDES = [
  { k: "task", label: "任务详情" },
  { k: "agent", label: "Agent 信息" },
];

const LANE_H = 44;
/** 节点圆半径（像素）：连线两端按它留空，箭头不会压进呼吸光晕 */
const NODE_R = 23;
const EDGE_INSET = NODE_R + 17;
/** 流光粒子的出发时间偏移（秒）：错开之后连线上是"少量"粒子，而不是一串 */
const PARTICLES = [0, -0.55, -1.1];
const PARTICLE_DUR = "1.6s";
/** 状态灯的刷新节奏：通信态要按时钟自己落回空闲 */
const TICK_MS = 5000;

const pad2 = (n) => String(n).padStart(2, "0");
const clockOf = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

/** 每 ms 跳一次的时钟：只给呼吸灯状态判定用，避免整屏每秒重渲染 */
function useNow(ms) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** 顶栏时钟：自己持有状态，秒针走动不牵连别人 */
function Clock() {
  const [text, setText] = useState(() => clockOf(new Date()));
  useEffect(() => {
    const id = setInterval(() => setText(clockOf(new Date())), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="aw-clock" title="本机时间">
      {text}
    </span>
  );
}

export function AgentWorkbench({
  gid,
  runId,
  lanes,
  cardsByName,
  members,
  steps,
  flows,
  busy,
  liveStreams,
  workerTerminal,
  activity,
  ledger,
  onOpen,
  onClose,
}) {
  const [graph, setGraph] = useState("net");
  const [focusName, setFocusName] = useState("");
  const [pair, setPair] = useState(null);
  const [hoverName, setHoverName] = useState("");
  const [hoverRow, setHoverRow] = useState(null);
  const [events, setEvents] = useState([]);
  const [mail, setMail] = useState(null);
  const [usage, setUsage] = useState(null);
  const [side, setSide] = useState("task");
  const [pickRow, setPickRow] = useState(null);
  const [pickCard, setPickCard] = useState(null);
  const [queueK, setQueueK] = useState("");
  const [box, setBox] = useState({ w: 0, h: 0 });
  const graphRef = useRef(null);
  const now = useNow(TICK_MS);

  // Esc 关掉工作台（和面板里其它弹层一致）
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // 真实交接 / 文件邮箱：和运行面板、成员交互视图同一套触发条件
  useEffect(() => {
    let alive = true;
    if (!gid && !runId) return undefined;
    ask("runEvents", { groupId: gid, runId, limit: 400 })
      .then((r) => {
        if (alive) setEvents(r?.data?.items || []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [gid, runId, busy]);
  useEffect(() => {
    let alive = true;
    ask("mailboxList", {})
      .then((r) => {
        if (alive && r?.data?.ok) setMail(r.data);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [gid, busy]);

  // 今日 token：按成员 + 天全局记账（不按团队过滤），所以面板上标了"全局"
  useEffect(() => {
    let alive = true;
    const load = () =>
      ask("usageStats")
        .then((r) => {
          if (alive && r?.data) setUsage(r.data);
        })
        .catch(() => {});
    load();
    const id = setInterval(load, 20000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [gid, busy]);

  const lead = useMemo(() => leadMemberName(members), [members]);
  const rows = useMemo(() => mergeInteractionRows({ flows, events, mailbox: mail, lead }), [flows, events, mail, lead]);
  const edges = useMemo(() => buildInteractionEdges(rows), [rows]);
  const visible = useMemo(() => filterInteractionRows(rows, { pair, focusName }), [rows, pair, focusName]);
  // 拓扑图上要把所有成员都画出来：没发生过交互的人也得有节点和状态灯
  const names = useMemo(() => {
    const set = new Set();
    for (const r of rows) {
      set.add(r.from);
      set.add(r.to);
    }
    for (const n of lanes || []) set.add(n);
    return orderNames([...set], members);
  }, [rows, lanes, members]);

  const buckets = useMemo(() => bucketCards(cardsByName), [cardsByName]);
  const people = useMemo(
    () => memberRows({ lanes, cardsByName, members, steps, liveStreams, activity, busy, workerTerminal }),
    [lanes, cardsByName, members, steps, liveStreams, activity, busy, workerTerminal],
  );
  const states = useMemo(() => new Map(people.map((p) => [p.name, agentState(p, { rows, now })])), [people, rows, now]);
  const metrics = useMemo(() => new Map(people.map((p) => [p.name, memberMetrics(p, { rows, usage })])), [people, rows, usage]);
  const stateOf = (name) => states.get(name) || { key: "idle", label: AGENT_STATES.idle.label, why: "" };
  const metricOf = (name) =>
    metrics.get(name) || { tasks: 0, done: 0, bad: 0, sample: 0, successRate: null, tokens: 0, share: 0, lastTs: 0, lastLabel: "—" };

  const stat = useMemo(
    () => overviewStats({ lanes, buckets, rows, busy, activity }),
    [lanes, buckets, rows, busy, activity],
  );
  const summary = useMemo(
    () => runSummary({ lanes, buckets, rows, usage, states: [...states.values()] }),
    [lanes, buckets, rows, usage, states],
  );

  // 拓扑：先在 0–100 的相对空间里摆位置（四周留白给节点标签），再换算成像素
  const posPct = useMemo(() => {
    const raw = layoutCollaborationNodes(names);
    const out = new Map();
    for (const [n, p] of raw) out.set(n, { x: 12 + p.x * 0.76, y: 16 + p.y * 0.68 });
    return out;
  }, [names]);
  // 拓扑图按像素画：量到容器尺寸再画，圆点和箭头才不会被拉成椭圆
  // （放在 names 之后：依赖数组在渲染时就求值，不能引用还没声明的变量）
  useEffect(() => {
    const el = graphRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) setBox({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [graph, names.length]);

  const pos = useMemo(() => {
    const out = new Map();
    if (!box.w || !box.h) return out;
    for (const [n, p] of posPct) out.set(n, { x: (p.x / 100) * box.w, y: (p.y / 100) * box.h });
    return out;
  }, [posPct, box]);
  const paths = useMemo(
    () => netPaths(edges, pos, { w: box.w, h: box.h, bend: 7, insetPx: EDGE_INSET }),
    [edges, pos, box],
  );
  const tl = useMemo(() => timelineLayout(visible, names, LANE_H), [visible, names]);

  // 只看某个成员时，队列和「任务状态」图表都跟着收窄（口径一致：日志流 / 队列 / 图表都只看这个人）
  const shownBuckets = useMemo(() => {
    if (!focusName) return buckets;
    const out = {};
    for (const b of TASK_BUCKETS) out[b.k] = buckets[b.k].filter((c) => c.owner === focusName);
    return out;
  }, [buckets, focusName]);
  const queue = useMemo(() => queueCards(shownBuckets), [shownBuckets]);
  const shownQueue = useMemo(() => (queueK ? queue.filter((c) => c.bucket === queueK) : queue), [queue, queueK]);
  const logs = useMemo(() => logRows(visible, 80), [visible]);
  const bars = useMemo(
    () => ({ bucket: bucketBars(shownBuckets), kind: kindBars(visible), token: tokenBars(usage, lanes) }),
    [shownBuckets, visible, usage, lanes],
  );

  const avatarOf = (name) => (members || []).find((m) => String(m?.name) === String(name))?.avatar || "";

  const outOf = useMemo(() => {
    const m = new Map();
    for (const t of ledger?.tasks || []) if (t?.ticketId) m.set(String(t.ticketId), String(t.output || ""));
    return m;
  }, [ledger]);

  // 右侧默认看什么：点过日志行看那条交互，点过队列卡看那张卡，否则看队首的活
  const detail = useMemo(() => {
    if (pickCard) return { type: "card", card: pickCard };
    if (pickRow) return { type: "row", row: pickRow };
    const first = queue.find((c) => c.rep) || queue[0] || null;
    return first ? { type: "card", card: first } : null;
  }, [pickCard, pickRow, queue]);
  const chain = useMemo(() => {
    const id = String(detail?.card?.rep?.id || "");
    if (!id) return [];
    return rows.filter((r) => String(r.rep?.id || "") === id).slice(0, 12);
  }, [detail, rows]);
  const focusPerson = useMemo(() => people.find((p) => p.name === focusName) || null, [people, focusName]);

  // 悬停联动：停在成员上 → 点亮他的连线；停在交互行上 → 点亮两端的人
  const focus = new Set();
  if (hoverName) focus.add(hoverName);
  if (focusName) focus.add(focusName);
  if (hoverRow) {
    if (hoverRow.from) focus.add(hoverRow.from);
    if (hoverRow.to) focus.add(hoverRow.to);
  }
  const hasFocus = focus.size > 0;
  const active = (name) => hoverName === name || focusName === name;
  const rowLit = (r) => {
    if (hoverRow?.key === r.key) return true;
    if (hoverName) return r.from === hoverName || r.to === hoverName;
    if (focusName) return r.from === focusName || r.to === focusName;
    return false;
  };
  const pickMember = (name) => {
    setFocusName(focusName === name ? "" : name);
    setPair(null);
    setSide("agent");
  };
  const pickPair = (e) => {
    const on = pair && pair.from === e.from && pair.to === e.to;
    setPair(on ? null : { from: e.from, to: e.to });
    setFocusName("");
  };
  const clearFilters = () => {
    setPair(null);
    setFocusName("");
  };
  const pickLog = (r) => {
    setPickRow(r);
    setPickCard(null);
    setSide("task");
  };
  const pickQueue = (c) => {
    setPickCard(c);
    setPickRow(null);
    setSide("task");
  };

  return createPortal(
    <div className="aw-mask" onClick={onClose} role="presentation">
      <div
        className="aw-root"
        role="dialog"
        aria-modal="true"
        aria-label="协同工作台"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="aw-head">
          <div className="aw-head-id">
            <span className="aw-title">协同工作台</span>
            <span className="aw-sub">
              {summary.members} 成员 · {summary.interactions} 次交互
            </span>
          </div>
          <div className="aw-stats">
            <span className={"aw-chip" + (stat.busy ? " run" : "")}>
              <i />
              {stat.busy ? (stat.live ? `${stat.live} 人正在输出` : "团队调度中") : "全部空闲"}
            </span>
            {summary.alerts ? (
              <span className="aw-chip bad">
                <i />
                {summary.alerts} 个告警
              </span>
            ) : null}
            <span className="aw-chip">
              <i />
              任务 {summary.tasks}
            </span>
            <span className="aw-chip" title="按成员今日全局记账（token_usage），不按团队过滤">
              <i />
              今日 Token {fmtTokens(summary.tokens)}
            </span>
            <Clock />
          </div>
          <button className="aw-close" onClick={onClose} title="关闭工作台（Esc）" aria-label="关闭协同工作台">
            ✕
          </button>
        </header>

        <div className="aw-body">
          {/* 左：Agent 列表 —— 状态灯、任务数、成功率、Token、最近活动 */}
          <section className="aw-col aw-col-people" aria-label="Agent 列表">
            <header className="aw-sec">
              <span className="aw-sec-t">
                Agent 列表<i>{people.length}</i>
              </span>
              <span className="aw-sec-s">状态 · 任务 · 成功率 · Token</span>
            </header>
            <div className="aw-people">
              {people.map((p) => {
                const st = stateOf(p.name);
                const m = metricOf(p.name);
                return (
                  <button
                    className={
                      "aw-agent" +
                      (focusName === p.name ? " open" : "") +
                      (hasFocus ? (focus.has(p.name) ? " lit" : " dim") : "")
                    }
                    key={p.name}
                    onMouseEnter={() => setHoverName(p.name)}
                    onMouseLeave={() => setHoverName("")}
                    onClick={() => pickMember(p.name)}
                    title={focusName === p.name ? "取消只看" : `只看 ${p.name}`}
                  >
                    <span className="aw-agent-top">
                      <span className={"aw-lamp st-" + st.key} aria-hidden="true" />
                      <b>{p.name}</b>
                      {p.role ? <span className="aw-agent-role">{p.role}</span> : null}
                      <span className={"aw-agent-state st-" + st.key}>{st.label}</span>
                    </span>
                    <span className={"aw-agent-line" + (p.live ? " live" : "") + (p.blocked && !p.live ? " bad" : "")}>
                      {p.line}
                    </span>
                    <span className="aw-agent-metrics">
                      <span>
                        <i>任务</i>
                        <b>{m.tasks}</b>
                      </span>
                      <span>
                        <i>成功率</i>
                        <b>{m.successRate == null ? "—" : `${m.successRate}%`}</b>
                      </span>
                      <span title="今日全局记账，不按团队过滤">
                        <i>Token</i>
                        <b>{fmtTokens(m.tokens)}</b>
                      </span>
                      <span>
                        <i>最近</i>
                        <b>{m.lastLabel}</b>
                      </span>
                    </span>
                  </button>
                );
              })}
              {!people.length ? <div className="aw-empty-note">这个团队还没有成员</div> : null}
            </div>
          </section>

          {/* 中：协同图 —— 网络（圆形节点 + 呼吸灯）/ 接力 */}
          <section className="aw-col aw-col-graph" aria-label="协同图">
            <header className="aw-sec">
              <span className="aw-sec-t">
                协同图<i>{visible.length}</i>
              </span>
              <span className="aw-legend" aria-hidden="true">
                {Object.entries(AGENT_STATES).map(([k, s]) => (
                  <span className="aw-legend-item" key={k}>
                    <i className={"aw-lamp st-" + k} />
                    {s.label}
                  </span>
                ))}
              </span>
              <div className="aw-seg" role="tablist" aria-label="协同图呈现方式">
                {GRAPHS.map((g) => (
                  <button
                    key={g.k}
                    role="tab"
                    aria-selected={graph === g.k}
                    className={"aw-seg-btn" + (graph === g.k ? " on" : "")}
                    onClick={() => setGraph(g.k)}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </header>
            {pair || focusName ? (
              <div className="aw-filters">
                <span>{pair ? `${pair.from} → ${pair.to}` : `只看 ${focusName}`}</span>
                <button className="aw-link" onClick={clearFilters}>
                  清除筛选
                </button>
              </div>
            ) : null}
            <div className="aw-graph">
              {!names.length ? (
                <div className="aw-empty">
                  <b>这个团队还没有成员</b>
                  <span>负责人派活、成员交接、成员之间传话之后，这里会画出谁交给了谁。</span>
                </div>
              ) : graph === "net" ? (
                <NetGraph
                  graphRef={graphRef}
                  names={names}
                  paths={paths}
                  posPct={posPct}
                  box={box}
                  rows={visible}
                  now={now}
                  active={active}
                  stateOf={stateOf}
                  avatarOf={avatarOf}
                  pair={pair}
                  focusName={focusName}
                  onPickMember={pickMember}
                  onPickPair={pickPair}
                  onHoverName={setHoverName}
                  onHoverRow={setHoverRow}
                />
              ) : (
                <RelayTimeline
                  names={names}
                  tl={tl}
                  active={active}
                  avatarOf={avatarOf}
                  rowLit={rowLit}
                  onOpen={onOpen}
                  onHoverName={setHoverName}
                  onHoverRow={setHoverRow}
                />
              )}
            </div>
          </section>

          {/* 右：任务详情 / Agent 信息 */}
          <section className="aw-col aw-col-side" aria-label="任务详情与 Agent 信息">
            <header className="aw-sec">
              <div className="aw-seg" role="tablist" aria-label="右侧面板">
                {SIDES.map((s) => (
                  <button
                    key={s.k}
                    role="tab"
                    aria-selected={side === s.k}
                    className={"aw-seg-btn" + (side === s.k ? " on" : "")}
                    onClick={() => setSide(s.k)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </header>
            <div className="aw-side-body">
              {side === "agent" ? (
                <AgentInfo
                  person={focusPerson}
                  state={focusPerson ? stateOf(focusPerson.name) : null}
                  metric={focusPerson ? metricOf(focusPerson.name) : null}
                  onOpen={onOpen}
                />
              ) : (
                <TaskDetail detail={detail} chain={chain} outOf={outOf} onOpen={onOpen} />
              )}
            </div>
          </section>
        </div>

        {/* 底部：日志流 / 任务队列 / 统计图表 */}
        <section className="aw-bottom" aria-label="日志流、任务队列与统计图表">
          <div className="aw-panel aw-panel-log">
            <header className="aw-sec">
              <span className="aw-sec-t">
                日志流<i>{logs.length}</i>
              </span>
              <span className="aw-sec-s">最新在前</span>
            </header>
            <div className="aw-log">
              <div className="aw-log-head" aria-hidden="true">
                <span>时间</span>
                <span>发送方</span>
                <span>接收方</span>
                <span>类型</span>
                <span>状态</span>
              </div>
              {logs.map((r) => (
                <button
                  className={"aw-log-row" + (pickRow?.key === r.key ? " on" : "") + (r.bad ? " bad" : "")}
                  key={r.key}
                  onMouseEnter={() => setHoverRow({ key: r.key, from: r.from, to: r.to })}
                  onMouseLeave={() => setHoverRow(null)}
                  onClick={() => pickLog(r)}
                  title={r.title || `${r.from} → ${r.to}`}
                >
                  <span className="aw-log-when">{r.time}</span>
                  <span className="aw-log-who">{r.from}</span>
                  <span className="aw-log-who">{r.to}</span>
                  <span className="aw-log-type">{r.type}</span>
                  <span className="aw-log-state">{r.state}</span>
                </button>
              ))}
              {!logs.length ? <div className="aw-empty-note">还没有交互记录</div> : null}
              {visible.length > logs.length ? (
                <div className="aw-empty-note">只显示最近 {logs.length} 条，共 {visible.length} 条</div>
              ) : null}
            </div>
          </div>

          <div className="aw-panel aw-panel-queue">
            <header className="aw-sec">
              <span className="aw-sec-t">
                任务队列<i>{shownQueue.length}</i>
              </span>
              <div className="aw-chips">
                <button className={"aw-mini-chip" + (!queueK ? " on" : "")} onClick={() => setQueueK("")}>
                  全部
                </button>
                {TASK_BUCKETS.map((b) => (
                  <button
                    className={"aw-mini-chip" + (queueK === b.k ? " on" : "")}
                    key={b.k}
                    onClick={() => setQueueK(queueK === b.k ? "" : b.k)}
                  >
                    {b.label}
                    <i>{shownBuckets[b.k].length}</i>
                  </button>
                ))}
              </div>
            </header>
            <div className="aw-queue">
              {shownQueue.map((c) => (
                <button
                  className={"aw-q-row" + (pickCard?.key === c.key ? " on" : "")}
                  key={c.key}
                  onClick={() => pickQueue(c)}
                  title={`${c.owner || "待指派"} · ${c.title || ""}`}
                >
                  <span className={"aw-dot b-" + c.bucket} aria-hidden="true" />
                  <span className="aw-q-owner">{c.owner || "待指派"}</span>
                  <span className="aw-q-title">{c.title || "（无标题）"}</span>
                  <span className="aw-q-state">{c.bucketLabel}</span>
                  {c.no ? <em className="aw-q-no">#{c.no}</em> : null}
                </button>
              ))}
              {!shownQueue.length ? <div className="aw-empty-note">没有符合条件的任务</div> : null}
            </div>
          </div>

          <div className="aw-panel aw-panel-charts">
            <header className="aw-sec">
              <span className="aw-sec-t">统计图表</span>
              <span className="aw-sec-s">状态 · 类型 · Token</span>
            </header>
            <div className="aw-charts">
              <BarGroup title="任务状态" rows={bars.bucket} />
              <BarGroup title="交互类型" rows={bars.kind} />
              <BarGroup
                title="今日 Token"
                hint="按成员今日全局记账（token_usage），不按团队过滤"
                rows={bars.token.map((t) => ({ label: t.name, n: t.tokens, pct: t.pct, text: fmtTokens(t.tokens) }))}
              />
            </div>
          </div>
        </section>
      </div>
    </div>,
    document.body,
  );
}

/* ───────────────────────────── 网络图 ───────────────────────────── */

function NetGraph({
  graphRef,
  names,
  paths,
  posPct,
  box,
  rows,
  now,
  active,
  stateOf,
  avatarOf,
  pair,
  focusName,
  onPickMember,
  onPickPair,
  onHoverName,
  onHoverRow,
}) {
  const countOf = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      m.set(r.from, (m.get(r.from) || 0) + 1);
      m.set(r.to, (m.get(r.to) || 0) + 1);
    }
    return m;
  }, [rows]);
  const on = (e) => Boolean(pair) && pair.from === e.from && pair.to === e.to;
  const dim = (e) => {
    if (pair) return !on(e);
    if (focusName) return e.from !== focusName && e.to !== focusName;
    return false;
  };
  // 刚发生的交互才上流光粒子；老交互只留一条浅灰连线
  const fresh = (e) => e.last > 0 && now - e.last <= RECENT_MS && e.last - now <= 60000;
  // 粒子颜色跟着两端的状态走：有一端在告警、或这条线上有未通过的交互 → 浅橙，否则浅蓝
  const warm = (e) => e.bad > 0 || stateOf(e.from).key === "alert" || stateOf(e.to).key === "alert";
  return (
    <div className="aw-net" aria-label="成员交互网络" ref={graphRef}>
      {box.w && box.h ? (
        <svg
          className="aw-net-lines"
          viewBox={`0 0 ${box.w} ${box.h}`}
          width={box.w}
          height={box.h}
          aria-hidden="true"
        >
          <defs>
            <marker id="aw-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0.6 L6,3.5 L0,6.4 z" fill="#9ca3af" />
            </marker>
            <marker id="aw-arrow-on" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0.6 L6,3.5 L0,6.4 z" fill="#247aff" />
            </marker>
          </defs>
          {paths.map((e) => {
            const hot = on(e);
            return (
              <g
                className={"aw-net-edge" + (hot ? " on" : "") + (dim(e) ? " dim" : "") + (e.bad ? " bad" : "")}
                key={e.key}
                onMouseEnter={() => onHoverRow?.({ key: e.key, from: e.from, to: e.to })}
                onMouseLeave={() => onHoverRow?.(null)}
                onClick={() => onPickPair?.(e)}
              >
                <title>{`${e.from} → ${e.to} · ${e.n} 次`}</title>
                <path d={e.path} markerEnd={hot ? "url(#aw-arrow-on)" : "url(#aw-arrow)"} />
                {fresh(e)
                  ? PARTICLES.map((begin) => (
                      <circle key={begin} r="2.4" className={"aw-net-particle " + (warm(e) ? "warm" : "cool")}>
                        <animateMotion dur={PARTICLE_DUR} begin={`${begin}s`} repeatCount="indefinite" path={e.path} />
                      </circle>
                    ))
                  : null}
              </g>
            );
          })}
        </svg>
      ) : null}
      {names.map((name) => {
        const p = posPct.get(name) || { x: 50, y: 50 };
        const st = stateOf(name);
        return (
          // 外层是 0×0 的定位锚点；按钮本身是 46×46 的真实点击区（键盘 / 读屏都抓得到）
          <div className="aw-node-wrap" style={{ left: `${p.x}%`, top: `${p.y}%` }} key={name}>
            <button
              type="button"
              className={"aw-node st-" + st.key + (active(name) ? " on" : "")}
              onMouseEnter={() => onHoverName?.(name)}
              onMouseLeave={() => onHoverName?.("")}
              onClick={() => onPickMember?.(name)}
              title={`${name} · ${st.label}${st.why ? `（${st.why}）` : ""}`}
              aria-label={`${name}，${st.label}`}
            >
              <span className="aw-node-halo" aria-hidden="true" />
              <span className="aw-node-core">
                <Avatar name={name} src={avatarOf(name)} />
              </span>
            </button>
            <span className="aw-node-label">
              <b>{name}</b>
              <em>{countOf.get(name) || 0}</em>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/* ───────────────────────────── 接力时间线 ───────────────────────────── */

function RelayTimeline({ names, tl, active, avatarOf, rowLit, onOpen, onHoverName, onHoverRow }) {
  return (
    <div className="aw-tl" aria-label="成员接力时间线">
      <div className="aw-tl-axis" aria-hidden="true">
        {tl.ticks.map((t) => (
          <span key={t.key} style={{ left: `${t.x}%` }}>
            {t.label}
          </span>
        ))}
      </div>
      <div className="aw-tl-body" style={{ height: tl.height }}>
        <div className="aw-tl-lanes">
          {names.map((name) => (
            <div
              className={"aw-tl-lane" + (active(name) ? " on" : "")}
              style={{ height: LANE_H }}
              key={name}
              onMouseEnter={() => onHoverName?.(name)}
              onMouseLeave={() => onHoverName?.("")}
            >
              <Avatar name={name} src={avatarOf(name)} />
              <b>{name}</b>
            </div>
          ))}
        </div>
        <div className="aw-tl-plot">
          <svg className="aw-tl-lines" viewBox={`0 0 100 ${tl.height}`} preserveAspectRatio="none" aria-hidden="true">
            {tl.items.map((it) => (
              <path
                key={it.key}
                className={"aw-tl-link" + (rowLit(it.row) ? " on" : "")}
                d={`M${it.x},${it.y1} C${it.x + 2},${it.y1} ${it.x - 2},${it.y2} ${it.x},${it.y2}`}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          {tl.items.map((it) => {
            const r = it.row;
            const open = Boolean(r.rep);
            return (
              <span className="aw-tl-item" key={it.key} style={{ left: `${it.x}%` }}>
                <button
                  className={"aw-tl-dot" + (rowLit(r) ? " on" : "")}
                  style={{ top: it.y1 }}
                  onMouseEnter={() => onHoverRow?.(r)}
                  onMouseLeave={() => onHoverRow?.(null)}
                  onClick={() => open && onOpen?.(r.rep)}
                  title={`${r.time || "--:--"} ${r.from} → ${r.to} · ${KIND_LABEL[r.kind] || "交互"}${r.title ? ` · ${r.title}` : ""}`}
                />
                <button
                  className={"aw-tl-dot to" + (rowLit(r) ? " on" : "")}
                  style={{ top: it.y2 }}
                  onMouseEnter={() => onHoverRow?.(r)}
                  onMouseLeave={() => onHoverRow?.(null)}
                  onClick={() => open && onOpen?.(r.rep)}
                  title={`${r.to} 收到`}
                />
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────── 右侧：任务详情 / Agent 信息 ───────────────────────────── */

function TaskDetail({ detail, chain, outOf, onOpen }) {
  if (!detail) {
    return (
      <div className="aw-empty">
        <b>还没有任务</b>
        <span>团队派出第一件活之后，这里会显示它的状态、结果和交互链。</span>
      </div>
    );
  }
  if (detail.type === "row") {
    const r = detail.row;
    return (
      <div className="aw-detail">
        <div className="aw-detail-head">
          <span className={"aw-tag" + (r.bad ? " bad" : "")}>{r.type}</span>
          <span className="aw-detail-no">{r.time}</span>
        </div>
        <b className="aw-detail-title">{r.title || `${r.from} → ${r.to}`}</b>
        <dl className="aw-kv">
          <div>
            <dt>发送方</dt>
            <dd>{r.from}</dd>
          </div>
          <div>
            <dt>接收方</dt>
            <dd>{r.to}</dd>
          </div>
          <div>
            <dt>消息类型</dt>
            <dd>{r.type}</dd>
          </div>
          <div>
            <dt>状态</dt>
            <dd>{r.state}</dd>
          </div>
        </dl>
        {r.rep ? (
          <button className="aw-btn" onClick={() => onOpen?.(r.rep)}>
            打开工单详情
          </button>
        ) : null}
      </div>
    );
  }
  const c = detail.card;
  const out = cleanResult(outOf.get(String(c.rep?.id || "")));
  return (
    <div className="aw-detail">
      <div className="aw-detail-head">
        <span className={"aw-tag b-" + c.bucket}>{c.bucketLabel || c.text}</span>
        {c.no ? <span className="aw-detail-no">#{c.no}</span> : null}
      </div>
      <b className="aw-detail-title">{c.title || "（无标题）"}</b>
      <dl className="aw-kv">
        <div>
          <dt>负责人</dt>
          <dd>{c.owner || "待指派"}</dd>
        </div>
        <div>
          <dt>状态</dt>
          <dd>{c.text || c.bucketLabel}</dd>
        </div>
        <div>
          <dt>轮次</dt>
          <dd>{c.rounds} 轮</dd>
        </div>
      </dl>
      {out ? (
        <div className="aw-detail-out">
          <i>结果</i>
          <p>{out}</p>
        </div>
      ) : null}
      <div className="aw-detail-chain">
        <i>交互链</i>
        {chain.length ? (
          chain.map((r) => (
            <div className="aw-chain-row" key={r.key}>
              <span className="aw-chain-when">{r.time || "--:--"}</span>
              <span className="aw-chain-who">
                <b>{r.from}</b> → <b>{r.to}</b>
              </span>
              <span className="aw-chain-kind">{KIND_LABEL[r.kind] || "交互"}</span>
            </div>
          ))
        ) : (
          <p className="aw-faint">这件活还没有成员之间的交互记录</p>
        )}
      </div>
      {c.rep ? (
        <button className="aw-btn" onClick={() => onOpen?.(c.rep)}>
          打开工单详情
        </button>
      ) : null}
    </div>
  );
}

function AgentInfo({ person, state, metric, onOpen }) {
  if (!person) {
    return (
      <div className="aw-empty">
        <b>还没有选中 Agent</b>
        <span>点左侧卡片或拓扑里的节点，看这个 Agent 的状态、任务和用量。</span>
      </div>
    );
  }
  return (
    <div className="aw-detail">
      <div className="aw-detail-head">
        <span className={"aw-lamp st-" + state.key} aria-hidden="true" />
        <b className="aw-detail-title">{person.name}</b>
        {person.role ? <span className="aw-agent-role">{person.role}</span> : null}
        <span className={"aw-agent-state st-" + state.key}>{state.label}</span>
      </div>
      <dl className="aw-kv">
        <div>
          <dt>任务数量</dt>
          <dd>{metric.tasks}</dd>
        </div>
        <div>
          <dt>成功率</dt>
          <dd>{metric.successRate == null ? "—" : `${metric.successRate}%`}</dd>
        </div>
        <div>
          <dt>Token 消耗</dt>
          <dd title="今日全局记账，不按团队过滤">{fmtTokens(metric.tokens)}</dd>
        </div>
        <div>
          <dt>最近活动</dt>
          <dd>{metric.lastLabel}</dd>
        </div>
      </dl>
      <div className="aw-detail-out">
        <i>当前</i>
        <p>{person.line}</p>
      </div>
      <div className="aw-detail-chain">
        <i>手上的任务</i>
        {person.cards.length ? (
          person.cards.map((c) => (
            <button className="aw-mini-card" key={c.key} onClick={() => onOpen?.(c.rep)} title={c.title || ""}>
              <span className={"aw-dot " + c.cls} aria-hidden="true" />
              <span className="aw-mini-title">{c.title || "（无标题）"}</span>
              <em>{c.text}</em>
            </button>
          ))
        ) : (
          <p className="aw-faint">手上没有任务</p>
        )}
      </div>
    </div>
  );
}

/* ───────────────────────────── 底部：统计图表 ───────────────────────────── */

function BarGroup({ title, hint, rows }) {
  return (
    <div className="aw-chart">
      <i className="aw-chart-t" title={hint || undefined}>
        {title}
      </i>
      {rows.length ? (
        rows.map((r) => (
          <div className="aw-bar-row" key={r.label}>
            <span className="aw-bar-label">{r.label}</span>
            <span className="aw-bar-track">
              <span className="aw-bar-fill" style={{ width: `${r.n ? Math.max(r.pct, 3) : 0}%` }} />
            </span>
            <span className="aw-bar-val">{r.text ?? r.n}</span>
          </div>
        ))
      ) : (
        <p className="aw-faint">没有数据</p>
      )}
    </div>
  );
}
