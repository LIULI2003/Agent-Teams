/**
 * 团队实时（2026-12-08 首版，2026-12-17 照 Orca 的视觉语言重做）
 *
 * 并进聊天卡的成员栏（固定 320px）。上一版「执行台账」用户看过之后说"还是不好看"：
 * 符号列 + 固定宽成员列 + 等宽日志带把 320px 挤得只剩省略号，块状光标和终端感也太重。
 *
 * 这版直接把工作流程面板那套 Orca 视觉语言拿来用（样式在 flow-board.css 的 .wb-*）：
 *   · 扁平 —— 没有卡片、没有阴影、没有渐变，层级只靠三档灰，也**不画分隔条**；
 *   · 成员行两行：● 名字 · 角色 …… 用时 ／ 当前动作 …… 状态词；
 *   · 状态色点是整行唯一的颜色（不画头像、不画胶囊、不做脉冲）；
 *   · 点一行 = 选中（圆角底色）并就地展开本轮输出与最近动作；
 *   · 中间一节**进度**：本轮任务一行一条（照 agent 自己的进度清单）—— 已完成画实心勾，
 *     没完成画空心圆并在行尾写状态词；口径来自 lib/output-model.js 的 buildRound；
 *   · 下半截是**产出**：不是文件清单，而是一条条「做了什么」的总结 —— 一个任务一行，
 *     它的文件合进这一行，点开才列文件。
 *
 * 私聊不常驻：行 hover 时右侧浮出对话图标 → 悬浮小卡（MemberDmCard）。
 * 私聊仍走 ensureDirect（建/复用只含该成员的 direct 组）+ sendAsync{chatOnly}，
 * 消息落在那个组里，不会混进当前团队的主聊天；主窗口的当前会话也不会被切走。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { arrOf, buildRound, filesOfStep } from "../lib/output-model.js";
import { stepText } from "../lib/tools.js";
import { Avatar } from "./avatar.jsx";

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const p2 = (n) => String(n).padStart(2, "0");

/** 状态点（.wb-mstat）：整行唯一的颜色 —— 在跑绿 / 阻塞红 / 完成蓝 / 空闲灰 */
const DOT = { run: "on", bad: "s-bad", done: "s-done", idle: "" };

/** 行尾的状态词（.wb-mwhen）：在跑和空闲不写，只在需要解释时出现 */
const WHEN = { run: "", bad: "已阻塞", done: "已完成", idle: "" };

/** 成员排序：正在跑 → 阻塞 → 完成 → 空闲（运行中的置顶） */
const STATE_RANK = { run: 0, bad: 1, done: 2, idle: 3 };

/** 一步动作压成一句：动作：目标（与看板共用 lib/tools.js 的 stepText） */
function stepLine(step) {
  const t = stepText(step);
  if (!t.act && !t.target) return "";
  return t.target ? `${t.act}：${t.target}` : t.act;
}

/**
 * 思考正文不算"动作"。
 *
 * DSH 的思考步骤 target 是整段正文（"thinking: app.js uses doc…"），
 * 以前完成态直接把最后一条步骤当动作行糊在成员名下面，一屏字看着像卡住。
 */
const THINK_STEP = /^(thinking|reasoning|思考|推理)/i;

function isActionStep(step) {
  if (!step) return false;
  if (THINK_STEP.test(String(step.name || ""))) return false;
  if (THINK_STEP.test(String(step.label || ""))) return false;
  if (THINK_STEP.test(String(step.target || ""))) return false;
  return true;
}

/** 最近一条"真正的动作"（跳过思考正文）；一条都没有就退回最后一条 */
function lastActionStep(steps) {
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    if (isActionStep(steps[i])) return steps[i];
  }
  return steps.length ? steps[steps.length - 1] : null;
}

/** 这一批步骤里最早的开始时间（给行尾的秒表计时） */
function earliestStart(steps) {
  const starts = (steps || []).map((s) => Number(s?.startedAt || 0)).filter((n) => n > 0);
  return starts.length ? Math.min(...starts) : 0;
}

/** 巡检文案去掉"谁 正在…"的前缀，只留后半句 */
function activityText(act, name) {
  if (!act) return "";
  return String(act.text || "").replace(new RegExp(`^${escapeRe(name)}\\s*`), "");
}

/**
 * 成员此刻在干什么（2026-12-19 改成"实时优先"）：正在跑 > 上次阻塞 > 已完成 > 空闲。
 *
 * 以前判"在跑"要同时满足 `busy && activity 里有这个人` —— activity 是 1.2 秒一次的
 * 巡检快照，成员刚调起工具时面板还写着"空闲"，等下一拍才变绿，看着像卡住。
 * 现在 **live 的步骤流说了算**：`ok === null` 就是工具还在跑（40ms 一帧）。
 * activity 只在"没有工具步骤、人还在思考或等审批"时补位。
 */
function memberState(name, { busy, activity, workers, steps }) {
  const act = (activity || []).find((a) => String(a?.agent || "").trim() === name);
  const term = workers && typeof workers === "object" ? workers[name] : null;
  const mine = (steps || []).filter((s) => String(s?.agent || "").trim() === name);
  const running = mine.filter((s) => s?.ok === null);
  const last = lastActionStep(mine);
  const lastText = stepLine(last);
  if (running.length) {
    // 优先报「正在跑的那个工具」，没有就退回巡检文案
    const text = stepLine(running[running.length - 1]) || activityText(act, name) || lastText;
    return { cls: "run", act: text, last, mine, startAt: earliestStart(running) };
  }
  if (act && busy) {
    // 没有工具步骤，但人还在（思考 / 等你批准）——巡检文案顶上
    return { cls: "run", act: activityText(act, name), last, mine, startAt: 0 };
  }
  if (term?.status === "blocked") {
    // blockedAt = 被判阻塞的那一刻（live 推的 worker 终态），秒表从这儿起跳
    return {
      cls: "bad",
      act: String(term.reason || lastText || ""),
      last,
      mine,
      blockedAt: Number(term.at || 0),
    };
  }
  if (term?.status === "done") return { cls: "done", act: lastText, last, mine };
  return { cls: "idle", act: "", last, mine };
}

/** 用时一律写成短格式：42s / 1m12s / 1h05m */
function fmtDur(ms) {
  const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m${p2(sec % 60)}s`;
  return `${Math.floor(min / 60)}h${p2(min % 60)}m`;
}

/** 每秒跳一次的已用时（挂在在跑 / 阻塞行上；秒表自己走，不靠任何轮询） */
function Elapsed({ startAt }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startAt) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startAt]);
  if (!startAt) return null;
  return <>{fmtDur(Math.max(1000, now - startAt))}</>;
}

/** 路径拆成「目录 / 文件名」：目录让给省略号，文件名始终完整。
 *  工单里偶尔会写一句说明（带空格或中文），那种整句当文件名，不拆。 */
function splitPath(path) {
  const text = String(path || "").replace(/\\/g, "/");
  if (/[\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(text)) return { dir: "", base: text };
  const cut = text.lastIndexOf("/");
  return cut < 0 ? { dir: "", base: text } : { dir: text.slice(0, cut + 1), base: text.slice(cut + 1) };
}

/**
 * 这一轮写出的全部文件：写类工具写出的 + 工单声明的交付物 / touchPaths（按路径去重）。
 * 写类工具的判定与看板 / 产出卡共用 lib/output-model.js 的 filesOfStep，不另抄一份。
 */
function allFiles({ steps, tickets }) {
  const files = [];
  const seen = new Set();
  const push = (path, who) => {
    const value = String(path || "").trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    files.push({ path: value, who, ...splitPath(value) });
  };
  for (const step of steps || []) {
    const who = String(step?.agent || "").trim();
    for (const file of filesOfStep(step)) push(file.path, who);
  }
  for (const ticket of tickets || []) {
    const who = String(ticket?.assignee || "").trim();
    for (const path of arrOf(ticket?.deliverable)) push(path, who);
    for (const path of arrOf(ticket?.touchPaths)) push(path, who);
  }
  return files;
}

/** 交付物行头的文档图标：单色描边（不按文件类型上色，避免整栏都是彩色块） */
function DocIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M4.2 2.2h4.9l3 3v8.6H4.2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M9.1 2.2v3h3M6.2 8.3h3.9M6.2 10.7h3.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 分节折叠箭头：展开是朝下，收起是朝右（照工作区面板的分节） */
function SecCaret({ open }) {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d={open ? "M4.2 6.2 8 10 11.8 6.2" : "M6.2 4.2 10 8 6.2 11.8"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 进度行的勾：已完成 = 实心圆 + 勾；进行中 = 空心圆 + 中心点；其余 = 空心圆 */
function ProgIcon({ state }) {
  if (state === "done") {
    return (
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="8" cy="8" r="6.6" fill="currentColor" />
        <path d="M5.3 8.3 7.2 10.2 10.9 6.3" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      {state === "running" ? <circle cx="8" cy="8" r="2.1" fill="currentColor" /> : null}
    </svg>
  );
}

/** 进度行尾的状态词：已完成的只画勾，不写字 */
const PROG_WORD = {
  running: "进行中",
  pending: "待验收",
  failed: "未完成",
  blocked: "被阻塞",
  reassigned: "已换人",
  empty: "未完成",
};

/** 行尾的私聊入口：一个对话气泡（hover / 选中行时才浮出来） */
function DmIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M2.8 3.6h10.4v7.2H7.6l-3 2.6v-2.6H2.8z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 插话入口：一道闪电（临时插一句、马上改方向） */
function SteerIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M9.4 1.6 3.7 8.9h3.2l-.7 5.4 5.6-7.2H8.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * 正在跑的成员名（给输入框用）。
 *
 * 插话必须指名收件人，但"只有一个人在跑"时可以直接给他 ——
 * 这条判断要和面板上"在跑"的判定口径完全一致，所以复用同一个 memberState。
 */
export function runningMemberNames(thread) {
  const members = thread?.members || [];
  const out = [];
  for (const m of members) {
    const state = memberState(m.name, {
      busy: thread?.busy,
      activity: thread?.activity,
      workers: thread?.workers,
      steps: thread?.steps,
    });
    if (state.cls === "run") out.push(m.name);
  }
  return out;
}

/** 聊天卡里的团队实时：Orca 成员行 + 进度清单 + 交付物总结（一条任务一行）。
 *  头部只有「实时」两个字 —— 工具钮在聊天卡右上角（main.jsx 渲染），不在本卡片上。 */
export function TeamLivePanel({ thread, onChat, onClose, onSteer }) {
  const members = thread?.members || [];
  const [openRow, setOpenRow] = useState("");
  const [membersOpen, setMembersOpen] = useState(true);
  const [progOpen, setProgOpen] = useState(true);
  const [prodOpen, setProdOpen] = useState(true);
  const [openSum, setOpenSum] = useState("");
  // ★ 插话（2026-12-24）：正在给谁插话、插了什么、后端怎么说的。
  //   多 agent 场景插话必须指名收件人 —— 所以入口就长在成员行上。
  const [steerFor, setSteerFor] = useState("");
  const [steerText, setSteerText] = useState("");
  const [steerNote, setSteerNote] = useState("");
  const [steerBusy, setSteerBusy] = useState(false);
  const steerRef = useRef(null);

  const closeSteer = () => {
    setSteerFor("");
    setSteerText("");
    setSteerNote("");
    setSteerBusy(false);
  };

  /** 插话落地：把后端回的「到底什么时候生效」原样显示出来，不美化 */
  const submitSteer = async (mode) => {
    const target = steerFor;
    const body = steerText.trim();
    if (!target || !body || steerBusy) return;
    setSteerBusy(true);
    try {
      const r = await onSteer?.(target, body, mode);
      const note = String(r?.note || "");
      setSteerNote(note || (r?.ok ? "已送出" : "没送出去"));
      if (r?.ok) setSteerText("");
    } catch (e) {
      setSteerNote(`没送出去：${String(e?.message || e).slice(0, 120)}`);
    } finally {
      setSteerBusy(false);
    }
  };

  const rows = useMemo(
    () =>
      members
        .map((m) => {
          const state = memberState(m.name, {
            busy: thread?.busy,
            activity: thread?.activity,
            workers: thread?.workers,
            steps: thread?.steps,
          });
          const live = String(thread?.streams?.[m.name] || "").trim();
          const lastReply = (thread?.messages || [])
            .filter((msg) => msg.role !== "user" && String(msg?.author || "") === m.name)
            .slice(-1)[0];
          const ms = Number(state.last?.ms || 0);
          return {
            ...m,
            ...state,
            dot: DOT[state.cls] || "",
            when: WHEN[state.cls] || "",
            // 在跑：秒表从"这一步开始"起跳；阻塞：秒表从"被判阻塞"起跳
            // （以前阻塞行显示的是上一步的耗时，说不清到底堵了多久）
            startAt: state.cls === "run" ? Number(state.startAt || 0) : 0,
            blockedAt: state.cls === "bad" ? Number(state.blockedAt || 0) : 0,
            dur: state.cls === "done" ? (ms > 0 ? fmtDur(ms) : "") : "",
            output: live || String(lastReply?.text || ""),
          };
        })
        .sort((a, b) => (STATE_RANK[a.cls] ?? 9) - (STATE_RANK[b.cls] ?? 9)),
    [members, thread?.busy, thread?.activity, thread?.workers, thread?.steps, thread?.streams, thread?.messages],
  );

  // 本轮任务模型（口径与产出卡同源）：进度清单与交付物总结都吃它
  const round = useMemo(
    () => buildRound({ steps: thread?.steps, tickets: thread?.tickets, members, now: Date.now() }),
    [members, thread?.steps, thread?.tickets],
  );

  // 进度分节的实时计数：已交活 / 总任务（步骤是 live 的，数字跟着一起变）
  // 用 settled（交付回执成功）而不是 state==='done'：后者还要等验收，
  // 一轮里绝大多数任务都停在"待验收"，计数会一直显示 0/3，看着像没进展。
  const progDone = useMemo(() => round.tasks.filter((t) => t.settled).length, [round]);

  // 产出：一条任务一行「做了什么」的总结，它的文件合进这一行；没归到任何任务的改动合成一行兜底
  const summaries = useMemo(() => {
    const covered = new Set();
    const list = [];
    for (const task of round.tasks) {
      if (!task.files.length) continue;
      for (const file of task.files) covered.add(file.path);
      list.push({ key: task.key, text: task.title, who: task.who, files: task.files.map((file) => file.path) });
    }
    const rest = allFiles({ steps: thread?.steps, tickets: thread?.tickets }).filter((file) => !covered.has(file.path));
    if (rest.length) list.push({ key: "rest", text: "其他改动", who: "", files: rest.map((file) => file.path) });
    return list.map((row) => ({ ...row, items: row.files.map((path) => ({ path, ...splitPath(path) })) }));
  }, [round, thread?.steps, thread?.tickets]);

  // 产出分节的实时计数：一共写了多少个文件（写类工具是 live 的，数字跟着长）
  const prodFiles = useMemo(() => summaries.reduce((n, row) => n + row.files.length, 0), [summaries]);


  return (
    <aside className="pane-live" aria-label="团队实时">
      <div className="pane-live-head">
        <b>实时</b>
        <button
          type="button"
          className="pane-live-fold"
          title="收起右侧面板"
          aria-label="收起右侧面板"
          onClick={() => onClose?.()}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <section className="wb-members" aria-label="成员">
        <header className="wb-sec">
          <span className="wb-sec-t">
            成员<i>{rows.length}</i>
          </span>
          <button
            type="button"
            className="wb-close"
            aria-expanded={membersOpen}
            aria-label={membersOpen ? "收起成员" : "展开成员"}
            onClick={() => setMembersOpen((v) => !v)}
          >
            <SecCaret open={membersOpen} />
          </button>
        </header>
        {membersOpen
          ? rows.map((row) => {
              const open = openRow === row.name;
              return (
                <div
                  className={"wb-mrow" + (row.cls === "idle" ? " idle" : "") + (open ? " open" : "")}
                  key={row.name}
                  role="button"
                  tabIndex={0}
                  aria-expanded={open}
                  onClick={() => setOpenRow(open ? "" : row.name)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpenRow(open ? "" : row.name);
                    }
                  }}
                >
                  <span className={"wb-mstat" + (row.dot ? " " + row.dot : "")} aria-hidden="true" />
                  <div className="wb-mmain">
                    <div className="wb-mtop">
                      <b title={row.name}>{row.name}</b>
                      {row.role ? <span className="wb-mrole">{row.role}</span> : null}
                      {row.cls === "run" && row.startAt ? (
                        <em className="wb-mcount">
                          <Elapsed startAt={row.startAt} />
                        </em>
                      ) : row.cls === "bad" && row.blockedAt ? (
                        <em className="wb-mcount">
                          <Elapsed startAt={row.blockedAt} />
                        </em>
                      ) : row.dur ? (
                        <em className="wb-mcount">{row.dur}</em>
                      ) : null}
                    </div>
                    {row.act || row.when ? (
                      <div className="wb-msub">
                        <span
                          className={
                            "wb-mline" +
                            (row.cls === "run" ? " live" : "") +
                            (row.cls === "bad" ? " bad" : "")
                          }
                        >
                          {row.act}
                        </span>
                        {row.when ? <span className="wb-mwhen">{row.when}</span> : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="wb-macts">
                    <button
                      type="button"
                      className={"wb-msteer" + (steerFor === row.name ? " on" : "")}
                      title={`插话给 ${row.name}：临时想到的点子`}
                      aria-label={`插话给 ${row.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (steerFor === row.name) {
                          closeSteer();
                          return;
                        }
                        setSteerFor(row.name);
                        setSteerText("");
                        setSteerNote("");
                        setTimeout(() => steerRef.current?.focus(), 0);
                      }}
                    >
                      <SteerIcon />
                    </button>
                    <button
                      type="button"
                      className="wb-mpin"
                      title={`和 ${row.name} 私聊`}
                      aria-label={`和 ${row.name} 私聊`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onChat?.(row.name);
                      }}
                    >
                      <DmIcon />
                    </button>
                  </div>
                  {steerFor === row.name ? (
                    <div
                      className="wb-msteer-box"
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                          e.preventDefault();
                          submitSteer("steer");
                        }
                      }}
                    >
                      <textarea
                        ref={steerRef}
                        value={steerText}
                        rows={2}
                        placeholder={`插话给 ${row.name}：写你临时想到的点子（Ctrl+Enter 送出）`}
                        onChange={(e) => setSteerText(e.target.value)}
                      />
                      <div className="wb-msteer-ops">
                        <button
                          type="button"
                          className="wb-msteer-go"
                          disabled={!steerText.trim() || steerBusy}
                          onClick={() => submitSteer("steer")}
                          title="立刻插话：他正在跑的话，下一个步骤就看到（不打断当前这步）"
                        >
                          插话
                        </button>
                        <button
                          type="button"
                          className="wb-msteer-go ghost"
                          disabled={!steerText.trim() || steerBusy}
                          onClick={() => submitSteer("restart")}
                          title="打断重定向：停掉他当前这一轮，带着这句话重跑"
                        >
                          打断重定向
                        </button>
                        <button
                          type="button"
                          className="wb-msteer-go ghost"
                          disabled={!steerText.trim() || steerBusy}
                          onClick={() => submitSteer("queue")}
                          title="排队：不打断他，等这一轮跑完的下一轮生效"
                        >
                          排队
                        </button>
                        <button type="button" className="wb-msteer-go ghost" onClick={closeSteer}>
                          取消
                        </button>
                      </div>
                      {steerNote ? <div className="wb-msteer-note">{steerNote}</div> : null}
                    </div>
                  ) : null}
                  {open ? (
                    <div className="wb-mexp">
                      {row.output ? (
                        <>
                          <div className="wb-exp-sec">本轮输出</div>
                          <div className="tl-out">{row.output.slice(-600)}</div>
                        </>
                      ) : null}
                      <div className="wb-exp-sec">最近动作</div>
                      {row.mine.length ? (
                        row.mine
                          .slice(-6)
                          .reverse()
                          .map((s, i) => {
                            const t = stepText(s);
                            return (
                              <div className={"wb-exp-step" + (s?.ok === false ? " bad" : "")} key={i}>
                                <span>{t.act || s?.name || "动作"}</span>
                                <i>{t.target}</i>
                              </div>
                            );
                          })
                      ) : (
                        <div className="wb-exp-sec">这一轮还没有动作</div>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })
          : null}
        {!rows.length ? <p className="wb-empty-note">这个团队还没有成员</p> : null}
      </section>
      {/* 本轮没有任务就不画这一节（空态文案也不占位） */}
      {round.tasks.length ? (
        <section className="tl-prog" aria-label="进度">
          <header className="wb-sec">
            <span className="wb-sec-t">
              进度
              <em className="tl-sec-n" title="已交活 / 总任务">
                {progDone}/{round.tasks.length}
              </em>
            </span>
            <button
              type="button"
              className="wb-close"
              aria-expanded={progOpen}
              aria-label={progOpen ? "收起进度" : "展开进度"}
              onClick={() => setProgOpen((v) => !v)}
            >
              <SecCaret open={progOpen} />
            </button>
          </header>
          {progOpen ? (
            <div className="wb-list">
              {round.tasks.map((task) => (
                <div className="tl-prog-row" key={task.key}>
                  <span className={"tl-prog-ic " + task.state} aria-hidden="true">
                    <ProgIcon state={task.state} />
                  </span>
                  <span className="tl-prog-t">{task.title}</span>
                  {task.who ? <span className="tl-prog-who">{task.who}</span> : null}
                  {PROG_WORD[task.state] ? (
                    <span className={`tl-prog-w ${task.state}`}>{PROG_WORD[task.state]}</span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}
      {/* 本轮没有产出就不画这一节（空态文案也不占位） */}
      {summaries.length ? (
        <section className="tl-prod" aria-label="产出">
          <header className="wb-sec">
            <span className="wb-sec-t">
              产出<em className="tl-sec-n">{prodFiles} 个文件</em>
            </span>
            <button
              type="button"
              className="wb-close"
              aria-expanded={prodOpen}
              aria-label={prodOpen ? "收起产出" : "展开产出"}
              onClick={() => setProdOpen((v) => !v)}
            >
              <SecCaret open={prodOpen} />
            </button>
          </header>
          {prodOpen ? (
            <div className="wb-list">
              {summaries.map((row) => {
                const open = openSum === row.key;
                return (
                  <div className={"tl-sum" + (open ? " open" : "")} key={row.key}>
                    <div
                      className="tl-sum-row"
                      role="button"
                      tabIndex={0}
                      aria-expanded={open}
                      title={row.who ? `${row.text}（${row.who}）` : row.text}
                      onClick={() => setOpenSum(open ? "" : row.key)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setOpenSum(open ? "" : row.key);
                        }
                      }}
                    >
                      <span className="tl-sum-ic" aria-hidden="true">
                        <DocIcon />
                      </span>
                      <span className="tl-sum-t">{row.text}</span>
                      <span className="tl-sum-n">{row.files.length} 个文件</span>
                    </div>
                    {open ? (
                      <div className="tl-sum-exp">
                        {row.who ? <div className="tl-sum-eh">负责人 · {row.who}</div> : null}
                        {row.items.map((file) => (
                          <div className="tl-sum-f" key={file.path} title={file.path}>
                            {file.dir ? <span className="tl-sum-dir">{file.dir}</span> : null}
                            <span className="tl-sum-base">{file.base}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}
    </aside>
  );
}

/** 悬浮私聊小卡：一个成员一张，点成员行右侧的对话图标打开 */
export function MemberDmCard({ name, agentId, avatar, onClose }) {
  const [gid, setGid] = useState("");
  const [dm, setDm] = useState(null);
  const [err, setErr] = useState("");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const chatRef = useRef(null);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    setGid("");
    setDm(null);
    setErr("");
    if (!agentId) {
      setErr("找不到这个成员的 AI 记录，暂时不能私聊");
      return undefined;
    }
    let alive = true;
    ask("ensureDirect", { agentId }).then((r) => {
      if (!alive) return;
      const d = r?.data;
      if (d?.ok && d.id) setGid(d.id);
      else setErr(d?.error || "打开私聊失败");
    });
    return () => {
      alive = false;
    };
  }, [agentId]);

  useEffect(() => {
    if (!gid) return undefined;
    let alive = true;
    const tick = async () => {
      const r = await ask("thread", { groupId: gid });
      if (alive && r?.data) setDm(r.data);
    };
    tick();
    const timer = setInterval(tick, 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [gid]);

  useEffect(() => {
    const el = chatRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [dm?.messages?.length]);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || !gid || sending) return;
    setSending(true);
    setDraft("");
    const r = await ask("sendAsync", { groupId: gid, text, chatOnly: true });
    setSending(false);
    if (!r?.data?.ok) {
      setDraft(text);
      setErr(r?.error || "发送失败");
      return;
    }
    // ★ 对方正忙时后端会返回 {ok:true, busy:true}（消息**没**送出去）。
    //   以前这里只看 ok —— 消息凭空消失，用户完全不知道发生了什么。
    if (r?.data?.busy) {
      setDraft(text);
      setErr("对方正忙，这条没送出去 —— 等他这轮跑完再发，或者用插话给他捎个话。");
      return;
    }
    setErr("");
    const fresh = await ask("thread", { groupId: gid });
    if (fresh?.data) setDm(fresh.data);
  }, [draft, gid, sending]);

  const messages = dm?.messages || [];
  return (
    <div className="dm-float" role="dialog" aria-label={`和 ${name} 私聊`}>
      <header className="dm-float-head">
        <Avatar name={name} src={avatar} />
        <b>{name}</b>
        <span className="dm-float-sub">私聊</span>
        {dm?.busy ? <span className="dm-float-typing">正在回复…</span> : null}
        <button type="button" className="dm-float-x" onClick={() => onClose?.()} aria-label="关闭私聊">
          ✕
        </button>
      </header>
      <div className="dm-float-msgs" ref={chatRef}>
        {err ? <p className="dm-float-empty">{err}</p> : null}
        {messages.map((msg, index) => (
          <p key={index} className={"dm-float-msg " + (msg.role === "user" ? "me" : "ai")}>
            <b>{msg.role === "user" ? "你" : msg.author}</b>
            <span>{msg.text}</span>
          </p>
        ))}
        {!err && !messages.length ? <p className="dm-float-empty">还没有私聊记录，直接说点什么。</p> : null}
      </div>
      <div className="dm-float-input">
        <input
          value={draft}
          placeholder={gid ? `发消息给 ${name}…` : "正在打开私聊…"}
          disabled={!gid || sending}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              send();
            }
          }}
        />
        <button type="button" onClick={send} disabled={!gid || sending || !draft.trim()}>
          发送
        </button>
      </div>
    </div>
  );
}

export default TeamLivePanel;
