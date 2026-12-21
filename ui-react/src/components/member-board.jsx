/**
 * 成员看板（2026-12-08 按 Orca 的会话列表重做）
 *
 * 上一版是"大卡片 + 头像 + 徽章 + 进度条"，在 511px 宽的面板里挤成一团。
 * 这版跟着 Orca 的会话列表走：扁平、密集两行、状态色点是行里唯一的颜色、
 * 选中行是圆角底色而不是卡片描边。每个成员压成一行：
 *
 *   ● 名字 · 角色                        2 件
 *     当前输出 / 最近动作（次要色）           正在输出
 *
 * 点一行 = 选中并就地展开任务与最近动作；悬停一行 = 右边交互区高亮他的连线，
 * 反过来悬停交互行也会点亮两端的成员（两侧共用同一套 hover / 筛选）。
 *
 * 实时正文只作为第二行的素材；"正在工作"以巡检 activity 为准，
 * thread.busy=false 时即使工单还停在 fixing，也不能继续假装成员正在输出。
 */
import { useMemo, useState } from "react";
import { boardStat } from "../lib/format.js";
import { stepText } from "../lib/tools.js";
import { lastLine } from "../lib/liveStreams.js";
import { TeamInteractions } from "./team-interactions.jsx";

export function MemberBoard({
  lanes,
  cardsByName,
  members,
  onOpen,
  steps,
  flows,
  busy,
  liveStreams,
  workerTerminal,
  activity,
  pair,
  onPair,
  ledger,
  onTab,
  focusName,
  onFocusMember,
  gid,
  runId,
}) {
  const [openName, setOpenName] = useState("");
  // 悬停联动：鼠标停在成员上 → 高亮他的交互；停在交互行上 → 点亮两端的人
  const [hoverName, setHoverName] = useState("");
  const [hoverRow, setHoverRow] = useState(null);
  const focus = new Set();
  if (hoverName) focus.add(hoverName);
  if (focusName) focus.add(focusName);
  if (hoverRow) {
    if (hoverRow.from) focus.add(hoverRow.from);
    if (hoverRow.to) focus.add(hoverRow.to);
  }
  const hasFocus = focus.size > 0;

  const liveOf = useMemo(() => {
    const m = new Map();
    for (const st of steps || []) {
      const who = String(st?.agent || "");
      if (who) m.set(who, st);
    }
    return m;
  }, [steps]);
  // 实时正文只是展示素材；"正在工作"以巡检 activity 为准。
  // thread.busy=false 时即使工单还停在 fixing，也不能继续假装成员正在输出。
  const liveTextOf = useMemo(() => {
    const m = new Map();
    for (const item of liveStreams || []) {
      const name = String(item?.nm || "").trim();
      if (name) m.set(name, String(item?.txt || ""));
    }
    return m;
  }, [liveStreams]);
  const activityOf = useMemo(() => {
    const m = new Map();
    for (const item of activity || []) {
      const name = String(item?.agent || "").trim();
      if (name) m.set(name, item);
    }
    return m;
  }, [activity]);
  const activeByName = useMemo(() => {
    const m = new Map();
    if (!busy) return m;
    for (const name of lanes) {
      // 巡检的 activity 是"此刻真的在跑"的权威来源；旧正文只是展示素材。
      if (activityOf.size ? !activityOf.has(name) : !liveTextOf.has(name)) continue;
      const cards = cardsByName.get(name) || [];
      const activeCard =
        cards.find((c) => ["修复中", "测试中", "进行中", "已接取"].includes(String(c.text || ""))) ||
        cards.find((c) => c.cls === "run" || c.cls === "wait") ||
        cards[0] ||
        null;
      m.set(name, {
        name,
        text: liveTextOf.get(name) || "",
        step: liveOf.get(name) || null,
        activity: activityOf.get(name) || null,
        card: activeCard,
      });
    }
    return m;
  }, [busy, lanes, liveTextOf, activityOf, liveOf, cardsByName]);
  const runningCount = activeByName.size;
  const orderedLanes = useMemo(() => {
    return lanes
      .map((name, index) => ({ name, index, active: activeByName.has(name) }))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.index - b.index)
      .map((item) => item.name);
  }, [lanes, activeByName]);

  return (
    <div className="wb-wrap">
      <div className="wb-split">
        {/* 左：成员一行一个 —— 谁在干什么、手上几张活 */}
        <section className="wb-members" aria-label="成员">
          <header className="wb-sec">
            <span className="wb-sec-t">
              成员<i>{lanes.length}</i>
            </span>
            <span className={"wb-sec-s" + (runningCount ? " live" : "")}>
              <i aria-hidden="true" />
              {runningCount ? `${runningCount} 人正在输出` : busy ? "团队正在调度" : "没有成员输出"}
            </span>
          </header>
          {orderedLanes.map((name) => {
            const info = (members || []).find((m) => m.name === name) || {};
            const cards = cardsByName.get(name) || [];
            const st = boardStat(cards);
            // 件活 vs 派工次数：卡是按"逻辑任务"折叠的，交互按"每次交接"记；
            // 两个数都摆出来，才不会出现"左边 1 件、右边 7 条"的错觉。
            const rounds = cards.reduce((n, c) => n + Number(c.rounds || 1), 0);
            const live = activeByName.get(name) || null;
            const liveStep = stepText(live?.step);
            const livePreview = lastLine(live?.text, 180);
            const liveFallback =
              String(live?.activity?.text || "").replace(new RegExp(`^${String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`), "") ||
              (liveStep.act
                ? `正在${liveStep.act}${liveStep.target ? "：" + liveStep.target : ""}`
                : "正在准备下一步…");
            const terminal = workerTerminal && typeof workerTerminal === "object" ? workerTerminal[name] : null;
            const blocked = terminal?.status === "blocked";
            // 工单停在 fixing 只说明上一轮没干完，不代表成员此刻还在执行。
            const staleRun = !live && st.run > 0;
            const stateCls = live ? "on" : staleRun ? "s-stale" : st.wait ? "s-wait" : st.pending ? "s-done" : cards.length ? "s-closed" : "";
            const stateText = live
              ? "正在输出"
              : staleRun
                ? `${st.run} 未收口`
                : st.wait
                  ? `${st.wait} 待接取`
                  : st.pending
                    ? `${st.pending} 待验收`
                    : cards.length
                      ? "已完成"
                      : "空闲";
            const recent = live ? null : (steps || []).slice().reverse().find((x) => x.agent === name);
            const recentTxt = recent ? stepText(recent) : null;
            // 第二行只说一件事：正在输出 > 上次阻塞 > 最近动作 > 手上的活
            const line = live
              ? livePreview || liveFallback
              : blocked
                ? `上次执行已阻塞${terminal.reason ? `：${terminal.reason}` : ""}`
                : recentTxt && (recentTxt.act || recentTxt.target)
                  ? `最近 ${recentTxt.act || "动作"}${recentTxt.target ? `：${recentTxt.target}` : ""}`
                  : cards.length
                    ? cards[0].title || "（无标题）"
                    : "还没有任务";
            return (
              <div
                className={
                  "wb-mrow" +
                  (cards.length ? "" : " idle") +
                  (live ? " is-live" : "") +
                  (openName === name ? " open" : "") +
                  (hasFocus ? (focus.has(name) ? " lit" : " dim") : "")
                }
                key={name}
                role="button"
                tabIndex={0}
                onMouseEnter={() => setHoverName(name)}
                onMouseLeave={() => setHoverName("")}
                onClick={() => setOpenName(openName === name ? "" : name)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") setOpenName(openName === name ? "" : name);
                }}
              >
                <span className={"wb-mstat" + (stateCls ? " " + stateCls : "")} aria-hidden="true" />
                <div className="wb-mmain">
                  <div className="wb-mtop">
                    <b title={name}>{name}</b>
                    {info.role ? (
                      <span className="wb-mrole" title={`角色：${info.role}（整个项目周期不变）`}>
                        {info.role}
                      </span>
                    ) : null}
                    <em className="wb-mcount" title={`${cards.length} 件活 / 共 ${rounds} 次派工`}>
                      {cards.length} 件{rounds > cards.length ? <i>×{rounds}</i> : null}
                    </em>
                  </div>
                  <div className="wb-msub">
                    <span className={"wb-mline" + (live ? " live" : "") + (blocked && !live ? " bad" : "")}>{line}</span>
                    <span className="wb-mwhen">{stateText}</span>
                  </div>
                </div>
                <button
                  className={"wb-mpin" + (focusName === name ? " on" : "")}
                  title={focusName === name ? "取消只看" : `只看 ${name} 的交互`}
                  aria-label={focusName === name ? "取消只看" : `只看 ${name} 的交互`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onFocusMember?.(focusName === name ? "" : name);
                  }}
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                    <path d="M9.8 2.2 13.8 6.2 11.9 6.7 9.3 9.3 9.2 12 7.5 10.3 4.2 13.6 2.4 11.8 5.7 8.5 4 6.8 6.7 6.7 9.3 4.1z" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                  </svg>
                </button>
                {openName === name ? (
                  <div className="wb-mexp">
                    {cards.slice(0, 6).map((c) => (
                      <button
                        className="wb-exp-task"
                        key={c.key}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpen(c.rep);
                        }}
                        title={c.title}
                      >
                        <span className={"wb-dot " + c.cls} />
                        <span>{c.title || "（无标题）"}</span>
                        <em>#{c.rep.no}</em>
                      </button>
                    ))}
                    {!cards.length ? <div className="wb-exp-sec">这个成员还没有任务</div> : null}
                    <div className="wb-exp-sec">最近动作</div>
                    {(steps || [])
                      .filter((x) => x.agent === name)
                      .slice(-6)
                      .reverse()
                      .map((x, i) => {
                        const t = stepText(x);
                        return (
                          <div className={"wb-exp-step" + (x.ok === false ? " bad" : "")} key={i}>
                            <span>{t.act || x.name}</span>
                            <i>{t.target}</i>
                          </div>
                        );
                      })}
                    {!(steps || []).some((x) => x.agent === name) ? (
                      <div className="wb-exp-sec">这一轮还没有动作</div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          <p className="wb-mhint">点一行展开任务与最近动作 · 悬停看他的交互</p>
        </section>

        {/* 右：成员之间的交互（三种呈现方式见 team-interactions.jsx） */}
        <section className="wb-side">
          <TeamInteractions
            gid={gid}
            runId={runId}
            flows={flows}
            members={members}
            busy={busy}
            pair={pair}
            onPair={onPair}
            focusName={focusName}
            onFocusMember={onFocusMember}
            onOpen={onOpen}
            ledger={ledger}
            hoverName={hoverName}
            onHoverName={setHoverName}
            hoverRow={hoverRow}
            onHoverRow={setHoverRow}
          />
        </section>
      </div>
    </div>
  );
}
