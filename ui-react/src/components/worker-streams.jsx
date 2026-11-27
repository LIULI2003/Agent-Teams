/**
 * 接活成员的实时正文（2026-11-26，照 DSH 的流式预览）
 *
 * 以前 worker 的 delta 在聊天区被 `.filter((x) => !workerNames.has(x.nm))` 整个丢掉，
 * GLM/Qwen 只有工具行，正文要等任务结束落库才出现 —— 用户看到的就是"静默几十秒"。
 *
 * 现在每人一行实时文字（只显示当前句），点开展开最近 1200 字；
 * 不占聊天气泡、不把全文塞进对话。纯展示组件，数据来自 thread.streams 的拆分
 * （见 lib/liveStreams.js 的 splitStreams）。
 *
 * ★ 2026-11-27 新增 `closed`：任务结束（blocked / done）时后端推 `worker/closed`，
 *   卡片要停止转圈、显示「已阻塞 / 已完成」，不能任务都死了还挂着"正在写…"。
 */
import React, { useState } from 'react'
import { lastLine } from '../lib/liveStreams.js'

/** 终态标签：blocked 优先，其次 done；没有终态返回空串 */
function workerStatusLabel(closed, name) {
  const term = closed && typeof closed === 'object' ? closed[String(name || '')] : null
  const status = String(term?.status || '')
  if (status === 'blocked') return '已阻塞'
  if (status === 'done') return '已完成'
  return ''
}

export function WorkerStreams({ items, closed }) {
  const [open, setOpen] = useState({})
  const list = (items || []).filter((x) => String(x.txt || '').trim())
  if (!list.length) return null
  return (
    // 每 150ms 更新一次，不要挂 aria-live：否则读屏会被持续打断（"思考中…"由上层负责播报）
    <div className="worker-streams" role="group" aria-label="成员实时输出">
      {list.map((w) => {
        const expanded = !!open[w.nm]
        const label = workerStatusLabel(closed, w.nm)
        const blocked = label === '已阻塞'
        return (
          <div className={'worker-stream' + (expanded ? ' open' : '') + (blocked ? ' blocked' : '')} key={w.nm}>
            <button
              type="button"
              className="wstream-line"
              onClick={() => setOpen((o) => ({ ...o, [w.nm]: !o[w.nm] }))}
            >
              <b>{w.nm}</b>
              {/* 有终态就不转圈：转圈 = 还在跑，任务 end blocked 之后不能再骗人 */}
              {label ? (
                <span className={'wstream-badge' + (blocked ? ' blocked' : '')}>{label}</span>
              ) : (
                <span className="wstream-dot"><i /><i /><i /></span>
              )}
              <span className="wstream-text">{lastLine(w.txt, 120) || (label ? '没有产出正文' : '正在写…')}</span>
              <i className="wstream-caret" aria-hidden="true">{expanded ? '▴' : '▾'}</i>
            </button>
            {expanded ? <pre className="wstream-full">{String(w.txt).slice(-1200)}</pre> : null}
          </div>
        )
      })}
    </div>
  )
}

export default WorkerStreams
