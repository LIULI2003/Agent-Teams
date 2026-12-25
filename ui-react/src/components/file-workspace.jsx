import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { FileGlyph, FpIcon } from "./file-tree.jsx";
import { CodePane } from "./code-pane.jsx";
import { GitPanel } from "./git-panel.jsx";
import { DebugPanel } from "./debug-panel.jsx";
import { isMonacoEligible } from "../monaco/languages.js";
import { fileMeta } from "../lib/tools.js";
import { parseGitStatus, parseUnifiedDiff, sameChanges, sameEntries, isUnderRoot } from "../lib/fileWorkspace.js";
import {
  isInternalWorkspaceEntry,
  isInternalWorkspacePath,
} from "../lib/workspaceSystemFiles.js";

// Monaco 体积大，按需加载：只有第一次打开可编辑文本时才拉 chunk。
const MonacoPane = lazy(() => import("./monaco-pane.jsx"));
// 并排 diff 也要 Monaco，同样按需加载。
const MonacoDiff = lazy(() => import("./monaco-diff.jsx"));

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
          /* ★ 层级缩进写成行内样式（2026-12-22）。
             以前只给 --depth，让 CSS 用 calc() 算 padding-left ——
             结果皮肤里任何一条 `padding: 3px 8px` 简写都会把 padding-left 一起抹平，
             树就变"平"的（src / main / java / com / balance 全挤在同一列），
             而 ::before 的缩进参考线没被覆盖、仍按 --depth 逐级画，
             于是几条竖线孤零零飘在文字中间。
             缩进是结构性的、不该被皮肤改，所以直接写进行内样式。 */
          style={{ "--depth": depth, paddingLeft: 6 + depth * 12 }}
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

// ★ 2026-12-24（用户：「只删页面，保留文件，重做浏览器，保留终端，任务视图。
//   重做唤出他们各自页面的方式」）：文件视图自己的页签栏连同面板层那条一起删掉了 ——
//   这里只留**单个打开项**（file），props 里不再有页签相关的 tabs / onSelectFile / onCloseFile。
//   调试面板与外部编辑器改由面板右缘的活动栏唤出，状态与动作经 onBarState 交出去；
//   收回面板也由活动栏负责，所以 onClose 也没了。
// ★ 2026-12-24（同日，用户：「单纯删除这个页面」）：启动页（搜索框 + 文件/浏览器/终端/任务视图
//   四张卡片）整块删除 —— 启动页信号、四张卡片回调、打开 URL 三个 props 随之作废。
export function FileWorkspace({
  root = "",
  rev = 0,
  file = null,
  sandbox = false,
  onOpenFile,
  onBarState,
  // 这一层当前是不是可见的那一层。面板层是「常驻挂载 + 隐藏/显示切换」，
  // 不靠条件渲染卸载（否则切走就销毁编辑器、终端会被后端 kill）。
  active = true,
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
  // 右侧面板切到哪一页：文件树 / Git
  const [side, setSide] = useState("files");
  // 调试面板（底部停靠）
  const [debugOpen, setDebugOpen] = useState(false);
  // 并排 diff 的两侧正文（从 Git 面板点某个改动文件时加载）
  const [diffPair, setDiffPair] = useState(null);
  // 右侧文件树宽度：没拖过就走 CSS 的 --fws-side-w；拖过之后用行内变量覆盖并记住。
  // （以前宽度写死在 CSS 里、没有任何可拖的元素，所以拖不动。）
  // ★ 只把「用户自己拖出来的值」当记住的值：夹到下限的 160 是旧版本容器一窄就
  //   写回并持久化的产物（面板窄 → 树被挤到 160 → 写进 localStorage → 永远 160）。
  //   所以 160 视为「没拖过」，让 CSS 的按比例默认值（clamp(270px,31%,380px)）生效。
  const [sideW, setSideW] = useState(() => {
    try {
      const v = Number(localStorage.getItem("at.fwsSideW"));
      return Number.isFinite(v) && v > 160 && v <= 640 ? Math.round(v) : null;
    } catch {
      return null;
    }
  });
  // 容器允许的上限（面板太窄时树不能占超过 60%）。只影响这一次渲染，不写回 sideW、
  // 不持久化 —— 否则用户拖出来的宽度会被容器的一次收窄永久改小。
  const [sideCap, setSideCap] = useState(null);
  const fwsRef = useRef(null);
  const [filter, setFilter] = useState("");
  const [globHits, setGlobHits] = useState([]);
  const [tree, setTree] = useState({});
  const [open, setOpen] = useState({});
  const [allOpen, setAllOpen] = useState(true);
  // 「在外部编辑器里打开当前文件」（2026-12-22）：记住用的编辑器、当前光标位置、提示语
  const [editorId, setEditorId] = useState("");
  const [editorLabel, setEditorLabel] = useState("");
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [editorMsg, setEditorMsg] = useState("");
  const filterRef = useRef(null);
  const autoOpenedRef = useRef("");
  const diffSeqRef = useRef(0);
  // 根目录切换时，上一份目录/差异请求可能晚回来；只允许当前根目录的响应落 state。
  const rootRef = useRef(root);
  rootRef.current = root;
  // 「代」：根目录一变就 +1。在途请求回来时对不上就整份丢掉，
  // 否则旧工作区的目录会盖掉新工作区的，文件树就会来回闪。
  const genRef = useRef(0);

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

  // ── 外部编辑器（2026-12-22）────────────────────────────────────────
  // 记住上次挑的编辑器（跟 chat 卡右上角那个选择器共用同一个 localStorage 键），
  // 没挑过就优先 OpenIDEA。
  useEffect(() => {
    const bridge = typeof window !== "undefined" ? window.agentTeams?.editor : null;
    if (!bridge) return undefined;
    let alive = true;
    const picked = (() => {
      try {
        return window.localStorage?.getItem("at.editorId") || "";
      } catch {
        return "";
      }
    })();
    bridge
      .list()
      .then((list) => {
        if (!alive) return;
        const items = Array.isArray(list) ? list : [];
        const hit = items.find((it) => it.id === picked) || items.find((it) => it.id === "openidea") || items[0];
        if (!hit) return;
        setEditorId(hit.id);
        setEditorLabel(hit.label);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  /** 用外部编辑器打开**当前文件**，并把光标位置带过去（OpenIDEA 支持行/列定位）。 */
  const openInEditor = useCallback(async () => {
    const bridge = typeof window !== "undefined" ? window.agentTeams?.editor : null;
    const path = file?.path;
    if (!bridge) {
      setEditorMsg("外部编辑器只在桌面版可用");
      setTimeout(() => setEditorMsg(""), 2200);
      return;
    }
    if (!path) {
      setEditorMsg("先打开一个文件");
      setTimeout(() => setEditorMsg(""), 2200);
      return;
    }
    let id = editorId;
    if (!id) {
      const list = (await bridge.list().catch(() => [])) || [];
      const hit = list.find((it) => it.id === "openidea") || list[0];
      if (!hit) {
        setEditorMsg("这台机器上没找到已装的编辑器");
        setTimeout(() => setEditorMsg(""), 2200);
        return;
      }
      id = hit.id;
      setEditorId(hit.id);
      setEditorLabel(hit.label);
    }
    const r = await bridge.open(id, path, { line: cursor?.line, column: cursor?.col }).catch((e) => ({
      ok: false,
      error: String((e && e.message) || e),
    }));
    const text = r && r.ok === false ? r.error || "打开失败" : `已用 ${editorLabel || "编辑器"} 打开`;
    setEditorMsg(text);
    setTimeout(() => setEditorMsg(""), 2200);
  }, [cursor?.col, cursor?.line, editorId, editorLabel, file?.path]);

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

  const openPath = useCallback(async (path, line = 0) => {
    if (!path) return;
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
      line: Number(line || 0),
    };
    onOpenFile?.(next);
    setView(changedMap.has(relOf(full)) ? "diff" : "file");
    setDiffPair(null);
  }, [base, changedMap, onOpenFile, relOf, root]);

  /**
   * 打开某个改动文件的并排 diff。
   * 后端给两侧原文（HEAD 版本 / 工作区当前版本），Monaco 的 DiffEditor 负责画。
   */
  const openGitDiff = useCallback(async (path) => {
    if (!path) return;
    setDiffError("");
    const r = await ask("ideGitDiff", { root: base || root, path }, 20000);
    const d = r?.data;
    if (!d?.ok) {
      setDiffError(String(d?.error || r?.error || "读不到差异"));
      return;
    }
    setDiffPair({ path: d.path, original: d.original || "", modified: d.modified || "", isNew: !!d.isNew });
  }, [base, root]);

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

  useEffect(() => {
    try {
      if (sideW) localStorage.setItem("at.fwsSideW", String(sideW));
    } catch {
      /* 存不进去就算了，宽度仍然在本次会话里生效 */
    }
  }, [sideW]);

  // 窗口变窄时把文件树收到容器允许的范围（最多占 60%，且不超过 640），
  // 否则文件树会把编辑器挤没、再溢出被裁掉。
  // ★ 只更新 sideCap（本次渲染用的上限），不写回 sideW —— 以前写回去还存进
  //   localStorage，面板一窄就把用户拖的宽度永久改小，再也拉不回来。
  useLayoutEffect(() => {
    const el = fwsRef.current;
    if (!el) return;
    const clampToBox = () => {
      const width = el.getBoundingClientRect().width;
      // ★ 2026-12-24：这一层改成常驻挂载 + 隐藏/显示切换，隐藏时（display:none）
      //   量出来是 0 —— 那会把上限夹成 240，显示回来时文件树就莫名变窄。跳过。
      if (!width) return;
      const max = Math.max(240, Math.min(640, Math.round(width * 0.6)));
      setSideCap(max);
    };
    clampToBox();
    window.addEventListener("resize", clampToBox);
    return () => window.removeEventListener("resize", clampToBox);
    // active 变化（从别的工具切回文件）时重新量一次。
  }, [active]);

  // 拖动文件树左边缘：宽度 = 面板右边界 - 指针 x。
  // 存的是「用户拖出来的宽度」；容器太窄时由 sideCap 在渲染时夹一下，
  // 不在这里夹 —— 夹了就会把用户拖的宽度改小、再存进 localStorage 永久生效。
  const startSideResize = useCallback((e) => {
    e.preventDefault();
    const rect = fwsRef.current?.getBoundingClientRect();
    if (!rect) return;
    const prevSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    const onMove = (ev) => {
      setSideW(Math.round(Math.min(640, Math.max(160, rect.right - ev.clientX))));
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

  // ★ 2026-12-24：页签栏删掉后，外层（面板右缘活动栏）只需要调试面板与外部编辑器两件事 ——
  //   状态与动作经 onBarState 交出去。动作都包成 useCallback，手柄在两次推送之间是稳定的。
  const toggleDebugForBar = useCallback(() => setDebugOpen((v) => !v), []);

  useEffect(() => {
    if (!onBarState) return;
    onBarState({
      debugOpen,
      editorLabel,
      editorMsg,
      canOpenEditor: Boolean(file?.path),
      onToggleDebug: toggleDebugForBar,
      onOpenEditor: openInEditor,
    });
  }, [
    onBarState,
    file?.path,
    debugOpen,
    editorLabel,
    editorMsg,
    toggleDebugForBar,
    openInEditor,
  ]);

  return (
    <div
      ref={fwsRef}
      className={
        "fws" +
        (expanded ? " expanded" : "") +
        (active ? "" : " pane-hidden")
      }
      /* 实际生效的宽度 = 用户拖出来的值，被容器允许的上限夹一下（sideCap 不持久化） */
      style={sideW ? { "--fws-side-w": `${Math.min(sideW, sideCap ?? sideW)}px` } : undefined}
    >
      <div className="fws-main">
      {/* ★ 2026-12-24（用户：「只删页面…重做唤出他们各自页面的方式」）：文件视图自己的页签栏
          已删除 —— 面板层那条也一并删了，改由右缘活动栏唤出。这里只留单个打开项。 */}

      <div className="fws-body">
        {/* ★ 2026-12-24（用户：「单纯删除这个页面」）：启动页（搜索框 + 四张卡片）整块删除，
            这里只剩正文区 —— 没打开文件时是「选择一个文件」的空态。 */}
        <section className="fws-editor">
          {diffPair ? (
            <div className="fws-pair">
              <div className="fws-pair-head">
                <span className="fws-pair-title">{diffPair.path}</span>
                <span className="fws-pair-tag">{diffPair.isNew ? "新增文件" : "HEAD → 工作区"}</span>
                <button className="fws-pair-close" onClick={() => setDiffPair(null)} title="关闭差异视图">
                  ✕
                </button>
              </div>
              <Suspense fallback={<div className="fws-loading">正在加载差异视图…</div>}>
                <MonacoDiff
                  original={diffPair.original}
                  modified={diffPair.modified}
                  path={diffPair.path}
                />
              </Suspense>
            </div>
          ) : showDiff ? (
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
                  openPaths={[file.path]}
                  onOpenFile={(f) => onOpenFile?.(f)}
                  onCursorChange={(line, col) => setCursor({ line, col })}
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
      </div>
      </div>

      {/* 右上角那枚收回按钮随页签栏一起删掉了：收回面板改由面板右缘活动栏最下面那枚。 */}

      <aside className="fws-sidebar">          <div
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

          {/* 文件 / Git 切换（2026-12-22）：IDEA 的工具窗口就是这种「一个面板多页签」 */}
          <div className="fws-side-tabs" role="tablist" aria-label="侧栏页签">
            <button
              role="tab"
              aria-selected={side === "files"}
              className={"fws-side-tab" + (side === "files" ? " on" : "")}
              onClick={() => setSide("files")}
            >
              文件
            </button>
            <button
              role="tab"
              aria-selected={side === "git"}
              className={"fws-side-tab" + (side === "git" ? " on" : "")}
              onClick={() => setSide("git")}
            >
              Git
              {changes.length ? <i className="fws-side-tab-dot" title={`${changes.length} 处改动`} /> : null}
            </button>
          </div>

          {side === "git" ? (
            <div className="fws-git">
              <GitPanel
                root={base || root}
                rev={rev}
                onOpenFile={(p) => void openPath(p)}
                onOpenDiff={(p) => void openGitDiff(p)}
              />
            </div>
          ) : (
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
          )}
      </aside>

      {/* 调试面板：底部停靠（2026-12-22） */}
      {debugOpen ? (
        <div className="fws-debug">
          <DebugPanel
            root={base || root}
            onOpenFile={(p, l) => void openPath(p, l)}
            onClose={() => setDebugOpen(false)}
          />
        </div>
      ) : null}
    </div>
  );
}
