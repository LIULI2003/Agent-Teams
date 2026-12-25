import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { FileGlyph } from "./file-tree.jsx";
import { fileMeta } from "../lib/tools.js";
import { fuzzyMatch, markHits } from "../lib/fuzzy.js";

/**
 * Search Everywhere / 命令面板（2026-12-22）
 *
 * 对标 IntelliJ IDEA 的 "Search Everywhere"：一个框，敲字就能找文件、找符号、跑命令。
 *
 * 数据来自后端的 `ideIndex`（一次拿全工作区的文件 + 符号快照，见 backend-ts/rpc/ide.ts），
 * 模糊匹配全在前端做 —— 所以打字时不会每敲一下就往返一次后端。
 * 索引默认有 30 秒缓存（后端那边），这里也缓存一份，避免反复开面板都去要。
 */

const INDEX_TTL = 30_000;

/** 模块级缓存：面板关掉再开不用重新拉索引。 */
let indexCache = { root: "", at: 0, files: [], symbols: [] };
let indexPending = null;

const KIND_LABEL = {
  function: "函数",
  method: "方法",
  class: "类",
  interface: "接口",
  enum: "枚举",
  struct: "结构体",
  type: "类型",
  variable: "变量",
  constant: "常量",
};

const KIND_ICON = {
  function: "ƒ",
  method: "ƒ",
  class: "C",
  interface: "I",
  enum: "E",
  struct: "S",
  type: "T",
  variable: "v",
  constant: "c",
};

export function SearchEverywhere({
  open = false,
  root = "",
  tabs = [],
  commands = [],
  onClose,
  onOpenFile,
  onCommand,
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [index, setIndex] = useState({ files: [], symbols: [] });
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const inputRef = useRef(null);
  const listRef = useRef(null);

  const loadIndex = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && indexCache.root === root && now - indexCache.at < INDEX_TTL) {
      setIndex({ files: indexCache.files, symbols: indexCache.symbols });
      return;
    }
    if (indexPending) {
      const p = await indexPending;
      setIndex({ files: p.files, symbols: p.symbols });
      return;
    }
    setLoading(true);
    setErr("");
    const task = (async () => {
      const r = await ask("ideIndex", { root }, 30000);
      const d = r?.data;
      if (!d?.ok) throw new Error(d?.error || r?.error || "取索引失败");
      const snap = { files: d.files || [], symbols: d.symbols || [] };
      indexCache = { root, at: Date.now(), ...snap };
      return snap;
    })();
    indexPending = task;
    try {
      const snap = await task;
      setIndex(snap);
    } catch (e) {
      setErr(String(e?.message || e));
    } finally {
      indexPending = null;
      setLoading(false);
    }
  }, [root]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCursor(0);
    void loadIndex();
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [open, loadIndex]);

  // 结果分组：命令 → 文件 → 符号
  const groups = useMemo(() => {
    const q = query.trim();
    const out = [];

    const cmdHits = commands
      .map((c) => ({ c, m: fuzzyMatch(q, `${c.title} ${c.id || ""}`) }))
      .filter((x) => x.m)
      .sort((a, b) => b.m.score - a.m.score)
      .slice(0, 6)
      .map((x) => ({
        kind: "command",
        key: `cmd:${x.c.id}`,
        title: x.c.title,
        hint: x.c.hint || "",
        icon: x.c.icon || "⌘",
        score: x.m.score + 40,
        run: () => onCommand?.(x.c),
      }));

    const openPaths = new Set(tabs.map((t) => t.path));
    const fileHits = index.files
      .map((f) => {
        const byName = fuzzyMatch(q, f.name);
        const byPath = fuzzyMatch(q, f.path);
        if (!byName && !byPath) return null;
        // 文件名命中比整条路径命中更值钱
        const score = (byName ? byName.score * 2 : 0) + (byPath ? byPath.score : 0);
        return { f, score, positions: byName ? byName.positions : byPath?.positions || [] };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .slice(0, 40)
      .map((x) => ({
        kind: "file",
        key: `file:${x.f.path}`,
        title: x.f.name,
        sub: x.f.dir,
        path: x.f.path,
        positions: x.positions,
        score: x.score,
        opened: openPaths.has(x.f.path),
        run: () => onOpenFile?.(x.f.path),
      }));

    const symHits = index.symbols
      .map((s) => {
        const m = fuzzyMatch(q, s.name);
        if (!m) return null;
        return { s, m };
      })
      .filter(Boolean)
      .sort((a, b) => b.m.score - a.m.score)
      .slice(0, 40)
      .map((x) => ({
        kind: "symbol",
        key: `sym:${x.s.path}:${x.s.line}:${x.s.name}`,
        title: x.s.name,
        sub: `${x.s.container ? x.s.container + " · " : ""}${x.s.path}:${x.s.line}`,
        symbol: x.s,
        positions: x.m.positions,
        score: x.m.score,
        run: () => onOpenFile?.(x.s.path, x.s.line),
      }));

    if (cmdHits.length) out.push({ title: "命令", items: cmdHits });
    if (fileHits.length) out.push({ title: "文件", items: fileHits });
    if (symHits.length) out.push({ title: "符号", items: symHits });
    return out;
  }, [query, index, commands, tabs, onCommand, onOpenFile]);

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose?.();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setCursor((c) => (flat.length ? (c + 1) % flat.length : 0));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setCursor((c) => (flat.length ? (c - 1 + flat.length) % flat.length : 0));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const hit = flat[cursor];
        if (hit) {
          hit.run();
          onClose?.();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, flat, cursor, onClose]);

  // 选中项滚进视野
  useEffect(() => {
    const el = listRef.current?.querySelector(".se-row.on");
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [cursor, groups]);

  if (!open) return null;

  let running = -1;
  const rendered = groups.map((g) => (
    <div className="se-group" key={g.title}>
      <div className="se-group-title">{g.title}</div>
      {g.items.map((item) => {
        running += 1;
        const on = running === cursor;
        const meta = item.kind === "file" ? fileMeta(item.title) : null;
        const parts = markHits(item.title, item.positions);
        return (
          <button
            key={item.key}
            className={"se-row" + (on ? " on" : "")}
            onMouseEnter={() => setCursor(running)}
            onClick={() => {
              item.run();
              onClose?.();
            }}
            title={item.sub || item.title}
          >
            <span className="se-icon" style={meta ? { color: meta.color } : undefined}>
              {item.kind === "file" ? (
                <FileGlyph kind={meta.kind} color={meta.color} size={15} />
              ) : item.kind === "symbol" ? (
                <span className="se-kind">{KIND_ICON[item.symbol?.kind] || "◇"}</span>
              ) : (
                <span className="se-kind">{item.icon}</span>
              )}
            </span>
            <span className="se-title">
              {parts.map((p, i) => (
                <b key={i} className={p.hit ? "hit" : undefined}>
                  {p.ch}
                </b>
              ))}
            </span>
            {item.kind === "symbol" && item.symbol?.kind ? (
              <span className="se-badge">{KIND_LABEL[item.symbol.kind] || item.symbol.kind}</span>
            ) : null}
            {item.kind === "file" && item.opened ? <span className="se-badge">已打开</span> : null}
            <span className="se-sub">{item.sub || ""}</span>
          </button>
        );
      })}
    </div>
  ));

  return (
    <div className="se-overlay" onMouseDown={() => onClose?.()}>
      <div className="se-panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="se-input-row">
          <span className="se-input-icon" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <circle cx="6.8" cy="6.8" r="4.1" />
              <path d="m9.8 9.8 3.2 3.2" />
            </svg>
          </span>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文件、符号，或输入命令…"
            spellCheck={false}
          />
          {loading ? <span className="se-loading">索引中…</span> : null}
        </div>
        {err ? <div className="se-err">{err}</div> : null}
        {!loading && !err && !flat.length ? (
          <div className="se-empty">没有匹配的结果</div>
        ) : null}
        <div className="se-list" ref={listRef}>
          {rendered}
        </div>
        <div className="se-foot">
          <span>↑↓ 选择</span>
          <span>Enter 打开</span>
          <span>Esc 关闭</span>
          <span className="se-foot-hint">Ctrl+Shift+P 随时唤起</span>
        </div>
      </div>
    </div>
  );
}

export default SearchEverywhere;
