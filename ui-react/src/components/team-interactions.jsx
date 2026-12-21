/**
 * 成员交互视图（2026-12-08 重做呈现，2026-12-07 新增数据）
 *
 * 为什么单独一个组件：看板上原来只有「负责人 → 成员」的文字流水，
 * 成员之间真实的交接 / 返工 / 提问看不到。这里把四个来源合并成同一份"交互行"，
 * 再用三种呈现方式画出来：
 *
 *   · 流水 —— 默认。两行密集行：谁 → 谁 · 类型 · 时间 / 这条交互说了什么
 *   · 接力 —— 泳道 = 成员，横轴 = 时间，箭头从发出方指向接收方
 *   · 网络 —— 谁和谁有来往（节点 = 成员，连线粗细 = 次数，流动光点 = 方向）
 *
 * 上一版还有"气泡流"，和流水说的是同一批数据，只是多占一屏高度，已删。
 *
 * 数据来源（全部只读，前端不新增 RPC）：
 *   ① flows      工单指派 / 调度器 delegate / 消息 @队友（flowEvents.js 已去重）
 *   ② runEvents  后端测试关卡写的 type='handoff'（开发 → 测试 → 负责人）
 *   ③ mailboxList CLI-first 模式的文件邮箱（inbox 里成员之间传的话）
 *
 * 三种视图共用同一份 rows 与同一套筛选（pair / focusName），
 * 所以切换视图不会"换一批数据"。
 */
import { useEffect, useMemo, useState } from "react";
import { ask } from "../bridge.js";
import { layoutCollaborationNodes } from "../lib/collaborationGraph.js";
import {
  KIND_LABEL,
  buildInteractionEdges,
  cleanResult,
  filterInteractionRows,
  leadMemberName,
  mergeInteractionRows,
  orderNames,
} from "../lib/teamInteractions.js";
import { Avatar } from "./avatar.jsx";

const VIEWS = [
  { k: "list", label: "流水" },
  { k: "time", label: "接力" },
  { k: "net", label: "网络" },
];

const VIEW_KEY = "at.flow.view.v2";


export function TeamInteractions({
  gid,
  runId,
  flows,
  members,
  busy,
  pair,
  onPair,
  focusName,
  onFocusMember,
  onOpen,
  ledger,
  hoverName,
  onHoverName,
  hoverRow,
  onHoverRow,
}) {
  const [view, setView] = useState(() => {
    try {
      const v = String(localStorage.getItem(VIEW_KEY) || "");
      return VIEWS.some((x) => x.k === v) ? v : "list";
    } catch {
      return "list";
    }
  });
  const pickView = (k) => {
    setView(k);
    try {
      localStorage.setItem(VIEW_KEY, k);
    } catch {
      /* 禁用 localStorage：只影响记忆，不影响使用 */
    }
  };

  // 真实交接 / 邮箱：跟着轮次与忙碌态刷新（和运行面板同一套触发条件）
  const [events, setEvents] = useState([]);
  const [mail, setMail] = useState(null);
  useEffect(() => {
    let alive = true;
    if (!gid && !runId) return undefined;
    ask("runEvents", { groupId: gid, runId, limit: 400 })
      .then((r) => {
        if (alive) setEvents(r?.data?.items || []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [gid, runId, busy]);
  useEffect(() => {
    let alive = true;
    ask("mailboxList", {})
      .then((r) => {
        if (alive && r?.data?.ok) setMail(r.data);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [gid, busy]);

  // 工单没写 created_by 时发起方是"负责人" —— 映射到团队里真正的那位负责人，
  // 否则图上会多出一个没有头像的"负责人"节点，看着像多一个人。
  const lead = useMemo(() => leadMemberName(members), [members]);

  const rows = useMemo(
    () => mergeInteractionRows({ flows, events, mailbox: mail, lead }),
    [flows, events, mail, lead],
  );

  const edges = useMemo(() => buildInteractionEdges(rows), [rows]);

  // 老筛选自愈：存下来的 pair 现在已经没有交互了 → 自己清掉，别让面板永远显示 0 条
  useEffect(() => {
    if (!pair || !edges.length) return;
    if (edges.some((e) => e.from === pair.from && e.to === pair.to)) return;
    onPair?.(null);
  }, [pair, edges, onPair]);

  const visible = useMemo(
    () => filterInteractionRows(rows, { pair, focusName }),
    [rows, pair, focusName],
  );

  const names = useMemo(() => {
    const set = new Set();
    for (const r of rows) {
      set.add(r.from);
      set.add(r.to);
    }
    return orderNames([...set], members);
  }, [rows, members]);

  const avatarOf = (name) => (members || []).find((m) => String(m?.name) === String(name))?.avatar || "";
  const outOf = useMemo(() => {
    const m = new Map();
    for (const t of ledger?.tasks || []) if (t?.ticketId) m.set(String(t.ticketId), String(t.output || ""));
    return m;
  }, [ledger]);

  const active = (name) => hoverName === name || focusName === name;
  const rowLit = (r) => {
    if (hoverRow?.key === r.key) return true;
    if (hoverName) return r.from === hoverName || r.to === hoverName;
    if (focusName) return r.from === focusName || r.to === focusName;
    return false;
  };
  const pairOn = (e) => Boolean(pair) && pair.from === e.from && pair.to === e.to;

  const clearFilters = () => {
    onPair?.(null);
    onFocusMember?.("");
  };

  return (
    <div className="wb-ix">
      <header className="wb-sec">
        <span className="wb-sec-t">
          交互<i>{visible.length}</i>
        </span>
        <div className="wb-ix-tools">
          <div className="wb-seg" role="tablist" aria-label="交互呈现方式">
            {VIEWS.map((v) => (
              <button
                key={v.k}
                role="tab"
                aria-selected={view === v.k}
                className={"wb-seg-btn" + (view === v.k ? " on" : "")}
                onClick={() => pickView(v.k)}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {pair || focusName ? (
        <div className="wb-ix-filter">
          <span>{pair ? `${pair.from} → ${pair.to}` : `只看 ${focusName}`}</span>
          <button className="wb-link" onClick={clearFilters}>
            清除筛选
          </button>
        </div>
      ) : null}

      {/* 关系条：谁交给谁几次 —— 点一下只看这两人 */}
      {edges.length ? (
        <div className="wb-pairs" aria-label="成员之间的来往次数">
          {edges.slice(0, 8).map((e) => (
            <button
              className={"wb-pair" + (pairOn(e) ? " on" : "")}
              key={e.key}
              onMouseEnter={() => onHoverRow?.({ key: e.key, from: e.from, to: e.to })}
              onMouseLeave={() => onHoverRow?.(null)}
              onClick={() => onPair?.(pairOn(e) ? null : { from: e.from, to: e.to })}
              title={`只看 ${e.from} → ${e.to}（${e.n} 次）`}
            >
              <b>{e.from}</b>
              <i aria-hidden="true">→</i>
              <b>{e.to}</b>
              <em>{e.n}</em>
            </button>
          ))}
        </div>
      ) : null}

      {!visible.length ? (
        <div className="wb-empty">
          <b>
            {pair
              ? `${pair.from} → ${pair.to} 之间没有交互`
              : focusName
                ? `${focusName} 还没有交互记录`
                : "还没有成员之间的交互"}
          </b>
          <span>
            {pair
              ? "这两个人如果只是「任务依赖」（谁等谁的产物），去「任务图」页签看依赖关系。"
              : focusName
                ? "点上面的「清除筛选」看全部成员，或者等负责人把活派给他。"
                : "负责人派活、成员交接、成员之间传话之后，这里会写出谁交给了谁。"}
          </span>
        </div>
      ) : view === "net" ? (
        <NetworkView
          names={names}
          edges={edges}
          rows={visible}
          avatarOf={avatarOf}
          pair={pair}
          focusName={focusName}
          active={active}
          onFocusMember={onFocusMember}
          onHoverName={onHoverName}
        />
      ) : view === "time" ? (
        <TimelineView
          names={names}
          rows={visible}
          avatarOf={avatarOf}
          active={active}
          rowLit={rowLit}
          onOpen={onOpen}
          onHoverName={onHoverName}
          onHoverRow={onHoverRow}
        />
      ) : (
        <ListView
          rows={visible}
          outOf={outOf}
          rowLit={rowLit}
          onOpen={onOpen}
          onHoverRow={onHoverRow}
        />
      )}
    </div>
  );
}

/* ───────────────────────────── 流水（默认） ───────────────────────────── */

function ListView({ rows, outOf, rowLit, onOpen, onHoverRow }) {
  const list = rows.slice(0, 80);
  return (
    <div className="wb-list" aria-label="成员交互流水">
      {list.map((r) => {
        // 工单产出的正文只放进悬停提示：行里保持一行标题，密度才撑得住
        const raw = cleanResult(outOf.get(String(r.rep?.id || "")));
        const tip = [r.title, raw].filter(Boolean).join(" · ");
        return (
          <button
            className={"wb-row" + (rowLit(r) ? " on" : "") + (r.cls === "bad" ? " bad" : "")}
            key={r.key}
            onMouseEnter={() => onHoverRow?.(r)}
            onMouseLeave={() => onHoverRow?.(null)}
            onClick={() => r.rep && onOpen?.(r.rep)}
            title={tip}
          >
            <span className={"wb-row-dot k-" + r.kind} aria-hidden="true" />
            <span className="wb-row-top">
              <span className="wb-row-who">
                <b>{r.from}</b>
                <i aria-hidden="true">→</i>
                <b>{r.to}</b>
              </span>
              <span className={"wb-kind k-" + r.kind}>{KIND_LABEL[r.kind] || "交互"}</span>
              <span className="wb-row-when">{r.time || "--:--"}</span>
            </span>
            <span className="wb-row-title">{r.title || "（无标题）"}</span>
          </button>
        );
      })}
      {rows.length > list.length ? (
        <div className="wb-list-more">只显示最近 {list.length} 条，共 {rows.length} 条</div>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── 网络图 ───────────────────────────── */

function NetworkView({
  names,
  edges,
  rows,
  avatarOf,
  pair,
  focusName,
  active,
  onFocusMember,
  onHoverName,
}) {
  const pos = useMemo(() => layoutCollaborationNodes(names), [names]);
  const countOf = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      m.set(r.from, (m.get(r.from) || 0) + 1);
      m.set(r.to, (m.get(r.to) || 0) + 1);
    }
    return m;
  }, [rows]);
  const paths = useMemo(() => {
    return edges.map((e) => {
      const a = pos.get(e.from) || { x: 50, y: 50 };
      const b = pos.get(e.to) || { x: 50, y: 50 };
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      // 垂直于连线的偏移：同一对成员双向来往时不会画成一条重合的线
      const bend = e.from < e.to ? 9 : -9;
      const cx = (a.x + b.x) / 2 - (dy / len) * bend;
      const cy = (a.y + b.y) / 2 + (dx / len) * bend;
      // 两端各缩进一点：箭头才不会被节点盖住
      const inset = 0.14;
      const ax = a.x + dx * inset;
      const ay = a.y + dy * inset;
      const bx = b.x - dx * inset;
      const by = b.y - dy * inset;
      const kind = Object.entries(e.kinds).sort((x, y) => y[1] - x[1])[0]?.[0] || "dispatch";
      return {
        ...e,
        kind,
        path: `M${ax},${ay} Q${cx},${cy} ${bx},${by}`,
        flowPath: `M${a.x},${a.y} Q${cx},${cy} ${b.x},${b.y}`,
      };
    });
  }, [edges, pos]);
  const on = (e) => pair && pair.from === e.from && pair.to === e.to;
  const dim = (e) => {
    if (pair) return !on(e);
    if (focusName) return e.from !== focusName && e.to !== focusName;
    return false;
  };

  return (
    <div className="wb-net" aria-label="成员交互网络">
      <svg className="wb-net-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="wb-arrow" markerWidth="5" markerHeight="5" refX="4.2" refY="2.5" orient="auto">
            <path d="M0,0 L5,2.5 L0,5 z" fill="currentColor" />
          </marker>
        </defs>
        {paths.map((e) => (
          <g
            className={"wb-net-edge k-" + e.kind + (on(e) ? " on" : "") + (dim(e) ? " dim" : "") + (e.bad ? " bad" : "")}
            key={e.key}
          >
            <title>{`${e.from} → ${e.to} · ${e.n} 次`}</title>
            <path d={e.path} markerEnd="url(#wb-arrow)" vectorEffect="non-scaling-stroke" />
            <circle r="1" className="wb-net-pulse" vectorEffect="non-scaling-stroke">
              <animateMotion dur="2.4s" repeatCount="indefinite" path={e.flowPath} />
            </circle>
          </g>
        ))}
      </svg>
      {names.map((name) => {
        const p = pos.get(name) || { x: 50, y: 50 };
        return (
          <button
            className={"wb-net-node" + (active(name) ? " on" : "")}
            style={{ left: `${p.x}%`, top: `${p.y}%` }}
            key={name}
            onMouseEnter={() => onHoverName?.(name)}
            onMouseLeave={() => onHoverName?.("")}
            onClick={() => onFocusMember?.(focusName === name ? "" : name)}
            title={focusName === name ? "取消只看" : `只看 ${name} 的交互`}
          >
            <Avatar name={name} src={avatarOf(name)} />
            <b>{name}</b>
            <em>{countOf.get(name) || 0}</em>
          </button>
        );
      })}
    </div>
  );
}

/* ───────────────────────────── 接力时间线 ───────────────────────────── */

const LANE_H = 34;

function TimelineView({ names, rows, avatarOf, active, rowLit, onOpen, onHoverName, onHoverRow }) {
  const asc = useMemo(() => rows.slice().sort((a, b) => (a.ts - b.ts) || (a.seq - b.seq)), [rows]);
  const laneOf = useMemo(() => {
    const m = new Map();
    names.forEach((n, i) => m.set(n, i));
    return m;
  }, [names]);
  const span = useMemo(() => {
    const ts = asc.map((r) => r.ts).filter((t) => t > 0);
    if (ts.length >= 2) {
      const min = Math.min(...ts);
      const max = Math.max(...ts);
      if (max > min) return { min, max, real: true };
    }
    return { min: 0, max: Math.max(1, asc.length - 1), real: false };
  }, [asc]);
  const xOf = (r, i) => {
    const v = span.real && r.ts > 0 ? r.ts : i;
    const ratio = (v - span.min) / (span.max - span.min || 1);
    return 4 + ratio * 92;
  };
  const height = names.length * LANE_H;
  const ticks = useMemo(() => {
    if (!asc.length) return [];
    const pick = [asc[0], asc[Math.floor(asc.length / 2)], asc[asc.length - 1]];
    return pick.map((r, i) => ({ key: "t" + i, x: xOf(r, asc.indexOf(r)), label: r.time || "--:--" }));
  }, [asc, span]);

  return (
    <div className="wb-tl" aria-label="成员接力时间线">
      <div className="wb-tl-axis" aria-hidden="true">
        {ticks.map((t) => (
          <span key={t.key} style={{ left: `${t.x}%` }}>
            {t.label}
          </span>
        ))}
      </div>
      <div className="wb-tl-body" style={{ height }}>
        <div className="wb-tl-lanes">
          {names.map((name) => (
            <div
              className={"wb-tl-lane" + (active(name) ? " on" : "")}
              style={{ height: LANE_H }}
              key={name}
              onMouseEnter={() => onHoverName?.(name)}
              onMouseLeave={() => onHoverName?.("")}
            >
              <Avatar name={name} src={avatarOf(name)} />
              <b>{name}</b>
            </div>
          ))}
        </div>
        <div className="wb-tl-plot">
          <svg className="wb-tl-lines" viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden="true">
            {asc.map((r, i) => {
              const y1 = (laneOf.get(r.from) ?? 0) * LANE_H + LANE_H / 2;
              const y2 = (laneOf.get(r.to) ?? 0) * LANE_H + LANE_H / 2;
              const x = xOf(r, i);
              return (
                <path
                  key={r.key}
                  className={"wb-tl-link k-" + r.kind + (rowLit(r) ? " on" : "")}
                  d={`M${x},${y1} C${x + 2},${y1} ${x - 2},${y2} ${x},${y2}`}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>
          {asc.map((r, i) => {
            const x = xOf(r, i);
            const y1 = (laneOf.get(r.from) ?? 0) * LANE_H + LANE_H / 2;
            const y2 = (laneOf.get(r.to) ?? 0) * LANE_H + LANE_H / 2;
            const open = Boolean(r.rep);
            return (
              <span className="wb-tl-item" key={r.key} style={{ left: `${x}%` }}>
                <button
                  className={"wb-tl-dot k-" + r.kind + (rowLit(r) ? " on" : "")}
                  style={{ top: y1 }}
                  onMouseEnter={() => onHoverRow?.(r)}
                  onMouseLeave={() => onHoverRow?.(null)}
                  onClick={() => open && onOpen?.(r.rep)}
                  title={`${r.time || "--:--"} ${r.from} → ${r.to} · ${KIND_LABEL[r.kind] || "交互"}${r.title ? ` · ${r.title}` : ""}`}
                />
                <button
                  className={"wb-tl-dot to k-" + r.kind + (rowLit(r) ? " on" : "")}
                  style={{ top: y2 }}
                  onMouseEnter={() => onHoverRow?.(r)}
                  onMouseLeave={() => onHoverRow?.(null)}
                  onClick={() => open && onOpen?.(r.rep)}
                  title={`${r.to} 收到`}
                />
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
