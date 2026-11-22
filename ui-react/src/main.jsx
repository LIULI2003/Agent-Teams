import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { ask, connectEvents, isHosted, onPush, bindPush } from "./bridge.js";
import { findProvider, modelsOf, normalizeBase } from "./providers.js";
import GenBackdrop from "./GenBackdrop.jsx";
import FilePanel from "./FilePanel.jsx";
import { highlightCode, highlightHtmlBlocks } from "./highlight.js";
// ★ 2026-11-22：Markdown 渲染换成 DSH 的组件（shiki + mdast + GFM + katex）
//   原来是后端 21 行的 mdHtml + highlight.js，表格/任务列表/脚注/数学都缺。
//   这套 3,380 行来自 vendor 的 ui-primitives/markdown，依赖 19 个 npm 包，
//   能力对齐 DSH（流式增量解析、TextMate 级高亮、GFM、KaTeX）。
import { MarkdownText } from "./markdown/MarkdownText.tsx";
import PtyTerminal from "./pty.jsx";
import TaskFlow from "./taskflow.jsx";
import { dedupeFlowRows } from "./flowEvents.js";
// 头像组件（2026-11-22 从本文件抽出，见 components/avatar.jsx）
import { Avatar, GroupAvatar } from "./components/avatar.jsx";
import { DialParticles } from "./components/dial-particles.jsx";
import { EvidenceDialog } from "./components/evidence-dialog.jsx";
import { StepTimeline } from "./components/step-timeline.jsx";
import { TicketBoard, pickMember } from "./components/ticket-board.jsx";
import { WorkerCards } from "./components/worker-cards.jsx";
import { DARCULA, FileGlyph, FpIcon, TreeRows } from "./components/file-tree.jsx";
import { FilesPane } from "./components/files-pane.jsx";
import { RunPanel } from "./components/run-panel.jsx";
import { Composer } from "./components/composer.jsx";
import { MemberBoard } from "./components/member-board.jsx";
import { OverviewCard } from "./components/overview-card.jsx";
import { ConfirmHost, PromptHost } from "./components/confirm-host.jsx";
import { appConfirm, appPrompt } from "./lib/confirm.js";
import { TICKET_ACTIONS, foldTickets, parseTicketMark, ticketActions, ticketFingerprint, ticketState } from "./lib/tickets.js";
import { applyTheme } from "./lib/theme.js";
import { IdentityPanel } from "./components/identity-panel.jsx";
import { GroupPanel } from "./components/group-panel.jsx";
import { TaskGraph } from "./components/task-graph.jsx";
import { TeamPanel } from "./components/team-panel.jsx";
import { AgentPanel } from "./components/agent-panel.jsx";
import { CodePane } from "./components/code-pane.jsx";
import { FlowBoard } from "./components/flow-board.jsx";
import { SettingsPanel } from "./components/settings-panel.jsx";
import { boardStat, darculaize, fmtMs, hhmm, relTime } from "./lib/format.js";
import { CODE_TINTS, EVENT_LABEL, FILE_TYPES, SIDE_LABEL, SPECIAL_FILES, STEP_ACT, STEP_ICON, TICKET_STATES, TOOL_LABEL } from "./lib/constants.js";
import { fileMeta, stepText, tintFor, toolArgPreview } from "./lib/tools.js";
import "./styles.css";
// ★ 2026-11-22 样式拆分（原 styles.css 24,923 行 → 5 个文件）
//   顺序必须和原文件一致，否则级联覆盖关系会变（CSS 靠"后写的赢"）。
//   Vite 按这里的 import 顺序把 CSS 拼进产物 —— 验证方式：产物规则序列要和拆分前逐条一致。
import "./chat.css";
import "./flow.css";
import "./plan.css";
import "./files.css";
import "./browser.css";

// 侧边栏标题随页签切换
const SIDE_TITLES = { home: "工作区", ai: "会话", chat: "会话" };
/**
 * Markdown 组件的界面文案（DSH 的 MarkdownText 要求必传 labels）。
 *
 * 必须**引用稳定**：注释里写明"a new identity discards the streaming render cache
 * mid-message" —— 每次渲染新建对象会让流式解析缓存失效。
 */
const MD_LABELS = {
  code: { copyLabel: "复制", copiedLabel: "已复制" },
  footnotes: "脚注",
};

/** 权限模式 → 输入框下方那枚标签的文案 */
const PERM_LABEL = {
  "danger-full-access": "允许完全访问",
  "workspace-write": "仅工作区可写",
  "read-only": "只读",
};


const FALLBACK = [
  { id: "a1", name: "deepseek", role: "推理 / 架构", status: "待命", output: "", color: "#6E8BFF" },
  { id: "a2", name: "kimi", role: "长文档 / 检索", status: "待命", output: "", color: "#111827" },
  { id: "a3", name: "GLM", role: "通用 / 代码", status: "待命", output: "", color: "#2F6BFF" },
];

// Avatar / GroupAvatar 已抽到 components/avatar.jsx





function PlanEditDialog({ plan, onClose, onSaved }) {
  const [goal, setGoal] = useState(plan?.goal || "");
  const [scope, setScope] = useState(plan?.scope || "");
  const [assumptions, setAssumptions] = useState((plan?.assumptions || []).join("\n"));
  const [acceptance, setAcceptance] = useState((plan?.acceptance || []).join("\n"));
  const [tasksJson, setTasksJson] = useState(JSON.stringify(plan?.tasks || [], null, 2));
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState(false);
  const split = (s) => String(s || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  return (
    <div className="dlg-mask on" onClick={onClose}>
      <div className="dlg plan-edit" role="dialog" aria-label="修改计划" onClick={(e) => e.stopPropagation()}>
        <div className="plan-edit-head">
          <b>修改计划</b>
          <span>只改计划，不重新规划；任务图 JSON 可直接改。</span>
        </div>
        <label>目标</label>
        <input value={goal} onChange={(e) => setGoal(e.target.value)} />
        <label>范围</label>
        <textarea rows={2} value={scope} onChange={(e) => setScope(e.target.value)} />
        <label>假设（一行一条）</label>
        <textarea rows={3} value={assumptions} onChange={(e) => setAssumptions(e.target.value)} />
        <label>验收标准（一行一条）</label>
        <textarea rows={3} value={acceptance} onChange={(e) => setAcceptance(e.target.value)} />
        <label>任务图 JSON</label>
        <textarea
          rows={7}
          className="plan-edit-tasks"
          value={tasksJson}
          onChange={(e) => { setTasksJson(e.target.value); setErr(""); }}
          spellCheck={false}
        />
        {err ? <div className="plan-edit-err">{err}</div> : null}
        <div className="plan-edit-foot">
          <button onClick={onClose}>取消</button>
          <button
            className="plan-edit-save"
            disabled={saving}
            onClick={async () => {
              let tasks;
              try {
                tasks = JSON.parse(tasksJson);
                if (!Array.isArray(tasks)) throw new Error("任务图必须是数组");
              } catch (e) {
                setErr(`任务 JSON 不合法：${String(e?.message || e)}`);
                return;
              }
              setSaving(true);
              try {
                await ask("planRevise", {
                  goal,
                  scope,
                  assumptions: split(assumptions),
                  acceptance: split(acceptance),
                  tasks,
                });
                await onSaved?.();
                onClose();
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? "保存中…" : "保存修改"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ApprovalInbox({ items, history, onClose, onViewPlan, onApprovePlan, onApproveMerge, onViewMerge, onContinue, onDecide }) {
  const label = { plan: "计划", merge: "合并", blocked: "阻塞", destructive: "高危操作" };
  const statusLabel = { approved: "已批准", rejected: "已拒绝", expired: "已过期", pending: "待确认" };
  const planHistory = (history || []).filter((a) => a.kind === "plan");
  const riskOf = (raw) => {
    try {
      const v = JSON.parse(String(raw || ""));
      return typeof v?.safe === "boolean" ? v.safe : null;
    } catch {
      return null;
    }
  };
  const riskyText = (raw) => {
    try {
      const p = JSON.parse(String(raw || "{}"));
      const risks = Array.isArray(p.risks) ? p.risks.slice(0, 6).join("\n") : "";
      return [p.taskId ? `任务 ${p.taskId}` : "", risks].filter(Boolean).join("\n");
    } catch {
      return String(raw || "").slice(0, 300);
    }
  };
  const planText = (raw) => {
    try {
      const p = JSON.parse(String(raw || "{}"));
      return [
        `目标：${p.goal || ""}`,
        `范围：${p.scope || ""}`,
        `验收：${(Array.isArray(p.acceptance) ? p.acceptance : []).join("；")}`,
        `任务：${(Array.isArray(p.tasks) ? p.tasks : []).map((t) => `${t.id}→${t.to}`).join("、")}`,
      ].join("\n");
    } catch {
      return String(raw || "").slice(0, 800);
    }
  };
  return (
    <div className="dlg-mask on approval-mask" onClick={onClose}>
      <div className="dlg approval-dlg" role="dialog" aria-label="待确认" onClick={(e) => e.stopPropagation()}>
        <div className="approval-head">
          <b>待确认</b>
          <span>{items.length} 项</span>
          <button className="approval-x" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        {!items.length ? (
          <p className="approval-empty">没有待确认的事项。</p>
        ) : (
          <div className="approval-list">
            {items.map((a) => (
              <div key={a.id} className={"approval-row k-" + a.kind}>
                <div className="approval-row-main">
                  <span className="approval-kind">{label[a.kind] || a.kind}</span>
                  <span className="approval-title">{a.title}</span>
                  {a.kind === "destructive" ? <div className="approval-risk-detail">{riskyText(a.payload)}</div> : null}
                </div>
                <div className="approval-row-act">
                  {a.kind === "plan" ? (
                    <>
                      <button className="ok" onClick={onApprovePlan}>批准</button>
                      <button onClick={onViewPlan}>查看计划</button>
                    </>
                  ) : a.kind === "merge" ? (
                    <>
                      <button className="ok" onClick={() => onApproveMerge(a.refId)}>合并</button>
                      <button onClick={() => onViewMerge(a.refId)}>查看</button>
                    </>
                  ) : a.kind === "blocked" ? (
                    <button onClick={onContinue}>继续</button>
                  ) : (
                    <>
                      <button className="ok" onClick={() => onDecide(a, "approved")}>批准</button>
                      <button className="danger" onClick={() => onDecide(a, "rejected")}>拒绝</button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {history?.length ? (
          <details className="approval-history">
            <summary>审批历史（{history.length}）</summary>
            <div className="approval-history-list">
              {history.slice(0, 30).map((a) => (
                <div key={a.id} className="approval-history-row">
                  <span className="approval-kind">{label[a.kind] || a.kind}</span>
                  <span className="approval-title">{a.title}</span>
                  {riskOf(a.review) !== null ? (
                    <span className={"approval-h-risk " + (riskOf(a.review) ? "safe" : "bad")}>
                      {riskOf(a.review) ? "风险通过" : "有风险"}
                    </span>
                  ) : null}
                  <span className={"approval-h-status s-" + a.status}>{statusLabel[a.status] || a.status}</span>
                  <span className="approval-h-time">{String(a.decidedAt || a.createdAt || "").slice(0, 16).replace("T", " ")}</span>
                </div>
              ))}
            </div>
          </details>
        ) : null}
        {planHistory.length ? (
          <details className="approval-history plan-history">
            <summary>计划版本（{planHistory.length}）</summary>
            <div className="approval-history-list">
              {planHistory.slice(0, 20).map((a) => (
                <details key={a.id} className="plan-version">
                  <summary>
                    <span className="approval-title">{a.title}</span>
                    <span className={"approval-h-status s-" + a.status}>{statusLabel[a.status] || a.status}</span>
                    <span className="approval-h-time">{String(a.decidedAt || a.createdAt || "").slice(0, 16).replace("T", " ")}</span>
                  </summary>
                  <pre>{planText(a.payload)}</pre>
                </details>
              ))}
            </div>
          </details>
        ) : null}
      </div>
    </div>
  );
}

function Card({ card, onOpen, hidden }) {
  return (
    <button
      className={"card" + (hidden ? " src-hidden" : "")}
      onClick={(ev) => onOpen(card, ev)}
    >
      <div className="card-head">
        <Avatar name={card.name} src={card.avatar} />
        <span className="name">{card.name}</span>
      </div>
      {(() => {
        const body = card.output || card.lastText || "";
        return body ? (
          <div className="output">{body}</div>
        ) : (
          <div className="output empty">
            还没有输出 · 点开这张卡片开始对话
          </div>
        );
      })()}
      <div className="foot">
        <span className="chip">{card.status || "待命"}</span>
        {card.role ? <span className="role">{card.role}</span> : null}
      </div>
    </button>
  );
}

/** 原位放大：点击直接长成居中大窗；鼠标移开 / ESC / 点遮罩 → 缩小回原位后再卸载 */
function ZoomLayer({ card, from, onClose, messages }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const cardRef = useRef(null);
  // onClose 经 ref 转接：App 每次渲染都会生成新闭包，若直接依赖会反复重建
  // beginClose → 展开用的双 rAF 反复被清理，卡片永远停在静默态
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const beginClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (!from) { onCloseRef.current(); return; } // 无原位矩形（程序化打开）时无缩回动画
    setClosing(true);
    setOpen(false);                   // 移除 .open → 过渡回原卡片矩形
    setTimeout(() => onCloseRef.current(), 460); // 等缩小动画完整播完再卸载（420ms + 余量）
  }, [from]);

  useEffect(() => {
    // 先强制回流，确保「原位静默态」样式已提交；双 rAF 后再加 .open，
    // 过渡必然从原卡片矩形出发：边移动边放大，肉眼可见的连续过程
    if (cardRef.current) void cardRef.current.offsetWidth;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setOpen(true));
    });
    const onKey = (e) => e.key === "Escape" && beginClose();
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.removeEventListener("keydown", onKey);
    };
  }, [beginClose]);

  // 几何全部用内联 px 驱动：静默态 = 原卡片矩形，展开态 = 视口居中大窗。
  // px→px 过渡必然产生插值（此前 class+!important+百分比/transform 的组合会导致直接跳变）
  let style;
  if (from) {
    style = open
      ? (() => {
          const vw = window.innerWidth || 1200;
          const vh = window.innerHeight || 800;
          const w = Math.min(960, vw * 0.92);
          const h = Math.min(720, vh * 0.86);
          return { left: (vw - w) / 2, top: (vh - h) / 2, width: w, height: h };
        })()
      : { left: from.left, top: from.top, width: from.width, height: from.height };
  }

  return (
    <div className={"zoom-mask" + (closing ? " closing" : "")} onClick={beginClose}>
      <div
        ref={cardRef}
        className={"zoom-card" + (open ? " open" : "")}
        style={style}
        onClick={(e) => e.stopPropagation()}
        onMouseLeave={beginClose}
      >
        <div className="card-head">
          <Avatar name={card.name} src={card.avatar} big />
          <span className="name big">{card.name}</span>
        </div>
        <div className="output big">
          {(messages && messages.length) ? (
            messages.map((m, i) => (
              <div key={m.id || i} className="zoom-msg">
                <div className="zoom-msg-body">{m.text || ""}</div>
                {m.time ? <div className="zoom-msg-time">{m.time}</div> : null}
              </div>
            ))
          ) : (
            card.output
              ? card.output
              : card.lastText
                ? card.lastText
                : "还没有输出 · 在下面输入框里说点什么，第一条回复会显示在这里。"
          )}
        </div>
        <div className="foot">
          <span className="chip big">{card.status || "待命"}</span>
          {card.role ? <span className="role">{card.role}</span> : null}
          {card.msgCount ? <span className="hint">· {card.msgCount} 条</span> : null}
        </div>
      </div>
    </div>
  );
}

/** 工作流程看板：方形成员卡片环绕中央的协作中枢排布 */
const FLOW_SIDE_MAX = 104;   // 方形卡片最大边长
const FLOW_SIDE_MIN = 84;    // 方形卡片最小边长
const FLOW_HUB_MIN = 52;     // 中枢圆最小直径
const FLOW_HUB_MAX = 64;     // 中枢圆最大直径

// 卡片（矩形）朝向目标方向的边缘落点，避免线钻进卡片里
function rectAnchor(c, target, hw, hh) {
  const dx = target.x - c.x, dy = target.y - c.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const t = Math.min(hw / Math.max(Math.abs(ux), 1e-6), hh / Math.max(Math.abs(uy), 1e-6));
  return { x: c.x + ux * t, y: c.y + uy * t };
}

/**
 * 卡片朝向目标那一侧的边的中点。
 * axis: 'h' 只取左右边的中心；'v' 只取上下边的中心。
 * （发起方用左右、接活方用上下 —— 视觉上"从左侧出来、扎进上沿"）
 */
function edgeCenter(c, target, halfW, halfH, axis) {
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  if (axis === "h") {
    return { x: c.x + (dx >= 0 ? halfW : -halfW), y: c.y };
  }
  if (axis === "v") {
    return { x: c.x, y: c.y + (dy >= 0 ? halfH : -halfH) };
  }
  if (Math.abs(dy) >= Math.abs(dx)) {
    return { x: c.x, y: c.y + (dy >= 0 ? halfH : -halfH) };
  }
  return { x: c.x + (dx >= 0 ? halfW : -halfW), y: c.y };
}

/** 节点左上角 → 中心 */
function centerOf(n, half) {
  return { x: n.x + half, y: n.y + half };
}

// 中枢（圆）朝向目标方向的边缘落点
function circleAnchor(c, target, r) {
  const dx = target.x - c.x, dy = target.y - c.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: c.x + (dx / len) * r, y: c.y + (dy / len) * r };
}


/* ── 工单「标记 / 逻辑任务」解析 ────────────────────────────────────────────
   用户反馈：「泳道里卡片上的内容有重复的」。对着真实运行库逐条查过，根因两条：
     ① 同一件活被跨轮次重复派单 —— 每轮工作模式都会给同一个任务建一张新工单，
        库里就积成多行（同一个人的同一个产出文件集出现 2~4 次）。前端一行一卡，
        于是一列里就出现好几张一模一样的卡。
     ② 测试关卡工单带【测试】/【测试·第2轮】前缀，但前端原来用一条通配正则
        把所有前缀一把剥掉，测试单和它测的开发单变成一字不差 ——
        同样的内容横跨两列，看着还是重复。
   修法：① 按「负责人 + 产出文件集」把多轮派工折叠成一张卡，角标写明派了几轮；
        ② 【测试】不再剥掉，改成卡上的「测试」徽标，测试轮次一眼可辨。
   后端不动：跨轮次重复建单是既有业务语义，工单流水是审计链，删不得。
   ────────────────────────────────────────────────────────────────────────── */


/* ── 工作流程面板 v2（2026-11-10） ────────────────────────────────
   旧版把「泳道 / 放射」两种视图，和「AI 交互 / 缺陷工单 / 工具 / 代码 /
   任务图」五个页签摆在一起：同一张工单在三个地方各出现一次，面板却只有
   60% 宽 —— 信息重复、视线到处跳、每一块都缺一块。
   现在收敛成三块：
     · 看板   = 谁在做什么（按成员分列；点卡片直接看工单详情）
     · 动态   = 交接 / 工具 / 代码合成一条时间线
     · 任务图 = 同一批任务的依赖关系（来自工单 deps，不再单开一套"项目"）
   ──────────────────────────────────────────────────────────────── */

// hhmm / fmtMs 已抽到 lib/format.js（2026-11-22）

/** 记忆池条目类型 → 中文短标签 */
const MEM_KIND = {
  plan: "计划",
  handoff: "交接",
  result: "结论",
  done: "完成",
  note: "备注",
  memory: "记忆",
};


/**
 * 成员看板：一列一位 AI。
 * 卡片 = 折叠后的逻辑任务（同一件活跨轮次只出现一次） + 未关闭的缺陷单。
 */
/** 运行事件类型 → 人话（时间线/轨迹用） */




const MODE_ICONS = {
  Parallel: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
      <path d="M4 3v10M8 3v10M12 3v10" />
    </svg>
  ),
  Sequential: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 8h4.2M9.3 8h4.2" />
      <path d="M5.2 6.4 6.9 8 5.2 9.6M12 6.4 13.7 8 12 9.6" />
    </svg>
  ),
  Host: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="4.4" r="2.1" />
      <path d="M3.4 13.2c0-2.4 2-3.9 4.6-3.9s4.6 1.5 4.6 3.9" />
    </svg>
  ),
  Work: (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.4" y="3" width="11.2" height="10" rx="1.8" />
      <path d="M5.2 6.6h1.2M5.2 9.4h1.2M8.4 6.6h2.6M8.4 9.4h2.6" />
    </svg>
  ),
};
const MODE_LIST = [
  { k: "Parallel", t: "并行", d: "所有人同时回答，各说各的。", icon: MODE_ICONS.Parallel },
  { k: "Sequential", t: "串行", d: "依次回答，后者能看到前者的结论。", icon: MODE_ICONS.Sequential },
  { k: "Host", t: "主持人", d: "成员各自答，主持人汇总成一条。", icon: MODE_ICONS.Host },
  { k: "Work", t: "工作", d: "负责人拆任务派活，最后收口。", icon: MODE_ICONS.Work },
];

/** 模型连通性自检：放在"工作"模式按钮左边，点一下逐个打一次最小请求 */
function ModelCheck() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState(null);
  const run = async () => {
    setOpen(true);
    setBusy(true);
    try {
      const r = await ask("testModels", {});
      setItems(r?.data?.items || []);
    } catch (e) {
      setItems([{ name: "自检失败", model: "", ok: false, ms: 0, status: 0, error: String(e).slice(0, 120) }]);
    } finally {
      setBusy(false);
    }
  };
  const okCount = (items || []).filter((x) => x.ok).length;
  return (
    <span className="mcheck">
      <button className="mcheck-btn" onClick={run} title="逐个模型打一次最小请求，看谁通谁不通">
        {busy ? "自检中…" : "自检"}
      </button>
      {open ? (
        <div className="mcheck-pop" role="dialog">
          <div className="mcheck-head">
            <span>模型连通性</span>
            {items ? (
              <span className={"mcheck-sum" + (okCount === items.length ? " ok" : "")}>
                {okCount}/{items.length} 正常
              </span>
            ) : null}
            <button className="mcheck-close" onClick={() => setOpen(false)} title="关闭">
              ×
            </button>
          </div>
          <div className="mcheck-body">
            {busy && !items ? <div className="mcheck-hint">正在逐个请求…</div> : null}
            {(items || []).map((it) => (
              <div className={"mcheck-row" + (it.ok ? " ok" : " bad")} key={String(it.name) + String(it.model)}>
                <span className="mcheck-dot" />
                <span className="mcheck-name">{it.name}</span>
                <span className="mcheck-model">{it.model}</span>
                <span className="mcheck-ms">{it.ok ? `${it.ms}ms` : it.status ? `HTTP ${it.status}` : "失败"}</span>
                {!it.ok && it.error ? <span className="mcheck-err" title={it.error}>{it.error}</span> : null}
              </div>
            ))}
            {items && !items.length ? <div className="mcheck-hint">还没有配置任何模型</div> : null}
          </div>
        </div>
      ) : null}
    </span>
  );
}

function ModePicker({ groupId, mode, onSaved }) {
  const [open, setOpen] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [btnRect, setBtnRect] = useState(null);
  const [busy, setBusy] = useState("");
  const btnRef = useRef(null);

  const cur = MODE_LIST.find((m) => m.k === mode) || MODE_LIST[0];

  const start = () => {
    const r = btnRef.current?.getBoundingClientRect?.();
    if (r) setBtnRect({ left: r.left, top: r.top, width: r.width, height: r.height });
    setOpen(true);
  };
  useEffect(() => {
    if (!open) { setCardOpen(false); return; }
    const t = setTimeout(() => setCardOpen(true), 20);
    return () => clearTimeout(t);
  }, [open]);
  const close = () => {
    setClosing(true);
    setCardOpen(false);
    setTimeout(() => { setOpen(false); setClosing(false); }, 420);
  };

  const pick = async (k) => {
    setBusy(k);
    await ask("saveTeam", { groupId, mode: k });
    setBusy("");
    onSaved?.();
    close();
  };

  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  // 2026-11-22 用户要求紧凑：内容实测约 227px 高（标题 20 + 说明 19 + 4×44 + 间距 12），
  // 加上上下各 12 的内边距 ≈ 251，取 268 留一点余量 —— 既不裁最后一项，也不留大片空白。
  // 宽度按用户"太宽了"再收一档：376 → 318（描述最长的"所有人同时回答，各说各的。"约 147px，放得下）
  const cw = Math.min(318, vw * 0.86);
  const ch = Math.min(268, vh * 0.66);
  // 原地展开：以按钮为原点向下/向右长出来（不是飞到屏幕中间）
  const base = btnRect || { left: Math.max(12, vw - cw - 12), top: 80, width: 60, height: 24 };
  let left = base.left;
  if (left + cw > vw - 12) left = Math.max(12, vw - cw - 12);
  let top = base.top + base.height + 6;
  if (top + ch > vh - 12) top = Math.max(12, base.top - ch - 6);
  const cardRect = { left, top, width: cw, height: ch };
  const from = btnRect || cardRect;
  const shrink = closing || !cardOpen;
  const geo = {
    position: "fixed", boxSizing: "border-box", margin: 0,
    padding: shrink ? 0 : "12px 14px",
    left: shrink ? from.left : cardRect.left,
    top: shrink ? from.top : cardRect.top,
    width: shrink ? from.width : cardRect.width,
    height: shrink ? from.height : cardRect.height,
    borderRadius: shrink ? 10 : 14,
    zIndex: 90, overflow: "hidden",
  };

  return (
    <>
      <button
        ref={btnRef}
        className={"mode-btn" + (open ? " is-open" : "")}
        onClick={start}
        title="选择工作模式"
      >
        {cur.t}
        <svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? createPortal((
        <div className="nt-mask open" onClick={(e) => { e.stopPropagation(); close(); }}>
          <div
            className={"new-team-card mode-card" + (cardOpen ? " open" : "") + (closing ? " closing" : "")}
            style={geo}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="nt-ghost" aria-hidden="true">{cur.t}</span>
            <div className={"nt-body" + (cardOpen ? " on" : "")}>
              <div className="mode-form">
                <div className="mode-form-head">
                  <h4>工作模式</h4>
                  <button className="mode-x" onClick={close} title="关闭" aria-label="关闭">×</button>
                </div>
                <p className="mode-hint">决定这一轮成员怎么协作，选完立即生效。</p>
                {MODE_LIST.map((m) => (
                  <button
                    key={m.k}
                    className={"mode-opt" + (mode === m.k ? " on" : "")}
                    onClick={() => pick(m.k)}
                    disabled={!!busy}
                  >
                    <span className="mo-icon" aria-hidden="true">{m.icon}</span>
                    <span className="mo-text">
                      <span className="mo-title">{m.t}</span>
                      <span className="mo-desc">{m.d}</span>
                    </span>
                    {mode === m.k ? <span className="mo-check" aria-hidden="true">✓</span> : null}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ), document.body) : null}
    </>
  );
}

// 各状态下允许的流转（右侧看板里一键推进）
// 任务工单（kind=task）必须先过「测试中」才能进验收；缺陷工单走回归流程。










/** 输入坞：固定在 AI 卡片区底部，输入直接与当前群聊的 AI 模型对话 */
// applyTheme 已抽到 lib/theme.js（2026-11-22）

const ICON_STYLE = "trae";   // trae = 线性彩色图标；idea = 字母徽标





/** Trae 风格图标：SVG + Material 配色 */

function ActivityStrip({ items, busy }) {
  const keep = new Set(["tool", "exec", "lsp", "error", "model"]);
  const list = (items || []).filter((a) => keep.has(a.kind)).slice(-10);
  if (!list.length) return null;
  return (
    <div className="activity-strip">
      <span className={"act-dot" + (busy ? " on" : "")} />
      {list.map((a, i) => (
        <span key={i} className={"act-item " + (a.kind || "")}>
          <span className="act-ts">{a.ts}</span>
          <span className="act-text">{a.text}</span>
        </span>
      ))}
    </div>
  );
}

/** 去掉 <think>…</think>（流式文本里也要洗：有些网关把思考写进正文） */
function cleanThink(input) {
  let t = String(input || "");
  t = t.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "");
  t = t.replace(/<think\b[^>]*>[\s\S]*$/i, "");   // 还没收尾的思考段
  t = t.replace(/<\/think>/gi, "");
  return t.replace(/\n{3,}/g, "\n\n").trim();
}

function StreamBubble({ text, name, showTag = false }) {
  const body = cleanThink(text);
  if (!body.trim()) return null;
  return (
    <div className="bubble ai streaming">
      {/* 「生成中」蓝块只在工作区显示；群聊/单聊就是普通气泡，不挂标签（2026-11-07） */}
      <div className="bubble-who">{name || "AI"}{showTag ? <span className="stream-tag">生成中</span> : null}</div>
      <div className="bubble-text stream-text">{body.slice(-2000)}<span className="stream-caret" /></div>
    </div>
  );
}


/** 思考框：内部轮次（规划书/重试）的原文只在这里出现，思考结束自动消失 */

/** 输入框上方的迷你坞：执行中 / 工单收成一条，点开才展开详情 */
function MiniDock({ thread, members, workerNames, onTicketAct }) {
  const [open, setOpen] = useState(null); // null | 'worker' | 'ticket'
  const [from, setFrom] = useState(null); // 卡片原位矩形（FLIP 起点）
  const [mounted, setMounted] = useState(false); // false=停在卡片位置，true=展开到中间
  // 展开范围 = 聊天区（.thread-pane），不是整个窗口
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const [anchor, setAnchor] = useState(null); // 按钮组在屏幕上的位置

  const close = useCallback(() => {
    setMounted(false);
    // 先把面板缩回卡片，再真正卸载
    setTimeout(() => setOpen(null), 190);
  }, []);

  // 打开时量一下视口（窗口大小变化时重新摆）
  useEffect(() => {
    if (!open) return undefined;
    const read = () => {
      const host =
        document.querySelector(".thread-pane") ||
        document.querySelector(".list-wrap") ||
        document.body;
      const r = host.getBoundingClientRect();
      setBox({ left: r.left, top: r.top, width: r.width, height: r.height });
      const dock = document.querySelector(".dock-cards");
      if (dock) {
        const d = dock.getBoundingClientRect();
        setAnchor({ left: d.left, top: d.top, width: d.width, height: d.height });
      }
    };
    read();
    const raf = requestAnimationFrame(() => setMounted(true));
    window.addEventListener("resize", read);
    const onKey = (e) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", read);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  const steps = thread?.steps || [];
  const tickets = (thread?.tickets || []).filter((t) => t.status !== "closed" && t.status !== "rejected");
  // 只有这一轮真的在跑，才把工单算成"执行中"；否则那只是排着的活
  const workers = (thread?.busy ? tickets : []).filter(
    (t) => String(t.assignee || "").trim() && ["assigned", "fixing"].includes(String(t.status)),
  );
  const runningNames = [...workerNames];
  const undone = tickets.filter((t) => t.status !== "verify").length;
  const failedSteps = steps.filter((x) => x.ok === false).length;
  if (!tickets.length && !workers.length && !steps.length) return null;

  const pick = (kind, ev) => {
    if (open === kind) {
      close();
      return;
    }
    const r = ev.currentTarget.getBoundingClientRect();
    // 同步量好聊天区与卡片组的位置再 setState：
    // 只靠 useEffect 里异步写入的话，展开动画第一帧会拿到旧值，
    // 面板就停在卡片原位不长开。
    const pane =
      document.querySelector(".thread-pane") ||
      document.querySelector(".list-wrap") ||
      document.body;
    const pr = pane.getBoundingClientRect();
    setBox({ left: pr.left, top: pr.top, width: pr.width, height: pr.height });
    const dock = document.querySelector(".dock-cards");
    if (dock) {
      const d = dock.getBoundingClientRect();
      setAnchor({ left: d.left, top: d.top, width: d.width, height: d.height });
    }
    setFrom({ left: r.left, top: r.top, width: r.width, height: r.height });
    setOpen(kind);
    setMounted(false);
  };

  // 目标尺寸：从卡片长大，但始终待在聊天区内部
  const pad = 10;
  const gap = 8; // 面板顶边离按钮的间距
  const W = Math.max(280, Math.min(open === "worker" ? 620 : 820, box.width - pad * 2));
  // 卡片现在挂在标题栏（聊天区顶部），面板改为向下展开：
  // 可用高度 = 按钮下方到聊天区底部之间
  // 注意 anchor/box 里存的是 top+height，没有 bottom 字段，要自己加出来
  const below = anchor
    ? box.top + box.height - (anchor.top + anchor.height) - gap - pad
    : box.height * 0.6;
  const H = Math.max(200, Math.min(open === "ticket" ? 520 : 420, Math.round(below)));
  const leftBase = anchor ? anchor.left : box.left + pad;
  const target = {
    left: Math.round(Math.min(Math.max(box.left + pad, leftBase), box.left + box.width - W - pad)),
    top: Math.round(anchor ? anchor.top + anchor.height + gap : box.top + pad + 36),
    width: Math.round(W),
    height: Math.round(H),
    borderRadius: 16,
  };
  const startRect = from
    ? { left: from.left, top: from.top, width: from.width, height: from.height, borderRadius: 12 }
    : target;
  const boxStyle = mounted ? target : startRect;

  return (
    <>
      <div className="dock-host">
        <div className="dock-cards">
          {workers.length ? (
            <button
              className={"dock-card" + (open === "worker" ? " on" : "")}
              style={open === "worker" ? { visibility: "hidden" } : undefined}
              onClick={(e) => pick("worker", e)}
              title="点开看执行中的成员"
            >
              <span className="dock-dot run" />
              <b>执行中 {workers.length}</b>
              <span className="dock-names">{runningNames.slice(0, 3).join("、")}</span>
            </button>
          ) : null}
          {tickets.length ? (
            <button
              className={"dock-card" + (open === "ticket" ? " on" : "")}
              style={open === "ticket" ? { visibility: "hidden" } : undefined}
              onClick={(e) => pick("ticket", e)}
              title="点开看任务清单（原「工单」）"
            >
              <span className="dock-dot" />
              <b>任务 {tickets.length}</b>
              <span className="dock-names">未完成 {undone}</span>
            </button>
          ) : null}
          {steps.length ? (
            <button
              className={"dock-card" + (open === "flow" ? " on" : "")}
              style={open === "flow" ? { visibility: "hidden" } : undefined}
              onClick={(e) => pick("flow", e)}
              title="点开看工作流程"
            >
              <span className="dock-dot" />
              <b>工作流程 {steps.length}</b>
              <span className="dock-names">{failedSteps ? `${failedSteps} 失败` : "全部成功"}</span>
            </button>
          ) : null}
        </div>
      </div>
      {open
        ? createPortal(
            <div className={"dock-mask" + (mounted ? " in" : "")} onMouseDown={close}>
              <div
                className="dock-modal"
                role="dialog"
                style={{
                  left: boxStyle.left,
                  top: boxStyle.top,
                  width: boxStyle.width,
                  height: boxStyle.height,
                  borderRadius: boxStyle.borderRadius,
                }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="dock-modal-head">
                  <span>{open === "worker" ? "执行中" : open === "ticket" ? "工单" : "工作流程"}</span>
                  <span className="dock-modal-sub">
                    {open === "worker"
                      ? `${workers.length} 个成员在跑`
                      : open === "ticket"
                        ? `${tickets.length} 张 · 未完成 ${undone}`
                        : `${steps.length} 步 · ${failedSteps ? `${failedSteps} 步失败` : "全部成功"}`}
                  </span>
                  <button className="dock-close" onClick={close} title="收起">
                    ×
                  </button>
                </div>
                <div className="dock-modal-body">
                  {open === "worker" ? <WorkerCards thread={thread} members={members} /> : null}
                  {open === "ticket" ? (
                    <TicketBoard tickets={thread?.tickets} members={members} onAct={onTicketAct} />
                  ) : null}
                  {open === "flow" ? <StepTimeline steps={steps} busy={!!thread?.busy} /> : null}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/**
 * 聊天区实时动作条（2026-11-22，照 DSH 的做法）：
 * 以前成员干活时聊天区只有一句"正在思考"，看不到**谁在做什么**；
 * 工具步骤只活在「动态」页签里。这里把最近几步直接摊在对话里：
 *   GLM  运行命令  npm run build   2.1s
 *   Qwen 编辑      src/App.vue     0.3s
 */
function LiveSteps({ steps, busy }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!busy) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const list = useMemo(() => (steps || []).slice(-4), [steps]);
  if (!busy || !list.length) return null;
  const icon = (n) => STEP_ICON[String(n || "")] || "•";
  // ★ 2026-11-22：照 DSH 的写法 —— 步骤行只显示"人话"，不要把工具名和原始 JSON 摊出来。
  //   name → 中文（复用 TOOL_LABEL）；target 若是 JSON，抠出 path / command 再显示。
  const labelOf = (s) => {
    const n = String(s.name || "");
    if (s.label) return s.label;
    if (TOOL_LABEL[n]) return TOOL_LABEL[n];
    return n.replace(/[_-]+/g, " ");
  };
  const targetOf = (s) => {
    const raw = String(s.target || s.args || "").trim();
    if (!raw) return "";
    if (raw.startsWith("{")) {
      try {
        const o = JSON.parse(raw);
        const v = o.path || o.file || o.file_path || o.command || o.cmd || o.query || o.pattern || o.url || "";
        if (v) return String(v);
        if (o.todos && Array.isArray(o.todos)) return `${o.todos.length} 条待办`;
        return "";
      } catch {
        return "";
      }
    }
    return raw;
  };
  return (
    <div className="live-steps" role="status" aria-live="polite">
      {list.map((s, i) => {
        const tgt = targetOf(s);
        return (
          <span className={"live-step" + (s.ok === false ? " bad" : s.ok ? " ok" : "")} key={(s.ts || "") + i}>
            <b>{s.agent || "成员"}</b>
            <em>
              {icon(s.name)} {labelOf(s)}
            </em>
            {tgt ? (
              <span className="ls-target" title={tgt}>
                {tgt.replace(/\s+/g, " ").slice(0, 72)}
              </span>
            ) : null}
            {s.ms ? <i>{s.ms >= 1000 ? `${Math.round(s.ms / 100) / 10}s` : `${s.ms}ms`}</i> : null}
          </span>
        );
      })}
    </div>
  );
}

/**
 * 内置浏览器面板（2026-11-22，照 DSH 的 @deepseek-ai/dsh-client-ui-sidebar-browser）
 *
 * DSH 的做法：Desktop 用 Electron <webview>、Web 用 iframe，右侧栏开独立标签，
 * 专门用来打开 loopback（localhost）服务的页面，页面本身沙箱化（不注入 Node/Electron）。
 *
 * 我们这里的取舍：
 *   · 只有 Electron 环境有 <webview>（主进程已开 webviewTag）；浏览器里跑 vite dev
 *     时没有它，就退回 iframe —— 很多 localhost 服务会拒绝被 iframe 嵌入，
 *     所以这时给一个"在系统浏览器打开"的兜底按钮。
 *   · 地址栏可编辑：模型给的端口常常变（5173 被占就换 5174），能改比只能看有用。
 */
function WebBrowser({ url, onNavigate, onClose }) {
  const [draft, setDraft] = useState(url || "");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const ref = useRef(null);
  /** 是否 Electron（有 <webview> 自定义元素） */
  const hasWebview = typeof window !== "undefined" && !!window.agentTeams?.isElectron;
  /**
   * <webview> 只有在主进程开了 `webviewTag` 时才是真的 WebviewTag；
   * 否则 createElement('webview') 会退化成一个普通 HTMLElement（不加载任何东西）。
   * 实测：没重启主进程时 constructor.name === "HTMLElement"，面板一片空白。
   * 所以这里探一次：不是 WebviewTag 就退到 <iframe>（DSH 的 Web 版也是用 iframe），
   * 这样不重启也能立刻看到页面；重启后自动升级回 webview。
   */
  const [webviewReady, setWebviewReady] = useState(false);
  useEffect(() => {
    try {
      const probe = document.createElement("webview");
      setWebviewReady(String(probe.constructor?.name || "") === "WebviewTag");
    } catch {
      setWebviewReady(false);
    }
  }, []);

  useEffect(() => {
    setDraft(url || "");
    setLoading(true);
    setErr("");
  }, [url]);

  const go = () => {
    let u = String(draft || "").trim();
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) u = "http://" + u;
    setLoading(true);
    setErr("");
    onNavigate?.(u);
  };

  // <webview> 的事件要挂原生监听（React 不认自定义元素的这些事件）
  useEffect(() => {
    const el = ref.current;
    if (!el || !webviewReady) return undefined;
    const onStart = () => setLoading(true);
    const onStop = () => { setLoading(false); setErr(""); };
    const onFail = (e) => {
      setLoading(false);
      // -3 = ABORTED（用户主动打断，不算错误）
      if (e?.errorCode !== -3) setErr(`打不开：${e?.errorDescription || e?.errorCode || "未知错误"}`);
    };
    el.addEventListener("did-start-loading", onStart);
    el.addEventListener("did-stop-loading", onStop);
    el.addEventListener("did-fail-load", onFail);
    return () => {
      el.removeEventListener("did-start-loading", onStart);
      el.removeEventListener("did-stop-loading", onStop);
      el.removeEventListener("did-fail-load", onFail);
    };
  }, [webviewReady, url]);

  return (
    <div className="browser-pane">
      <div className="browser-bar">
        <button className="bb-btn" title="后退" onClick={() => { try { ref.current?.goBack(); } catch { /* ignore */ } }}>‹</button>
        <button className="bb-btn" title="前进" onClick={() => { try { ref.current?.goForward(); } catch { /* ignore */ } }}>›</button>
        <button className="bb-btn" title="刷新" onClick={() => { try { ref.current?.reload(); } catch { /* ignore */ } }}>⟳</button>
        <input
          className="bb-url"
          value={draft}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") go();
          }}
          title="地址（可改端口重新加载）"
        />
        <button className="bb-btn go" title="打开" onClick={go}>→</button>
        <button
          className="bb-btn"
          title="在系统浏览器打开"
          onClick={() => {
            try { window.agentTeams?.app?.openExternal?.(draft); } catch { /* ignore */ }
          }}
        >↗</button>
        <button className="bb-btn" title="关闭" onClick={onClose}>✕</button>
      </div>
      {err ? <div className="browser-err">{err}</div> : null}
      {webviewReady ? (
        <webview
          ref={ref}
          src={url}
          className={"browser-view" + (loading ? " loading" : "")}
          /* 只给页面本身权限，不给 Node / preload：照 DSH "不向页面注入 Electron" 的约束 */
          allowpopups="false"
        />
      ) : (
        /* 没有 WebviewTag 时退到 iframe（DSH 的 Web 版也是这么做的）。
           localhost 的 dev server 通常不带 X-Frame-Options，能直接嵌。 */
        <iframe
          key={url}
          ref={ref}
          src={url}
          title="内置浏览器"
          className={"browser-view" + (loading ? " loading" : "")}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
          onLoad={() => { setLoading(false); setErr(""); }}
          onError={() => { setLoading(false); setErr("iframe 加载失败：目标可能禁止被嵌入"); }}
        />
      )}
    </div>
  );
}

function ThinkingBox({ thinking, reasoning, busy }) {  const entries = Object.entries(thinking || {}).filter(([, v]) => String(v || "").trim());
  const re = Object.entries(reasoning || {}).filter(([, v]) => String(v || "").trim());
  if (!busy || (!entries.length && !re.length)) return null;
  // 每个成员分开显示：之前把所有成员拼成一个大字符串再 slice(-2400)，
  // 结果只看得到最后一个成员的最后一点，而且谁的标签都被切掉了 ——
  // 看起来像"一个人在思考"，实际是几个人同时在思考。
  const reasonBlocks = re.map(([nm, v]) => ({
    name: String(nm).split("::").pop(),
    text: String(v),
  }));
  const reasonChars = reasonBlocks.reduce((n, b) => n + b.text.length, 0);
  const text = entries.map(([nm, v]) => String(v)).join("\n\n");
  return (
    <div className="think-box">
      <div className="think-box-head">
        <span className="dot-pulse"><i /><i /><i /></span>
        <span>思考中…</span>
        <span className="think-box-meta">推理原文默认收起，点开看</span>
      </div>
      {reasonBlocks.length ? (
        /* ★ 2026-11-19：默认收起。之前是 open，一跑起来就把上万字英文思维原文
           直接铺在聊天区，用户观感是「长时间没有新内容，只有一坨英文」。 */
        <details className="think-reason">
          <summary>
            思考原文（{reasonChars} 字
            {reasonBlocks.length > 1 ? ` · ${reasonBlocks.length} 人` : ""}）
          </summary>
          {reasonBlocks.map((b) => (
            <div className="think-reason-item" key={b.name}>
              <div className="think-reason-name">{b.name}</div>
              <pre className="think-box-body reason">
                {b.text.length > 2400 ? "…" + b.text.slice(-2400) : b.text}
              </pre>
            </div>
          ))}
        </details>
      ) : null}
      {text.trim() ? (
        <pre className="think-box-body">{text.length > 1600 ? "…" + text.slice(-1600) : text}</pre>
      ) : null}
    </div>
  );
}

function ThinkingBubbles({ activity }) {
  // 巡检给的activity长这样："GLM 正在思考…（5s，5s 无新内容）"/"kimi 正在调用工具…（…）"
  // 只要"正在…"的条目就出一个占位气泡，名字取 agent 字段（没有就取第一个词）
  const list = (activity || []).filter((a) => String(a.text || "").includes("正在"));
  if (!list.length) return null;
  const seen = new Set();
  const out = [];
  for (const a of list) {
    const name = String(a.agent || String(a.text || "").split(" ")[0] || "AI");
    if (seen.has(name)) continue;
    seen.add(name);
    const detail = String(a.text || "").replace(name, "").trim();
    // ★ 2026-11-19：后端给的原文是「正在调用工具…（189s，87s 无新内容）」。
    //   直接显示 + 再补一句括号说明会变成两层括号、而且 "87s" 和 "已 1 分钟" 对不上。
    //   这里把它拆成 [阶段, 总时长, 静默时长]，重排成**一个**括号：
    //     正在调用工具… （189s · 静默 87s · 长思考，超 5 分钟会自动重试）
    //   静默没超过 20s 就不提，超过 60s 才追加"长思考"那句（推理模型的正常现象）。
    const parsed = /^([^（]*)（(\d+)s[，,]\s*(\d+)s?\s*无新内容）\s*$/.exec(detail);
    const phase = parsed ? parsed[1].trim() : detail;
    const total = parsed ? Number(parsed[2]) : 0;
    const idle = parsed ? Number(parsed[3]) : 0;
    out.push(
      <div className="bubble ai thinking" key={"thinking-" + name}>
        <div className="bubble-who">{name}</div>
        <div className="bubble-text">
          <span className="dot-pulse"><i /><i /><i /></span>
          {phase || "正在思考…"}
          {total ? (
            <span className="think-timer">
              （{total}s{idle >= 20 ? ` · 静默 ${idle}s` : ""}
              {idle >= 60 ? " · 长思考，超 5 分钟会自动重试" : ""}）
            </span>
          ) : null}
        </div>
      </div>,
    );
  }
  return out;
}

function DockTerminal({ onClose, wsPath = "" }) {
  const [items, setItems] = useState([]);
  const [sel, setSel] = useState(0);
  const [showShell, setShowShell] = useState(false);   // 真终端默认不自动开（先给日志，点 Shell 才连 PTY）
  const [msg, setMsg] = useState("");
  const [auto, setAuto] = useState(true);
  // ★ 可调高度（2026-11-06）：默认 300px，拖上边缘可以往上拉，记在 localStorage
  const [height, setHeight] = useState(() => {
    const n = Number(window.localStorage?.getItem("at.dockTermH"));
    return Number.isFinite(n) && n >= 160 ? n : 300;
  });
  const dragRef = useRef(null);
  const onGripDown = (e) => {
    e.preventDefault();
    dragRef.current = { y: e.clientY, h: height };
    const move = (ev) => {
      const d = dragRef.current;
      if (!d) return;
      const next = Math.min(760, Math.max(160, d.h + (d.y - ev.clientY)));
      setHeight(next);
    };
    const up = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      try {
        window.localStorage?.setItem("at.dockTermH", String(heightRef.current));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const heightRef = useRef(height);
  heightRef.current = height;

  // 打开过的地址记下来，避免每次轮询都弹浏览器
  const openedUrls = useRef(new Set());
  const pull = async () => {
    const r = await ask("runStatus");
    if (r?.error) {
      setMsg("当前后端版本较旧，重启应用后这里才能显示运行输出");
      return;
    }
    const list = (r?.data?.items || []).slice();
    setItems(list);
    // ★ 发现 dev server 地址就自动开浏览器（2026-11-08）
    for (const it of list) {
      const u = String(it?.url || "").trim();
      if (!u || openedUrls.current.has(u)) continue;
      openedUrls.current.add(u);
      try {
        window.agentTeams?.app?.openExternal?.(u);
      } catch {
        /* 浏览器打不开就算了 */
      }
    }
  };

  useEffect(() => {
    pull();
    if (!auto) return undefined;
    const t = setInterval(pull, 1500);
    return () => clearInterval(t);
  }, [auto]);

  const cur = items[sel] || null;
  // ★ 从输出里认出"本地地址"（2026-11-06）
  //
  // 用户踩过的坑：项目 vite 被别的东西占了 5173，实际起在 5174，
  // 他去开 5173 看到的是 Agent Teams 自己的界面 —— 以为"跑的不是我的项目"。
  // 所以把日志里的 Local:/http://localhost:PORT 抓出来，直接在头部给个可点的地址。
  const url = (() => {
    const t = String(cur?.tail || '');
    const hits = t.match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+\/?/g);
    return hits && hits.length ? hits[hits.length - 1] : '';
  })();

  return (
    <div className="dock-term" style={{ height }}>
      <div className="dock-term-grip" title="拖动调整终端高度" onMouseDown={onGripDown} />
      <div className="dock-term-head">
        <span className="dock-term-title">终端</span>
        <div className="dock-term-tabs">
          {/* 真终端页签：背后是 node-pty，可输入、有颜色 */}
          <button
            className={"dock-term-tab" + (showShell ? " on" : "")}
            onClick={() => setShowShell(true)}
            title="真终端（可输入命令）"
          >
            <span className={"term-dot" + (showShell ? " live" : "")} />
            Shell
          </button>
          {items.map((it, i) => (
            <button
              key={it.pid + it.label}
              className={"dock-term-tab" + (i === sel ? " on" : "")}
              onClick={() => { setSel(i); setShowShell(false); }}
              title={it.log || ""}
            >
              <span className={"term-dot" + (it.alive ? " live" : "")} />
              {it.label}
              {!it.alive ? <span className="dock-term-dead">已退出</span> : null}
            </button>
          ))}
          {!items.length ? <span className="dock-term-empty">还没有启动进程 —— 在「文件」里点「运行」</span> : null}
        </div>
        {url ? (
          <a
            className="dock-term-url"
            href={url}
            title={"在浏览器打开 " + url}
            onClick={(e) => {
              e.preventDefault();
              try {
                window.open(url, "_blank");
              } catch {
                /* ignore */
              }
            }}
          >
            {url.replace(/^https?:\/\//, "").replace(/\/$/, "")} ↗
          </a>
        ) : null}
        <button className="dock-term-btn" onClick={pull} title="立即刷新一次">刷新</button>
        <button
          className="dock-term-btn danger"
          title="停止全部进程"
          onClick={async () => {
            const r = await ask("fileStop");
            setMsg(r?.data?.ok ? "已停止全部" : "没有在跑的进程");
            setTimeout(pull, 400);
          }}
        >
          停止
        </button>
        <button className="dock-term-btn icon" title="收起终端" onClick={onClose}>
          ✕
        </button>
      </div>
      {showShell ? (
        // 真终端：背后是 node-pty 的 shell，可输入命令、有 ANSI 颜色
        <div className="dock-term-pty">
          <PtyTerminal cwd={wsPath} height={Math.max(120, height - 70)} />
        </div>
      ) : (
        <pre className="dock-term-out">{cur ? (cur.tail || "（等待输出…）") : msg || "选择一个进程查看输出"}</pre>
      )}
    </div>
  );
}

/**
 * 终端面板（2026-11-06）
 *
 * 用户要求："做一个终端窗口页面" —— 把 Release/data/run-*.log 的内容
 * 直接在界面里看，不用去翻文件夹。
 *
 * 数据来自后端 runStatus：当前跑起来的进程（pid / 标签 / 是否存活）+ 各自动日志尾部。
 * 每 1.5 秒拉一次，相当于 tail -f。
 */
function TerminalPanel({ onClose }) {
  const [items, setItems] = useState([]);
  const [sel, setSel] = useState(0);
  const [msg, setMsg] = useState("");
  const [auto, setAuto] = useState(true);

  const pull = async () => {
    const r = await ask("runStatus");
    if (r?.error) {
      // 后端还是旧版本（没有 runStatus）时别显示"没有进程"，要给可执行的提示
      setMsg("当前后端版本较旧，重启应用后这里才能显示运行输出");
      return;
    }
    const list = (r?.data?.items || []).slice();
    setItems(list);
  };

  useEffect(() => {
    pull();
    if (!auto) return;
    const t = setInterval(pull, 1500);
    return () => clearInterval(t);
  }, [auto]);

  const cur = items[sel] || null;

  const stopAll = async () => {
    const r = await ask("fileStop");
    setMsg(r?.data?.ok ? "已停止全部进程" : "当前没有在跑的进程");
    setTimeout(pull, 400);
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet term-sheet" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>终端 · 运行输出</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>

        <div className="term-wrap">
          <aside className="term-list">
            {items.length === 0 ? (
              <div className="term-empty">还没有启动任何进程。<br />在「文件」面板里点「运行」，这里就会显示输出。</div>
            ) : (
              items.map((it, i) => (
                <button
                  key={it.pid + it.label}
                  className={"term-item" + (i === sel ? " on" : "")}
                  onClick={() => setSel(i)}
                  title={it.log || ""}
                >
                  <span className={"term-dot" + (it.alive ? " live" : "")} />
                  <span className="term-label">{it.label}</span>
                  <span className="term-pid">{it.pid}</span>
                </button>
              ))
            )}
          </aside>

          <pre className="term-out">
            {cur ? (cur.tail || "（这个进程还没有输出）") : "选择左边的进程查看输出"}
          </pre>
        </div>

        <footer className="term-foot">
          <label className="term-auto">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            自动刷新
          </label>
          <button className="ws-pick sm" onClick={pull}>刷新</button>
          <button className="ws-pick sm del" onClick={stopAll}>停止全部</button>
          <span className="term-msg">{msg}</span>
        </footer>
      </div>
    </div>
  );
}

function NewTeamPanel({ workspace, onClose, onCreated }) {
  const [agents, setAgents] = useState([]);
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState("👥");
  const [prompt, setPrompt] = useState("");
  const [picked, setPicked] = useState({});   // agentId -> true
  const [msg, setMsg] = useState("");

  useEffect(() => {
    (async () => {
      const a = await ask("agents");
      const list = (a?.data?.items || a?.data || []).map((x) => ({ id: x.id, name: x.name }));
      setAgents(list);
    })();
  }, []);

  const create = async () => {
    if (!name.trim()) { setMsg("先给团队起个名字"); return; }
    const ids = Object.keys(picked);
    const members = ids.map((agentId) => ({ agentId }));
    if (!members.length) { setMsg("至少选一个成员"); return; }
    const r = await ask("createTeam", {
      workspacePath: workspace?.path || "",
      name: name.trim(),
      avatar: avatar.trim() || "👥",
      prompt: prompt.trim(),
      members,
      hostAgentId: ids[0] || "",
    });
    if (r?.data?.ok) {
      onCreated?.();
      onClose?.();
    } else {
      setMsg(r?.error || r?.data?.error || "创建失败");
    }
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>新建团队{workspace?.name ? " · " + workspace.name : ""}</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          <label className="row">
            <span>头像</span>
            <input type="text" value={avatar} onChange={(e) => setAvatar(e.target.value)} maxLength={4} style={{ width: 60 }} />
            <span className="hint">填一个 emoji 或 1~2 个字</span>
          </label>
          <label className="row">
            <span>名称</span>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：前端攻坚组" />
          </label>
          <section>
            <h4>这个团队用来做什么（会作为团队共享提示）</h4>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="例如：负责 Vue3 + Vite 前端重构，产出可直接运行的代码与改动说明。"
            />
          </section>
          <section>
            <h4>成员（{Object.keys(picked).length} 人，第一个为负责人）</h4>
            <div className="member-picker">
              {agents.map((a) => (
                <label className="pick" key={a.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={Object.prototype.hasOwnProperty.call(picked, a.id)}
                    onChange={() => {
                      setPicked((p) => {
                        const n = { ...p };
                        if (Object.prototype.hasOwnProperty.call(n, a.id)) delete n[a.id];
                        else n[a.id] = true;
                        return n;
                      });
                    }}
                  />
                  <span>{a.name}</span>
                </label>
              ))}
              {!agents.length && <span className="hint">还没有 AI，先去 AI 页签添加</span>}
            </div>
          </section>
          <div className="row">
            <span className="hint">{msg}</span>
            <button className="send" onClick={create}>创建团队</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 群设置（v24.0）：名称 / 描述 / 共享提示 / 成员 */
function PickGroupPanel({ groups, agents, current, onPick, onPickAgent, onDeleted, onClose }) {
  // 团队 = kind==='work'（2026-11-09 去身份卡：不再用 hasIdentity 判断）
  const isTeam = (g) => g.kind === "work";
  // 只列壳子（没绑工作区的模板）：已绑定的实例不出现，避免同一个团队重复显示
  // 团队壳子 = 工作区/群组里没绑工作区、也不是克隆实例的
  // 不再要求"必须有身份卡"——否则刚建好还没发卡的团队在弹窗里根本看不到
  // 团队（壳子）：同名只出现一张卡；已经绑到**当前工作区**的不再出现，
  // 绑到别的工作区仍然可以选（选中会给当前工作区克隆一份，互不影响）。
  // 团队 = 有成员 + 有身份卡 + 不是克隆实例（这才是"团队面板里的团队"）
  // 排掉：空工作区壳子(0卡0AI)、普通群聊(0卡)、克隆子团队(templateId)
  // 这里列的就是"壳子"（团队本身），和当前工作区绑没绑无关：
  // 选中后弹窗内容不变，只在「团队」页里给这个团队增加一条工作区实例。
  const byName = new Map();
  for (const g of groups || []) {
    // 2026-11-09：只认 kind==='work'。
    // 以前这里还带上了 kind==='group'（老数据团队也存 group），
    // 结果普通群聊（比如 "Test"）也被当成团队列进来。
    if (g.kind !== "work") continue;
    if (String(g.templateId || "").trim()) continue; // 克隆实例不是壳子
    if ((g.members || 0) <= 0) continue;
    const key = String(g.name || "").trim() || String(g.id);
    if (!byName.has(key)) byName.set(key, g);
  }
  const teamGroups = [...byName.values()];

  const Row = ({ id, name, sub, onPick: pick, isCur }) => (
    <button className={"pick-row" + (isCur ? " on" : "")} onClick={() => pick(id)}>
      <span className="pick-name">{name}</span>
      {sub ? <span className="pick-sub">{sub}</span> : null}
      {isCur ? <span className="pick-cur">当前</span> : null}
    </button>
  );

  return (
    <div className="sheet-mask pick-mask" onClick={onClose}>
      <div className="sheet sm" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>选择要放进这个工作区的团队</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          {/* 只有团队可以放进工作区（2026-11-09）：AI 与群聊不再列在这里 */}
          <div className="pick-cols">
            <div className="pick-col">
              <h4>团队<span className="pick-n">{teamGroups.length}</span></h4>
              <div className="pick-tiles">
                {teamGroups.map((g) => (
                  <div className="pick-tile-wrap" key={g.id}>
                    <button
                      className={"pick-tile" + (g.id === current ? " on" : "")}
                      onClick={() => onPick(g.id)}
                      title={g.ws || "未加入工作区"}
                    >
                      <GroupAvatar members={g.avatars || []} size={26} />
                      <span className="pt-name">{g.name}</span>
                      <span className="pt-sub">{(g.members || 0)} AI</span>
                      {/* 工作区 / 未绑定 标签只出现在「团队」页，弹窗里不显示（2026-11-08） */}
                    </button>
                    <button
                      className="pick-del"
                      title="彻底删除这个团队（含对话、工单、记忆）"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!(await appConfirm(`彻底删除团队「${g.name}」？\n\n它的对话、工单、记忆都会被清空，无法恢复。`))) return;
                        await ask("deleteGroup", { groupId: g.id });
                        onDeleted?.();
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                {!teamGroups.length ? <p className="hint">还没有团队</p> : null}
              </div>
            </div>

          </div>
        </div>
      </div>
    </div>
  );
}

/** 新建群聊（v26.1）：命名 + 勾选 AI 成员拉进群 */
function NewGroupPanel({ onClose, onCreated }) {
  const [name, setName] = useState("");
  const [agents, setAgents] = useState([]);
  const [picked, setPicked] = useState([]);

  useEffect(() => {
    ask("agents").then((r) => r?.data && setAgents(r.data));
  }, []);

  const toggle = (id) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const create = async () => {
    await ask("createGroup", { name: name || "新群聊", members: picked });
    onCreated?.();
    onClose();
  };

  return (
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>新建群聊</span>
          <button className="x" onClick={onClose}>✕</button>
        </header>
        <div className="sheet-body">
          <label className="row">
            <span>群名称</span>
            <input type="text" value={name} placeholder="例如：产品需求评审"
                   onChange={(e) => setName(e.target.value)} />
          </label>
          <section>
            <h4>拉 AI 成员进群（{picked.length}）</h4>
            <div className="member-picker">
              {agents.map((a) => (
                <label className="pick" key={a.id}>
                  <input type="checkbox" checked={picked.includes(a.id)} onChange={() => toggle(a.id)} />
                  {a.name}
                </label>
              ))}
              {agents.length === 0 && <span className="hint">还没有 AI，先去「AI」页签里新增一个</span>}
            </div>
          </section>
          <div className="row">
            <span className="hint">建好后可在「会话设置」里继续调整成员与共享提示</span>
            <button className="send" onClick={create}>创建群聊</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** AI 管理（v24.2）：列表 + 编辑表单 */
function DialogQueue() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const timer = setInterval(async () => {
      const r = await ask("dialogs");
      const list = r?.data;
      if (Array.isArray(list) && list.length > 0) {
        setItems((prev) => prev.concat(list));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  if (items.length === 0) return null;
  const cur = items[0];
  return (
    <div className="sheet-mask" onClick={() => setItems((p) => p.slice(1))}>
      <div className="sheet" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
        <header className="sheet-head">
          <span>{cur.title || "提示"}</span>
          <button className="x" onClick={() => setItems((p) => p.slice(1))}>✕</button>
        </header>
        <div className="sheet-body">
          <p style={{ whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{cur.message}</p>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button className="send" onClick={() => setItems((p) => p.slice(1))}>知道了</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 下拉选择：不用原生 <select>（原生选项是系统样式，蓝色高亮，跟界面格格不入）
 * 这里做成工作区文件树/菜单那种卡片弹出层（2026-11-07）。
 */

function App() {

  // ★ 聊天里的文件链接不要导航（2026-11-07）
  //
  // 成员按 DSH 的写法在回复里写 [pom.xml](backend/pom.xml)，
  // 服务端会渲染成 <a href="backend/pom.xml">。在 Electron 里点它会把整个窗口
  // 导航到一个不存在的相对 URL —— 应用直接白屏。
  // 这里统一拦下来：http(s) 走外部浏览器，其余当作工作区相对路径，不导航。
  useEffect(() => {
    const onClick = (e) => {
      const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
      if (!a) return;
      const href = String(a.getAttribute("href") || "");
      if (!href) return;
      if (/^https?:\/\//i.test(href)) return;   // 外链交给默认行为/浏览器
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  const [cards, setCards] = useState([]);
  const [thread, setThread] = useState(null);
  const [sidebar, setSidebar] = useState(null);
  // 多会话（2026-11-11）：当前团队的会话列表 + 会话下拉是否展开
  const [sessions, setSessions] = useState([]);
  const [sessPop, setSessPop] = useState(false);
  // 自动模式 / 目标 / 触发器（2026-11-11）
  const [auto, setAuto] = useState(null);
  const [autoPop, setAutoPop] = useState(false);
  const autoBtnRef = useRef(null);
  const [autoPos, setAutoPos] = useState({ left: Math.max(8, window.innerWidth - 392), top: 72 });
  // 下拉用 portal 渲染到 body（线程面板里有层叠/裁剪，直接放在头部会被气泡盖住）
  const sessBtnRef = useRef(null);
  const [sessPos, setSessPos] = useState({ left: 0, top: 0 });
  // 「新会话」后的短暂提示（几秒后自己消失）
  const [newSessNote, setNewSessNote] = useState("");
  const [zoom, setZoom] = useState(null);
  // 侧边栏收起 / 展开（左上角那枚按钮，替代原来的「看板」入口）
  const [sideOpen, setSideOpen] = useState(true);
  // 侧边栏两页：工作区（工作区 + 团队）/ 会话（单聊 + 群聊）
  const [sideView, setSideView] = useState("ws");
  // 输入框下面那行：工作空间 / 权限（点开向上弹出）
  const [wsPop, setWsPop] = useState(false);
  const [wsClosing, setWsClosing] = useState(false);
  const [permPop, setPermPop] = useState(false);
  // 侧边栏「＋」的下拉：新建 AI / 新建群聊
  const [newPop, setNewPop] = useState(false);
  // 工作空间：标签本身就是弹层的来源，点开时标签自己"长大"成面板（FLIP）
  const wsTabRef = useRef(null);
  const wsPopRef = useRef(null);
  /** 标签 → 面板：从标签的屏幕矩形放大到面板的真实矩形 */
  const morphWsOpen = useCallback(() => {
    const el = wsPopRef.current;
    const tab = wsTabRef.current;
    if (!el || !tab) return;
    const from = tab.getBoundingClientRect();
    const to = el.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const sx = from.width / to.width;
    const sy = from.height / to.height;
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    el.style.transformOrigin = "0 0";
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.55, borderRadius: "22px" },
        { transform: "none", opacity: 1, borderRadius: "16px" },
      ],
      { duration: 260, easing: "cubic-bezier(.22, 1, .36, 1)" },
    );
  }, []);
  // 收起：面板缩回标签的位置，再卸载
  const closeWs = useCallback(() => {
    const el = wsPopRef.current;
    const tab = wsTabRef.current;
    if (!el || !tab) {
      setWsPop(false);
      return;
    }
    const from = el.getBoundingClientRect();
    const to = tab.getBoundingClientRect();
    const sx = Math.max(0.04, to.width / from.width);
    const sy = Math.max(0.04, to.height / from.height);
    const dx = to.left - from.left;
    const dy = to.top - from.top;
    setWsClosing(true);
    const anim = el.animate(
      [
        { transform: "none", opacity: 1, borderRadius: "16px" },
        { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.25, borderRadius: "22px" },
      ],
      { duration: 190, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" },
    );
    const done = () => {
      setWsPop(false);
      setWsClosing(false);
    };
    anim.onfinish = done;
    // 兜底：动画事件没来也要收回去
    window.setTimeout(done, 260);
  }, []);
  // 面板挂载后立刻从标签位置展开（同一帧内测量，避免先闪一下再动）
  useLayoutEffect(() => {
    if (!wsPop || wsClosing) return;
    morphWsOpen();
  }, [wsPop, wsClosing, morphWsOpen]);
  const [filesRev, setFilesRev] = useState(0);

  // ★ 跑任务期间持续刷新文件树（2026-11-07 用户反馈"文件夹比代码慢"）
  //   以前只有"写入步骤完成"才刷一次 → 代码区已经在流式显示内容，
  //   文件树还是空的。现在只要有任务在跑，每秒重列一次目录。
  useEffect(() => {
    if (!thread?.busy) return undefined;
    const t = setInterval(() => setFilesRev((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, [thread?.busy]);
  const lastTouchRef = useRef("");
  const [zoomSrc, setZoomSrc] = useState("grid"); // 放大来源表面：grid | side
  const [stageMode, setStageMode] = useState("list"); // 固定为对话列表模式（卡片墙已去掉）
  const [listSel, setListSel] = useState(null); // 列表模式下选中的 AI（微信式的"当前会话"）
  // ★ 输入框已改成悬浮（绝对定位，不占布局高度）→ 滚动区要按输入框实际高度让位，
  //   否则最后一条消息会永久压在输入框底下。高度会随内容/续跑条变化，所以要实测。
  const composerRef = useRef(null);
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const apply = () => {
      const host = el.closest(".stage-main");
      if (host) host.style.setProperty("--composer-h", Math.ceil(el.offsetHeight) + "px");
    };
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 当前会话类型：group=群聊（看全群流水）| direct=单聊（只看这个 AI）
  const curKind = (sidebar?.items || []).find((g) => g.id === sidebar?.current)?.kind;
  // 是否真的选中了一条存在的会话（current 可能指向已删除的组）
  const hasSession = !!(sidebar?.current && (sidebar?.items || []).some((g) => g.id === sidebar.current));
  // 选中项已经变了、thread 还是上一个团队的：不要先渲染"没有消息"的空页
  const threadLoading = !!sidebar?.current
    && (!thread || (!!thread.gid && thread.gid !== sidebar.current));
  // 群聊与工作区团队都是"多成员会话"：头部显示团队名 + 成员 + 工作模式
  const isMulti = curKind === "group" || curKind === "work";
  const curMode = (sidebar?.items || []).find((g) => g.id === sidebar?.current)?.mode || "Parallel";
  // 接活中的成员集合：他们的实时输出放到"执行中"卡片，不在聊天区单独占气泡
  const workerNames = useMemo(() => {
    const set = new Set();
    (thread?.tickets || []).forEach((t) => {
      const who = String(t.assignee || "").trim();
      if (who && ["assigned", "fixing"].includes(String(t.status))) set.add(who);
    });
    return set;
  }, [thread?.tickets]);
  const curName = (sidebar?.items || []).find((g) => g.id === sidebar?.current)?.name;
  const [from, setFrom] = useState(null);
  const [hosted, setHosted] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showFiles, setShowFiles] = useState(false);
  const [showTeam, setShowTeam] = useState(false);
  const [showIdentity, setShowIdentity] = useState(false); // 身份库独立面板
  // ★ 布局诊断（2026-11-10）：每 2 秒把真实测量值发回后端 trace，
  //   连续 30 次（约 1 分钟），覆盖"打开面板 / 点代码"等各种状态。
  useEffect(() => {
    let n = 0;
    const report = () => {
      try {
        const info = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            x: Math.round(r.x), w: Math.round(r.width),
            flex: cs.flex, order: cs.order, pos: cs.position,
            disp: cs.display, mw: cs.minWidth, xw: cs.maxWidth,
          };
        };
        ask("diagLayout", {
          data: {
            n: n,
            win: window.innerWidth,
            grid: info(".grid"),
            main: info(".grid > .stage-main"),
            pane: info(".grid > .stage-pane"),
            split: info(".stage-pane .pane-split"),
            code: info(".stage-pane .pane-code"),
            files: info(".stage-pane .pane-files"),
          },
        });
      } catch {
        /* ignore */
      }
    };
    const id = setInterval(() => {
      report();
      n += 1;
      if (n > 30) clearInterval(id);
    }, 2000);
    report();
    return () => clearInterval(id);
  }, []);
  const [codeOpen] = useState(true);                  // 代码区固定展开：和文件区始终左右分栏
  const [filesOpen, setFilesOpen] = useState(true);   // 文件区域是否展开
  const [dockTerm, setDockTerm] = useState(false);           // 终端（贴文件/代码区下方）
  const [stagePane, setStagePane] = useState(null); // 主区右侧面板："files" | "code" | "board" | "browser" | null
  // ★ 2026-11-22 内置浏览器（照 DSH 的 sidebar-browser）：把 localhost 的页面开在应用里，
  //   而不是甩给系统浏览器。Electron 下用 <webview>（主进程已开 webviewTag）。
  const [browserUrl, setBrowserUrl] = useState("");
  const openBrowser = useCallback((url) => {
    const u = String(url || "").trim();
    if (!u) return;
    setBrowserUrl(u);
    setStagePane("browser");
  }, []);
  // ★ 2026-11-22 自动弹标签（目标要求）：成员把服务跑起来后，消息里会带
  //   http://localhost:5173 这种地址 —— 检测到就自动开一次内置浏览器，
  //   同一个地址只弹一次（用户关掉后不会反复弹）。
  const autoBrowserRef = useRef("");
  useEffect(() => {
    const msgs = thread?.messages || [];
    if (!msgs.length) return;
    // 只看最后 3 条，避免翻历史时突然弹窗
    for (let i = msgs.length - 1; i >= Math.max(0, msgs.length - 3); i -= 1) {
      const raw = String(msgs[i]?.text ?? "");
      const m = raw.match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}[^\s"'）)】\]]*/i);
      if (m && m[0] !== autoBrowserRef.current) {
        autoBrowserRef.current = m[0];
        openBrowser(m[0]);
      }
    }
    // openBrowser 是 useCallback([])，稳定
  }, [thread?.messages, openBrowser]);
  // 右侧面板宽度（可拖动改变；null = 用默认 560）
  // 面板宽度：默认 null（走 CSS 的 560px）。不再读 localStorage 旧值 ——
  // 之前存进去的超大值会把聊天区挤成 0，整屏只剩代码区。
  const [paneW, setPaneW] = useState(null);
  // 文件区宽度（px；null = 用默认 25%）。可拖动代码区/文件区之间的分隔条。
  const [filesW, setFilesW] = useState(null);
  const filesDragRef = useRef(null);
  const onFilesResizeDown = (e) => {
    e.preventDefault();
    const filesEl = e.currentTarget.parentElement?.querySelector(".pane-files");
    const startW = filesEl ? filesEl.getBoundingClientRect().width : 260;
    filesDragRef.current = { x: e.clientX, w: startW };
    const move = (ev) => {
      const d = filesDragRef.current;
      if (!d) return;
      const next = Math.round(Math.min(560, Math.max(140, d.w - (ev.clientX - d.x))));
      setFilesW(next);
    };
    const up = () => {
      filesDragRef.current = null;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  // 拖左边缘改宽度
  const paneDragRef = useRef(null);
  const onPaneResizeDown = (e) => {
    e.preventDefault();
    const el = e.currentTarget.parentElement;
    const startW = el ? el.getBoundingClientRect().width : 560;
    paneDragRef.current = { x: e.clientX, w: startW };
    const move = (ev) => {
      const d = paneDragRef.current;
      if (!d) return;
      const next = Math.round(Math.min(720, Math.max(320, d.w - (ev.clientX - d.x))));
      setPaneW(next);
    };
    const up = () => {
      paneDragRef.current = null;
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setPaneW((w) => w);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  const [codeFile, setCodeFile] = useState(null);
  const [showTree, setShowTree] = useState(true);    // 代码模式默认并排显示文件树（占 1/3）
  const [treePct, setTreePct] = useState(33);        // 文件栏占比（可拖动调整）
  const splitDragRef = useRef(null);                 // 拖动中：{ startX, startPct, total }
  const splitterRef = useRef(null);                  // 分隔条 DOM（用原生事件绑定拖动）
  const [writeError, setWriteError] = useState("");   // 最近一次写文件失败的原因
  const lastLivePathRef = useRef("");                 // 实时写入：上次渲染的文件
  const lastLiveCharsRef = useRef(-1);                // 实时写入：上次渲染的字符数
  const [codeTabs, setCodeTabs] = useState([]);   // 已打开的文件标签
  const threadBodyRef = useRef(null);   // 消息区：新消息/思考气泡出现时自动滚到底
  const [sbThumb, setSbThumb] = useState({ top: 0, height: 0, show: false }); // 自绘细滚动条
  useEffect(() => {
    const el = threadBodyRef.current;
    if (!el) return;
    const sync = () => {
      const sh = el.scrollHeight, ch = el.clientHeight;
      if (sh <= ch + 2) { setSbThumb((p) => (p.show ? { top: 0, height: 0, show: false } : p)); return; }
      const h = Math.max(28, Math.round((ch / sh) * ch));
      const maxTop = ch - h;
      const top = Math.round((el.scrollTop / (sh - ch)) * maxTop);
      setSbThumb({ top, height: h, show: true });
    };
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    const t = setTimeout(sync, 120);
    return () => { el.removeEventListener("scroll", sync); ro.disconnect(); clearTimeout(t); };
  }, [thread?.messages?.length, listSel, curKind]);   // 代码面板当前展示的文件 { path, name, text, tooBig }
  const [agentList, setAgentList] = useState([]);   // 侧栏 AI 页签：全部 AI

  const [showOverview, setShowOverview] = useState(false);
  const [ovFrom, setOvFrom] = useState(null); // 「概览」按钮原位矩形（FLIP 起点）
  const [settingsFrom, setSettingsFrom] = useState(null); // 「设置」按钮原位矩形（FLIP 起点，与概览同款动效）
  const [showGroup, setShowGroup] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [sidePage, setSidePage] = useState("home"); // 工作区页签：home | ai | chat
  // 当前右侧打开的是不是"群聊"（决定要不要用气泡版式）
  const [chatSel, setChatSel] = useState(false);
  const [selKind, setSelKind] = useState(null); // 当前会话的类型：work | direct | group
  // 工作区卡片（底层 = 绑定真实文件夹的 work 群组）：初始长条形，点击向下展开
  // 工作区卡片：真实来源是数据库里 kind=work 且有 workspace_path 的会话（按路径去重）
  const [wsExtra, setWsExtra] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem("at.wsExtra") || "[]");
      return Array.isArray(s) ? s : [];
    } catch { return []; }
  });
  const [wsHidden, setWsHidden] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem("at.wsHidden") || "[]");
      return Array.isArray(s) ? s : [];
    } catch { return []; }
  });
  // 工作区显示名（路径 → 自定义名字）：只改显示，不动物理文件夹和绑定
  const [wsNames, setWsNames] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem("at.wsNames") || "{}");
      return s && typeof s === "object" && !Array.isArray(s) ? s : {};
    } catch { return {}; }
  });
  const [wsMenu, setWsMenu] = useState(null); // 当前打开「⋯」菜单的工作区 id
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approvalHistory, setApprovalHistory] = useState([]);
  const [planEditOpen, setPlanEditOpen] = useState(false);
  const [planReview, setPlanReview] = useState(null);
  // 待批准计划：2026-11-22 用户要求**默认展开**整张卡（以前默认收成一条横幅，要点「详情」）。
  // 收起后仍回到横幅，右上角「收起」可切。
  const [planOpen, setPlanOpen] = useState(true);
  // 换了新计划（planId 变了）：同样直接展开，别让用户再点一次
  useEffect(() => { setPlanOpen(true); }, [thread?.pendingPlan?.planId]);
  const [runPanelOpen, setRunPanelOpen] = useState(false);
  const [focusTask, setFocusTask] = useState("");
  const [ralphObjective, setRalphObjective] = useState("");
  const [ralphRounds, setRalphRounds] = useState(8);
  const [ralphAgent, setRalphAgent] = useState("");
  const wsSeq = useRef(1);
  const [openWs, setOpenWs] = useState(null); // 当前展开的工作区卡片 id
  const [wsShowAll, setWsShowAll] = useState(() => new Set()); // 这些工作区展开"其余会话"
  const [newTeamFor, setNewTeamFor] = useState(null);   // 正在为哪个工作区新建团队
  useEffect(() => {
    localStorage.setItem("at.wsExtra", JSON.stringify(wsExtra));
  }, [wsExtra]);
  useEffect(() => {
    localStorage.setItem("at.wsHidden", JSON.stringify(wsHidden));
  }, [wsHidden]);
  useEffect(() => {
    localStorage.setItem("at.wsNames", JSON.stringify(wsNames));
  }, [wsNames]);
  useEffect(() => {
    if (!wsMenu) return;
    const onDown = (e) => {
      if (!e.target.closest?.(".ws-menu, .ws-act-more")) setWsMenu(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [wsMenu]);
  const addWorkspace = async () => {
    // 新建工作区 = 让用户选一个真实文件夹（AI 之后就在这个文件夹里干活）
    let picked = null;
    // ① Electron 原生对话框：能拿到真实绝对路径（唯一可靠的方式）
    if (window.agentTeams?.fs?.pickFolder) {
      const r = await window.agentTeams.fs.pickFolder();
      // ★ 主进程返回的是**路径字符串**（取消时为 null），不是 {ok,path}。
      //   以前这里按对象判断 → 永远拿不到路径 → 选完文件夹毫无反应（2026-11-08 修复）
      const asName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);
      if (typeof r === 'string' && r.trim()) {
        picked = { path: r.trim(), name: asName(r) };
      } else if (r && typeof r === 'object' && r.path) {
        picked = { path: r.path, name: r.name || asName(r.path) };
      }
    }
    // ② 后端（无窗口模式拿不到系统对话框，返回 headless）
    if (!picked) {
      const r = await ask("pickFolder");
      if (r?.data?.ok && r.data.path) picked = { path: r.data.path, name: r.data.name };
    }
    // ③ 浏览器兜底：只有文件夹名，没有盘符路径
    if (!picked && window.showDirectoryPicker) {
      try {
        const dir = await window.showDirectoryPicker();
        picked = { path: dir.name, name: dir.name };
      } catch {
        return; // 用户取消
      }
    }
    // ④ 手输兜底（2026-11-08）
    //    Electron 的文件夹对话框如果拿不到（IPC 没注册/被拦），
    //    showDirectoryPicker 在 Electron 里也不可用 → 以前会**静默返回**，
    //   用户看到的就是"点＋没反应"。这里给一条手输路径的兜底。
    if (!picked) {
      const typed = window.prompt(
        '请输入工作区文件夹的绝对路径（例如 D:\\MyProject）\n留空则取消',
        '',
      );
      if (!typed || !typed.trim()) return;
      const p = typed.trim();
      picked = { path: p, name: p.split(/[\\/]/).filter(Boolean).pop() || p };
    }
    // 底层：创建绑定该文件夹的 work 群组（宿主端会落库并切换过去）
    const created = await ask("createGroup", {
      name: picked.name || "新工作区",
      members: [],
      workspacePath: picked.path,
    });
    wsSeq.current += 1;
    const id = created?.data?.id || `ws-${Date.now()}`;
    setWsHidden((list) => list.filter((p) => p !== String(picked.path || "").toLowerCase()));
    setWsExtra((w) => {
      const key = String(picked.path || "").toLowerCase();
      if (w.some((x) => String(x.path || "").toLowerCase() === key)) return w;
      return [...w, { id: "ws:" + key || id, name: picked.name || `工作区 ${wsSeq.current}`, path: picked.path }];
    });
    pull();
  };
  const [showPick, setShowPick] = useState(false); // 群聊选择弹窗（工作区卡片内「选择群聊」）
  const [pickWs, setPickWs] = useState(null);     // 从哪个工作区点开的（决定生成哪个“团队”会话）
  const pickGroup = (w) => {
    setPickWs(w || null);
    setShowPick(true);
  };
  const [showAgents, setShowAgents] = useState(false);
  const [agentPick, setAgentPick] = useState(null); // 从 AI 卡「编辑」进管理面板时预选的 AI 名
  const [aiEditOpen, setAiEditOpen] = useState(null); // AI 页签里向下展开了「编辑 / 删除」的单聊行 id
  const [grpEditOpen, setGrpEditOpen] = useState(null); // 群聊页签里向下展开了「设置 / 删除」的群行 id
  // 顶栏功能收纳：「⋯」菜单聚合所有面板入口，保持界面极简
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  // 窗口最大化状态：悬浮控制簇按钮的图标随系统状态切换（Electron IPC / WPF 桥双通道）
  const [maxed, setMaxed] = useState(false);
  useEffect(() => {
    const w = window.agentTeams?.win;
    if (w) {
      w.state().then(setMaxed).catch(() => {});
      // 双击拖拽区 / Win11 贴靠等系统行为改变最大化状态时同步图标
      return onPush((m) => { if (m?.push === "win") setMaxed(!!m.data?.max); });
    }
    ask("win.state").then((r) => r?.data && setMaxed(!!r.data.max)).catch(() => {});
  }, []);
  const winCmd = (cmd) => {
    const w = window.agentTeams?.win;
    if (w) {
      if (cmd === "min") w.minimize();
      else if (cmd === "max") w.toggleMax().then((m) => typeof m === "boolean" && setMaxed(m));
      else if (cmd === "close") w.close();
      return;
    }
    ask("win." + cmd).then((r) => {
      if (cmd === "max" && r?.data) setMaxed(!!r.data.max);
    }).catch(() => {});
  };
  const toggleMax = () => winCmd("max");

  // 空白处按下拖动窗口 / 双击切换最大化（WPF 无边框壳走桥命令；Electron 用控制簇的 app-region）
  const onChromeMouseDown = (e) => {
    if (e.button !== 0) return;
    if (window.agentTeams) return; // Electron：拖拽交给 -webkit-app-region
    if (e.target.closest("button, input, select, textarea, a, .card, .side, .dock, .bar-pop, .ws-card, .sheet, .float-ctrl, .ov-card, .zoom-card")) return;
    ask("win.drag").catch(() => {});
  };
  const onChromeDoubleClick = (e) => {
    if (window.agentTeams) return;
    if (e.target.closest("button, input, select, textarea, a, .card, .side, .dock, .bar-pop, .ws-card, .sheet, .float-ctrl, .ov-card, .zoom-card")) return;
    winCmd("max");
  };
  useEffect(() => {
    if (!menuOpen) return;
    return; // 长条不再自动收回：只允许点右侧箭头手动收起
    const onDown = (e) => {
      if (!menuRef.current?.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const pull = useCallback(async () => {
    const [c, t, g, a, ss, au] = await Promise.all([
      ask("cards"),
      ask("thread"),
      ask("groups"),
      ask("agents"),
      ask("sessions"),
      ask("autoState"),
    ]);
    if (c?.data) setCards(c.data);
    if (t?.data) setThread(t.data);
    if (g?.data) setSidebar(g.data);
    if (a?.data) setAgentList(a.data);
    if (ss?.data?.items) setSessions(ss.data.items);
    if (au?.data) setAuto(au.data);
  }, []);

  /**
   * 手动「新会话」（2026-11-11，对齐 DSH）：
   * 唯一会重置成员上下文的地方 —— 聊天记录 / 工单 / 记忆都保留，
   * 只让每个成员从干净的会话重新开始；长度不再按轮数自动轮换。
   */
  const newSessionNow = useCallback(async () => {
    if (
      !(await appConfirm(
        "新建一条会话？\n\n当前的会话会留在列表里（随时可以切回来）；新会话从干净的上下文开始。",
      ))
    )
      return;
    setSessPop(false);
    const r = await ask("newSession", { groupId: sidebar?.current });
    await pull();
    if (r?.data?.ok) {
      setNewSessNote("已新建会话");
      window.setTimeout(() => setNewSessNote(""), 2200);
    }
  }, [sidebar?.current, pull]);

  // /events 订阅：thread 变了立刻上屏（轮询继续兜底其它数据）
  useEffect(() => {
    const gid = sidebar?.current;
    if (!gid) return;
    const conn = connectEvents(gid, {
      onThread: (value) => value && setThread(value),
      onSteps: (value) =>
        setThread((t) => (t ? { ...t, steps: value.steps || [], busy: Boolean(value.busy) } : t)),
    });
    return () => conn.close();
  }, [sidebar?.current]);

  const selectGroup = useCallback(
    async (gid) => {
      await ask("select", { groupId: gid });
      await pull();
    },
    [pull]
  );

  /**
   * 启动/刷新后如果后端没有"当前会话"（current_group 为空，或被删的组指空），
   * 自动接上最近的一个 —— 否则一进来就是空屏，看着像坏了。
   * 只自动接一次，之后一切以用户点选为准。
   */
  const autoPickedRef = useRef(false);
  const suppressAutoPickRef = useRef(0);
  useEffect(() => {
    if (!sidebar) return;
    if (Date.now() < suppressAutoPickRef.current) return;
    const items = sidebar.items || [];
    // 已经有选中的会话：把"这次自动接过了"的锁复位，下次没有会话时还能再接
    if (sidebar.current && items.some((g) => g.id === sidebar.current)) {
      autoPickedRef.current = false;
      return;
    }
    if (autoPickedRef.current) {
      // 上次自动接的会话没有真正变成 current（比如 select 没落库）：
      // 不能永久锁死在这里，下一次 sidebar 更新时重新接一次。
      autoPickedRef.current = false;
    }
    // current 指向一个已经不存在的会话（比如刚把当前团队删了）也算"没选中"
    if (!items.length) return;
    // ★ 只自动接"绑定了工作区的团队"（2026-11-14）：
    //   解绑/删工作区后，自动接单聊或空团队会把界面跳到一段旧对话，
    //   用户看到的是"明明删了还停在 kimi 聊天"。
    //   没有可接的团队就停在空状态，让工作区自己显示"还没有团队"。
    const selectable = items.filter((g) => g.kind === "work" && String(g.ws || "").trim());
    if (!selectable.length) return;
    autoPickedRef.current = true;
    // 优先接"有人"的团队；空团队接上去也是空屏
    const pool = selectable.filter((g) => (g.members || 0) > 0);
    const target = pool[0] || selectable[0];
    setSidePage("home");
    ask("select", { groupId: target.id })
      .then((r) => {
        // 没真正落库就放开锁，避免永远停在"没选中"
        if (r?.data?.current) pull();
        else autoPickedRef.current = false;
      })
      .catch(() => {
        autoPickedRef.current = false;
      });
  }, [sidebar, pull]);

  // ★ 关掉原生 title 提示框（2026-11-14 用户要求）
  //   卡片/按钮上大量 title= 原本是为了说明和无障碍，但桌面端悬停会弹原生小黄框，
  //   很干扰。这里统一把 title 挪到 data-title：
  //     · 纯图标按钮补 aria-label，屏幕阅读器仍然知道它是什么；
  //     · MutationObserver 兜住后续渲染出来的节点（React 重新渲染会再写 title）。
  useEffect(() => {
    const absorb = (el) => {
      if (!el || el.nodeType !== 1) return;
      const t = el.getAttribute && el.getAttribute("title");
      if (!t) return;
      if (!el.getAttribute("aria-label") && !String(el.textContent || "").trim()) {
        el.setAttribute("aria-label", t);
      }
      el.setAttribute("data-title", t);
      el.removeAttribute("title");
    };
    const scan = (root) => {
      if (!root || (root.nodeType !== 1 && root.nodeType !== 9)) return;
      if (root.nodeType === 1) absorb(root);
      root.querySelectorAll?.("[title]").forEach(absorb);
    };
    scan(document);
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === "attributes" && m.attributeName === "title") absorb(m.target);
        else if (m.type === "childList") m.addedNodes.forEach((n) => scan(n));
      }
    });
    mo.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["title"],
    });
    return () => mo.disconnect();
  }, []);

  // 点 AI 行：打开它已有的单聊，没有就用这个 AI 建一个（成员的 name 匹配）
  const openDirect = useCallback(
    async (agent) => {
      suppressAutoPickRef.current = Date.now() + 4000;
      // 先切到 AI 页签，避免 selectGroup 拉回数据时被工作区页的兜底逻辑当成“非团队”清掉
      setSidePage("ai");
      setChatSel(false);
      const hit = (sidebar?.items || []).find(
        (g) => g.kind === "direct" && (g.name === agent.name || g.name.indexOf(agent.name) === 0)
      );
      if (hit) {
        tabSelRef.current.ai = hit.id;
        await selectGroup(hit.id);
        setListSel(hit.id);
        setSelKind("direct");
        setSidePage("ai");
        return;
      }
      const r = await ask("createGroup", { name: agent.name, members: [agent.id], kind: "direct" });
      const gid = r?.data?.id;
      if (gid) {
        tabSelRef.current.ai = gid;
        await ask("select", { groupId: gid });
        await pull();
        setListSel(gid);
        setSelKind("direct");
        setSidePage("ai");
      }
    },
    [sidebar, selectGroup, pull]
  );

  useEffect(() => {
    if (!isHosted()) return;
    setHosted(true);
    pull();
    ask("settings").then((r) => {
      if (r?.data?.theme) applyTheme(r.data.theme);
    });

    // Electron 外壳：把主进程的推送通道接上（WebView2 模式走 postMessage，不需要）
    if (window.agentTeams?.onPush) bindPush({ onPush: window.agentTeams.onPush });

    // 服务端推送：流式输出逐字到达
    const off = onPush((msg) => {
      if (msg.push === "thread" && msg.data) setThread(msg.data);
      if (msg.push === "cards" && msg.data) setCards(msg.data);
    });

    // 兜底轮询（推送断了也能恢复）
    const timer = setInterval(pull, 4000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [pull]);

  // 列表模式：默认选中第一个成员；成员变了就纠正
  useEffect(() => {
    if (stageMode !== "list") return;
    if (!cards.length) { if (listSel) setListSel(null); return; }
    if (!cards.some((c) => c.name === listSel)) setListSel(cards[0].name);
  }, [stageMode, cards, listSel]);

  // 实时写入：AI 一边写，代码面板一边刷新（不必等文件写完）
  useEffect(() => {
    const lw = thread?.liveWrite;
    if (!lw || !lw.path) return;
    // 同一个文件、同样的长度 → 没新内容，跳过（避免重复渲染）
    if (lw.path === lastLivePathRef.current && lw.chars === lastLiveCharsRef.current) return;
    lastLivePathRef.current = lw.path;
    lastLiveCharsRef.current = lw.chars;
    const f = {
      path: lw.path,
      name: String(lw.path).split(/[\\/]/).pop() || lw.path,
      text: lw.content || "",
      live: true,
      truncated: Boolean(lw.truncated),
      chars: Number(lw.chars || 0),
    };
    setCodeFile(f);
    setCodeTabs((ts) =>
      ts.some((t) => t.path === f.path) ? ts.map((t) => (t.path === f.path ? f : t)) : [...ts, f],
    );
    setStagePane("code");
  }, [thread?.liveWrite]);

  // 分隔条拖动：在 document 上做事件委托（不依赖 ref 时机），拖动时直接改 DOM 宽度
  useEffect(() => {
    let drag = null;
    const onDown = (e) => {
      const handle = e.target.closest && e.target.closest(".pane-splitter");
      if (!handle) return;
      const parent = handle.parentElement;
      if (!parent) return;
      const total = parent.getBoundingClientRect().width || 1;
      const files = parent.querySelector(".pane-files");
      const code = parent.querySelector(".pane-code");
      drag = {
        startX: e.clientX,
        startPct: files ? (files.getBoundingClientRect().width / total) * 100 : 33,
        total,
        files,
        code,
      };
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      e.preventDefault();
    };
    const onMove = (e) => {
      if (!drag) return;
      const deltaPct = ((e.clientX - drag.startX) / drag.total) * 100;
      const next = Math.min(62, Math.max(16, drag.startPct - deltaPct));
      if (drag.files) {
        drag.files.style.flex = `0 0 ${next}%`;
        drag.files.style.width = `${next}%`;
      }
      const host = drag.files ? drag.files.parentElement : null;
      if (host) {
        host.style.setProperty("--tree-pct", `${next}%`);
        // ★ 2026-11-22：分隔条的位置是 `right: var(--files-w)` 算的，
        //   以前拖拽只改 flex/width，变量不动 → 线卡在原地，看着就是"拖不动"。
        //   这里把变量一起改，两者同步。
        host.style.setProperty("--files-w", `${next}%`);
      }
      drag.lastPct = next;
      e.preventDefault();
    };
    const onUp = () => {
      if (drag && typeof drag.lastPct === "number") setTreePct(Math.round(drag.lastPct));
      drag = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("mouseup", onUp, true);
    document.addEventListener("pointerup", onUp, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("mouseup", onUp, true);
      document.removeEventListener("pointerup", onUp, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const host = document.querySelector(".stage-pane .pane-split");
    if (host) host.style.setProperty("--tree-pct", `${treePct}%`);
  }, [treePct, stagePane]);

  // 拖动时读取最新占比（避免闭包拿到旧值）
  const splitPctRef = useRef(33);
  useEffect(() => { splitPctRef.current = treePct; }, [treePct]);

  useEffect(() => {
    const steps = thread?.steps || [];
    const touched = steps.filter(
      (x) =>
        x.ok === true &&
        /^(write|edit|str_replace_editor|write_file|edit_file|notebook_edit|notebook)$/.test(String(x.name || "")),
    );
    if (!touched.length) return;
    const last = touched[touched.length - 1];
    const key = String(last.ts || "") + "|" + touched.length + "|" + String(last.target || "");
    if (key !== lastTouchRef.current) {
      lastTouchRef.current = key;
      setFilesRev((v) => v + 1);
      // 实时预览：把刚写入的文件直接打开到代码区（不用再手动点目录）
      // target 现在就是"文件路径或命令"：只把像路径的拿去打开
      const rawTarget = String(last.target || "").trim().replace(/^["']|["']$/g, "");
      const looksLikePath = /[\\/]/.test(rawTarget) || /\.[a-z0-9]{1,5}$/i.test(rawTarget);
      const path = looksLikePath ? rawTarget : "";
      const okStep = last.ok !== false;
      if (!okStep) {
        // 写失败：把原因（后端 tools detail）显示出来，而不是让代码区空白
        const failed = touched.filter((x) => x.ok === false).slice(-1)[0] || last;
        setWriteError(
          "写入失败：" + (failed.target || "") + (failed.detail ? " — " + failed.detail : ""),
        );
      } else if (path) {
        setWriteError("");
        ask("readFile", { path })
          .then((r) => {
            if (!r?.data) return;
            const f = {
              path,
              name: path.split(/[\\/]/).pop() || path,
              text: r.data.text || "",
              tooBig: !!r.data.tooBig,
            };
            setCodeFile(f);
            setCodeTabs((ts) =>
              ts.some((t) => t.path === path) ? ts.map((t) => (t.path === path ? f : t)) : [...ts, f],
            );
            // ★ 2026-11-22 用户反馈：成员一写文件就被强制切到代码页，把正在看任务视图的人踢走。
            //   现在只在"当前没在看任何面板"时才自动切过去；已经在看板/别的面板就保持不动。
            setStagePane((prev) => (prev ? prev : "code"));
          })
          .catch(() => {});
      }
    }
  }, [thread?.steps]);

  const open = (card, ev) => {
    // 防御：事件缺失（如程序化调用）时不取原位矩形，放大窗直接居中打开
    const r = ev?.currentTarget?.getBoundingClientRect();
    if (r) setFrom({ left: r.left, top: r.top, width: r.width, height: r.height });
    // 记录来源表面：放大期间隐藏「原卡片本身」（iOS 图标展开效果）
    const src = ev?.currentTarget?.closest?.(".grid") ? "grid" : "side";
    setZoomSrc(src);
    setZoom(card);
  };

  const send = async (text, model, opts = {}) => {
    // ★ 工作区还没有团队：先别发，提示去加人（2026-11-11）
    //   以前这种工作区点进去直接弹"选团队"，取消后就是空屏、还没输入框；
    //   现在能进来，但发消息时给一句明确提示。
    if (sidePage === "home" && !(thread?.members || []).length) {
      await appConfirm("这个工作区还没有团队。\n\n先点「＋ 新建团队」或「加入已有团队」，加好之后再发。");
      return;
    }
    // 工作区 = 真派活；AI / 群聊 = 纯聊天（2026-11-07）
    // 以前两者都走 runMode，于是群聊里会冒出来"计划书/任务板/派卡"那套工作模式的话。
    const chatOnly = sidePage !== "home";
    // ★ 发送期间持续轮询（2026-11-07）
    // 以前 send 要等所有成员都说完才返回，界面在这 5~20 秒里一片空白。
    // 实际上每个成员说完就落库了，这里每 300ms 拉一次 → 谁说完谁先上屏。
    // 工作模式：job 化（Step 3）—— 立刻返回 jobId，进度靠 /events 推送，
    // 不用再把这次请求挂住十几秒。纯聊天仍然同步拿回复。
    // 聊天与工作都走 job 化：立刻返回，回复靠 /events 推送（2026-11-11）
    const r = await ask(
      "sendAsync",
      model ? { text, model, chatOnly, ...opts } : { text, chatOnly, ...opts },
    );
    if (!r?.data?.ok) return;
    // 卡片模式看不到对话气泡 → 发送后自动切到列表模式
    if (stageMode === "cards") {
      setStageMode("list");
      if (sidebar?.current) setListSel(sidebar.current);
    }
    setTimeout(pull, 300);
    // Rust 后端：send 只表示"已提交"，结果靠推送/轮询补上
    if (r.data.queued) {
      let n = 0;
      const t = setInterval(() => {
        pull();
        if (++n > 180) clearInterval(t);
      }, 700);
    }
  };

  // 待批准计划：横幅上的「批准」和展开卡片里的「批准并开始」共用这一套动作。
  // 审查过并且发现风险时，照旧二次确认一次再放行。
  const approvePendingPlan = async (plan) => {
    if (!plan) return;
    const review = planReview?.review;
    let acceptRisk = false;
    if (review && review.safe === false) {
      const risks = (review.risks || []).slice(0, 5).join("\n");
      if (!(await appConfirm(`计划风险检查未通过：\n${risks || "（未列出原因）"}\n\n仍要批准并开始？`))) return;
      acceptRisk = true;
    }
    send(plan.request, null, { __approvePlan: plan.planId, __acceptRisk: acceptRisk || undefined });
  };

  // ★ 终止所有任务（2026-11-05）
  //
  // 用户点输入框那颗蓝色终止按钮时的语义：**所有任务全部停下，不许在后台跑**。
  // 后端已经把它升级成全局停止（所有组 + 调度器取消 + 不重试 + 不换人替补），
  // 这里负责：
  //   ① 把当前会话 id 一起带上（后端要按组收尾看板条目）
  //   ② 停完立刻拉一次 thread，让界面马上回到空闲（不等轮询的下一拍）
  const stopAll = useCallback(async () => {
    const gid = listSel || sidebar?.current || "";
    let note = "";
    try {
      const r = await ask("stop", gid ? { groupId: gid } : {});
      const n = String(r?.data?.note ?? "");
      note = n ? `已停止：${n.replace(/^已停止[：:]\s*/, "")}` : "已停止所有任务";
    } catch {
      /* 后端没响应也照样拉一次，让界面复位 */
      note = "已发送停止指令";
    }
    await pull();
    // 再拉一次：后端的收尾是异步的，第一次拉可能还看到 busy=true
    setTimeout(pull, 400);
    return note;
  }, [listSel, sidebar?.current, pull]);

  // v42.0：三种会话相互独立 —— 每个页签记住自己上次打开的会话
  const tabSelRef = useRef({ home: null, ai: null, chat: null });
  const kindOf = (id) => {
    const g = (sidebar?.items || []).find((x) => x.id === id);
    return g ? g.kind : null;
  };
  const tabOfKind = (k) => (k === "work" ? "home" : k === "direct" ? "ai" : "chat");
  // 切页签：左侧列表跟着换，并且**右侧会话也换到该页签自己的那个**
  // （三种聊天相互独立：工作区只看工、AI 只看单、群聊只看群）
  // 切页签：只换左侧列表，不动右侧聊天窗口（用户点了列表项才切会话）
  // 新消息或“正在思考”气泡出现时，自动滚到底
  useEffect(() => {
    const el = threadBodyRef.current;
    if (!el) return;
    // 两帧后再滚：切会话时消息是异步渲染的，只滚一次会停在顶部
    const jump = () => { el.scrollTop = el.scrollHeight; };
    jump();
    const raf = requestAnimationFrame(jump);
    const t = setTimeout(jump, 60);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
  }, [thread?.messages?.length, thread?.busy, thread?.activity?.length, listSel, thread?.gid]);

  // 切到「工作区」时：如果当前会话不是"已绑定工作区的团队"（比如是群聊/单聊残留），
  // 就清掉它——否则会出现"工作区里没有团队，聊天区还挂着旧群聊"的错位
  const switchTab = (page) => {
    setSidePage(page);
    // 只有"打开的是群聊"才套气泡；切到工作区/AI 一律取消
    if (page !== "chat") setChatSel(false);
    if (page !== "home") return;
    const items = sidebar?.items || [];
    const cur = items.find((x) => x.id === (listSel || sidebar?.current));
    const isBoundTeam = !!cur && cur.kind === "work" && String(cur.ws || "").trim() !== "";
    if (!isBoundTeam) {
      setThread(null);
      setListSel(null);
      // 后端也要把"当前会话"清掉，否则下一次轮询又把旧会话读回来（这就是"解绑后聊天区还有记录"）
      ask("select", { groupId: "" }).catch(() => {});
    }
  };
  // 兜底：聊天区里的会话必须和当前页签匹配（工作区只显示已绑定的团队）。
  // 否则解绑团队后，聊天区还会挂着上一次的会话 —— 看起来像"删了还在"。
  useEffect(() => {
    // 名单还没加载完时别做判断：否则会把"暂时查不到"当成"已删除"，误清会话
    if (!sidebar || !(sidebar.items || []).length) return;
    const activeGid = thread?.gid || sidebar?.current || listSel;
    if (!activeGid) return;
    const item = (sidebar?.items || []).find((x) => x.id === activeGid);
    const want = sidePage === "home" ? "work" : sidePage === "ai" ? "direct" : "group";
    // 工作区页只认"已绑定工作区"的团队；解绑团队（ws 为空）也在这里被踢回空状态
    const mismatch =
      !item ||
      item.kind !== want ||
      (want === "work" && !String(item.ws || "").trim());
    if (mismatch) {
      setThread(null);
      setListSel(null);
      ask("select", { groupId: "" }).catch(() => {});
    }
  }, [sidePage, sidebar, thread?.gid, listSel]);

  // ★ 团队已从工作区解绑（工作区被删）：右栏不该继续挂着旧看板/旧文件。
  //   后端 thread 已经不再返回 tickets/ledger/steps，这里把面板也收掉（2026-11-14）。
  useEffect(() => {
    if (thread?.unbound) setStagePane(null);
  }, [thread?.unbound]);

  const enterTeam = useCallback(
    async (gid) => {
      // 不要在这里用 switchTab("home")：它闭包里的 sidebar/listSel 是点击前的旧值，
      // await 之后会把刚选中的团队又当成"非绑定会话"清掉，主区就会闪一下空页。
      await selectGroup(gid);
      setListSel(gid);
      setSelKind("work");
      setSidePage("home");
      setChatSel(false);
    },
    [selectGroup]
  );

  // 主动选会话时，把它记到对应页签
  const openChat = useCallback(
    async (gid) => {
      const k = kindOf(gid);
      if (k) {
        tabSelRef.current[tabOfKind(k)] = gid;
        setSelKind(k);
      }
      await selectGroup(gid);
    },
    [kindOf, selectGroup]
  );

  // 会话分流：单（直聊）→ AI 页签；工（工作区会话）→ 工作区页签；群聊页签只留群
  const allGroups = sidebar?.items || [];
  const workChats = allGroups.filter((g) => g.kind === "work");

  // 由数据库里绑定过真实目录的会话派生出工作区卡片（同一路径只出现一张卡）
  const workspaces = useMemo(() => {
    const byPath = new Map();
    const hidden = new Set((wsHidden || []).map((p) => String(p).toLowerCase()));
    const lastSeg = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || p;
    for (const g of workChats) {
      const path = String(g.ws || "").trim();
      if (!path) continue;
      const key = path.toLowerCase();
      if (hidden.has(key) || byPath.has(key)) continue;
      byPath.set(key, { id: "ws:" + key, path, name: wsNames[key] || lastSeg(path) });
    }
    for (const w of wsExtra || []) {
      const path = String(w.path || "").trim();
      if (!path) continue;
      const key = path.toLowerCase();
      if (hidden.has(key) || byPath.has(key)) continue;
      byPath.set(key, { id: "ws:" + key, path, name: wsNames[key] || w.name || lastSeg(path) });
    }
    return [...byPath.values()];
  }, [workChats, wsExtra, wsHidden, wsNames]);

  // 文件面板的根目录（2026-11-11）：
  //   工作区会话 = 自己的工作目录；
  //   AI / 群聊 / 未选中会话 = 最近的工作区（否则会落到 Release/data/groups/<gid>
  //   这种空沙盒上，看起来就是「只有工作区能看见文件」）。
  const filesRoot =
    curKind === "work"
      ? (thread?.workDir || "")
      : (workspaces[0]?.path || thread?.workDir || "");

  // 输入框那枚工作区胶囊的数据：当前工作区 + 它下面的团队 + 其他工作区
  const curWs = useMemo(() => {
    // ★ 优先看"当前这条会话绑定的工作区"（groups.workspace_path），而不是 thread.workDir：
    //   workDir 在文件夹不存在/引擎回退时可能是空的，会一路回落到 workspaces[0]，
    //   表现就是"切了会话，面板还停在上一个工作区"。
    const cur = (sidebar?.items || []).find((g) => g.id === sidebar?.current);
    const p = String(cur?.ws || filesRoot || "").toLowerCase();
    return (
      workspaces.find((w) => String(w.path || "").toLowerCase() === p) ||
      workspaces.find((w) => String(w.path || "").toLowerCase() === String(filesRoot || "").toLowerCase()) ||
      workspaces[0] ||
      null
    );
  }, [sidebar?.items, sidebar?.current, filesRoot, workspaces]);
  const wsTeams = useMemo(
    () =>
      workChats.filter(
        (g) => curWs && String(g.ws || "").toLowerCase() === String(curWs.path || "").toLowerCase(),
      ),
    [workChats, curWs],
  );
  // 只有"有成员"的团队才算数：0 人的空壳不显示，也不计数
  const wsLiveTeams = useMemo(() => wsTeams.filter((g) => (g.members || 0) > 0), [wsTeams]);
  const otherWs = useMemo(
    () => workspaces.filter((w) => !curWs || w.id !== curWs.id),
    [workspaces, curWs],
  );
  // 当前会话的权限模式（danger-full-access / workspace-write / read-only）
  const perm = thread?.permission || (thread?.sandbox ? "workspace-write" : "danger-full-access");
  // 点空白处 / 按 Esc 收起弹层
  useEffect(() => {
    if (!wsPop && !permPop) return;
    const onDown = (e) => {
      if (!e.target.closest) return;
      if (
        !e.target.closest(".ws-tabchip") &&
        !e.target.closest(".perm-pill") &&
        !e.target.closest(".ws-pop") &&
        !e.target.closest(".perm-pop")
      ) {
        closeWs();
        setPermPop(false);
      }
    };
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      closeWs();
      setPermPop(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [wsPop, permPop, closeWs]);

  // 侧边栏「＋」下拉：点空白 / Esc 收起
  useEffect(() => {
    if (!newPop) return;
    const onDown = (e) => {
      if (!e.target.closest || !e.target.closest(".head-add")) setNewPop(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setNewPop(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [newPop]);

  // 会话下拉：点空白 / Esc 收起
  useEffect(() => {
    if (!sessPop) return;
    const onDown = (e) => {
      if (!e.target.closest || (!e.target.closest(".sess-wrap") && !e.target.closest(".sess-pop"))) setSessPop(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setSessPop(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [sessPop]);

  // 自动模式面板：点空白 / Esc 收起
  useEffect(() => {
    if (!autoPop) return;
    const onDown = (e) => {
      if (!e.target.closest || (!e.target.closest(".auto-pop") && !e.target.closest(".auto-btn"))) setAutoPop(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setAutoPop(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [autoPop]);
  // 工会话归属：后端 groups 数据带 ws（WorkspacePath）时按路径匹配工作区卡片；
  // 匹配不上（含「默认工作区」这种无路径卡）就全部归第一个工作区
  // 只按真实路径归属；路径不在任何卡片里就返回 null（不再一股脑塞进第一张卡）
  const wsIdOf = (g) => {
    const p = String(g.ws || "").trim().toLowerCase();
    if (!p) return null;
    const hit = workspaces.find((w) => String(w.path || "").toLowerCase() === p);
    return hit ? hit.id : null;
  };
  const directChats = allGroups.filter((g) => g.kind === "direct");
  const groupChats = allGroups.filter((g) => g.kind !== "work" && g.kind !== "direct");

  const groupItem = (g) => (
    <button
      key={g.id}
      className={"side-item" + (sidebar.current === g.id ? " on" : "")}
      style={
        sidebar.current === g.id
          ? { background: "rgba(47,107,255,0.05)", borderColor: "rgba(47,107,255,0.22)" }
          : undefined
      }
      onClick={() => openChat(g.id)}
      title={g.name}
    >
      {g.kind === "direct" ? (
        <span className="side-badge">单</span>
      ) : (
        <GroupAvatar members={g.avatars || []} size={30} />
      )}
      <span className="side-name">{g.name}</span>
      <span className="side-count">{g.members}</span>
      <span
        className="side-del"
        title="从工作区移除（清空这个团队的对话/工单/计划/记忆，团队本身保留）"
        onClick={async (e) => {
          e.stopPropagation();
          const msg =
            `从工作区移除「${g.name}」？\n\n` +
            `这个工作区的聊天记录、工单、看板、运行账本、计划和记忆都会被清空，不可恢复。\n` +
            `团队本身还在「团队」里，重新加入就是一个干净的团队。`;
          if (await appConfirm(msg)) {
            // ★ 2026-11-21 按用户要求：这里以前是"只解绑、数据全留"，
            //   结果"移除"之后重新加入又看到旧计划。现在走 removeTeamFromWorkspace（解绑 + 清记忆）。
            //   后端 purgeTeamData 会连会话库文件、账本、工单、记忆一起清掉。
            ask("removeTeamFromWorkspace", { groupId: g.id }).then(() => {
          // 删除后立刻把聊天区清空，别等下一次刷新还显示旧对话
          setThread(null);
          setListSel(null);
          // 右栏面板也一起收掉：团队都删了，看板不该还挂着
          setStagePane(null);
          return pull();
        });
          }
        }}
      >
        ✕
      </span>
    </button>
  );

  // 删除 AI：单聊行的名字就是 AI 名，先查 agents 拿到真实 id 再删
  const deleteCard = async (c) => {
    if (!(await appConfirm(`删除 AI「${c.name}」？`))) return;
    const r = await ask("agents");
    const found = (r?.data || []).find((a) => a.name === c.name);
    if (found) await ask("deleteAgent", { agentId: found.id });
    setAiEditOpen(null);
    pull();
  };

  // 运行面板：模态入口和「工作流程 → 运行」内嵌页共用同一套实现
  const renderRunPanel = (embedded = false, onClose = () => setRunPanelOpen(false)) => (
    <RunPanel
      embedded={embedded}
      thread={thread}
      busy={!!thread?.busy}
      onClose={onClose}
      onStop={async () => {
        await stopAll();
        await pull();
      }}
      onPause={async () => {
        await ask("runPause", { runId: thread?.ledger?.runId });
        await pull();
        onClose();
      }}
      onContinue={() => {
        onClose();
        send("继续");
      }}
      onAcceptRisk={() => {
        onClose();
        send("继续", null, { __acceptRisk: true });
      }}
      onMerge={async () => {
        await ask("mergeApply", { mergeId: thread?.pendingMerge?.id });
        await pull();
        onClose();
      }}
      onFocusTask={(taskId) => {
        setFocusTask(taskId);
        onClose();
        setStagePane("board");
      }}
      onRetry={async (taskId) => {
        await ask("runRetry", { runId: thread?.ledger?.runId, taskId });
        await pull();
      }}
      onVerify={async () => {
        await ask("resumeVerify", { runId: thread?.ledger?.runId });
        await pull();
      }}
    />
  )

  const renderFlowBoard = () => (
    <FlowBoard
      gid={thread?.gid}
      focusTask={focusTask}
      auto={auto}
      ledger={thread?.ledger}
      onRefresh={pull}
      onOpenAuto={(pos) => {
        if (pos) setAutoPos(pos);
        setAutoPop((v) => !v);
      }}
      members={cards.length ? cards : thread?.members}
      renderRunPanel={() => renderRunPanel(true)}
      messages={thread?.messages}
      steps={thread?.steps}
      tickets={thread?.tickets}
      onTicketAct={async (kind, ticketId, patch) => {
        if (kind === "assign") {
          await ask("ticketAssign", { ticketId, ...patch });
        } else {
          await ask("ticketStatus", { ticketId, ...patch });
        }
        await pull();
      }}
      onClose={() => setStagePane(null)}
    />
  )

  // 「汇流」背景：以当前会话 id 为种子 → 每个会话拥有独一无二的场。
  // 黑白单色体系：不传 colors，GenBackdrop 使用主题各自的灰阶丝迹带（纸上墨 / 暗夜银）
  return (
    <div className="app" onMouseDown={onChromeMouseDown} onDoubleClick={onChromeDoubleClick}>
      {!sidebar ? (
        <div className="app-boot" role="status" aria-live="polite">
          <i aria-hidden="true" />
          <b>正在加载工作区…</b>
        </div>
      ) : null}
      <GenBackdrop seedKey={sidebar?.current || "app"} />
      {/* 赛博底纹（2026-11-04）：数字网格 + 渐变暗纹 + 呼吸光斑 + 扫描线。
          只在暗色主题出现（浅色主题下 display:none）——
          深色界面若只有纯色底就会读作「屏幕坏了」，得给底子加纹理。 */}
      <div className="cyber-veil" aria-hidden="true">
        <div className="cyber-pulse p1" />
        <div className="cyber-pulse p2" />
        <div className="cyber-pulse p3" />
        <div className="cyber-scan" />
      </div>
      <ConfirmHost />
      <PromptHost />
      {approvalOpen ? (
        <ApprovalInbox
          items={thread?.approvals || []}
          history={approvalHistory}
          onClose={() => setApprovalOpen(false)}
          onViewPlan={() => setApprovalOpen(false)}
          onApprovePlan={async () => {
            const p = thread?.pendingPlan;
            if (!p) return;
            let acceptRisk = false;
            const ap = (thread?.approvals || []).find((a) => a.kind === "plan" && a.refId === p.planId);
            try {
              const rv = ap?.review ? JSON.parse(ap.review) : null;
              if (rv?.safe === false) {
                const risks = Array.isArray(rv.risks) ? rv.risks.slice(0, 5).join("\n") : "";
                if (!(await appConfirm(`计划风险检查未通过：\n${risks || "（未列出原因）"}\n\n仍要批准？`))) return;
                acceptRisk = true;
              }
            } catch {
              /* 旧审批没有 review */
            }
            setApprovalOpen(false);
            send(p.request, null, {
              __approvePlan: p.planId,
              __acceptRisk: acceptRisk || undefined,
            });
          }}
          onApproveMerge={async (mergeId) => {
            setApprovalOpen(false);
            await ask("mergeApply", { mergeId });
            await pull();
          }}
          onViewMerge={() => {
            setApprovalOpen(false);
            setStagePane("board");
          }}
          onContinue={() => {
            setApprovalOpen(false);
            send("继续");
          }}
          onDecide={async (a, decision) => {
            await ask("approvalDecide", { kind: a.kind, refId: a.refId, decision });
            setApprovalOpen(false);
            if (decision === "approved" && String(a.refId || "").startsWith("task-review:")) {
              send("继续", null, { __acceptRisk: true });
            }
            await pull();
          }}
        />
      ) : null}
      {planEditOpen && thread?.pendingPlan ? (
        <PlanEditDialog plan={thread.pendingPlan} onClose={() => setPlanEditOpen(false)} onSaved={pull} />
      ) : null}
      {runPanelOpen ? renderRunPanel() : null}
      {/* 悬浮控制簇：功能行（向左生长）+ 箭头 + 窗口控制（无边框壳的标题栏职责），卡片区域直通到顶 */}
      <div className="float-ctrl">
        <div className="bar-menu" ref={menuRef}>
          <div className={"fc-row" + (menuOpen ? " open" : "")}>
            <div className="fc-clip">
              <div className="fc-in">
                <button
                  className={"send ghost" + (stagePane === "files" ? " on" : "")}
                  onClick={() => setStagePane(stagePane === "files" ? null : "files")}
                >
                  {/* 文件：文件夹 */}
                  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.6 3.9a1 1 0 0 0-.8-.4H2.5a1 1 0 0 0-1 1z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                  </svg>文件
                </button>
                <button className="send ghost" onClick={() => setShowTeam(true)}>
                  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="5.8" cy="5.3" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.4" />
                    <path d="M1.7 13.2c.4-2.4 2-3.7 4.1-3.7s3.7 1.3 4.1 3.7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    <path d="M10.5 3.4a2.3 2.3 0 0 1 0 3.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    <path d="M11.7 9.8c1.4.5 2.3 1.7 2.6 3.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  </svg>团队
                </button>
                {/* 身份库已下线（2026-11-09 标签制）：角色改用「标签」，规范改用「项目技能 + 契约」。
                    组件代码保留，需要时把这一行放开即可恢复入口。 */}
                {false ? (
                  <button className="send ghost" onClick={() => setShowIdentity(true)}>
                    身份库
                  </button>
                ) : null}
              </div>
            </div>
          </div>
          <button className={"mini chev" + (menuOpen ? " on" : "")}
            style={{ transform: menuOpen ? "translateX(26px)" : "translateX(0)" }}
            onClick={() => setMenuOpen((v) => !v)} title="功能菜单">
            {/* 向左箭头：展开后转 180° 指向右侧（收回） */}
            <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        {/* 窗口控制：无边框壳的系统级最小化 / 最大化 / 关闭（Electron IPC / WPF 桥） */}
        <div className="win-ctrl">
          <button className="wbtn" onClick={() => winCmd("min")} title="最小化">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <rect x="1.5" y="5.2" width="9" height="1.6" rx="0.8" fill="currentColor" />
            </svg>
          </button>
          <button className="wbtn" onClick={toggleMax} title={maxed ? "向下还原" : "最大化"}>
            {maxed ? (
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="1.2" y="3.6" width="6.4" height="6.4" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <path d="M4 3.4V2.6a1.4 1.4 0 0 1 1.4-1.4h4A1.4 1.4 0 0 1 10.8 2.6v4A1.4 1.4 0 0 1 9.4 8h-.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <rect x="1.8" y="1.8" width="8.4" height="8.4" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            )}
          </button>
          <button className="wbtn close" onClick={() => winCmd("close")} title="关闭">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M2.5 2.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      <div className={"layout" + (sideOpen ? "" : " side-collapsed")}>
        <aside className="side">
          <div className="side-head">
            <div className="side-head-left">
              <button
                className="side-toggle"
                onClick={() => setSideOpen(false)}
                title="收起侧边栏"
                aria-label="收起侧边栏"
                aria-expanded="true"
              >
                <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
                  <line x1="9.5" y1="4" x2="9.5" y2="20" stroke="currentColor" strokeWidth="1.7" />
                  <polyline points="16 9.5 13 12 16 14.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
              <span className="side-title">{sideView === "ws" ? "工作区" : "会话"}</span>
            </div>
            <div className="head-add">
              <button
                className={"mini" + (newPop ? " on" : "")}
                onClick={() => setNewPop((v) => !v)}
                title="新建"
                aria-label="新建"
                aria-expanded={newPop}
              >
                ＋
              </button>
              {newPop ? (
                <div className="new-pop" role="menu">
                  <button
                    className="new-pop-item"
                    onClick={() => {
                      setNewPop(false);
                      setAgentPick("__new__");
                      setShowAgents(true);
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                      <rect x="3" y="4.5" width="10" height="8" rx="2.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
                      <path d="M8 2.6v2M5.6 8h.02M10.4 8h.02" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                    新建 AI
                  </button>
                  <button
                    className="new-pop-item"
                    onClick={() => {
                      setNewPop(false);
                      setShowNew(true);
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                      <path d="M13.4 7.7a5.4 5.4 0 0 1-7.9 4.7L2.6 13.4l1-2.8A5.4 5.4 0 1 1 13.4 7.7z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                    </svg>
                    新建群聊
                  </button>
                  {/* 设置入口：原来行尾的「⋯」并到这里（单聊 = 编辑 AI，群聊/团队 = 会话设置） */}
                  {sidebar?.current ? (
                    <button
                      className="new-pop-item"
                      onClick={() => {
                        setNewPop(false);
                        if (isMulti) { selectGroup(sidebar.current); setShowGroup(true); }
                        else { setAgentPick(listSel); setShowAgents(true); }
                      }}
                    >
                      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                        <circle cx="8" cy="8" r="2.1" fill="none" stroke="currentColor" strokeWidth="1.4" />
                        <path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.7 3.7l1.2 1.2M11.1 11.1l1.2 1.2M12.3 3.7l-1.2 1.2M4.9 11.1l-1.2 1.2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                      </svg>
                      当前会话设置
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* 两页切换：工作区 / 会话（2026-11-11 恢复） */}
          <div className="side-tabs" role="tablist">
            <button
              className={"side-tab" + (sideView === "ws" ? " on" : "")}
              role="tab"
              aria-selected={sideView === "ws"}
              onClick={() => setSideView("ws")}
            >
              工作区
            </button>
            <button
              className={"side-tab" + (sideView === "talk" ? " on" : "")}
              role="tab"
              aria-selected={sideView === "talk"}
              onClick={() => setSideView("talk")}
            >
              会话
            </button>
          </div>

          {sideView === "talk" ? (
          <>
              {/* 会话列表（2026-11-11）：只留头像 + 名字；群聊用深一点的底色区分。
                  行上不挂任何按钮 —— 编辑 AI / 群设置都在「＋」和设置里。 */}
              {agentList.map((a) => (
                <button
                  className="talk-row"
                  key={"a" + a.id}
                  onClick={() => { switchTab("ai"); openDirect(a); }}
                  title={a.name}
                >
                  <Avatar name={a.name} src={a.avatar} />
                  <span className="talk-name">{a.name}</span>
                </button>
              ))}

              {groupChats.map((g) => (
                <button
                  className="talk-row group"
                  key={"g" + g.id}
                  onClick={() => { switchTab("chat"); setChatSel(true); openChat(g.id); }}
                  title={g.name}
                >
                  {g.avatar ? (
                    <Avatar name={g.name} src={g.avatar} />
                  ) : (
                    <span className="talk-ava dark">{(g.name || "#").trim().charAt(0).toUpperCase()}</span>
                  )}
                  <span className="talk-name">{g.name}</span>
                </button>
              ))}

              {!agentList.length && !groupChats.length && (
                <div className="empty" style={{ padding: "10px 0" }}>还没有会话，点右上角 ＋ 新建</div>
              )}
            </>
          ) : (
            <div className="ws-cards">
              {workspaces.map((w) => {
                const teams = workChats.filter((g) => g.kind === "work" && wsIdOf(g) === w.id);
                // 只有"有成员的团队"才能代表工作区。绑定工作区时常会留下一个
                // 同名 0 人空壳（Agent Project），把它当成主团队会让用户点工作区
                // 后看到"还没有团队"—— 但旁边明明就有 us（4 人）。
                const liveTeams = teams.filter((g) => (g.members || 0) > 0);
                const sameName =
                  teams.find(
                    (g) =>
                      (g.members || 0) > 0 &&
                      String(g.name || "").trim() === String(w.name || "").trim(),
                  ) || null;
                const shellSameName =
                  !sameName
                    ? teams.find(
                        (g) =>
                          (g.members || 0) === 0 &&
                          String(g.name || "").trim() === String(w.name || "").trim(),
                      ) || null
                    : null;
                const soloTeam = liveTeams.length === 1 && sameName ? sameName : null;
                const childTeams = teams.filter(
                  (g) => g.id !== sameName?.id && g.id !== shellSameName?.id,
                );
                const open = !soloTeam && openWs === w.id;
                const on = sameName ? sidebar?.current === sameName.id : curWs?.id === w.id;
                const showAll = wsShowAll.has(w.id);
                const shown = showAll ? childTeams : childTeams.slice(0, 5);
                const rest = childTeams.length - shown.length;
                const activate = async () => {
                  if (sameName) {
                    // 工作区行就是同名团队的入口：点它先进入团队，再展开其余团队
                    await enterTeam(sameName.id);
                    if (!soloTeam) setOpenWs(open ? null : w.id);
                    return;
                  }
                  // 没有同名主团队：工作区行只负责展开/收起，不切换当前会话。
                  // 否则点一下展开就会异步 select 团队、刷新 thread，主区闪一下空页。
                  setOpenWs(open ? null : w.id);
                };
                return (
                  <div key={w.id} className={"ws-card" + (open ? " open" : "") + (on ? " on" : "")}>
                    <div
                      className="ws-card-head"
                      role="button"
                      tabIndex={0}
                      onClick={activate}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void activate();
                        }
                      }}
                      aria-expanded={soloTeam ? undefined : open}
                      title={w.path || w.name}
                    >
                      <svg className="ws-folder" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.6 3.9a1 1 0 0 0-.8-.4H2.5a1 1 0 0 0-1 1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                      </svg>
                      <span className="ws-card-name">{w.name}</span>
                      <span className="ws-acts">
                        <button
                          className="ws-act"
                          title="添加团队"
                          aria-label="添加团队"
                          onClick={(e) => {
                            e.stopPropagation();
                            pickGroup(w);
                          }}
                        >
                          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                            <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.25" />
                            <path d="M8 5.2v5.6M5.2 8h5.6" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
                          </svg>
                        </button>
                        <button
                          className="ws-act ws-act-more"
                          title="更多"
                          aria-label="更多"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (wsMenu?.id === w.id) {
                              setWsMenu(null);
                              return;
                            }
                            const r = e.currentTarget.getBoundingClientRect();
                            const left = Math.max(8, Math.min(r.left - 4, window.innerWidth - 184));
                            const top =
                              r.bottom + 6 + 112 > window.innerHeight
                                ? Math.max(8, r.top - 112)
                                : r.bottom + 6;
                            setWsMenu({ id: w.id, left, top });
                          }}
                        >
                          <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
                            <circle cx="3.5" cy="8" r="1.1" fill="currentColor" />
                            <circle cx="8" cy="8" r="1.1" fill="currentColor" />
                            <circle cx="12.5" cy="8" r="1.1" fill="currentColor" />
                          </svg>
                        </button>
                      </span>
                      {wsMenu?.id === w.id
                        ? createPortal(
                            <div
                              className="ws-menu"
                              style={{ left: wsMenu.left, top: wsMenu.top }}
                              onClick={(e) => e.stopPropagation()}
                            >
                          <button
                            onClick={async (e) => {
                              e.stopPropagation();
                              const next = await appPrompt(
                                "重命名工作区（只改显示名，不重命名文件夹）",
                                w.name,
                              );
                              if (next === null) return;
                              const name = String(next).trim();
                              if (!name) return;
                              const key = String(w.path || "").toLowerCase();
                              setWsNames((prev) => ({ ...prev, [key]: name }));
                              setWsMenu(null);
                            }}
                          >
                            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                              <path d="M3 11.8V13h1.2l6.9-6.9-1.2-1.2L3 11.8zM12.7 4.1l-.8-.8a.9.9 0 0 0-1.2 0l-.8.8 2 2 .8-.8a.9.9 0 0 0 0-1.2z" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                            </svg>
                            重命名
                          </button>
                          <button
                            className="danger"
                            onClick={async (e) => {
                              e.stopPropagation();
                              setWsMenu(null);
                              const p = String(w.path || "").toLowerCase();
                              const bound = workChats.filter(
                                (g) => (g.members || 0) > 0 && String(g.ws || "").toLowerCase() === p,
                              );
                              if (
                                !(await appConfirm(
                                  `把工作区「${w.name}」从列表里移除？\n\n` +
                                    `它下面的 ${bound.length} 个团队会保留（只是解绑），之后还能重新加回来；\n` +
                                    `但团队的聊天记录、工单、看板、运行账本、记忆和项目数据都会被清空。\n` +
                                    `磁盘上的文件夹不会被删除。`,
                                ))
                              )
                                return;
                              const r = await ask("deleteWorkspace", { workspacePath: w.path });
                              if (r?.data?.ok) {
                                setWsHidden((list) => [...new Set([...list, p])]);
                                setWsExtra((list) =>
                                  list.filter((x) => String(x.path || "").toLowerCase() !== p),
                                );
                                setWsNames((prev) => {
                                  const next = { ...prev };
                                  delete next[p];
                                  return next;
                                });
                                if (openWs === w.id) setOpenWs(null);
                                const curGid = String(sidebar?.current || listSel || "");
                                if (bound.some((g) => g.id === curGid)) {
                                  setThread(null);
                                  setListSel(null);
                                  setStagePane(null);
                                  await ask("select", { groupId: "" }).catch(() => {});
                                }
                                await pull();
                              }
                            }}
                          >
                            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                              <path d="M3.2 5h9.6M6.2 5V3.6h3.6V5M4.4 5l.6 8.1h6l.6-8.1M6.8 7.2v3.9M9.2 7.2v3.9" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            删除工作区
                          </button>
                            </div>,
                            document.body,
                          )
                        : null}
                    </div>
                    {!soloTeam ? (
                    <div className="ws-card-kids">
                      <div className="ws-card-clip">
                        <div className="ws-card-inner">
                          {childTeams.length ? (
                            <div className="ws-card-sessions">
                              {shown.map((g) => (
                                <button
                                  key={g.id}
                                  className={"ws-side-team" + (sidebar?.current === g.id ? " on" : "")}
                                  title={g.name}
                                  onClick={async () => {
                                    // 等 thread 真正切过去，再更新选中/页签；
                                    // 不能调 switchTab（闭包里的 sidebar 还是旧值）
                                    await enterTeam(g.id);
                                  }}
                                >
                                  <i
                                    className={
                                      "ws-side-dot" +
                                      (sidebar?.current === g.id && thread?.busy ? " live" : "")
                                    }
                                    aria-hidden="true"
                                  />
                                  <span>{g.name}</span>
                                  <em>{relTime(g.lastAt)}</em>
                                </button>
                              ))}
                              {rest > 0 ? (
                                <button
                                  className="ws-more"
                                  onClick={() => {
                                    setWsShowAll((prev) => {
                                      const next = new Set(prev);
                                      next.add(w.id);
                                      return next;
                                    });
                                  }}
                                >
                                  展开其余 {rest} 个团队
                                </button>
                              ) : null}
                            </div>
                          ) : (
                            <div className="ws-row-empty">
                              {teams.length ? "没有其他团队" : "这个工作区还没有团队"}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    ) : null}
                  </div>
                );
              })}
              {!workspaces.length ? (
                <div className="empty" style={{ padding: "10px 0" }}>还没有工作区，点右上角 ＋ 新建</div>
              ) : null}
            </div>
          )}

          {/* 侧边栏底部角落：概览入口 + 设置入口（概览按钮旁边） */}
          <div className="side-foot">
            <button
              className={"side-ov" + (showOverview ? " src-hidden" : "")}
              onClick={(ev) => {
                const r = ev.currentTarget.getBoundingClientRect();
                setOvFrom({ left: r.left, top: r.top, width: r.width, height: r.height });
                setShowOverview(true);
              }}
              title="模型用量概览"
            >
              {/* 信号图标：三根信号柱，模拟实时用量脉冲 */}
              <svg className="sig-ico" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <rect x="1.6" y="9.6" width="2.6" height="4.4" rx="1.3" fill="currentColor" />
                <rect x="6.7" y="6.4" width="2.6" height="7.6" rx="1.3" fill="currentColor" />
                <rect x="11.8" y="3.2" width="2.6" height="10.8" rx="1.3" fill="currentColor" />
              </svg>
            </button>
            {/* 设置入口：侧边栏底部另一角（右下），浮动手感与弹出动效与概览按钮一致 */}
            <button
              className={"side-set" + (showSettings ? " src-hidden" : "")}
              onClick={(ev) => {
                const r = ev.currentTarget.getBoundingClientRect();
                setSettingsFrom({ left: r.left, top: r.top, width: r.width, height: r.height });
                setShowSettings(true);
              }}
              title="设置"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
                <path d="M8 1.6v1.9M8 12.5v1.9M1.6 8h1.9M12.5 8h1.9M3.5 3.5l1.35 1.35M11.15 11.15l1.35 1.35M12.5 3.5l-1.35 1.35M4.85 11.15 3.5 12.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </aside>

        {/* AI 卡片舞台：一张大卡 = 滚动卡墙 + 底部左下角的输入坞 */}
        <main className="stage">
          <div className="grid">
            <div className="stage-main">
            <div className={"grid-scroll" + (stageMode === "list" ? " as-list" : "")}>
              {!sidebar?.current && (
                <div className="empty" style={{ padding: 40, textAlign: "center" }}>
                  <p style={{ fontSize: 15, marginBottom: 8 }}>
                    {sidePage === "home"
                      ? curWs
                        ? wsLiveTeams.length
                          ? `工作区「${curWs.name}」还没有选中团队`
                          : `工作区「${curWs.name}」还没有绑定团队`
                        : "点左侧任意会话，或从右上角 ＋ 新建"
                      : sidePage === "ai"
                        ? "点左侧任意 AI 开始对话"
                        : "点左侧任意群聊，或从右上角 ＋ 新建群聊"}
                  </p>
                  <p className="hint">
                    {sidePage === "home"
                      ? curWs
                        ? wsLiveTeams.length
                          ? "点左侧的团队进入；也可以从工作区卡片上的「添加团队」把其他团队加进来"
                          : "在左侧工作区卡片里点「添加团队」，把已有团队绑到这个工作区"
                        : "工作区与团队在输入框上方的工作区标签里管理"
                      : sidePage === "ai"
                        ? "左侧点任意 AI 即可开始"
                        : "右上角「＋ → 新建群聊」，把多个 AI 拉进来"}
                  </p>
                  {sidePage === "home" && curWs && wsLiveTeams.length ? (
                    <button
                      className="empty-cta"
                      onClick={async () => {
                        const t = wsLiveTeams[0];
                        await enterTeam(t.id);
                      }}
                    >
                      进入团队「{wsLiveTeams[0].name}」
                    </button>
                  ) : null}
                </div>
              )}
              {stageMode === "list" && hasSession ? (
                /* 列表模式（微信式）：左侧会话行 + 右侧当前会话的消息气泡
                   没有选中会话时不要渲染这层 —— 否则 listSel 还是旧值，
                   会出现"外层空状态 + 会话面板空状态"两条提示叠在一起 */
                <div className="list-wrap">
                  <div className="thread-pane">
                    {listSel ? (
                      <>
                        <div className="thread-head">
                          {/* 群名放最前，后面才是「群成员 + 头像」 */}
                          {isMulti ? (
                            <span className="thread-title">
                              {curName || (curKind === "work" ? "团队" : "群聊")}
                            </span>
                          ) : (
                            <span className="chat-ava sm">
                              {(listSel || "?").trim().charAt(0).toUpperCase()}
                            </span>
                          )}
                          {isMulti ? (
                            <span className="thread-members">
                              <span className="tm-label">成员</span>
                              {(thread?.members || []).map((m, i) => (
                                <span className="tm-ava" key={(m.name || "") + i} title={m.name}>
                                  <Avatar name={m.name} src={m.avatar} />
                                </span>
                              ))}
                            </span>
                          ) : (
                            <span className="thread-title">{listSel}</span>
                          )}
                          {isMulti ? (
                            <>
                            <span className="chip">{cards.length} 人</span>
                            {thread?.busy ? (
                              <span className="chip working-chip">
                                <i className="work-dot" aria-hidden="true" />
                                正在工作
                              </span>
                            ) : null}
                            <ModelCheck />
                            <ModePicker
                              groupId={sidebar?.current}
                              mode={curMode}
                              onSaved={pull}
                            />
                            {/* 执行中 / 工单 / 工作流程：只在工作区显示（2026-11-07）
                                AI / 群聊是纯聊天，不显示工单、工作流程、执行中 */}
                            <div className="thread-tools">
                              <button
                                className="thread-clear"
                                title="清空这个会话的聊天记录（不动记忆与工单）"
                                onClick={async () => {
                                  if (!(await appConfirm("清空这个会话的聊天记录？\n\n只删消息，记忆与工单不受影响；不可恢复。"))) return;
                                  const r = await ask("clearMessages", { groupId: sidebar?.current });
                                  await pull();
                                  void r;
                                }}
                              >
                                清空
                              </button>
                              {/* 多会话下拉：标题 + 相对时间，切换即换上下文（2026-11-11） */}
                              <span className="sess-wrap">
                                <button
                                  ref={sessBtnRef}
                                  className={"thread-clear sess-btn" + (sessPop ? " on" : "")}
                                  title="切换这个团队的会话（每条会话 = 一套独立上下文）"
                                  onClick={() => {
                                    const r = sessBtnRef.current?.getBoundingClientRect();
                                    if (r) setSessPos({ left: Math.max(8, r.right - 260), top: r.bottom + 6 });
                                    setSessPop((v) => !v);
                                  }}
                                >
                                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                                    <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
                                    <path d="M8 5v3.2l2.1 1.3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                                  </svg>
                                  <span className="sess-btn-title">
                                    {sessions.find((s) => s.current)?.title || "会话"}
                                  </span>
                                  <i className="sess-caret" aria-hidden="true">▾</i>
                                </button>
                              </span>
                              <button
                                className={"thread-clear" + (stagePane === "board" ? " on" : "")}
                                title="打开工作流程 / 任务图"
                                onClick={() => setStagePane((v) => (v === "board" ? null : "board"))}
                              >
                                任务视图
                              </button>
                              {/* ★ 2026-11-22 内置浏览器入口（照 DSH 的 sidebar-browser）：
                                  成员把服务跑起来后，地址直接开在应用里，不用切到系统浏览器。 */}
                              <button
                                className={"thread-clear" + (stagePane === "browser" ? " on" : "")}
                                title="在应用内打开一个网页（localhost 的服务也行）"
                                onClick={() => {
                                  if (stagePane === "browser") {
                                    setStagePane(codeOpen ? "code" : "files");
                                    return;
                                  }
                                  setBrowserUrl((u) => u || "http://localhost:5173/");
                                  setStagePane("browser");
                                }}
                              >
                                浏览器
                              </button>
                              {sessPop
                                ? createPortal(
                                    <div
                                      className="sess-pop"
                                      style={{ position: "fixed", left: sessPos.left, top: sessPos.top }}
                                    >
                                      <div className="sess-pop-head">这个团队的会话</div>
                                      <div className="sess-list">
                                        {sessions.map((s) => (
                                          <button
                                            key={s.id}
                                            className={"sess-item" + (s.current ? " on" : "")}
                                            onClick={async () => {
                                              if (s.current) { setSessPop(false); return; }
                                              setSessPop(false);
                                              await ask("selectSession", { sessionId: s.id });
                                              await pull();
                                            }}
                                            title={s.title}
                                          >
                                            <span className="sess-title">{s.title || "未命名会话"}</span>
                                            <span className="sess-meta">{relTime(s.updatedAt || s.createdAt)}</span>
                                          </button>
                                        ))}
                                        {!sessions.length ? <div className="sess-empty">还没有会话</div> : null}
                                      </div>
                                      <button className="sess-new" onClick={newSessionNow}>＋ 新会话</button>
                                    </div>,
                                    document.body,
                                  )
                                : null}
                              {autoPop
                                ? createPortal(
                                    <div
                                      className="auto-pop"
                                      style={{ position: "fixed", left: autoPos.left, top: autoPos.top }}
                                    >
                                      <div className="auto-head">
                                        <b>自动模式</b>
                                        <button
                                          className={"auto-switch" + (auto?.auto?.enabled ? " on" : "")}
                                          role="switch"
                                          aria-checked={auto?.auto?.enabled ? "true" : "false"}
                                          onClick={async () => {
                                            const next = { enabled: !auto?.auto?.enabled };
                                            const r = await ask("autoSet", { auto: next });
                                            if (r?.data?.auto) setAuto((a) => ({ ...(a || {}), auto: r.data.auto }));
                                            await pull();
                                          }}
                                        >
                                          <i />
                                        </button>
                                      </div>

                                      <div className="auto-grid">
                                        <label>
                                          <span>最多轮数</span>
                                          <select
                                            value={auto?.auto?.maxRounds || 5}
                                            onChange={async (e) => {
                                              const r = await ask("autoSet", { auto: { maxRounds: Number(e.target.value) } });
                                              if (r?.data?.auto) setAuto((a) => ({ ...(a || {}), auto: r.data.auto }));
                                            }}
                                          >
                                            {[3, 5, 10, 20].map((n) => (
                                              <option key={n} value={n}>{n} 轮</option>
                                            ))}
                                          </select>
                                        </label>
                                        <label>
                                          <span>预算</span>
                                          <select
                                            value={auto?.auto?.budgetTokens || 1200000}
                                            onChange={async (e) => {
                                              const r = await ask("autoSet", { auto: { budgetTokens: Number(e.target.value) } });
                                              if (r?.data?.auto) setAuto((a) => ({ ...(a || {}), auto: r.data.auto }));
                                            }}
                                          >
                                            <option value={600000}>60 万 token</option>
                                            <option value={1200000}>120 万</option>
                                            <option value={3000000}>300 万</option>
                                          </select>
                                        </label>
                                      </div>

                                      <div className="auto-sec">目标</div>
                                      <textarea
                                        className="auto-input"
                                        rows={2}
                                        placeholder="这个团队要做成什么（自动模式用它判断要不要继续）"
                                        defaultValue={auto?.goal?.objective || ""}
                                        onBlur={async (e) => {
                                          const v = e.target.value.trim();
                                          if (v === (auto?.goal?.objective || "")) return;
                                          await ask("goalSet", { objective: v });
                                          await pull();
                                        }}
                                      />
                                      <div className="auto-sec">验收标准</div>
                                      <textarea
                                        className="auto-input"
                                        rows={2}
                                        placeholder="怎样算做完（例：npm run build 通过、页面能打开）"
                                        defaultValue={auto?.goal?.acceptance || ""}
                                        onBlur={async (e) => {
                                          const v = e.target.value.trim();
                                          if (v === (auto?.goal?.acceptance || "")) return;
                                          await ask("goalSet", { acceptance: v });
                                          await pull();
                                        }}
                                      />
                                      <div className="auto-sec">目标轮数 / 同一阻塞阈值</div>
                                      <div className="auto-two">
                                        <label>
                                          <span>轮数（0=跟随自动模式）</span>
                                          <input
                                            className="auto-input auto-num"
                                            type="number"
                                            min={0}
                                            max={50}
                                            defaultValue={auto?.goal?.maxRounds || 0}
                                            onBlur={async (e) => {
                                              const v = Math.max(0, Math.min(50, Number(e.target.value) || 0));
                                              if (v === (auto?.goal?.maxRounds || 0)) return;
                                              await ask("goalSet", { maxRounds: v });
                                              await pull();
                                            }}
                                          />
                                        </label>
                                        <label>
                                          <span>同一阻塞几轮 blocked</span>
                                          <input
                                            className="auto-input auto-num"
                                            type="number"
                                            min={1}
                                            max={20}
                                            defaultValue={auto?.goal?.blockedAfterRounds || 3}
                                            onBlur={async (e) => {
                                              const v = Math.max(1, Math.min(20, Number(e.target.value) || 3));
                                              if (v === (auto?.goal?.blockedAfterRounds || 3)) return;
                                              await ask("goalSet", { blockedAfterRounds: v });
                                              await pull();
                                            }}
                                          />
                                        </label>
                                      </div>
                                      <div className={"goal-block-state" + (auto?.goal?.status === "blocked" ? " bad" : "")}>
                                        同一阻塞条件连续 {auto?.goal?.blockedRounds || 0} / {auto?.goal?.blockedAfterRounds || 3} 轮
                                        {auto?.goal?.status === "blocked" ? " · 已 blocked" : ""}
                                      </div>

                                      <div className="auto-sec">Ralph（单目标，每轮全新上下文）</div>
                                      <textarea
                                        className="auto-input"
                                        rows={2}
                                        placeholder="不可变目标（留空则用上面的目标）"
                                        value={ralphObjective}
                                        onChange={(e) => setRalphObjective(e.target.value)}
                                      />
                                      <div className="ralph-row">
                                        <label className="ralph-agent">
                                          <span>Worker</span>
                                          <select value={ralphAgent} onChange={(e) => setRalphAgent(e.target.value)}>
                                            <option value="">负责人</option>
                                            {(cards.length ? cards : thread?.members || []).map((m) => (
                                              <option key={m.id} value={m.id}>{m.name}</option>
                                            ))}
                                          </select>
                                        </label>
                                        <label>
                                          <span>轮数</span>
                                          <input
                                            className="auto-input auto-num"
                                            type="number"
                                            min={1}
                                            max={50}
                                            value={ralphRounds}
                                            onChange={(e) => setRalphRounds(Math.max(1, Math.min(50, Number(e.target.value) || 8)))}
                                          />
                                        </label>
                                        <button
                                          className="ralph-start"
                                          disabled={thread?.ralph?.status === "running"}
                                          onClick={async () => {
                                            const objective = ralphObjective.trim() || auto?.goal?.objective || "";
                                            if (!objective) return;
                                            const r = await ask("ralphStart", { objective, maxRounds: ralphRounds, agentId: ralphAgent || "" });
                                            if (r?.data?.ok) {
                                              setRalphObjective(objective);
                                              await pull();
                                            }
                                          }}
                                        >
                                          {thread?.ralph?.status === "running" ? "运行中…" : "启动 Ralph"}
                                        </button>
                                        {thread?.ralph?.status === "running" ? (
                                          <button
                                            className="ralph-stop"
                                            onClick={async () => {
                                              await ask("ralphStop", { runId: thread.ralph.id });
                                              await pull();
                                            }}
                                          >
                                            停止
                                          </button>
                                        ) : null}
                                      </div>
                                      {thread?.ralph ? (
                                        <div className="ralph-state">
                                          <span className={"ralph-status s-" + thread.ralph.status}>
                                            {thread.ralph.status} · {thread.ralph.rounds}/{thread.ralph.maxRounds}
                                          </span>
                                          <pre>{String(thread.ralph.lastReport || "").slice(-600)}</pre>
                                        </div>
                                      ) : null}

                                      <div className="auto-run">
                                        <span className={"auto-dot" + (auto?.running ? " live" : "")} />
                                        <span>
                                          {thread?.ledger?.phase === "paused"
                                            ? "已暂停 · 回复「继续」"
                                            : auto?.running
                                              ? "自动进行中"
                                              : auto?.busy
                                                ? "这一轮在跑"
                                                : auto?.auto?.enabled
                                                  ? "待命"
                                                  : "已关闭"}
                                        </span>
                                        <em>
                                          {auto?.done ?? 0}/{auto?.total ?? 0} 任务
                                          {thread?.ledger?.phase ? ` · ${thread.ledger.phase}` : ""}
                                          {auto?.stopReason ? ` · ${auto.stopReason}` : ""}
                                        </em>
                                        {auto?.goal?.status === "blocked" ? (
                                          <em className="auto-blocked" title={auto.goal.note || ""}>
                                            · blocked
                                          </em>
                                        ) : null}
                                        {auto?.running ? (
                                          <button
                                            className="auto-stop"
                                            onClick={async () => {
                                              await ask("autoStop", {});
                                              await pull();
                                            }}
                                          >
                                            停止
                                          </button>
                                        ) : null}
                                        <button className="auto-panel-btn" onClick={() => setRunPanelOpen(true)}>
                                          运行面板
                                        </button>
                                      </div>

                                      <div className="auto-sec">定时触发</div>
                                      <div className="auto-trig">
                                        {(auto?.triggers || []).map((t) => (
                                          <div className="auto-trig-row" key={t.id}>
                                            <b>
                                              {t.kind === "daily"
                                                ? `每天 ${t.spec}`
                                                : t.kind === "watch"
                                                  ? "监听文件"
                                                  : `每 ${t.spec} 分钟`}
                                            </b>
                                            <span title={t.text}>{t.text}</span>
                                            <button
                                              onClick={async () => {
                                                await ask("triggerDel", { id: t.id });
                                                await pull();
                                              }}
                                              title="删除这条定时"
                                            >
                                              ✕
                                            </button>
                                          </div>
                                        ))}
                                        <div className="auto-trig-add">
                                          <input
                                            className="auto-input"
                                            placeholder="到点要发的话（例：继续把没做完的做完）"
                                            onKeyDown={async (e) => {
                                              if (e.key !== "Enter") return;
                                              const text = e.currentTarget.value.trim();
                                              if (!text) return;
                                              e.currentTarget.value = "";
                                              await ask("triggerAdd", { kind: "interval", spec: "60", text });
                                              await pull();
                                            }}
                                          />
                                          <span>回车 = 每小时一次</span>
                                        </div>
                                        <div className="auto-trig-add">
                                          <input
                                            className="auto-input"
                                            placeholder="监听文件：粘贴路径，回车开始监听（改动就触发）"
                                            onKeyDown={async (e) => {
                                              if (e.key !== "Enter") return;
                                              const spec = e.currentTarget.value.trim();
                                              if (!spec) return;
                                              e.currentTarget.value = "";
                                              await ask("triggerAdd", {
                                                kind: "watch",
                                                spec,
                                                text: `${spec} 有改动，先看变了什么，再决定要不要调整当前任务。`,
                                              });
                                              await pull();
                                            }}
                                          />
                                          <span>回车 = 添加文件监听</span>
                                        </div>
                                      </div>
                                    </div>,
                                    document.body,
                                  )
                                : null}
                                                          </div>
                            </>
                          ) : (
                            <>
                              <span className="chip">
                                {(cards.find((c) => c.name === listSel)?.status) || "待命"}
                              </span>
                              {/* 单聊没有工单/巡检那套工具条，但"新会话"对单聊同样有用 */}
                              <button
                                className="thread-clear thread-new"
                                title="开新会话：保留聊天记录，只重置这个 AI 的上下文"
                                onClick={newSessionNow}
                              >
                                新会话
                              </button>
                              {newSessNote ? <span className="thread-note">{newSessNote}</span> : null}
                            </>
                          )}
                        </div>
                        {(() => {
                          // 巡检条只属于工作区（2026-11-07）：群聊/单聊不显示
                          if (sidePage !== "home") return null;
                          const wd = thread?.watchdog;
                          if (!wd) return null;
                          const runs = wd.runs || [];
                          // 巡检条只在「真的卡住」时才显示（2026-11-07）
                          // 平时它是纯噪音：一排绿块用户看不懂，还挡视线。
                          if (!runs.some((r) => r.phase === 'stalled')) return null;
                          const evs = (wd.events || []).slice(-3).reverse();
                          const now = Date.now();
                          if (!runs.length && !evs.length) return null;
                          return (
                            <div className="watchdog-bar" title={`卡死判定：${Math.round((wd.stallMs || 25000) / 1000)} 秒无进展`}>
                              <span className="wd-title">
                                <i className={"wd-dot" + (runs.length ? " live" : "")} aria-hidden="true" />
                                巡检
                              </span>
                              {runs.map((r) => {
                                const idle = Math.round((now - r.lastProgressAt) / 1000);
                                const phaseText =
                                  r.phase === "starting" ? "等待首字"
                                  : r.phase === "thinking" ? "思考中"
                                  : r.phase === "tooling" ? "调用工具"
                                  : r.phase === "streaming" ? "输出中"
                                  : r.phase === "stalled" ? "卡住"
                                  : r.phase === "done" ? "完成"
                                  : r.phase === "failed" ? "失败"
                                  : r.phase;
                                return (
                                  <span className={"wd-run" + (r.phase === "stalled" ? " bad" : "")} key={r.member}>
                                    <b>{r.member}</b>
                                    <span className="wd-phase">{phaseText}</span>
                                    {idle >= 3 ? <span className="wd-idle">{idle}s</span> : null}
                                  </span>
                                );
                              })}
                              {evs.map((e, i) => (
                                <span className={"wd-ev k-" + e.kind} key={i}>
                                  {e.kind === "stall" ? "卡死" : e.kind === "retry" ? "重试" : e.kind === "recover" ? "恢复" : e.kind === "end" ? "结束" : "开始"}
                                  ·{e.member}
                                </span>
                              ))}
                            </div>
                          );
                        })()}
                        {stagePane === "board" ? (
                          <div className="flow-top pane-board">{renderFlowBoard()}</div>
                        ) : null}
                        <div
                          className={
                            // 气泡版式：群聊页签 + 当前打开的确实是群聊
                            // （点页签本身不切换内容，所以不能只看页签）
                            "thread-body" + (sidePage === "chat" && chatSel ? " chat-mode" : "")
                          }
                          ref={threadBodyRef}
                        >
                          {(() => {
                            const all = thread?.messages || [];
                            const msgs = isMulti
                              ? all                                   // 群聊/团队：全流水
                              : all.filter((m) => m.role === "user" || m.author === listSel);
                            if (threadLoading) {
                              return <p className="hint">正在打开团队…</p>;
                            }
                            if (!msgs.length) {
                              return (
                                <p className="hint">
                                  {isMulti
                                    ? "这个团队还没有消息，在下面输入框里说点什么"
                                    : "这个 AI 还没有消息，在下面输入框里说点什么"}
                                </p>
                              );
                            }
                            return msgs.map((m) => (
                              <div key={m.id} className={"bubble " + (m.role === "user" ? "me" : "ai")}>
                                {m.role !== "user" ? (
                                  <div className="bubble-who">
                                    {(() => {
                                      const mem = (thread?.members || []).find((x) => x.name === m.author);
                                      return (
                                        <>
                                          <Avatar name={m.author} src={mem?.avatar} />
                                          <span>{m.author}</span>
                                        </>
                                      );
                                    })()}
                                  </div>
                                ) : null}
                                {m.role !== "user" && m.text ? (
                                  <div
                                    className="bubble-text md"
                                    onClick={(e) => {
                                      // ★ 2026-11-22：聊天里的 http 链接点一下 → 应用内浏览器打开
                                      //   （照 DSH：链接默认进 sidebar 的 Browser 标签，不甩给系统浏览器）
                                      const a = e.target?.closest?.("a[href]");
                                      const href = a?.getAttribute?.("href") || "";
                                      if (/^https?:\/\//i.test(href)) {
                                        e.preventDefault();
                                        openBrowser(href);
                                      }
                                    }}
                                  >
                                    <MarkdownText text={m.text} labels={MD_LABELS} variant="compact" />
                                  </div>
                                ) : (
                                  <div className="bubble-text">{m.text}</div>
                                )}
                                {m.time ? <div className="bubble-time">{m.time}</div> : null}
                              </div>
                            ));
                          })()}
                          {/* 思考框：规划书等内部输出只在这里出现 */}
                          {sidePage === "home" ? (
                            <ThinkingBox thinking={thread?.thinking} reasoning={thread?.reasoning} busy={!!thread?.busy} />
                          ) : null}
                          {/* ★ 2026-11-22：聊天区实时动作条（照 DSH 的做法：谁正在做什么，直接摊在对话里） */}
                          <LiveSteps steps={thread?.steps} busy={!!thread?.busy} />

                          {/* 工作流程：收进输入框上方的「工作流程」小卡片里，不再占聊天区 */}

                          {thread?.busy ? (
                            <>

                              {/* 流式气泡：接活的成员不在聊天区单独占一条，他们在"执行中"卡片里 */}
                              {Object.entries(thread?.streams || {})
                                .map(([rawNm, txt]) => ({ nm: String(rawNm).split("::").pop(), txt }))
                                .filter((x) => !workerNames.has(x.nm))
                                // 该成员已经有落库消息 → 不再显示流式气泡（去重，2026-11-07）
                                // 用"清洗过思考"的文本比较：思考段会让尾巴对不上，导致去重失效
                                .filter((x) => {
                                  const msgs = thread?.messages || [];
                                  const last = [...msgs].reverse().find((m) => m.role !== "user" && m.author === x.nm);
                                  if (!last) return true;
                                  const tail = cleanThink(x.txt);
                                  const saved = cleanThink(last.text);
                                  if (!tail || !saved) return true;
                                  return !(saved.includes(tail.slice(-40)) || tail.includes(saved.slice(-40)));
                                })
                                .map((x) => (
                                  <StreamBubble key={x.nm} text={x.txt} name={x.nm} showTag={sidePage === "home"} />
                                ))}
                              {/* 「正在思考…（2s，无新内容）」这种占位只在工作区出现（2026-11-07）
                                  AI / 群聊就是纯聊天：没内容就空着，有内容直接流进气泡 */}
                              {sidePage === "home" ? (
                                <ThinkingBubbles
                                  activity={(thread?.activity || []).filter((a) => {
                                    const nm = String(a.text || "").split(" ")[0];
                                    return !(thread?.streams && thread.streams[nm]);
                                  })}
                                />
                              ) : null}
                            </>
                          ) : null}
                        </div>
                        {sbThumb.show ? (
                          <div className="tsb" aria-hidden="true">
                            <div className="tsb-thumb" style={{ top: sbThumb.top + "px", height: sbThumb.height + "px" }} />
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p className="hint" style={{ padding: 20 }}>
                        {sidePage === "home"
                          ? "这个工作区里还没有团队 —— 点输入框上方的工作区标签，再「＋ 加入」"
                          : sidePage === "ai"
                            ? "左边选一个 AI 开始对话"
                            : "群聊页签里还没有群"}
                      </p>
                    )}
                  </div>
                </div>
              ) : hasSession && sidePage === "home" && !(thread?.members || []).length ? (
                <p className="hint" style={{ padding: 20 }}>
                  这个团队里还没有成员 —— 在左侧选一个有成员的团队，或点输入框上方的工作区标签「＋ 加入」
                </p>
              ) : (
                cards.map((c) => (
                  <div key={c.id} className="slot">
                    <Card card={c} onOpen={open} hidden={zoom?.id === c.id && zoomSrc === "grid"} />
                  </div>
                ))
              )}
            </div>
            {/* 输入框 + 下面一行：工作空间 / 权限（参考 DSH 的排法，标签贴在框下面）
                没选中会话时不显示：发出去也不知道发给谁 */}
            <div
              className="composer-wrap"
              ref={composerRef}
              style={hasSession ? undefined : { display: "none" }}
            >
              {/* 活动流 + 执行中/工单：浮在输入框上边，聊天文字从下面穿过去 */}
              <div className="chat-overlay">
                {thread?.activity && thread.activity.length ? (
                  <ActivityStrip items={thread.activity} busy={!!thread?.busy} />
                ) : null}
                {/* 待批准的计划卡：从聊天正文里挪到输入框上方的浮层。
                    .chat-overlay 是绝对定位层（bottom: 100% + 6px），
                    所以卡片浮在输出内容上层、始终贴在输入框上沿，
                    不会随消息列表滚走，也不会被输入框盖住。 */}
                {thread?.pendingPlan ? (
                  planOpen ? (
                  <div
                    className="plan-card"
                    role="region"
                    aria-label="待批准的项目计划"
                    onPointerMove={(e) => {
                      const el = e.currentTarget;
                      const r = el.getBoundingClientRect();
                      el.style.setProperty("--gx", `${((e.clientX - r.left) / r.width) * 100}%`);
                      el.style.setProperty("--gy", `${((e.clientY - r.top) / r.height) * 100}%`);
                    }}
                  >
                    <div className="plan-card-head">
                      <span className="plan-card-kicker">待批准</span>
                      <b>{thread.pendingPlan.goal || "项目计划"}</b>
                      <button
                        className="plan-card-fold"
                        onClick={() => setPlanOpen(false)}
                        title="收起成一条横幅"
                      >
                        收起
                      </button>
                    </div>
                    {thread.pendingPlan.scope ? (
                      <p className="plan-card-line">
                        <em>范围</em>
                        {thread.pendingPlan.scope}
                      </p>
                    ) : null}
                    {thread.pendingPlan.assumptions?.length ? (
                      <div className="plan-card-line">
                        <em>假设</em>
                        <span>
                          {thread.pendingPlan.assumptions.map((x, i) => (
                            <span key={i} className="plan-card-chip">{x}</span>
                          ))}
                        </span>
                      </div>
                    ) : null}
                    {thread.pendingPlan.acceptance?.length ? (
                      <div className="plan-card-line">
                        <em>验收</em>
                        <span>
                          {thread.pendingPlan.acceptance.map((x, i) => (
                            <span key={i} className="plan-card-chip ok">{x}</span>
                          ))}
                        </span>
                      </div>
                    ) : null}
                    {thread.pendingPlan.tasks?.length ? (
                      <div className="plan-card-tasks">
                        {thread.pendingPlan.tasks.map((t) => (
                          <div key={t.id} className="plan-card-task">
                            <b>{t.id}</b>
                            <span>{t.to}</span>
                            <span>{t.ask}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    <div className="plan-card-foot">
                      <button
                        className="plan-approve"
                        onClick={() => approvePendingPlan(thread.pendingPlan)}
                      >
                        批准并开始
                      </button>
                      <button className="plan-edit-btn" onClick={() => setPlanEditOpen(true)}>
                        修改计划
                      </button>
                      <button
                        className="plan-edit-btn"
                        onClick={async () => {
                          setPlanReview({ loading: true });
                          const r = await ask("reviewPlan", { groupId: thread.pendingPlan ? undefined : undefined });
                          setPlanReview(r?.data || { error: r?.error || "审查失败" });
                        }}
                      >
                        审查计划
                      </button>
                      <span>要改计划，直接在下面说哪里要改；发送后会重新规划。</span>
                    </div>
                    {planReview ? (
                      <div className="plan-review">
                        {planReview.loading ? "审查中…" : planReview.error ? `审查失败：${planReview.error}` : (
                          <>
                            <b className={planReview.review?.safe ? "safe" : "unsafe"}>
                              {planReview.review?.safe ? "风险检查通过" : "发现风险"}
                            </b>
                            {(planReview.review?.risks || []).map((x, i) => <span key={"r" + i}>⚠ {x}</span>)}
                            {(planReview.review?.suggestions || []).map((x, i) => <span key={"s" + i}>建议：{x}</span>)}
                            {!planReview.review ? <span>{String(planReview.raw || "").slice(0, 500)}</span> : null}
                          </>
                        )}
                      </div>
                    ) : null}
                  </div>
                  ) : (
                    /* 默认态：一条横幅 —— 待批准 + 一句话目标 + 批准 / 详情 */
                    <div
                      className="plan-banner"
                      role="region"
                      aria-label="待批准的项目计划"
                      onPointerMove={(e) => {
                        // 液体玻璃的跟随高光：把鼠标位置写进 CSS 变量，由 ::before 的
                        // radial-gradient 跟着亮 —— 静态斜光 + 跟随光叠加才有"流动"感
                        const el = e.currentTarget;
                        const r = el.getBoundingClientRect();
                        el.style.setProperty("--gx", `${((e.clientX - r.left) / r.width) * 100}%`);
                        el.style.setProperty("--gy", `${((e.clientY - r.top) / r.height) * 100}%`);
                      }}
                    >
                      <span className="plan-card-kicker">待批准</span>
                      <b className="plan-banner-goal" title={thread.pendingPlan.goal || "项目计划"}>
                        {thread.pendingPlan.goal || "项目计划"}
                      </b>
                      <button
                        className="plan-banner-approve"
                        onClick={() => approvePendingPlan(thread.pendingPlan)}
                        title="批准并开始"
                      >
                        批准
                      </button>
                      <button
                        className="plan-banner-detail"
                        onClick={() => setPlanOpen(true)}
                        aria-expanded="false"
                        title="展开整张计划卡"
                      >
                        详情 ›
                      </button>
                    </div>
                  )
                ) : null}
              </div>

              <Composer
                busy={!!thread?.busy}
                onSend={send}
                onStop={stopAll}
                mode={stageMode}
                onMode={setStageMode}
                workDir={thread?.workDir}
                sandbox={thread?.sandbox}
                wsTab={
                  <button
                    ref={wsTabRef}
                    className={"ws-tabchip" + (wsPop ? " open" : "")}
                    onClick={() => { setPermPop(false); wsPop ? closeWs() : setWsPop(true); }}
                    title={curWs?.path || "还没有绑定工作区"}
                    aria-expanded={wsPop}
                  >
                    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                      <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.6 3.9a1 1 0 0 0-.8-.4H2.5a1 1 0 0 0-1 1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                    </svg>
                    <span>{curWs?.name || "选择工作空间"}</span>
                    <i className="ws-chip-caret" aria-hidden="true">
                      <svg viewBox="0 0 10 10" width="9" height="9">
                        <path d="M2 6.5 5 3.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </i>
                  </button>
                }
                permBtn={
                  <button
                    className={"perm-pill" + (perm === "danger-full-access" ? " full" : "") + (permPop ? " on" : "")}
                    onClick={() => { setWsPop(false); setWsClosing(false); setPermPop((v) => !v); }}
                    title="当前会话的权限模式（点开可改）"
                    aria-expanded={permPop}
                  >
                    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
                      <path d="M8 4.6v4.2M8 11.2v.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                    <span>{PERM_LABEL[perm] || "权限"}</span>
                    <i className="ws-chip-caret" aria-hidden="true">
                      <svg viewBox="0 0 10 10" width="9" height="9">
                        <path d="M2 6.5 5 3.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </i>
                  </button>
                }
                mergeBtn={
                  thread?.pendingMerge ? (
                    <button
                      className={"merge-chip" + (thread.pendingMerge.status === "blocked" ? " blocked" : "")}
                      onClick={() => setStagePane("board")}
                      title={thread.pendingMerge.note || "这一轮的改动还在隔离区，点开确认合并"}
                    >
                      <i aria-hidden="true" />
                      {thread.pendingMerge.status === "blocked" ? "验证未过 · 待处理" : "待合并"}
                    </button>
                  ) : null
                }
                approvalBtn={
                  thread?.approvals?.length ? (
                    <button
                      className="approval-chip"
                      onClick={async () => {
                        setApprovalOpen(true);
                        const r = await ask("approvals");
                        setApprovalHistory(r?.data?.history || []);
                      }}
                    >
                      待确认 {thread.approvals.length}
                    </button>
                  ) : null
                }
              />

              {permPop ? (
                <div className="perm-pop" role="menu" aria-label="权限模式">
                  <div className="perm-pop-head">权限模式</div>
                  {[
                    ["danger-full-access", "允许完全访问", "可读写任意路径、可执行命令"],
                    ["workspace-write", "仅工作区可写", "只能改工作区里的文件"],
                    ["read-only", "只读", "只能看，不能改"],
                  ].map(([k, t, d]) => (
                    <button
                      key={k}
                      className={"perm-opt" + (perm === k ? " on" : "")}
                      onClick={async () => {
                        setPermPop(false);
                        await ask("groupPerm", { mode: k });
                        await pull();
                      }}
                    >
                      <b>{t}</b>
                      <span>{d}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {wsPop ? (
                <div ref={wsPopRef} className={"ws-pop" + (wsClosing ? " closing" : "")} role="dialog" aria-label="工作区与团队">
                  <div className="ws-pop-head">
                    <span>工作区</span>
                    <button className="ws-pop-x" onClick={() => closeWs()} aria-label="关闭">✕</button>
                  </div>

                  {/* 全部工作区：一行一个，点一下就切过去（切到它名下的第一个团队） */}
                  <div className="ws-list">
                    {workspaces.map((w) => {
                      const teams = workChats.filter((g) => g.kind === "work" && wsIdOf(g) === w.id);
                      // 0 人的空壳团队不算"有团队"
                      const liveTeams = teams.filter((g) => (g.members || 0) > 0);
                      const live = liveTeams.length;
                      const label = live ? `${live} 团队` : "没团队";
                      const on = curWs?.id === w.id;
                      return (
                        <button
                          key={w.id}
                          className={"ws-row" + (on ? " on" : "") + (live ? "" : " zero")}
                          title={w.path || w.name}
                          onClick={async () => {
                            if (on) { closeWs(); return; }
                            // 有人的团队优先；只有空壳团队也进去（能看空态+输入框）
                            const t = liveTeams[0] || teams[0];
                            closeWs();
                            // 连团队记录都没有：直接开「新建团队」（比弹"选团队"更顺），
                            // 想复用已有团队时面板里还有「＋ 加入团队」
                            if (!t) { setSidePage("home"); setNewTeamFor(w); return; }
                            await enterTeam(t.id);
                          }}
                        >
                          <span className="ws-row-mark" aria-hidden="true" />
                          <span className="ws-row-main">
                            <b>{w.name}</b>
                            <span>{w.path || "没有绑定文件夹"}</span>
                          </span>
                          <span className={"ws-row-n" + (live ? "" : " zero")}>{label}</span>
                        </button>
                      );
                    })}
                    {!workspaces.length ? <div className="ws-pop-empty">还没有工作区，点下面新建</div> : null}
                  </div>

                  {/* 只有"真有人"的团队才列出来；一个都没有就只留一个「＋ 加入团队」 */}
                  {wsLiveTeams.length ? (
                    <>
                      <div className="ws-pop-sec">
                        团队 <i>{wsLiveTeams.length}</i>
                        <button
                          className="ws-pop-add"
                          onClick={() => { setWsPop(false); pickGroup(curWs); }}
                          title="把已有的群聊/团队加入这个工作区"
                        >
                          ＋ 加入
                        </button>
                      </div>
                      {wsLiveTeams.map((g) => (
                        <div className="ws-pop-team" key={g.id}>
                          <button
                            className="ws-pop-team-main"
                            onClick={async () => { closeWs(); await enterTeam(g.id); }}
                            title={"打开团队：" + g.name}
                          >
                            <span className="ws-pop-team-dot" aria-hidden="true" />
                            <span className="ws-pop-team-name">{g.name}</span>
                            <span className="ws-pop-team-meta">{g.members} 人</span>
                          </button>
                          {/* ★ 2026-11-21 按用户要求改语义：移除 = 连数据一起删掉。
                              以前这里是"只解绑、数据全保留"，
                              用户移除再重新加入后看到旧计划，以为是"删不干净"。
                              现在走 removeTeamFromWorkspace：解绑 + 清这个工作区的记忆，团队本身留着。 */}
                          <button
                            className="ws-pop-team-del"
                            title="从工作区移除（清空这个团队的对话/工单/计划/记忆，团队本身保留）"
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (
                                !(await appConfirm(
                                  `从工作区移除「${g.name}」？\n\n这个工作区的聊天记录、工单、运行账本、计划和记忆都会被清空，不可恢复。\n团队本身还在「团队」里，重新加入就是一个干净的团队。`,
                                ))
                              )
                                return;
                              const r = await ask("removeTeamFromWorkspace", { groupId: g.id });
                              if (r?.error || (r?.data && r.data.ok === false)) return;
                              autoPickedRef.current = false;
                              await pull();
                            }}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </>
                  ) : (
                    <button
                      className="ws-add-team"
                      onClick={() => { setWsPop(false); pickGroup(curWs); }}
                      title="把已有的群聊/团队加入这个工作区"
                    >
                      <span aria-hidden="true">＋</span> 加入团队
                    </button>
                  )}

                  <div className="ws-pop-acts">
                    <button className="ws-act" onClick={() => { closeWs(); setStagePane("files"); }}>
                      <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                        <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.6 3.9a1 1 0 0 0-.8-.4H2.5a1 1 0 0 0-1 1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                      </svg>
                      打开文件
                    </button>
                    <button className="ws-act primary" onClick={() => { closeWs(); addWorkspace(); }}>
                      ＋ 新建工作区
                    </button>
                  </div>
                  {/* 以前删掉的工作区会被记住并隐藏：这里可以一次性恢复，避免"我明明建过却看不到" */}
                  {wsHidden.length ? (
                    <button
                      className="ws-restore"
                      onClick={() => { setWsHidden([]); }}
                      title="把之前移除的工作区重新显示出来"
                    >
                      恢复已移除的 {wsHidden.length} 个工作区
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
            </div>
            {/* 右侧面板：文件 / 代码。关闭时用等宽占位，保证聊天区宽度不变、间距为 0 */}
            {stagePane && stagePane !== "board" ? (
              <div
                className={"stage-pane mode-" + stagePane + (codeOpen ? "" : " code-closed")}
                style={{
                  // ★ 2026-11-22：只写 --pane-w（外层面板宽）。文件树那条分隔条用 --tree-pct（%），
                  //   以前这里还把 filesW 写成 px 塞进 --files-w，和拖拽写的 % 打架 → 线跑到代码区中间。
                  ...(paneW ? { ["--pane-w"]: paneW + "px" } : {}),
                }}
              >
                <div className="pane-resizer" title="拖动调整面板宽度" onMouseDown={onPaneResizeDown} />
                {stagePane === "board" ? (
                  // ★ 工作流程看板（2026-11-10）：把看板的全部功能（AI 交互 / 缺陷工单 /
                  //   工具·MCP / 代码变更 / 任务图 + 泳道/放射视图）搬进右侧面板，
                  //   和代码区共用同一个位置，不再单独开一个浮层。
                  <div className="pane-board">
                    <FlowBoard
                      gid={thread?.gid}
                      focusTask={focusTask}
                      auto={auto}
                      ledger={thread?.ledger}
                      onRefresh={pull}
                      onOpenAuto={(pos) => {
                        if (pos) setAutoPos(pos);
                        setAutoPop((v) => !v);
                      }}
                      members={cards.length ? cards : thread?.members}
                      renderRunPanel={() => renderRunPanel(true)}
                      messages={thread?.messages}
                      steps={thread?.steps}
                      tickets={thread?.tickets}
                      onTicketAct={async (kind, ticketId, patch) => {
                        if (kind === "assign") {
                          await ask("ticketAssign", { ticketId, ...patch });
                        } else {
                          await ask("ticketStatus", { ticketId, ...patch });
                        }
                        await pull();
                      }}
                      onClose={() => setStagePane(codeOpen ? "code" : "files")}
                    />
                  </div>
                ) : stagePane === "browser" ? (
                  // ★ 2026-11-22 内置浏览器（照 DSH 的 sidebar-browser）：
                  //   localhost 的页面开在应用里，不再甩给系统浏览器。
                  <div className="pane-browser">
                    <WebBrowser
                      url={browserUrl}
                      onNavigate={(u) => setBrowserUrl(u)}
                      onClose={() => setStagePane(codeOpen ? "code" : "files")}
                    />
                  </div>
                ) : (
                  <>
                <div className={"pane-split" + (codeOpen ? "" : " no-code")}>
                  <div className="pane-code">
                    <div className="code-tabs" style={codeTabs.length ? undefined : { display: "none" }}>
                      {codeTabs.map((t) => (
                        <button
                          key={t.path}
                          className={"code-tab" + (codeFile?.path === t.path ? " on" : "")}
                          onClick={() => setCodeFile(t)}
                          title={t.path}
                        >
                          {(() => {
                            const fm = fileMeta(t.name);
                            return (
                              <>
                                <span className="ft-icon" style={{ color: fm.color }}>
                                  <FileGlyph kind={fm.kind} color={fm.color} size={14} />
                                </span>
                                <span className="code-tab-name" style={{ color: fm.color }}>{t.name}</span>
                              </>
                            );
                          })()}
                          <span
                            className="code-tab-x"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCodeTabs((ts) => {
                                const rest = ts.filter((x) => x.path !== t.path);
                                if (codeFile?.path === t.path) setCodeFile(rest[rest.length - 1] || null);
                                return rest;
                              });
                            }}
                          >✕</span>
                        </button>
                      ))}
                      {/* 文件区关闭后，这里留一个恢复按钮 —— 否则关掉就找不回来了 */}
                      {!filesOpen ? (
                        <button
                          className="icon-btn fp-btn code-files-restore"
                          title="打开文件区域"
                          onClick={() => setFilesOpen(true)}
                        >
                          <FpIcon kind="folder" size={14} />
                        </button>
                      ) : null}
                    </div>
                    {writeError ? (
                      <div className="code-write-error" role="status">
                        {writeError}
                        <button className="cwe-x" onClick={() => setWriteError("")}>✕</button>
                      </div>
                    ) : null}
                    <CodePane
      rev={filesRev}
      file={codeFile}
      onOpenFile={(f) => {
        setCodeFile(f);
        setCodeTabs((ts) =>
          ts.some((t) => t.path === f.path) ? ts.map((t) => (t.path === f.path ? f : t)) : [...ts, f],
        );
      }}
    />
                  </div>

                  {/* ★ 2026-11-22：分隔条以前根本没渲染（CSS 写了一堆样式，DOM 里没有）。
                      现在放进文件树内部、贴它左边缘 —— 放在外面要按百分比算位置，
                      和文件树实际宽度对不上（实测偏 35px）。 */}
                  <div
                    className="pane-files"
                  >
                    <div className="pane-splitter" title="拖动调整文件区宽度" />
                    <FilesPane
        rev={filesRev}
        workDir={filesRoot}
        sandbox={!!thread?.sandbox}
        livePaths={thread?.livePaths || null}
        isolatedWrite={thread?.isolatedWrite || null}
        onClose={() => setStagePane(null)}
        termOpen={dockTerm}
        onToggleTerm={(force) => setDockTerm((v) => (typeof force === 'boolean' ? force : !v))}
        onOpenCode={(f) => {
          setCodeFile(f);
          setCodeTabs((ts) =>
            ts.some((t) => t.path === f.path) ? ts.map((t) => (t.path === f.path ? f : t)) : [...ts, f],
          );
        }}
        onToggleBoard={() => setStagePane((v) => (v === "board" ? null : "board"))}
        codeOpen={codeOpen}
        boardOpen={stagePane === "board"}
        mergePending={thread?.pendingMerge || null}
        filesOpen={filesOpen}
        onToggleFiles={() => setFilesOpen((v) => !v)}
      />
                  </div>
                </div>
                  </>
                )}
                {dockTerm ? <DockTerminal onClose={() => setDockTerm(false)} wsPath={(chats.find((g) => g.id === chatSel) || {}).ws || ""} /> : null}
              </div>
            ) : null}
          </div>
        </main>
      </div>

      {!sideOpen ? (
        <button
          className="side-toggle floating"
          onClick={() => setSideOpen(true)}
          title="展开侧边栏"
          aria-label="展开侧边栏"
          aria-expanded="false"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
            <line x1="9.5" y1="4" x2="9.5" y2="20" stroke="currentColor" strokeWidth="1.7" />
            <polyline points="13 9.5 16 12 13 14.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ) : null}

      {zoom ? (
          <ZoomLayer
            card={zoom}
            from={from}
            onClose={() => setZoom(null)}
            messages={(thread?.messages || []).filter((m) => m.author === zoom?.name)}
          />
        ) : null}
      {showSettings ? <SettingsPanel onClose={() => setShowSettings(false)} from={settingsFrom} /> : null}
      {showFiles ? <FilePanel onClose={() => setShowFiles(false)} /> : null}
      {showTeam ? (
        <TeamPanel
          workspaces={workspaces}
          teams={workChats}
          onOpenTeam={(id) => openChat(id)}
          onCreated={() => pull()}
          onClose={() => setShowTeam(false)}
        />
      ) : null}
      {showIdentity ? <IdentityPanel onClose={() => setShowIdentity(false)} onRefresh={pull} /> : null}
      {newTeamFor ? (
        <NewTeamPanel
          workspace={newTeamFor}
          onClose={() => setNewTeamFor(null)}
          onCreated={() => { setNewTeamFor(null); pull(); }}
        />
      ) : null}
      {showOverview ? (
        <OverviewCard cards={cards} from={ovFrom} onClose={() => setShowOverview(false)} />
      ) : null}
      <DialogQueue />
      {showNew ? <NewGroupPanel onClose={() => setShowNew(false)} onCreated={pull} /> : null}
      {showPick ? (
        <PickGroupPanel
          onDeleted={() => { autoPickedRef.current = false; pull(); }}
          groups={sidebar?.items || []}
          agents={agentList}
          current={sidebar?.current}
          onPick={async (gid) => {
            // 团队（kind=work）：直接把这条会话绑到工作区（单向选择，不复制）
            const picked = (sidebar?.items || []).find((x) => x.id === gid);
            const pickedIsTeam = !!(picked && picked.kind === "work");
            if (pickWs?.path && pickedIsTeam) {
              const b = await ask("bindTeam", { groupId: gid, workspacePath: pickWs.path });
              if (b?.data?.ok) {
                // 后端每次加入工作区都会复制出一个全新实例 → 打开的是实例 id
                await openChat(b.data.id || gid);
                setShowPick(false);
                pull();
                return;
              }
            }
            // 工作区里的群聊 = 独立的「团队」会话（记忆与群聊隔离）
            if (pickWs?.path) {
              const r = await ask("ensureTeam", { groupId: gid, workspacePath: pickWs.path });
              const teamId = r?.data?.id;
              if (teamId) {
                await openChat(teamId);
                setShowPick(false);
                pull();
                return;
              }
            }
            await openChat(gid);
            setShowPick(false);
          }}
          onPickAgent={async (a) => {
            await openDirect(a);
            setShowPick(false);
          }}
          onClose={() => setShowPick(false)}
        />
      ) : null}
      {showAgents ? <AgentPanel onClose={() => setShowAgents(false)} pickName={agentPick} /> : null}
      {showGroup ? (
        <GroupPanel
          groupId={sidebar?.current}
          onClose={() => setShowGroup(false)}
          onSaved={() => { autoPickedRef.current = false; pull(); }}
        />
      ) : null}
    </div>
  );
}

/**
 * 错误边界（2026-11-10）
 *
 * 以前任何一个组件在渲染时抛错，整个应用就白屏 —— 屏幕上什么都没有，
 * 也没法知道哪里错了。这里接住错误：界面显示一句话，同时把堆栈写进后端 trace。
 */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { err: null };
  }
  static getDerivedStateFromError(err) {
    return { err };
  }
  componentDidCatch(err, info) {
    try {
      ask("diagLayout", {
        data: {
          jsError: String((err && (err.stack || err.message)) || err).slice(0, 900),
          where: String((info && info.componentStack) || "").slice(0, 400),
        },
      });
    } catch {
      /* ignore */
    }
  }
  render() {
    if (this.state.err) {
      return (
        <div className="fatal-error">
          <h3>界面出错了</h3>
          <p>{String((this.state.err && this.state.err.message) || this.state.err)}</p>
          <p className="fatal-hint">错误已记录。刷新（Ctrl+R）可恢复；把这句话发给开发者能定位问题。</p>
          <button className="send" onClick={() => this.setState({ err: null })}>重试</button>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")).render(<ErrorBoundary><App /></ErrorBoundary>);
