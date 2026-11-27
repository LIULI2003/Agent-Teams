/**
 * 计划 Markdown → 结构化分工行（2026-11-27，照 CrewVela ConversationPlanCard）
 *
 * 计划评审卡以前只渲染整份 Markdown：用户要自己在表里对"谁负责、依赖谁、写到哪、
 * 怎么验收"。这里把「任务分工」表解析成行，卡片按行展示（完整 Markdown 仍保留在
 * 「查看完整计划」里，批准的和执行的是同一份东西）。
 *
 * 纯函数、不依赖 DOM；列名按包含关系认（和后端 `core/planMarkdown.ts` 同一套规则），
 * 这样模型调整列顺序 / 多给一列都不会把卡片打空。
 */

function clean(v) {
  return String(v ?? "")
    .replace(/`/g, "")
    .replace(/^\s*(?:[-*·]|\d+[.)])\s+/, "")
    .trim();
}

function columns(header) {
  return header.map((h) => {
    const s = clean(h).toLowerCase();
    if (/编号|序号|^id$|任务号|^#$/.test(s)) return "id";
    if (/负责人|执行人|成员|owner|指派|assignee/.test(s)) return "owner";
    if (/角色|标签|职责|身份|role|tag/.test(s)) return "role";
    if (/任务|描述|内容|ask|要做什么/.test(s)) return "ask";
    if (/产出|交付|deliverable|文件|产物/.test(s)) return "files";
    if (/依赖|前置|deps|depends/.test(s)) return "deps";
    if (/验收|验证|verify|命令|检查/.test(s)) return "verify";
    if (/阶段|phase|类型/.test(s)) return "phase";
    return "";
  });
}

function splitList(raw) {
  const s = clean(raw);
  if (!s || /^(?:-|—|无|没有|none|null|n\/a)$/i.test(s)) return [];
  return s
    .split(/[、,，;；]+|\s*<br\s*\/?>\s*/i)
    .map((x) => clean(x))
    .filter((x) => x && !/^(?:-|—|无|没有|none|null|n\/a)$/i.test(x));
}

/** 从整份计划里找第一张「负责人 + 任务」表并解析成行 */
export function parsePlanTable(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const blocks = [];
  let cur = [];
  for (const line of lines) {
    if (line.trim().startsWith("|")) cur.push(line);
    else if (cur.length) {
      blocks.push(cur);
      cur = [];
    }
  }
  if (cur.length) blocks.push(cur);

  for (const block of blocks) {
    const rows = block
      .map((line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim()))
      .filter((cells) => cells.length >= 2);
    if (rows.length < 2) continue;
    const keys = columns(rows[0]);
    if (!keys.includes("owner") || !keys.includes("ask")) continue;
    const body = rows.slice(1).filter((cells) => !cells.every((c) => /^:?-{2,}:?$/.test(c) || c === ""));
    const tasks = [];
    for (const cells of body) {
      const task = { id: "", owner: "", role: "", ask: "", files: [], deps: [], verify: "", phase: "dev" };
      keys.forEach((key, i) => {
        if (!key) return;
        const v = cells[i] ?? "";
        if (key === "files") task.files = splitList(v);
        else if (key === "deps") task.deps = splitList(v);
        else if (key === "phase") task.phase = /test|测试|验收/i.test(clean(v)) ? "test" : "dev";
        else task[key] = clean(v);
      });
      if (!task.ask && !task.files.length) continue;
      if (!task.ask) task.ask = `产出 ${task.files.join("、")}`;
      if (!task.owner) continue;
      task.id = task.id || `t${tasks.length + 1}`;
      // 交叉审查：给实现任务找"阶段=test 且依赖它、负责人不同"的那一行
      task.reviewer = "";
      tasks.push(task);
    }
    if (tasks.length) {
      for (const t of tasks) {
        if (t.phase === "test") continue;
        const rv = tasks.find((x) => x.phase === "test" && x.deps.includes(t.id) && x.owner !== t.owner);
        if (rv) t.reviewer = rv.owner;
      }
      return { tasks };
    }
  }
  return { tasks: [] };
}
