/** DawnUI 组件的预览文档组装。组件代码只进入隔离 iframe。 */

const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * 合集运行时（core.js + 合集样式与脚本）由后端按合集给一次，
 * 这里的职责只是把它和某个组件的入口拼成一份可运行的预览文档。
 *
 * 三点要注意：
 *   1. 脚本已经由后端做过 `</script>` 转义（作者的 set-11 / set-12 里出现过字面量）；
 *   2. 沙箱 iframe 是不透明源，localStorage 会抛错，先塞一个假的；
 *   3. 组件是按「舞台」设计的：舞台要 relative，尺寸对齐作者的卡片。
 */
export function buildDawnuiPreviewDocument(runtime, item) {
  const scripts = (runtime?.js || [])
    .map((file) => `<script>\n${file.code}\n</script>`)
    .join("\n");
  const extra = item?.extraJs ? `<script>\n${item.extraJs}\n</script>` : "";
  const index = Number(item?.previewIndex ?? 0);
  const title = item?.name?.zh || item?.name?.en || item?.id || "DawnUI 组件";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
html,body{width:100%;min-height:100%;margin:0}
body{display:grid;place-items:center;overflow:hidden;box-sizing:border-box;padding:18px;background-color:#f3f4f5;background-image:linear-gradient(45deg,rgba(0,0,0,.025) 25%,transparent 25%,transparent 75%,rgba(0,0,0,.025) 75%),linear-gradient(45deg,rgba(0,0,0,.025) 25%,transparent 25%,transparent 75%,rgba(0,0,0,.025) 75%);background-position:0 0,8px 8px;background-size:16px 16px;color:#111}
*,*::before,*::after{box-sizing:border-box}
#dawn-stage{position:relative;width:160px;height:136px;flex:none}
${runtime?.baseCss || ""}
${runtime?.css || ""}
</style>
</head>
<body>
<div id="dawn-stage"></div>
<script>
try {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {}, clear: function () {} },
  });
} catch (error) { /* 沙箱里定义不了就算了，交给组件自己兜 */ }
</script>
<script>
${runtime?.coreJs || ""}
</script>
${scripts}
${extra}
<script>
(() => {
  try {
    var set = UIM.sets[UIM.sets.length - 1];
    if (!set) return;
    UIM.building = set;
    UIM.active = set;
    var entry = set.items[${index}];
    if (!entry) return;
    var stage = document.getElementById("dawn-stage");
    entry.build(stage);
  } catch (error) {
    var stage = document.getElementById("dawn-stage");
    if (stage) stage.textContent = String(error && error.message || error);
  }
})();
</script>
</body>
</html>`;
}
