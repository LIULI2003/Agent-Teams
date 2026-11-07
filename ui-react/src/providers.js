/**
 * 厂商目录的前端薄壳。
 *
 * ── 为什么数据源在后端 ────────────────────────────────────────────
 * 目录的权威数据在 backend-ts/providers.ts：
 *   · 引擎内置的 pi-ai 厂商目录（41 个厂商，每个模型带 baseUrl / 成本 / 思考档位）
 *   · 2026-11-04 各网关 GET /models 的实测结果
 *   · 厂商官方文档核对过的端点
 *
 * 前端只负责「拿到目录 → 渲染下拉框 → 联动」。
 * 之前这里曾硬编码过一份 PROVIDERS 常量，是**死代码**（import 了但从没被用过），
 * 而且数据有几处错误，已在移到后端时修掉：
 *   · Anthropic 官方端点 —— Anthropic 协议，本应用只发 OpenAI 协议，填了必 404
 *   · 零一万物 api.lingyiwanwu.com —— 实测 410 Gone，端点已下线
 *   · MiniMax M2 系列 —— 官方已停售（网关回 404 / 2069），列表接口却还挂着
 *   · qwen 端点写成了 dashscope，实际用户用的是 maas.qianwenaiapi.com
 *
 * ⚠ 后端目录是唯一数据源；前端不再维护第二份清单。
 */

/**
 * 目录项在前后端之间的形状（后端 providers 命令的返回结构）：
 *   CatalogModel    = { id: string, name: string, reasoning: boolean }
 *   CatalogProvider = { id, label, baseUrl, totalModels?, truncated?, models: CatalogModel[] }
 */

/** 归一化 baseUrl：去掉尾斜杠 */
export function normalizeBase(u) {
  return String(u ?? "").trim().replace(/\/+$/, "");
}

/**
 * 按 baseUrl 反查厂商。
 * 规则：完全相等优先 → 否则按主机名匹配（忽略 /v1 之类的路径差异）。
 * @param {string} baseUrl
 * @param {Array} providers 目录列表
 */
export function findProvider(baseUrl, providers = []) {
  const u = normalizeBase(baseUrl).toLowerCase();
  if (!u || !providers.length) return null;
  for (const p of providers) {
    if (normalizeBase(p.baseUrl).toLowerCase() === u) return p;
  }
  const host = (s) => {
    try {
      return new URL(s).host.toLowerCase();
    } catch {
      return String(s).split("/")[2] ?? "";
    }
  };
  const bh = host(u);
  if (!bh) return null;
  let best = null;
  for (const p of providers) {
    if (host(p.baseUrl) === bh) {
      // 路径更具体的优先（compatible-mode/v1 比 /v1 更具体）
      if (!best || p.baseUrl.length > best.baseUrl.length) best = p;
    }
  }
  return best;
}

/**
 * 拿到某厂商的候选模型列表
 * @param {string} baseUrl
 * @param {Array} providers 目录列表
 */
export function modelsOf(baseUrl, providers = []) {
  return findProvider(baseUrl, providers)?.models ?? [];
}
