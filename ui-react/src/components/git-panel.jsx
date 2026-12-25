import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ask } from "../bridge.js";
import { FileGlyph } from "./file-tree.jsx";
import { fileMeta } from "../lib/tools.js";

/**
 * Git 面板（2026-12-22）
 *
 * 对标 IDEA 的 Git 工具窗口：分支 + 改动列表（已暂存 / 未暂存 / 未跟踪）
 * + 暂存与取消暂存 + 提交。数据来自后端的结构化 Git RPC（backend-ts/rpc/ide.ts），
 * 不再靠解析 `git status --porcelain` 的文本输出。
 *
 * 写操作（暂存 / 提交 / 切分支）都走后端，后端会做工作区越界检查。
 */

const STATUS_LABEL = {
  M: "修改",
  A: "新增",
  D: "删除",
  R: "重命名",
  C: "复制",
  U: "冲突",
  "?": "未跟踪",
  "": "变更",
};

function statusText(code) {
  return STATUS_LABEL[String(code || "").trim()] || "变更";
}

export function GitPanel({ root = "", rev = 0, onOpenFile, onOpenDiff }) {
  const [state, setState] = useState({ branch: "", staged: [], unstaged: [], untracked: [], clean: true });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [branches, setBranches] = useState([]);
  const [showBranches, setShowBranches] = useState(false);

  const call = useCallback(
    async (cmd, payload = {}) => (await ask(cmd, { root, ...payload }, 20000))?.data || {},
    [root],
  );

  const refresh = useCallback(async () => {
    if (!root) return;
    const r = await call("ideGitStatus");
    if (!r?.ok) {
      setMsg(r?.error || "读不到 git 状态");
      return;
    }
    setState({
      branch: r.branch || "",
      staged: r.staged || [],
      unstaged: r.unstaged || [],
      untracked: r.untracked || [],
      clean: Boolean(r.clean),
    });
  }, [call, root]);

  useEffect(() => {
    void refresh();
  }, [refresh, rev]);

  const loadBranches = useCallback(async () => {
    const r = await call("ideGitBranches");
    setBranches(r?.branches || []);
    setShowBranches(true);
  }, [call]);

  const stage = useCallback(
    async (path, unstage = false) => {
      setBusy(true);
      const r = await call("ideGitStage", { path, unstage });
      setBusy(false);
      setMsg(r?.ok ? (unstage ? "已取消暂存" : "已暂存") : r?.error || "操作失败");
      await refresh();
    },
    [call, refresh],
  );

  const commit = useCallback(async () => {
    const text = message.trim();
    if (!text) {
      setMsg("提交信息不能为空");
      return;
    }
    setBusy(true);
    const r = await call("ideGitCommit", { message: text });
    setBusy(false);
    if (r?.ok) {
      setMessage("");
      setMsg("已提交");
      await refresh();
    } else {
      setMsg(r?.error || "提交失败");
    }
  }, [call, message, refresh]);

  const checkout = useCallback(
    async (name) => {
      setBusy(true);
      const r = await call("ideGitCheckout", { branch: name });
      setBusy(false);
      setShowBranches(false);
      setMsg(r?.ok ? `已切到 ${name}` : r?.error || "切换分支失败");
      await refresh();
    },
    [call, refresh],
  );

  const rows = useMemo(() => {
    const out = [];
    for (const s of state.staged) out.push({ ...s, group: "已暂存", staged: true });
    for (const s of state.unstaged) out.push({ ...s, group: "未暂存", staged: false });
    for (const s of state.untracked) out.push({ ...s, group: "未跟踪", staged: false });
    return out;
  }, [state]);

  let lastGroup = "";

  return (
    <div className="gp">
      <div className="gp-branch">
        <button className="gp-branch-btn" onClick={() => (showBranches ? setShowBranches(false) : void loadBranches())} title="切换分支">
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="5" cy="3.5" r="1.7" />
            <circle cx="5" cy="12.5" r="1.7" />
            <circle cx="11.5" cy="8" r="1.7" />
            <path d="M5 5.2v5.6M6.7 3.8c2.6.3 3.3 2 3.6 3.4M6.7 12.2c2.6-.3 3.3-2 3.6-3.4" />
          </svg>
          <span>{state.branch || "（不是仓库）"}</span>
        </button>
        <button className="gp-refresh" onClick={() => void refresh()} title="刷新">
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
            <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7" />
            <path d="M13.4 2.6v3.1h-3.1" />
          </svg>
        </button>
      </div>

      {showBranches ? (
        <div className="gp-branches">
          {branches.length ? (
            branches.map((b) => (
              <button key={b.name} className={"gp-branch-item" + (b.current ? " on" : "")} onClick={() => void checkout(b.name)}>
                <span>{b.name}</span>
                {b.current ? <i>当前</i> : null}
              </button>
            ))
          ) : (
            <div className="gp-empty">没有其它分支</div>
          )}
        </div>
      ) : null}

      <div className="gp-files">
        {rows.length ? (
          rows.map((r, i) => {
            const meta = fileMeta(r.path.split("/").pop() || r.path);
            const group = r.group !== lastGroup ? r.group : null;
            lastGroup = r.group;
            return (
              <React.Fragment key={`${r.group}:${r.path}:${i}`}>
                {group ? <div className="gp-group">{group}（{rows.filter((x) => x.group === r.group).length}）</div> : null}
                <div className="gp-row">
                  <span className="gp-code" data-sev={r.status === "?" ? "new" : "mod"}>
                    {statusText(r.status)}
                  </span>
                  <button
                    className="gp-name"
                    onClick={() => (onOpenDiff ? onOpenDiff(r.path) : onOpenFile?.(r.path))}
                    title={r.path}
                  >
                    <FileGlyph kind={meta.kind} color={meta.color} size={14} />
                    <span>{r.path.split("/").pop()}</span>
                  </button>
                  <button className="gp-act" disabled={busy} onClick={() => void stage(r.path, r.staged)} title={r.staged ? "取消暂存" : "暂存"}>
                    {r.staged ? "−" : "+"}
                  </button>
                </div>
              </React.Fragment>
            );
          })
        ) : (
          <div className="gp-empty">{state.clean ? "工作区干净，没有改动" : "没有改动"}</div>
        )}
      </div>

      <div className="gp-commit">
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="提交信息…"
          spellCheck={false}
          rows={2}
        />
        <div className="gp-commit-row">
          <span className="gp-msg">{msg}</span>
          <button className="gp-commit-btn" disabled={busy || !message.trim()} onClick={() => void commit()}>
            提交
          </button>
        </div>
      </div>
    </div>
  );
}

export default GitPanel;
