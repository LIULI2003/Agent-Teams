import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { ask, connectEvents, isHosted, onPush, bindPush } from "./bridge.js";
import { findProvider, modelsOf, normalizeBase } from "./providers.js";
import FilePanel from "./FilePanel.jsx";
import { highlightCode, highlightHtmlBlocks } from "./highlight.js";
// ★ 2026-11-22：Markdown 渲染换成 DSH 的组件（shiki + mdast + GFM + katex）
//   原来是后端 21 行的 mdHtml + highlight.js，表格/任务列表/脚注/数学都缺。
//   这套 3,380 行来自 vendor 的 ui-primitives/markdown，依赖 19 个 npm 包，
//   能力对齐 DSH（流式增量解析、TextMate 级高亮、GFM、KaTeX）。
import { MarkdownText } from "./markdown/MarkdownText.tsx";
import PtyTerminal from "./pty.jsx";
import { dedupeFlowRows } from "./flowEvents.js";
// 头像组件（2026-11-22 从本文件抽出，见 components/avatar.jsx）
import { Avatar, GroupAvatar } from "./components/avatar.jsx";
import { DialParticles } from "./components/dial-particles.jsx";
import { EvidenceDialog } from "./components/evidence-dialog.jsx";
import { DARCULA, FileGlyph, FpIcon, TreeRows } from "./components/file-tree.jsx";
import { FilesPane } from "./components/files-pane.jsx";
import { FileWorkspace } from "./components/file-workspace.jsx";
import { SearchEverywhere } from "./components/search-everywhere.jsx";
import { InterventionCenter } from "./components/intervention-center.jsx";
import { RunPanel } from "./components/run-panel.jsx";
import { Composer } from "./components/composer.jsx";
// 计划评审卡 / 待确认卡已删除（2026-12-06）：产品层不再重复审批，危险命令交给 CLI
// 自己的 approval 模式；DSH 回退也直接放行。对应组件与历史用例一并移除。
import { DesignProposalCard } from "./components/design-proposal-card.jsx";
import { UiDesignStudio } from "./components/ui-design-studio.jsx";
import { parseProjectDesignContext } from "./lib/uiLibraries.js";
import { TrajectoryTab } from "./components/trajectory-tab.jsx";
import { OverviewCard } from "./components/overview-card.jsx";
import { ConfirmHost, PromptHost } from "./components/confirm-host.jsx";
import { appConfirm, appPrompt } from "./lib/confirm.js";
import { TICKET_ACTIONS, foldTickets, parseTicketMark, pickMember, ticketActions, ticketFingerprint, ticketState } from "./lib/tickets.js";
import { applyTheme } from "./lib/theme.js";
import { GroupPanel } from "./components/group-panel.jsx";
import { TeamPanel } from "./components/team-panel.jsx";
import { AgentPanel } from "./components/agent-panel.jsx";
import { CodePane } from "./components/code-pane.jsx";
import { WorkerStreams } from "./components/worker-streams.jsx";
import { MailboxView } from "./components/mailbox-view.jsx";
import { MemberDmCard, TeamLivePanel, runningMemberNames } from "./components/team-live-panel.jsx";
import EditorPicker from "./components/editor-picker.jsx";
import { ChatTimeline } from "./components/dsh-chat/ChatTimeline.jsx";
import { FlowBoard } from "./components/flow-board.jsx";
import { SettingsPanel } from "./components/settings-panel.jsx";
import { boardStat, darculaize, fmtMs, hhmm, relTime } from "./lib/format.js";
import { CODE_TINTS, EVENT_LABEL, SIDE_LABEL, STEP_ACT, TICKET_STATES } from "./lib/constants.js";
import { fileMeta, stepText, tintFor, toolArgPreview } from "./lib/tools.js";
import { applyLive, liveQuestion, mergeLiveSteps, splitStreams, workerSet } from "./lib/liveStreams.js";import "./styles.css";
import { workspaceFileRoot } from "./lib/workspace-root.js";
// ★ 2026-11-22 样式拆分（原 styles.css 24,923 行 → 5 个文件）
//   顺序必须和原文件一致，否则级联覆盖关系会变（CSS 靠"后写的赢"）。
//   Vite 按这里的 import 顺序把 CSS 拼进产物 —— 验证方式：产物规则序列要和拆分前逐条一致。
import "./chat.css";
import "./flow.css";
// 工作流程面板（2026-12-07 重做）：看板 / 交互视图 / 面板外壳的令牌化样式
import "./flow-board.css";
// 多 agent 协同工作台（2026-12-08）：全屏四块视图，视觉语言跟 flow-board.css 一套
import "./workbench.css";
import "./plan.css";
import "./files.css";
import "./browser.css";
import "./markdown/typography.css";
// 计划审批卡 · DSH 风格（最后 import，覆盖 plan.css 里的历史样式）
import "./plan-dsh.css";
import "./dsh-chat.css";
import "./workspace-colors.css";
import "./collaboration.css";
import "./design.css";
import "./run-panel.css";
import "./prism-vial.css";
import "./mailbox-view.css";
import "./team-live.css";
// 颜色变量桥：默认值 = 原字面量，只做等价替换，不提供换肤
import "./theme-bridge.css";
// 全局扁平化（2026-12-08）：必须最后 import —— 它靠「后写的赢」压掉前面所有装饰层
import "./app-skin.css";
// 多 agent 轮次卡（2026-12-08）：在 app-skin 之后 import，靠「后写的赢」压掉全局装饰层
import "./output.css";
// Qoder 配色（2026-12-08）：必须最后 import —— 只重写令牌，靠「后写的赢」换掉整套配色
import "./qoder-skin.css";
// 精修层（2026-12-25）：同样必须最后 import —— 同权重靠「后写的赢」接手，只改静默态的灰阶/尺寸/层级
import "./refine-skin.css";

// 侧边栏标题随页签切换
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

function joinProjectDir(base, child = "") {
  const root = String(base || "").replace(/[\\/]+$/, "");
  return child ? `${root}/${child}` : root;
}

/** 设计提案只需要少量路由层文件，不做全仓库递归。 */
async function collectDesignFileNames(location, entries) {
  const sourceDir = /^(?:src|app|pages|views|routes)$/i;
  let frontier = entries
    .filter((entry) => entry?.dir && sourceDir.test(String(entry.name || "")))
    .slice(0, 4);
  const files = entries.map((entry) => String(entry?.path || entry?.name || "")).filter(Boolean);
  for (let depth = 0; depth < 3 && frontier.length; depth += 1) {
    const listings = await Promise.all(
      frontier.slice(0, 12).map((entry) =>
        ask("files", { root: location, path: entry.path }).catch(() => null),
      ),
    );
    const next = [];
    for (const listing of listings) {
      for (const entry of listing?.data?.entries || []) {
        const file = String(entry?.path || entry?.name || "");
        if (file) files.push(file);
        if (entry?.dir && sourceDir.test(String(entry.name || ""))) next.push(entry);
      }
    }
    frontier = next.slice(0, 12);
  }
  return files.slice(0, 160);
}

/** 前端任务预检时读取真实 package.json；失败也返回可用的项目名上下文。 */
async function loadProjectDesignContext(workDir, fallbackName = "") {
  const root = String(workDir || "").trim();
  if (!root) return parseProjectDesignContext({ workspaceName: fallbackName });
  const locations = [root, joinProjectDir(root, "frontend"), joinProjectDir(root, "web"), joinProjectDir(root, "client"), joinProjectDir(root, "app")];
  const listings = await Promise.all(locations.map((location) => ask("files", { root: location, path: location })));
  for (let index = 0; index < locations.length; index += 1) {
    const listing = listings[index];
    const entries = Array.isArray(listing?.data?.entries) ? listing.data.entries : [];
    const packageEntry = entries.find((entry) => entry?.name === "package.json" && !entry.dir);
    if (!packageEntry) continue;
    const file = await ask("readFile", { path: packageEntry.path });
    const fileNames = await collectDesignFileNames(location, entries);
    return parseProjectDesignContext({
      packageJsonText: String(file?.data?.text || ""),
      fileNames,
      workspaceName: fallbackName,
      packagePath: packageEntry.path,
    });
  }
  return parseProjectDesignContext({ workspaceName: fallbackName });
}



// Avatar / GroupAvatar 已抽到 components/avatar.jsx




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

// 卡片（矩形）朝向目标方向的边缘落点，避免线钻进卡片里

/**
 * 卡片朝向目标那一侧的边的中点。
 * axis: 'h' 只取左右边的中心；'v' 只取上下边的中心。
 * （发起方用左右、接活方用上下 —— 视觉上"从左侧出来、扎进上沿"）
 */

/** 节点左上角 → 中心 */

// 中枢（圆）朝向目标方向的边缘落点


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
    setItems(null); // 清掉上一轮 5/5，避免“自检中”旁边还挂着旧结果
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
      <button className="mcheck-btn" onClick={run} disabled={busy} title="并行 ping 每个模型一次（单个 20s 超时）">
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
  const [retryKey, setRetryKey] = useState(0);
  const [logs, setLogs] = useState([]);
  const [showLog, setShowLog] = useState(false);
  const ref = useRef(null);
  const pushLog = (message) => {
    const line = `${new Date().toLocaleTimeString()} ${String(message || "").slice(0, 500)}`;
    setLogs((current) => [...current.slice(-19), line]);
  };
  /** 是否 Electron（有 <webview> 自定义元素） */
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
    setLogs([]);
    if (url) pushLog(`打开 ${url}`);
  }, [url, retryKey]);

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
    const onStop = () => { setLoading(false); setErr(""); pushLog("页面加载完成"); };
    const onFail = (e) => {
      setLoading(false);
      // -3 = ABORTED（用户主动打断，不算错误）
      if (e?.errorCode !== -3) {
        const message = `打不开：${e?.errorDescription || e?.errorCode || "未知错误"}`;
        setErr(message);
        pushLog(message);
      }
    };
    const onConsole = (e) => pushLog(`[console] ${e?.message || ""}`);
    el.addEventListener("did-start-loading", onStart);
    el.addEventListener("did-stop-loading", onStop);
    el.addEventListener("did-fail-load", onFail);
    el.addEventListener("console-message", onConsole);
    return () => {
      el.removeEventListener("did-start-loading", onStart);
      el.removeEventListener("did-stop-loading", onStop);
      el.removeEventListener("did-fail-load", onFail);
      el.removeEventListener("console-message", onConsole);
    };
  }, [webviewReady, url, retryKey]);

  return (
    <div className="browser-pane">
      {/* ★ 2026-12-24（用户：「重做浏览器」＝界面重做）：按钮换成统一线性 SVG，
          地址栏改成胶囊（站点图标 + 地址 + 前往）。逻辑一行没动。 */}
      <div className="browser-bar" data-loading={loading || undefined}>
        <div className="bb-nav">
          <button
            type="button"
            className="bb-btn"
            title="后退"
            aria-label="后退"
            onClick={() => { try { ref.current?.goBack(); } catch { /* ignore */ } }}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9.8 3.4 5.2 8l4.6 4.6" />
            </svg>
          </button>
          <button
            type="button"
            className="bb-btn"
            title="前进"
            aria-label="前进"
            onClick={() => { try { ref.current?.goForward(); } catch { /* ignore */ } }}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6.2 3.4 10.8 8l-4.6 4.6" />
            </svg>
          </button>
          <button
            type="button"
            className="bb-btn"
            title="刷新"
            aria-label="刷新"
            onClick={() => { try { ref.current?.reload(); } catch { /* ignore */ } }}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.8" />
              <path d="M13.4 2.6v2.8h-2.8" />
            </svg>
          </button>
        </div>
        <div className="bb-field">
          <span className="bb-ico" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="8" cy="8" r="5.8" />
              <path d="M2.4 8h11.2" />
              <path d="M8 2.2c1.9 2.1 1.9 9.5 0 11.6M8 2.2c-1.9 2.1-1.9 9.5 0 11.6" />
            </svg>
          </span>
          <input
            className="bb-url"
            value={draft}
            spellCheck={false}
            placeholder="输入网址后回车"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") go();
            }}
            title="地址（可改端口重新加载）"
          />
          <button type="button" className="bb-btn go" title="打开" aria-label="打开" onClick={go}>
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 8h9.4" />
              <path d="M8.6 4.2 12.4 8l-3.8 3.8" />
            </svg>
          </button>
        </div>
        <button
          type="button"
          className="bb-btn"
          title="在系统浏览器打开"
          aria-label="在系统浏览器打开"
          onClick={() => {
            try { window.agentTeams?.app?.openExternal?.(draft); } catch { /* ignore */ }
          }}
        >
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9.4 2.6h4v4" />
            <path d="M13.4 2.6 7.6 8.4" />
            <path d="M12 9.4v3a1 1 0 0 1-1 1H3.6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3" />
          </svg>
        </button>
        <button type="button" className="bb-btn" title="关闭" aria-label="关闭" onClick={onClose}>
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      {err ? (
        <div className="browser-err" role="alert">
          <span>{err}</span>
          <button
            type="button"
            onClick={() => {
              setErr("");
              setLoading(true);
              setRetryKey((value) => value + 1);
            }}
          >
            重试
          </button>
          <button type="button" onClick={() => setShowLog((value) => !value)}>
            {showLog ? "收起日志" : "查看日志"}
          </button>
        </div>
      ) : null}
      {showLog ? (
        <pre className="browser-log" aria-label="浏览器日志">{logs.join("\n") || "暂无日志"}</pre>
      ) : null}
      {webviewReady ? (
        <webview
          key={`${url}:${retryKey}`}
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
          key={`${url}:${retryKey}`}
          ref={ref}
          src={url}
          title="内置浏览器"
          className={"browser-view" + (loading ? " loading" : "")}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
          onLoad={() => { setLoading(false); setErr(""); pushLog("页面加载完成"); }}
          onError={() => {
            setLoading(false);
            const message = "iframe 加载失败：目标可能禁止被嵌入";
            setErr(message);
            pushLog(message);
          }}
        />
      )}
    </div>
  );
}



function DockTerminal({ onClose, wsPath = "", fill = false }) {
  const [items, setItems] = useState([]);
  const shellSeq = useRef(2);
  const [shellTabs, setShellTabs] = useState(() => [{ id: "shell-1", title: "PowerShell" }]);
  const [activeTab, setActiveTab] = useState("shell-1");
  const [dismissedProcesses, setDismissedProcesses] = useState(() => new Set());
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

  const shellLabel = String(wsPath || "").split(/[\\/]/).filter(Boolean).pop() || "PowerShell";
  const processTabs = items
    .map((it) => ({ ...it, key: `process:${it.pid}:${it.label}` }))
    .filter((it) => it.alive && !dismissedProcesses.has(it.key));
  const activeProcess = processTabs.find((it) => it.key === activeTab) || null;
  const cur = activeProcess || items.find((it) => it.alive) || null;

  useEffect(() => {
    if (activeTab.startsWith("process:") && !processTabs.some((it) => it.key === activeTab)) {
      setActiveTab(shellTabs[shellTabs.length - 1]?.id || "");
    }
  }, [activeTab, items, dismissedProcesses, shellTabs]);

  const addShell = () => {
    const id = `shell-${shellSeq.current++}`;
    setShellTabs((prev) => [...prev, { id, title: `PowerShell ${prev.length + 1}` }]);
    setActiveTab(id);
  };

  const closeShell = (id) => {
    const index = shellTabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    if (shellTabs.length === 1) {
      onClose();
      return;
    }
    const rest = shellTabs.filter((tab) => tab.id !== id);
    setShellTabs(rest);
    if (activeTab === id) setActiveTab(rest[Math.max(0, index - 1)]?.id || rest[0].id);
  };

  const closeProcess = (key) => {
    setDismissedProcesses((prev) => new Set(prev).add(key));
    if (activeTab === key) setActiveTab(shellTabs[shellTabs.length - 1]?.id || "");
  };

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
    <div className="dock-term" style={fill ? undefined : { height }}>
      {fill ? null : <div className="dock-term-grip" title="拖动调整终端高度" onMouseDown={onGripDown} />}
      <div className="dock-term-head">
        <span className="dock-term-title" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2.5" y="3" width="11" height="10" rx="2" />
            <path d="m5.5 6.3 2 1.9-2 1.9M9 10.1h2" />
          </svg>
        </span>
        <div className="dock-term-tabs">
          {shellTabs.map((tab) => (
            <button
              key={tab.id}
              className={"dock-term-tab" + (activeTab === tab.id ? " on" : "")}
              onClick={() => setActiveTab(tab.id)}
              title={`${tab.title} · ${wsPath || "默认目录"}`}
            >
              <span className="term-dot live" />
              <span className="dock-term-tab-title">{tab.title}</span>
              <span className="dock-term-tab-label">{shellLabel}</span>
              <span
                className="dock-term-tab-x"
                role="button"
                aria-label={`关闭 ${tab.title}`}
                title="关闭终端"
                onClick={(e) => {
                  e.stopPropagation();
                  closeShell(tab.id);
                }}
              >
                ×
              </span>
            </button>
          ))}
          {processTabs.map((it) => (
            <button
              key={it.key}
              className={"dock-term-tab" + (activeTab === it.key ? " on" : "")}
              onClick={() => setActiveTab(it.key)}
              title={it.log || ""}
            >
              <span className="term-dot live" />
              <span className="dock-term-tab-title">{it.label}</span>
              <span
                className="dock-term-tab-x"
                role="button"
                aria-label={`删除 ${it.label} 标签`}
                title="删除标签"
                onClick={(e) => {
                  e.stopPropagation();
                  closeProcess(it.key);
                }}
              >
                ×
              </span>
            </button>
          ))}
          <button
            className="dock-term-tab dock-term-add"
            title="新建终端"
            aria-label="新建终端"
            onClick={addShell}
          >
            ＋
          </button>
        </div>
        <div className="dock-term-actions">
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
          <button className="dock-term-btn icon" onClick={pull} title="刷新进程列表" aria-label="刷新进程列表">↻</button>
          <button
            className="dock-term-btn icon danger"
            title="停止全部进程"
            aria-label="停止全部进程"
            onClick={async () => {
              await ask("fileStop");
              setTimeout(pull, 400);
            }}
          >
            ■
          </button>
          <button className="dock-term-btn icon" title="收起终端" aria-label="收起终端" onClick={onClose}>
            ×
          </button>
        </div>
      </div>
      {shellTabs.map((tab) => (
        <div
          key={tab.id}
          className={"dock-term-pty" + (activeTab === tab.id ? " active" : "")}
          hidden={activeTab !== tab.id}
          style={{ display: activeTab === tab.id ? "flex" : "none" }}
          aria-hidden={activeTab !== tab.id}
        >
          <PtyTerminal cwd={wsPath} height={fill ? "100%" : Math.max(120, height - 42)} />
        </div>
      ))}
      {activeProcess ? <pre className="dock-term-out">{activeProcess.tail || "（等待输出…）"}</pre> : null}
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
function PickGroupPanel({ groups, agents, onPick, onPickAgent, onDeleted, onClose }) {
  // 团队 = kind==='work'（2026-11-09 去身份卡：不再用 hasIdentity 判断）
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
                      className="pick-tile"
                      onClick={() => onPick(g.id)}
                      title={g.ws || "未加入工作区"}
                    >
                      <GroupAvatar members={g.avatars || []} size={32} />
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
  // 全量 pull 的代次 + 正在切换会话的计数：旧轮询晚回来时不得覆盖新选择。
  const pullSeqRef = useRef(0);
  const selectingRef = useRef(0);
  // 输入框下面那行：工作空间 / 权限（点开向上弹出）
  const [wsPop, setWsPop] = useState(false);
  const [wsClosing, setWsClosing] = useState(false);
  const [permPop, setPermPop] = useState(false);
  // 权限弹层：portal 到 body，位置按 pill 的实时矩形算（和 teamPop 同一套做法）
  const [permPos, setPermPos] = useState({ left: 0, bottom: 0 });
  const permBtnRef = useRef(null);
  // 输入框里的团队按钮 + 它的弹层（成员 / 模式 / 自检 / 轨迹 / 清空 / 添加团队）
  const [teamPop, setTeamPop] = useState(false);
  const [teamPos, setTeamPos] = useState({ left: 0, bottom: 0 });
  const teamBtnRef = useRef(null);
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
  // 空会话（2026-12-17）：当前团队/单聊一条消息都没有。
  // 这时输入框不再贴在窗口最底 —— 下面是一大片空白，贴着底边看着像掉下去了，
  // 改成抬到聊天列上方，"还没消息"那句提示也跟着搬过去（.composer-lead）。
  const chatEmpty = (() => {
    if (!hasSession || threadLoading) return false;
    const all = thread?.messages || [];
    const msgs = isMulti ? all : all.filter((m) => m.role === "user" || m.author === listSel);
    return !msgs.length;
  })();
  const curMode = (sidebar?.items || []).find((g) => g.id === sidebar?.current)?.mode || "Parallel";
  // 接活中的成员集合：他们的实时输出放到"执行中"卡片，不在聊天区单独占气泡
  const workerNames = useMemo(() => workerSet(thread?.tickets), [thread?.tickets]);
  // 流式正文分两路（2026-11-26）：接活成员 → 成员执行卡；负责人/群聊成员 → 聊天气泡。
  // 以前这里把 worker 整个过滤掉，GLM/Qwen 的正文要等任务结束落库才出现，
  // 看起来就是"静默几十秒"——其实 delta 一直在生成。
  const liveSplit = useMemo(() => splitStreams(thread?.streams, workerNames), [thread?.streams, workerNames]);
  const curName = (sidebar?.items || []).find((g) => g.id === sidebar?.current)?.name;
  const [from, setFrom] = useState(null);
  const [hosted, setHosted] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState("appearance");
  const [designDraft, setDesignDraft] = useState(null);
  const [designRevision, setDesignRevision] = useState(0);
  const [designStudio, setDesignStudio] = useState(null);
  const [designApplied, setDesignApplied] = useState(null);
  const designAppliedActualFiles = useMemo(() => {
    if (!designApplied) return [];
    const since = Date.parse(String(designApplied.at || ""));
    return [...new Set(
      (thread?.steps || [])
        .filter((step) => step?.ok === true)
        .filter((step) =>
          /^(write|edit|str_replace_editor|write_file|edit_file)$/.test(String(step?.name || "")),
        )
        .filter((step) => {
          const raw = step?.ts;
          const at = typeof raw === "number"
            ? raw
            : /^\d{10,}$/.test(String(raw || ""))
              ? Number(raw)
              : Date.parse(String(raw || ""));
          return !Number.isFinite(since) || !Number.isFinite(at) || at >= since;
        })
        .map((step) => String(step?.target || "").trim())
        .filter((file) => /[\\/]/.test(file) || /\.[a-z0-9]{1,5}$/i.test(file)),
    )];
  }, [designApplied, thread?.steps]);
  const [showFiles, setShowFiles] = useState(false);
  const [showTeam, setShowTeam] = useState(false);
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
  // 右侧面板（2026-12-08）：看板 / 文件 / 浏览器共用一张卡，顶部页签切换；
  // null = 收起成右缘窄轨。团队实时不在这里——它已经搬进聊天卡片。
  const [stagePane, setStagePaneRaw] = useState(null);
  // ★ 2026-12-24（用户：「点击这个按钮为什么不能收回呢」）：右侧面板会被"自动弹回"。
  //   成员实时写文件（liveWrite）和写完一步（steps）都会把面板拉回文件视图 ——
  //   于是手动点「收回」后一两秒内它自己又回来，看起来像那枚按钮没用。
  //   现在记一个「用户已收起」标记：显式收起就置上，自动逻辑不再抢镜头；
  //   用户再次显式打开（工具钮 / 启动页卡片 / 文件链接）才解除。
  const paneDismissedRef = useRef(false);
  const setStagePane = useCallback((arg) => {
    if (typeof arg === 'function') {
      // updater 形式：只有自动打开那条路径在用，要不要真的打开由调用方判断
      setStagePaneRaw(arg);
      return;
    }
    paneDismissedRef.current = arg === null;
    setStagePaneRaw(arg);
  }, []);
  // 团队实时卡片（聊天卡右侧那条成员栏）是否展开：右上角工具钮里带横线的方框钮控制
  const [liveOpen, setLiveOpen] = useState(true);
  // 悬浮私聊卡：成员名（空 = 不显示）。点成员卡上的「对话」打开。
  const [dmWith, setDmWith] = useState("");
  // ★ 2026-11-22 内置浏览器（照 DSH 的 sidebar-browser）：把 localhost 的页面开在应用里，
  //   而不是甩给系统浏览器。Electron 下用 <webview>（主进程已开 webviewTag）。
  const [browserUrl, setBrowserUrl] = useState("");
  const openBrowser = useCallback((url) => {
    const u = String(url || "").trim();
    if (!u) return;
    setBrowserUrl(u);
    setStagePane("browser");
  }, []);
  // 聊天卡右上角的工具钮（2026-12-19 又搬回来，就在窗口控制键下方）：点开 = 右侧一整页，
  // 四个功能在页顶做页签（文件 / 浏览器 / 终端 / 任务视图）
  const [lastPaneTool, setLastPaneTool] = useState("files");
  // ★ 2026-12-24（同日，用户：「单纯删除这个页面」）：文件工作区那个「打开」启动页
  //   （搜索框 + 文件/浏览器/终端/任务视图 四张卡片）整块删除 ——
  //   所以聊天卡右上角那颗分栏钮 / 活动栏里的入口都直接落到文件视图，不再有启动页。
  const openPaneFiles = () => {
    setLastPaneTool("files");
    setStagePane("files");
  };
  // ★ 2026-12-24（用户：「这里的收回按钮去掉」）：页签栏里那枚「收回右侧面板」删掉了，
  //   面板的开 / 收统一交给聊天卡右上角这颗分栏钮 —— 开着就收，收了就开。
  //   收回走 setStagePane(null)，同时把 paneDismissedRef 置上，
  //   成员继续写文件也不会把它自动弹回来。
  const togglePaneLauncher = () => {
    if (stagePane) {
      setStagePane(null);
      return;
    }
    openPaneFiles();
  };
  const openPaneTool = (kind) => {
    if (kind === "browser") setBrowserUrl((u) => u || "http://localhost:5173/");
    setLastPaneTool(kind);
    setStagePane(kind);
  };
  // ★ 2026-12-24：页签栏提到面板层（一条栏、四种工具共用，文件页签常驻）。
  //   FileWorkspace 不再自己画栏，改把页签栏要的状态与动作交到这里；
  //   回调用 useCallback 钉住，FileWorkspace 那边才不会反复推送。
  const [filesBar, setFilesBar] = useState(null);
  const onFilesBar = useCallback((snap) => setFilesBar(snap), []);
  // ★ 2026-12-24：面板入口搬去独立原生悬浮窗（electron/rail/）之后：
  //   浮窗点按钮 → 主进程 → at:push{push:"paneRail"} → 这里执行动作。
  //   用 ref 存最新的处理函数：推送订阅是在组件早期建的，闭包里拿不到最新的
  //   filesBar 快照（调试面板 / 外部编辑器两个按钮的状态会变成旧的）。
  const railActionRef = useRef(null);
  useEffect(() => {
    railActionRef.current = (action) => {
      if (action === "files") {
        setStagePane("files");
        return;
      }
      if (action === "browser") {
        openPaneTool("browser");
        return;
      }
      if (action === "terminal") {
        openPaneTool("terminal");
        return;
      }
      if (action === "board") {
        openPaneTool("board");
        return;
      }
      if (action === "debug") {
        if (stagePane !== "files") setStagePane("files");
        filesBar?.onToggleDebug?.();
        return;
      }
      if (action === "editor") {
        if (stagePane !== "files") setStagePane("files");
        filesBar?.onOpenEditor?.();
        return;
      }
      if (action === "close") setStagePane(null);
    };
  });
  // ★ 2026-12-24：把「浮窗现在该显示什么」推给主进程 —— 主进程据此决定浮窗
  //   显不显示（主窗口不在前台就藏起来），再转给浮窗页面。
  const railVisible = !!(hasSession && (thread?.members || []).length);
  useEffect(() => {
    const rail = window.agentTeams?.rail;
    if (!rail?.setState) return;
    rail.setState({
      visible: railVisible,
      active: stagePane || "",
      debugOpen: !!filesBar?.debugOpen,
      canOpenEditor: !!filesBar?.canOpenEditor,
      editorLabel: filesBar?.editorLabel || "",
      editorMsg: filesBar?.editorMsg || "",
      dark: document.body?.hasAttribute?.("data-ds-dark-theme") ? 1 : 0,
    }).catch(() => {});
  }, [railVisible, stagePane, filesBar]);
  // 四个内容「首次用到才挂载，之后常驻」：一开面板就起 shell / 起 webview 不行，
  // 但用过一次之后切走绝不能再卸载 —— 否则终端的 shell 会被后端 kill（server.ts 在
  // 连接关闭时 term.kill()），编辑器与看板的内部状态也会全丢。
  const [paneSeen, setPaneSeen] = useState(() => ({ files: true, browser: false, board: false, terminal: false }));
  useEffect(() => {
    if (!stagePane) return;
    setPaneSeen((prev) => (prev[stagePane] ? prev : { ...prev, [stagePane]: true }));
  }, [stagePane]);
  // ★ 2026-12-24（用户：「改为像你这样」→ 随后要求整块删掉重做）：
  //   面板层那条常驻页签栏连同「＋」下拉菜单已删除，四个页面改由活动栏唤出
  //   （活动栏后来又搬成独立原生悬浮窗，见 electron/rail/）。
  //   Ctrl+T / Ctrl+P 两个快捷键也一并撤掉。
  const [previewStart, setPreviewStart] = useState(null);
  const [previewLogsOpen, setPreviewLogsOpen] = useState(false);
  const startDesignPreview = useCallback(async (questionId, workspacePath = "") => {
    setPreviewStart({ status: "starting", logs: "", url: "", error: "" });
    setPreviewLogsOpen(false);
    try {
      const response = await ask("uiDesignStartPreview", { questionId, workspacePath }, 120000);
      const data = response?.data || null;
      if (!response || response.error || !data) {
        throw new Error(response?.error || "实时预览接口不可用");
      }
      if (data.ok && data.url) {
        setPreviewStart({ status: "ready", logs: data.logs || "", url: data.url, error: "" });
        openBrowser(data.url);
        return;
      }
      if (data.url) openBrowser(data.url);
      setPreviewStart({
        status: "failed",
        logs: data.logs || "",
        url: data.url || "",
        error: String(data.error || "dev server 启动失败"),
      });
    } catch (error) {
      setPreviewStart({
        status: "failed",
        logs: "",
        url: "",
        error: String(error?.message || error || "实时预览启动失败"),
      });
    }
  }, [openBrowser]);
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
      // 只取到 URL 本身为止：中文标点 / 反引号不是地址的一部分
      // （以前 [^\s] 会把"`，就能看到看板页面，并用"整句吞进地址栏）
      const m = raw.match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}(?:[/?#][^\s`"'<>，。；：、！？（）【】《》]*)?/i);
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
  const paneSplitRef = useRef(null);
  const filesPaneRef = useRef(null);
  const beginFilesResize = (e, filesEl) => {
    if (!filesEl) return;
    const split = filesEl.parentElement;
    if (!split) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = filesEl.getBoundingClientRect().width;
    const total = split.getBoundingClientRect().width || 1;
    const move = (ev) => {
      const nextPx = Math.round(Math.min(560, Math.max(120, startW - (ev.clientX - startX))));
      const nextPct = Math.min(62, Math.max(16, (nextPx / total) * 100));
      filesEl.style.flex = `0 0 ${nextPct}%`;
      filesEl.style.width = `${nextPct}%`;
      split.style.setProperty("--tree-pct", `${nextPct}%`);
      split.style.setProperty("--files-w", `${nextPct}%`);
      filesDragRef.current = { x: startX, w: startW, lastPct: nextPct };
    };
    const up = () => {
      const d = filesDragRef.current;
      if (d && typeof d.lastPct === "number") setTreePct(Math.round(d.lastPct));
      filesDragRef.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    filesDragRef.current = { x: startX, w: startW };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  // 拖左边缘改宽度
  const paneDragRef = useRef(null);
  const onPaneResizeDown = (e) => {
    e.preventDefault();
    const el = e.currentTarget.parentElement;   // .stage-pane
    const startW = el ? el.getBoundingClientRect().width : 560;
    paneDragRef.current = { x: e.clientX, w: startW };
    const move = (ev) => {
      const d = paneDragRef.current;
      if (!d) return;
      /* 上限 = 网格宽 − 聊天列最小宽。
         聊天列有 min-width（带成员栏时 680px），面板比这个再宽就会把整块顶出屏幕；
         以前固定按 720 算，拖到头反而横向溢出、聊天被挤没。 */
      const grid = el?.parentElement;                       // .grid
      const main = grid?.querySelector(".stage-main");
      const chatMin = main ? parseFloat(getComputedStyle(main).minWidth) || 360 : 360;
      const gridW = grid ? grid.getBoundingClientRect().width : 0;
      // 硬上限 900（跟 CSS 的 max-width 对齐；实际还会被 55vw 那条再收一道）
      const maxW = Math.max(320, Math.min(900, Math.round(gridW - chatMin - 4)));
      const next = Math.round(Math.min(maxW, Math.max(320, d.w - (ev.clientX - d.x))));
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
  const splitterRef = useRef(null);                  // 分隔条 DOM（用原生事件绑定拖动）
  const [writeError, setWriteError] = useState("");   // 最近一次写文件失败的原因
  const lastLivePathRef = useRef("");                 // 实时写入：上次渲染的文件
  const lastLiveCharsRef = useRef(-1);                // 实时写入：上次渲染的字符数
  const [codeTabs, setCodeTabs] = useState([]);   // 已打开的文件标签
  const [searchOpen, setSearchOpen] = useState(false);   // Search Everywhere 命令面板（Ctrl+Shift+P）

  /**
   * 打开一个文件到代码页签。
   * 以前这段逻辑在四个地方各抄了一份（实时写入 / 打开文件 / 文件工作区 / 文件面板），
   * 改一处漏一处。抽出来给「Search Everywhere」也用同一条路径。
   */
  const openCodeFile = useCallback((f) => {
    setCodeFile(f);
    setCodeTabs((ts) =>
      ts.some((t) => t.path === f.path) ? ts.map((t) => (t.path === f.path ? f : t)) : [...ts, f],
    );
  }, []);

  // Ctrl+Shift+P：全局唤起 Search Everywhere（跟 IDEA 一致，不用鼠标找按钮）
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === "P" || e.key === "p")) {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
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
  // 悬停浮层（2026-12-08）：侧栏只有 ~166px 宽，标题被截断后看不出全名，
  // 悬停时在列表右侧浮一张小卡：完整标题 + 所属工作区/团队 + 时间。
  const [wsTip, setWsTip] = useState(null);
  // 浮层贴着行的右侧出现；靠近右边界 / 下边界时往里收，保证整张卡都在视口里
  // （工作区行的第二行是完整路径，会折行，所以按 140px 高的卡来收）
  const showWsTip = (e, info) => {
    const r = e.currentTarget.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.right + 8, window.innerWidth - 316));
    const top = Math.max(8, Math.min(r.top, window.innerHeight - 140));
    setWsTip({ left, top, ...info });
  };
  const [approvalHistory, setApprovalHistory] = useState([]);
  // 待确认接管输入框时，历史只在有 pending 时拉一次；全部处理完就清空。
  useEffect(() => {
    const n = thread?.approvals?.length || 0;
    if (!n) {
      setApprovalHistory([]);
      return undefined;
    }
    let alive = true;
    ask("approvals").then((r) => {
      if (alive) setApprovalHistory(r?.data?.history || []);
    });
    return () => { alive = false; };
  }, [thread?.approvals?.length]);
  // 2026-11-24：DSH plan mode 的计划评审（pending_questions.kind = 'plan-review'）。
  // 规划轮在 exit_plan_mode 里等这个回答；答完当轮就继续（批准 → 直接派活）。
  const [planReviewQuestion, setPlanReviewQuestion] = useState(null);
  const [planReviewSending, setPlanReviewSending] = useState(false);
  const [designQuestion, setDesignQuestion] = useState(null);
  const [designSending, setDesignSending] = useState(false);
  // 已在本端点过「批准/继续规划」的问题 id：轮询和 WS 的旧快照可能晚到，
  // 不能再把同一张卡塞回来（否则会停在卡上等下一帧，看起来像"批准后卡住"）。
  const answeredPlanIds = useRef(new Set());
  const answeredDesignIds = useRef(new Set());
  const designSendingRef = useRef(false);
  // 时间线里的「提问」行：待回答 + 已回答都要（DSH 的 QuestionRow 摘要会写 1/1 已回答）。
  // 推送仍以 planReviewQuestion / live 为主，这里只是按需补全历史，不参与审批逻辑。
  const [chatQuestions, setChatQuestions] = useState([]);
  const [runPanelOpen, setRunPanelOpen] = useState(false);
  // 会话轨迹：2026-12-08 从「工作流程 → 轨迹」页签搬进聊天区抽屉
  const [traceOpen, setTraceOpen] = useState(false);
  useEffect(() => {
    if (!traceOpen) return undefined;
    const onKey = (event) => {
      if (event.key === "Escape") setTraceOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [traceOpen]);
  // 团队实时（2026-12-08）：并进聊天卡片右侧，固定宽度；私聊按成员卡上的「对话」悬浮打开
  const [focusTask, setFocusTask] = useState("");
  const [ralphObjective, setRalphObjective] = useState("");
  const [ralphRounds, setRalphRounds] = useState(8);
  const [ralphAgent, setRalphAgent] = useState("");
  const wsSeq = useRef(1);
  const [openWs, setOpenWs] = useState(null); // 当前展开的工作区卡片 id
  const autoWorkspaceKey = useRef(""); // 最近一次自动展开的“工作区 + 当前会话”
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

  // 计划评审：推送是主路径（approvals 一落库就走 /events 推 question），
  // 这里只做断线/丢帧兜底轮询。以前 1.2 秒轮询是唯一路径，卡就会出现得慢半拍。
  useEffect(() => {
    let alive = true;
    const gid = sidebar?.current || "";
    answeredPlanIds.current = new Set();
    answeredDesignIds.current = new Set();
    if (!gid) {
      setPlanReviewQuestion(null);
      setDesignQuestion(null);
      return undefined;
    }
    const tick = async () => {
      try {
        const r = await ask("questionList", { groupId: gid, status: "pending" });
        if (!alive) return;
        const items = Array.isArray(r?.data?.items) ? r.data.items : [];
        const hit =
          items.find(
            (q) =>
              String(q.kind || "") === "plan-review" &&
              !answeredPlanIds.current.has(String(q.id || "")),
          ) || null;
        const designHit =
          items.find(
            (q) =>
              String(q.kind || "") === "ui-design" &&
              !answeredDesignIds.current.has(String(q.id || "")),
          ) || null;
        // 同一张卡不要每 5s 换一个新对象，否则整块 Markdown 会白重渲染
        setPlanReviewQuestion((prev) => (prev?.id === hit?.id ? prev : hit));
        setDesignQuestion((prev) => (prev?.id === designHit?.id ? prev : designHit));
      } catch {
        /* 轮询失败忽略，下一拍再试 */
      }
    };
    void tick();
    const timer = setInterval(tick, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [sidebar?.current]);

  // UI 设计预检由后端在“任务已拆分、首个前端任务即将执行”时创建。
  // detail 是这一轮真实任务图；项目包信息再从当前工作区读取，二者合成提案上下文。
  useEffect(() => {
    if (!designQuestion?.id) {
      setDesignDraft(null);
      return undefined;
    }
    let alive = true;
    let payload = null;
    try {
      payload = JSON.parse(String(designQuestion.detail || "{}"));
    } catch {
      payload = null;
    }
    const tasks = Array.isArray(payload?.frontendTasks) ? payload.frontendTasks : [];
    const prompt = [
      String(payload?.goal || designQuestion.question || "前端任务"),
      ...tasks.map((task) => `- ${task.title}${task.deliverable?.length ? `：${task.deliverable.join("、")}` : ""}`),
    ].join("\n");
    setDesignSending(false);
    loadProjectDesignContext(thread?.workDir || payload?.workspacePath || "", payload?.projectName || thread?.group || "")
      .then((project) => {
        if (!alive) return;
        setDesignDraft({
          questionId: designQuestion.id,
          text: prompt,
          model: null,
          opts: {},
          planContext: payload,
          projectContext: {
            ...project,
            projectName: payload?.projectName || project.projectName,
            contextLine: `${project.contextLine || project.summary || "当前项目"}${tasks.length ? ` · ${tasks.length} 个已分派前端任务` : ""}`,
            featureNames: Array.isArray(payload?.featureNames) ? payload.featureNames : [],
            featureRows: tasks.map((task) => ({
              title: task.title,
              owner: task.owner,
              status: task.role || "开发",
            })),
            tasks: Array.isArray(payload?.tasks) ? payload.tasks : [],
            frontendTasks: Array.isArray(payload?.frontendTasks) ? payload.frontendTasks : tasks,
          },
        });
      });
    return () => {
      alive = false;
    };
  }, [designQuestion?.id, designQuestion?.detail, thread?.workDir, thread?.group]);

  // 时间线提问行：pending + answered 两份，同一个 5s 兜底轮询。
  // 只用于展示（谁问的、答了什么），不参与审批；planReviewQuestion 仍是唯一审批入口。
  useEffect(() => {
    let alive = true;
    const gid = sidebar?.current || "";
    if (!gid) {
      setChatQuestions([]);
      return undefined;
    }
    const tick = async () => {
      try {
        const [pending, answered] = await Promise.all([
          ask("questionList", { groupId: gid, status: "pending" }),
          ask("questionList", { groupId: gid, status: "answered" }),
        ]);
        if (!alive) return;
        const rows = [...(answered?.data?.items || []), ...(pending?.data?.items || [])].slice(-40);
        setChatQuestions((prev) => (JSON.stringify(prev) === JSON.stringify(rows) ? prev : rows));
      } catch {
        /* 下一拍再试 */
      }
    };
    void tick();
    const timer = setInterval(tick, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [sidebar?.current, thread?.busy, planReviewQuestion?.id]);

  const answerPlanReview = useCallback(
    async (answer) => {
      const q = planReviewQuestion;
      if (!q || planReviewSending) return;
      const id = String(q.id);
      // 先乐观收起卡片：批准后立刻进入「正在派活」，不等 RPC/下一帧。
      // 失败再把卡放回来（后端可能已拒绝/超时，用户需要重试）。
      answeredPlanIds.current.add(id);
      setPlanReviewQuestion(null);
      setPlanReviewSending(true);
      try {
        await ask("questionAnswer", { questionId: q.id, answer, by: "负责人" });
      } catch {
        answeredPlanIds.current.delete(id);
        setPlanReviewQuestion(q);
      } finally {
        setPlanReviewSending(false);
      }
    },
    [planReviewQuestion, planReviewSending]
  );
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

  const pull = useCallback(async () => {
    const seq = ++pullSeqRef.current;
    const [c, t, g, a, ss, au] = await Promise.all([
      ask("cards"),
      ask("thread"),
      ask("groups"),
      ask("agents"),
      ask("sessions"),
      ask("autoState"),
    ]);
    if (seq !== pullSeqRef.current || selectingRef.current > 0) return;
    if (c?.data) setCards(c.data);
    if (t?.data) setThread(t.data);
    if (g?.data) setSidebar(g.data);
    if (a?.data) setAgentList(a.data);
    if (ss?.data?.items) setSessions(ss.data.items);
    if (au?.data) setAuto(au.data);
  }, []);

  const answerUiDesign = useCallback(
    async (answer) => {
      const q = designQuestion;
      if (!q || designSendingRef.current) {
        return { ok: false, error: "当前设计问题正在提交或已失效，请稍候。" };
      }
      const id = String(q.id);
      designSendingRef.current = true;
      answeredDesignIds.current.add(id);
      setDesignSending(true);
      setDesignQuestion(null);
      setDesignDraft(null);
      let ok = false;
      let error = "";
      let data = null;
      try {
        const response = await ask("questionAnswer", { questionId: q.id, answer, by: "用户" });
        data = response?.data || null;
        if (!response || response.error || data?.ok === false) {
          throw new Error(String(response?.error || data?.error || "设计规格提交失败"));
        }
        ok = true;
      } catch (e) {
        error = String(e?.message || e || "设计规格提交失败");
        answeredDesignIds.current.delete(id);
        setDesignQuestion(q);
      } finally {
        designSendingRef.current = false;
        setDesignSending(false);
        setTimeout(pull, 250);
      }
      return { ok, error, data, resumeStatus: data?.resumeStatus || "" };
    },
    [designQuestion, pull]
  );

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
  // 2026-11-26：多订阅一条 live 流 —— 150ms 的运行时增量（流式正文 / 推理 / 后台输出），
  // 不再等 1.2 秒的整份 thread；worker 的正文因此能"边生成边显示"。
  useEffect(() => {
    const gid = sidebar?.current;
    if (!gid) return;
    const conn = connectEvents(gid, {
      streams: ["thread", "steps", "live"],
      onThread: (value) => {
        if (!value) return;
        setThread(value);
        // 刷新/重连后：thread 快照里带着待审批的计划问题，第一帧就上卡（不等兜底轮询）
        if ("pendingPlanQuestion" in value) {
          const q = value.pendingPlanQuestion || null;
          const qid = q?.id ? String(q.id) : "";
          // 晚到的旧快照里可能还带着刚批准的那张卡，别把它塞回来
          if (!qid || !answeredPlanIds.current.has(qid)) {
            setPlanReviewQuestion((prev) => (prev?.id === q?.id ? prev : q));
          }
        }
      },
      // ★ 2026-12-19：步骤流**合并**而不是整体替换。
      //   steps 流只带最近 60 条运行时步骤，以前直接替换掉整份 steps，
      //   面板的进度清单会在两次 thread 快照之间突然少掉老任务（再过 1.2 秒又回来）——
      //   看着就是"进度条自己跳了一下"。按稳定 key 合并后，历史步骤不会被冲掉。
      onSteps: (value) =>
        setThread((t) =>
          t ? { ...t, steps: mergeLiveSteps(t.steps, value.steps), busy: Boolean(value.busy) } : t,
        ),
      // live 现在是事件驱动的增量（补丁）或全量快照（full:true）；
      // 计划审批问题也走这条流推送（DSH 的 user-questions 是 transport 请求，不是轮询）。
      onLive: (value) => {
        const q = liveQuestion(value);
        if (q.present && q.question) {
          const kind = String(q.question?.kind || "");
          if (kind === "plan-review") {
            const hit = q.question;
            const hid = hit?.id ? String(hit.id) : "";
            if (!hid || !answeredPlanIds.current.has(hid)) {
              setPlanReviewQuestion((prev) => (prev?.id === hit?.id ? prev : hit));
            }
          } else if (kind === "ui-design") {
            const hit = q.question;
            const hid = hit?.id ? String(hit.id) : "";
            if (!hid || !answeredDesignIds.current.has(hid)) {
              setDesignQuestion((prev) => (prev?.id === hit?.id ? prev : hit));
            }
          }
        } else {
          setPlanReviewQuestion(null);
          setDesignQuestion(null);
        }
        setThread((t) => (t ? applyLive(t, value) : t));
      },
    });
    return () => conn.close();
  }, [sidebar?.current]);

  const selectGroup = useCallback(
    async (gid) => {
      // 2026-11-24：先乐观切 current，别让界面在 ask/pull 往返期间
      // 退回到“点左侧任意群聊”的空状态（用户看到会闪几秒）。
      selectingRef.current += 1;
      pullSeqRef.current += 1; // 作废已经发出的旧轮询响应
      setSidebar((s) => (s ? { ...s, current: gid } : s));
      try {
        await ask("select", { groupId: gid });
      } finally {
        selectingRef.current = Math.max(0, selectingRef.current - 1);
        await pull();
        // pull 拿回的是后端 current；如果后端这次没落库，别把用户刚点的项
        // 又冲回空状态 —— 只要这条会话还在列表里，就保持本地选中。
        setSidebar((s) =>
          s && (s.items || []).some((g) => g.id === gid) ? { ...s, current: gid } : s
        );
      }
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
  const [openingName, setOpeningName] = useState("");
  const openDirect = useCallback(
    async (agent) => {
      setOpeningName(agent.name);
      suppressAutoPickRef.current = Date.now() + 4000;
      try {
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
      } finally {
        setOpeningName("");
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
      // ★ 2026-12-24：独立悬浮窗（electron/rail/）点按钮，主进程转发过来的动作
      if (msg.push === "paneRail" && msg.data?.action) railActionRef.current?.(msg.data.action);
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
    // ★ 2026-12-24：自动弹出前先问一句「用户是不是刚把它收起来了」——
    //   收起来了就别再抢镜头；已经开着别的工具（看板 / 浏览器）也别把它踢走。
    setStagePane((prev) => (prev ? prev : (paneDismissedRef.current ? null : "files")));
  }, [thread?.liveWrite]);

  // 分隔条拖动：在 document 上做事件委托（不依赖 ref 时机），拖动时直接改 DOM 宽度
  useEffect(() => {
    let drag = null;
    const onDown = (e) => {
      const handle = e.target.closest && e.target.closest(".pane-splitter");
      if (!handle) return;
      // 分隔条现在渲染在 .pane-files 内部（贴文件树左边缘），
      // 所以 parent 是文件树本身，不是 .pane-split；要找它外面的分栏容器算总宽度。
      const files = handle.closest(".pane-files") || handle.parentElement?.querySelector(".pane-files");
      const split = files?.parentElement || handle.parentElement;
      if (!split) return;
      const total = split.getBoundingClientRect().width || 1;
      const code = split.querySelector(".pane-code");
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

  // 2026-11-24：分隔线不再用百分比猜位置。
  // 文件树可能被 min-width / flex 撑得和 --tree-pct 不一致，
  // 这里直接量文件树的真实左边缘，把线钉在它左侧 4px。
  useLayoutEffect(() => {
    const syncSplitter = () => {
      const pane = paneSplitRef.current;
      const files = filesPaneRef.current;
      const splitter = splitterRef.current;
      if (!pane || !files || !splitter) return;
      const paneRect = pane.getBoundingClientRect();
      const filesRect = files.getBoundingClientRect();
      const left = Math.round(filesRect.left - paneRect.left - 16);
      splitter.style.setProperty("left", `${Math.max(0, left)}px`, "important");
      splitter.style.setProperty("right", "auto", "important");
    };
    const raf = requestAnimationFrame(syncSplitter);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncSplitter) : null;
    if (ro && paneSplitRef.current) ro.observe(paneSplitRef.current);
    window.addEventListener("resize", syncSplitter);
    return () => {
      cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
      window.removeEventListener("resize", syncSplitter);
    };
  }, [stagePane, codeOpen, filesRev, filesOpen]);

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
            // ★ 2026-12-24：用户手动点过「收回」就别再自动弹回来（paneDismissedRef）。
            setStagePane((prev) => (prev ? prev : (paneDismissedRef.current ? null : "files")));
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
    // ★ 对方正忙：后端返回 {ok:true, busy:true} —— 消息**没**送出去。
    //   以前这里只看 ok，消息凭空消失，用户完全不知道发生了什么。
    if (r?.data?.busy) {
      return { ok: false, busy: true, note: "对方正忙，这条没送出去 —— 等这轮跑完再发，或者用插话给他捎个话。" };
    }
    if (!r?.data?.ok) return { ok: false };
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
    return { ok: true };
  };

  /**
   * ★ 插话（2026-12-24）：成员正忙着的时候，把用户临时想到的点子投给他。
   *
   * 什么时候生效由后端按"这个成员正在跑什么通道"决定，这里只负责送达，
   * 并把后端回的「到底什么时候生效」原样说出来 —— 不美化、不假装已经插上了。
   */
  const steer = useCallback(async (target, text, mode = "steer") => {
    const gid = listSel || sidebar?.current || "";
    if (!gid) return { ok: false, note: "还没有选中会话" };
    const r = await ask("steer", { groupId: gid, target, text, mode });
    const d = r?.data;
    if (!d || d.ok === false) {
      return { ok: false, note: String(d?.note || r?.error || "插话没送出去") };
    }
    void pull();
    return { ok: true, effect: String(d.effect || ""), note: String(d.note || "") };
  }, [listSel, sidebar?.current, pull]);

  // 正在跑的成员（插话要指名收件人；只有一个人在跑时可以直接给他）
  const runningMembers = useMemo(() => runningMemberNames(thread), [thread]);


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
    // 正在切换 AI/群聊时不要做页签匹配清理：
    // 旧 current 还是上一个会话，这里若清掉 thread/current，会闪回空页，
    // 还会发 select("") 把后端刚选中的会话又清空。
    if (openingName) return;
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
  }, [sidePage, sidebar, thread?.gid, listSel, openingName]);

  // 团队离线（工作区被删）：右栏不该继续挂着旧看板/旧文件。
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
  const currentGroup = allGroups.find((g) => g.id === sidebar?.current) || null;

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
  const filesRoot = workspaceFileRoot(
    currentGroup,
    workspaces[0]?.path || "",
    thread?.workDir || "",
  );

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
  // 当前聊天所属的工作区默认展开；手动收起后保持收起，只有切换工作区、
  // 切换会话或重新进入“工作区”页时才自动展开，轮询刷新不会反复抢回用户操作。
  useEffect(() => {
    if (sideView !== "ws" || !curWs?.id) {
      autoWorkspaceKey.current = "";
      return;
    }
    const key = `${curWs.id}|${sidebar?.current || ""}`;
    if (autoWorkspaceKey.current === key) return;
    autoWorkspaceKey.current = key;
    setOpenWs(curWs.id);
  }, [sideView, curWs?.id, sidebar?.current]);
  const wsTeams = useMemo(
    () =>
      workChats.filter(
        (g) => curWs && String(g.ws || "").toLowerCase() === String(curWs.path || "").toLowerCase(),
      ),
    [workChats, curWs],
  );
  // 只有"有成员"的团队才算数：0 人的空壳不显示，也不计数
  const wsLiveTeams = useMemo(() => wsTeams.filter((g) => (g.members || 0) > 0), [wsTeams]);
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

  // 团队弹层：点空白 / Esc 收起；换团队时也收（位置是按旧按钮算的）
  useEffect(() => {
    setTeamPop(false);
  }, [sidebar?.current]);
  useEffect(() => {
    if (!teamPop) return;
    const onDown = (e) => {
      if (!e.target.closest || (!e.target.closest(".team-pop") && !e.target.closest(".team-bar-lead"))) setTeamPop(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setTeamPop(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [teamPop]);
  // 工会话归属：后端 groups 数据带 ws（WorkspacePath）时按路径匹配工作区卡片；
  // 匹配不上（含「默认工作区」这种无路径卡）就全部归第一个工作区
  // 只按真实路径归属；路径不在任何卡片里就返回 null（不再一股脑塞进第一张卡）
  const wsIdOf = (g) => {
    const p = String(g.ws || "").trim().toLowerCase();
    if (!p) return null;
    const hit = workspaces.find((w) => String(w.path || "").toLowerCase() === p);
    return hit ? hit.id : null;
  };
  const groupChats = allGroups.filter((g) => g.kind !== "work" && g.kind !== "direct");


  // 删除 AI：单聊行的名字就是 AI 名，先查 agents 拿到真实 id 再删

  // 运行面板：只有模态入口（自动弹层里的「运行面板」按钮）；
  // 2026-12-08 删掉了「工作流程 → 运行」内嵌页签 —— 它只是同一个面板的第二个入口。
  const renderRunPanel = (onClose = () => setRunPanelOpen(false)) => (
    <RunPanel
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
      messages={thread?.messages}
      steps={thread?.steps}
      tickets={thread?.tickets}
      busy={thread?.busy}
      liveStreams={liveSplit.workers}
      workerTerminal={thread?.workers}
      activity={thread?.activity}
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

  // 2026-11-23：去掉 GenBackdrop 动态背景（用户反馈背景会慢慢发绿/发灰）。
  // 它每帧在 canvas 上叠加低透明度墨迹，长时间运行会让整块底色的观感漂移；
  // 现在统一用 --bg 纯色底，稳定、也更省 CPU。
  return (
    <div className="app" onMouseDown={onChromeMouseDown} onDoubleClick={onChromeDoubleClick}>
      {!sidebar ? (
        <div className="app-boot" role="status" aria-live="polite">
          <i aria-hidden="true" />
          <b>正在加载工作区…</b>
        </div>
      ) : null}
      {/* 2026-11-23：GenBackdrop 已移除，背景固定用 --bg 纯色。 */}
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
      {/* 全局待处理中心（2026-11-27，照 CrewVela InterventionCenter）：
          跨团队聚合审批/提问/待合并，右下角常驻；点击跳回原团队处理。 */}
      <InterventionCenter onOpenTeam={selectGroup} />
      {runPanelOpen ? renderRunPanel() : null}
      {/* 会话轨迹抽屉（2026-12-08）：原来是「工作流程 → 轨迹」页签，现在从聊天头部打开 */}
      {traceOpen
        ? createPortal(
            <div
              className="trace-mask"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setTraceOpen(false);
              }}
            >
              <aside className="trace-drawer flow-full" role="dialog" aria-label="会话轨迹">
                <div className="trace-drawer-head">
                  <b>会话轨迹</b>
                  <span className="trace-drawer-hint">模型实际收到与产出的内容 · 搜索 / 回放 / 导出</span>
                  <button className="trace-drawer-x" onClick={() => setTraceOpen(false)} aria-label="关闭轨迹">
                    ✕
                  </button>
                </div>
                <div className="trace-drawer-scroll">
                  <TrajectoryTab gid={thread?.gid} workspace={thread?.workDir} />
                </div>
              </aside>
            </div>,
            document.body,
          )
        : null}
      {/* 窗口标题栏：不再用悬浮胶囊；整条顶栏就是无边框窗口的拖动区 */}
      <div className="float-ctrl">
        <button
          className="win-side"
          onClick={() => setSideOpen((v) => !v)}
          title={sideOpen ? "收起侧边栏" : "展开侧边栏"}
          aria-label={sideOpen ? "收起侧边栏" : "展开侧边栏"}
          aria-expanded={sideOpen}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.7" />
            <line x1="9.5" y1="4" x2="9.5" y2="20" stroke="currentColor" strokeWidth="1.7" />
            <polyline
              points={sideOpen ? "16 9.5 13 12 16 14.5" : "13 9.5 16 12 13 14.5"}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        {/* 应用图标（2026-12-25）：跟 electron/icon 里那枚同一套形 —— 三根信号柱。
            窗口图标是「白牌 + 三柱」（任务栏上白牌才立得住），标题栏底色本来就是浅的，
            就只画柱子，墨色随主题走（currentColor）。 */}
        <span className="win-mark" aria-hidden="true">
          <svg viewBox="0 0 1024 1024" width="14" height="14" focusable="false">
            <rect x="266" y="520" width="132" height="300" rx="66" fill="currentColor" opacity="0.45" />
            <rect x="446" y="360" width="132" height="460" rx="66" fill="currentColor" opacity="0.72" />
            <rect x="626" y="200" width="132" height="620" rx="66" fill="currentColor" />
          </svg>
        </span>
        <span className="win-title">Agent Teams</span>
        {/* 2026-11-26：标题栏只留「团队」（纯文字，不要胶囊按钮）；
            文件入口已经并进右侧常驻栏的「文件」页签。 */}
        <div className="bar-menu">
          <div className="fc-row open">
            <div className="fc-clip">
              <div className="fc-in">
                <button className="win-text" onClick={() => setShowTeam(true)} title="团队设置">
                  团队
                </button>
              </div>
            </div>
          </div>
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
              {/* 2026-11-26：这里的「收起侧边栏」按钮去掉（用户要求）；
                  收起入口保留在标题栏左侧的 .win-side，不需要两处重复。 */}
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
                    onClick={async () => {
                      setNewPop(false);
                      await addWorkspace();
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                      <path d="M2.5 4.2h4l1.2 1.4h5.8v6.9H2.5z" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
                      <path d="M8 8v3M6.5 9.5h3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
                    </svg>
                    新建工作区
                  </button>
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
                  onClick={() => { setOpeningName(a.name); switchTab("ai"); openDirect(a); }}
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
                  onClick={async () => {
                    setOpeningName(g.name);
                    switchTab("chat");
                    setChatSel(true);
                    try {
                      await openChat(g.id);
                    } finally {
                      setOpeningName("");
                    }
                  }}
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
                const open = openWs === w.id;
                const on = curWs?.id === w.id;
                const activate = async () => {
                  // 点工作区就是进入工作区（2026-12-08）：优先同名主团队，
                  // 没有同名的就进第一个有成员的团队 —— 不再"点一下只展开"。
                  const target = sameName || liveTeams[0] || null;
                  if (target) {
                    await enterTeam(target.id);
                    autoWorkspaceKey.current = `${w.id}|${target.id}`;
                    setOpenWs(w.id);
                    return;
                  }
                  // 一个团队都没有：没有可进的东西，只能展开/收起
                  setOpenWs(open ? null : w.id);
                };
                // 侧栏不再列团队（2026-12-08）：工作区展开后只有它自己的会话，
                // 团队在输入框上方的小按钮里管。
                const sessionBlock = (
                  <>
                    {sessions.map((s) => (
                      <button
                        key={s.id}
                        className={"ws-session-row" + (s.current ? " on" : "")}
                        onClick={async () => {
                          if (s.current) return;
                          await ask("selectSession", { sessionId: s.id });
                          await pull();
                        }}
                        onMouseEnter={(e) =>
                          showWsTip(e, {
                            title: s.title || "初始会话",
                            sub: w.name,
                            time: relTime(s.updatedAt || s.createdAt),
                          })
                        }
                        onMouseLeave={() => setWsTip(null)}
                      >
                        <i className="ws-session-dot" aria-hidden="true" />
                        <span>{s.title || "初始会话"}</span>
                        <em>{relTime(s.updatedAt || s.createdAt)}</em>
                      </button>
                    ))}
                    {!sessions.length ? (
                      <div className="ws-session-row on">
                        <i className="ws-session-dot" aria-hidden="true" />
                        <span>初始会话</span>
                        <em>当前</em>
                      </div>
                    ) : null}
                    <button className="ws-new-session" onClick={newSessionNow}>
                      <svg className="ws-new-ico" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M8 3.6v8.8M3.6 8h8.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                      </svg>
                      <span>新会话</span>
                    </button>
                  </>
                );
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
                      aria-expanded={open}
                      onMouseEnter={(e) =>
                        showWsTip(e, {
                          title: w.name,
                          sub: w.path || "",
                          time: liveTeams.length ? `${liveTeams.length} 个团队` : "",
                        })
                      }
                      onMouseLeave={() => setWsTip(null)}
                    >
                      <i className="ws-row-mark" aria-hidden="true" />
                      <span className="ws-row-main">
                        <b>{w.name}</b>
                        <span>{w.path || ""}</span>
                      </span>
                      <span className={"ws-row-n" + (liveTeams.length ? "" : " zero")}>
                        {liveTeams.length ? `${liveTeams.length} 团队` : "没团队"}
                      </span>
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
                    <div className="ws-card-kids">
                      <div className="ws-card-clip">
                        <div className="ws-card-inner">
                          <div className="ws-card-sessions">
                            {on ? sessionBlock : null}
                            {!on && !teams.length ? (
                              <div className="ws-row-empty">这个工作区还没有团队</div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
              {!workspaces.length ? (
                <div className="empty" style={{ padding: "10px 0" }}>还没有工作区，点右上角 ＋ 新建</div>
              ) : null}
            </div>
          )}
          {wsTip
            ? createPortal(
                <div className="ws-tip" style={{ left: wsTip.left, top: wsTip.top }} role="tooltip">
                  <span className="ws-tip-title">{wsTip.title}</span>
                  <span className="ws-tip-meta">
                    <svg className="ws-tip-folder" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M1.5 4.5v8a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1H8L6.6 3.9a1 1 0 0 0-.8-.4H2.5a1 1 0 0 0-1 1z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                    </svg>
                    <span className="ws-tip-sub">{wsTip.sub}</span>
                    <em className="ws-tip-time">{wsTip.time}</em>
                  </span>
                </div>,
                document.body,
              )
            : null}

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
              onClick={() => {
                setSettingsSection("appearance");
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

        {/* 自动模式面板：入口在看板的「自动」按钮上，所以要放在应用层，任何模式都能弹 */}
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
        {/* AI 卡片舞台：一张大卡 = 滚动卡墙 + 底部左下角的输入坞 */}
        <main className="stage">
          <div className="grid">
            <div className="stage-main">
            {/* ★ 2026-12-22：工具簇必须直接挂在 .stage-main 上（不能放进 .stage-chat）。
                以前它在 .stage-chat 里、用 position:fixed 钉在窗口右上角 ——
                右侧面板 `.grid > .stage-pane` 的 z-index 是 6，比这排按钮的 5 高，
                面板一展开就整排盖在面板底下（用户反馈「一展开就没了」）。
                挂在聊天区里，面板展开时它跟着聊天区一起往左让，
                和右侧面板在几何上不重叠，结构上就不可能再被盖住。 */}
            {hasSession && (thread?.members || []).length ? (
              <div className="chat-pane-tools">
                <EditorPicker target={filesRoot || ""} />
                {/* 终端（对齐 VS Code 标题栏：>_ 图标） */}
                <button
                  type="button"
                  className="chat-pane-tool"
                  title={stagePane === "terminal" ? "收起终端" : "打开终端"}
                  aria-label="终端"
                  aria-pressed={stagePane === "terminal"}
                  onClick={() => {
                    if (stagePane === "terminal") setStagePane(null);
                    else openPaneTool("terminal");
                  }}
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" />
                    <path d="M7.4 9.6 10 12l-2.6 2.4M12.6 14.4h3.8" />
                  </svg>
                </button>
                {/* 实时卡片（团队实时那条成员栏）收起 / 展开 */}
                <button
                  type="button"
                  className="chat-pane-tool"
                  title={liveOpen ? "收起实时卡片" : "展开实时卡片"}
                  aria-label={liveOpen ? "收起实时卡片" : "展开实时卡片"}
                  aria-pressed={liveOpen}
                  onClick={() => setLiveOpen((v) => !v)}
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                    <rect x="4" y="4" width="16" height="16" rx="3.2" />
                    <path d="M8.2 9.6h7.6M8.2 13.4h4.6" />
                  </svg>
                </button>
                {/* 右侧面板：开着就收回，收了就打开「打开」启动页（文件 / 浏览器 / 终端 / 任务视图） */}
                <button
                  type="button"
                  className="chat-pane-tool"
                  title={stagePane ? "收回右侧面板" : "打开：文件 / 浏览器 / 终端 / 任务视图"}
                  aria-label={stagePane ? "收回右侧面板" : "打开面板启动页"}
                  aria-expanded={!!stagePane}
                  onClick={togglePaneLauncher}
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                    <rect x="4" y="4" width="16" height="16" rx="3.2" />
                    <path d="M14.6 4v16" />
                  </svg>
                </button>
              </div>
            ) : null}
            {/* ★ 2026-12-24（用户：「这个东西不能放到主窗口外吗」→ 改成独立原生悬浮窗）：
                四个页面 + 调试 / 外部编辑器 / 收起面板 那一整块入口卡，已经从主窗口里
                搬出去了 —— 现在是 electron/rail/ 那个独立小窗，钉在主窗口右侧外缘。
                DOM 画不出窗口边界，CSS 负偏移只会被 overflow:hidden 裁掉，所以「出界」
                只能是真窗口：主窗口只负责推状态（当前高亮哪个页面）+ 收动作。 */}
            <div className="stage-chat">
            <div className={"grid-scroll" + (stageMode === "list" ? " as-list" : "")}>
              {!sidebar?.current && (
                <div className="empty" style={{ padding: 40, textAlign: "center" }}>
                  <p style={{ fontSize: 15, marginBottom: 8 }}>
                    {openingName
                      ? `正在打开「${openingName}」…`
                      : sidePage === "home"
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
                    {openingName
                      ? "首次打开需要创建会话，请稍候"
                      : sidePage === "home"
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
                              // 空会话的提示由输入框上方那行 .composer-lead 承担（它跟着输入框一起抬起来），
                              // 这里不再重复画一条 —— 否则同一句话在屏幕上出现两次。
                              if (chatEmpty) return null;
                              return (
                                <p className="hint">
                                  {isMulti
                                    ? "这个团队还没有消息，在下面输入框里说点什么"
                                    : "这个 AI 还没有消息，在下面输入框里说点什么"}
                                </p>
                              );
                            }
                            // 接活成员的实时正文已在 WorkerStreams（成员执行卡）里；
                            // 聊天时间线只放负责人/群聊成员的流式消息。
                            // 该成员已经有落库消息 → 不再显示流式气泡（去重，2026-11-07）
                            // 用"清洗过思考"的文本比较：思考段会让尾巴对不上，导致去重失效
                            const liveChat = (thread?.busy ? liveSplit.chat : [])
                              .filter((x) => {
                                const all = thread?.messages || [];
                                const last = [...all].reverse().find((m) => m.role !== "user" && m.author === x.nm);
                                if (!last) return true;
                                const tail = cleanThink(x.txt);
                                const saved = cleanThink(last.text);
                                if (!tail || !saved) return true;
                                return !(saved.includes(tail.slice(-40)) || tail.includes(saved.slice(-40)));
                              })
                              .map((x) => ({ name: x.nm, text: x.txt }));
                            return (
                              <ChatTimeline
                                thread={thread}
                                questions={chatQuestions}
                                members={thread?.members || []}
                                liveStreams={liveChat}
                                // 接活成员的实时正文：多 agent 轮次写进任务单的任务行（不再单独占一张执行卡）
                                workerStreams={liveSplit.workers}
                                filterAuthor={isMulti ? "" : listSel}
                                showTags={sidePage === "home"}
                                onOpenLink={openBrowser}
                                tailSlot={<WorkerStreams items={liveSplit.workers} closed={thread?.workers} members={thread?.members || []} />}
                              />
                            );
                          })()}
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
              className={"composer-wrap" + (chatEmpty ? " composer-empty" : "")}
              ref={composerRef}
              style={hasSession ? undefined : { display: "none" }}
            >
              {/* 活动流 + 执行中/工单：浮在输入框上边，聊天文字从下面穿过去 */}
              <div className="chat-overlay">
                {thread?.activity && thread.activity.length ? (
                  <ActivityStrip items={thread.activity} busy={!!thread?.busy} />
                ) : null}

              </div>

              {/* 空会话：提示搬到输入框正上方，跟着输入框一起抬到聊天列上方（2026-12-17） */}
              {chatEmpty ? (
                <div className="composer-lead">
                  {isMulti
                    ? "这个团队还没有消息，在下面输入框里说点什么"
                    : "这个 AI 还没有消息，在下面输入框里说点什么"}
                </div>
              ) : null}

              {/* 团队栏搬进输入框了（2026-12-22）：原来是「输入框正上方单独一行」，
                  用户反馈成员跑到框上面去了。现在整块塞进 .dock-box 的下排，
                  见 <Composer teamBar={...}>。 */}
              <Composer
                teamBar={
                  /* 团队栏（2026-12-22 搬进输入框）：团队名 + 头像胶囊 + ＋ 图标钮。
                     原来是框外单独一行（2026-12-21 改成那样），用户反馈「成员跑到输入框上面了」，
                     现在整块交给 .dock-box，跟权限胶囊、发送键排在下排。
                     名字 + 头像胶囊点开还是同一个团队弹层；＋ 单独做「添加团队」。 */
                  isMulti ? (
                    <div className="team-bar">
                      <button
                        ref={teamBtnRef}
                        className={"team-bar-lead" + (teamPop ? " on" : "")}
                        onClick={() => {
                          setWsPop(false);
                          setPermPop(false);
                          if (teamPop) { setTeamPop(false); return; }
                          const r = teamBtnRef.current?.getBoundingClientRect();
                          if (r) setTeamPos({ left: r.left, bottom: window.innerHeight - r.top + 8 });
                          setTeamPop(true);
                        }}
                        title="团队 · 成员 · 模式"
                        aria-expanded={teamPop}
                      >
                        <span className="team-bar-name">
                          {curName || (curKind === "work" ? "团队" : "群聊")}
                        </span>
                        <span className="team-bar-avas">
                          {(thread?.members || []).slice(0, 3).map((m, i) => (
                            <span className="team-bar-ava" key={(m.name || "") + i}>
                              <Avatar name={m.name} src={m.avatar} />
                            </span>
                          ))}
                          {(thread?.members || []).length > 3 ? (
                            <span className="team-bar-more">+{(thread?.members || []).length - 3}</span>
                          ) : null}
                        </span>
                      </button>
                      <button
                        className="team-bar-add"
                        title={curWs ? `给工作区「${curWs.name}」添加团队` : "打开团队面板"}
                        aria-label="添加团队"
                        onClick={() => {
                          setTeamPop(false);
                          // 复用现有入口：有工作区就走「加入已有团队」，没有就开团队面板
                          if (curWs) pickGroup(curWs);
                          else setShowTeam(true);
                        }}
                      >
                        <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
                          <path d="M8 3.4v9.2M3.4 8h9.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                        </svg>
                      </button>
                    </div>
                  ) : null
                }
                planTakeover={
                  designDraft ? (
                    <DesignProposalCard
                      key={designRevision}
                      initialPrompt={designDraft.text}
                      projectContext={designDraft.projectContext}
                      questionId={designDraft.questionId}
                      busy={designSending}
                      onCancel={() =>
                        void answerUiDesign(JSON.stringify({
                          type: "ui-design",
                          choice: "keep-existing",
                        }))
                      }
                      onKeepExisting={async (designBrief) => {
                        const result = await answerUiDesign(JSON.stringify({
                          type: "ui-design",
                          choice: "keep-existing",
                          brief: designBrief,
                        }));
                        if (result.ok) {
                          setStagePane("files");
                          setDesignApplied({
                            title: "沿用现有视觉",
                            pages: designBrief?.pages?.length || 0,
                            components: designBrief?.reusableComponents?.length || 0,
                            files: [...new Set(
                              (designBrief?.pages || []).flatMap((page) => page.files || [])
                                .concat((designBrief?.frontendTasks || []).flatMap((task) => task.deliverable || [])),
                            )],
                            resumeStatus: result.resumeStatus,
                            actualFiles: [],
                            at: new Date().toISOString(),
                          });
                          void startDesignPreview(designDraft?.questionId || "", thread?.workDir || "");
                        }
                        return result;
                      }}
                      onConfirm={async (design, selectedPrompt, implementationPrompt) => {
                        const result = await answerUiDesign(JSON.stringify({
                          type: "ui-design",
                          choice: "selected",
                          design,
                          prompt: selectedPrompt,
                          implementationPrompt,
                        }));
                        if (result.ok) {
                          setStagePane("files");
                          const files = [...new Set(
                            (design?.pages || []).flatMap((page) => page.files || [])
                              .concat(design?.impact?.files || [])
                              .concat((design?.brief?.frontendTasks || []).flatMap((task) => task.deliverable || [])),
                          )];
                          setDesignApplied({
                            title: design?.selectedDirection?.name || design?.name || "已选方案",
                            pages: design?.pages?.length || 0,
                            components: design?.components?.length || 0,
                            files,
                            resumeStatus: result.resumeStatus,
                            actualFiles: [],
                            at: new Date().toISOString(),
                          });
                          void startDesignPreview(designDraft?.questionId || "", thread?.workDir || "");
                        }
                        return result;
                      }}
                      onOpenStudio={(design, prompt, designBrief) => {
                        setDesignStudio({
                          design,
                          prompt,
                          brief: designBrief,
                          draft: designDraft,
                          questionId: designDraft.questionId,
                          projectContext: designDraft.projectContext,
                        });
                        setDesignDraft(null);
                      }}
                      onManageLibraries={() => {
                        setSettingsSection("ui");
                        setShowSettings(true);
                      }}
                    />
                  ) : null
                }
                busy={!!thread?.busy}
                onSend={send}
                onStop={stopAll}
                onSteer={steer}
                runningMembers={runningMembers}
                members={thread?.members || []}
                extraBtn={
                  // 单聊没有团队按钮，但「新会话」不能跟着头部一起没了
                  !isMulti && listSel ? (
                    <>
                      <button
                        className="thread-clear thread-new"
                        title="开新会话：保留聊天记录，只重置这个 AI 的上下文"
                        onClick={newSessionNow}
                      >
                        新会话
                      </button>
                      {newSessNote ? <span className="thread-note">{newSessNote}</span> : null}
                    </>
                  ) : null
                }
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
                  // 聊天页签（AI / 群聊）固定只读：不给一个"能点但改了不生效"的权限弹层
                  sidePage === "home" ? (
                    <button
                      ref={permBtnRef}
                      className={"perm-pill" + (perm === "danger-full-access" ? " full" : "") + (permPop ? " on" : "")}
                      onClick={() => {
                        setWsPop(false);
                        setWsClosing(false);
                        if (permPop) { setPermPop(false); return; }
                        const r = permBtnRef.current?.getBoundingClientRect();
                        if (r) {
                          // 直接叠在 pill 正上方（参考 Qoder）：底边留 8px，左缘略比 pill 靠左
                          setPermPos({ left: r.left - 6, bottom: window.innerHeight - r.top + 8 });
                        }
                        setPermPop(true);
                      }}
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
                  ) : (
                    <span className="perm-pill" title="聊天页签固定只读：要写文件请切到工作区">
                      <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                        <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
                        <path d="M8 4.6v4.2M8 11.2v.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                      <span>{PERM_LABEL["read-only"]}</span>
                    </span>
                  )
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
                mailboxBtn={<MailboxView />}
              />

              {teamPop
                ? createPortal(
                    <div
                      className="team-pop"
                      style={{ position: "fixed", left: teamPos.left, bottom: teamPos.bottom }}
                      role="dialog"
                      aria-label="团队"
                    >
                      <div className="team-pop-head">
                        <b>{curName || (curKind === "work" ? "团队" : "群聊")}</b>
                        <span className="team-pop-n">{(thread?.members || []).length} 人</span>
                        {thread?.busy ? (
                          <span className="team-pop-busy">
                            <i className="work-dot" aria-hidden="true" />
                            正在工作
                          </span>
                        ) : null}
                        <button className="team-pop-x" onClick={() => setTeamPop(false)} aria-label="关闭">
                          ✕
                        </button>
                      </div>
                      <div className="team-pop-avas">
                        {(thread?.members || []).map((m, i) => (
                          <span className="team-pop-ava" key={(m.name || "") + i} title={m.name}>
                            <Avatar name={m.name} src={m.avatar} />
                          </span>
                        ))}
                      </div>
                      <div className="team-pop-row">
                        <ModelCheck />
                        <ModePicker
                          groupId={sidebar?.current}
                          mode={curMode}
                          onSaved={pull}
                        />
                        {/* 工作区团队如果是并行/串行/主持人模式，不会规划派活：给一键切换提示（2026-11-26） */}
                        {curKind === "work" && curMode !== "Work" ? (
                          <button
                            className="team-pop-act"
                            title="当前不是工作模式，不会规划派活；点一下切到工作模式"
                            onClick={async () => {
                              await ask("saveTeam", { groupId: sidebar?.current, mode: "Work" });
                              await pull();
                            }}
                          >
                            切到工作模式
                          </button>
                        ) : null}
                      </div>
                      <div className="team-pop-row">
                        <button
                          className="thread-clear"
                          title="会话轨迹：模型实际收到与产出的内容，可搜索 / 回放 / 导出"
                          onClick={() => {
                            setTeamPop(false);
                            setTraceOpen(true);
                          }}
                        >
                          轨迹
                        </button>
                        <button
                          className="thread-clear danger"
                          title="清空这个会话的聊天记录（不动记忆与工单）"
                          onClick={async () => {
                            if (!(await appConfirm("清空这个会话的聊天记录？\n\n只删消息，记忆与工单不受影响；不可恢复。"))) return;
                            await ask("clearMessages", { groupId: sidebar?.current });
                            await pull();
                          }}
                        >
                          清空
                        </button>
                        <button
                          className="team-pop-add"
                          title={curWs ? `给工作区「${curWs.name}」添加团队` : "打开团队面板"}
                          onClick={() => {
                            setTeamPop(false);
                            // 复用现有入口：有工作区就走「加入已有团队」，没有就开团队面板
                            if (curWs) pickGroup(curWs);
                            else setShowTeam(true);
                          }}
                        >
                          <span aria-hidden="true">＋</span> 添加团队
                        </button>
                      </div>
                    </div>,
                    document.body,
                  )
                : null}

              {permPop
                ? createPortal(
                    <div
                      className="perm-pop"
                      style={{ position: "fixed", left: permPos.left, bottom: permPos.bottom }}
                      role="menu"
                      aria-label="权限模式"
                    >
                      <div className="perm-pop-head">权限模式</div>
                      {[
                        ["danger-full-access", "允许完全访问", "可读写任意路径、执行命令并自动批准"],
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
                    </div>,
                    document.body,
                  )
                : null}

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
            {/* 团队实时并进聊天卡片：固定宽度的一条成员栏，和聊天同卡 */}
            {hasSession && (thread?.members || []).length && liveOpen ? (
              <aside className="team-rail" aria-label="团队实时">
                <TeamLivePanel
                  thread={thread}
                  onChat={setDmWith}
                  onSteer={steer}
                />
              </aside>
            ) : null}
            </div>
            {/* 右侧面板：看板 / 浏览器 / 文件（和聊天并列的第三栏） */}
            {stagePane ? (
              <div
                className={"stage-pane mode-" + stagePane + (stagePane === "files" ? " fws-mode has-retract" : "") + (codeOpen ? "" : " code-closed")}
                style={{
                  // ★ 2026-11-22：只写 --pane-w（外层面板宽）。文件树那条分隔条用 --tree-pct（%），
                  //   以前这里还把 filesW 写成 px 塞进 --files-w，和拖拽写的 % 打架 → 线跑到代码区中间。
                  ...(paneW ? { ["--pane-w"]: paneW + "px" } : {}),
                }}
              >
                <div className="pane-resizer" title="拖动调整面板宽度" onMouseDown={onPaneResizeDown} />
                {/* ★ 2026-12-24（用户：「为什么没有悬浮在这里」）：四个页面的入口卡整块挪到
                    **主窗口右上角** —— 现在挂在 .stage-main 上（和 .chat-pane-tools 同一个锚点），
                    面板展开时它跟着聊天区往左让，永远不会盖住右侧面板；
                    .chat-pane-tools 那排按钮整体左移给它让位（见 team-live.css）。
                    这里只剩面板自己的内容层。 */}
                {/* ★ 2026-12-24：四个内容改成「首次用到才挂载，之后常驻，只切显隐」。
                    隐藏方式见 chat.css：.pane-hidden（display:none）/ .pane-hidden-keep（浏览器专用，
                    只把它摘出文档流、不动 display —— <webview> 用 display:none 藏起来再显示会重新加载）。 */}
                {/* ★ 2026-12-08：看板搬回右侧，作为和聊天区并列的独立卡片
                    （之前嵌在聊天卡里左右分屏，两半之间只有一条线，分不开）。 */}
                {paneSeen.board ? (
                  <div className={"pane-board" + (stagePane === "board" ? "" : " pane-hidden")}>
                    {renderFlowBoard()}
                  </div>
                ) : null}
                {/* ★ 2026-11-22 内置浏览器（照 DSH 的 sidebar-browser）：
                    localhost 的页面开在应用里，不再甩给系统浏览器。 */}
                {paneSeen.browser ? (
                  <div className={"pane-browser" + (stagePane === "browser" ? "" : " pane-hidden-keep")}>
                    <WebBrowser
                      url={browserUrl}
                      onNavigate={(u) => setBrowserUrl(u)}
                      onClose={() => setStagePane(null)}
                    />
                  </div>
                ) : null}
                {/* ★ 2026-12-24：文件视图不再有页签栏（面板层那条也删了），只留单个打开项 ——
                    打开文件就是替换 codeFile；启动页（同日删除）也没了，
                    文件视图没打开文件时就是「选择一个文件」的空态。 */}
                <FileWorkspace
                    active={stagePane === "files"}
                    onBarState={onFilesBar}
                    root={filesRoot}
                    rev={filesRev}
                    file={codeFile}
                    sandbox={!!thread?.sandbox}
                    onOpenFile={(f) => setCodeFile(f)}
                  />
                {/* 旧版分栏（.pane-split）：stagePane 只可能是 files / browser / board / terminal，
                    这条分支走不到；原样留着，不动它的结构与判据。 */}
                {!["files", "browser", "board", "terminal"].includes(stagePane) ? (
                  <>
                <div
                  className={"pane-split" + (codeOpen ? "" : " no-code")}
                  ref={paneSplitRef}
                  onMouseDown={(e) => {
                    // 2026-11-24：不依赖那条线本身，只要按在文件树左边界附近
                    // （±24px）就进入拖拽。线被旧样式/内容盖住也能拖。
                    const filesEl = e.currentTarget.querySelector(".pane-files");
                    if (!filesEl) return;
                    const boundary = filesEl.getBoundingClientRect().left;
                    if (Math.abs(e.clientX - boundary) > 24) return;
                    beginFilesResize(e, filesEl);
                  }}
                >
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

                  {/* 2026-11-24：分隔条回到 .pane-split 里，作为文件树的兄弟节点。
                      在文件树内部会被文件内容/滚动层影响，拖拽和定位都不稳；
                      放在外面用 right: var(--tree-pct) 精确贴住分栏边界。 */}
                  <div className="pane-splitter" ref={splitterRef} title="拖动调整文件区宽度" />
                  <div
                    className="pane-files"
                    ref={filesPaneRef}
                  >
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
                ) : null}
                {/* 终端：只这一份实例 —— 整页（stagePane === "terminal"）与底部停靠（dockTerm）
                    共用同一个 DockTerminal / 同一个 PTY，切来切去不再杀 shell。
                    必须排在最后：底部停靠时它要在内容下方。 */}
                {paneSeen.terminal || dockTerm ? (
                  <div
                    className={
                      (stagePane === "terminal" ? "pane-terminal" : "pane-dock") +
                      (stagePane === "terminal" || dockTerm ? "" : " pane-hidden")
                    }
                  >
                    <DockTerminal
                      fill={stagePane === "terminal"}
                      onClose={() => (stagePane === "terminal" ? setStagePane(null) : setDockTerm(false))}
                      wsPath={filesRoot || ""}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </main>
      </div>

      {/* 悬浮私聊卡：点成员卡上的「对话」打开，一次一个 */}
      {dmWith
        ? (() => {
            const member = (thread?.members || []).find((m) => String(m?.name || "") === dmWith);
            const agent = (agentList || []).find((a) => String(a?.name || "") === dmWith);
            return (
              <MemberDmCard
                key={dmWith}
                name={dmWith}
                avatar={member?.avatar}
                agentId={String(agent?.id || "")}
                onClose={() => setDmWith("")}
              />
            );
          })()
        : null}

      {zoom ? (
          <ZoomLayer
            card={zoom}
            from={from}
            onClose={() => setZoom(null)}
            messages={(thread?.messages || []).filter((m) => m.author === zoom?.name)}
          />
        ) : null}
      {showSettings ? (
        <SettingsPanel
          initialSection={settingsSection}
          onClose={() => {
            setShowSettings(false);
            setDesignRevision((value) => value + 1);
          }}
        />
      ) : null}
      {designStudio ? (
        <UiDesignStudio
          design={designStudio.design}
          prompt={designStudio.prompt}
          brief={designStudio.brief}
          projectContext={designStudio.projectContext}
          questionId={designStudio.questionId}
          busy={!!thread?.busy || designSending}
          onClose={() => {
            setDesignStudio(null);
            if (designStudio.draft) setDesignDraft(designStudio.draft);
          }}
          onBuild={async (design, prompt, implementationPrompt) => {
            const result = await answerUiDesign(JSON.stringify({
              type: "ui-design",
              choice: "selected",
              design,
              prompt,
              implementationPrompt,
            }));
            if (result.ok) {
              setStagePane("files");
              const files = [...new Set(
                (design?.pages || []).flatMap((page) => page.files || [])
                  .concat(design?.impact?.files || [])
                  .concat(
                    (design?.brief?.frontendTasks || design?.brief?.tasks || [])
                      .flatMap((task) => task.deliverable || []),
                  ),
              )];
              setDesignApplied({
                title: design?.selectedDirection?.name || design?.name || "已选方案",
                pages: design?.pages?.length || 0,
                components: design?.components?.length || 0,
                files,
                resumeStatus: result.resumeStatus,
                actualFiles: [],
                at: new Date().toISOString(),
              });
              setDesignStudio(null);
              void startDesignPreview(designStudio?.questionId || "", thread?.workDir || "");
            }
            return result.ok
              ? result
              : {
                  ...result,
                  errorKind: /草稿|保存|存储/.test(String(result.error || ""))
                    ? "draft"
                    : /任务|恢复|唤醒|继续|运行|超时/.test(String(result.error || ""))
                      ? "task"
                      : "spec",
                };
          }}
        />
      ) : null}
      {designApplied ? (
        <aside className="design-applied-result" role="status">
          <div>
            <span>设计规格已应用</span>
            <b>{designApplied.title}</b>
            <small>
              {designApplied.pages} 个页面 · {designApplied.components} 个组件 · 前端任务已恢复
            </small>
          </div>
          <div className={"design-applied-files" + (designAppliedActualFiles.length ? " has-actual" : "")}>
            {designAppliedActualFiles.length ? (
              <span className="design-applied-actual-group">
                <strong>实际修改文件</strong>
                {designAppliedActualFiles.slice(0, 8).map((file) => <code key={file}>{file}</code>)}
              </span>
            ) : (
              <strong>预计修改文件</strong>
            )}
            {designApplied.files.length
              ? designApplied.files.slice(0, 6).map((file) => <code key={file}>{file}</code>)
              : <span>具体文件由前端任务在运行页继续回填</span>}
          </div>
          <em className={"design-applied-status" + (thread?.busy ? " running" : "")}>
            {thread?.busy
              ? "任务已恢复，正在执行"
              : designApplied.resumeStatus === "reopened"
                ? "任务已重新打开"
                : "任务等待已解除，前端执行队列已恢复"}
          </em>
          {previewStart ? (
            <span className={"design-preview-state is-" + previewStart.status} role={previewStart.status === "failed" ? "alert" : "status"}>
              <b>
                {previewStart.status === "starting"
                  ? "正在启动 dev server…"
                  : previewStart.status === "ready"
                    ? "实时预览已连接"
                    : "实时预览启动失败"}
              </b>
              {previewStart.error ? <small>{previewStart.error}</small> : null}
              {previewStart.status === "failed" ? (
                <>
                  <button type="button" onClick={() => void startDesignPreview(designDraft?.questionId || "")}>重试启动</button>
                  <button type="button" onClick={() => setPreviewLogsOpen((value) => !value)}>
                    {previewLogsOpen ? "收起日志" : "查看日志"}
                  </button>
                </>
              ) : null}
            </span>
          ) : null}
          {previewLogsOpen && previewStart?.logs ? (
            <pre className="design-preview-log" aria-label="dev server 日志">{previewStart.logs}</pre>
          ) : null}
          <button
            type="button"
            onClick={() => openBrowser(browserUrl || "http://localhost:5173/")}
          >
            实时预览
          </button>
          <button type="button" onClick={() => setDesignApplied(null)}>收起</button>
        </aside>
      ) : null}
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
          // 2026-12-22：弹窗里不再有「选中态」—— 用户要求「初始状态不要有选中的」
          // 且去掉选中竖条后，选中态与 hover 的视觉差别只剩底色，留着反而多一层。
          // 原来传 sidebar?.current 会让弹窗一打开就有第一项带 .on，一并去掉。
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
      {/* Search Everywhere（Ctrl+Shift+P）：找文件、找符号、跑命令。
          放在应用层而不是文件区里 —— 这样在任何页面（含聊天）都能唤起。 */}
      <SearchEverywhere
        open={searchOpen}
        root={filesRoot}
        tabs={codeTabs}
        commands={[
          { id: "files", title: "打开文件工作区", hint: "文件树 + 代码区", icon: "▤" },
          { id: "terminal", title: "打开终端", hint: "内置终端", icon: "▸_" },
          { id: "git", title: "打开 Git 面板", hint: "改动 / 分支 / 提交", icon: "⑂" },
        ]}
        onClose={() => setSearchOpen(false)}
        onCommand={(c) => {
          if (c?.id === "files") setStagePane("files");
          else if (c?.id === "terminal") setDockTerm(true);
          else if (c?.id === "git") setStagePane("files");
        }}
        onOpenFile={async (path, line) => {
          const rel = String(path || "");
          if (!rel) return;
          const abs = /^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith("/")
            ? rel
            : `${String(filesRoot || "").replace(/[\\/]+$/, "")}/${rel}`;
          const r = await ask("readFile", { path: abs, large: true });
          const text = r?.data?.text;
          if (typeof text !== "string") return;
          const flat = abs.replace(/\\/g, "/");
          openCodeFile({
            path: flat,
            name: flat.split("/").pop() || flat,
            text,
            tooBig: Boolean(r?.data?.tooBig),
            line: Number(line || 0),
          });
          setStagePane("files");
        }}
      />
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
