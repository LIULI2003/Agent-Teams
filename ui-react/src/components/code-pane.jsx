/**
 * 代码区（2026-11-22 从 main.jsx 抽出，原 6650-7004 行）
 *
 * 文件标签 + 只读代码视图 + 空状态提示。
 * 依赖：ask（bridge.js）、highlightCode（highlight.js）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { highlightCode } from "../highlight.js";
import { looksBinary } from "../monaco/languages.js";

export function CodePane({ file, onOpenCode, onOpenFile, rev = 0, chromeless = false }) {
  const [html, setHtml] = useState("");
  const [msg, setMsg] = useState("");
  const [hover, setHover] = useState(null);   // {x,y,text}
  const [diags, setDiags] = useState([]);   // LSP 诊断：按行显示红黄标记
  const [comps, setComps] = useState(null);   // {x,y,items}
  const ref = useRef(null);
  const hoverTimer = useRef(null);
  const scrollRef = useRef(null);        // 代码区滚动容器
  const stickRef = useRef(true);         // 是否贴着底部（用户往上翻就停止跟随）

  // 引擎刚改过文件 → 重新读盘并重新高亮
  useEffect(() => {
    if (!rev || !file?.path) return;
    let alive = true;
    (async () => {
      const r = await ask("readFile", { path: file.path });
      const t = r?.data?.text;
      if (alive && typeof t === "string") {
        await fetchHtml(t);
        setMsg("已更新 · " + new Date().toLocaleTimeString().slice(0, 5));
        setTimeout(() => setMsg(""), 2000);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev]);

  // 本地转义 + 本地高亮。
  // 以前这里每次流式更新都把全文发回后端要一次，是纯粹的 IPC + JSON 往返开销，
  // 文件越大越明显（O(N²)）。本地做，零往返。
  //
  // 高亮也补回来了：Rust 版后端有一条 highlight 命令，走 claw 渲染器把
  // ANSI 颜色转成带颜色的 span。换成 TS 后端后那条链路没了，代码区域变成
  // 一片纯黑。现在前端本地跑 highlight.js，零往返也带颜色。
  const escapeHtml = useCallback((s) =>
    String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"), []);

  // 超过这个体积就不做语法高亮：highlight.js 是逐 token 解析，
  // 大文件每次流式刷新都要重算一遍，会把主线程拖住。纯转义保底，至少不卡。
  const HL_MAX = 200 * 1024;

  const fetchHtml = useCallback(async (text) => {
    if (!file) return;
    // 二进制不渲染：utf8 解出来全是替换字符，画出来就是用户看到的那一屏乱码。
    if (looksBinary(text)) { setHtml(""); return; }
    const lang = String(file.name || "").split(".").pop().toLowerCase();
    const body = String(text ?? "");
    let inner;
    if (body.length <= HL_MAX) {
      const hl = highlightCode(body, lang);
      inner = hl === null ? escapeHtml(body) : hl;
    } else {
      inner = escapeHtml(body);
    }
    setHtml(`<pre class="code-block"><code class="language-${lang}">${inner}</code></pre>`);
  }, [file?.path, escapeHtml]);

  // 窗口回到前台 → 再读一次盘（2026-12-22）。
  // 文件被外部编辑器（OpenIDEA / VS Code…）改过之后切回来，这里才看得到新内容。
  // 注意：这个 effect 必须放在 fetchHtml 定义之后 —— 依赖数组在渲染期求值，
  // 引用还没初始化的 const 会踩 TDZ。
  useEffect(() => {
    if (!file?.path) return undefined;
    let alive = true;
    let timer = null;
    let lastCheck = 0;
    const check = () => {
      if (!alive) return;
      // 连着切窗口时别把磁盘读爆了：两次之间至少隔 1.5 秒
      const now = Date.now();
      if (now - lastCheck < 1500) return;
      lastCheck = now;
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        timer = null;
        try {
          const r = await ask("readFile", { path: file.path });
          const t = r?.data?.text;
          if (!alive || typeof t !== "string") return;
          if (t === (file.text || "")) return;
          await fetchHtml(t);
          setMsg("已同步外部修改 · " + new Date().toLocaleTimeString().slice(0, 5));
          setTimeout(() => setMsg(""), 2000);
        } catch {
          /* 读盘失败不打扰用户 */
        }
      }, 350);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.path, fetchHtml]);

  // 流式写入：正文在变但路径没变 → 单独重新渲染（否则界面停在第一帧）
  const liveText = file?.live ? file.text || "" : null;
  // 已经渲染到哪了：流式正文只会变长，记住长度就能只渲染新增的一段
  const renderedRef = useRef(0);
  useEffect(() => {
    if (liveText === null) return;
    // 换文件了（或不是流式）：从头渲染
    if (liveText.length < renderedRef.current) renderedRef.current = 0;
    const from = renderedRef.current;
    if (from === liveText.length) return;
    let alive = true;
    // 节流：正文可能一秒钟推来几十次，逐次渲染会拖慢界面。
    // 120ms 是权衡：比 90ms 少一半的渲染次数，又不至于让肉眼觉得卡。
    const timer = setTimeout(async () => {
      if (!alive) return;
      await fetchHtml(liveText);
      if (alive) renderedRef.current = liveText.length;
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveText]);

  // 流式追加时自动滚到底部：跟着代码一起"长"
  // 用户主动往上翻就不跟随了（stickRef 变 false），免得抢走阅读位置
  useEffect(() => {
    if (liveText === null) return;
    const el = scrollRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [liveText, html]);

  // 监听滚动：判断用户是否还贴着底部
  const onCodeScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickRef.current = gap < 40;
  };

  useEffect(() => {
    if (!file) return;
    // 换文件了：重新贴着底部跟随
    stickRef.current = true;
    fetchHtml(file.text || "");
    if (looksBinary(file.text || "")) {
      // 二进制：不做高亮、不跑诊断（把乱码文本塞给语言服务器没意义），也不留「诊断中…」的提示。
      setDiags([]);
      setMsg("");
      return;
    }
    // 打开即诊断：先给个提示，再把 LSP 结果填进来
    setMsg("诊断中…");
    (async () => {
      const r = await ask("lsp", { action: "diagnostics", file: file.path, text: file.text || "" });
      const out = r?.data?.result;
      const items = (out && out.items) || [];
      const mapped = items
        .map((d) => ({
          line: ((d.range && d.range.start && d.range.start.line) || 0) + 1,
          severity: d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info",
          message: d.message || "",
        }))
        .filter((d) => d.line > 0);
      setDiags(mapped);
      setMsg(mapped.length ? mapped.length + " 条诊断" : "");
      setTimeout(() => setMsg(""), 2500);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.path]);

  /** 当前光标在代码里的绝对偏移 + 行列（1-based） */
  const caret = () => {
    const pre = ref.current;
    if (!pre) return null;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!pre.contains(range.startContainer)) return null;
    const before = range.cloneRange();
    before.selectNodeContents(pre);
    before.setEnd(range.startContainer, range.startOffset);
    const text = before.toString();
    const offset = text.length;
    const upto = (pre.innerText || "").slice(0, offset);
    const line = upto.split("\n").length;
    const col = offset - upto.lastIndexOf("\n");
    return { offset, line, col };
  };

  /** 鼠标位置 → 行列（用于悬停） */
  const pointToPos = (x, y) => {
    const pre = ref.current;
    if (!pre) return null;
    let range = null;
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(x, y);
    if (!range) return null;
    const before = range.cloneRange();
    before.selectNodeContents(pre);
    before.setEnd(range.startContainer, range.startOffset);
    const offset = before.toString().length;
    const upto = (pre.innerText || "").slice(0, offset);
    return { offset, line: upto.split("\n").length, col: offset - upto.lastIndexOf("\n") };
  };

  const doHover = async (x, y) => {
    const pos = pointToPos(x, y);
    if (!pos || !file) return setHover(null);
    const r = await ask("lsp", { action: "hover", file: file.path, line: pos.line, column: pos.col });
    const res = r?.data?.result;
    const val = res?.result?.contents?.value || res?.contents?.value || (typeof res?.contents === "string" ? res.contents : "");
    if (!val) return setHover(null);
    setHover({ x, y, text: val });
  };

  const doDefinition = async () => {
    const pos = caret();
    if (!pos || !file) return;
    const r = await ask("lsp", { action: "definition", file: file.path, line: pos.line, column: pos.col });
    const res = r?.data?.result;
    const out = res?.result ?? res;
    const loc = Array.isArray(out) ? out[0] : out;
    if (!loc) return setMsg("没有找到定义");
    const uri = loc.targetUri || loc.uri || "";
    const line = (loc.targetRange || loc.range)?.start?.line ?? 0;
    const path = decodeURIComponent(String(uri).replace(/^file:\/\/\/?/, "")).replace(/\//g, "\\");
    const rd = await ask("readFile", { path });
    if (!rd?.data) return setMsg("无法打开定义所在文件");
    await ask("fileOpen", { path });
    if (onOpenFile) onOpenFile({ path, name: path.split(/[\\/]/).pop(), text: rd.data.text || "", tooBig: false, line: line + 1 });
  };

  const doCompletion = async () => {
    const pos = caret();
    if (!pos || !file) return;
    const r = await ask("lsp", { action: "completion", file: file.path, line: pos.line, column: pos.col });
    const res = r?.data?.result;
    const out = res?.result ?? res;
    const items = Array.isArray(out) ? out : out?.items || [];
    if (!items.length) return setMsg("没有补全项");
    const sel = window.getSelection();
    const rect = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
    setComps({
      x: rect ? rect.left : 120,
      y: rect ? rect.bottom + 4 : 120,
      items: items.slice(0, 50).map((it) => ({ label: it.label, insert: it.insertText || it.label, detail: it.detail || "" })),
    });
  };

  const insertCompletion = (it) => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(it.insert);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    setComps(null);
  };

  const runDiagnostics = useCallback(async (text) => {
    if (!file) return;
    const r = await ask("lsp", { action: "diagnostics", file: file.path, text });
    const out = r?.data?.result;
    const items = (out && out.items) || [];
    const mapped = items.map((d) => {
      const sev = d.severity === 1 ? "error" : d.severity === 2 ? "warning" : "info";
      const line = (d.range?.start?.line ?? 0) + 1;
      return { line, severity: sev, message: d.message || "" };
    }).filter((d) => d.line > 0);
    setDiags(mapped);
  }, [file?.path]);

  const save = async () => {
    if (!ref.current) return;
    const text = (ref.current.innerText || "").replace(/\u00a0/g, " ");
    // ★ 2026-11-21 修：以前只传 text，后端拿不到 path 就一律回 "没有当前文件" ——
    //   文件区的保存其实一直是坏的（改完永远写不回磁盘）。这里补上当前文件路径，
    //   fileSave 是直接 writeFileSync 到工作区的真实文件。
    if (!file?.path) {
      setMsg("保存失败：没有当前文件");
      setTimeout(() => setMsg(""), 1500);
      return;
    }
    const r = await ask("fileSave", { path: file.path, text });
    const ok = r?.data?.ok;
    setMsg(ok ? "已保存" : "保存失败：" + (r?.data?.error || "未知错误"));
    setTimeout(() => setMsg(""), 1500);
    if (ok) {
      await fetchHtml(text);
      runDiagnostics(text);   // 保存后自动诊断（对应 C# 的 ScheduleDiagnostics）
    }
  };

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); save(); }
      if ((e.ctrlKey || e.metaKey) && e.key === " ") { e.preventDefault(); doCompletion(); }
      if (e.key === "F12") { e.preventDefault(); doDefinition(); }
      if (e.key === "Escape") { setComps(null); setHover(null); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!file) {
    return <div className="empty" style={{ padding: 16, textAlign: "center" }}>在「文件」里点一个文件，代码会显示在这里</div>;
  }

  const shownText = file?.live ? file.text || "" : file?.text || "";
  const binary = !file?.tooBig && looksBinary(shownText);
  const lineCount = chromeless && !file?.tooBig && !binary ? Math.max(1, shownText.split("\n").length) : 0;

  return (
    <>
      {!chromeless ? <div className="pane-tools">
        <span className="pane-file" title={file.path}>{file.name}</span>
        {file.live ? (
          <span className="live-badge" title="AI 正在写入这个文件，内容会实时刷新">
            <span className="live-dot" />实时生成中
          </span>
        ) : null}
        {file.truncated ? (
          <span className="live-truncated" title="单文件实时预览有上限，完整内容以落盘文件为准">
            预览已截断{file.chars ? ` · ${file.chars} 字符` : ""}
          </span>
        ) : null}
        <span className={"hint" + (msg.startsWith("保存失败") ? " bad" : "")}>
          {msg || (binary ? "二进制文件 · 只读" : file.line ? "第 " + file.line + " 行 · 可直接编辑" : "直接改 · Ctrl+S 保存 · Ctrl+Space 补全 · F12 跳转")}
        </span>
      </div> : null}
      <div className={"pane-scroll code-scroll-wrap" + (lineCount ? " has-line-numbers" : "")} ref={scrollRef} onScroll={onCodeScroll}>
        {lineCount ? (
          <div className="code-line-numbers" aria-hidden="true">
            {Array.from({ length: lineCount }, (_, i) => <span key={i}>{i + 1}</span>)}
          </div>
        ) : null}
        {diags.length ? (
          <div className="code-gutter">
            {diags.map((d, i) => (
              <span
                key={i}
                className={"gut-mark " + d.severity}
                style={{ top: (d.line - 1) * 20 }}
                title={d.severity + " 第 " + d.line + " 行: " + d.message}
              />
            ))}
          </div>
        ) : null}
        {file.tooBig ? (
          <div className="empty">文件过大，暂不支持编辑</div>
        ) : binary ? (
          <div className="empty">二进制文件，无法预览</div>
        ) : (
          <pre
            ref={ref}
            className="code-pre code-hl code-live"
            contentEditable
            suppressContentEditableWarning
            spellCheck={false}
            onBlur={save}
            onMouseMove={(e) => {
              if (hoverTimer.current) clearTimeout(hoverTimer.current);
              const { clientX, clientY } = e;
              hoverTimer.current = setTimeout(() => doHover(clientX, clientY), 600);
            }}
            onMouseLeave={() => { setHover(null); if (hoverTimer.current) clearTimeout(hoverTimer.current); }}
            onMouseDown={(e) => { if (e.ctrlKey) { e.preventDefault(); } }}
            onClick={(e) => { if (e.ctrlKey) doDefinition(); }}
            onKeyDown={(e) => {
              if (e.key === "Tab") { e.preventDefault(); document.execCommand("insertText", false, "    "); }
            }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </div>
      {diags.length ? (
        <div className="code-diag-list">
          {diags.slice(0, 12).map((d, i) => (
            <div key={i} className={"code-diag " + d.severity}>
              <span className="code-diag-pos">第 {d.line} 行</span>
              <span className="code-diag-msg">{d.message}</span>
            </div>
          ))}
        </div>
      ) : null}
      {hover ? (
        <div className="lsp-hover" style={{ left: Math.min(hover.x, window.innerWidth - 460), top: hover.y + 14 }}>
          <pre>{hover.text.slice(0, 1200)}</pre>
        </div>
      ) : null}
      {comps ? (
        <div className="lsp-comps" style={{ left: Math.min(comps.x, window.innerWidth - 320), top: comps.y }}>
          {comps.items.map((it, k) => (
            <button key={k} className="lsp-comp" onClick={() => insertCompletion(it)} title={it.detail}>
              <span className="lsp-comp-label">{it.label}</span>
              <span className="lsp-comp-detail">{it.detail}</span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}



/** 概览：点击「概览」按钮原位展开为悬浮数据卡（FLIP 内联 px + 科技感粒子面板） */
