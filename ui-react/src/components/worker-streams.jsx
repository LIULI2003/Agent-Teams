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
import React, { useEffect, useState } from 'react'
import { lastLine } from '../lib/liveStreams.js'

/** 终态标签：blocked 优先，其次 done；没有终态返回空串 */
function workerStatusLabel(closed, name) {
  const term = closed && typeof closed === 'object' ? closed[String(name || '')] : null
  const status = String(term?.status || '')
  if (status === 'blocked') return '已阻塞'
  if (status === 'done') return '已完成'
  return ''
}

/** 成员首字母 + 稳定色相：不依赖头像资源也能一眼区分 GLM/Qwen/kimi */
function agentInitial(name) {
  return String(name || '?').trim().slice(0, 1).toUpperCase() || '?'
}
function agentTone(name) {
  const text = String(name || '')
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0
  return hash % 5
}

/** 成员头像：优先用 AI 管理里配置的真实头像，没配/加载失败再退回首字母。 */
function WorkerAvatar({ name, src }) {
  const [bad, setBad] = useState(false)
  useEffect(() => setBad(false), [src])
  const ok = src && !bad
  if (ok) {
    return (
      <span className="wstream-avatar img" aria-hidden="true">
        <img src={src} alt="" draggable={false} loading="lazy" onError={() => setBad(true)} />
      </span>
    )
  }
  const toneClass = ["tone", agentTone(name)].join("-")
  return (
    <span className={`wstream-avatar ${toneClass}`} aria-hidden="true">
      {agentInitial(name)}
    </span>
  )
}

export function WorkerStreams({ items, closed, members = [] }) {
  const [open, setOpen] = useState({})
  const list = (items || []).filter((x) => String(x.txt || '').trim())
  if (!list.length) return null
  const memberByName = new Map(
    (members || []).filter(Boolean).map((m) => [String(m.name || ''), m]),
  )
  return (
    // 每 150ms 更新一次，不要挂 aria-live：否则读屏会被持续打断（"思考中…"由上层负责播报）
    <div className="worker-streams" role="group" aria-label="成员实时输出">
      {list.map((w) => {
        const expanded = !!open[w.nm]
        const member = memberByName.get(String(w.nm || ''))
        const label = workerStatusLabel(closed, w.nm)
        const blocked = label === '已阻塞'
        const done = label === '已完成'
        return (
          <div
            className={'worker-stream' + (expanded ? ' open' : '') + (blocked ? ' blocked' : '') + (done ? ' done' : '')}
            key={w.nm}
            data-agent={w.nm}
          >
            <button
              type="button"
              className="wstream-line"
              aria-expanded={expanded}
              onClick={() => setOpen((o) => ({ ...o, [w.nm]: !o[w.nm] }))}
            >
              <WorkerAvatar name={w.nm} src={member?.avatar} />
              <b className="wstream-name">{w.nm}</b>
              {member?.role ? <span className="wstream-role">{member.role}</span> : null}
              {label ? (
                <span className={'wstream-badge' + (blocked ? ' blocked' : '')}>
                  <i className="wstream-status-dot" aria-hidden="true" />
                  {label}
                </span>
              ) : (
                <span className="wstream-dot"><i /><i /><i /></span>
              )}
              <span className="wstream-text">{lastLine(w.txt, 120) || (label ? '没有产出正文' : '正在写…')}</span>
              <span className="wstream-hint" aria-hidden="true">{expanded ? '收起' : '详情'}</span>
              <i className="wstream-caret" aria-hidden="true">▾</i>
            </button>
            {expanded ? <pre className="wstream-full">{String(w.txt).slice(-1200)}</pre> : null}
          </div>
        )
      })}
    </div>
  )
}

export default WorkerStreams
