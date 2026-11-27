/**
 * 轨迹标签页（2026-11-27，对齐 DSH 的「事件溯源 + 可回放」）
 *
 * 数据来自后端 trajectorySessions / trajectoryGet / trajectorySearch：
 * 那是 DSH 会话事件日志（Release/data/dsh-sessions）的冷读结果，不是产品的
 * messages/run_events。所以这一页看到的是**模型实际收到/产出了什么**：
 * 注入的身份块、每一次工具调用的参数与返回、压缩摘要、计划模式切换、后台 job。
 *
 * 交互：
 *   · 左侧会话列表（默认只看当前工作区，避免别的项目的会话混进来）
 *   · 右侧回放：默认全展开；点「回放」从第一条开始逐条出现，可暂停/继续
 *   · 顶部搜索是跨会话的字面量搜索（工具返回里的标记也能搜到）
 */
import { ask } from "../bridge.js";
import { fmtMs } from "../lib/format.js";
import { clockOf, flattenTrajectory, groupSteps, shortPath, stepHeadline, stepLabel, trajectoryBadges, whenOf } from "../lib/trajectory.js";

import { useCallback, useEffect, useMemo, useState } from "react";

/** 步骤详情：<details> 里放参数 / 返回 / 推理 / 压缩摘要。 */
export function TrajectoryStepDetails({ step }) {
  const blocks = [];
  if (step.reasoning) blocks.push(["推理", step.reasoning]);
  if (step.kind === "tool" && step.args) blocks.push(["参数", step.args]);
  if (step.kind === "tool" && step.result) blocks.push([step.isError ? "返回（失败）" : "返回", step.result]);
  if (step.kind === "compaction" && step.summary) blocks.push(["摘要", step.summary]);
  if (step.kind === "approval" && step.approvalReason) blocks.push(["审批原因", step.approvalReason]);
  if (step.kind === "approval" && step.approvalOutcome) blocks.push(["审批结果", step.approvalOutcome]);
  if (step.kind === "user" || step.kind === "assistant" || step.kind === "system") {
    if (step.text) blocks.push(["正文", step.text]);
  }
  if (!blocks.length) return null;
  return (
    <div className="tj-details">
      {blocks.map(([label, text]) => (
        <div className="tj-detail" key={label}>
          <span className="tj-detail-label">{label}</span>
          <pre className="tj-pre">{text}</pre>
        </div>
      ))}
    </div>
  );
}

/** 步骤 kind → 字面量 class（不写成 `k-${kind}`：死 CSS 守卫按源码字面量认） */
const STEP_CLASS = {
  user: "k-user",
  assistant: "k-assistant",
  tool: "k-tool",
  plan: "k-plan",
  compaction: "k-compaction",
  todo: "k-todo",
  job: "k-job",
  system: "k-system",
  note: "k-note",
  approval: "k-approval",
};

/** 一条步骤。默认展开摘要，详情（参数/返回）折叠 —— 和终端日志一样按需展开。 */
export function TrajectoryStepRow({ step, seq }) {
  const [open, setOpen] = useState(false);
  const label = stepLabel(step);
  const tone = STEP_CLASS[step.kind] || STEP_CLASS.note;
  return (
    <div className={`tj-step ${tone}${step.isError ? " bad" : ""}`}>
      <div className="tj-step-head">
        <span className="tj-seq">{seq}</span>
        <span className="tj-clock">{clockOf(step.at)}</span>
        <span className="tj-kind">{label}</span>
        <span className="tj-headline" title={stepHeadline(step)}>{stepHeadline(step)}</span>
        {step.ms > 0 ? <span className="tj-ms">{fmtMs(step.ms)}</span> : null}
        {step.truncated ? <span className="tj-trunc">已截断</span> : null}
        <button className="tj-more" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? "收起" : "详情"}
        </button>
      </div>
      {open ? <TrajectoryStepDetails step={step} /> : null}
    </div>
  );
}

/**
 * 展示层：不取数，只渲染一份 trajectory。
 * 回放通过 `visible` 控制已出现的步骤数；导出给 SSR 用例直接钉。
 */
export function TrajectoryView({ trajectory, visible, onPlay, onPause, playing, onExport, exportInfo }) {
  const flat = useMemo(() => flattenTrajectory(trajectory), [trajectory]);
  const shown = Math.max(0, Math.min(Number(visible) || 0, flat.length));
  const blocks = useMemo(() => groupSteps(flat.slice(0, shown)), [flat, shown]);
  if (!trajectory) return <p className="tj-empty">选一个会话看它的轨迹。</p>;
  const session = trajectory.session || {};
  const badges = trajectoryBadges(trajectory);
  return (
    <div className="tj-view">
      <header className="tj-head">
        <div className="tj-title">
          <b title={session.id}>{session.id}</b>
          <span className="tj-cwd" title={session.cwd}>{shortPath(session.cwd)}</span>
          {session.live ? <span className="tj-live">live</span> : null}
        </div>
        <div className="tj-badges">
          {badges.map((badge) => (
            <span className={"tj-badge " + badge.k} key={badge.k}>
              {badge.label} <b>{badge.value}</b>
            </span>
          ))}
          {trajectory.stats?.outputTokens ? (
            <span className="tj-badge k-token">输出 <b>{trajectory.stats.outputTokens}</b> tok</span>
          ) : null}
          {trajectory.stats?.durationMs ? (
            <span className="tj-badge k-time">耗时 <b>{fmtMs(trajectory.stats.durationMs)}</b></span>
          ) : null}
          {(trajectory.stats?.sandboxModes || []).length ? (
            <span className="tj-badge k-sandbox">沙箱 <b>{trajectory.stats.sandboxModes.join("/")}</b></span>
          ) : null}
        </div>
        <div className="tj-acts">
          <span className="tj-progress">{shown}/{flat.length} 步</span>
          {onExport ? (
            <button className="tj-btn" onClick={onExport} title="导出 Markdown + JSONL 审计副本">
              导出
            </button>
          ) : null}
          {playing ? (
            <button className="tj-btn" onClick={onPause}>暂停回放</button>
          ) : (
            <button className="tj-btn primary" onClick={onPlay} disabled={!flat.length}>从头回放</button>
          )}
        </div>
      </header>
      {exportInfo ? (
        <p className="tj-export">
          已导出 <code>{exportInfo.markdownPath}</code> · <code>{exportInfo.jsonlPath}</code>
          <button
            className="tj-link"
            onClick={() => navigator.clipboard?.writeText(`${exportInfo.markdownPath}\n${exportInfo.jsonlPath}`)}
          >
            复制路径
          </button>
        </p>
      ) : null}
      {trajectory.truncated ? <p className="tj-warn">步骤太多，后端只保留了前面一部分（回放不完整）。</p> : null}
      <div className="tj-blocks">
        {blocks.length ? blocks.map((block) => (
          <section className={`tj-turn${block.turn ? "" : " prelude"}`} key={`t${block.turn}`}>
            <div className="tj-turn-head">
              <span className="tj-turn-no">{block.turn ? `第 ${block.turn} 轮` : "轮次外"}</span>
              <span className="tj-turn-n">{block.steps.length} 步</span>
            </div>
            {block.steps.map((step, index) => (
              <TrajectoryStepRow step={step} key={`${block.turn}-${step.seq}-${index}`} seq={step.seq} />
            ))}
          </section>
        )) : <p className="tj-empty">还没有可回放的步骤（会话刚建、或日志还没落盘）。</p>}
      </div>
    </div>
  );
}

/** 会话列表（展示层）。 */
export function TrajectorySessionList({ sessions, selected, onSelect }) {
  if (!sessions?.length) return <p className="tj-empty">没有找到会话。跑过一轮之后这里会出现 DSH 会话日志。</p>;
  return (
    <div className="tj-list">
      {sessions.map((session) => (
        <button
          className={"tj-row" + (session.id === selected ? " on" : "")}
          key={session.id}
          onClick={() => onSelect(session.id)}
          title={session.error || session.id}
        >
          <div className="tj-row-top">
            <span className="tj-row-when">{whenOf(session.createdAt)}</span>
            <span className="tj-row-model">{session.model || "—"}</span>
            {session.live ? <span className="tj-live">live</span> : null}
          </div>
          <div className="tj-row-preview">{session.error || session.preview || "（没有用户消息）"}</div>
          <div className="tj-row-meta">
            <span className="tj-row-cwd" title={session.cwd}>{shortPath(session.cwd)}</span>
            <span className="tj-row-chip">{session.turns} 轮</span>
            <span className="tj-row-chip">{session.toolCalls} 工具</span>
            {session.toolErrors ? <span className="tj-row-chip bad">{session.toolErrors} 失败</span> : null}
          </div>
        </button>
      ))}
    </div>
  );
}

/** 容器：取会话列表、取轨迹、回放计时、跨会话搜索。 */
export function TrajectoryTab({ gid, workspace }) {
  const [sessions, setSessions] = useState([]);
  const [listError, setListError] = useState("");
  const [loading, setLoading] = useState(false);
  const [onlyWorkspace, setOnlyWorkspace] = useState(true);
  const [selected, setSelected] = useState("");
  const [trajectory, setTrajectory] = useState(null);
  const [trajectoryError, setTrajectoryError] = useState("");
  const [visible, setVisible] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState(null);
  const [searching, setSearching] = useState(false);
  /** 导出结果（Markdown + JSONL 路径） */
  const [exportInfo, setExportInfo] = useState(null);

  const cwd = onlyWorkspace && workspace ? workspace : "";

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setListError("");
    try {
      const r = await ask("trajectorySessions", { limit: 20, ...(cwd ? { cwd } : {}) }, 20000);
      if (r?.error) setListError(r.error);
      else setSessions(r?.data?.sessions || []);
    } catch (error) {
      setListError(String(error?.message || error));
    }
    setLoading(false);
  }, [cwd]);

  useEffect(() => { loadSessions(); }, [loadSessions]);

  const openSession = useCallback(async (sessionId) => {
    if (!sessionId) return;
    setSelected(sessionId);
    setTrajectory(null);
    setTrajectoryError("");
    setPlaying(false);
    setVisible(0);
    try {
      const r = await ask("trajectoryGet", { sessionId }, 30000);
      if (r?.error) {
        setTrajectoryError(r.error);
        return;
      }
      const loaded = r?.data?.trajectory || null;
      setTrajectory(loaded);
      setVisible(loaded ? flattenTrajectory(loaded).length : 0);
    } catch (error) {
      setTrajectoryError(String(error?.message || error));
    }
  }, []);

  // 回放：从 0 开始，每 320ms 放一条；到末尾自动停
  useEffect(() => {
    if (!playing || !trajectory) return undefined;
    const total = flattenTrajectory(trajectory).length;
    if (visible >= total) {
      setPlaying(false);
      return undefined;
    }
    const timer = setTimeout(() => setVisible((value) => Math.min(total, value + 1)), 320);
    return () => clearTimeout(timer);
  }, [playing, visible, trajectory]);

  const play = () => {
    setVisible(0);
    setPlaying(true);
  };

  /** 导出审计副本：Markdown（按轮次）+ JSONL（原始事件）。 */
  const exportSession = async () => {
    const sessionId = trajectory?.session?.id || selected;
    if (!sessionId) return;
    setExportInfo(null);
    setTrajectoryError("");
    try {
      const r = await ask("trajectoryExport", { sessionId }, 30000);
      if (r?.error) {
        setTrajectoryError(r.error);
        return;
      }
      setExportInfo(r?.data || null);
    } catch (error) {
      setTrajectoryError(String(error?.message || error));
    }
  };

  const search = async () => {
    const text = query.trim();
    if (!text || searching) return;
    setSearching(true);
    setHits(null);
    try {
      const r = await ask("trajectorySearch", { text, ...(cwd ? { cwd } : {}), limitSessions: 30 }, 30000);
      if (r?.error) setListError(r.error);
      else setHits(r?.data || null);
    } catch (error) {
      setListError(String(error?.message || error));
    }
    setSearching(false);
  };

  const hitCount = (hits?.hits || []).length;
  return (
    <div className="tj-tab">
      <div className="tj-side">
        <div className="tj-side-head">
          <label className="tj-check">
            <input type="checkbox" checked={onlyWorkspace} disabled={!workspace} onChange={(event) => setOnlyWorkspace(event.target.checked)} />
            只看本工作区
          </label>
          <button className="tj-btn" onClick={loadSessions} disabled={loading}>{loading ? "刷新中…" : "刷新"}</button>
        </div>
        <div className="tj-search">
          <input
            value={query}
            placeholder="搜历史会话（工具返回也能搜）"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") search(); }}
          />
          <button className="tj-btn" onClick={search} disabled={searching}>{searching ? "搜索中…" : "搜索"}</button>
        </div>
        {listError ? <p className="tj-err">{listError}</p> : null}
        {hits ? (
          <div className="tj-hits">
            <div className="tj-hits-head">
              <span>「{hits.query}」命中 {hitCount} 个会话</span>
              <button className="tj-link" onClick={() => setHits(null)}>看列表</button>
            </div>
            {(hits.hits || []).map((hit) => (
              <button className="tj-hit" key={hit.id} onClick={() => openSession(hit.id)}>
                <span className="tj-row-when">{whenOf(hit.createdAt)}</span>
                <span className="tj-row-cwd" title={hit.cwd}>{shortPath(hit.cwd)}</span>
                {(hit.matches || []).map((match) => (
                  <span className="tj-hit-snippet" key={`${hit.id}-${match.seq}`}>{match.snippet}</span>
                ))}
              </button>
            ))}
            {!hitCount ? <p className="tj-empty">没有命中。换个词，或取消「只看本工作区」。</p> : null}
          </div>
        ) : (
          <TrajectorySessionList sessions={sessions} selected={selected} onSelect={openSession} />
        )}
      </div>
      <div className="tj-main">
        {trajectoryError ? <p className="tj-err">{trajectoryError}</p> : null}
        {trajectory ? (
          <TrajectoryView
            trajectory={trajectory}
            visible={visible}
            playing={playing}
            onPlay={play}
            onPause={() => setPlaying(false)}
            onExport={exportSession}
            exportInfo={exportInfo}
          />
        ) : (
          <p className="tj-empty">{selected ? "读取中…" : "左侧选一个会话，或先跑一轮任务。"}</p>
        )}
      </div>
    </div>
  );
}
