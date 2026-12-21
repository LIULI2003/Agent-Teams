/**
 * Codex Light / Codex Dark.
 *
 * `codex-theme-data.js` is extracted from the locally installed Codex
 * application (26.1120.6357.0). It contains the real editor colours, complete
 * tokenColors tables, and semantic token colours used by the Codex code viewer.
 */
import codexThemes from "./codex-theme-data.js";

const BUILTIN_ALIASES = [
  ["number", ["constant.numeric"]],
  ["type", ["support.type", "entity.name.type"]],
  ["type.identifier", ["support.type", "entity.name.type"]],
  ["function", ["entity.name.function", "support.function"]],
  ["parameter", ["variable.parameter"]],
  ["identifier", ["variable"]],
  ["property", ["support.type.property-name"]],
  ["attribute.name", ["entity.other.attribute-name"]],
  ["attribute.value", ["string"]],
  ["string.attribute-value", ["string"]],
  ["string.attribute-value.xml", ["string"]],
  ["tag", ["entity.name.tag"]],
  ["regexp", ["string.regexp"]],
  ["punctuation", ["punctuation"]],
  ["delimiter", ["punctuation"]],
  ["operator", ["keyword.operator"]],
  ["annotation", ["storage.type.annotation", "meta.function.decorator"]],
  ["decorator", ["meta.function.decorator", "entity.name.function.decorator"]],
  ["escape", ["constant.character.escape"]],
  ["metatag", ["meta.tag"]],
  ["invalid", ["invalid.illegal"]],
];

const MARKDOWN_ALIASES = [
  ["keyword.md", ["markup.heading"]],
  ["keyword.table.header.md", ["markup.heading"]],
  ["keyword.table.left.md", ["punctuation.definition.table"]],
  ["keyword.table.middle.md", ["punctuation.definition.table"]],
  ["keyword.table.right.md", ["punctuation.definition.table"]],
  ["meta.separator.md", ["meta.separator"]],
  ["comment.md", ["comment"]],
  ["string.md", ["string"]],
  ["string.link.md", ["markup.underline.link.markdown"]],
  ["string.target.md", ["markup.underline.link.markdown"]],
  ["string.escape.md", ["constant.character.escape"]],
  ["string.html.md", ["string"]],
  ["variable.md", ["markup.inline.raw.markdown", "markup.inline.raw.string.markdown"]],
  ["variable.source.md", ["markup.inline.raw"]],
  ["strong.md", ["markup.bold"]],
  ["emphasis.md", ["markup.italic"]],
  ["tag.md", ["entity.name.tag"]],
  ["attribute.name.html.md", ["entity.other.attribute-name"]],
  ["delimiter.html.md", ["punctuation.definition.tag"]],
];

function normalizeSelector(selector) {
  const positive = String(selector || "")
    .replace(/\s+-\s+.*$/u, "")
    .replace(/\s*>\s*/gu, " ")
    .trim();
  if (!positive) return "";
  return positive.split(/\s+/u).filter(Boolean).at(-1) || "";
}

function normalizeForeground(value) {
  const hex = String(value || "").replace(/^#/u, "");
  return /^[0-9a-f]{6,8}$/iu.test(hex) ? hex.slice(0, 6) : "";
}

function normalizeFontStyle(value) {
  const allowed = new Set(["italic", "bold", "underline", "strikethrough"]);
  return String(value || "")
    .split(/\s+/u)
    .filter((part) => allowed.has(part))
    .join(" ");
}

function ruleFromSettings(token, settings) {
  const rule = { token };
  const foreground = normalizeForeground(settings?.foreground);
  const fontStyle = normalizeFontStyle(settings?.fontStyle);
  if (foreground) rule.foreground = foreground;
  if (fontStyle) rule.fontStyle = fontStyle;
  return rule;
}

function collectScopes(item) {
  const scopes = Array.isArray(item.scope) ? item.scope : [item.scope];
  return scopes
    .flatMap((scope) => String(scope || "").split(","))
    .map((scope) => {
      const raw = String(scope || "").replace(/\s+-\s+.*$/u, "").trim();
      return {
        token: normalizeSelector(raw),
        descendant: raw.split(/\s+/u).filter(Boolean).length > 1 || raw.includes(">"),
      };
    })
    .filter((entry) => entry.token);
}

function styleForProbe(theme, probe) {
  let best = null;
  for (const item of theme.tokenColors || []) {
    if (!item.settings) continue;
    for (const { token: scope, descendant } of collectScopes(item)) {
      if (probe !== scope && !probe.startsWith(`${scope}.`)) continue;
      const specificity = scope.split(".").length + (descendant ? 0 : 100);
      if (!best || specificity >= best.specificity) best = { specificity, settings: item.settings };
    }
  }
  return best?.settings || null;
}

function addAliasRules(theme, byToken, aliases) {
  for (const [token, probes] of aliases) {
    if (byToken.get(token)?.foreground) continue;
    for (const probe of probes) {
      const settings = styleForProbe(theme, probe);
      if (!settings) continue;
      const rule = ruleFromSettings(token, settings);
      if (!rule.foreground && !rule.fontStyle) continue;
      byToken.set(token, rule);
      break;
    }
  }
}

function rulesForTheme(theme) {
  const byToken = new Map();
  const entries = (theme.tokenColors || []).flatMap((item) =>
    collectScopes(item).map((scope) => ({ ...scope, settings: item.settings })),
  );
  const ordered = [
    ...entries.filter((entry) => !entry.descendant),
    ...entries.filter((entry) => entry.descendant),
  ];
  for (const entry of ordered) {
    if (entry.descendant && byToken.has(entry.token)) continue;
    const rule = ruleFromSettings(entry.token, entry.settings);
    if (!rule.foreground && !rule.fontStyle) continue;
    byToken.set(entry.token, rule);
  }

  for (const [token, foreground] of Object.entries(theme.semanticTokenColors || {})) {
    const normalized = normalizeForeground(foreground);
    if (normalized) byToken.set(token, { token, foreground: normalized });
  }

  addAliasRules(theme, byToken, BUILTIN_ALIASES);
  addAliasRules(theme, byToken, MARKDOWN_ALIASES);
  return [...byToken.values()];
}

export function codeThemeProfile(dark) {
  const theme = dark ? codexThemes.dark : codexThemes.light;
  const accent = theme.colors?.focusBorder || "#0169cc";
  const surface = dark ? "#181818" : "#fafafa";
  const border = dark ? "#2d2d2d" : "#e5e5e5";
  const colors = {
    ...theme.colors,
    "editor.lineHighlightBackground": dark ? "#181818" : "#f7f7f7",
    "editor.selectionBackground": `${accent}33`,
    "editor.inactiveSelectionBackground": `${accent}1a`,
    "editor.selectionHighlightBackground": `${accent}1a`,
    "editor.selectionHighlightBorder": "#00000000",
    "editorLineNumber.foreground": dark ? "#666666" : "#9b9b9b",
    "editorLineNumber.activeForeground": theme.colors?.["editor.foreground"],
    "editorIndentGuide.background1": border,
    "editorIndentGuide.activeBackground1": dark ? "#666666" : "#b5b5b5",
    "editorWidget.background": surface,
    "editorWidget.border": border,
    "editorHoverWidget.background": surface,
    "editorHoverWidget.border": border,
    "editorSuggestWidget.background": surface,
    "editorSuggestWidget.border": border,
    "editorSuggestWidget.selectedBackground": `${accent}24`,
    "editorGutter.background": theme.colors?.["editor.background"],
    "editorError.foreground": dark ? "#f67576" : "#d53538",
    "editorWarning.foreground": dark ? "#fa994c" : "#bd5800",
    "editorLink.activeForeground": accent,
    "editorOverviewRuler.border": border,
    "scrollbarSlider.background": border,
    "scrollbarSlider.hoverBackground": dark ? "#666666" : "#b5b5b5",
    "scrollbarSlider.activeBackground": dark ? "#999999" : "#888888",
  };
  return {
    name: "agentteams",
    base: dark ? "vs-dark" : "vs",
    rules: rulesForTheme(theme),
    colors,
  };
}
