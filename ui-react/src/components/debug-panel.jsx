import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { startDapSession } from "../monaco/dap-session.js";
import { breakpointsFor, clearBreakpoints, getBreakpoints, onBreakpointsChange } from "../lib/debug-state.js";

/**
 * 调试面板（2026-12-22）
 *
 * 对标 IDEA 的调试工具窗口：适配器 + 启动/停止 + 断点 + 变量 + 调用栈 + 输出。
 *
 * 数据流：
 *   断点   ← lib/debug-state.js（Monaco 点左边距和这里共用同一份）
 *   协议   ← monaco/dap-session.js → 主进程 dap-host.js → 调试适配器子进程
 *   事件   → stopped / continued / terminated / output / breakpoint
 *
 * 适配器本身不内置：调试器是「可执行文件 + 参数」，这台机器上装了什么就用什么。
 * 检测列表只是把常见位置扫出来给你一键选，不是白名单限制。
 */

const DEFAULT_ADAPTER = "";

/** 常见调试适配器的候选位置（只是给建议，不是限制）。 */
function detectAdapters() {
  const out = [];
  const add = (label, path, args) => {
    if (path) out.push({ label, path, args: args || [] });
  };
  // vscode-js-debug（Node.js）
  add("Node.js（vscode-js-debug）", "", []);
  return out;
}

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

export function DebugPanel({ root = "", onOpenFile, onClose }) {
  const [adapter, setAdapter] = useState(DEFAULT_ADAPTER);
  const [argsText, setArgsText] = useState("");
  const [state, setState] = useState("idle"); // idle | starting | running | stopped | error
  const [error, setError] = useState("");
  const [output, setOutput] = useState([]);
  const [stack, setStack] = useState([]);
  const [vars, setVars] = useState([]);
  const [threadId, setThreadId] = useState(0);
  const [bps, setBps] = useState(getBreakpoints());
  const [candidates] = useState(detectAdapters);
  const clientRef = useRef(null);
  const outputRef = useRef(null);

  useEffect(() => onBreakpointsChange((next) => setBps([...next])), []);

  // 输出自动滚到底
  useEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);

  const log = useCallback((kind, text) => {
    setOutput((prev) => [...prev.slice(-500), { kind, text: String(text ?? ""), at: Date.now() }]);
  }, []);

  /** 把当前所有断点推给适配器（按文件分组）。 */
  const syncBreakpoints = useCallback(async (client, list) => {
    const byFile = new Map();
    for (const b of list) {
      const key = b.path;
      if (!byFile.has(key)) byFile.set(key, []);
      byFile.get(key).push(b);
    }
    for (const [path, list2] of byFile.entries()) {
      try {
        await client.request("setBreakpoints", {
          source: { path },
          breakpoints: list2.map((b) => ({
            line: b.line,
            condition: b.condition || undefined,
          })),
        });
      } catch (e) {
        log("error", `设置断点失败 ${path}：${e?.message || e}`);
      }
    }
  }, [log]);

  /** 暂停后拉调用栈和变量。 */
  const pullStopped = useCallback(async (client, tid) => {
    try {
      const threads = await client.request("threads");
      const list = threads?.threads || [];
      const t = list.find((x) => x.id === tid) || list[0];
      const useId = t?.id ?? tid;
      setThreadId(useId);
      if (!useId) return;
      const st = await client.request("stackTrace", { threadId: useId, startFrame: 0, levels: 30 });
      setStack(st?.stackFrames || []);
      const top = st?.stackFrames?.[0];
      if (!top) {
        setVars([]);
        return;
      }
      const scopes = await client.request("scopes", { frameId: top.id });
      const next = [];
      for (const sc of scopes?.scopes || []) {
        const res = await client.request("variables", { variablesReference: sc.variablesReference });
        next.push({
          name: sc.name,
          variables: (res?.variables || []).map((v) => ({
            name: v.name,
            value: v.value,
            type: v.type,
            childrenReference: v.variablesReference,
          })),
        });
      }
      setVars(next);
    } catch (e) {
      log("error", `读取调用栈失败：${e?.message || e}`);
    }
  }, [log]);

  const handleEvent = useCallback(async (method, params) => {
    if (method === "output") {
      log(params?.category || "console", params?.output || "");
      return;
    }
    if (method === "initialized") {
      log("system", "适配器就绪，配置断点…");
      const client = clientRef.current;
      if (!client) return;
      await syncBreakpoints(client, getBreakpoints());
      try {
        await client.request("configurationDone", {});
      } catch (e) {
        log("error", `configurationDone 失败：${e?.message || e}`);
      }
      return;
    }
    if (method === "stopped") {
      setState("stopped");
      const reason = params?.reason || "暂停";
      const text = params?.text ? `${reason}（${params.text}）` : reason;
      log("system", `已暂停：${text}`);
      const client = clientRef.current;
      if (client) await pullStopped(client, params?.threadId);
      return;
    }
    if (method === "continued") {
      setState("running");
      setStack([]);
      setVars([]);
      log("system", "继续运行");
      return;
    }
    if (method === "terminated" || method === "exited") {
      setState("idle");
      setStack([]);
      setVars([]);
      log("system", "调试进程已结束");
    }
  }, [log, pullStopped, syncBreakpoints]);

  const start = useCallback(async () => {
    if (!adapter.trim()) {
      setError("先填一个调试适配器的可执行文件路径");
      setState("error");
      return;
    }
    setError("");
    setOutput([]);
    setState("starting");
    try {
      const args = argsText
        .split(/\s+/)
        .map((x) => x.trim())
        .filter(Boolean);
      const { client } = await startDapSession(
        { adapter: adapter.trim(), args, cwd: root || undefined, adapterID: "agentteams" },
        { onEvent: handleEvent, onExit: (info) => {
            setState("idle");
            log("system", info?.error ? `适配器退出：${info.error}` : "适配器已退出");
          } },
      );
      clientRef.current = client;
      setState("running");
      log("system", "适配器已连接，发起启动…");
      try {
        await client.request("launch", { cwd: root || undefined, __sessionId: "agentteams" });
      } catch (e) {
        log("error", `启动失败：${e?.message || e}`);
      }
    } catch (e) {
      setState("error");
      setError(String(e?.message || e));
      log("error", String(e?.message || e));
    }
  }, [adapter, argsText, handleEvent, log, root]);

  const stop = useCallback(async () => {
    const client = clientRef.current;
    if (!client) return;
    try {
      await client.request("disconnect", { terminateDebuggee: true });
    } catch {
      /* 适配器可能已经走了 */
    }
    try {
      client.dispose();
    } catch {
      /* ignore */
    }
    clientRef.current = null;
    setState("idle");
    setStack([]);
    setVars([]);
    log("system", "已断开");
  }, [log]);

  const step = useCallback(async (command) => {
    const client = clientRef.current;
    if (!client || !threadId) return;
    try {
      await client.request(command, { threadId });
    } catch (e) {
      log("error", `单步失败：${e?.message || e}`);
    }
  }, [log, threadId]);

  const resume = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !threadId) return;
    try {
      await client.request("continue", { threadId });
    } catch (e) {
      log("error", `继续失败：${e?.message || e}`);
    }
  }, [log, threadId]);

  // 断点变化时推给适配器（正在调试才有意义）
  useEffect(() => {
    const client = clientRef.current;
    if (!client) return;
    void syncBreakpoints(client, bps);
  }, [bps, syncBreakpoints]);

  const statusLabel = {
    idle: "未启动",
    starting: "启动中…",
    running: "运行中",
    stopped: "已暂停",
    error: "出错",
  }[state];

  const bpRows = useMemo(() => {
    const out = [];
    for (const b of bps) {
      const file = b.path.split("\\").pop();
      out.push({ ...b, file });
    }
    return out;
  }, [bps]);

  return (
    <div className="dbg">
      <div className="dbg-bar">
        <input
          className="dbg-adapter"
          value={adapter}
          onChange={(e) => setAdapter(e.target.value)}
          placeholder="调试适配器可执行文件（如 python / node 适配器路径）"
          spellCheck={false}
        />
        <input
          className="dbg-args"
          value={argsText}
          onChange={(e) => setArgsText(e.target.value)}
          placeholder="参数（可空）"
          spellCheck={false}
        />
        {state === "idle" || state === "error" ? (
          <button className="dbg-btn primary" onClick={() => void start()}>
            启动
          </button>
        ) : (
          <>
            <button className="dbg-btn" disabled={state !== "stopped"} onClick={() => void resume()}>
              继续
            </button>
            <button className="dbg-btn" disabled={state !== "stopped"} onClick={() => void step("next")}>
              跳过
            </button>
            <button className="dbg-btn" disabled={state !== "stopped"} onClick={() => void step("stepIn")}>
              步入
            </button>
            <button className="dbg-btn" disabled={state !== "stopped"} onClick={() => void step("stepOut")}>
              步出
            </button>
            <button className="dbg-btn danger" onClick={() => void stop()}>
              停止
            </button>
          </>
        )}
        <span className={"dbg-status " + state}>{statusLabel}</span>
        <button className="dbg-close" onClick={() => onClose?.()} title="收起调试面板">
          ✕
        </button>
      </div>

      {error ? <div className="dbg-error">{error}</div> : null}
      {candidates.length ? (
        <div className="dbg-cands">
          检测到的适配器：
          {candidates.map((c) => (
            <button key={c.path} className="dbg-cand" onClick={() => setAdapter(c.path)}>
              {c.label}
            </button>
          ))}
        </div>
      ) : null}

      <div className="dbg-body">
        <section className="dbg-col">
          <div className="dbg-col-title">
            <span>断点（{bpRows.length}）</span>
            {bpRows.length ? (
              <button
                className="dbg-clear-bp"
                onClick={() => {
                  clearBreakpoints();
                  log("system", "已清空断点");
                }}
                title="清空所有断点"
              >
                清空
              </button>
            ) : null}
          </div>
          <div className="dbg-list">
            {bpRows.length ? (
              bpRows.map((b) => (
                <button
                  key={`${b.path}:${b.line}`}
                  className="dbg-bp"
                  onClick={() => onOpenFile?.(b.path, b.line)}
                  title={`${b.path}:${b.line}`}
                >
                  <i className="dbg-dot" />
                  <span className="dbg-bp-file">{b.file}</span>
                  <span className="dbg-bp-line">:{b.line}</span>
                </button>
              ))
            ) : (
              <div className="dbg-empty">在编辑器左边距点一下就能加断点</div>
            )}
          </div>
        </section>

        <section className="dbg-col">
          <div className="dbg-col-title">调用栈</div>
          <div className="dbg-list">
            {stack.length ? (
              stack.map((f) => (
                <button
                  key={f.id}
                  className="dbg-frame"
                  onClick={() => onOpenFile?.(f.source?.path, (f.line ?? 0) + 1)}
                  title={f.source?.path || ""}
                >
                  <span className="dbg-frame-name">{f.name || "(匿名)"}</span>
                  <span className="dbg-frame-loc">
                    {f.source?.name || ""}
                    {Number.isFinite(f.line) ? `:${f.line + 1}` : ""}
                  </span>
                </button>
              ))
            ) : (
              <div className="dbg-empty">暂停后显示调用栈</div>
            )}
          </div>
        </section>

        <section className="dbg-col">
          <div className="dbg-col-title">变量</div>
          <div className="dbg-list">
            {vars.length ? (
              vars.map((sc) => (
                <div key={sc.name} className="dbg-scope">
                  <div className="dbg-scope-name">{sc.name}</div>
                  {sc.variables.map((v) => (
                    <div key={v.name} className="dbg-var">
                      <span className="dbg-var-name">{v.name}</span>
                      <span className="dbg-var-value">{v.value}</span>
                    </div>
                  ))}
                </div>
              ))
            ) : (
              <div className="dbg-empty">暂停后显示变量</div>
            )}
          </div>
        </section>

        <section className="dbg-col grow">
          <div className="dbg-col-title">输出</div>
          <div className="dbg-output" ref={outputRef}>
            {output.length ? (
              output.map((o, i) => (
                <div key={i} className={"dbg-line " + o.kind}>
                  {o.text}
                </div>
              ))
            ) : (
              <div className="dbg-empty">调试器的输出会出现在这里</div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export default DebugPanel;
