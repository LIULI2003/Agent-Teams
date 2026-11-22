/**
 * 纯格式化函数（2026-11-22 从 main.jsx 抽出）
 *
 * 这些是零依赖的纯函数：给输入算输出，不碰 React、不碰全局状态。
 * 在 main.jsx（13k 行）里它们散落在各处，抽出来的收益是：
 *   · 改格式化逻辑不用在 13k 行里翻
 *   · 可以单独写测试（不需要 mount 组件）
 *
 * 抽取顺序刻意从"零依赖"开始（relTime / boardStat / darculaize），
 * 带常量表的（stepText / tintFor / fileMeta）下一批再搬，
 * 因为它们要连带 STEP_ACT / CODE_TINTS / FILE_TYPES 一起移动。
 */

/** ISO 时间 → "4分钟 / 18小时 / 9天"（会话下拉里用） */
export function relTime(iso) {
  const t = Date.parse(String(iso || ""));
  if (!t) return "";
  const d = Date.now() - t;
  if (d < 60_000) return "刚刚";
  const m = Math.floor(d / 60_000);
  if (m < 60) return m + "分钟";
  const h = Math.floor(m / 60);
  if (h < 24) return h + "小时";
  const day = Math.floor(h / 24);
  return day + "天";
}

/**
 * 看板统计：把成员卡按状态归类
 *
 * 「待验收/待回归」还没有真正结束；「已完成」才是闭环。
 * 两个数分开，左栏标题才不会一边写"已完成"、下面又写"待验收 4"。
 */
export function boardStat(cards) {
  const list = Array.isArray(cards) ? cards : [];
  const s = { run: 0, wait: 0, done: 0, pending: 0, bad: 0, total: list.length };
  for (const c of list) {
    if (c.cls === "run") s.run++;
    else if (c.cls === "done") {
      s.done++;
      if (String(c.text || "").includes("待")) s.pending++;
    } else if (c.cls === "bad") s.bad++;
    else s.wait++;
  }
  return s;
}

/**
 * 代码高亮配色
 *
 * 配色由引擎侧的 Syntect 主题决定（render.rs 里换成 InspiredGitHub 浅色），
 * 前端不再改写颜色，避免"映射表没收录就变色"的问题。
 */
export function darculaize(html) {
  return String(html || "");
}

/** 毫秒 → 人看的短写法（120ms / 2.4s / 1m27s / 1.2h） */
export const fmtMs = (ms) => {
  const n = Number(ms) || 0;
  if (n <= 0) return "—";
  if (n < 1000) return `${Math.round(n)}ms`;
  if (n < 60000) return `${Math.round(n / 100) / 10}s`;
  if (n >= 3600000) return `${Math.round(n / 360000) / 10}h`;
  const m = Math.floor(n / 60000);
  const s = Math.round((n % 60000) / 1000);
  return `${m}m${s}s`;
};

/** 时间戳 / 任意字符串 → "HH:MM"（抽不到就空串） */
export const hhmm = (v) => {
  const m = /(\d{2}):(\d{2})/.exec(String(v || ""));
  return m ? `${m[1]}:${m[2]}` : "";
};