/**
 * 模糊匹配（Search Everywhere / 命令面板用）
 *
 * 单独成 .js 模块是为了能在纯 node 下被验收脚本直接 import ——
 * 组件是 .jsx，node 解析不了 JSX。
 *
 * 得分规则参考 VS Code / Sublime 的习惯：
 *   · 连续命中额外加分（"fb" 能命中 "fooBar"）
 *   · 词首加分（路径分隔符之后、驼峰边界）
 *   · 越早命中分越高
 *   · 文本越长扣分越多（同等匹配下更短的更相关）
 */

/**
 * query 必须是 text 的子序列（顺序一致）。
 * 返回 { score, positions }；不匹配返回 null。
 */
export function fuzzyMatch(query, text) {
  const q = String(query || "").toLowerCase().trim();
  const raw = String(text || "");
  if (!q) return { score: 0, positions: [] };
  if (!raw) return null;
  const t = raw.toLowerCase();
  const positions = [];
  let ti = 0;
  let score = 0;
  let streak = 0;
  let lastQ = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi];
    // 空格当分隔符：用户习惯打 "f w" 来找 "foo widget"
    if (ch === " " || ch === "." || ch === "/" || ch === "-") {
      lastQ = qi;
      continue;
    }
    const idx = t.indexOf(ch, ti);
    if (idx < 0) return null;
    streak = idx === ti && lastQ === qi - 1 ? streak + 1 : 0;
    let bonus = 1;
    if (idx === 0) {
      bonus += 8;
    } else {
      const prev = raw[idx - 1];
      const cur = raw[idx];
      if (/[\\/\-_. ]/.test(prev)) bonus += 6;
      else if (prev === prev.toLowerCase() && cur === cur.toUpperCase() && /[a-z]/i.test(cur)) bonus += 5;
    }
    if (streak) bonus += 4 + streak * 3;
    score += bonus;
    positions.push(idx);
    ti = idx + 1;
    lastQ = qi;
  }
  // 文本越长扣分越多（同等匹配下更短的更相关）
  score -= Math.floor(raw.length / 12);
  return { score, positions };
}

/** 把命中的字符标出来，返回 [{ ch, hit }]。 */
export function markHits(text, positions) {
  const set = new Set(positions || []);
  return String(text || "")
    .split("")
    .map((ch, i) => ({ ch, hit: set.has(i) }));
}
