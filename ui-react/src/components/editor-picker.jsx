/**
 * 外部编辑器选择器（2026-12-19）
 *
 * 照参考图做成「图标 + 下拉箭头」的胶囊：点开是主进程探到的编辑器列表，
 * 底部有「选择编辑器…」让主进程弹原生对话框挑一个 .exe。
 *
 * 渲染进程只拿得到 id 和人话名，可执行文件路径留在主进程（editors.js）；
 * 浏览器里没有 window.agentTeams.editor，这个胶囊直接不渲染。
 */
import { useEffect, useRef, useState } from "react";

const STORE_KEY = "at.editorId";

function readPicked() {
  try {
    return window.localStorage?.getItem(STORE_KEY) || "";
  } catch {
    return "";
  }
}

export default function EditorPicker({ target = "" }) {
  const bridge = typeof window !== "undefined" ? window.agentTeams?.editor : null;
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(readPicked);
  const [msg, setMsg] = useState("");
  const boxRef = useRef(null);

  useEffect(() => {
    if (!bridge) return undefined;
    let alive = true;
    bridge
      .list()
      .then((r) => {
        if (alive) setItems(Array.isArray(r) ? r : []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [bridge]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!boxRef.current?.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!bridge) return null;

  const cur = items.find((it) => it.id === picked) || items[0] || null;
  const remember = (id) => {
    setPicked(id);
    try {
      window.localStorage?.setItem(STORE_KEY, id);
    } catch {
      /* 记不住就算了 */
    }
  };

  const choose = async (it) => {
    setOpen(false);
    remember(it.id);
    const r = await bridge.open(it.id, target).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
    setMsg(r && r.ok === false ? r.error || "打开失败" : "");
  };

  const pickFile = async () => {
    setOpen(false);
    const r = await bridge.choose().catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
    if (r && r.ok) {
      remember(r.id);
      setMsg("");
      const list = await bridge.list().catch(() => []);
      setItems(Array.isArray(list) ? list : []);
    } else if (!r || !r.canceled) {
      setMsg((r && r.error) || "没选成");
    }
  };

  return (
    <div className="ed-pick" ref={boxRef}>
      <button
        type="button"
        className="ed-pill"
        title={cur ? `用 ${cur.label} 打开当前工作区` : "选择外部编辑器"}
        aria-label="选择外部编辑器"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8.6 7.6 4.2 12l4.4 4.4M15.4 7.6 19.8 12l-4.4 4.4M13.4 5.6l-2.8 12.8" />
        </svg>
        <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
        </svg>
      </button>
      {open ? (
        <div className="ed-menu" role="menu" aria-label="选择外部编辑器">
          {items.map((it) => (
            <button
              key={it.id}
              type="button"
              role="menuitem"
              className={"ed-item" + (it.id === (cur && cur.id) ? " on" : "")}
              onClick={() => choose(it)}
            >
              <span>{it.label}</span>
              {it.id === (cur && cur.id) ? <span className="ed-item-on">当前</span> : null}
            </button>
          ))}
          {!items.length ? <span className="ed-empty">没找到已装的编辑器</span> : null}
          <button type="button" role="menuitem" className="ed-item" onClick={pickFile}>
            <span>选择编辑器…</span>
          </button>
          {msg ? <span className="ed-empty">{msg}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
