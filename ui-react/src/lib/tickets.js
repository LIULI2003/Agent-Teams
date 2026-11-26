/**
 * 工单归并与标记（2026-11-22 从 main.jsx 抽出，原 439-606 行）
 *
 *   TICKET_MARK_RE      标题前缀标记正则（【缺陷】/【返工】）
 *   parseTicketMark     从标题里解析标记
 *   ticketFingerprint   同一件活的指纹（负责人 + 产出文件集）
 *   ticketState         工单 → 简短状态文案
 *   foldTickets         把同一件活的多次派单折叠成一张代表卡
 *
 * 为什么一起搬：它们互相依赖（foldTickets 用前三个），单独搬会断。
 * 内容逐字复制，只加了 export。
 */

const TICKET_MARK_RE = /^【([^】]{1,12})】\s*/;

/** 拆标题：{ mark, rest, isTest } —— mark 拿去当徽标，rest 才是任务正文 */
export function parseTicketMark(title) {
  let s = String(title || "");
  let mark = "";
  let isTest = false;
  for (;;) {
    const m = TICKET_MARK_RE.exec(s);
    if (!m) break;
    const key = m[1];
    // 「产出文件路径」是派工类型标记，不是任务内容 —— 剥掉，不占徽标位
    if (key.includes("产出文件路径")) { s = s.slice(m[0].length); continue; }
    if (key.includes("测试")) isTest = true;
    if (!mark) mark = key;
    s = s.slice(m[0].length);
  }
  return { mark, rest: s.replace(/\s+/g, " ").trim(), isTest };
}

/** 逻辑任务指纹：同一个负责人 + 同一组产出文件 + 同一段标题 = 同一件活。
    跨轮次时 task 号会变、标题措辞略有差异，产出文件集合是硬证据；
    ★ 但产出文件不能单独当指纹（2026-11-13 修）：
      验证类任务的产出都是 tests/last-run.log，只按文件折叠会把
      「跑后端编译」「跑前后端构建」「验证修复」三件不同的活合成一张卡 ——
      左栏显示 kimi 1 件，右边交互流水却有 7 条，看起来就是数据不同步。
      所以即使有产出文件，也要带上标题前缀（去掉【测试】等标记后的前 24 字）。
 */
export function ticketFingerprint(t, owner) {
  const files = Array.isArray(t.deliverable)
    ? Array.from(new Set(t.deliverable.map((x) => String(x).trim()).filter(Boolean)))
    : [];
  // 只取前 24 字：后端把标题截到 60 字，测试轮因为多了【测试】前缀，
  // 尾巴会被多砍一截，不截前缀的话同一件事会因为尾巴对不上而散成两张卡。
  const titleKey = parseTicketMark(t.title).rest.slice(0, 24).replace(/\s+/g, "");
  const key = files.length
    ? files.slice().sort().join("|") + "#" + titleKey
    : "@" + titleKey;
  return owner + "" + key;
}

/** 工单状态 → 泳道卡片的三档配色 + 文案 */
export function ticketState(t) {
  const st = String(t.status || "");
  if (st === "verify") {
    // 任务走的是"测试通过 → 待负责人验收"，缺陷走的是"待回归"
    return t.kind === "task" ? { text: "待验收", cls: "done" } : { text: "待回归", cls: "done" };
  }
  if (st === "closed") return { text: "已完成", cls: "done" };
  if (st === "testing") return { text: "测试中", cls: "run" };
  if (st === "fixing") return { text: "进行中", cls: "run" };
  if (st === "rejected") return { text: "已作废", cls: "bad" };
  return { text: "已接取", cls: "wait" };
}

/**
 * 把工单折叠成「逻辑任务」：同一件活的多轮派工合成一张卡。
 * 返回 { byOwner, groups, total, folded }。
 */
export function foldTickets(tickets, fallbackOwner) {
  const list = (tickets || [])
    .filter((t) => String(t.kind) === "task")
    .slice()
    .sort((a, b) => Number(a.no) - Number(b.no));

  // ① 分组：负责人 + 产出文件集 = 同一件活
  const groups = new Map();
  const groupOf = new Map();
  for (const t of list) {
    const owner = String(t.assignee || "").trim() || fallbackOwner || "";
    const fp = ticketFingerprint(t, owner);
    let g = groups.get(fp);
    if (!g) { g = { key: fp, owner, members: [] }; groups.set(fp, g); }
    g.members.push(t);
    groupOf.set(String(t.id), g);
  }

  // ② 代表卡与标题
  //    代表优先「还活着的那张」：进行中 > 待接取 > 待验收 > 已完成 > 已作废，
  //    同档取最新一轮；标题取组里最完整的那条（非测试轮优先）。
  const RANK = { fixing: 0, testing: 1, assigned: 2, verify: 3, closed: 4, rejected: 5 };
  for (const g of groups.values()) {
    g.members.sort(
      (a, b) => (RANK[String(a.status)] ?? 9) - (RANK[String(b.status)] ?? 9) || Number(a.no) - Number(b.no),
    );
    g.rep = g.members[0];
    let best = g.members[0];
    let bestKey = "";
    for (const m of g.members) {
      const pm = parseTicketMark(m.title);
      const k = (pm.isTest ? "1" : "0") + ":" + String(pm.rest.length).padStart(3, "0");
      if (!bestKey || k < bestKey) { bestKey = k; best = m; }
    }
    g.title = parseTicketMark(best.title).rest;
    g.isTest = g.members.some((m) => parseTicketMark(m.title).isTest);
    g.rounds = g.members.length;
    g.nos = g.members.map((m) => `#${m.no}`);
    g.firstNo = Math.min(...g.members.map((m) => Number(m.no)));
  }

  // ③ 依赖：deps 存的是「轮内任务号」（t1/t2/t3），跨轮次会撞键 ——
  //    同一个 t2 在库里能出现 9 次，之前的 Map<taskKey, rec> 后写覆盖先写，
  //    「↑N 跨列上游」指到的经常是另一轮的人。
  //    改法：按 taskKey 收成候选表再挑同轮的那条 —— 上游一定先于本任务建出来，
  //    所以取「时间不晚于本任务、且离本任务最近」的一条。
  const byKey = new Map();
  for (const t of list) {
    const k = String(t.taskKey || "");
    if (!k) continue;
    const arr = byKey.get(k) || [];
    arr.push(t);
    byKey.set(k, arr);
  }
  const ms = (t) => {
    const v = Date.parse(String(t.createdAt || ""));
    return Number.isFinite(v) ? v : 0;
  };
  const resolveDep = (dep, from) => {
    const cands = byKey.get(String(dep)) || [];
    if (!cands.length) return null;
    const ft = ms(from);
    let best = null;
    let bestD = Infinity;
    for (const c of cands) {
      const d = ft - ms(c);
      if (d < 0) continue;            // 还没建出来，不可能是上游
      if (d < bestD) { bestD = d; best = c; }
    }
    if (!best) {                     // 全都比它晚（时钟异常）→ 退而取最近的一条
      for (const c of cands) {
        const d = Math.abs(ft - ms(c));
        if (d < bestD) { bestD = d; best = c; }
      }
    }
    return best;
  };

  // ④ 每张卡的跨列上游：组内每条工单的 deps 各自按自己的时间去解，
  //    再映射回「逻辑任务组」去重 —— 同一件活跨轮次指到的是同一件上游，不该数成两个。
  for (const g of groups.values()) {
    const ups = new Map();
    for (const m of g.members) {
      for (const d of Array.isArray(m.deps) ? m.deps : []) {
        const up = resolveDep(d, m);
        if (!up) continue;
        const ug = groupOf.get(String(up.id));
        if (!ug || ug === g) continue;
        ups.set(ug.key, ug);
      }
    }
    g.upstreams = Array.from(ups.values());
    g.crossUps = g.upstreams.filter((u) => u.owner && u.owner !== g.owner);
  }

  // ⑤ 按负责人分列，列内按首次派工顺序排
  const byOwner = new Map();
  for (const g of groups.values()) {
    if (!byOwner.has(g.owner)) byOwner.set(g.owner, []);
    byOwner.get(g.owner).push(g);
  }
  for (const arr of byOwner.values()) arr.sort((a, b) => a.firstNo - b.firstNo);
  return {
    byOwner,
    groups: Array.from(groups.values()),
    total: list.length,
    folded: list.length - groups.size,
  };
}
/** 工单状态 → 可执行的动作 [目标状态, 按钮文案] */
export const TICKET_ACTIONS = {
  new: [["reproduced", "已复现"], ["rejected", "作废"]],
  reproduced: [["assigned", "指派"], ["rejected", "作废"]],
  assigned: [["fixing", "开始修复"]],
  fixing: [["testing", "提交测试"], ["verify", "提交待回归"]],
  testing: [["verify", "测试通过"], ["fixing", "打回开发"]],
  verify: [["closed", "回归通过"], ["fixing", "打回"]],
  closed: [],
  rejected: [["new", "重新打开"]],
};

/** 这张工单能往哪些状态走（任务在修复中时只能提交测试） */
export function ticketActions(t) {
  const acts = TICKET_ACTIONS[t.status] || [];
  if (t.kind === "task" && t.status === "fixing") {
    return [["testing", "提交测试"]];
  }
  return acts;
}

/**
 * 按工单的「前端 / 后端」标签挑一个成员（2026-11-25 从 ticket-board.jsx 搬来）。
 *
 * 以前这个纯函数住在组件文件里，详情弹窗为了用它反过来 import 组件 —— 依赖方向反了。
 */
export function pickMember(members, side) {
  const list = members || [];
  const kw = side === "frontend" ? /前端|vue|front|ui/i : /后端|java|spring|back|api/i;
  const hit = list.find((m) => kw.test(String(m.name || "")));
  return hit ? hit.name : "";
}