import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { FileGlyph, FpIcon } from "./file-tree.jsx";
import { CodePane } from "./code-pane.jsx";
import { isMonacoEligible } from "../monaco/languages.js";
import { fileMeta } from "../lib/tools.js";
import { parseGitStatus, parseUnifiedDiff, sameChanges, sameEntries, isUnderRoot } from "../lib/fileWorkspace.js";
import {
  isInternalWorkspaceEntry,
  isInternalWorkspacePath,
} from "../lib/workspaceSystemFiles.js";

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

function DiffView({ text, loading, error, fileName }) {
  const lines = useMemo(() => parseUnifiedDiff(text), [text]);
  const tooMany = lines.length > 9000;
  const shown = tooMany ? lines.slice(0, 9000) : lines;
  if (loading) {
    return <BlankState icon={BLANK_DIFF_ICON} title="正在读取差异…" hint={fileName ? `正在对比「${fileName}」` : ""} />;
  }
  if (error) {
    return <BlankState icon={BLANK_DIFF_ICON} title="无法显示差异" hint={error} />;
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
  // 树当前显示的根目录。和 base（工具根）分开：
  // 切换工作区时工具根要立刻换，树要等新目录到手再换 ——
  // 合成一个的话，中间那一帧必然是「空树」，切换时就会闪一下。
  const [shownRoot, setShownRoot] = useState(root);
  const [changes, setChanges] = useState([]);
  const [diff, setDiff] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState("");
  const [mode, setMode] = useState("worktree");
  const [view, setView] = useState("diff");
  const [expanded, setExpanded] = useState(false);
  // 右侧文件树宽度：没拖过就走 CSS 的 --fws-side-w；拖过之后用行内变量覆盖并记住。
  // （以前宽度写死在 CSS 里、没有任何可拖的元素，所以拖不动。）
  const [sideW, setSideW] = useState(() => {
    try {
      const v = Number(localStorage.getItem("at.fwsSideW"));
      return Number.isFinite(v) && v >= 160 && v <= 640 ? Math.round(v) : null;
    } catch {
      return null;
    }
  });
  const fwsRef = useRef(null);
  const [filter, setFilter] = useState("");
  const [globHits, setGlobHits] = useState([]);
  const [tree, setTree] = useState({});
  const [open, setOpen] = useState({});
  const [allOpen, setAllOpen] = useState(true);
  const [dirtyPaths, setDirtyPaths] = useState(() => new Set());
  const [newTab, setNewTab] = useState(false);
  const [ntQuery, setNtQuery] = useState("");
  const [ntHits, setNtHits] = useState([]);
  const [ntBusy, setNtBusy] = useState(false);
  const filterRef = useRef(null);
  const autoOpenedRef = useRef("");
  const tabScrollRef = useRef(null);
  const diffSeqRef = useRef(0);
  // 根目录切换时，上一份目录/差异请求可能晚回来；只允许当前根目录的响应落 state。
  const rootRef = useRef(root);
  rootRef.current = root;
  // 「代」：根目录一变就 +1。在途请求回来时对不上就整份丢掉，
  // 否则旧工作区的目录会盖掉新工作区的，文件树就会来回闪。
  const genRef = useRef(0);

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
    const r = String(shownRoot || base || root || "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (r && p.toLowerCase().startsWith(r.toLowerCase() + "/")) return p.slice(r.length + 1);
    return p.replace(/^\.\//, "");
  }, [base, root, shownRoot]);

  const loadDir = useCallback(async (dirPath) => {
    const rootAtStart = rootRef.current;
    const gen = genRef.current;
    const r = await ask("files", { path: dirPath, root: base || root || undefined });
    if (rootRef.current !== rootAtStart || gen !== genRef.current) return [];
    const d = r?.data;
    if (!d) return [];
    const entries = (d.entries || []).filter((entry) => !isInternalWorkspaceEntry(entry));
    setTree((prev) => {
      if (sameEntries(prev[d.path], entries)) return prev;
      return { ...prev, [d.path]: entries };
    });
    return entries;
  }, [base, root]);

  const refresh = useCallback(async () => {
    // 只刷新「当前显示的那棵树」的根目录。以前这里用 base，
    // 而 base 在切换工作区的瞬间还是旧工作区 → 旧目录被写回来，
    // 两个工作区的树互相顶，看起来就是来回闪。
    const target = shownRoot || base || root;
    if (!target) return;
    const rootAtStart = rootRef.current;
    const gen = genRef.current;
    const [st, rootEntries] = await Promise.all([
      tool("git_status", {}),
      ask("files", { path: target, root: target || undefined }),
    ]);
    if (rootRef.current !== rootAtStart || gen !== genRef.current) return;
    const nextChanges = parseGitStatus(st.text).filter((entry) => !isInternalWorkspacePath(entry.path));
    setChanges((prev) => (sameChanges(prev, nextChanges) ? prev : nextChanges));
    const d = rootEntries?.data;
    if (d?.path) {
      const entries = (d.entries || []).filter((entry) => !isInternalWorkspaceEntry(entry));
      setTree((prev) => {
        if (sameEntries(prev[d.path], entries)) return prev;
        return { ...prev, [d.path]: entries };
      });
    }
  }, [base, root, shownRoot, tool]);

  // 切换工作区 → 文件树跟着跳到该工作区的目录。
  // ★ 2026-11-30 修「来回闪动」：以前先 setBase(new) 再等目录回来，
  //   中间那一帧 tree 里还没有新根的条目 → 树被清空闪一下；
  //   而且旧工作区的请求晚回来还会把树盖回去（两个根来回顶）。
  //   现在：工具根立刻切过去，树等新根的条目到手再一次性换，中间不留空帧。
  useEffect(() => {
    let alive = true;
    const gen = ++genRef.current;
    const rootAtStart = root;
    (async () => {
      let start = root;
      if (!start) start = String((await ask("workspace"))?.data?.path || "");
      if (!alive || gen !== genRef.current || rootRef.current !== rootAtStart || !start) return;
      // 工具根立刻跟上（git_diff / git_status 要在新工作区里跑）
      setBase(start);
      const [filesRes, gitRes] = await Promise.all([
        ask("files", { path: start, root: start }),
        ask("tool", { name: "git_status", root: start, input: {} }),
      ]);
      if (!alive || gen !== genRef.current || rootRef.current !== rootAtStart) return;
      const d = filesRes?.data;
      if (!d?.path) return;
      const entries = (d.entries || []).filter((entry) => !isInternalWorkspaceEntry(entry));
      // 一次性换掉：显示根、树内容、展开状态、git 改动，一起提交，不留中间态。
      setShownRoot(d.path);
      setTree({ [d.path]: entries });
      setOpen({});
      autoOpenedRef.current = "";
      setChanges(
        parseGitStatus(gitRes?.data?.text).filter((entry) => !isInternalWorkspacePath(entry.path)),
      );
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
  const diffPath = relFile || changes[0]?.path || "";
  const showDiff = view === "diff" && Boolean(diffPath) && (diffLoading || Boolean(diffError) || Boolean(diff.trim()));

  const loadDiff = useCallback(
    async (path, { silent = false } = {}) => {
      if (!path) return;
      const seq = ++diffSeqRef.current;
      if (!silent) setDiffLoading(true);
      setDiffError("");
      try {
        const r = await tool("git_diff", { mode, path });
        if (seq !== diffSeqRef.current) return;
        const text = String(r.text || "");
        if (text.startsWith("Error:")) setDiffError(text);
        else setDiff(text);
        // 内容到手就不再是「读取中」。
        // ★ 以前 loading 只在 finally 里收，而 finally 被请求序号作废时不会执行，
        //   面板就会永远停在「正在读取差异…」（截图里那个状态就是这么来的）。
        setDiffLoading(false);
      } catch (e) {
        if (seq === diffSeqRef.current) {
          setDiffError(String(e?.message || e));
          setDiffLoading(false);
        }
      }
    },
    [mode, tool],
  );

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
    // 旧工作区的改动不能自动打开：切换后树根已经是新工作区了。
    if (shownRoot && !isUnderRoot(first, shownRoot)) return;
    autoOpenedRef.current = first;
    void openPath(first);
  }, [file?.path, changes, openPath, shownRoot]);

  useEffect(() => {
    if (view !== "diff" || !diffPath) {
      setDiff("");
      setDiffError("");
      setDiffLoading(false);
      return undefined;
    }
    void loadDiff(diffPath);
    return () => {
      // 作废在途请求：序号 +1，后回来的旧响应直接丢掉。
      // loading 标志由「拿到内容的那一次请求」自己收，这里不碰 ——
      // 否则新请求刚把面板切回“读取中”，又被这里提前收掉，界面来回跳。
      diffSeqRef.current += 1;
    };
  }, [view, diffPath, loadDiff]);

  // 团队运行时 rev 每秒递增。这里只做后台静默刷新，不能每次把面板切回“读取中”。
  // ★ 2026-11-30：延时必须短于 rev 的 1 秒节拍。原来的 1200ms > 1000ms，
  //   每次 rev 到达都会把上一次的计时器撤掉 → 静默刷新永远不触发，
  //   差异视图在运行期间不更新。
  useEffect(() => {
    if (!rev || view !== "diff" || !diffPath) return undefined;
    const timer = setTimeout(() => {
      void loadDiff(diffPath, { silent: true });
    }, 400);
    return () => clearTimeout(timer);
  }, [rev, view, diffPath, loadDiff]);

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
          .filter((x) => !isInternalWorkspacePath(x))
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

  const crumbs = useMemo(() => {
    const raw = relFile || "";
    return raw.split("/").filter(Boolean);
  }, [relFile]);

  const pathParts = useMemo(() => {
    const rootName = String(shownRoot || base || root || "").split(/[\\/]/).filter(Boolean).pop() || "工作区";
    return [rootName, ...crumbs];
  }, [base, root, crumbs, shownRoot]);

  useEffect(() => {
    try {
      if (sideW) localStorage.setItem("at.fwsSideW", String(sideW));
    } catch {
      /* 存不进去就算了，宽度仍然在本次会话里生效 */
    }
  }, [sideW]);

  // 窗口变窄时把记住的宽度收敛回容器允许的范围（最多占 60%，且不超过 640），
  // 否则文件树会把编辑器挤没、再溢出被裁掉。
  useLayoutEffect(() => {
    const el = fwsRef.current;
    if (!el) return;
    const clampToBox = () => {
      const max = Math.max(240, Math.min(640, Math.round(el.getBoundingClientRect().width * 0.6)));
      setSideW((prev) => (prev == null ? prev : Math.min(prev, max)));
    };
    clampToBox();
    window.addEventListener("resize", clampToBox);
    return () => window.removeEventListener("resize", clampToBox);
  }, []);

  // 拖动文件树左边缘：宽度 = 面板右边界 - 指针 x。
  // 上限跟着容器宽度走（最多占 60%，且不超过 640），否则文件树会把编辑器挤成 0 再溢出被裁。
  const startSideResize = useCallback((e) => {
    e.preventDefault();
    const rect = fwsRef.current?.getBoundingClientRect();
    if (!rect) return;
    const max = Math.max(240, Math.min(640, Math.round(rect.width * 0.6)));
    const prevSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    const onMove = (ev) => {
      setSideW(Math.round(Math.min(max, Math.max(160, rect.right - ev.clientX))));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.userSelect = prevSelect;
      document.body.style.cursor = prevCursor;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, []);

  return (
    <div
      ref={fwsRef}
      className={"fws" + (expanded ? " expanded" : "") + (newTab ? " newtab" : "")}
      style={sideW ? { "--fws-side-w": `${sideW}px` } : undefined}
    >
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
          {/* 「＋」紧跟最后一个标签：放在滚动区里，标签多了跟着一起滚。
              以前它是 .fws-tab-scroll 的兄弟节点，而滚动区是 flex:1，
              于是被一路挤到最右边 —— 离标签十万八千里。 */}
          <button className="fws-newtab-btn" title="新标签页" onClick={openNewTab}>＋</button>
        </div>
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
          {showDiff ? (
            <DiffView
              text={diff}
              loading={diffLoading}
              error={diffError}
              fileName={file?.name || relFile.split("/").pop() || ""}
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

      <div className="fws-side-titlebar">
        <b>资源管理器</b>
        <span>{pathParts[0]}</span>
      </div>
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

      {!newTab ? (
      <aside className="fws-sidebar">
          <div
            className="fws-side-resizer"
            role="separator"
            aria-orientation="vertical"
            title="拖动调整文件树宽度"
            onPointerDown={startSideResize}
          />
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
                    path={shownRoot}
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
    </div>
  );
}
