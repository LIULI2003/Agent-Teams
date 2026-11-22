/**
 * 概览卡（2026-11-22 从 main.jsx 抽出，原 5904-6176 行）
 *
 * 环形进度 + 分段统计 + 粒子动效。依赖 DialParticles、ask。
 * 内容逐字复制，只加了 export。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ask } from "../bridge.js";
import { DialParticles } from "./dial-particles.jsx";

export function OverviewCard({ cards, from, onClose }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const cardRef = useRef(null);
  const [data, setData] = useState(null);

  useEffect(() => {
    if (cardRef.current) void cardRef.current.offsetWidth; // 强制静默态提交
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const beginClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (!from) {
      onClose();
      return;
    }
    setClosing(true);
    setOpen(false);
    setTimeout(onClose, 460);
  }, [from, onClose]);

  // 用量数据：宿主就绪走 bridge，未就绪用「按模型名种子」的稳定演示数据
  useEffect(() => {
    const load = () => ask("usageStats").then((r) => r?.data && setData(r.data));
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, []);

  const seed = (s) => {
    let h = 7;
    for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) % 9973;
    return h;
  };
  const mock = (() => {
    const rows = (cards || []).map((c) => {
      const v = 8 + (seed(c.id || c.name) % 130); // K
      return { name: c.name, total: v + "K", v };
    });
    const sum = rows.reduce((a, b) => a + b.v, 0) || 1;
    rows.forEach((b) => {
      b.width = Math.max(4, Math.round((b.v / sum) * 100));
      b.share = Math.round((b.v / sum) * 100) + "%";
    });
    return { rows, sum };
  })();

  const fmt = (n) => {
    const v = Number(n) || 0;
    if (v >= 1_000_000) return (v / 1_000_000).toFixed(2) + "M";
    if (v >= 1000) return (v / 1000).toFixed(1) + "K";
    return String(v);
  };
  const live = !!data?.hasData;
  const today = data?.today || { total: 0, input: 0, output: 0, requests: 0 };
  const bars = live
    ? (data.agents || []).map((a) => ({
        name: a.name,
        total: fmt(a.tokens),
        v: a.tokens,
        width: Math.max(3, a.share || 0),
        share: (a.share || 0).toFixed(1) + "%",
        tokensText: fmt(a.tokens) + " tokens",
        // 思维链 token：推理模型的思考按输出计费，
        // 占比高说明钱主要花在"想"上而不是"写"上。
        thinking: Number(a.thinking || 0),
      }))
    : mock.rows;
  const totalText = live ? fmt(today.total) : (mock.sum >= 1000 ? (mock.sum / 1000).toFixed(2) + "K" : String(mock.sum));
  const thinkTotal = Number(today.thinking || data?.thinkingTotal || 0);
  const subtitle = live
    ? `今日 ${today.requests} 次请求 · 输入 ${fmt(today.input)} / 输出 ${fmt(today.output)}` +
      (thinkTotal > 0 ? ` · 其中思维链 ${fmt(thinkTotal)}` : "") +
      (data?.estimated ? " · 按字符估算" : "")
    : "还没有用量数据 · 发一条消息后这里开始统计";
  const HUES = [188, 152, 262, 42, 328, 210];
  const delta = live ? Number(data?.deltaPct || 0) : 0;
  const [ts, setTs] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setTs(new Date()), 3000);
    return () => clearInterval(t);
  }, []);

  // 环形计量盘分段：各模型按占比分配弧长（留 3px 段间隙）
  const R = 52;
  const CIRC = 2 * Math.PI * R;
  const segs = (() => {
    const vals = bars.map((b, i) => ({ pct: Math.max(2, b.width || 0), hue: HUES[i % HUES.length] }));
    const sum = vals.reduce((a, s) => a + s.pct, 0) || 1;
    let acc = 0;
    return vals.map((s) => {
      const len = Math.max(5, (s.pct / sum) * CIRC - 3);
      const seg = { ...s, len, off: acc };
      acc += (s.pct / sum) * CIRC;
      return seg;
    });
  })();

  // 高度贴合内容：固定高会在 body 下方留下大片空白。在展开宽度下实测内容
  // 自然高度（useLayoutEffect 保证测量发生在绘制前，静默态不闪动），行数变化时重测
  const [natH, setNatH] = useState(0);
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const prevW = el.style.width;
    const prevH = el.style.height;
    el.style.width = Math.min(400, (window.innerWidth || 1200) * 0.9) + "px";
    el.style.height = "auto";
    const h = el.offsetHeight;
    el.style.width = prevW;
    el.style.height = prevH;
    setNatH((old) => (old === h ? old : h));
  }, [bars.length]);

  // FLIP 几何：布局一次到位（固定最终矩形），生长动画全靠 GPU 合成的 transform——
  // 静默态把整卡压缩回按钮矩形（origin 左下角），展开即向「右上斜向」长大，缩回互为逆过程
  let style;
  let startT = "none";
  if (from) {
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const w = Math.min(400, vw * 0.9);
    const h = Math.min(natH || 226, vh * 0.84); // 展开高 = 内容自然高，不留底部空白
    const left = Math.max(12, Math.min(from.left, vw - w - 12));
    const top = Math.max(12, Math.min(from.top - h + 6, vh - h - 12)); // 向上生长，空间不够再下压
    style = { left, top, width: w, height: h };
    startT = `translate(${from.left - left}px, ${from.top + from.height - (top + h)}px) scale(${from.width / w}, ${from.height / h})`;
    // 圆角补偿：静默态压扁后要正好渲染出按钮的 12px 圆角（水平/垂直缩放比不同，用 slash 语法分别除）；
    // 展开态圆角与外层框架大卡（.grid，r-lg=18px）一模一样
    style.borderRadius = open
      ? "var(--r-lg)"
      : `${(12 / (from.width / w)).toFixed(2)}px / ${(12 / (from.height / h)).toFixed(2)}px`;
  }

  return (
    <div className={"ov-mask" + (closing ? " closing" : "")} onClick={beginClose}>
      <div
        ref={cardRef}
        className={"ov-card" + (open ? " open" : "")}
        style={{ ...style, transform: open ? "none" : startT, transformOrigin: "left bottom" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 静默态镜像层：与信号图标按钮外观完全一致，实现按钮原地长大的无感顶替 */}
        <span className="ov-ghost" aria-hidden="true">
          <svg className="sig-ico" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="1.6" y="9.6" width="2.6" height="4.4" rx="1.3" fill="currentColor" />
            <rect x="6.7" y="6.4" width="2.6" height="7.6" rx="1.3" fill="currentColor" />
            <rect x="11.8" y="3.2" width="2.6" height="10.8" rx="1.3" fill="currentColor" />
          </svg>
        </span>

        <header className="ov-head">
          <span className="ov-title">TOKENS 计量</span>
          <span className={"ov-live" + (live ? "" : " off")}>
            <i aria-hidden="true" />{live ? "LIVE" : "暂无数据"}
          </span>
          <button className="x ov-x" onClick={beginClose} title="关闭">✕</button>
        </header>

        <div className="ov-body">
          {/* 左：环形计量盘（60 刻度环 + 各模型分段弧 + 弧端粒子流 + 环心读数） */}
          <div className="ov-dial" aria-hidden="true">
            <svg viewBox="0 0 148 148">
              <g className="ov-ticks">
                {Array.from({ length: 60 }, (_, i) => {
                  const a = (i * 6 * Math.PI) / 180;
                  const r1 = i % 5 === 0 ? 69 : 71;
                  const r2 = 74;
                  return (
                    <line
                      key={i}
                      x1={74 + r1 * Math.sin(a)}
                      y1={74 - r1 * Math.cos(a)}
                      x2={74 + r2 * Math.sin(a)}
                      y2={74 - r2 * Math.cos(a)}
                    />
                  );
                })}
              </g>
              <g className="ov-arcs">
                {segs.map((s, i) => (
                  <circle
                    key={i}
                    cx="74"
                    cy="74"
                    r={R}
                    fill="none"
                    stroke={`hsl(${s.hue}, 85%, 46%)`}
                    strokeWidth="10"
                    strokeDasharray={`${s.len} ${CIRC - s.len}`}
                    strokeDashoffset={-s.off}
                    strokeLinecap="round"
                  />
                ))}
              </g>
            </svg>
            <DialParticles segs={segs} />
            <div className="ov-hub">
              <div className="ov-big">{totalText}</div>
              <div className="ov-hublabel">TOKENS · 今日</div>
              {data?.yesterday?.total > 0 ? (
                <div className={"ov-delta " + (delta >= 0 ? "up" : "down")}>
                  {delta >= 0 ? "▲" : "▼"} {Math.abs(delta)}% 较昨日
                </div>
              ) : (
                <div className="ov-delta flat">{live ? "今日累计" : "等待数据"}</div>
              )}
            </div>
          </div>

          {/* 右：模型清单（图例 + 名称 + 大占比 + 细进度条） */}
          <div className="ov-list">
            {bars.map((b, i) => {
              const hue = HUES[i % HUES.length];
              const pct = Math.max(3, Math.min(100, b.width || 0));
              return (
                <div className="ov-row" key={b.name} style={{ animationDelay: 400 + i * 60 + "ms" }}>
                  <div className="ov-rowtop">
                    <span className="ov-legend" style={{ "--h": hue }} />
                    <span className="ov-name">{b.name}</span>
                    <span className="ov-tokens">
                      {b.tokensText || b.total || ""}
                      {b.thinking > 0 ? (
                        <span className="ov-think" title="思维链 token（推理模型的思考，按输出计费）">
                          思 {fmt(b.thinking)}
                        </span>
                      ) : null}
                    </span>
                    <span className="ov-pct">{b.share}</span>
                  </div>
                  <div className="ov-trackbox">
                    <div className="ov-track">
                      <div className="ov-fill" style={{ width: pct + "%", "--h": hue }} />
                    </div>
                  </div>
                </div>
              );
            })}
            {!bars.length && <div className="ov-empty">暂无模型用量数据</div>}
          </div>
        </div>

        <footer className="ov-foot">
          <span>{subtitle}</span>
          <span className="ov-time">UPDATED {ts.toLocaleTimeString("zh-CN", { hour12: false })}</span>
        </footer>
      </div>
    </div>
  );
}


/** 身份库（独立面板）：身份卡 = 一段可复用的角色设定 */
/**
 * 内嵌终端（2026-11-06）
 *
 * 用户要求：终端不是弹窗，要贴在「文件 / 代码」区域下方。
 * 所以这里只做内容，不带遮罩、不带 sheet —— 由 stage-pane 决定它挂在哪。
 */
