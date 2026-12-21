/**
 * 协同轨：调派 / 交付 / 换人（2026-12-08）
 *
 * 默认**展开**：多 agent 轮次里"谁把活派给谁、谁交付回来了"是主线索，
 * 收成一行等于把它藏起来。点标题仍可收起。
 */
import React, { useState } from 'react'
import { EVENT_LABEL } from '../../lib/output-model.js'

function lineOf(event) {
  if (event.kind === 'dispatch') return `${event.from} → ${event.to}：${event.text || '（无标题）'}`
  if (event.kind === 'deliver') return `${event.from} 交付（${event.ok ? '成功' : '失败'}）`
  if (event.kind === 'reassign') {
    const fails = Math.max(1, Number(event.attempt || 2) - 1)
    return `${event.to} 接手 ← ${event.from}（连续失败 ${fails} 次）`
  }
  return event.text || ''
}

function clockOf(at) {
  const value = Number(at || 0)
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function EventRail({ events }) {
  const [open, setOpen] = useState(true)
  const list = Array.isArray(events) ? events : []
  if (!list.length) return null
  return (
    <div className="ou-rail">
      <button
        type="button"
        className="ou-rail__head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        协同轨 · {list.length} 条{open ? '' : ` · ${lineOf(list[0])}`}
      </button>
      {open ? (
        <ul className="ou-rail__body">
          {list.map((event) => (
            <li className="ou-rail__row" key={event.key}>
              <span className="ou-rail__time">{clockOf(event.at)}</span>
              <span className="ou-rail__kind">{EVENT_LABEL[event.kind] || event.kind}</span>
              <span className="ou-rail__text">{lineOf(event)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export default EventRail
