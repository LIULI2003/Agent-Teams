/**
 * 真终端面板（2026-11-09）
 *
 * 后端 /pty（WebSocket + node-pty）跑一个真正的 shell，
 * 这里用 xterm.js 渲染：ANSI 颜色、光标、选区、滚动缓冲、键盘输入全都真实。
 *
 * 与旧「终端」面板的区别：
 *   旧：读 run-*.log 死文本，要手点刷新，不能输入
 *   新：连一个真 PTY，输入即执行，输出实时推送，窗口大小变化会同步给 PTY
 */
import { useEffect, useRef, useState } from "react";
import { Terminal } from "./vendor/xterm/xterm.mjs";
import { FitAddon } from "./vendor/xterm/addon-fit.mjs";
import "./vendor/xterm/xterm.css";

export default function PtyTerminal({ cwd = "", apibase = "", height = 320 }) {
  const boxRef = useRef(null);
  const termRef = useRef(null);
  const fitRef = useRef(null);
  const wsRef = useRef(null);
  const [status, setStatus] = useState("连接中…");
  const [failed, setFailed] = useState("");

  useEffect(() => {
    if (!boxRef.current) return;
    // ★ 初始化整体兜住（2026-11-10）：xterm 是外部编译产物，
    //   一旦在当前环境里抛错，会顺着 React 渲染树把整个应用打白屏。
    //   失败就降级成一行提示，其它界面照常可用。
    let term;
    let fit;
    try {
      term = new Terminal({
        fontSize: 12.5,
        fontFamily: 'ui-monospace, Menlo, Consolas, "Cascadia Mono", monospace',
        cursorBlink: true,
        convertEol: true,
        scrollback: 5000,
        theme: {
          background: "#14171d",
          foreground: "#d7dbe3",
          cursor: "#d7dbe3",
          selectionBackground: "#3b4354",
        },
      });
      fit = new FitAddon();
      term.loadAddon(fit);
      term.open(boxRef.current);
      try {
        fit.fit();
      } catch {
        /* 还没布局好 */
      }
    } catch (e) {
      setFailed(String((e && e.message) || e));
      setStatus("终端不可用");
      return () => {};
    }
    termRef.current = term;
    fitRef.current = fit;

    // 后端地址：优先用传入的；否则从桥接配置里取（浏览器直连模式的 __AT_BRIDGE__）
    const base = String(apibase || (window.__AT_BRIDGE__ && window.__AT_BRIDGE__.url) || "");
    const proto = base.startsWith("https") ? "wss" : "ws";
    const host = String(base)
      .replace(/^https?:\/\//, "")
      .replace(/\/$/, "");
    const url =
      `${proto}://${host}/pty?cwd=${encodeURIComponent(cwd || "")}` +
      `&cols=${term.cols || 100}&rows=${term.rows || 30}`;

    let closed = false;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      term.write(`\r\n\x1b[31m无法连接终端：${String(e && e.message ? e.message : e)}\x1b[0m\r\n`);
      setStatus("连接失败");
      return () => {};
    }
    wsRef.current = ws;

    ws.onopen = () => {
      setStatus("已连接");
      try {
        fit.fit();
        ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
      } catch {
        /* ignore */
      }
    };
    ws.onmessage = (ev) => {
      const data = typeof ev.data === "string" ? ev.data : "";
      if (data.startsWith("{") && data.indexOf('"type":"exit"') > 0) {
        try {
          const m = JSON.parse(data);
          setStatus(`进程已退出（code ${m.code}）`);
          term.write(`\r\n\x1b[90m[进程已退出，code ${m.code}]\x1b[0m\r\n`);
        } catch {
          /* ignore */
        }
        return;
      }
      term.write(data);
    };
    ws.onerror = () => setStatus("连接异常");
    ws.onclose = () => {
      if (!closed) setStatus("已断开");
    };

    const onData = term.onData((d) => {
      try {
        if (ws.readyState === 1) ws.send(d);
      } catch {
        /* ignore */
      }
    });

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      } catch {
        /* ignore */
      }
    });
    if (boxRef.current) ro.observe(boxRef.current);

    return () => {
      closed = true;
      try {
        ro.disconnect();
      } catch {
        /* ignore */
      }
      try {
        onData.dispose();
      } catch {
        /* ignore */
      }
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      try {
        term.dispose();
      } catch {
        /* ignore */
      }
      termRef.current = null;
      wsRef.current = null;
    };
  }, [cwd, apibase]);

  return (
    <div className="pty-wrap">
      <div className="pty-bar">
        <span className={"pty-dot" + (status === "已连接" ? " on" : "")} />
        <span className="pty-status">{status}</span>
        <span className="pty-cwd" title={cwd}>{cwd || "(默认目录)"}</span>
      </div>
      {failed ? (
        <div className="pty-fail">
          <p>内置终端初始化失败，已降级为日志视图。</p>
          <p className="pty-fail-msg">{failed}</p>
          <p className="pty-fail-msg">可以点上面的进程标签查看运行日志。</p>
        </div>
      ) : (
        <div className="pty-box" ref={boxRef} style={{ height }} />
      )}
    </div>
  );
}
