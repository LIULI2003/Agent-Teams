/**
 * 成员交互的纯计算（2026-12-07）
 *
 * 「谁把什么交给了谁」这件事，数据来自四个地方：
 *   ① 工单指派 / 调度器 delegate / 消息 @队友 —— flowEvents.js 已合并去重
 *   ② run_events 里 type='handoff' 的真实交接（后端测试关卡写的）
 *   ③ CLI-first 文件邮箱：成员之间在 inbox 里传的话
 *
 * 这里只做纯计算（不碰 React），所以能被 verify-team-interactions.mjs 直接跑。
 * 呈现（网络图 / 时间线 / 气泡流）在 components/team-interactions.jsx。
 */

export const KIND_LABEL = {
  dispatch: "派活",
  handoff: "交接",
  review: "返工",
  mention: "提及",
  ask: "提问",
  answer: "回答",
  note: "备注",
};

/** 邮箱消息类型 → 交互类型 */
export const MAIL_KIND = {
  task: "dispatch",
  handoff: "handoff",
  feedback: "review",
  question: "ask",
  answer: "answer",
  note: "note",
};

export function tsOf(v) {
  const t = Date.parse(String(v || ""));
  return Number.isFinite(t) ? t : 0;
}

export function hhmmOf(v) {
  const m = /(\d{2}):(\d{2})/.exec(String(v || ""));
  return m ? `${m[1]}:${m[2]}` : "";
}

export function cleanResult(raw) {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .replace(/^[✅⛔🟡]\s*/, "")
    .trim();
}

/**
 * 找出团队里的负责人（工单没写 created_by 时，交接的发起方就是"负责人"）。
 * 没有负责人这一说时返回空串，调用方继续用"负责人"这个占位名。
 */
export function leadMemberName(members) {
  const list = members || [];
  const hit = list.find((m) => {
    const role = String(m?.role || "").trim();
    return /负责人|组长|lead|owner/i.test(role);
  });
  return hit ? String(hit.name || "") : "";
}

/** ① 工单 / delegate / @提及 */
export function rowsFromFlows(flows, lead = "") {
  return (flows || []).map((f) => {
    const via = String(f.via || "");
    const kind = via === "mention" ? "mention" : "dispatch";
    const rawFrom = String(f.from || "负责人");
    return {
      key: "f:" + f.key,
      from: rawFrom === "负责人" && lead ? lead : rawFrom,
      to: String(f.to || "待指派"),
      kind,
      title: String(f.title || ""),
      body: "",
      time: String(f.time || ""),
      ts: tsOf(f.rep?.created_at || f.rep?.createdAt || ""),
      cls: String(f.cls || "wait"),
      state: String(f.text || ""),
      rep: f.rep || null,
      via,
    };
  });
}

/** ② run_events 里的真实交接 */
export function rowsFromEvents(events) {
  const out = [];
  for (const e of events || []) {
    if (String(e?.type) !== "handoff") continue;
    let p = null;
    try {
      p = JSON.parse(String(e.payload || "{}"));
    } catch {
      p = null;
    }
    const from = String(p?.from || "").trim();
    const to = String(p?.to || "").trim();
    if (!from || !to || from === to) continue;
    const bad = p?.ok === false;
    out.push({
      key: "h:" + String(e.id || `${from}${to}${e.createdAt}`),
      from,
      to,
      kind: "handoff",
      title: String(p?.label || "交接"),
      body: "",
      time: hhmmOf(e.createdAt),
      ts: tsOf(e.createdAt),
      cls: bad ? "bad" : "done",
      state: bad ? "未通过" : "已交接",
      rep: null,
      via: "event",
    });
  }
  return out;
}

/** ③ 文件邮箱里成员之间传的话 */
export function rowsFromMailbox(data, lead = "") {
  const out = [];
  for (const box of data?.inbox || []) {
    for (const m of box?.messages || []) {
      const rawFrom = String(m?.from || "").trim();
      const from = rawFrom === "负责人" && lead ? lead : rawFrom;
      const to = String(m?.to || box?.member || "").trim();
      if (!from || !to || from === to) continue;
      const type = String(m?.type || "note");
      const kind = MAIL_KIND[type] || "note";
      out.push({
        key: "m:" + [from, to, m?.ts || "", m?.taskId || "", type].join("|"),
        from,
        to,
        kind,
        title: String(m?.body || "").replace(/\s+/g, " ").trim(),
        body: m?.taskId ? `任务 ${m.taskId}` : "",
        time: hhmmOf(m?.ts),
        ts: tsOf(m?.ts),
        cls: type === "feedback" ? "bad" : "run",
        state: KIND_LABEL[kind] || "备注",
        rep: null,
        via: "mail",
      });
    }
  }
  return out;
}

/**
 * 合并三个来源并排序：有时间戳的按时间倒序，没有的（老数据）保持相对顺序排在后面。
 */
export function mergeInteractionRows({ flows, events, mailbox, lead = "" }) {
  const all = [
    ...rowsFromFlows(flows, lead),
    ...rowsFromEvents(events),
    ...rowsFromMailbox(mailbox, lead),
  ];
  return all
    .map((r, i) => ({ ...r, seq: i }))
    .sort((a, b) => (b.ts - a.ts) || (a.seq - b.seq));
}

/** 按 from→to 聚合连线：次数、失败数、各类型计数、最近时间 */
export function buildInteractionEdges(rows) {
  const m = new Map();
  for (const r of rows || []) {
    if (!r.from || !r.to || r.from === r.to) continue;
    const k = r.from + "\u0000" + r.to;
    if (!m.has(k)) m.set(k, { key: k, from: r.from, to: r.to, n: 0, bad: 0, kinds: {}, last: 0 });
    const e = m.get(k);
    e.n += 1;
    e.kinds[r.kind] = (e.kinds[r.kind] || 0) + 1;
    if (r.cls === "bad") e.bad += 1;
    if (r.ts > e.last) e.last = r.ts;
  }
  return [...m.values()].sort((a, b) => b.n - a.n || a.from.localeCompare(b.from, "zh-CN"));
}

/**
 * 泳道顺序：负责人排最前，其余按成员表顺序，最后是只在交互里出现过的名字。
 * "负责人"只在真的作为交互方出现时才排进去（工单没写创建人时它会被映射到真实成员）。
 */
export function orderNames(names, members) {
  const seen = [];
  const push = (n) => {
    const s = String(n || "").trim();
    if (s && !seen.includes(s)) seen.push(s);
  };
  const list = (names || []).map((n) => String(n || "").trim()).filter(Boolean);
  if (list.includes("负责人")) push("负责人");
  for (const m of members || []) push(m?.name);
  for (const n of list) push(n);
  return seen;
}

/** 筛选：pair（只看这一对）或 focusName（只看这个人的） */
export function filterInteractionRows(rows, { pair, focusName } = {}) {
  return (rows || []).filter((r) => {
    if (pair) return r.from === pair.from && r.to === pair.to;
    if (focusName) return r.from === focusName || r.to === focusName;
    return true;
  });
}
