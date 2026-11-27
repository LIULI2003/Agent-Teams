/**
 * 轨迹展示的纯函数（2026-11-27）
 *
 * 后端 trajectoryGet 返回的是「轮次 → 步骤」结构；这里只做三件事：
 *   · 摊平成一维（回放按索引逐条出现）
 *   · 分组/标签/一行摘要（界面不写 if-else 森林）
 *   · 时间/耗时格式化
 * 不碰 React、不碰全局状态 —— 可以用用例直接钉。
 */

/** 事件时间戳 → "HH:MM:SS" */
export function clockOf(ms) {
  const n = Number(ms) || 0;
  if (!n) return "—";
  const d = new Date(n);
  const pad = (v) => String(v).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 事件时间戳 → "11-27 00:12"（列表里看是哪天的会话） */
export function whenOf(ms) {
  const n = Number(ms) || 0;
  if (!n) return "—";
  const d = new Date(n);
  const pad = (v) => String(v).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function firstLine(text, max = 120) {
  const line = String(text || "").split("\n").find((x) => x.trim()) || "";
  const flat = line.trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 轨迹 → 一维步骤（prelude 在前，然后按轮次顺序）。turn 0 表示轮次外。 */
export function flattenTrajectory(trajectory) {
  if (!trajectory) return [];
  const out = [];
  for (const step of trajectory.prelude || []) out.push({ ...step, turn: 0 });
  for (const turn of trajectory.turns || []) {
    for (const step of turn.steps || []) out.push({ ...step, turn: turn.turn });
  }
  return out;
}

/** 按轮次分块：回放时只渲染已经出现的步骤，块随可见进度自然生长。 */
export function groupSteps(steps) {
  const out = [];
  for (const step of steps || []) {
    const turn = Number(step.turn) || 0;
    let block = out[out.length - 1];
    if (!block || block.turn !== turn) {
      block = { turn, steps: [] };
      out.push(block);
    }
    block.steps.push(step);
  }
  return out;
}

/** 步骤的中文标签 + 配色键（CSS 按 k-<tone> 上色）。 */
export function stepLabel(step) {
  switch (step?.kind) {
    case "user":
      return step.injected ? "注入" : "用户";
    case "assistant":
      return "助手";
    case "tool":
      return "工具";
    case "plan":
      return "计划";
    case "compaction":
      return "压缩";
    case "todo":
      return "待办";
    case "job":
      return "后台";
    case "approval":
      return "审批";
    case "system":
      return "系统";
    default:
      return "事件";
  }
}

/** 步骤一行摘要：列表里扫一眼就知道这一步干了什么。 */
export function stepHeadline(step) {
  if (!step) return "";
  switch (step.kind) {
    case "tool": {
      const args = firstLine(step.args, 90);
      const state = step.isError ? "✗ " : "";
      return `${state}${step.name || "工具"}${args ? ` · ${args}` : ""}`;
    }
    case "plan":
      return step.active ? "进入计划模式（只读探索）" : "退出计划模式";
    case "compaction":
      return step.summary ? `上下文压缩：${firstLine(step.summary, 90)}` : "上下文压缩";
    case "todo":
      return `待办 ${(step.todos || []).length} 项`;
    case "job":
      return `${step.jobStatus || "running"} · ${firstLine(step.jobLabel, 90)}`;
    case "approval": {
      if (step.policy) return `审批策略：${step.policy === "never" ? "从不询问（危险操作直接拒绝）" : "需要时问用户"}`;
      const tool = step.approvalTool || "工具";
      const outcome = step.approvalOutcome || "";
      if (outcome === "allowed-once") return `${tool} · 已批准（一次性）`;
      if (outcome === "pending") return `${tool} · 等待审批…`;
      if (outcome === "rejected") return `${tool} · 已拒绝`;
      if (outcome) return `${tool} · ${outcome}`;
      return `${tool} · ${firstLine(step.approvalReason, 90)}`;
    }
    case "assistant":
      return firstLine(step.text || step.reasoning, 120) || "（无正文）";
    case "system":
      return firstLine(step.text, 120);
    default:
      return firstLine(step.text, 120);
  }
}

/** 顶部统计条：后端 stats 已经算好，这里只排给人看。k 直接给 CSS class（字面量，守卫才认得出）。 */
export function trajectoryBadges(trajectory) {
  const stats = trajectory?.stats || {};
  const badges = [
    { k: "k-turn", label: "轮次", value: stats.turns || 0 },
    { k: "k-tool", label: "工具", value: stats.toolCalls || 0 },
    { k: "k-step", label: "模型步", value: stats.modelSteps || 0 },
  ];
  if (stats.toolErrors) badges.push({ k: "k-bad", label: "失败", value: stats.toolErrors });
  if (stats.compactions) badges.push({ k: "k-compact", label: "压缩", value: stats.compactions });
  if (stats.planModes) badges.push({ k: "k-plan", label: "计划", value: stats.planModes });
  if (stats.approvals) badges.push({ k: "k-approval", label: "审批", value: stats.approvals });
  return badges;
}

/** 会话列表一行的副标题：cwd 取末两级，路径太长不占屏。 */
export function shortPath(cwd) {
  const parts = String(cwd || "").split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return "—";
  return parts.slice(-2).join("\\");
}
