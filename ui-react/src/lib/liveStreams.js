/**
 * 实时输出的纯函数（2026-11-26）
 *
 * 背景：DSH 会把每个 agent 的 assistant delta 实时推给前端，我们的运行时也收到了
 * （`onDelta → thread.streams`），但界面把"接活中的成员"过滤掉了 ——
 * GLM/Qwen 这些 worker 只有工具行，正文要等任务结束才落库出现，
 * 看起来就是"静默几十秒"。
 *
 * 这里把"哪些流进聊天、哪些进成员执行卡、日志怎么截尾"抽成纯函数：
 * main.jsx 有 4 千多行、没法单测，这些判断放这里就能被 verify-live-streams.mjs 覆盖。
 */

/** 接活中的成员集合：工单状态是 assigned / fixing 的接单人。 */
export function workerSet(tickets) {
  const set = new Set();
  (Array.isArray(tickets) ? tickets : []).forEach((t) => {
    const who = String(t?.assignee || "").trim();
    if (who && ["assigned", "fixing"].includes(String(t?.status))) set.add(who);
  });
  return set;
}

/**
 * 拆分 thread.streams：
 *   · 接活中的成员 → 成员执行卡（worker）
 *   · 其他人（负责人 / 群聊成员）→ 聊天气泡（chat）
 *
 * streams 的 key 是成员名；历史数据里可能带 `::任务` 后缀，这里只取最后一段。
 */
export function splitStreams(streams, workerNames) {
  const chat = [];
  const workers = [];
  const entries = Object.entries(streams || {});
  for (const [rawName, rawText] of entries) {
    const nm = String(rawName || "").split("::").pop();
    if (!nm) continue;
    const txt = String(rawText || "");
    if (workerNames && typeof workerNames.has === "function" && workerNames.has(nm)) {
      workers.push({ nm, txt });
    } else {
      chat.push({ nm, txt });
    }
  }
  return { chat, workers };
}

/** 取最后 n 行非空文本（构建日志只显示尾巴，不把整份日志铺在界面上）。 */
function tailLines(text, n = 3) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const out = [];
  for (const line of lines) {
    if (line.trim()) out.push(line);
  }
  return out.slice(-Math.max(1, Math.floor(n) || 1));
}

/** 一行预览：压掉空白、只留最后一行的末尾 max 个字。 */
export function lastLine(text, max = 120) {
  const line = tailLines(text, 1)[0] || "";
  const one = line.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  return "…" + one.slice(-Math.max(1, max));
}

/**
 * 合并一帧 live 数据到 thread 状态（2026-11-26 起是事件驱动的增量补丁）。
 *
 * 服务端两种帧：
 *   · `full: true` 全量快照（打开流时 / 每 2 秒自愈）：整体替换正文与推理；
 *   · 增量补丁（40ms 合并）：只带变化字段，`steps` 只带变更的那几条。
 * 两种都走这个函数，保证"断线重连 / 丢帧"也能收敛到正确状态。
 */
export function applyLive(state, value) {
  if (!state || !value) return state
  const full = value.full === true;
  const out = { ...state };
  if (full && typeof value.busy === "boolean") out.busy = value.busy;
  for (const key of ["streams", "thinking", "reasoning"]) {
    if (!value[key]) continue;
    out[key] = full ? { ...value[key] } : { ...(state[key] || {}), ...value[key] };
  }
  if (Array.isArray(value.steps)) {
    // 全量帧只带最近 12 条：按 callId 合并，不能把历史步骤丢掉
    out.steps = mergeLiveSteps(state.steps, value.steps).slice(-400);
  }
  if ("planDraft" in value) out.planDraft = value.planDraft || null;
  // 工人卡终态（worker/closed）：任务结束 blocked/done 后卡片停止转圈、显示终态。
  // 全量帧整体替换（重连后以服务端为准），增量帧按成员合并。
  if (value.workers) out.workers = full ? { ...value.workers } : { ...(state.workers || {}), ...value.workers };
  return out;
}

/**
 * 从一帧 live 里取"要不要弹/收计划审批卡"。
 * 返回 `present: false` 表示这一帧不涉及问题卡（大多数帧都是）。
 */
export function liveQuestion(value) {
  if (!value || !("question" in value)) return { present: false, question: null };
  return { present: true, question: value.question || null };
}
/**
 * 把 live 里的步骤合并进完整 steps（按 callId 对齐）。
 *
 * live 帧可能只带最近 12 条（全量快照）或变更的几条（增量补丁）；
 * 合并时不能丢掉历史，也不能把同一条步骤重复追加。
 */
export function mergeLiveSteps(steps, liveSteps) {
  const out = Array.isArray(steps) ? steps.slice() : [];
  const index = new Map();
  out.forEach((s, i) => {
    if (s && s.callId) index.set(String(s.callId), i);
  });
  for (const live of Array.isArray(liveSteps) ? liveSteps : []) {
    if (!live) continue;
    const callId = live.callId ? String(live.callId) : "";
    if (!callId) {
      out.push(live);
      continue;
    }
    const at = index.get(callId);
    if (at === undefined) {
      index.set(callId, out.length);
      out.push(live);
    } else {
      out[at] = { ...out[at], ...live };
    }
  }
  return out;
}
