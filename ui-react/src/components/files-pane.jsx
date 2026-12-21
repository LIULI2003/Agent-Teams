/**
 * 文件面板（2026-11-22 从 main.jsx 抽出，原 5397-6144 行）
 *
 * 文件树 + 工具栏 + 右键菜单（createPortal 到 body，避免被面板裁切）。
 * 依赖：FpIcon / TreeRows（file-tree.jsx）、ask（bridge.js）。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ask } from "../bridge.js";
import { FpIcon, TreeRows } from "./file-tree.jsx";
import { sameEntries } from "../lib/fileWorkspace.js";

export function FilesPane({ onOpenCode, rev = 0, workDir = "", sandbox = false, livePaths = null, onClose = null ,
  onToggleTerm,
  termOpen,
  onToggleCode,
  onToggleBoard,
  codeOpen,
  boardOpen,
  mergePending = null,
  isolatedWrite = null,
  filesOpen = true,
  onToggleFiles}) {
  const [moreOpen, setMoreOpen] = useState(false);   // 更多操作下拉
  const [morePos, setMorePos] = useState(null);
  const moreCloseTimer = useRef(null);
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = (e) => {
      if (e.target?.closest?.(".fp-more, .fp-more-wrap")) return;
      setMoreOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [moreOpen]);
  const [root, setRoot] = useState("");
  // 树当前挂在哪个根目录下。以前靠「谁先被写进去谁就是根」推断 ——
  // 两个工作区的响应交错时，旧目录晚回来就会把根顶掉，文件树来回跳。
  // 根目录必须显式记。
  const [treeRoot, setTreeRoot] = useState("");
  const [tree, setTree] = useState({});
  const [open, setOpen] = useState({});
  // 「代」：工作区一变就 +1，在途请求回来对不上就整份作废。
  const genRef = useRef(0);
  const rootRef = useRef(root);
  rootRef.current = root;
  // 当前活动的目录（只有它一个用蓝色文件夹图标，其他保持灰色）
  const [activeDir, setActiveDir] = useState("");
  const [msg, setMsg] = useState("");
  const [probs, setProbs] = useState(null);
  const [probsOut, setProbsOut] = useState("");
  const [runOut, setRunOut] = useState("");
  // ★ 启动过程（2026-11-06）：点「运行」后不能只给一行 pid，
  //   要把每个进程的真实输出（npm install / vite ready / mvn 构建）实时贴出来。
  const [runLive, setRunLive] = useState([]);
  const [running, setRunning] = useState("");
  // ★ 2026-11-21：右键菜单（对齐 VS Code 资源管理器 / Orca 的 mutations）
  //   内容搜索框已按用户要求去掉（工具栏太挤，面板窄）。
  const [menu, setMenu] = useState(null);
  // 右键菜单的剪贴板 + 输入框（新建/重命名）
  const [clip, setClip] = useState(null); // { op: 'cut' | 'copy', path }
  const [prompt, setPrompt] = useState(null); // { kind, title, value, dir, from }

  const fsCall = async (name, input) =>
    await ask("tool", { name, root: rootPath || undefined, input });
  const parentOf = (p) => String(p || "").replace(/[\\/][^\\/]+$/, "");
  const baseOf = (m) => (m?.dir ? m.path : parentOf(m?.path));
  // 点空白处关菜单
  useEffect(() => {
    if (!menu) return undefined;
    const onDown = (e) => {
      if (e.target?.closest?.(".fp-menu, .fp-prompt")) return;
      setMenu(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menu]);



  /** 右键菜单动作：全部经后端 tool 通道，写操作被限制在 root 内 */
  const opNew = (kind) => {
    const dir = baseOf(menu);
    setMenu(null);
    setPrompt({ kind, title: kind === "file" ? "新建文件" : "新建文件夹", value: "", dir });
  };
  const opRename = () => {
    const m = menu;
    setMenu(null);
    setPrompt({ kind: "rename", title: "重命名", value: m.name, dir: parentOf(m.path), from: m.path });
  };
  const opDelete = async () => {
    const m = menu;
    setMenu(null);
    const ok = window.confirm(`确定删除 ${m.name} ？此操作不可撤销。`);
    if (!ok) return;
    const r = await fsCall("delete", { path: m.path });
    await load(baseOf(m));
    setMsg(String(r?.data?.text || "").startsWith("Error") ? r.data.text : `已删除 ${m.name}`);
  };
  const opPaste = async () => {
    if (!clip) return;
    const base = baseOf(menu);
    const name = String(clip.path).split(/[\\/]/).pop();
    const target = `${base}/${name}`;
    if (target === clip.path) {
      setMenu(null);
      setMsg("不能粘贴到原位置");
      return;
    }
    const r =
      clip.op === "cut"
        ? await fsCall("rename", { from: clip.path, to: target })
        : await fsCall("copy_path", { from: clip.path, to: target });
    setClip(null);
    setMenu(null);
    await load(base);
    const t = String(r?.data?.text || "");
    setMsg(t.startsWith("Error") ? t : `已粘贴到 ${base}`);
  };
  const opReveal = () => {
    const p = menu.path;
    setMenu(null);
    const api = window.agentTeams?.fs;
    if (api?.reveal) api.reveal(p);
    else setMsg("当前环境不支持打开文件管理器");
  };
  const submitPrompt = async () => {
    const st = prompt;
    if (!st) return;
    const name = String(st.value || "").trim();
    if (!name || /[\\/]/.test(name)) {
      setMsg("名字不能为空，也不能包含路径分隔符");
      return;
    }
    const target = `${st.dir}/${name}`;
    let r;
    if (st.kind === "file") r = await fsCall("write_file", { path: target, content: "" });
    else if (st.kind === "dir") r = await fsCall("mkdir", { path: target });
    else if (st.kind === "rename") r = await fsCall("rename", { from: st.from, to: target });
    setPrompt(null);
    await load(st.dir);
    const t = String(r?.data?.text || "");
    setMsg(t.startsWith("Error") ? t : st.kind === "rename" ? `已重命名为 ${name}` : `已创建 ${name}`);
    if (st.kind === "file" && !t.startsWith("Error")) {
      await openFile({ path: target, name, line: 0 });
    }
  };

  // 启动过程实时贴出来：输出区显示"已启动"时，每 1.5 秒拉一次 runStatus
  useEffect(() => {
    if (!runOut || !/已启动|启动中/.test(runOut)) return undefined;
    let stop = false;
    const tick = async () => {
      const r = await ask("runStatus");
      if (stop) return;
      if (r?.error) return; // 旧后端没有这个命令，安静跳过
      setRunLive(r?.data?.items || []);
    };
    tick();
    const t = setInterval(tick, 1500);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [runOut]);

  const parseProblems = (text) => {
    const out = [];
    for (const line of String(text || "").split("\n")) {
      const t = line.trim();
      if (!t) continue;
      const isErr = t.startsWith("error") || /: error/.test(t);
      const isWarn = t.startsWith("warning") || /: warning/.test(t);
      if (!isErr && !isWarn) continue;
      const m = t.match(/^([^:\s]+\.(?:rs|cs|ts|tsx|js|jsx|py|go|java)):(\d+)/);
      out.push({
        file: m ? m[1] : "",
        line: m ? Number(m[2]) : 0,
        severity: isErr ? "error" : "warning",
        message: t.slice(0, 300),
      });
      if (out.length >= 200) break;
    }
    return out;
  };

  const load = useCallback(
    async (path) => {
      const gen = genRef.current;
      const payload = path ? { path } : {};
      if (root) payload.root = root;
      const r = await ask("files", payload);
      // 工作区已经切走，这份响应作废（否则旧目录会盖回新工作区）。
      if (gen !== genRef.current) return null;
      const d = r?.data;
      if (!d) return null;
      // 保留还在写入中的条目（90 秒内），别让每 3 秒的轮询把"写入中"刷没
      setTree((t) => {
        const disk = d.entries || [];
        const now = Date.now();
        const keep = (t[d.path] || []).filter(
          (e) => e && e.pending && now - (e.pendingAt || 0) < 90000,
        );
        const have = new Set(disk.map((e) => String(e.path).toLowerCase()));
        const extra = keep.filter((e) => !have.has(String(e.path).toLowerCase()));
        const merged = extra.length ? [...disk, ...extra] : disk;
        // 内容没变就别换对象：3 秒轮询一次，不该每次都把整棵树重绘一遍。
        if (sameEntries(t[d.path], merged)) return t;
        return { ...t, [d.path]: merged };
      });
      if (path && path === root) setTreeRoot(d.path);
      return d;
    },
    [root],
  );

  /**
   * 重新挂载某个根目录：目录到手后一次性换根 + 换树。
   * 以前这里是「先清空再加载」，中间必然空一帧 —— 点一下刷新就闪一下。
   */
  const reloadRoot = useCallback(async (path) => {
    const d = await load(path || null);
    if (!d?.path) return null;
    setTreeRoot(d.path);
    setTree({ [d.path]: d.entries || [] });
    setOpen({});
    return d;
  }, [load]);

  /**
   * ★ 文件树自动同步（2026-11-07）
   *
   * 用户踩的坑：代码区已经打开了 pom.xml / application.yml，
   * 右侧文件树却只有 .agentctx 和 AGENTS.md —— 因为树只在 rev 变化时重载，
   * 而成员写文件时不一定触发 rev。
   *
   * 这里加一个轻量轮询：面板开着且窗口可见时，每 3 秒把
   * 根目录 + 已展开的目录重列一次。本地 readdir，几乎零成本，
   * 换来"文件一落盘，树里立刻出现"。
   */
  useEffect(() => {
    if (!root) return undefined;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      if (document.visibilityState !== "visible") return;
      try {
        await load(root);
        for (const dir of Object.keys(open) || []) {
          if (stop) return;
          await load(dir);
        }
      } catch {
        /* 目录被删了就跳过 */
      }
    };
    const t = setInterval(tick, 3000);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, open]);

  // 引擎改过文件 → 重新列一次目录，新增/删除的文件能立刻看到
  useEffect(() => {
    if (!rev) return;
    (async () => {
      // 先看当前工作区；只有当前还没有根目录时才退回全局 workspace，
      // 否则会把另一个工作区的目录写进树里，根目录来回跳。
      const current = rootRef.current;
      if (current) {
        await load(current);
        return;
      }
      const w = (await ask("workspace"))?.data || {};
      if (w.path) await load(w.path);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev]);

  // 实时写入：文件还没落盘就先把节点插进树里 → 用户能看着文件一个个长出来，
  // 而不是等整批写完后"一下子全跳出来"。
  const insertedRef = useRef(new Set());
  useEffect(() => {
    // ★ 不再把"正在写"的路径插进树（2026-11-07）
    //   用户要求：目录/文件只由真实落盘决定。写入过程中的内容在代码区看，
    //   树里 1 秒后自然出现（有 busy 轮询）。
    return;
    // eslint-disable-next-line no-unreachable
    if (!livePaths || !livePaths.length) return;
    const rootNow = root;
    if (!rootNow) return;
    // 统一成正斜杠 + 小写做比较：路径分隔符可能是 / 也可能是 \，
    // 不统一的话同一个目录会算出两个 key，插入就落到不存在的节点上。
    const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const rootN = norm(rootNow);
    const toAbs = (p) => {
      const s = String(p || "");
      if (!s) return "";
      const isAbs = /^[a-zA-Z]:[\\/]/.test(s) || s.startsWith("\\\\") || s.startsWith("/");
      if (isAbs) return s;
      return rootNow.replace(/[\\/]+$/, "") + "/" + s.replace(/^[\\/]+/, "");
    };
    const fresh = livePaths.filter((p) => {
      const n = norm(toAbs(p));
      if (!n.startsWith(rootN + "/") && n !== rootN) return false;
      if (insertedRef.current.has(n)) return false;
      insertedRef.current.add(n);
      return true;
    });
    if (!fresh.length) return;

    // 按父目录分组，逐个补进对应的目录节点
    const byParent = new Map();
    for (const p of fresh) {
      // 用后端给的原始路径做 key（它和树节点的 path 同一格式）
      const full = String(p);
      const idx = Math.max(full.lastIndexOf("\\"), full.lastIndexOf("/"));
      if (idx < 0) continue;
      const parent = full.slice(0, idx);
      const name = full.slice(idx + 1);
      if (!name) continue;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push({ name, path: full, dir: false, size: 0, pending: true, pendingAt: Date.now() });
    }
    if (!byParent.size) return;

    setTree((t) => {
      const next = { ...t };
      // ★ 先补齐中间目录（2026-11-07）
      //
      // 实测：成员正在写 backend/src/main/java/.../Foo.java 时，代码区已经在滚，
      // 但文件树里连 backend/ 这一层都不存在（磁盘上还没落盘），
      // byParent 只把条目塞进"已存在的父节点" → 一个都塞不进去 → 树看起来是空的。
      // 所以这里按路径逐级补出目录节点，文件就能一层层长出来。
      const ensureDir = (absDir) => {
        const parts = String(absDir).split(/[\\/]/).filter(Boolean);
        let cur2 = /^[a-zA-Z]:$/.test(parts[0] || "") ? parts[0] + "\\\\" : "";
        let startIdx = /^[a-zA-Z]:$/.test(parts[0] || "") ? 1 : 0;
        for (let i = startIdx; i < parts.length; i += 1) {
          const parent2 = cur2.replace(/[\\/]$/, "");
          const childName = parts[i];
          const childPath = (parent2 ? parent2 + "\\\\" : "") + childName;
          if (!next[parent2]) next[parent2] = [];
          if (!next[parent2].some((e) => norm(e.path) === norm(childPath))) {
            next[parent2] = [...next[parent2], { name: childName, path: childPath, dir: true, size: 0 }].sort(
              (a, b) => {
                if (a.dir !== b.dir) return a.dir ? -1 : 1;
                return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
              },
            );
          }
          cur2 = childPath + "\\\\";
        }
      };
      for (const parent of byParent.keys()) ensureDir(parent);
      for (const [parent, items] of byParent) {
        const cur = next[parent] || [];
        const have = new Set(cur.map((e) => norm(e.path)));
        const add = items.filter((it) => !have.has(norm(it.path)));
        if (!add.length) continue;
        // 目录优先、名字序（跟后端 files 命令一致）
        next[parent] = [...cur, ...add].sort((a, b) => {
          if (a.dir !== b.dir) return a.dir ? -1 : 1;
          return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
        });
      }
      return next;
    });
  }, [livePaths, root]);

  // 最新的会话目录：兜底请求晚回来时用它判断「是不是已经有目录了」
  const workDirRef = useRef(workDir);
  workDirRef.current = workDir;

  useEffect(() => {
    // ★ 只有「会话还没有目录」时才用全局 workspace 兜底（2026-11-11）
    //   以前这个请求固定跑：在 AI / 群聊会话里 workspace 返回空路径，
    //   它比下面那个「按 workDir 加载」的请求晚回来，会把已经设好的根目录
    //   又覆盖成空 —— 表现就是「只有工作区能看见文件，AI/群聊里什么都没有」。
    if (workDir) return;
    let alive = true;
    const gen = ++genRef.current;
    (async () => {
      const w = (await ask("workspace"))?.data || {};
      const start = w.path || "";
      if (!alive || workDirRef.current || gen !== genRef.current) return;
      setRoot(start);
      const r = await ask("files", start ? { path: start } : {});
      if (!alive || workDirRef.current || gen !== genRef.current) return;
      const d = r?.data;
      if (!d) { setMsg("无法读取目录"); return; }
      setTreeRoot(d.path);
      setTree({ [d.path]: d.entries || [] });
      if (!d.exists) setMsg("当前会话还没有绑定工作文件夹");
      else setMsg("");
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workDir]);

  // 切换会话 / 切换工作区 → 文件树跟着跳到该工作区的目录
  // ★ 2026-11-30 修「来回闪动」：以前先清空树再加载，
  //   中间那一帧是空树；旧工作区的响应晚回来还会把树顶回去。
  //   现在等新根的目录到手，一次性换根 + 换树 + 清展开态。
  useEffect(() => {
    if (!workDir) return;
    let alive = true;
    const gen = ++genRef.current;
    (async () => {
      setRoot(workDir);
      const r = await ask("files", { path: workDir });
      const d = r?.data;
      if (!alive || gen !== genRef.current) return;
      if (!d) { setMsg("无法读取目录：" + workDir); return; }
      setTreeRoot(d.path);
      setTree({ [d.path]: d.entries || [] });
      setOpen({});
      setProbs(null);
      setMsg(
        !d.exists
          ? "这个工作区目录不存在：" + workDir
          : sandbox
            ? "会话沙盒：" + workDir
            : "",
      );
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workDir]);

  const toggle = async (path) => {
    // ★ 只有"当前这一级"变蓝：点哪个文件夹，哪个才是活动目录
    setActiveDir(path);
    const willOpen = !open[path];
    setOpen((o) => ({ ...o, [path]: willOpen }));
    if (willOpen && !tree[path]) await load(path);
  };

  const openFile = async (e) => {
    // 打开文件时，它的父目录算"当前这一级"
    if (e?.path) setActiveDir(String(e.path).replace(/[\\/][^\\/]+$/, ""));
    const r = await ask("readFile", { path: e.path });
    if (!r?.data) return;
    await ask("fileOpen", { path: e.path });
    onOpenCode({ path: e.path, name: e.name, text: r.data.text || "", tooBig: !!r.data.tooBig, line: e.line || 0 });
  };

  // 树的根：显式记录，不能靠插入顺序猜 ——
  // 那等于「谁先写进去谁就是根」，两个工作区的响应交错时树会来回跳。
  const rootPath = treeRoot || "";

  // 隔离区正在写的文件：按 task worktree → 主工作区相对路径映射成 pending 节点，
  // 让用户看到“文件正在长出来”，但明确标成隔离区，不是真实落盘。
  useEffect(() => {
    const iw = isolatedWrite;
    if (!iw?.path || !iw.root) return;
    const base = rootPath || root || workDir;
    if (!base) return;
    const norm = (p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const rootN = norm(iw.root);
    const pathN = norm(iw.path);
    if (pathN !== rootN && !pathN.startsWith(rootN + "/")) return;
    const rel = String(iw.path).slice(String(iw.root).length).replace(/^[\\/]+/, "");
    if (!rel) return;
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    if (!parts.length) return;
    const join = (a, b) => a.replace(/[\\/]+$/, "") + "\\" + b;
    const rootDir = base.replace(/[\\/]+$/, "");
    setTree((prev) => {
      const next = { ...prev };
      if (!next[rootDir]) next[rootDir] = [];
      let cur = rootDir;
      for (let i = 0; i < parts.length - 1; i++) {
        const abs = join(cur, parts[i]);
        if (!next[cur].some((e) => e.path === abs)) {
          next[cur] = [...next[cur], { name: parts[i], path: abs, dir: true, size: 0 }];
        }
        if (!next[abs]) next[abs] = [];
        cur = abs;
      }
      const fileAbs = join(cur, parts[parts.length - 1]);
      const existing = next[cur].find((e) => e.path === fileAbs);
      if (existing) {
        next[cur] = next[cur].map((e) =>
          e.path === fileAbs ? { ...e, pending: true, pendingAt: Date.now(), size: iw.chars || 0 } : e,
        );
      } else {
        next[cur] = [
          ...next[cur],
          { name: parts[parts.length - 1], path: fileAbs, dir: false, size: iw.chars || 0, pending: true, pendingAt: Date.now() },
        ];
      }
      return next;
    });
    // 展开父目录，让 pending 文件可见
    setOpen((prev) => {
      const next = { ...prev };
      let cur = rootDir;
      for (let i = 0; i < parts.length - 1; i++) {
        cur = join(cur, parts[i]);
        next[cur] = true;
      }
      return next;
    });
  }, [isolatedWrite?.path, isolatedWrite?.root, rootPath, root, workDir]);

  const runCmd = async (cmd, label) => {
    setRunning(label);
    const t0 = Date.now();
    const tick = setInterval(() => setRunOut(label + "… 已 " + Math.round((Date.now() - t0) / 1000) + "s"), 1000);
    setRunOut(label + "… 已 0s");
    const r = await ask("exec", { command: cmd, dir: rootPath });
    clearInterval(tick);
    const out = r?.data?.output || r?.data?.error || "(无输出)";
    setRunOut("[" + Math.round((Date.now() - t0) / 1000) + "s] " + out);
    setProbs(parseProblems(out));
    setRunning("");
  };

  return (
    <>
      <div className="pane-tools fp-rootbar">
        {/* 单行工具栏：目录 + 收起；所有动作在下方一行按钮里，低频动作收进「…」 */}
        <div className="fp-rootline">
          <input
            className="fp-rootinput"
            value={root}
            onChange={(e) => setRoot(e.target.value)}
            placeholder="目录（留空=当前会话工作区）"
            title={root || "目录（留空=当前会话工作区）"}
            spellCheck={false}
          />
          {onClose ? (
            <button className="icon-btn fp-btn fp-close" title="收起面板" onClick={onClose}>
              <FpIcon kind="panel" size={16} />
            </button>
          ) : null}
        </div>

        {isolatedWrite ? (
          /* 隔离区写入状态：一行标题 + 一行文件名，窄面板里也不会被挤成竖排 */
          <div
            className="fp-isolated"
            title={
              `${isolatedWrite.path || ""}\n` +
              "AI 正在隔离区（独立 worktree）里写这个文件，不是直接改工作区；" +
              "任务跑完、校验通过后才会同步回工作区。"
            }
          >
            <div className="fp-iso-row">
              <i aria-hidden="true" />
              <span className="fp-iso-tag">隔离区写入中</span>
              <em className="fp-iso-meta">
                {isolatedWrite.chars ? `${isolatedWrite.chars} 字符` : ""}
                {isolatedWrite.truncated ? " · 预览已截断" : ""}
              </em>
            </div>
            <div className="fp-iso-row">
              <b className="fp-iso-file">{String(isolatedWrite.path || "").split(/[\\/]/).pop()}</b>
              <em className="fp-iso-meta">结束后同步</em>
            </div>
          </div>
        ) : null}

        <div className="fp-actions">
          {/* 这三个按钮以前都「先清空树再加载」→ 中间必然空一帧，闪一下。
              现在统一走 reloadRoot：目录到手后一次性换根 + 换树。 */}
          <button className="icon-btn fp-btn" title="打开目录" onClick={async () => { await reloadRoot(root || null); }}><FpIcon kind="folder" /></button>
          <button className="icon-btn fp-btn" title="上一级" onClick={async () => { const p = rootPath.replace(/[\\/][^\\/]+$/, ""); setRoot(p); await reloadRoot(p); }}><FpIcon kind="up" /></button>
          <button className="icon-btn fp-btn" title="刷新" onClick={async () => { await reloadRoot(rootPath || null); }}><FpIcon kind="refresh" /></button>
          <button
            className="icon-btn fp-btn"
            title="运行当前工作区（自动识别 npm / maven / cargo）"
            disabled={!!running}
            onClick={async () => {
              const r = await ask("fileRun", rootPath ? { path: rootPath } : {});
              if (r?.data?.ok) {
                setRunOut("");
                onToggleTerm && onToggleTerm(true);
              } else {
                setRunOut("启动失败：" + (r?.data?.error || ""));
              }
            }}
          >
            <FpIcon kind="run" size={16} />
          </button>
          <div className="fp-more-wrap">
            <button
              className="icon-btn fp-btn"
              title="更多操作（构建 / 测试 / 停止 / 工作流程 / 终端 / 诊断）"
              onClick={(e) => {
                e.stopPropagation();
                const r = e.currentTarget.getBoundingClientRect();
                const width = 112;
                const left = Math.min(window.innerWidth - width - 8, Math.max(8, r.left + r.width / 2 - width / 2));
                setMorePos({ left, top: r.bottom + 7, arrow: r.left + r.width / 2 - left });
                setMoreOpen((v) => !v);
              }}
            >
              <FpIcon kind="more" />
            </button>
            {moreOpen ? createPortal(
              <div
                className="fp-more fp-more-fixed"
                style={{
                  left: morePos?.left,
                  top: morePos?.top,
                  ["--arrow-x"]: `${morePos?.arrow ?? 66}px`,
                }}
                onClick={(e) => e.stopPropagation()}
                onMouseEnter={() => {
                  if (moreCloseTimer.current) clearTimeout(moreCloseTimer.current);
                }}
                onMouseLeave={() => {
                  if (moreCloseTimer.current) clearTimeout(moreCloseTimer.current);
                  moreCloseTimer.current = setTimeout(() => setMoreOpen(false), 160);
                }}
              >
                <button
                  className="fp-more-item"
                  disabled={!!running}
                  onClick={() => { setMoreOpen(false); runCmd("cargo build -p agentteams-server --release", "构建"); }}
                >
                  <FpIcon kind="build" />
                  构建
                </button>
                <button
                  className="fp-more-item"
                  disabled={!!running}
                  onClick={() => { setMoreOpen(false); runCmd("cargo test -p agentteams-server", "测试"); }}
                >
                  <FpIcon kind="test" />
                  测试
                </button>
                <button
                  className="fp-more-item"
                  onClick={async () => {
                    setMoreOpen(false);
                    const r = await ask("fileStop");
                    setRunOut(r?.data?.ok ? "已停止 pid " + r.data.pid : "没有正在运行的进程");
                  }}
                >
                  <FpIcon kind="stop" />
                  停止
                </button>
                <button
                  className="fp-more-item"
                  onClick={() => { setMoreOpen(false); onToggleTerm && onToggleTerm(); }}
                >
                  <FpIcon kind="term" />
                  终端
                </button>
                <button
                  className="fp-more-item"
                  disabled={!!running}
                  onClick={async () => {
                    setMoreOpen(false);
                    const r = await ask("problems", rootPath ? { path: rootPath } : {});
                    setProbs(r?.data?.problems || []);
                    setProbsOut(r?.data?.output || r?.data?.error || "");
                  }}
                >
                  <FpIcon kind="diagnose" />
                  诊断
                </button>
              </div>,
              document.body,
            ) : null}
          </div>
        </div>
      </div>

      {probs && probs.length ? (
        <div className="fp-problems">
          {probs.slice(0, 30).map((p, i) => (
            <div key={i} className={"fp-prob " + (p.severity || "")}
              style={{ cursor: p.file ? "pointer" : "default" }}
              title={p.file ? "打开 " + p.file : ""}
              onClick={() => p.file && openFile({ path: p.file, name: String(p.file).split(/[\\/]/).pop(), line: p.line || 0 })}
            >
              <span className="fp-prob-pos">{String(p.file || "").split(/[\\/]/).pop()}:{p.line || 0}</span>
              <span className="fp-prob-msg">{p.message || ""}</span>
            </div>
          ))}
        </div>
      ) : null}

      {/* 运行输出统一进下方终端；这里只保留"启动失败"这类必须当场看见的一句话 */}
      {runOut ? (
        <div className="fp-runout">
          <div className="fp-runout-head">
            <span>输出</span>
            <button className="icon-btn" onClick={() => setRunOut("")}>✕</button>
          </div>
          <pre className="fp-runout-body">{runOut}</pre>
        </div>
      ) : null}

      <div className="pane-scroll">
        <TreeRows
          path={rootPath}
          depth={0}
          tree={tree}
          open={open}
          toggle={toggle}
          onOpenFile={openFile}
          activeDir={activeDir}
          probs={probs}
          onContextMenu={(e, path, name, dir) => {
            // ★ 2026-11-21：菜单要**贴着被点的那一行**出现，而不是跟着鼠标飘。
            //   左边缘对齐该行的左边缘（含缩进）→ 行的左半部分被遮住，
            //   右侧留出空白，用户还能看到自己点的是哪个文件。
            const rect = e.currentTarget?.getBoundingClientRect?.();
            const W = 248;
            const H = 430;
            const rowLeft = rect ? rect.left : e.clientX;
            const rowTop = rect ? rect.top : e.clientY;
            const rowBottom = rect ? rect.bottom : e.clientY;
            // 默认在行下方展开；下面放不下就翻到行上方
            let top = rowBottom + 2;
            if (top + H > window.innerHeight - 6) top = Math.max(6, rowTop - H - 2);
            const left = Math.max(6, Math.min(rowLeft, window.innerWidth - W - 6));
            setMenu({ x: left, y: top, path, name, dir });
          }}
        />
        {msg ? <div className="hint" style={{ padding: 12 }}>{msg}</div> : null}
      </div>

      {menu ? createPortal((
        <div className="fp-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          <button onClick={() => opNew("file")}>新建文件…</button>
          <button onClick={() => opNew("dir")}>新建文件夹…</button>
          <div className="fp-menu-sep" />
          <button onClick={opReveal}>
            在文件资源管理器中显示<span className="fp-key">Shift+Alt+R</span>
          </button>
          <button onClick={() => { setMenu(null); onToggleTerm && onToggleTerm(true); }}>
            在集成终端中打开
          </button>
          <div className="fp-menu-sep" />
          <button onClick={() => { setClip({ op: "cut", path: menu.path }); setMenu(null); }}>
            剪切<span className="fp-key">Ctrl+X</span>
          </button>
          <button onClick={() => { setClip({ op: "copy", path: menu.path }); setMenu(null); }}>
            复制<span className="fp-key">Ctrl+C</span>
          </button>
          <button onClick={opPaste} disabled={!clip}>
            粘贴<span className="fp-key">Ctrl+V</span>
          </button>
          <div className="fp-menu-sep" />
          <button onClick={() => { navigator.clipboard?.writeText(menu.path); setMenu(null); }}>
            复制路径<span className="fp-key">Shift+Alt+C</span>
          </button>
          <button
            onClick={() => {
              const relP = rootPath && String(menu.path).startsWith(rootPath)
                ? String(menu.path).slice(rootPath.length).replace(/^[\\/]/, "")
                : menu.path;
              navigator.clipboard?.writeText(relP);
              setMenu(null);
            }}
          >
            复制相对路径
          </button>
          <div className="fp-menu-sep" />
          <button onClick={opRename}>
            重命名…<span className="fp-key">F2</span>
          </button>
          <button className="danger" onClick={opDelete}>
            删除<span className="fp-key">Delete</span>
          </button>
        </div>
      ), document.body) : null}

      {prompt ? createPortal((
        <div className="fp-prompt-mask" onClick={() => setPrompt(null)}>
          <div className="fp-prompt" onClick={(e) => e.stopPropagation()}>
            <div className="fp-prompt-title">{prompt.title}</div>
            <input
              autoFocus
              value={prompt.value}
              placeholder={prompt.kind === "dir" ? "文件夹名" : "文件名（可带扩展名）"}
              onChange={(e) => setPrompt((p) => (p ? { ...p, value: e.target.value } : p))}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitPrompt();
                if (e.key === "Escape") setPrompt(null);
              }}
            />
            <div className="fp-prompt-acts">
              <button onClick={() => setPrompt(null)}>取消</button>
              <button className="primary" onClick={submitPrompt}>确定</button>
            </div>
          </div>
        </div>
      ), document.body) : null}
    </>
  );
}


/** 侧栏代码面板：查看 / 编辑「文件」里点开的文件（Ctrl+S 保存） */