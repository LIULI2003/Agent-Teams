/**
 * 任务图（2026-11-22 从 main.jsx 抽出，原 820-1430 行）
 *
 * 任务依赖图（节点 + 连线 + 泳道），按工单 deps 画关系。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { ticketState } from "../lib/tickets.js";
import { Avatar } from "./avatar.jsx";

/** 任务图布局常量（原 main.jsx:650-654） */
const TG_COL_W = 244;
const TG_GAP_X = 44;
const TG_CARD_H = 100;
const TG_GAP_Y = 12;
const TG_TOP = 34;

export function TaskGraph({ gid, runId, highlightTask, groups: allGroups, onOpen, pair, focusName, onClearFilters, onDepsChanged }) {
  const [scope, setScope] = useState("all");
  const [foldMembers, setFoldMembers] = useState(false);
  const [foldPhase, setFoldPhase] = useState(false);
  const [zoom, setZoom] = useState(1);
  // 节点拖动：只改本地坐标，不写回任务图；重置按钮恢复自动布局
  const [moved, setMoved] = useState({});
  const [moveHistory, setMoveHistory] = useState([]);
  const [connectMode, setConnectMode] = useState(false);
  const [connectFrom, setConnectFrom] = useState("");
  const [extraEdges, setExtraEdges] = useState([]);
  const [depMsg, setDepMsg] = useState("");
  const dragRef = useRef(null);
  const draggedRef = useRef(false);
  const posKey = gid ? `at.tg.pos.${gid}` : "";
  const edgeKey = gid ? `at.tg.edges.${gid}` : "";
  useEffect(() => {
    if (!edgeKey) return;
    try {
      const raw = localStorage.getItem(edgeKey);
      setExtraEdges(raw ? JSON.parse(raw) : []);
    } catch {
      setExtraEdges([]);
    }
    setConnectFrom("");
  }, [edgeKey]);
  useEffect(() => {
    if (!edgeKey) return;
    try {
      localStorage.setItem(edgeKey, JSON.stringify(extraEdges));
    } catch {
      /* ignore */
    }
  }, [edgeKey, extraEdges]);
  useEffect(() => {
    if (!posKey) return;
    try {
      const raw = localStorage.getItem(posKey);
      setMoved(raw ? JSON.parse(raw) : {});
    } catch {
      setMoved({});
    }
    setMoveHistory([]);
  }, [posKey]);
  useEffect(() => {
    if (!posKey) return;
    try {
      localStorage.setItem(posKey, JSON.stringify(moved));
    } catch {
      /* localStorage 满了也不影响运行 */
    }
  }, [posKey, moved]);
  const scrollRef = useRef(null);
  // 协作链 + 固定成员筛选（两者已在 FlowBoard 互斥）
  const scopedBase = useMemo(() => {
    let list = allGroups || [];
    if (focusName) {
      list = list.filter(
        (g) => g.owner === focusName || (g.upstreams || []).some((u) => u.owner === focusName),
      );
    }
    if (pair) {
      const hit = (n) => n === pair.from || n === pair.to;
      list = list.filter(
        (g) => hit(g.owner) || (g.upstreams || []).some((u) => hit(u.owner)),
      );
    }
    return list;
  }, [allGroups, pair, focusName]);
  const groups = useMemo(() => {
    if (scope === "open") {
      return scopedBase.filter((g) => !["closed", "rejected"].includes(String(g.rep?.status || "")));
    }
    if (scope === "run") {
      return scopedBase.filter((g) => ticketState(g.rep).cls === "run");
    }
    return scopedBase;
  }, [scopedBase, scope]);
  // 按成员折叠：每个成员收成一张汇总卡，点开恢复大图
  const viewGroups = useMemo(() => {
    if (foldPhase) {
      const buckets = new Map([
        ["dev", { label: "开发", list: [] }],
        ["test", { label: "测试", list: [] }],
      ]);
      for (const g of groups) buckets.get(g.isTest ? "test" : "dev").list.push(g);
      return [...buckets.entries()]
        .filter(([, b]) => b.list.length)
        .map(([key, b]) => {
          const counts = { run: 0, wait: 0, done: 0, bad: 0 };
          for (const g of b.list) {
            const cls = ticketState(g.rep).cls;
            counts[cls] = (counts[cls] || 0) + 1;
          }
          return {
            key: `foldphase:${key}`,
            owner: b.label,
            title: `${b.list.length} 个${b.label}任务`,
            rep: { no: 0, status: "open", deliverable: [] },
            upstreams: [],
            fold: { total: b.list.length, ...counts },
          };
        });
    }
    if (!foldMembers) return groups;
    const byOwner = new Map();
    for (const g of groups) {
      const owner = g.owner || "待指派";
      if (!byOwner.has(owner)) byOwner.set(owner, []);
      byOwner.get(owner).push(g);
    }
    return [...byOwner.entries()].map(([owner, list]) => {
      const counts = { run: 0, wait: 0, done: 0, bad: 0 };
      for (const g of list) {
        const cls = ticketState(g.rep).cls;
        counts[cls] = (counts[cls] || 0) + 1;
      }
      return {
        key: `fold:${owner}`,
        owner,
        title: `${list.length} 个任务`,
        rep: { no: 0, status: "open", deliverable: [] },
        upstreams: [],
        fold: { total: list.length, ...counts },
      };
    });
  }, [groups, foldMembers, foldPhase]);
  const hiddenByScope = scopedBase.length - groups.length;
  const countOf = (k) =>
    k === "all"
      ? scopedBase.length
      : k === "open"
        ? scopedBase.filter((g) => !["closed", "rejected"].includes(String(g.rep?.status || ""))).length
        : scopedBase.filter((g) => ticketState(g.rep).cls === "run").length;
  const clampZoom = (z) => Math.min(1.4, Math.max(0.55, Math.round(z * 100) / 100));
  // 依赖层级：上游层 + 1（环用 guard 兜底）
  const levels = useMemo(() => {
    const byKey = new Map(viewGroups.map((g) => [g.key, g]));
    const depth = new Map();
    const depthOf = (g, guard = 0) => {
      if (depth.has(g.key)) return depth.get(g.key);
      if (guard > 20) return 0;
      const ups = (g.upstreams || []).filter((u) => byKey.has(u.key));
      const d = ups.length
        ? Math.max(...ups.map((u) => depthOf(byKey.get(u.key), guard + 1))) + 1
        : 0;
      depth.set(g.key, d);
      return d;
    };
    viewGroups.forEach((g) => depthOf(g));
    const map = new Map();
    viewGroups.forEach((g) => {
      const d = depth.get(g.key) || 0;
      if (!map.has(d)) map.set(d, []);
      map.get(d).push(g);
    });
    return [...map.keys()].sort((a, b) => a - b).map((d) => ({ depth: d, items: map.get(d) }));
  }, [viewGroups]);

  // 每个任务的坐标 + 每条依赖的连线（纯几何，量都不量）
  const layout = useMemo(() => {
    const pos = new Map();
    // 卡片少的列相对最多的列上下居中（不然第 2 层孤零零挂在顶上）
    const maxRows = Math.max(1, ...levels.map((l) => l.items.length));
    for (const l of levels) {
      const offset = ((maxRows - l.items.length) * (TG_CARD_H + TG_GAP_Y)) / 2;
      l.items.forEach((g, i) => {
        pos.set(g.key, {
          x: l.depth * (TG_COL_W + TG_GAP_X),
          y: TG_TOP + offset + i * (TG_CARD_H + TG_GAP_Y),
          d: l.depth,
        });
      });
    }
    const edges = [];
    for (const g of viewGroups) {
      const to = pos.get(g.key);
      if (!to) continue;
      for (const u of g.upstreams || []) {
        const from = pos.get(u.key);
        if (!from) continue;
        const x1 = from.x + TG_COL_W;
        const y1 = from.y + TG_CARD_H / 2;
        const x2 = to.x;
        const y2 = to.y + TG_CARD_H / 2;
        const dx = Math.max(28, (x2 - x1) / 2);
        edges.push({
          key: `${u.key}>${g.key}`,
          d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`,
        });
      }
    }
    const cols = levels.length;
    const rows = Math.max(1, ...levels.map((l) => l.items.length));
    const w = cols * TG_COL_W + Math.max(0, cols - 1) * TG_GAP_X;
    const h = TG_TOP + rows * TG_CARD_H + Math.max(0, rows - 1) * TG_GAP_Y + 8;
    return { pos, edges, w, h };
  }, [viewGroups, levels]);

  const posOf = useCallback(
    (g) => {
      const p = layout.pos.get(g.key);
      if (!p) return null;
      const m = moved[g.key];
      return m ? { ...p, x: p.x + m.x, y: p.y + m.y } : p;
    },
    [layout.pos, moved],
  );

  // 拖动后连线跟着节点走
  const movedEdges = useMemo(() => {
    const byKey = new Map(viewGroups.map((g) => [g.key, g]));
    const out = [];
    for (const g of viewGroups) {
      const to = posOf(g);
      if (!to) continue;
      for (const u of g.upstreams || []) {
        const up = byKey.get(u.key);
        const from = up ? posOf(up) : null;
        if (!from) continue;
        const x1 = from.x + TG_COL_W;
        const y1 = from.y + TG_CARD_H / 2;
        const x2 = to.x;
        const y2 = to.y + TG_CARD_H / 2;
        const dx = Math.max(28, (x2 - x1) / 2);
        out.push({
          key: `${u.key}>${g.key}`,
          d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`,
        });
      }
    }
    return out;
  }, [viewGroups, posOf]);

  const extraEdgePaths = useMemo(() => {
    const byKey = new Map(viewGroups.map((g) => [g.key, g]));
    return extraEdges
      .map((e) => {
        const from = byKey.get(e.from);
        const to = byKey.get(e.to);
        if (!from || !to) return null;
        const a = posOf(from);
        const b = posOf(to);
        if (!a || !b) return null;
        const x1 = a.x + TG_COL_W;
        const y1 = a.y + TG_CARD_H / 2;
        const x2 = b.x + TG_COL_W;
        const y2 = b.y + TG_CARD_H / 2;
        const dx = Math.max(28, Math.abs(x2 - x1) / 2);
        return {
          key: `${e.from}>${e.to}`,
          d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`,
        };
      })
      .filter(Boolean);
  }, [extraEdges, viewGroups, posOf]);

  const fit = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !layout.w) return;
    setZoom(clampZoom(Math.min(1, (el.clientWidth - 24) / layout.w)));
  }, [layout.w]);
  // 图比可视区宽时自动适应一次；用户手动缩放后不再强制
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el && el.clientWidth && layout.w > el.clientWidth - 24) fit();
    });
    return () => cancelAnimationFrame(raf);
  }, [layout.w, groups.length, fit]);
  const depCount = groups.reduce((n, g) => n + ((g.upstreams || []).length), 0);
  const applyExtraEdges = async () => {
    if (!runId || !extraEdges.length) return;
    const byKey = new Map(viewGroups.map((g) => [g.key, g]));
    const wanted = new Map();
    for (const e of extraEdges) {
      const from = byKey.get(e.from);
      const to = byKey.get(e.to);
      const fromKey = String(from?.rep?.taskKey || "");
      const toKey = String(to?.rep?.taskKey || "");
      if (!fromKey || !toKey || fromKey === toKey) continue;
      if (!wanted.has(toKey)) wanted.set(toKey, new Set(Array.isArray(to.rep.deps) ? to.rep.deps : []));
      wanted.get(toKey).add(fromKey);
    }
    try {
      for (const [taskKey, deps] of wanted) {
        await ask("taskSetDeps", { runId, taskKey, deps: [...deps] });
      }
      setExtraEdges([]);
      setDepMsg("已写入依赖");
      setTimeout(() => setDepMsg(""), 3000);
      await onDepsChanged?.();
    } catch (e) {
      setDepMsg(`写入失败：${String(e?.message || e)}`);
    }
  };
  const counts = groups.reduce(
    (acc, g) => {
      const c = ticketState(g.rep).cls;
      acc[c] = (acc[c] || 0) + 1;
      return acc;
    },
    {},
  );

  return (
    <div className="tg-wrap">
      <div className="tg-head">
        <b>{groups.length} 个任务</b>
        <span>{depCount ? `${depCount} 条依赖 · ${levels.length} 层` : "彼此没有依赖，可以并行"}</span>
        {pair ? <span className="tg-filter">{pair.from} → {pair.to}</span> : null}
        {focusName ? <span className="tg-filter">只看 {focusName}</span> : null}
        {connectFrom ? <span className="tg-filter">已选起点，再点一个节点连线</span> : null}
        {depMsg ? <span className="tg-filter">{depMsg}</span> : null}
        <span className="tg-legend">
          <i className="tg-lg run" />进行中 {counts.run || 0}
          <i className="tg-lg done" />待验收 {counts.done || 0}
          <i className="tg-lg wait" />待接取 {counts.wait || 0}
        </span>
      </div>

      {scopedBase.length ? (
        <div className="tg-tools">
          <div className="tg-scope">
            {[["all", "全部"], ["open", "未完成"], ["run", "进行中"]].map(([k, label]) => (
              <button
                key={k}
                className={"tg-chip" + (scope === k ? " on" : "")}
                onClick={() => setScope(k)}
              >
                {label}<i>{countOf(k)}</i>
              </button>
            ))}
          </div>
          <button
            className={"tg-chip tg-fold" + (foldMembers ? " on" : "")}
            onClick={() => {
              setFoldPhase(false);
              setFoldMembers((v) => !v);
            }}
            title="把同一成员的任务收成一张卡；点汇总卡展开"
          >
            {foldMembers ? "展开大图" : "按成员折叠"}
          </button>
          <button
            className={"tg-chip tg-fold" + (foldPhase ? " on" : "")}
            onClick={() => {
              setFoldMembers(false);
              setFoldPhase((v) => !v);
            }}
            title="按开发/测试阶段折叠任务"
          >
            {foldPhase ? "展开大图" : "按阶段折叠"}
          </button>
          <button
            className={"tg-chip" + (connectMode ? " on" : "")}
            onClick={() => {
              setConnectMode((v) => !v);
              setConnectFrom("");
            }}
            title="布局连线（仅视图，不改变任务依赖）"
          >
            {connectMode ? "结束连线" : "布局连线"}
          </button>
          {extraEdges.length ? (
            <button className="tg-chip tg-apply-deps" onClick={applyExtraEdges} disabled={!runId} title="把虚线写入账本依赖">
              应用为依赖
            </button>
          ) : null}
          {runId ? (
            <button
              className="tg-chip"
              onClick={async () => {
                try {
                  await ask("taskDepsUndo", { runId });
                  setDepMsg("已撤销上次依赖");
                  setTimeout(() => setDepMsg(""), 3000);
                  await onDepsChanged?.();
                } catch (e) {
                  setDepMsg(`撤销失败：${String(e?.message || e)}`);
                }
              }}
              title="恢复最近一次 taskSetDeps 之前的依赖"
            >
              撤销依赖
            </button>
          ) : null}
          {moveHistory.length ? (
            <button
              className="tg-chip"
              onClick={() => {
                setMoved(moveHistory[moveHistory.length - 1] || {});
                setMoveHistory((h) => h.slice(0, -1));
              }}
              title="撤销上一次节点拖动"
            >
              撤销
            </button>
          ) : null}
          {Object.keys(moved).length ? (
            <button
              className="tg-chip"
              onClick={() => {
                setMoved({});
                setMoveHistory([]);
              }}
              title="恢复自动布局"
            >
              重置布局
            </button>
          ) : null}
          {hiddenByScope > 0 ? (
            <button className="tg-hidden" onClick={() => setScope("all")}>
              已隐藏 {hiddenByScope} 个已完成 · 显示全部
            </button>
          ) : null}
          <div className="tg-zoom" role="group" aria-label="缩放">
            <button className="tg-zbtn" onClick={() => setZoom((z) => clampZoom(z - 0.1))} title="缩小">−</button>
            <button className="tg-zval" onClick={() => setZoom(1)} title="恢复 100%">{Math.round(zoom * 100)}%</button>
            <button className="tg-zbtn" onClick={() => setZoom((z) => clampZoom(z + 0.1))} title="放大">＋</button>
            <button className="tg-zbtn wide" onClick={fit} title="适应面板宽度">适应</button>
          </div>
        </div>
      ) : null}

      {!groups.length ? (
        <div className="tg-empty">
          {allGroups?.length ? (
            <>
              <b>当前筛选下没有任务</b>
              <span>清除协作链/成员筛选，或切回「全部」状态。</span>
              <button
                className="tg-empty-btn"
                onClick={() => {
                  setScope("all");
                  onClearFilters?.();
                }}
              >
                清除筛选
              </button>
            </>
          ) : (
            <>
              <b>还没有任务图</b>
              <ol>
                <li>在输入框里描述目标，让负责人拆成工单。</li>
                <li>负责人把工单指派给成员，任务就会出现在节点里。</li>
                <li>有依赖关系的任务会自动连线；点节点可以看工单详情。</li>
              </ol>
            </>
          )}
        </div>
      ) : (
        <div className="tg-scroll" ref={scrollRef}>
          <div className="tg-zoom-space" style={{ width: layout.w * zoom, height: layout.h * zoom }}>
            <div
              className="tg-canvas"
              style={{
                width: layout.w,
                height: layout.h,
                transform: `scale(${zoom})`,
                transformOrigin: "top left",
              }}
            >
            <svg className="tg-edges" width={layout.w} height={layout.h} aria-hidden="true">
              {movedEdges.map((e) => (
                <path key={e.key} d={e.d} fill="none" stroke="rgba(47,107,255,.35)" strokeWidth="1.4" strokeLinecap="round" />
              ))}
              {extraEdgePaths.map((e) => (
                <path
                  key={"x-" + e.key}
                  d={e.d}
                  className="tg-extra-edge"
                  fill="none"
                  stroke="rgba(154,91,0,.55)"
                  strokeWidth="1.3"
                  strokeDasharray="5 4"
                  style={{ pointerEvents: "stroke", cursor: "pointer" }}
                  onClick={() => setExtraEdges((list) => list.filter((x) => `${x.from}>${x.to}` !== e.key))}
                >
                  <title>布局连线（仅视图），点击删除</title>
                </path>
              ))}
            </svg>
            {levels.map((l) => (
              <div
                className="tg-col-head"
                key={"h" + l.depth}
                style={{ left: l.depth * (TG_COL_W + TG_GAP_X), top: 4, width: TG_COL_W }}
              >
                <i className="tg-col-dot" aria-hidden="true" />
                第 {l.depth + 1} 层
                <em>{l.items.length}</em>
                {l.depth === 0 ? <span>可并行</span> : null}
              </div>
            ))}
            {viewGroups.map((g) => {
              const p = posOf(g);
              if (!p) return null;
              if (g.fold) {
                return (
                  <button
                    className="tg-node fold"
                    key={g.key}
                    style={{ left: p.x, top: p.y, width: TG_COL_W, height: TG_CARD_H }}
                    onClick={() => { setFoldMembers(false); setFoldPhase(false); }}
                    title={`${g.owner} 的任务已折叠，点击展开`}
                  >
                    <span className="tg-node-top">
                      <Avatar name={g.owner || "?"} />
                      <b>{g.owner || "待指派"}</b>
                      <span className="tg-no">{g.fold.total} 个</span>
                    </span>
                    <span className="tg-node-title">{g.title} · 点击展开</span>
                    <span className="tg-node-foot">
                      {g.fold.run ? <span>进行中 {g.fold.run}</span> : null}
                      {g.fold.done ? <span>待验收 {g.fold.done}</span> : null}
                      {g.fold.wait ? <span>待接取 {g.fold.wait}</span> : null}
                      {g.fold.bad ? <span>受阻 {g.fold.bad}</span> : null}
                    </span>
                  </button>
                );
              }
              const st = ticketState(g.rep);
              const ups = g.upstreams || [];
              const files = Array.isArray(g.rep.deliverable) ? g.rep.deliverable.length : 0;
              const isFocus = !!highlightTask && String(g.rep.taskKey || "") === String(highlightTask);
              return (
                <button
                  className={"tg-node " + st.cls + (isFocus ? " focus" : "")}
                  key={g.key}
                  style={{ left: p.x, top: p.y, width: TG_COL_W, height: TG_CARD_H }}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    dragRef.current = {
                      key: g.key,
                      x: e.clientX,
                      y: e.clientY,
                      ox: moved[g.key]?.x || 0,
                      oy: moved[g.key]?.y || 0,
                      before: moved,
                    };
                    draggedRef.current = false;
                    e.currentTarget.setPointerCapture?.(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    const d = dragRef.current;
                    if (!d) return;
                    const dx = e.clientX - d.x;
                    const dy = e.clientY - d.y;
                    if (Math.abs(dx) + Math.abs(dy) > 3) draggedRef.current = true;
                    setMoved((prev) => ({ ...prev, [d.key]: { x: d.ox + dx, y: d.oy + dy } }));
                  }}
                  onPointerUp={(e) => {
                    const d = dragRef.current;
                    if (draggedRef.current && d?.before) {
                      setMoveHistory((h) => [...h, d.before].slice(-30));
                    }
                    dragRef.current = null;
                    e.currentTarget.releasePointerCapture?.(e.pointerId);
                    setTimeout(() => { draggedRef.current = false; }, 0);
                  }}
                  onClick={(e) => {
                    if (draggedRef.current) {
                      e.preventDefault();
                      e.stopPropagation();
                      return;
                    }
                    if (connectMode) {
                      if (!connectFrom) {
                        setConnectFrom(g.key);
                      } else if (connectFrom !== g.key) {
                        setExtraEdges((list) =>
                          list.some((x) => x.from === connectFrom && x.to === g.key)
                            ? list
                            : [...list, { from: connectFrom, to: g.key }],
                        );
                        setConnectFrom("");
                      }
                      return;
                    }
                    onOpen(g.rep);
                  }}
                  title={g.title}
                >
                  <span className="tg-node-top">
                    <Avatar name={g.owner || "?"} />
                    <b>{g.owner || "待指派"}</b>
                    <span className={"tg-pill " + st.cls}>{st.text}</span>
                    <span className="tg-no">{`#${g.rep.no}${g.rounds > 1 ? ` ×${g.rounds}` : ""}`}</span>
                  </span>
                  <span className="tg-node-title">{g.title || "（无标题）"}</span>
                  <span className="tg-node-foot">
                    {files ? <span>{files} 个文件</span> : null}
                    {ups.length ? <span className="tg-deps">↑ {ups.map((u) => `#${u.rep.no}`).join(" ")}</span> : null}
                    {!files && !ups.length ? <span>独立任务</span> : null}
                  </span>
                </button>
              );
            })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
/** 验收页签：通用功能验收（后端 smoke.ts 负责"起服务 → 等端口 → 打探针 → 杀进程"）
 *  2026-11-20：测试任务老卡住，根因是让模型自己拼起服务/轮询。这里把它做成
 *  配方驱动的一键验收，和「运行」并列。 */
