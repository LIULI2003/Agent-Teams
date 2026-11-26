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

import { parseTicketMark, ticketState } from "./lib/tickets.js";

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
    // 只有"真工单号"才能登记别名：派活步骤和 @提及 也带 no（合成序号，1e9-…，只为排序），
    // 以前把它们也登记进来，后面的 @提及 会因为序号相同被吸进工单行（2026-11-24 修）。
    if (no && (event.via === "ticket" || event.rep)) {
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

export function dedupeFlowRows(rows) {
  return dedupeEvents(rows);
}

/**
 * 「谁把活交给了谁」——三个来源拼一次，再去重（2026-11-24 从 flow-board 搬进来）。
 *
 * 以前这段 70 多行只在 FlowBoard 里；运行面板又从 run_events 自己算了一份交接。
 * 现在两个视图都从这一个模块拿数据，语义只有一份。
 *
 * 来源：
 *   ① 工单（created_by → assignee）——状态与单号最完整
 *   ② 调度器 delegate 步骤（detail 里带 tk:<ticketId>:<no>）——能把①②并成一行
 *   ③ 消息里的 @队友 —— 否则看板「交互」比「动态」少一截
 */
export function buildHandoffRows({ tickets, steps, messages, members }) {
  const rows = (tickets || []).map((t) => {
    const st = ticketState(t)
    const raw = String(t.created_at || t.createdAt || '')
    const m = /(\d{2}):(\d{2})/.exec(raw)
    return {
      key: String(t.id || t.no),
      no: Number(t.no) || 0,
      // 带上工单 id，delegate 那条（detail 里的 tk:<id>:<no>）才能跟这条并成一行
      ticket: String(t.id || ''),
      // 兜底成"负责人"：界面一直这么显示，筛选时 from 才能对上
      from: String(t.created_by || '').replace(/（负责人）$/, '') || '负责人',
      to: String(t.assignee || '').trim() || '待指派',
      title: parseTicketMark(t.title).rest,
      cls: st.cls,
      text: st.text,
      time: m ? m[1] + ':' + m[2] : '',
      rep: t,
      via: 'ticket',
    }
  })

  // 派活事件：负责人把活交给某人（steps 里的 delegate）
  let seq = 0
  for (const st of steps || []) {
    if (String(st?.name ?? '') !== 'delegate') continue
    const label = String(st.label ?? '')
    const to = label.includes('→') ? label.split('→').pop().trim() : ''
    const raw = String(st.at ?? st.time ?? '')
    const m = /(\d{2}):(\d{2})/.exec(raw)
    const tk = /^tk:([^:]+):/.exec(String(st.detail ?? ''))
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
    })
  }

  // 消息里的 @队友 也算一次交接
  const names = (members || [])
    .map((m) => m.name)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  let mseq = 0
  for (const msg of messages || []) {
    const from = String(msg.author || '')
    const text = String(msg.text || '')
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== '@' && text[i] !== '＠') continue
      const rest = text.slice(i + 1, i + 25).replace(/^\s+/, '')
      const hit = names.find((n) => rest.startsWith(n))
      if (!hit || hit === from) continue
      const raw = String(msg.time || '')
      const tm = /(\d{2}):(\d{2})/.exec(raw)
      rows.push({
        key: 'm' + mseq++,
        no: 1e9 - mseq,
        from,
        to: hit,
        title: text.slice(0, 120),
        cls: 'run',
        text: '提及',
        time: tm ? tm[1] + ':' + tm[2] : '',
        rep: null,
        via: 'mention',
      })
      i += hit.length
    }
  }

  return dedupeFlowRows(rows).sort((a, b) => b.no - a.no)
}

/**
 * 成员之间的交活（后端测试关卡写的 run_events type='handoff'），按 from→to 聚合。
 * 2026-11-24 从 run-panel 搬进来：负责人→成员那条线在工单里，这条是"开发→测试→负责人"。
 */
export function handoffPairs(events) {
  const m = new Map()
  for (const e of events || []) {
    if (String(e.type) !== 'handoff') continue
    let p = null
    try {
      p = JSON.parse(e.payload || '{}')
    } catch {
      p = null
    }
    const from = String(p?.from || '').trim()
    const to = String(p?.to || '').trim()
    if (!from || !to || from === to) continue
    const k = from + '\u0000' + to
    if (!m.has(k)) m.set(k, { from, to, count: 0, fails: 0 })
    const v = m.get(k)
    v.count += 1
    if (p?.ok === false) v.fails += 1
  }
  return [...m.values()].sort((a, b) => b.count - a.count)
}
