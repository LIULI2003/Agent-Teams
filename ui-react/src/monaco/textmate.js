/**
 * VS Code 语法高亮：TextMate grammar + oniguruma。
 *
 * 和原来的 Monaco 内置 tokenizer 不同，这里的 token 是 TextMate scope
 * （例如 entity.name.tag.xml、keyword.control.import.ts），所以 VS Code
 * Light+ / Dark+ 的 tokenColors 可以按 scope 精确匹配。
 *
 * 只接管有 grammar 的语言；其余语言继续走 Monaco 内置 tokenizer。
 */
import * as monaco from "monaco-editor/editor/editor.main";
import { loadWASM } from "onigasm";
import { Registry, INITIAL } from "monaco-textmate";
import onigWasm from "onigasm/lib/onigasm.wasm?url";
import typescriptGrammar from "@shikijs/langs/typescript";
import javascriptGrammar from "@shikijs/langs/javascript";
import javaGrammar from "@shikijs/langs/java";
import jsonGrammar from "@shikijs/langs/json";
import xmlGrammar from "@shikijs/langs/xml";
import lightPlus from "@shikijs/themes/light-plus";
import darkPlus from "@shikijs/themes/dark-plus";

const pick = (mod, scope) => {
  const list = Array.isArray(mod) ? mod : [mod];
  return list.find((g) => g?.scopeName === scope) || list[0];
};

const GRAMMAR_BY_LANG = new Map([
  ["typescript", { scope: "source.ts", grammar: pick(typescriptGrammar, "source.ts") }],
  ["javascript", { scope: "source.js", grammar: pick(javascriptGrammar, "source.js") }],
  ["java", { scope: "source.java", grammar: pick(javaGrammar, "source.java") }],
  ["json", { scope: "source.json", grammar: pick(jsonGrammar, "source.json") }],
  ["xml", { scope: "text.xml", grammar: pick(xmlGrammar, "text.xml") }],
]);

let bootPromise = null;
let wired = false;

function stripHash(hex) {
  return String(hex || "").replace(/^#/, "").slice(0, 8);
}

function settingsToRule(scope, settings) {
  const rule = { token: scope };
  if (settings?.foreground) rule.foreground = stripHash(settings.foreground);
  if (settings?.fontStyle) rule.fontStyle = settings.fontStyle;
  return rule;
}

/** Monaco 的 token 主题按 token type 匹配；给每个 scope 补齐点号前缀。 */
function scopeVariants(scope) {
  const parts = String(scope || "").split(".").filter(Boolean);
  const out = [];
  // 不要生成单段 scope（如 entity），否则会把更具体的 tag/attribute 颜色盖掉。
  for (let i = 2; i <= parts.length; i += 1) out.push(parts.slice(0, i).join("."));
  return out;
}

/** 把 Shiki / VS Code 的 tokenColors 转成 Monaco theme.rules。 */
export function vscodeThemeRules(theme) {
  const rules = [];
  for (const item of theme?.tokenColors || []) {
    const raw = Array.isArray(item.scope) ? item.scope : [item.scope];
    for (const part of raw) {
      for (const scope of String(part || "").split(",")) {
        const s = scope.trim();
        if (!s) continue;
        for (const variant of scopeVariants(s)) {
          rules.push(settingsToRule(variant, item.settings));
        }
      }
    }
  }
  // XML grammar 会把 scope 写得更细：entity.other.attribute-name.localname.xml。
  // Monaco 只按 token 名精确匹配，所以给常用 XML 后缀补一层别名。
  const byToken = new Map(rules.map((r) => [r.token, r]));
  const attrBase = byToken.get("entity.other.attribute-name");
  const tagBase = byToken.get("entity.name.tag");
  if (attrBase) rules.push({ ...attrBase, token: "attribute.name" });
  if (tagBase) rules.push({ ...tagBase, token: "tag" });
  for (const base of ["entity.name.tag", "entity.other.attribute-name", "punctuation.definition.tag"]) {
    const rule = byToken.get(base);
    if (!rule) continue;
    for (const suffix of [".localname.xml", ".namespace.xml", ".xml", ".localname", ".namespace"]) {
      rules.push({ ...rule, token: `${base}${suffix}` });
    }
  }
  // 越具体的 scope 越靠后，避免 entity.other 这种前缀盖掉 entity.other.attribute-name。
  rules.sort((a, b) => a.token.split(".").length - b.token.split(".").length);
  return rules;
}

/** 启动 oniguruma + 注册 TextMate provider。只执行一次。 */
export function ensureTextMate() {
  if (!bootPromise) {
    bootPromise = (async () => {
      await loadWASM(onigWasm);
      const registry = new Registry({
        getGrammarDefinition: async (scopeName) => {
          for (const item of GRAMMAR_BY_LANG.values()) {
            if (item.scope === scopeName) {
              return { format: "json", content: JSON.stringify(item.grammar) };
            }
          }
          return null;
        },
      });
      // 不用 monaco-editor-textmate 的默认映射：它只取最后一个 scope，
      // XML 的 .localname.xml / 语言的 .ts 后缀会让 VS Code 主题精确规则匹配不上。
      // 这里把 scope 收窄到主题里真实存在的基名，再交给 Monaco 主题匹配。
      for (const [lang, item] of GRAMMAR_BY_LANG) {
        const grammar = await registry.loadGrammar(item.scope);
        monaco.languages.setTokensProvider(lang, {
          getInitialState: () => INITIAL,
          tokenize: (line, state) => {
            const r = grammar.tokenizeLine(line, state);
            return {
              endState: r.ruleStack,
              tokens: r.tokens.map((t) => ({
                ...t,
                scopes: normalizeScope(t.scopes[t.scopes.length - 1]),
              })),
            };
          },
        });
      }
      // 已打开的 model 可能在建 editor 时用的是内置 tokenizer；强制按当前 provider 重算。
      for (const model of monaco.editor.getModels()) {
        if (!GRAMMAR_BY_LANG.has(model.getLanguageId())) continue;
        try {
          const tokenization = model.tokenization;
          tokenization?.resetTokenization?.();
          tokenization?.forceTokenization?.(model.getLineCount());
        } catch {
          /* ignore */
        }
      }
      wired = true;
      return registry;
    })().catch((e) => {
      bootPromise = null;
      throw e;
    });
  }
  return bootPromise;
}

/** 去掉 TextMate scope 的语言/XML 子级后缀，留下 VS Code 主题里的基名。 */
function normalizeScope(scope) {
  let s = String(scope || "");
  s = s.replace(/\.(localname|namespace)(?=\.|$)/g, "");
  s = s.replace(/\.(ts|tsx|js|jsx|java|json|xml)$/g, "");
  if (s.startsWith("entity.other.attribute-name")) return "attribute.name";
  if (s.startsWith("entity.name.tag")) return "tag";
  return s;
}

export function isTextMateWired() {
  return wired;
}

/** 当前亮/暗主题对应的 VS Code 主题对象（Shiki 数据即 VS Code 主题 JSON）。 */
export function vscodeTheme(dark) {
  return dark ? darkPlus : lightPlus;
}
