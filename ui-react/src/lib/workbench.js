/**
 * 协同工作台的纯计算（2026-12-08）
 *
 * 「多 agent 协同」要看的其实是三件事：谁在跑、谁把什么交给了谁、活卡在哪一步。
 * 这里把这三件事都算成纯数据（不碰 React / DOM），所以能被
 * ui-react/verify-agent-workbench.mjs 直接跑。
 *
 * 数据全部来自工作流程面板已有的 props（FlowBoard 已经算好的 lanes / cardsByName /
 * steps / liveStreams / activity / workerTerminal），外加两个只读 RPC
 * （runEvents / mailboxList）和 usageStats（按成员的今日 token 记账）。
 *
 * 呈现见 components/agent-workbench.jsx，样式见 src/workbench.css。
 */
import { boardStat } from "./format.js";
import { stepText } from "./tools.js";
import { lastLine } from "./liveStreams.js";
import { KIND_LABEL } from "./teamInteractions.js";

/** 任务状态的五个桶：顺序就是队列从左到右的顺序 */
export const TASK_BUCKETS = [
  { k: "wait", label: "待接取" },
  { k: "run", label: "进行中" },
  { k: "pending", label: "待验收" },
  { k: "done", label: "已完成" },
  { k: "bad", label: "已作废" },
];

/**
 * 交互「刚发生」的窗口：落在这个窗口里的交互，两端的人显示橙黄通信态。
 * 窗口只用来给呼吸灯定状态，不改任何数据。
 */
export const RECENT_MS = 15000;

/** 未收口任务（进行中 + 待接取）达到这个数就按高负载告警显示 */
export const LOAD_LIMIT = 3;

/** 四个呼吸灯状态：key 决定样式，label 是给人看的文案，period 是呼吸周期 */
export const AGENT_STATES = {
  idle: { label: "空闲待命", period: "3s" },
  work: { label: "推理工作", period: "2s" },
  comm: { label: "通信交互", period: "1s" },
  alert: { label: "高负载 / 告警", period: "0.6s" },
};

/**
 * 一张卡落在哪个桶。
 * cls 来自 ticketState：run=进行中 / wait=已接取 / done=待验收或已完成 / bad=已作废。
 * 「待验收」和「已完成」共用 done，靠文案里有没有「待」区分（和 boardStat 同一套判据）。
 */
function bucketOfCard(card) {
  const cls = String(card?.cls || "");
  const text = String(card?.text || "");
  if (cls === "bad") return "bad";
  if (cls === "run") return "run";
  if (cls === "done") return text.includes("待") ? "pending" : "done";
  return "wait";
}

/** 把「成员 → 卡片」摊平成五个桶，每张卡带上它的负责人 */
export function bucketCards(cardsByName) {
  const out = { wait: [], run: [], pending: [], done: [], bad: [] };
  const map = cardsByName instanceof Map ? cardsByName : new Map(Object.entries(cardsByName || {}));
  for (const [owner, cards] of map) {
    for (const c of cards || []) {
      out[bucketOfCard(c)].push({ ...c, owner: String(owner || "") });
    }
  }
  for (const k of Object.keys(out)) {
    out[k].sort((a, b) => Number(a.rep?.no || 0) - Number(b.rep?.no || 0));
  }
  return out;
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 成员行：谁在跑、手上几件活、第二行说什么。
 *
 * 「正在工作」以巡检 activity 为准（和 member-board 同一套判据）：
 * thread.busy=false 时，即使工单还停在 fixing，也不能继续假装成员正在输出。
 */
export function memberRows({ lanes, cardsByName, members, steps, liveStreams, activity, busy, workerTerminal }) {
  const map = cardsByName instanceof Map ? cardsByName : new Map(Object.entries(cardsByName || {}));
  const liveOf = new Map();
  for (const st of steps || []) {
    const who = String(st?.agent || "");
    if (who) liveOf.set(who, st);
  }
  const liveTextOf = new Map();
  for (const item of liveStreams || []) {
    const name = String(item?.nm || "").trim();
    if (name) liveTextOf.set(name, String(item?.txt || ""));
  }
  const activityOf = new Map();
  for (const item of activity || []) {
    const name = String(item?.agent || "").trim();
    if (name) activityOf.set(name, item);
  }
  const infoOf = new Map();
  for (const m of members || []) infoOf.set(String(m?.name || ""), m || {});

  const rows = (lanes || []).map((name, index) => {
    const cards = map.get(name) || [];
    const st = boardStat(cards);
    const rounds = cards.reduce((n, c) => n + Number(c.rounds || 1), 0);
    const isLive = Boolean(busy) && (activityOf.size ? activityOf.has(name) : liveTextOf.has(name));
    const live = isLive
      ? { text: liveTextOf.get(name) || "", step: liveOf.get(name) || null, activity: activityOf.get(name) || null }
      : null;
    const terminal = workerTerminal && typeof workerTerminal === "object" ? workerTerminal[name] : null;
    const blocked = terminal?.status === "blocked";
    // 工单停在 fixing 只说明上一轮没干完，不代表成员此刻还在执行。
    const staleRun = !live && st.run > 0;
    const stateCls = live
      ? "on"
      : staleRun
        ? "s-stale"
        : st.wait
          ? "s-wait"
          : st.pending
            ? "s-done"
            : cards.length
              ? "s-closed"
              : "";
    const stateText = live
      ? "正在输出"
      : staleRun
        ? `${st.run} 未收口`
        : st.wait
          ? `${st.wait} 待接取`
          : st.pending
            ? `${st.pending} 待验收`
            : cards.length
              ? "已完成"
              : "空闲";
    const recent = live ? null : (steps || []).slice().reverse().find((x) => x.agent === name);
    const recentTxt = recent ? stepText(recent) : null;
    const liveStep = stepText(live?.step);
    const livePreview = lastLine(live?.text, 180);
    const liveFallback =
      String(live?.activity?.text || "").replace(new RegExp(`^${escapeRe(name)}\\s*`), "") ||
      (liveStep.act ? `正在${liveStep.act}${liveStep.target ? "：" + liveStep.target : ""}` : "正在准备下一步…");
    // 第二行只说一件事：正在输出 > 上次阻塞 > 最近动作 > 手上的活
    const line = live
      ? livePreview || liveFallback
      : blocked
        ? `上次执行已阻塞${terminal.reason ? `：${terminal.reason}` : ""}`
        : recentTxt && (recentTxt.act || recentTxt.target)
          ? `最近 ${recentTxt.act || "动作"}${recentTxt.target ? `：${recentTxt.target}` : ""}`
          : cards.length
            ? cards[0].title || "（无标题）"
            : "还没有任务";
    const info = infoOf.get(name) || {};
    return {
      name,
      index,
      role: String(info.role || ""),
      avatar: String(info.avatar || ""),
      cards,
      rounds,
      live,
      blocked,
      stateCls,
      stateText,
      line,
    };
  });
  // 正在输出的排前面，其余保持成员表顺序
  return rows.sort((a, b) => Number(Boolean(b.live)) - Number(Boolean(a.live)) || a.index - b.index);
}

/** 顶部概览：一眼看清「几个人在跑、活卡在哪一步、发生了多少次交互」 */
export function overviewStats({ lanes, buckets, rows, busy, activity }) {
  const act = new Set((activity || []).map((a) => String(a?.agent || "").trim()).filter(Boolean));
  return {
    members: (lanes || []).length,
    live: act.size,
    busy: Boolean(busy),
    wait: buckets?.wait?.length || 0,
    run: buckets?.run?.length || 0,
    pending: buckets?.pending?.length || 0,
    done: buckets?.done?.length || 0,
    bad: buckets?.bad?.length || 0,
    interactions: (rows || []).length,
  };
}

/**
 * 呼吸灯状态：空闲待命 / 推理工作 / 通信交互 / 高负载告警。
 *
 * 判据按「谁更该被看见」排优先级：
 *   ① 上次执行阻塞、或未收口任务堆到 LOAD_LIMIT → 告警（红）
 *   ② 刚发出去消息（RECENT_MS 内）→ 通信（橙黄），发送方优先于「正在输出」
 *   ③ 正在输出 → 推理工作（绿）
 *   ④ 刚收到消息但还没开工 → 通信（橙黄，接收中）
 *   ⑤ 其余 → 空闲待命（蓝）
 *
 * 没有时间戳的老交互不参与判定（否则会把历史当成「刚发生」）。
 */
export function agentState(person, { rows = [], now = Date.now() } = {}) {
  const name = String(person?.name || "");
  const open = (person?.cards || []).filter((c) => {
    const b = bucketOfCard(c);
    return b === "wait" || b === "run";
  }).length;
  if (person?.blocked) return { key: "alert", label: "执行阻塞", why: "上次执行已阻塞" };
  if (open >= LOAD_LIMIT) return { key: "alert", label: "高负载", why: `${open} 件未收口` };
  let sending = false;
  let receiving = false;
  for (const r of rows || []) {
    const ts = Number(r?.ts || 0);
    if (!ts || now - ts > RECENT_MS || ts - now > 60000) continue;
    if (r.from === name) sending = true;
    if (r.to === name) receiving = true;
  }
  if (sending) return { key: "comm", label: "发送中", why: "刚发出消息" };
  if (person?.live) return { key: "work", label: "推理工作", why: "正在输出" };
  if (receiving) return { key: "comm", label: "接收中", why: "刚收到消息" };
  return { key: "idle", label: "空闲待命", why: "" };
}

/**
 * 成员指标：任务数、成功率、今日 token、最近活动时间。
 *
 * 成功率口径 = 已完成 ÷（已完成 + 已作废）；两样都没有就返回 null（界面显示「—」），
 * 不拿 0% 冒充「全都失败」。
 * token 来自 usageStats（token_usage 表按「成员 + 天」全局记账，不按团队过滤）。
 */
export function memberMetrics(person, { rows = [], usage = null } = {}) {
  const name = String(person?.name || "");
  const cards = person?.cards || [];
  let done = 0;
  let bad = 0;
  for (const c of cards) {
    const b = bucketOfCard(c);
    if (b === "done") done += 1;
    else if (b === "bad") bad += 1;
  }
  const sample = done + bad;
  const hit = (usage?.agents || []).find((a) => String(a?.name || "") === name);
  // rows 已按时间倒序：有时间戳取最大，没有时间戳的老数据取第一条的时间文案
  let lastTs = 0;
  let lastTime = "";
  for (const r of rows || []) {
    if (r?.from !== name && r?.to !== name) continue;
    const ts = Number(r?.ts || 0);
    if (ts > lastTs) {
      lastTs = ts;
      lastTime = String(r?.time || "");
    } else if (!lastTs && !lastTime && r?.time) {
      lastTime = String(r.time);
    }
  }
  return {
    tasks: cards.length,
    done,
    bad,
    sample,
    successRate: sample ? Math.round((done / sample) * 100) : null,
    tokens: Number(hit?.tokens || 0),
    share: Number(hit?.share || 0),
    lastTs,
    lastLabel: lastTime || (person?.live ? "刚刚" : "—"),
  };
}

/** K/M/B 紧凑单位（和看板 / 用量面板同一口径，最多两位小数） */
export function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000_000) return (v / 1_000_000_000).toFixed(2) + "B";
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + "M";
  if (v >= 1_000) return (v / 1_000).toFixed(1) + "K";
  return String(Math.round(v));
}

/** 顶部运行摘要：团队在不在跑、有没有告警、今天烧了多少 token */
export function runSummary({ lanes = [], buckets = {}, rows = [], usage = null, states = [] }) {
  const tasks = TASK_BUCKETS.reduce((n, b) => n + (buckets?.[b.k]?.length || 0), 0);
  const count = (k) => states.filter((s) => s?.key === k).length;
  return {
    members: lanes.length,
    interactions: rows.length,
    tasks,
    tokens: Number(usage?.today?.total || 0),
    alerts: count("alert"),
    working: count("work"),
    talking: count("comm"),
    idle: count("idle"),
  };
}

/** 任务队列：五个桶按「先干完的排前面」的顺序摊平成一列 */
export function queueCards(buckets) {
  const out = [];
  for (const b of TASK_BUCKETS) {
    for (const c of buckets?.[b.k] || []) {
      out.push({
        key: `${b.k}:${c.key}`,
        bucket: b.k,
        bucketLabel: b.label,
        owner: String(c.owner || ""),
        title: String(c.title || ""),
        text: String(c.text || ""),
        cls: String(c.cls || ""),
        rounds: Number(c.rounds || 1),
        no: c.rep?.no,
        rep: c.rep || null,
      });
    }
  }
  return out;
}

/** 日志流：时间戳 / 发送方 / 接收方 / 消息类型 / 状态 */
export function logRows(rows, limit = 80) {
  return (rows || []).slice(0, Math.max(1, Number(limit) || 80)).map((r) => ({
    key: r.key,
    time: String(r.time || "--:--"),
    from: String(r.from || ""),
    to: String(r.to || ""),
    kind: String(r.kind || ""),
    type: KIND_LABEL[r.kind] || "交互",
    state: String(r.state || (r.cls === "bad" ? "未通过" : "已记录")),
    bad: r.cls === "bad",
    title: String(r.title || ""),
    rep: r.rep || null,
    ts: Number(r.ts || 0),
  }));
}

/** 统计图：任务状态分布 */
export function bucketBars(buckets) {
  const total = TASK_BUCKETS.reduce((n, b) => n + (buckets?.[b.k]?.length || 0), 0);
  return TASK_BUCKETS.map((b) => {
    const n = buckets?.[b.k]?.length || 0;
    return { k: b.k, label: b.label, n, pct: total ? Math.round((n / total) * 100) : 0 };
  });
}

/** 统计图：交互类型分布（按次数从多到少） */
export function kindBars(rows) {
  const m = new Map();
  for (const r of rows || []) {
    const k = String(r?.kind || "");
    m.set(k, (m.get(k) || 0) + 1);
  }
  const total = (rows || []).length;
  return [...m.entries()]
    .map(([k, n]) => ({ k, label: KIND_LABEL[k] || "交互", n, pct: total ? Math.round((n / total) * 100) : 0 }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label, "zh-CN"));
}

/** 统计图：成员今日 token（按成员名对齐 usageStats，条长按最大值归一） */
export function tokenBars(usage, names) {
  const byName = new Map((usage?.agents || []).map((a) => [String(a?.name || ""), a]));
  const list = (names || []).map((n) => {
    const hit = byName.get(String(n));
    return { name: String(n), tokens: Number(hit?.tokens || 0), share: Number(hit?.share || 0) };
  });
  const max = list.reduce((m, x) => Math.max(m, x.tokens), 0);
  return list
    .map((x) => ({ ...x, pct: max ? Math.round((x.tokens / max) * 100) : 0 }))
    .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name, "zh-CN"));
}

/**
 * 网络图的连线几何。
 *
 * 坐标空间由调用方给：默认是 0–100 的相对空间（和 layoutCollaborationNodes 一致），
 * 传 { w, h } 就按像素空间算 —— 像素空间里圆点和箭头不会被拉伸成椭圆。
 *   bend    弯曲量，单位是「短边的百分比」
 *   inset   两端缩进比例（箭头不被节点盖住）
 *   insetPx 两端缩进的像素值；给了就优先用它（按节点半径留空）
 */
export function netPaths(edges, pos, { w = 100, h = 100, bend = 7, inset = 0.16, insetPx = 0 } = {}) {
  const unit = Math.min(w, h) / 100;
  return (edges || []).map((e) => {
    const a = pos.get(e.from) || { x: w / 2, y: h / 2 };
    const b = pos.get(e.to) || { x: w / 2, y: h / 2 };
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const off = bend * unit * (e.from < e.to ? 1 : -1);
    const cx = (a.x + b.x) / 2 - (dy / len) * off;
    const cy = (a.y + b.y) / 2 + (dx / len) * off;
    // 两端各缩进一点：箭头才不会被节点盖住
    const cut = insetPx > 0 ? Math.min(insetPx / len, 0.45) : inset;
    const ax = a.x + dx * cut;
    const ay = a.y + dy * cut;
    const bx = b.x - dx * cut;
    const by = b.y - dy * cut;
    const kind = Object.entries(e.kinds || {}).sort((x, y) => y[1] - x[1])[0]?.[0] || "dispatch";
    return {
      ...e,
      kind,
      // 连线和流光粒子共用同一条路径：粒子从发出方边缘出发，到接收方边缘停下
      path: `M${ax},${ay} Q${cx},${cy} ${bx},${by}`,
    };
  });
}

/**
 * 接力时间线的几何：泳道 = 成员，横轴 = 时间。
 * 有真实时间戳就按时间铺，否则按先后顺序等距铺（老数据没有时间）。
 */
export function timelineLayout(rows, names, laneH = 44) {
  const asc = (rows || []).slice().sort((a, b) => (a.ts - b.ts) || (a.seq - b.seq));
  const laneOf = new Map();
  (names || []).forEach((n, i) => laneOf.set(n, i));
  const ts = asc.map((r) => r.ts).filter((t) => t > 0);
  const hasSpan = ts.length >= 2 && Math.max(...ts) > Math.min(...ts);
  const span = hasSpan
    ? { min: Math.min(...ts), max: Math.max(...ts), real: true }
    : { min: 0, max: Math.max(1, asc.length - 1), real: false };
  const xOf = (r, i) => {
    const v = span.real && r.ts > 0 ? r.ts : i;
    const ratio = (v - span.min) / (span.max - span.min || 1);
    return 4 + ratio * 92;
  };
  const items = asc.map((r, i) => {
    const y1 = (laneOf.get(r.from) ?? 0) * laneH + laneH / 2;
    const y2 = (laneOf.get(r.to) ?? 0) * laneH + laneH / 2;
    return { key: r.key, x: xOf(r, i), y1, y2, row: r };
  });
  const ticks = asc.length
    ? [asc[0], asc[Math.floor(asc.length / 2)], asc[asc.length - 1]].map((r, i) => ({
        key: "t" + i,
        x: xOf(r, asc.indexOf(r)),
        label: r.time || "--:--",
      }))
    : [];
  return { items, ticks, height: (names || []).length * laneH, real: span.real };
}
