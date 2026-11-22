import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ask } from "./bridge.js";

// 文件和代码面板 v2（2026-11-21）：
//   树形目录（懒加载折叠）+ 进出子目录面包屑 + 内容搜索 + 右键菜单 + 定时刷新。
//   数据仍全部来自后端 `tool` 通道（list_dir / read_file / write_file / grep_workspace / git_diff）。
export default function FilePanel({ onClose }) {
  const [root, setRoot] = useState("");
  const [msg, setMsg] = useState("");
  // 每个目录的孩子（懒加载缓存）：绝对路径 -> { dirs: string[], files: string[] }
  const [kids, setKids] = useState({});
  const [open, setOpen] = useState({}); // 展开的目录集合
  const [file, setFile] = useState(""); // 当前打开文件（绝对路径）
  const [text, setText] = useState("");
  const [git, setGit] = useState("");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState([]);
  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState(null); // { x, y, path, name, isDir }
  const [autoRefresh, setAutoRefresh] = useState(true);

  const run = async (name, input, useRoot) =>
    (await ask("tool", { name, root: useRoot ?? root, input }))?.data || {};

  const listChildren = useCallback(
    async (dirPath) => {
      const r = await run("list_dir", { path: dirPath });
      const lines = String(r.text || "")
        .split("\n")
        .map((x) => x.trim())
        .filter((x) => x && x !== ".");
      const dirs = [];
      const files = [];
      for (const n of lines) {
        if (n.endsWith("/")) dirs.push(n.slice(0, -1));
        else files.push(n);
      }
      return { dirs, files };
    },
    [root],
  );

  const join = (a, b) => (a && a !== "." ? `${a.replace(/[\\/]$/, "")}/${b}` : b);

  const loadRoot = useCallback(async (dirPath) => {
    try {
      const c = await listChildren(dirPath || ".");
      setKids((m) => ({ ...m, [dirPath || "."]: c }));
      return c;
    } catch (e) {
      setMsg(String(e?.message || e));
      return { dirs: [], files: [] };
    }
  }, [listChildren]);

  useEffect(() => {
    (async () => {
      const w = (await ask("workspace"))?.data || {};
      setRoot(w.path || "");
      if (!w.path) {
        setMsg("当前会话没绑工作区，请在上面输入目录");
        return;
      }
      if (!w.exists) {
        setMsg("工作区目录不存在：" + w.path);
        return;
      }
      const c = await loadRoot(".");
      setMsg(`${c.files.length + c.dirs.length} 项`);
    })();
  }, []);

  // 定时刷新：外部改动 5 秒内反映到树里（可关）
  useEffect(() => {
    if (!autoRefresh || !root) return undefined;
    const t = setInterval(() => {
      for (const k of Object.keys(open)) {
        void listChildren(k).then((c) => setKids((m) => ({ ...m, [k]: c })));
      }
      void listChildren(".").then((c) => setKids((m) => ({ ...m, ".": c })));
    }, 5000);
    return () => clearInterval(t);
  }, [autoRefresh, root, open, listChildren]);

  const toggleDir = async (path) => {
    const key = path || ".";
    const isOpen = open[key];
    setOpen((m) => ({ ...m, [key]: !isOpen }));
    if (!kids[key]) await loadRoot(key);
  };

  const openFile = async (path) => {
    const r = await run("read_file", { path });
    setFile(path);
    setText(r.text || "");
    setMsg(String(r.text || "").startsWith("Error") ? r.text : "");
  };

  const save = async () => {
    const r = await run("write_file", { path: file, content: text });
    setMsg(String(r.text || "").startsWith("Error") ? r.text : "已保存 " + file);
  };

  const doSearch = async () => {
    const pattern = q.trim();
    if (!pattern) return;
    setSearching(true);
    setHits([]);
    const r = await run("grep_workspace", { pattern });
    const lines = String(r.text || "")
      .split("\n")
      .map((x) => x.trim())
      .filter((x) => x && !x.startsWith("Error"));
    setHits(lines.slice(0, 200));
    setSearching(false);
    setMsg(lines.length ? `${lines.length} 处匹配` : "没有匹配");
  };

  const relOf = (p) => (p.startsWith(root) ? p.slice(root.length).replace(/^[/\\]/, "") : p);

  // 递归树节点
  const renderNode = (path, name, isDir, depth) => {
    const key = path || ".";
    const ch = kids[key];
    const expanded = open[key];
    return (
      <div key={path || name} className="fp-tree-node">
        <div
          className={"fp-tree-row" + (file === path ? " on" : "")}
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={() => (isDir ? toggleDir(path) : openFile(path))}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ x: e.clientX, y: e.clientY, path, name, isDir });
          }}
        >
          <span className="fp-tw">{isDir ? (expanded ? "▾" : "▸") : ""}</span>
          <span className="fp-ic">{isDir ? "📁" : "·"}</span>
          <span className="fp-name">{name}</span>
        </div>
        {isDir && expanded && ch
          ? [
              ...ch.dirs.map((d) => renderNode(join(path, d), d, true, depth + 1)),
              ...ch.files.map((f) => renderNode(join(path, f), f, false, depth + 1)),
            ]
          : null}
      </div>
    );
  };

  const rootKids = kids["."] || { dirs: [], files: [] };

  return (
    <div className="sheet fp-sheet" onClick={() => setMenu(null)}>
      <div className="sheet-head">
        <span className="sheet-title">文件和代码</span>
        <button className="send ghost tiny" onClick={() => setAutoRefresh((v) => !v)} title="外部改动自动刷新">
          {autoRefresh ? "自动刷新 ✓" : "手动刷新"}
        </button>
        <button className="send ghost tiny" onClick={onClose}>✕</button>
      </div>

      <div className="fp-dir">
        <input
          value={root}
          onChange={(e) => setRoot(e.target.value)}
          placeholder="目录（留空用当前会话工作区）"
          title="工作区根目录"
        />
        <button className="send tiny" onClick={() => loadRoot(".")}>列出</button>
        <button className="send ghost tiny" onClick={async () => setGit((await run("git_diff", {})).text || "")}>
          Git diff
        </button>
      </div>

      {/* 内容搜索 */}
      <div className="fp-search">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜内容（全工作区，跳过 node_modules/.git）"
          onKeyDown={(e) => e.key === "Enter" && doSearch()}
        />
        <button className="send tiny" onClick={doSearch} disabled={searching}>
          {searching ? "搜…" : "搜索"}
        </button>
      </div>

      <div className="fp-body">
        <div className="fp-list">
          {hits.length ? (
            <>
              <div className="fp-hits-head">搜索结果（{hits.length}）</div>
              {hits.map((p) => (
                <button key={p} className="fp-hit" onClick={() => openFile(p)} title={p}>
                  {relOf(p)}
                </button>
              ))}
            </>
          ) : (
            <>
              {rootKids.dirs.map((d) => renderNode(d, d, true, 0))}
              {rootKids.files.map((f) => renderNode(f, f, false, 0))}
              {!rootKids.dirs.length && !rootKids.files.length && <p className="hint">{msg || "（空）"}</p>}
            </>
          )}
        </div>

        <div className="fp-main">
          <div className="fp-file">{file ? relOf(file) : "未选择文件"}</div>
          <textarea className="fp-code" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
          <div className="row">
            <button className="send tiny" onClick={save} disabled={!file}>保存</button>
            <span className="hint" style={{ flex: 1 }}>{msg}</span>
          </div>
          {git ? <pre className="fp-git">{git}</pre> : null}
        </div>
      </div>

      {menu ? (
        <div className="fp-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          <button onClick={() => { navigator.clipboard?.writeText(menu.path || menu.name); setMenu(null); }}>复制路径</button>
          <button onClick={() => { navigator.clipboard?.writeText(menu.name); setMenu(null); }}>复制文件名</button>
          {menu.isDir ? (
            <button onClick={() => { toggleDir(menu.path); setMenu(null); }}>展开/收起</button>
          ) : (
            <button onClick={() => { openFile(menu.path); setMenu(null); }}>打开</button>
          )}
        </div>
      ) : null}
    </div>
  );
}
