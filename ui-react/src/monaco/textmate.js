/**
 * TextMate grammar + oniguruma。
 *
 * 这里只负责产生更细的 TextMate scope；最终颜色统一由应用主题映射。
 * 只接管有 grammar 的语言，其余语言继续走 Monaco 内置 tokenizer。
 *
 * ★ 2026-12-22：语法从 5 种扩到 33 种。
 *   以前只注册了 typescript / javascript / java / json / xml，
 *   而 languages.js 声明了 60+ 种语言 —— python / rust / go / cpp / csharp /
 *   php / ruby / swift / yaml / css / html / markdown / sql / shell … 全部
 *   退回 Monaco 内置 tokenizer，出来的颜色只有「关键字一种色 + 其余一种色」，
 *   这就是「代码颜色看着很简陋」的根因。
 *   @shikijs/langs 本来就是依赖（高亮用的），直接拿它的 grammar 喂 TextMate。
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
import pythonGrammar from "@shikijs/langs/python";
import rustGrammar from "@shikijs/langs/rust";
import goGrammar from "@shikijs/langs/go";
import cppGrammar from "@shikijs/langs/cpp";
import csharpGrammar from "@shikijs/langs/csharp";
import phpGrammar from "@shikijs/langs/php";
import rubyGrammar from "@shikijs/langs/ruby";
import swiftGrammar from "@shikijs/langs/swift";
import kotlinGrammar from "@shikijs/langs/kotlin";
import dartGrammar from "@shikijs/langs/dart";
import luaGrammar from "@shikijs/langs/lua";
import scalaGrammar from "@shikijs/langs/scala";
import powershellGrammar from "@shikijs/langs/powershell";
import batGrammar from "@shikijs/langs/bat";
import shellGrammar from "@shikijs/langs/shell";
import markdownGrammar from "@shikijs/langs/markdown";
import yamlGrammar from "@shikijs/langs/yaml";
import cssGrammar from "@shikijs/langs/css";
import scssGrammar from "@shikijs/langs/scss";
import lessGrammar from "@shikijs/langs/less";
import htmlGrammar from "@shikijs/langs/html";
import sqlGrammar from "@shikijs/langs/sql";
import graphqlGrammar from "@shikijs/langs/graphql";
import protobufGrammar from "@shikijs/langs/protobuf";
import dockerfileGrammar from "@shikijs/langs/dockerfile";
import iniGrammar from "@shikijs/langs/ini";
import vueGrammar from "@shikijs/langs/vue";
import svelteGrammar from "@shikijs/langs/svelte";
import { TEXTMATE_SCOPES } from "./textmate-langs.js";

const pick = (mod, scope) => {
  const list = Array.isArray(mod) ? mod : [mod];
  return list.find((g) => g?.scopeName === scope) || list[0];
};

/**
 * Monaco languageId → TextMate 语法。
 * scope 来自 textmate-langs.js（那里有 shiki 真实 scopeName 的对照表）。
 */
const GRAMMAR_MODULES = new Map([
  ["typescript", typescriptGrammar],
  ["javascript", javascriptGrammar],
  ["java", javaGrammar],
  ["json", jsonGrammar],
  ["xml", xmlGrammar],
  ["python", pythonGrammar],
  ["rust", rustGrammar],
  ["go", goGrammar],
  ["cpp", cppGrammar],
  ["csharp", csharpGrammar],
  ["php", phpGrammar],
  ["ruby", rubyGrammar],
  ["swift", swiftGrammar],
  ["kotlin", kotlinGrammar],
  ["dart", dartGrammar],
  ["lua", luaGrammar],
  ["scala", scalaGrammar],
  ["powershell", powershellGrammar],
  ["bat", batGrammar],
  ["shell", shellGrammar],
  ["markdown", markdownGrammar],
  ["yaml", yamlGrammar],
  ["css", cssGrammar],
  ["scss", scssGrammar],
  ["less", lessGrammar],
  ["html", htmlGrammar],
  ["sql", sqlGrammar],
  ["graphql", graphqlGrammar],
  ["protobuf", protobufGrammar],
  ["dockerfile", dockerfileGrammar],
  ["ini", iniGrammar],
  ["vue", vueGrammar],
  ["svelte", svelteGrammar],
]);

const GRAMMAR_BY_LANG = new Map(
  [...GRAMMAR_MODULES.entries()].map(([lang, mod]) => {
    const scope = TEXTMATE_SCOPES[lang] || "";
    return [lang, { scope, grammar: pick(mod, scope) }];
  }),
);

let bootPromise = null;
let wired = false;

/** 启动 oniguruma + 注册 TextMate provider。只执行一次。 */
export function ensureTextMate() {
  if (!bootPromise) {
    bootPromise = (async () => {
      await loadWASM(onigWasm);
      // scopeName → grammar 内容。TextMate 的 registry 按 scopeName 找定义，
      // 所以这里把所有语言的 scope 都登记进去（一个 scope 对一份内容）。
      const byScope = new Map();
      for (const item of GRAMMAR_BY_LANG.values()) {
        if (item?.grammar?.scopeName) byScope.set(item.grammar.scopeName, item.grammar);
      }
      const registry = new Registry({
        getGrammarDefinition: async (scopeName) => {
          const grammar = byScope.get(scopeName);
          if (!grammar) return null;
          return { format: "json", content: JSON.stringify(grammar) };
        },
      });
      // 不用 monaco-editor-textmate 的默认映射：它只取最后一个 scope，
      // XML 的 .localname.xml / 语言的 .ts 后缀会让 VS Code 主题精确规则匹配不上。
      // 这里把 scope 收窄到主题里真实存在的基名，再交给 Monaco 主题匹配。
      for (const [lang, item] of GRAMMAR_BY_LANG) {
        let grammar = null;
        try {
          grammar = await registry.loadGrammar(item.scope);
        } catch {
          // 某个语法加载失败不能连累其它语言
          continue;
        }
        if (!grammar) continue;
        ensureLanguageRegistered(lang);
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

/**
 * Monaco 没内置的语言（vue / svelte）要先注册再挂 tokenizer，
 * 否则 createModel 传这个 languageId 时没有任何高亮（会退回纯文本）。
 */
function ensureLanguageRegistered(lang) {
  try {
    const known = monaco.languages.getLanguages().some((l) => l.id === lang);
    if (!known) monaco.languages.register({ id: lang });
  } catch {
    /* 注册失败也不该连累其它语言 */
  }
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
