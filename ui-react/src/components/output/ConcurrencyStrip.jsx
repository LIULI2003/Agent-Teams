/**
 * 三段条：墙钟 / 模型占用 / 空闲 + 峰值并发（2026-12-08）
 *
 * 模型占用是**并集**，5 个 agent 并行 60s 只算 60s，不是 300s。
 * 泳道甘特（每个 agent 一行、真实时间轴）留到 P2。
 *
 * 呈现：一行 4px 的比例线 + 一行文字（带占用率百分比）。
 */
import React from 'react'
import { formatDurationText } from '../../lib/chatSnapshot.js'

function fmt(ms) {
  const value = Number(ms || 0)
  return value > 0 ? formatDurationText(value) : '0 秒'
}

export function ConcurrencyStrip({ totals }) {
  const wall = Number(totals?.wallMs || 0)
  const busy = Number(totals?.busyMs || 0)
  const idle = Number(totals?.idleMs || 0)
  const peak = Number(totals?.peak || 0)
  const busyPct = wall > 0 ? Math.min(100, Math.max(0, Math.round((busy / wall) * 100))) : 0
  return (
    <div className="ou-strip">
      <div className="ou-strip__bar" aria-hidden="true">
        <span className="ou-strip__seg" style={{ width: `${busyPct}%` }} />
      </div>
      <p className="ou-strip__text">
        墙钟 {fmt(wall)} · 模型占用 {fmt(busy)}（{busyPct}%）· 空闲 {fmt(idle)} · 峰值并发 {peak}
      </p>
    </div>
  )
}

export default ConcurrencyStrip
