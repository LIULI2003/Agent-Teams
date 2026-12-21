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
import { connectEvents } from "./bridge.js";

export default function PtyTerminal({ cwd = "", apibase = "", height = 320 }) {
  const boxRef = useRef(null);
  const termRef = useRef(null);
  const fitRef = useRef(null);
  const wsRef = useRef(null);
  const [status, setStatus] = useState("连接中…");
  const [failed, setFailed] = useState("");

  const terminalTheme = (dark) =>
    dark
      ? {
          background: "#0e0e0e",
          foreground: "#eeeeeb",
          cursor: "#eeeeeb",
          cursorAccent: "#0e0e0e",
          selectionBackground: "#31312d",
          selectionForeground: "#eeeeeb",
          black: "#000000",
          red: "#cd3131",
          green: "#0dbc79",
          yellow: "#e5e510",
          blue: "#2472c8",
          magenta: "#bc3fbc",
          cyan: "#11a8cd",
          white: "#e5e5e5",
          brightBlack: "#666666",
          brightRed: "#f14c4c",
          brightGreen: "#23d18b",
          brightYellow: "#f5f543",
          brightBlue: "#3b8eea",
          brightMagenta: "#d670d6",
          brightCyan: "#29b8db",
          brightWhite: "#e5e5e5",
        }
      : {
          background: "#ffffff",
          foreground: "#141414",
          cursor: "#141414",
          cursorAccent: "#ffffff",
          selectionBackground: "#dfdfdf",
          selectionForeground: "#141414",
          black: "#141414",
          red: "#cf222e",
          green: "#116329",
          yellow: "#7d4e00",
          blue: "#0969da",
          magenta: "#8250df",
          cyan: "#1b7c83",
          white: "#f6f8fa",
          brightBlack: "#6e7781",
          brightRed: "#a40e26",
          brightGreen: "#1a7f37",
          brightYellow: "#9a6700",
          brightBlue: "#218bff",
          brightMagenta: "#a475f9",
          brightCyan: "#3192aa",
          brightWhite: "#ffffff",
        };

  useEffect(() => {
    if (!boxRef.current) return;
    // ★ 初始化整体兜住（2026-11-10）：xterm 是外部编译产物，
    //   一旦在当前环境里抛错，会顺着 React 渲染树把整个应用打白屏。
    //   失败就降级成一行提示，其它界面照常可用。
    let term;
    let fit;
    try {
      term = new Terminal({
        // VS Code 终端默认：13px / 1.2 行高 / 块光标 / Dark+ 调色板
        fontSize: 13,
        fontFamily: 'Consolas, "Cascadia Mono", "Courier New", Menlo, monospace',
        lineHeight: 1.2,
        letterSpacing: 0,
        cursorBlink: true,
        cursorStyle: "block",
        convertEol: true,
        scrollback: 5000,
        drawBoldTextInBrightColors: true,
        theme: terminalTheme(document.body.hasAttribute("data-ds-dark-theme")),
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
    const themeObserver = new MutationObserver(() => {
      term.options.theme = terminalTheme(document.body.hasAttribute("data-ds-dark-theme"));
    });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });

    // 终端也走 /events 统一协议（stream: pty），不再单开一条 /pty 连接
    const conn = connectEvents("", {
      streams: ["pty"],
      onOpen: () => {
        setStatus("已连接");
        conn.ptyOpen({ cwd, cols: term.cols || 100, rows: term.rows || 30, shell: "powershell" });
      },
      onPty: (v) => {
        if (v && typeof v.data === "string") term.write(v.data);
        if (v && typeof v.exit === "number") {
          setStatus(`进程已退出（code ${v.exit}）`);
          term.write(`\r\n\x1b[90m[进程已退出，code ${v.exit}]\x1b[0m\r\n`);
        }
      },
      onPtyEnd: () => setStatus("已断开"),
      onError: (m) => {
        term.write(`\r\n\x1b[31m${m.message || m.code}\x1b[0m\r\n`);
        setStatus("连接失败");
      },
    });
    wsRef.current = conn;

    const onData = term.onData((d) => conn.ptyWrite(d));

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        conn.ptyResize(term.cols || 100, term.rows || 30);
      } catch {
        /* ignore */
      }
    });
    if (boxRef.current) ro.observe(boxRef.current);

    return () => {
      try {
        ro.disconnect();
      } catch {
        /* ignore */
      }
      try {
        themeObserver.disconnect();
      } catch {
        /* ignore */
      }
      try {
        onData.dispose();
      } catch {
        /* ignore */
      }
      try {
        conn.close();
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
      {failed ? (
        <div className="pty-fail">
          <p>内置终端初始化失败，已降级为日志视图。</p>
          <p className="pty-fail-msg">{failed}</p>
          <p className="pty-fail-msg">可以点上面的进程标签查看运行日志。</p>
        </div>
      ) : (
        <div className="pty-stage" style={{ height }}>
          <div className="pty-box" ref={boxRef} />
          {status !== "已连接" ? <span className="pty-state" role="status">{status}</span> : null}
        </div>
      )}
    </div>
  );
}
