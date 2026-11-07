import React, { useEffect, useState } from "react";
import { ask } from "./bridge.js";

// 文件和代码面板：数据全部来自引擎工具（list_dir / read_file / write_file / git_diff）
export default function FilePanel({ onClose }) {
  const [dir, setDir] = useState("");
  const [entries, setEntries] = useState([]);
  const [file, setFile] = useState("");
  const [text, setText] = useState("");
  const [msg, setMsg] = useState("");
  const [git, setGit] = useState("");

  const run = async (name, input, root) =>
    (await ask("tool", { name, root: root ?? dir, input }))?.data || {};

  const splitLines = (raw) =>
    String(raw || "")
      .split("\n")
      .map((x) => x.trim())
      .filter((x) => x && x !== ".")
      .slice(0, 500);

  const load = async () => {
    const r = await run("list_dir", { path: "." });
    const list = splitLines(r.text);
    setEntries(list);
    setMsg(list.length ? list.length + " 项" : r.text || "空目录/无法读取");
  };

  useEffect(() => {
    (async () => {
      const w = (await ask("workspace"))?.data || {};
      setDir(w.path || "");
      if (!w.path) {
        setMsg("当前会话没绑工作区，请在上面输入目录");
        return;
      }
      if (!w.exists) {
        setMsg("工作区目录不存在：" + w.path);
        return;
      }
      const r = await run("list_dir", { path: "." }, w.path);
      const list = splitLines(r.text);
      setEntries(list);
      setMsg(list.length + " 项");
    })();
  }, []);

  const openFile = async (name) => {
    const r = await run("read_file", { path: name });
    setFile(name);
    setText(r.text || "");
    setMsg(String(r.text || "").startsWith("error") ? r.text : "");
  };

  const save = async () => {
    const r = await run("write_file", { path: file, content: text });
    setMsg(String(r.text || "").startsWith("error") ? r.text : "已保存 " + file);
  };

  return (
    <div className="sheet fp-sheet">
      <div className="sheet-head">
        <span className="sheet-title">文件和代码</span>
        <button className="send ghost tiny" onClick={onClose}>✕</button>
      </div>
      <div className="fp-dir">
        <input value={dir} onChange={(e) => setDir(e.target.value)} placeholder="目录（留空用当前会话工作区）" />
        <button className="send tiny" onClick={load}>列出</button>
        <button className="send ghost tiny" onClick={async () => setGit((await run("git_diff", {})).text || "")}>
          Git diff
        </button>
      </div>
      <div className="fp-body">
        <div className="fp-list">
          {entries.map((n) => (
            <button key={n} className="fp-item" onClick={() => (n.endsWith("/") ? null : openFile(n))}>
              {n.endsWith("/") ? "▸ " : "· "}{n}
            </button>
          ))}
          {!entries.length && <p className="hint">{msg || "（空）"}</p>}
        </div>
        <div className="fp-main">
          <div className="fp-file">{file || "未选择文件"}</div>
          <textarea className="fp-code" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
          <div className="row">
            <button className="send tiny" onClick={save} disabled={!file}>保存</button>
            <span className="hint" style={{ flex: 1 }}>{msg}</span>
          </div>
          {git ? <pre className="fp-git">{git}</pre> : null}
        </div>
      </div>
    </div>
  );
}