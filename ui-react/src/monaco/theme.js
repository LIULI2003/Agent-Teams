/**
 * 把现有 CSS 变量映射成 Monaco 主题。
 *
 * 现有主题由 body[data-ds-dark-theme] 切换（见 lib/theme.js）；这里每次切换都
 * 重新读 computed style，避免把颜色硬编码成第二份真相。
 */

const LIGHT_FALLBACK = {
  bg: "#ffffff",
  text: "#1b2233",
  subtle: "#5d6872",
  accent: "#2f6bff",
  comment: "#6b7280",
  green: "#15803d",
  amber: "#b45309",
  violet: "#7c3aed",
  cyan: "#0e7490",
  red: "#b91c1c",
  line: "#eef1f6",
};

const DARK_FALLBACK = {
  bg: "#0a0f21",
  text: "#eef2fb",
  subtle: "#ccd6ea",
  accent: "#7aaaff",
  comment: "#8b95ab",
  green: "#4ade80",
  amber: "#fbbf24",
  violet: "#c4b5fd",
  cyan: "#67e8f9",
  red: "#f87171",
  line: "#151d36",
};

// VS Code Light+ / Dark+ 的默认 token 色（不引 vscode 包，只取色值）
const VSCODE_LIGHT = {
  comment: "#008000",
  keyword: "#0000ff",
  string: "#a31515",
  number: "#098658",
  type: "#267f99",
  tag: "#800000",
  attrName: "#e50000",
  attrValue: "#0451a5",
  delimiter: "#000000",
};
const VSCODE_DARK = {
  comment: "#6a9955",
  keyword: "#569cd6",
  string: "#ce9178",
  number: "#b5cea8",
  type: "#4ec9b0",
  tag: "#569cd6",
  attrName: "#9cdcfe",
  attrValue: "#ce9178",
  delimiter: "#d4d4d4",
};

function clampAlpha(a) {
  const n = Number(a);
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.min(1, n));
}

/** 把 computed style 的 rgb()/rgba()/hex 归一成 #RRGGBB 或 #RRGGBBAA。 */
function normalizeColor(input, fallback) {
  const s = String(input || "").trim();
  if (!s) return fallback;
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return "#" + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  if (/^#[0-9a-f]{6,8}$/i.test(s)) return s;
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)$/i.exec(s);
  if (!m) return fallback;
  const hex = (v) => Math.max(0, Math.min(255, Math.round(Number(v)))).toString(16).padStart(2, "0");
  const body = `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
  if (m[4] === undefined) return body;
  const a = m[4].endsWith("%") ? clampAlpha(parseFloat(m[4]) / 100) : clampAlpha(m[4]);
  if (a >= 1) return body;
  return body + Math.round(a * 255).toString(16).padStart(2, "0").toLowerCase();
}

/** 给颜色加/换 alpha（用于选区、行高亮）。 */
function withAlpha(color, alpha) {
  const c = normalizeColor(color, "#2f6bff");
  const base = c.slice(0, 7);
  const a = Math.round(clampAlpha(alpha) * 255).toString(16).padStart(2, "0");
  return base + a;
}

function readVar(style, name, fallback) {
  const value = style.getPropertyValue(name).trim();
  return normalizeColor(value, fallback);
}

/** 读取当前主题并定义 `agentteams` / `agentteams-vscode`；返回主题名。 */
export function defineAgentTeamsTheme(monaco, useVscode = false, rulesOverride = null) {
  const dark = document.body.hasAttribute("data-ds-dark-theme");
  const f = dark ? DARK_FALLBACK : LIGHT_FALLBACK;
  const vs = dark ? VSCODE_DARK : VSCODE_LIGHT;
  let style;
  try {
    style = getComputedStyle(document.body);
  } catch {
    style = null;
  }
  const read = (name, fallback) => (style ? readVar(style, name, fallback) : fallback);

  const bg = read("--dsw-alias-bg-base", read("--paper", f.bg));
  const text = read("--text", f.text);
  const subtle = read("--subtle", f.subtle);
  const accent = read("--fg-accent", f.accent);
  const comment = read("--fg-comment", f.comment);
  const green = read("--fg-green", f.green);
  const amber = read("--fg-amber", f.amber);
  const violet = read("--fg-violet", f.violet);
  const cyan = read("--fg-cyan", f.cyan);
  const red = read("--fg-red", f.red);
  const line = read("--line", f.line);
  const card = read("--card-strong", bg);

  const name = useVscode ? "agentteams-vscode" : "agentteams";
  const color = (hex) => hex.slice(1, 7);
  const fallbackRules = useVscode
    ? [
        { token: "comment", foreground: color(vs.comment), fontStyle: "italic" },
        { token: "keyword", foreground: color(vs.keyword) },
        { token: "string", foreground: color(vs.string) },
        { token: "string.attribute-value.xml", foreground: color(vs.attrValue) },
        { token: "string.attribute-value", foreground: color(vs.attrValue) },
        { token: "attribute.value.xml", foreground: color(vs.attrValue) },
        { token: "number", foreground: color(vs.number) },
        { token: "type", foreground: color(vs.type) },
        { token: "type.identifier", foreground: color(vs.type) },
        { token: "identifier", foreground: text.slice(1, 7) },
        { token: "delimiter", foreground: color(vs.delimiter) },
        { token: "tag", foreground: color(vs.tag) },
        { token: "attribute.name", foreground: color(vs.attrName) },
        { token: "attribute.value", foreground: color(vs.attrValue) },
        { token: "metatag", foreground: color(vs.comment) },
      ]
    : [
        { token: "comment", foreground: comment.slice(1, 7), fontStyle: "italic" },
        { token: "keyword", foreground: violet.slice(1, 7) },
        { token: "string", foreground: green.slice(1, 7) },
        // XML tokenizer 把属性值标成 string.attribute-value.xml；不显式映射会落到 vs 默认蓝色。
        { token: "string.attribute-value.xml", foreground: green.slice(1, 7) },
        { token: "string.attribute-value", foreground: green.slice(1, 7) },
        { token: "attribute.value.xml", foreground: green.slice(1, 7) },
        { token: "number", foreground: amber.slice(1, 7) },
        { token: "type", foreground: cyan.slice(1, 7) },
        { token: "type.identifier", foreground: cyan.slice(1, 7) },
        { token: "identifier", foreground: text.slice(1, 7) },
        { token: "delimiter", foreground: subtle.slice(1, 7) },
        { token: "tag", foreground: violet.slice(1, 7) },
        { token: "attribute.name", foreground: accent.slice(1, 7) },
        { token: "attribute.value", foreground: green.slice(1, 7) },
        { token: "metatag", foreground: comment.slice(1, 7) },
      ];
  const rules = rulesOverride?.length ? rulesOverride : fallbackRules;

  monaco.editor.defineTheme(name, {
    base: dark ? "vs-dark" : "vs",
    inherit: true,
    rules,
    colors: {
      "editor.background": bg,
      "editor.foreground": text,
      "editor.lineHighlightBackground": line,
      "editor.selectionBackground": withAlpha(accent, dark ? 0.32 : 0.22),
      "editor.inactiveSelectionBackground": withAlpha(accent, 0.14),
      "editorCursor.foreground": accent,
      "editorLineNumber.foreground": subtle,
      "editorLineNumber.activeForeground": text,
      "editorIndentGuide.background1": withAlpha(subtle, 0.18),
      "editorIndentGuide.activeBackground1": withAlpha(accent, 0.4),
      "editorWidget.background": card,
      "editorWidget.border": withAlpha(subtle, 0.28),
      "editorHoverWidget.background": card,
      "editorHoverWidget.border": withAlpha(subtle, 0.28),
      "editorSuggestWidget.background": card,
      "editorSuggestWidget.border": withAlpha(subtle, 0.28),
      "editorSuggestWidget.selectedBackground": withAlpha(accent, 0.18),
      "editorGutter.background": bg,
      "editorError.foreground": red,
      "editorWarning.foreground": amber,
      "editorOverviewRuler.border": withAlpha(subtle, 0.18),
      "scrollbarSlider.background": withAlpha(subtle, 0.22),
      "scrollbarSlider.hoverBackground": withAlpha(subtle, 0.32),
      "scrollbarSlider.activeBackground": withAlpha(subtle, 0.42),
    },
  });
  return name;
}

/** 主题切换（body 属性 / 系统偏好）时回调，返回取消函数。 */
export function watchAgentTeamsTheme(onChange) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
  let mq = null;
  const onMedia = () => onChange();
  try {
    mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", onMedia);
  } catch {
    mq = null;
  }
  return () => {
    observer.disconnect();
    try {
      mq?.removeEventListener("change", onMedia);
    } catch {
      /* ignore */
    }
  };
}
