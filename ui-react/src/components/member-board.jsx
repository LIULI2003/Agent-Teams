/**
 * 成员看板（2026-11-22 从 main.jsx 抽出，原 1667-1998 行）
 *
 * 按状态分组的成员卡片（谁在跑、谁待验收）。依赖 stepText、boardStat、Avatar。
 * 内容逐字复制，只加了 export。
 */
import { useMemo, useState } from "react";
import { boardStat } from "../lib/format.js";
import { stepText } from "../lib/tools.js";
import { Avatar } from "./avatar.jsx";

export function MemberBoard({ lanes, cardsByName, members, onOpen, edges, steps, flows, pair, onPair, ledger, onTab, focusName, onFocusMember }) {
  const filter = pair;
  const [openName, setOpenName] = useState("");
  // 悬停联动：鼠标停在成员上 → 高亮他的交接；停在交接上 → 点亮两端的人
  const [hoverName, setHoverName] = useState("");
  const [hoverFlow, setHoverFlow] = useState(null);
  const focus = new Set();
  if (hoverName) focus.add(hoverName);
  if (focusName) focus.add(focusName);
  if (hoverFlow) {
    if (hoverFlow.from) focus.add(hoverFlow.from);
    if (hoverFlow.to) focus.add(hoverFlow.to);
  }
  const hasFocus = focus.size > 0;  // 任务结论：工单 id → 账本里的 output（交互流水的"结果"列）
  const outOf = useMemo(() => {
    const m = new Map();
    for (const t of ledger?.tasks || []) if (t.ticketId) m.set(t.ticketId, String(t.output || ""));
    return m;
  }, [ledger]);
  const liveOf = useMemo(() => {
    const m = new Map();
    for (const st of steps || []) {
      const who = String(st?.agent || "");
      if (who) m.set(who, st);
    }
    return m;
  }, [steps]);
  const runningCount = lanes.filter((n) => liveOf.get(n)).length;

  // 交互流水：谁把哪张工单交给了谁（created_by → assignee），按时间倒序
  const flowRows = useMemo(() => {
    return (flows || []).filter((f) => {
      if (filter) return f.from === filter.from && f.to === filter.to;
      if (focusName) return f.from === focusName || f.to === focusName;
      return true;
    });
  }, [flows, filter, focusName]);
  const flowTotal = flowRows.length;
  const list = flowRows.slice(0, 40);

  return (
    <div className="mb-wrap">
      {/* 协作链：点一条就只看这两人的交互 */}
      {edges && edges.length ? (
        <div className="mb-edges">
          <span className="mb-edges-label">协作</span>
          <button
            className={"mb-edge" + (filter ? "" : " on")}
            onClick={() => onPair(null)}
            title="显示全部交互"
          >
            全部 <em>{flows?.length || 0}</em>
          </button>
          {edges.map((e) => {
            const on = filter && filter.from === e.from && filter.to === e.to;
            return (
              <button
                className={"mb-edge" + (on ? " on" : "")}
                key={e.from + "→" + e.to}
                onClick={() =>
                  onPair(on ? null : { from: e.from, to: e.to })
                }
                title={`${e.from} 的产出被 ${e.to} 接走 ${e.n} 次`}
              >
                <b>{e.from}</b>
                <i aria-hidden="true">→</i>
                <b>{e.to}</b>
                <em>×{e.n}</em>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="mb-split">
        {/* 左：成员一行一个 —— 谁在干什么、手上几张活 */}
        <div className="mb-members">
          <div className="mb-mhead">
            <span className="mb-mhead-title">成员 <b>{lanes.length}</b></span>
            <span className={"mb-mhead-state" + (runningCount ? " live" : "")}>
              <i aria-hidden="true" />
              {runningCount ? `${runningCount} 人在执行` : "全部待命"}
            </span>
          </div>
          {lanes.map((name, mi) => {
            const info = (members || []).find((m) => m.name === name) || {};
            const cards = cardsByName.get(name) || [];
            const st = boardStat(cards);
            // 件活 vs 派工次数：卡是按"逻辑任务"折叠的，交互流水按"每次交接"记；
            // 把两个数都摆出来，才不会出现"左边 kimi 1、右边 7 条"的错觉。
            const rounds = cards.reduce((n, c) => n + Number(c.rounds || 1), 0);
            const last = liveOf.get(name);
            const sx = stepText(last);
            const liveAct = sx.act ? sx.act + (sx.target ? "：" + sx.target : "") : "";
            const stateCls = liveAct ? "on" : st.run ? "s-run" : st.wait ? "s-wait" : st.pending ? "s-done" : cards.length ? "s-closed" : "";
            // 只有一种状态时，状态行已经说清楚了，不再重复第二行/进度条；
            // 混合状态才需要分段条 + 明细（避免打印"4 待验收 … 待验收 4"两遍）。
            const activeKinds = [st.pending, st.run, st.wait].filter((n) => n > 0).length;
            const showBar = activeKinds > 1 || st.run > 0 || st.wait > 0;
            // 卡片底部补一句"最近做了什么"：比只放一个数字更有信息量，
            // 也让左侧一列不至于空荡荡（有实时动作时状态行已经在说，不重复）。
            const recent = liveAct ? null : (steps || []).slice().reverse().find((x) => x.agent === name);
            const recentTxt = recent ? stepText(recent) : null;
            return (
              <div
                className={
                  "mb-mrow" +
                  (cards.length ? "" : " idle") +
                  (openName === name ? " open" : "") +
                  (hasFocus ? (focus.has(name) ? " lit" : " dim") : "")
                }
                key={name}
                role="button"
                tabIndex={0}
                style={{ animationDelay: `${Math.min(mi, 5) * 45}ms` }}
                onMouseEnter={() => setHoverName(name)}
                onMouseLeave={() => setHoverName("")}
                onClick={() => setOpenName(openName === name ? "" : name)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") setOpenName(openName === name ? "" : name);
                }}
              >
                <Avatar name={name} src={info.avatar || ""} />
                <div className="mb-mmain">
                  <div className="mb-mtop">
                    <b title={name}>{name}</b>
                    {info.role ? (
                      <span className="mb-mrole" title={`角色：${info.role}（整个项目周期不变）`}>
                        {info.role}
                      </span>
                    ) : null}
                    <span className={"mb-mlive" + (stateCls ? " " + stateCls : "")}>
                      {liveAct || (st.run ? `${st.run} 进行中` : st.wait ? `${st.wait} 待接取` : st.pending ? `${st.pending} 待验收` : cards.length ? "已完成" : "空闲")}
                    </span>
                    <em title={`${cards.length} 件活 / 共 ${rounds} 次派工`}>
                      {cards.length}<span className="mb-munit">件</span>
                      {rounds > cards.length ? <i className="mb-mround">×{rounds}</i> : null}
                    </em>
                    <button
                      className={"mb-mpin" + (focusName === name ? " on" : "")}
                      title={focusName === name ? "取消只看" : `只看 ${name} 的交接`}
                      aria-label={focusName === name ? "取消只看" : `只看 ${name} 的交接`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onFocusMember?.(focusName === name ? "" : name);
                      }}
                    >
                      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                        <path d="M9.8 2.2 13.8 6.2 11.9 6.7 9.3 9.3 9.2 12 7.5 10.3 4.2 13.6 2.4 11.8 5.7 8.5 4 6.8 6.7 6.7 9.3 4.1z" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
                      </svg>
                    </button>
                    <span className={"mb-mchev" + (openName === name ? " open" : "")} aria-hidden="true">
                      <svg viewBox="0 0 10 10" width="10" height="10">
                        <path d="M3 1.5 6.5 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                  </div>
                  {showBar ? (
                    <div className="mb-mbar" aria-hidden="true">
                      {st.pending ? <i className="s-done" style={{ flex: st.pending }} /> : null}
                      {st.run ? <i className="s-run" style={{ flex: st.run }} /> : null}
                      {st.wait ? <i className="s-wait" style={{ flex: st.wait }} /> : null}
                    </div>
                  ) : null}
                  {activeKinds > 1 ? (
                    <div className="mb-mmeta">
                      {st.pending ? <span className="m-done"><i />{st.pending} 待验收</span> : null}
                      {st.run ? <span className="m-run"><i />{st.run} 进行中</span> : null}
                      {st.wait ? <span className="m-wait"><i />{st.wait} 待接取</span> : null}
                    </div>
                  ) : null}
                  {recentTxt && (recentTxt.act || recentTxt.target) ? (
                    <div className="mb-mlast">
                      <span>最近</span>
                      {recentTxt.act || "动作"}
                      {recentTxt.target ? `：${recentTxt.target}` : ""}
                    </div>
                  ) : null}
                  {openName === name ? (
                    <div className="mb-mexp">
                      {cards.slice(0, 6).map((c) => (
                        <button
                          className="mb-exp-task"
                          key={c.key}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpen(c.rep);
                          }}
                          title={c.title}
                        >
                          <span className={"mb-dot " + c.cls} />
                          <span>{c.title || "（无标题）"}</span>
                          <em>#{c.rep.no}</em>
                        </button>
                      ))}
                      {!cards.length ? <div className="mb-exp-sec">这个成员还没有任务</div> : null}
                      <div className="mb-exp-sec">最近动作</div>
                      {(steps || [])
                        .filter((x) => x.agent === name)
                        .slice(-6)
                        .reverse()
                        .map((x, i) => {
                          const t = stepText(x);
                          return (
                            <div className={"mb-exp-step" + (x.ok === false ? " bad" : "")} key={i}>
                              <span>{t.act || x.name}</span>
                              <i>{t.target}</i>
                            </div>
                          );
                        })}
                      {!(steps || []).some((x) => x.agent === name) ? (
                        <div className="mb-exp-sec">这一轮还没有动作</div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
          <div className="mb-mhint">悬停成员可聚焦他的交接 · 点击展开任务与最近动作</div>
        </div>

        {/* 右：交互流水 —— 谁把什么交给了谁，什么时候，现在什么状态 */}
        <div className="mb-flows">
          <div className="mb-flows-head">
            <b>交互</b>
            <span>
              {filter
                ? `${filter.from} → ${filter.to}`
                : focusName
                  ? `只看 ${focusName} 的交接`
                  : "全部成员的交接记录"}
              {` · ${
                flowTotal > list.length ? `最近 ${list.length} / ${flowTotal}` : flowTotal
              } 条`}
            </span>
            {filter || focusName ? (
              <button
                onClick={() => {
                  onPair(null);
                  onFocusMember?.("");
                }}
              >
                清除筛选
              </button>
            ) : null}
          </div>
          <div className="mb-flows-list">
            {list.length ? (
              list.map((f, fi) => {
                // 结果里常带 ✅/⛔ 前缀：图标已经由状态点表达，正文只留文字
                const raw = String(outOf.get(f.rep?.id || "") || "")
                  .replace(/\s+/g, " ")
                  .replace(/^[✅⛔🟡]\s*/, "")
                  .trim();
                const title = f.title || "（无标题）";
                // 结果经常只是把标题复述一遍（成员回复"已完成：<任务名>"），
                // 开头十几个字一样就不占一列了，右侧留给真正的新信息。
                const redundant = Boolean(raw) && raw.slice(0, 12) === title.slice(0, 12);
                const rel = hoverName
                  ? f.from === hoverName || f.to === hoverName
                  : hoverFlow
                    ? hoverFlow.key === f.key
                    : false;
                return (
                  <button
                    className={"mb-flow" + (hasFocus ? (rel ? " rel" : " dim") : "") + (f.cls === "run" ? " live" : "")}
                    key={f.key}
                    style={{ animationDelay: `${Math.min(fi, 8) * 32}ms` }}
                    onMouseEnter={() => setHoverFlow(f)}
                    onMouseLeave={() => setHoverFlow(null)}
                    onClick={() => f.rep && onOpen(f.rep)}
                    title={f.title}
                  >
                    <span className="mb-flow-top">
                      <span className="mb-flow-time">{f.time || "--:--"}</span>
                      <span className="mb-flow-hop">
                        <b>{f.from || "负责人"}</b>
                        <i aria-hidden="true">→</i>
                        <b>{f.to || "待指派"}</b>
                      </span>
                      <span className={"mb-flow-state " + f.cls}>
                        <i aria-hidden="true" />
                        {f.text}
                      </span>
                    </span>
                    <span className="mb-flow-bottom">
                      <span className="mb-flow-title">{title}</span>
                      {raw && !redundant ? (
                        <span className="mb-flow-result" title={raw}>
                          {raw.slice(0, 60)}
                          {raw.length > 60 ? "…" : ""}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="mb-flows-empty">
                <div className="mb-empty-anim" aria-hidden="true">
                  <span className="mb-node a" />
                  <span className="mb-beam"><i /></span>
                  <span className="mb-node b" />
                </div>
                <b>
                  {filter
                    ? `${filter.from} → ${filter.to} 之间没有交接记录`
                    : focusName
                      ? `${focusName} 还没有交接记录`
                      : "还没有交接记录"}
                </b>
                <span>
                  {filter
                    ? "这两个人如果只是“任务依赖”（谁等谁的产物），去「任务图」页签看依赖关系；交接记录只记真的把活派给了谁。"
                    : focusName
                      ? "可以点上面的「清除筛选」看全部成员，或者等负责人把活派给他。"
                      : "负责人派活之后，这里会一条条长出“谁交给谁、做了什么、什么状态”。"}
                </span>
                {filter || focusName ? (
                  <button className="mb-empty-more" onClick={() => { onPair?.(null); onFocusMember?.(""); }}>
                    看全部成员的交接
                  </button>
                ) : null}
                {(steps || []).length ? (
                  <button className="mb-empty-more" onClick={() => onTab?.("feed")}>
                    先看动态里的 {(steps || []).length} 条工具 / 代码动作
                  </button>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
