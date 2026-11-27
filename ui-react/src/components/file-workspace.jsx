import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { FileGlyph, FpIcon } from "./file-tree.jsx";
import { CodePane } from "./code-pane.jsx";
import { isMonacoEligible } from "../monaco/languages.js";
import { fileMeta } from "../lib/tools.js";
import { buildPathTree, parseGitStatus, parseUnifiedDiff, statusLabel } from "../lib/fileWorkspace.js";

// Monaco 体积大，按需加载：只有第一次打开可编辑文本时才拉 chunk。
const MonacoPane = lazy(() => import("./monaco-pane.jsx"));

const MODES = [
  ["worktree", "未暂存"],
  ["head", "全部未提交"],
  ["staged", "已暂存"],
];

const normPath = (p) => String(p || "").replace(/\\/g, "/");

function Twisty({ open }) {
  return (
    <span className="fws-twisty" aria-hidden="true">
      <svg viewBox="0 0 12 12" width="12" height="12">
        <path d={open ? "M3 4.5 6 7.5 9 4.5" : "M4.5 3 7.5 6 4.5 9"} />
      </svg>
    </span>
  );
}

function ChangedTree({ nodes, depth = 0, collapsed, onToggle, onOpen, changed, active = "" }) {
  return (nodes || []).map((node) => {
    const isOpen = !collapsed.has(node.path);
    const meta = fileMeta(node.name);
    const on = Boolean(active) && normPath(node.path) === normPath(active);
    return (
      <div key={node.path}>
        <button
          className={"fws-tree-row" + (node.dir ? " dir" : "") + (on ? " on" : "") + (changed.get(node.path) ? " changed" : "")}
          style={{ "--depth": depth }}
          onClick={() => (node.dir ? onToggle(node.path) : onOpen(node.path))}
          title={node.path}
        >
          {node.dir ? <Twisty open={isOpen} /> : <span className="fws-twisty" aria-hidden="true" />}
          {node.dir ? (
            <FileGlyph kind="folder" size={15} color="#8a93a3" isOpenFolder={isOpen} />
          ) : (
            <FileGlyph kind={meta.kind} color={meta.color} size={15} />
          )}
          <span className="fws-tree-name">{node.name}</span>
          {!node.dir && node.status ? (
            <span className={"fws-status " + node.status}>{statusLabel(node.status)}</span>
          ) : null}
          {!node.dir ? <span className="fws-tree-plus">＋</span> : null}
        </button>
        {node.dir && isOpen ? (
          <ChangedTree
            nodes={node.children || []}
            depth={depth + 1}
            collapsed={collapsed}
            onToggle={onToggle}
            onOpen={onOpen}
            changed={changed}
            active={active}
          />
        ) : null}
      </div>
    );
  });
}

function AllFilesTree({ path, tree, open, toggle, onOpen, depth = 0, active = "" }) {
  const entries = tree[path] || [];
  return entries.map((entry) => {
    const meta = fileMeta(entry.name);
    const isOpen = !!open[entry.path];
    const on = Boolean(active) && normPath(entry.path) === normPath(active);
    return (
      <div key={entry.path}>
        <button
          className={"fws-tree-row" + (entry.dir ? " dir" : "") + (on ? " on" : "")}
          style={{ "--depth": depth }}
          onClick={() => (entry.dir ? toggle(entry.path) : onOpen(entry.path))}
          title={entry.path}
        >
          {entry.dir ? <Twisty open={isOpen} /> : <span className="fws-twisty" aria-hidden="true" />}
          {entry.dir ? (
            <FileGlyph kind="folder" size={15} color="#8a93a3" isOpenFolder={isOpen} />
          ) : (
            <FileGlyph kind={meta.kind} color={meta.color} size={15} />
          )}
          <span className="fws-tree-name">{entry.name}</span>
          {!entry.dir ? <span className="fws-tree-plus">＋</span> : null}
        </button>
        {entry.dir && isOpen ? (
          <AllFilesTree
            path={entry.path}
            tree={tree}
            open={open}
            toggle={toggle}
            onOpen={onOpen}
            depth={depth + 1}
            active={active}
          />
        ) : null}
      </div>
    );
  });
}

function BlankState({ icon, title, hint, actions = [] }) {
  return (
    <div className="fws-blank">
      <span className="fws-blank-icon" aria-hidden="true">{icon}</span>
      <b>{title}</b>
      {hint ? <p>{hint}</p> : null}
      {actions.length ? (
        <div className="fws-blank-actions">
          {actions.map((action) => (
            <button
              key={action.label}
              className={action.primary ? "primary" : ""}
              onClick={action.onClick}
            >
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

const BLANK_FILE_ICON = (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 3h8l4 4v14H6z" />
    <path d="M14 3v4h4" />
  </svg>
);

const BLANK_DIFF_ICON = (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3.5" y="4" width="17" height="16" rx="3" />
    <path d="M8 9.5h8M8 14.5h5" />
  </svg>
);

function DiffView({ text, loading, error, fileName, onShowFile, onFocusFiles }) {
  const lines = useMemo(() => parseUnifiedDiff(text), [text]);
  const tooMany = lines.length > 9000;
  const shown = tooMany ? lines.slice(0, 9000) : lines;
  if (loading) {
    return <BlankState icon={BLANK_DIFF_ICON} title="正在读取差异…" hint={fileName ? `正在对比「${fileName}」` : ""} />;
  }
  if (error) {
    return <BlankState icon={BLANK_DIFF_ICON} title="无法显示差异" hint={error} />;
  }
  if (!text.trim()) {
    return (
      <BlankState
        icon={BLANK_DIFF_ICON}
        title="没有可显示的差异"
        hint={fileName ? `「${fileName}」在当前对比范围内没有改动。` : "这个文件在当前对比范围内没有改动。"}
        actions={[
          { label: "查看文件", primary: true, onClick: onShowFile },
          { label: "浏览文件", onClick: onFocusFiles },
        ]}
      />
    );
  }
  return (
    <div className="fws-diff">
      {tooMany ? (
        <div className="fws-diff-note">本次对比内容过多，只显示前 9,000 行。</div>
      ) : null}
      <div className="fws-diff-lines">
        {shown.map((line, index) => (
          <div className={"fws-diff-line " + line.type} key={index}>
            <span className="fws-old">{line.oldNo}</span>
            <span className="fws-new">{line.newNo}</span>
            <span className="fws-sign">
              {line.type === "add" ? "+" : line.type === "del" ? "−" : ""}
            </span>
            <code>{line.text || " "}</code>
          </div>
        ))}
      </div>
    </div>
  );
}

export function FileWorkspace({
  root = "",
  rev = 0,
  tabs = [],
  file = null,
  sandbox = false,
  onOpenFile,
  onSelectFile,
  onCloseFile,
  onClose,
  onQuickAction,
  onOpenUrl,
}) {
  const [base, setBase] = useState(root);
  const [changes, setChanges] = useState([]);
  const [diff, setDiff] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState("");
  const [mode, setMode] = useState("worktree");
  const [view, setView] = useState("diff");
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState("");
  const [globHits, setGlobHits] = useState([]);
  const [tree, setTree] = useState({});
  const [open, setOpen] = useState({});
  const [collapsedChanges, setCollapsedChanges] = useState(new Set());
  const [changesOpen, setChangesOpen] = useState(true);
  const [allOpen, setAllOpen] = useState(true);
  const [dirtyPaths, setDirtyPaths] = useState(() => new Set());
  const [newTab, setNewTab] = useState(false);
  const [ntQuery, setNtQuery] = useState("");
  const [ntHits, setNtHits] = useState([]);
  const [ntBusy, setNtBusy] = useState(false);
  const filterRef = useRef(null);
  const autoOpenedRef = useRef("");
  const tabScrollRef = useRef(null);

  const markDirty = useCallback((path, dirty) => {
    setDirtyPaths((prev) => {
      const was = prev.has(path);
      if (dirty === was) return prev;
      const next = new Set(prev);
      if (dirty) next.add(path);
      else next.delete(path);
      return next;
    });
  }, []);

  // 页签关掉后清掉脏标记，避免同名路径重新打开时还挂着旧点。
  useEffect(() => {
    const open = new Set(tabs.map((t) => t.path));
    setDirtyPaths((prev) => {
      let changed = false;
      const next = new Set();
      for (const p of prev) {
        if (open.has(p)) next.add(p);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [tabs]);

  // 标签多到超出可视区后，当前标签可能刚打开就在滚动区外。
  useEffect(() => {
    const active = tabScrollRef.current?.querySelector(".fws-tab.on");
    if (active && typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [file?.path, newTab, tabs.length]);

  const tool = useCallback(
    async (name, input = {}) => (await ask("tool", { name, root: base || root, input }))?.data || {},
    [base, root],
  );

  const relOf = useCallback((path) => {
    const p = String(path || "").replace(/\\/g, "/");
    const r = String(base || root || "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (r && p.toLowerCase().startsWith(r.toLowerCase() + "/")) return p.slice(r.length + 1);
    return p.replace(/^\.\//, "");
  }, [base, root]);

  const loadDir = useCallback(async (dirPath) => {
    const r = await ask("files", { path: dirPath, root: base || root || undefined });
    const d = r?.data;
    if (!d) return [];
    setTree((prev) => ({ ...prev, [d.path]: d.entries || [] }));
    return d.entries || [];
  }, [base, root]);

  const refresh = useCallback(async () => {
    if (!base && !root) return;
    const [st, rootEntries] = await Promise.all([
      tool("git_status", {}),
      ask("files", { path: base || root, root: base || root || undefined }),
    ]);
    setChanges(parseGitStatus(st.text));
    const d = rootEntries?.data;
    if (d?.path) {
      setBase(d.path);
      setTree((prev) => ({ ...prev, [d.path]: d.entries || [] }));
    }
  }, [base, root, tool]);

  useEffect(() => {
    let alive = true;
    (async () => {
      let start = root;
      if (!start) start = String((await ask("workspace"))?.data?.path || "");
      if (!alive || !start) return;
      setBase(start);
      await Promise.all([
        ask("files", { path: start, root: start }).then((r) => {
          if (!alive || !r?.data?.path) return;
          setTree((prev) => ({ ...prev, [r.data.path]: r.data.entries || [] }));
        }),
        ask("tool", { name: "git_status", root: start, input: {} }).then((r) => {
          if (alive) setChanges(parseGitStatus(r?.data?.text));
        }),
      ]);
    })().catch((e) => setDiffError(String(e?.message || e)));
    return () => { alive = false; };
  }, [root]);

  useEffect(() => {
    if (!base) return undefined;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 4000);
    return () => clearInterval(t);
  }, [base, refresh]);

  useEffect(() => {
    if (!rev || !base) return;
    void refresh();
  }, [rev, base, refresh]);

  const relFile = file?.path ? relOf(file.path) : "";
  const changedMap = useMemo(() => new Map(changes.map((x) => [x.path, x])), [changes]);
  const changedTree = useMemo(() => buildPathTree(changes), [changes]);
  const activeChanged = Boolean(relFile && changedMap.has(relFile));
  const diffPath = relFile || changes[0]?.path || "";

  const openNewTab = useCallback(() => {
    setNewTab(true);
    setNtQuery("");
    setNtHits([]);
  }, []);

  const runNewTabSearch = useCallback(async (e) => {
    e?.preventDefault?.();
    const q = ntQuery.trim();
    if (!q) return;
    if (/^https?:\/\//i.test(q)) {
      onOpenUrl?.(q);
      return;
    }
    setNtBusy(true);
    try {
      const r = await tool("glob_workspace", { pattern: q });
      setNtHits(
        String(r?.text || "")
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter((x) => x && !x.startsWith("Error"))
          .slice(0, 50),
      );
    } finally {
      setNtBusy(false);
    }
  }, [ntQuery, onOpenUrl, tool]);

  const quickAction = useCallback((kind) => {
    if (kind === "files") {
      setNewTab(false);
      setAllOpen(true);
      setTimeout(() => filterRef.current?.focus(), 0);
      return;
    }
    setNewTab(false);
    onQuickAction?.(kind);
  }, [onQuickAction]);

  const openPath = useCallback(async (path) => {
    if (!path) return;
    setNewTab(false);
    // Monaco 需要正文：显式放宽到 16MB（100k 行约 2–3MB）；>16MB 仍回退 CodePane。
    const r = await ask("readFile", { path, large: true });
    const text = r?.data?.text;
    if (typeof text !== "string") {
      setDiffError(String(r?.data?.error || r?.error || "无法读取文件"));
      return;
    }
    const abs = String(path).replace(/\\/g, "/");
    const full = /^[A-Za-z]:\//.test(abs) || abs.startsWith("/") ? abs : `${String(base || root).replace(/\\/g, "/").replace(/\/+$/, "")}/${abs}`;
    const next = {
      path: full,
      name: full.split("/").pop() || full,
      text,
      tooBig: Boolean(r?.data?.tooBig),
      line: 0,
    };
    onOpenFile?.(next);
    setView(changedMap.has(relOf(full)) ? "diff" : "file");
  }, [base, changedMap, onOpenFile, relOf, root]);

  useEffect(() => {
    if (file?.path || !changes.length) return;
    const first = changes[0].path;
    if (autoOpenedRef.current === first) return;
    autoOpenedRef.current = first;
    void openPath(first);
  }, [file?.path, changes, openPath]);

  useEffect(() => {
    if (view !== "diff" || !diffPath) {
      setDiff("");
      setDiffError("");
      return undefined;
    }
    let alive = true;
    setDiffLoading(true);
    setDiffError("");
    tool("git_diff", { mode, path: diffPath })
      .then((r) => {
        if (!alive) return;
        const text = String(r.text || "");
        if (text.startsWith("Error:")) setDiffError(text);
        else setDiff(text);
      })
      .catch((e) => alive && setDiffError(String(e?.message || e)))
      .finally(() => alive && setDiffLoading(false));
    return () => { alive = false; };
  }, [view, diffPath, mode, rev, tool]);

  useEffect(() => {
    const q = filter.trim();
    if (q.length < 2) {
      setGlobHits([]);
      return undefined;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      const r = await tool("glob_workspace", { pattern: q });
      if (!alive) return;
      setGlobHits(
        String(r.text || "")
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter((x) => x && !x.startsWith("Error"))
          .slice(0, 200),
      );
    }, 260);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [filter, tool]);

  const toggleAllDir = async (path) => {
    const willOpen = !open[path];
    setOpen((prev) => ({ ...prev, [path]: willOpen }));
    if (willOpen && !tree[path]) await loadDir(path);
  };

  const toggleChangedDir = (path) => {
    setCollapsedChanges((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const filteredChanges = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? changes.filter((x) => x.path.toLowerCase().includes(q)) : changes;
  }, [changes, filter]);

  const crumbs = useMemo(() => {
    const raw = relFile || "";
    return raw.split("/").filter(Boolean);
  }, [relFile]);

  const pathParts = useMemo(() => {
    const rootName = String(base || root || "").split(/[\\/]/).filter(Boolean).pop() || "工作区";
    return [rootName, ...crumbs];
  }, [base, root, crumbs]);

  return (
    <div className={"fws" + (expanded ? " expanded" : "") + (newTab ? " newtab" : "")}>
      <div className="fws-main">
      <header className="fws-tabs">
        <div className="fws-tab-scroll" ref={tabScrollRef}>
          {tabs.map((tab) => {
            const meta = fileMeta(tab.name);
            const changed = changedMap.has(relOf(tab.path));
            return (
              <button
                key={tab.path}
                className={"fws-tab" + (file?.path === tab.path ? " on" : "")}
                onClick={() => {
                  setNewTab(false);
                  onSelectFile?.(tab);
                  setView(changed ? "diff" : "file");
                }}
                title={tab.path}
              >
                <FileGlyph kind={meta.kind} color={meta.color} size={15} />
                <span className="fws-tab-name">{tab.name}</span>
                {changed ? <i className="fws-tab-dot" aria-label="有改动" /> : null}
                {dirtyPaths.has(tab.path) ? <i className="fws-tab-dirty" title="未保存" aria-label="未保存" /> : null}
                <span
                  className="fws-tab-x"
                  role="button"
                  title="关闭"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseFile?.(tab);
                  }}
                >
                  ✕
                </span>
              </button>
            );
          })}
          {newTab ? (
            <button className="fws-tab on" onClick={() => setNewTab(true)} title="新标签页">
              <span className="fws-tab-name">新标签页</span>
              <span
                className="fws-tab-x"
                role="button"
                title="关闭"
                onClick={(e) => { e.stopPropagation(); setNewTab(false); }}
              >
                ×
              </span>
            </button>
          ) : null}
        </div>
        <button className="fws-newtab-btn" title="新标签页" onClick={openNewTab}>＋</button>
        

      </header>

      <div className="fws-body">
        {newTab ? (
          <div className="fws-newtab">
            <div className="fws-newtab-inner">
              <form className="fws-newtab-search" onSubmit={runNewTabSearch}>
                <FpIcon kind="search" size={17} />
                <input
                  autoFocus
                  value={ntQuery}
                  onChange={(e) => setNtQuery(e.target.value)}
                  placeholder="搜索文件或输入 URL"
                  spellCheck={false}
                />
                {ntBusy ? <span className="fws-newtab-busy">搜索中…</span> : null}
              </form>
              {ntHits.length ? (
                <div className="fws-newtab-hits">
                  {ntHits.map((path) => (
                    <button key={path} className="fws-newtab-hit" onClick={() => openPath(path)} title={path}>
                      {relOf(path)}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="fws-newtab-label">打开</div>
              <div className="fws-newtab-actions">
                <button className="fws-newtab-card" onClick={() => quickAction("files")}>
                  <FpIcon kind="folder" size={22} />
                  <span>文件</span>
                </button>
                <button className="fws-newtab-card" onClick={() => quickAction("browser")}>
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <circle cx="12" cy="12" r="8.5" />
                    <path d="M3.8 12h16.4M12 3.5c2.2 2.4 3.3 5.3 3.3 8.5s-1.1 6.1-3.3 8.5c-2.2-2.4-3.3-5.3-3.3-8.5S9.8 5.9 12 3.5z" />
                  </svg>
                  <span>浏览器</span>
                </button>
                <button className="fws-newtab-card" onClick={() => quickAction("terminal")}>
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    <path d="m7 9 3 3-3 3M12 15h5" />
                  </svg>
                  <span>终端</span>
                </button>
                <button className="fws-newtab-card" onClick={() => quickAction("board")}>
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <rect x="3.5" y="4" width="17" height="16" rx="2" />
                    <path d="M8 4v16M12 8h5M12 12h5M12 16h5" />
                  </svg>
                  <span>任务视图</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
        <section className="fws-editor">
          {view === "diff" && diffPath ? (
            <DiffView
              text={diff}
              loading={diffLoading}
              error={diffError}
              fileName={file?.name || relFile.split("/").pop() || ""}
              onShowFile={() => setView("file")}
              onFocusFiles={() => filterRef.current?.focus()}
            />
          ) : file ? (
            isMonacoEligible(file) ? (
              <Suspense fallback={<div className="fws-loading">正在加载编辑器…</div>}>
                <MonacoPane
                  file={file}
                  rev={rev}
                  openPaths={tabs.length ? tabs.map((t) => t.path) : [file.path]}
                  onDirtyChange={markDirty}
                  onOpenFile={(f) => onOpenFile?.(f)}
                />
              </Suspense>
            ) : (
              <CodePane chromeless rev={rev} file={file} onOpenFile={(f) => onOpenFile?.(f)} />
            )
          ) : (
            <BlankState
              icon={BLANK_FILE_ICON}
              title="选择一个文件"
              hint={sandbox ? "当前是会话沙盒，从右侧文件树选择一个文件开始查看。" : "从右侧文件树打开文件，或搜索文件名开始。"}
              actions={[{ label: "浏览文件", primary: true, onClick: () => filterRef.current?.focus() }]}
            />
          )}
        </section>
        )}
      </div>
      </div>

      {!newTab ? (
      <aside className="fws-sidebar">
          <div className="fws-side-head">
            <b>资源管理器</b>
            <span className="fws-side-root">{pathParts[0]}</span>
            <button
              type="button"
              className="fws-side-close"
              title="收回右侧面板"
              aria-label="收回右侧面板"
              onClick={() => onClose?.()}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
                <line x1="9.5" y1="4" x2="9.5" y2="20" stroke="currentColor" strokeWidth="1.7" />
                <polyline
                  points="13 9.5 16 12 13 14.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
          <div className="fws-filter">
            <FpIcon kind="search" size={14} />
            <input
              ref={filterRef}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="搜索文件…"
              aria-label="搜索文件"
              spellCheck={false}
            />
          </div>

          <div className="fws-side-scroll">
            <button className="fws-side-title" onClick={() => setChangesOpen((v) => !v)}>
              <svg className="fws-sec-caret" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                <path d={changesOpen ? "M3 4.5 6 7.5 9 4.5" : "M4.5 3 7.5 6 4.5 9"} />
              </svg>
              <b>更改</b>
              <em>{changes.length}</em>
            </button>
            {changesOpen ? (
              <div className="fws-change-tree">
                {filteredChanges.length ? (
                  <ChangedTree
                    nodes={filter ? buildPathTree(filteredChanges) : changedTree}
                    collapsed={collapsedChanges}
                    onToggle={toggleChangedDir}
                    onOpen={openPath}
                    changed={changedMap}
                    active={relFile}
                  />
                ) : (
                  <div className="fws-side-empty">
                    {changes.length ? "没有匹配的改动" : "工作区没有未提交改动"}
                  </div>
                )}
              </div>
            ) : null}

            <button className="fws-side-title all" onClick={() => setAllOpen((v) => !v)}>
              <svg className="fws-sec-caret" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                <path d={allOpen ? "M3 4.5 6 7.5 9 4.5" : "M4.5 3 7.5 6 4.5 9"} />
              </svg>
              <b>文件</b>
            </button>
            {allOpen ? (
              <div className="fws-all-tree">
                {filter.trim().length >= 2 ? (
                  globHits.length ? (
                    globHits.map((path) => (
                      <button className="fws-hit" key={path} onClick={() => openPath(path)} title={path}>
                        <span>{relOf(path)}</span>
                        <span className="fws-tree-plus">＋</span>
                      </button>
                    ))
                  ) : (
                    <div className="fws-side-empty">没有匹配文件</div>
                  )
                ) : (
                  <AllFilesTree
                    path={base}
                    tree={tree}
                    open={open}
                    toggle={toggleAllDir}
                    onOpen={openPath}
                    active={file?.path || ""}
                  />
                )}
              </div>
            ) : null}
          </div>
      </aside>
      ) : null}
      <button className="fws-retract-edge" title="收回文件页" aria-label="收回文件页" onClick={() => onClose?.()}>›</button>
    </div>
  );
}
