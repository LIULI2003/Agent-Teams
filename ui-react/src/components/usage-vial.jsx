/**
 * Prism 风格用量试管（2026-12-06）
 *
 * 数据接 Agent Teams 自己的 `usageStats`（token_usage 表，多数上游没回 usage，
 * 按字符估算）。试管本体已换成 obsidian-prism 的 `vial-core.js` 物理液面
 * （见 `water-vial.jsx` / `vendor/vial-core.js`）；本文件只负责取数、文案和三段占比。
 *
 * 为什么不做成「照抄」：obsidian-prism 的试管读的是 Antigravity 的配额池；
 * 本组件只显示本产品真实拥有的 API 用量，不虚构 5 小时/每周配额。
 */
import { useEffect, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { WaterVial, clampVialFill } from "./water-vial.jsx";

/** K/M/B 紧凑单位（和看板/README 口径一致，最多两位小数） */
function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000_000) return (v / 1_000_000_000).toFixed(2) + "B";
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + "M";
  if (v >= 1_000) return (v / 1_000).toFixed(1) + "K";
  return String(Math.round(v));
}

/** 三段占比归一化；没有数据时给一个能看出液面层次的默认值。 */
function sliceRatios(input, output, thinking) {
  const parts = [Number(input) || 0, Number(output) || 0, Number(thinking) || 0];
  const sum = parts.reduce((a, b) => a + b, 0);
  return sum > 0 ? parts.map((v) => v / sum) : [0.08, 0.27, 0.12];
}

/** 参考刻度：1M tokens。液面超过就满格（核心实现内部再夹到 0.95）。 */
const VIAL_SCALE = 1_000_000;
const STREAMING_MS = 2600;

export function UsageVial({ pollMs = 5000 }) {
  const [data, setData] = useState(null);
  const [streaming, setStreaming] = useState(false);
  const [hoveredSlice, setHoveredSlice] = useState(-1);
  const streamTimer = useRef(0);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    let stream = 0;
    const pulse = () => {
      if (!alive) return;
      setStreaming(true);
      clearTimeout(stream);
      stream = setTimeout(() => {
        if (alive) setStreaming(false);
      }, STREAMING_MS);
      streamTimer.current = stream;
    };
    const load = () => ask("usageStats").then((r) => {
      if (!alive || !r?.data) return;
      setData(r.data);
      pulse();
    });
    load();
    timer = setInterval(load, Math.max(2000, Number(pollMs) || 5000));
    return () => {
      alive = false;
      clearInterval(timer);
      clearTimeout(stream);
      clearTimeout(streamTimer.current);
    };
  }, [pollMs]);

  const today = data?.today || { total: 0, input: 0, output: 0, requests: 0, thinking: 0 };
  const agents = data?.agents || [];
  const total = Number(today.total) || 0;
  const fill = clampVialFill(total / VIAL_SCALE);
  const ratios = sliceRatios(today.input, today.output, today.thinking);

  const hover = (slice) => () => setHoveredSlice(slice);

  return (
    <div className="prism-vial" role="region" aria-label="用量试管">
      <div className="prism-vial-tube">
        <WaterVial
          fill={fill}
          ratios={ratios}
          streaming={streaming}
          hoveredSlice={hoveredSlice}
          maxTokens={VIAL_SCALE}
        />
      </div>
      <div className="prism-vial-body">
        <div className="prism-vial-head">
          用量试管
          <em>{data?.estimated ? "按字符估算" : "真实 usage"}</em>
        </div>
        <div className="prism-vial-total">
          {fmtTokens(total)} <small>tokens 今日</small>
        </div>
        <div className="prism-vial-rows" onMouseLeave={() => setHoveredSlice(-1)}>
          <span onMouseEnter={hover(0)} title="试管最下层色带">
            输入 <b>{fmtTokens(today.input)}</b>
          </span>
          <span onMouseEnter={hover(1)} title="试管中间色带">
            输出 <b>{fmtTokens(today.output)}</b>
          </span>
          <span onMouseEnter={hover(2)} title="试管上层色带">
            思维链 <b>{fmtTokens(today.thinking)}</b>
          </span>
          <span>请求 <b>{Number(today.requests) || 0}</b></span>
        </div>
        {agents.length ? (
          <div className="prism-vial-agents">
            {agents.slice(0, 5).map((a) => (
              <div className="prism-vial-agent" key={a.name}>
                <span>{a.name}</span>
                <i style={{ width: `${Math.max(3, Number(a.share) || 0)}%` }} />
                <em>{fmtTokens(a.tokens)}</em>
              </div>
            ))}
          </div>
        ) : (
          <p className="prism-vial-empty">还没有用量数据 · 发一条消息后这里开始统计</p>
        )}
      </div>
    </div>
  );
}

export default UsageVial;
