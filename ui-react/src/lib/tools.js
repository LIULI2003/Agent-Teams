/**
 * 界面工具函数（2026-11-22 从 main.jsx 抽出）
 *
 * 都是纯函数：给输入算输出，不碰 React、不碰全局状态。
 * 内容逐字复制自 main.jsx（原行号见每个函数上方注释），只加了 export。
 *
 * 为什么手动复制而不是脚本提取：自动提取的括号配对会把
 * `return { act: '', target: '' };` 这类内联对象当成函数结束，切错。
 * 只复制，不重写。
 */
import { CODE_TINTS, FILE_TYPES, SPECIAL_FILES, STEP_ACT } from './constants.js'

/** 原 main.jsx:1660 —— 步骤 → { act: 动作, target: 目标 } */
export function stepText(st) {
  if (!st) return { act: '', target: '' };
  const act = STEP_ACT[String(st.name || '')] || String(st.label || st.name || '');
  // target 可能是 JSON（MCP 调用的参数）或整段结论：去掉换行、压成一句、限长
  let target = String(st.target || '').replace(/\s+/g, ' ').trim();
  if (/^[{\[]/.test(target)) target = '';
  if (act === '报完成' || act === '接活') target = '';
  if (target.length > 26) target = target.slice(0, 26) + '…';
  return { act, target };
}

/** 原 main.jsx:5664 —— 按名字哈希取一个代码色（同一种语言永远同色） */
export function tintFor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 997;
  return CODE_TINTS[h % CODE_TINTS.length];
}

/**
 * 原 main.jsx:5670 —— 文件名 → { ext, kind, color }
 *
 * 2026-11-21：不再给同类文件随机上色（以前同是 .ts 却一个橙一个紫）。
 * 同一种语言永远同一个颜色，扫一眼就能认出类型，这也是 VS Code 的做法。
 */
export function fileMeta(name) {
  const raw = String(name || "");
  const lower = raw.toLowerCase();
  if (SPECIAL_FILES[lower]) return { ext: "", kind: SPECIAL_FILES[lower][0], color: SPECIAL_FILES[lower][1] };
  const ext = lower.split(".").pop().toLowerCase();
  const hit = FILE_TYPES[ext];
  if (!hit) return { ext, kind: "text", color: "#8B949E" };
  const [kind, color] = hit;
  return { ext, kind, color };
}

/** 原 main.jsx:3921 —— 从工具参数里挑出"人要看的那一句"（命令 / 网址 / 路径 / 关键词） */
export function toolArgPreview(raw) {
  const text = String(raw || "");
  if (!text) return "";
  try {
    const v = JSON.parse(text);
    const pick =
      v.command ?? v.cmd ?? v.url ?? v.query ?? v.path ?? v.file_path ?? v.pattern ?? v.prompt ?? v.text;
    if (typeof pick === "string" && pick.trim()) {
      const one = pick.replace(/\s+/g, " ").trim();
      return one.length > 72 ? one.slice(0, 72) + "…" : one;
    }
    const first = Object.values(v).find((x) => typeof x === "string" && x.trim());
    if (first) {
      const one = String(first).replace(/\s+/g, " ").trim();
      return one.length > 72 ? one.slice(0, 72) + "…" : one;
    }
  } catch {
    /* 不是 JSON 就原样截断 */
  }
  return text.length > 72 ? text.slice(0, 72) + "…" : text;
}
