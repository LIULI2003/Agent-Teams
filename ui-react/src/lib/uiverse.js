/** Uiverse 组件的展示与设置持久化辅助。组件代码只进入隔离 iframe。 */

const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: https:; font-src data: https:; media-src data: https:; form-action 'none'; base-uri 'none'";

function text(value, max = 240) {
  return String(value ?? "").trim().slice(0, max);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** 预览层再清一次脚本与事件属性；正常快照在生成时已经做过同样处理。 */
export function sanitizeUiverseMarkup(value) {
  return String(value ?? "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\bjavascript\s*:/gi, "");
}

export function normalizeUiverseComponent(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = text(value.id, 300);
  if (!id.includes("/")) return null;
  return {
    id,
    category: text(value.category, 80) || id.split("/")[0],
    name: text(value.name, 160) || id.split("/").at(-1),
    creator: text(value.creator, 120) || "Uiverse",
    sourceUrl: text(value.sourceUrl, 500),
    repositoryUrl: text(value.repositoryUrl, 500),
    license: text(value.license, 40) || "MIT",
    sourceLabel: text(value.sourceLabel, 120),
    commit: text(value.commit, 80),
    version: text(value.version, 40),
    fetchedAt: text(value.fetchedAt, 40),
  };
}

/**
 * 为单个组件生成隔离预览文档。
 * iframe 使用 sandbox=""；CSP 再禁止脚本、表单、导航和外部样式导入。
 */
export function buildUiversePreviewDocument(component) {
  const item = normalizeUiverseComponent(component) || {};
  const html = sanitizeUiverseMarkup(component?.html);
  const css = sanitizeUiverseMarkup(component?.css).replace(/<\/style/gi, "");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(item.name || "Uiverse 组件")}</title>
<style>
html,body{width:100%;min-height:100%;margin:0}
body{display:grid;place-items:center;overflow:hidden;box-sizing:border-box;padding:22px;background-color:#f3f4f5;background-image:linear-gradient(45deg,rgba(0,0,0,.025) 25%,transparent 25%,transparent 75%,rgba(0,0,0,.025) 75%),linear-gradient(45deg,rgba(0,0,0,.025) 25%,transparent 25%,transparent 75%,rgba(0,0,0,.025) 75%);background-position:0 0,8px 8px;background-size:16px 16px;color:#111}
*,*::before,*::after{box-sizing:border-box}
${css}
</style>
</head>
<body>${html}</body>
</html>`;
}

