/**
 * 物理用量试管（2026-12-06，移植 obsidian-prism `vial-core.js`）。
 *
 * 原实现 `usage-vial.jsx` 只用两段 CSS 渐变画「试管」，没有液面、气泡、倾斜；
 * 这里改为挂载 obsidian-prism 的真实 WebGL2 液面模拟（无 WebGL2 时自动退 2D），
 * 液面比例 = 今日 token / 参考刻度，三段色带 = 输入 / 输出 / 思维链。
 *
 * 授权：vial-core.js 原始版权归 RMvdesi（GPL-3.0-only），修改与署名见
 * `NOTICE` / `THIRD_PARTY_NOTICES.md`。本文件的适配层是 Agent Teams 原创代码。
 */
import { useEffect, useRef } from "react";
import { mountPhysicalWaterVial } from "../vendor/vial-core.js";

const MIN_FILL = 0.06;
const MAX_FILL = 0.95;

/** 液面比例按核心实现的 0.06~0.95 夹取，避免空管/溢出。 */
export function clampVialFill(value) {
  const n = Number(value);
  return Math.max(MIN_FILL, Math.min(MAX_FILL, Number.isFinite(n) ? n : 0));
}

/** 读当前明暗 / Prism 配色（绘制在 canvas 上，必须每帧或属性变更时同步）。 */
function readTheme() {
  const body = typeof document !== "undefined" ? document.body : null;
  return {
    isDark: Boolean(body && body.hasAttribute("data-ds-dark-theme")),
  };
}

/**
 * @param {object} props
 * @param {number} [props.fill]       液面 0~1（今日用量 / 参考刻度）
 * @param {number[]} [props.ratios]   三段占比 [输入, 输出, 思维链]
 * @param {boolean} [props.streaming] 是否处于「正在写入」的晃动状态
 * @param {number} [props.hoveredSlice] 高亮色带下标（-1 = 无）
 * @param {number} [props.maxTokens]  参考刻度（来自核心的 maxTokens）
 */
export function WaterVial({
  fill = 0.46,
  ratios = [0.08, 0.27, 0.12],
  streaming = false,
  hoveredSlice = -1,
  maxTokens = 1_000_000,
  className = "",
}) {
  const canvasRef = useRef(null);
  const apiRef = useRef(null);
  const rafRef = useRef(0);
  const reducedRef = useRef(false);
  const stateRef = useRef(null);
  stateRef.current = {
    fill: clampVialFill(fill),
    ratios,
    streaming: Boolean(streaming),
    hoveredSlice: Number.isInteger(hoveredSlice) ? hoveredSlice : -1,
    maxTokens,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof window === "undefined") return undefined;
    let disposed = false;
    let last = 0;

    const loop = (t) => {
      if (disposed) return;
      const dt = last ? (t - last) / 1000 : 0.016;
      last = t;
      try {
        apiRef.current?.step(dt);
      } catch {
        /* 单帧渲染失败不拖垮整块面板 */
      }
      if (apiRef.current?.isSettled?.()) {
        rafRef.current = 0;
        return;
      }
      rafRef.current = requestAnimationFrame(loop);
    };
    const wake = () => {
      if (disposed || rafRef.current) return;
      last = 0;
      rafRef.current = requestAnimationFrame(loop);
    };

    reducedRef.current = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

    const api = mountPhysicalWaterVial(canvas, {
      doc: document,
      win: window,
      reduceMotion: reducedRef.current,
      onWake: wake,
      getState: () => {
        const s = stateRef.current;
        const theme = readTheme();
        return {
          isDark: theme.isDark,
          fill: s.fill,
          ratios: s.ratios,
          streaming: s.streaming,
          critical: s.fill >= 0.85,
          hoveredSlice: s.hoveredSlice,
          maxTokens: s.maxTokens,
        };
      },
    });
    apiRef.current = api;
    wake();

    // 明暗 / Prism 色板切换后重绘一次；配色只影响 canvas，不影响物理状态。
    let mo = null;
    try {
      mo = new MutationObserver(wake);
      mo.observe(document.body, {
        attributes: true,
        attributeFilter: ["data-ds-dark-theme"],
      });
    } catch {
      mo = null;
    }

    return () => {
      disposed = true;
      mo?.disconnect();
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      apiRef.current = null;
      try {
        api.dispose();
      } catch {
        /* 卸载时 WebGL 上下文可能已被回收 */
      }
    };
  }, []);

  // 数据/高亮变化：把模拟从休眠里叫醒，重画并继续衰减。
  const r0 = ratios?.[0];
  const r1 = ratios?.[1];
  const r2 = ratios?.[2];
  useEffect(() => {
    apiRef.current?.wake?.();
  }, [fill, streaming, hoveredSlice, r0, r1, r2]);

  return (
    <canvas
      ref={canvasRef}
      className={`prism-vial-canvas${className ? ` ${className}` : ""}`}
      width={96}
      height={220}
      aria-hidden="true"
      data-vial-renderer="webgl2-or-2d"
    />
  );
}

export default WaterVial;
