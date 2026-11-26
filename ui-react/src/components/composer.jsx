/**
 * 输入框（2026-11-22 从 main.jsx 抽出，原 3833-4066 行）
 *
 * 聊天输入区：发送 / 停止 / 模式切换 / 附件。只依赖 ask。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ask } from "../bridge.js";

export function Composer({ busy, onSend, onStop, mode = "cards", onMode, workDir, sandbox, wsTab, permBtn, mergeBtn, approvalBtn, planTakeover, workMode = false, members = [] }) {
  const taRef = useRef(null);
  const [text, setText] = useState("");
  const [models, setModels] = useState(null);
  const [model, setModel] = useState("");
  const [assignTo, setAssignTo] = useState("");
  const [slashItems, setSlashItems] = useState([]);
  const [slashResult, setSlashResult] = useState("");
  // ★ 正在停止：点了终止之后、后端确认之前，按钮显示"停止中"并禁用。
  //   不这样的话，用户会以为没点上（按钮纹丝不动），连点好几下。
  const [stopping, setStopping] = useState(false);
  // ★ 停止后的结果提示（"已停止所有任务"之类）
  const [stopNote, setStopNote] = useState("");

  useEffect(() => {
    // 后端说闲下来了（轮询回来了）→ 解除"停止中"
    if (!busy) setStopping(false);
  }, [busy]);

  // 停止提示条：显示几秒后自己收起来（别一直占着输入框上方的位置）
  useEffect(() => {
    if (!stopNote) return;
    const t = setTimeout(() => setStopNote(""), 6000);
    return () => clearTimeout(t);
  }, [stopNote]);

  // 模型清单：claw 的 aliases + 本应用已配置的 AI 模型（后端 models 命令）
  useEffect(() => {
    ask("models").then((r) => {
      if (r?.data) {
        setModels(r.data);
        setModel(r.data.current || "");
      }
    });
  }, []);


  // 自适应高度（1 行起，最高 140px）；抽成 fit 供宽度变化时复用
  const fit = useCallback(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 140) + "px";
  }, []);
  useEffect(fit, [text, fit]);

  // 聊天区宽度变化（如打开文件/代码面板）时重算高度，避免 placeholder
  // 换行后被裁掉半行：只盯宽度变化，防止自身高度改动引发观察死循环
  useEffect(() => {
    const el = taRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastW = el.offsetWidth;
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth !== lastW) {
        lastW = el.offsetWidth;
        fit();
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);

  const send = async (fastFix = false) => {
    const t = text.trim();
    if (!t || busy) return;
    // @成员：跳过负责人，直接指派（2026-11-26）
    const mention = /^@([^\s]+)\s+/.exec(t);
    const mentioned = mention ? members.find((m) => m.name === mention[1]) : null;
    const body = mentioned ? t.slice(mention[0].length).trim() : t;
    if (!body) return;
    // 斜杠命令：交给后端执行，不发给 AI
    if (body.startsWith("/") && !body.includes("\n")) {
      const r = await ask("slashRun", { command: body });
      const d = r?.data || {};
      setSlashResult(
        d.kind === "list" ? (d.items || []).join("\n") : (d.text || d.error || "没有输出"),
      );
      setText("");
      setSlashItems([]);
      return;
    }
    const target = assignTo || mentioned?.name || "";
    onSend(body, model, target ? { directTo: target } : fastFix ? { fastFix: true } : undefined);
    setText("");
  };

  return (
    planTakeover ? (
      <div className="dock plan-dock-takeover">
        <div className="plan-takeover-seat">{planTakeover}</div>
      </div>
    ) : (
    <div className="dock">
      {/* 停止提示条：告诉用户"已经全部停了"，而不是让按钮静默变回箭头 */}
      {stopNote ? (
        <div className="stop-bar" role="status">
          <span className="stop-bar-icon" aria-hidden="true">
            <svg width="12" height="12" viewBox="0 0 14 14">
              <rect x="2.5" y="2.5" width="9" height="9" rx="2.2" fill="currentColor" />
            </svg>
          </span>
          <span className="stop-bar-text">{stopNote}</span>
          <button className="stop-bar-x" onClick={() => setStopNote("")} title="知道了">
            ✕
          </button>
        </div>
      ) : null}
      {/* 上一轮未完成的提示条（.resume-bar）已于 2026-11-05 移除：
          它跟停止条同位置、同为浮层，两层叠在一起很乱，还盖住聊天区最后一行。
          续跑能力本身没丢 —— 后端 isResumeIntent 仍认「继续 / 接着干」这类短指令，
          用户手打一句就能从断点接着跑。 */}
      <div className="dock-stack">
        {/* 工作空间：贴在输入框左上角，像从框上沿延伸出来的一小块 */}
        {wsTab || null}
        <div className="dock-box">
        {/* 对话模式切换（集成在输入框内）：工作台（卡片墙）↔ 列表（微信式会话列表） */}
        <button
          className="dock-mode"
          onClick={() => onMode?.(mode === "cards" ? "list" : "cards")}
          title={mode === "cards" ? "切换为列表模式" : "切换为工作台模式"}
          aria-label="切换对话模式"
        >
        {mode === "cards" ? (
          /* 当前是工作台 → 点击去列表：对话气泡 */
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M13.5 7.7a5.5 5.5 0 0 1-8.1 4.8L2.5 13.5l1-2.9A5.5 5.5 0 1 1 13.5 7.7z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : (
          /* 当前是列表 → 点击回工作台：四宫格 */
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <g fill="none" stroke="currentColor" strokeWidth="1.5">
              <rect x="2.4" y="2.4" width="4.7" height="4.7" rx="1.4" />
              <rect x="8.9" y="2.4" width="4.7" height="4.7" rx="1.4" />
              <rect x="2.4" y="8.9" width="4.7" height="4.7" rx="1.4" />
              <rect x="8.9" y="8.9" width="4.7" height="4.7" rx="1.4" />
            </g>
          </svg>
        )}
        </button>
        {permBtn || null}
        {mergeBtn || null}
        {approvalBtn || null}
        {slashResult ? (
          <div className="slash-result">
            <div className="slash-result-text">{slashResult}</div>
            <button className="send ghost tiny" onClick={() => setSlashResult("")}>关闭</button>
          </div>
        ) : null}
        {slashItems.length ? (
          <div className="slash-pop">
            {slashItems.map((s) => (
              <button
                key={s}
                className="slash-item"
                onMouseDown={(e) => {
                  e.preventDefault();
                  setText(s + " ");
                  setSlashItems([]);
                  taRef.current?.focus();
                }}
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}
        <textarea
          ref={taRef}
          value={text}
          rows={1}
          placeholder="输入消息 · Enter 发送 / Shift+Enter 换行 · @成员 可直接指派"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />

        {workMode && !busy && members.length ? (
          <select
            className="dock-assign"
            value={assignTo}
            onChange={(e) => setAssignTo(e.target.value)}
            title="直接指派给某个成员（跳过负责人规划）"
          >
            <option value="">负责人分派</option>
            {members.map((m) => (
              <option key={m.id || m.name} value={m.name}>
                {m.name}
              </option>
            ))}
          </select>
        ) : null}

        {workMode && !busy && !assignTo && text.trim() ? (
          <button
            className="dock-quickfix"
            onClick={() => send(true)}
            title="跳过计划，直接修（适合一句话小问题）"
          >
            直接修
          </button>
        ) : null}

        {busy ? (
          <button
            className={"dock-send stop" + (stopping ? " stopping" : "")}
            onClick={async () => {
              if (stopping) return;
              setStopping(true);
              const note = await onStop();
              // 后端回来说明停了几个 → 告诉用户"确实停了"
              if (note) setStopNote(note);
              // ★ 兜底：3 秒后如果本地还认为在跑，强制复位（2026-11-08）
              //   以前停止没生效时，界面会一直 busy → 发送键变成停止键 → 发不出去。
              setTimeout(async () => {
                try {
                  await ask("resetRun");
                } catch {
                  /* 后端不在就算了 */
                }
              }, 3000);
            }}
            disabled={stopping}
            title={stopping ? "正在停止…" : "停止生成（所有任务）"}
          >
            {stopping ? (
              <span className="stop-spin" aria-hidden="true" />
            ) : (
              <svg width="13" height="13" viewBox="0 0 14 14" aria-hidden="true">
                <rect x="2.5" y="2.5" width="9" height="9" rx="2.2" fill="currentColor" />
              </svg>
            )}
          </button>
        ) : (
          <button className="dock-send" onClick={send} disabled={!text.trim()} title="发送">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        </div>
      </div>
    </div>
    )
  );
}


