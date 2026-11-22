/**
 * 动态标签页（2026-11-22 从 main.jsx 抽出，原 566-649 行）
 *
 * 交接 / 工具 / 代码合成一条时间线。依赖 hhmm。
 * 内容逐字复制，只加了 export。
 */
import { hhmm } from "../lib/format.js";

import { useMemo, useState } from "react";

export function FeedTab({ toolSteps, codeSteps }) {
  const [kind, setKind] = useState("all");
  // ★ 2026-11-21：交接从「动态」里去掉了 —— 它和看板右侧的「交互」面板同源
  //   （都来自工单 created_by→assignee），摆两份只会让人以为是两件事。
  //   这里只留"执行流水"：谁调了什么工具、多久、成败。
  const items = useMemo(() => {
    const rows = [];
    const codeSet = new Set(codeSteps || []);
    // codeSteps 是 toolSteps 的子集：先排除掉，否则同一笔写文件会同时以
    // 「工具」和「代码」出现两次，列表比页签计数多出一倍。
    (toolSteps || []).filter((x) => !codeSet.has(x)).forEach((x) =>
      rows.push({ k: "tool", t: String(x.ts || ""), ...x }),
    );
    (codeSteps || []).forEach((x) => rows.push({ k: "code", t: String(x.ts || ""), ...x }));
    rows.sort((a, b) => String(b.t).localeCompare(String(a.t)));
    return rows;
  }, [toolSteps, codeSteps]);
  const shown = kind === "all" ? items : items.filter((x) => x.k === kind);
  const count = (k) => (k === "all" ? items.length : items.filter((x) => x.k === k).length);

  return (
    <div className="fd-wrap">
      <div className="fd-filter">
        {[["all", "全部"], ["tool", "工具"], ["code", "代码"]].map(([k, label]) => (
          <button
            key={k}
            className={"fd-chip" + (kind === k ? " on" : "")}
            onClick={() => setKind(k)}
          >
            {label}<i>{count(k)}</i>
          </button>
        ))}
      </div>
      <div className={"fd-list" + (shown.length ? "" : " empty")}>
        {shown.length ? shown.slice(0, 200).map((x, i) => (
          <div
            className={"fd-row k-" + x.k}
            key={i}
          >
            <span className="fd-time">{hhmm(x.t)}</span>
            <span className={"fd-tag " + x.k}>
              {x.k === "tool" ? "工具" : "代码"}
            </span>
            {x.k === "tool" ? (
              <span className="fd-main">
                <b>{x.agent || "—"}</b>
                <code className="fd-code">{x.name || x.label || "工具"}</code>
                {/* 成败 + 耗时：像 CI 日志那样一眼看出哪一步慢、哪一步挂了 */}
                {x.ok === false ? (
                  <span className="fd-err">✗ 失败</span>
                ) : x.ok === true ? (
                  <span className="fd-ok">✓</span>
                ) : null}
                {x.ms > 0 ? (
                  <span className="fd-ms">{x.ms >= 1000 ? `${Math.round(x.ms / 100) / 10}s` : `${x.ms}ms`}</span>
                ) : null}
                {x.target ? <span className="fd-sub">{x.target}</span> : null}
              </span>
            ) : (
              <span className="fd-main">
                <b>{x.agent || "—"}</b>
                <span>{x.label || "修改"}</span>
                <span className="fd-sub mono">{x.target || "—"}</span>
              </span>
            )}
          </div>
        )) : (
          <p className="fd-empty">这里会实时显示成员调用的工具和代码改动（交接在看板「交互」里）。</p>
        )}
      </div>
    </div>
  );
}

/** 任务图：这些任务之间的依赖（来自工单 deps，跨轮次已按逻辑任务折叠） */
/** 任务图：按依赖层级排（来自工单 deps，跨轮次已按逻辑任务折叠） */
/**
 * 任务图（分层 DAG，2026-11-11 重做）
 *
 * 上一版用 getBoundingClientRect + ResizeObserver 量卡片位置来画连线，
 * 结果所有节点被量到同一个矩形（宽度撑满容器），图上叠成一坨。
 * 这一版**完全不算 DOM**：卡片固定尺寸、按层和序号算出坐标，
 * 连线由几何推导 —— 布局不可能再塌，滚动/换宽度也不影响。
 */
