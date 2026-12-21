/**
 * TextMate grammar + oniguruma。
 *
 * 这里只负责产生更细的 TextMate scope；最终颜色统一由应用主题映射。
 * 只接管有 grammar 的语言，其余语言继续走 Monaco 内置 tokenizer。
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

