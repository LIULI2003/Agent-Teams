/**
 * 工作流程事件的去重。
 *
 * 同一笔派活会同时出现在三个地方：
 *   ① 工单指派（tickets.assignee）
 *   ② 调度器的 delegate step（detail 里带 tk:<ticketId>:）
 *   ③ 消息里的 @队友
 *
 * 以前 Feed 只按 ticket id 去重，delegate / @ 会各留一条；看板「交互」更是一点
 * 都不去重。这里把三种来源合并成一条事件：优先保留工单（状态和单号最完整），
 * 缺的字段用 delegate / 提及补齐；不同工单、不同接收人、时间差超过 10 分钟的
 * 不合并，避免把两轮真实派活折掉。
 */

const WINDOW_MS = 10 * 60 * 1000;

function normName(v) {
  return String(v || "").trim();
}

function normText(v) {
  return String(v || "").replace(/\s+/g, "").slice(0, 24);
}

function parseTime(v) {
  const s = String(v || "").trim();
  if (!s) return { ms: null, minute: "" };
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (clock) {
    return {
      ms: null,
      minute: `${String(clock[1]).padStart(2, "0")}:${clock[2]}`,
    };
  }
  const t = Date.parse(s);
  if (Number.isFinite(t)) return { ms: t, minute: "" };
  const m = /(\d{2}):(\d{2})/.exec(s);
  return { ms: null, minute: m ? `${m[1]}:${m[2]}` : "" };
}

function timeBucket(v) {
  const p = parseTime(v);
  if (p.ms !== null) return String(Math.floor(p.ms / WINDOW_MS));
  return p.minute || "";
}

function noOf(e) {
  if (e.no !== undefined && e.no !== null && String(e.no).trim()) {
    return String(e.no).trim();
  }
  const m = /#(\d+)/.exec(String(e.text || "") + " " + String(e.title || ""));
  return m ? m[1] : "";
}

function keyOf(e, noAlias) {
  const to = normName(e.to);
  const ticket = normName(e.ticket);
  const no = noOf(e);
  const bucket = timeBucket(e.time);
  // 工单事件不按时间分桶：同一张工单交给同一个人，无论 delegate 的秒级时间
  // 和工单创建时间差几分钟，都是同一次派活的三种写法。
  if (ticket) return `t:${ticket}|${to}`;
  if (no) {
    const alias = noAlias?.get(no);
    if (alias && alias.to === to) return alias.key;
    return `n:${no}|${to}|${bucket}`;
  }
  return `x:${normName(e.from)}|${to}|${normText(e.text)}|${bucket}`;
}

function priorityOf(e) {
  if (e.via === "ticket" || e.rep) return 3;
  if (e.via === "delegate") return 2;
  return 1;
}

/**
 * rows 里每行可以带：
 *   from / to / time / text / title / ticket / no / rep / cls / via / sources
 * 返回稳定顺序的去重结果（保持第一次出现的位置）。
 */
export function dedupeEvents(rows) {
  const map = new Map();
  const noAlias = new Map();
  for (const raw of rows || []) {
    if (!raw) continue;
    const event = {
      ...raw,
      sources: Array.from(
        new Set([
          ...(Array.isArray(raw.sources) ? raw.sources : []),
          ...(raw.via ? [raw.via] : []),
        ]),
      ),
    };
    const key = keyOf(event, noAlias);
    const no = noOf(event);
    if (no && (event.ticket || event.via === "ticket" || event.rep)) {
      noAlias.set(no, { key, to: normName(event.to) });
    }
    const cur = map.get(key);
    if (!cur) {
      map.set(key, event);
      continue;
    }
    const keep = priorityOf(event) > priorityOf(cur) ? event : cur;
    const other = keep === event ? cur : event;
    map.set(key, {
      ...other,
      ...keep,
      from: keep.from || other.from || "",
      to: keep.to || other.to || "",
      time: keep.time || other.time || "",
      text: keep.text || other.text || "",
      title: keep.title || other.title || "",
      ticket: keep.ticket || other.ticket || "",
      no: keep.no || other.no,
      rep: keep.rep || other.rep || null,
      cls: keep.cls || other.cls,
      sources: Array.from(new Set([...(cur.sources || []), ...(event.sources || [])])),
    });
  }
  return [...map.values()];
}

export function dedupeHandoffs(rows) {
  return dedupeEvents(rows);
}

export function dedupeFlowRows(rows) {
  return dedupeEvents(rows);
}
