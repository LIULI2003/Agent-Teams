/**
 * 文件邮箱（CLI-first 的 `.agentteams/team/` 邮箱）—— 2026-12-06 改为「入口 chip + 弹层」。
 *
 * 之前直接渲染在聊天流末尾：位置像一块多出来的卡片，而且只能看、打不开。
 * 现在只在真有派单/交接/收口时，在输入框下面的工具行显示一枚 chip；
 * 点开是一个居中的邮箱面板（inbox / outbox / board），Esc 或点遮罩关闭。
 */
import React, { useEffect, useState } from 'react'
import { ask } from '../bridge.js'

function msgLabel(m) {
  const map = { task: '派单', handoff: '交接', feedback: '返工', answer: '回答', question: '提问', note: '备注' }
  return map[String(m?.type || '')] || String(m?.type || '')
}

export function MailboxView() {
  const [data, setData] = useState(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let alive = true
    ask('mailboxList', {}).then((res) => {
      if (alive && res?.data?.ok) setData(res.data)
    })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!data) return null
  const inbox = data.inbox || []
  const outbox = data.outbox || []
  const tasks = data.tasks || []
  const board = String(data.board || '').trim()
  // 没有任务、没有消息、没有 board 时，邮箱没有可看的东西 —— 不占位置。
  if (!tasks.length && !inbox.length && !outbox.length && !board) return null

  const messages = inbox.reduce((n, box) => n + (box.messages || []).length, 0)

  return (
    <>
      <button
        type="button"
        className="mailbox-chip"
        onClick={() => setOpen(true)}
        title="打开文件邮箱：派单 / 交接 / 收口"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="1.8" y="3.2" width="12.4" height="9.6" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M2.4 4.3 8 8.4l5.6-4.1" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        文件邮箱
        <b>{tasks.length}</b>
      </button>

      {open ? (
        <div className="mailbox-mask" onClick={() => setOpen(false)}>
          <div
            className="mailbox-modal"
            role="dialog"
            aria-label="文件邮箱"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mailbox-modal-head">
              <b>文件邮箱</b>
              <span>
                {tasks.length} 任务 · {messages} 条消息 · {outbox.length} 份收口
              </span>
              <button type="button" className="mailbox-close" onClick={() => setOpen(false)} aria-label="关闭">
                ✕
              </button>
            </div>
            <div className="mailbox-view">
              {board ? <pre className="mailbox-board">{board}</pre> : null}
              {inbox.map((box) => (
                <div key={box.member} className="mailbox-inbox">
                  <div className="mailbox-member">{box.member} 收件箱</div>
                  {(box.messages || []).map((m, i) => (
                    <div key={i} className={`mailbox-msg ${String(m.type || '')}`}>
                      <span className="mailbox-from">{String(m.from || '')} → {String(m.to || '')}</span>
                      <span className="mailbox-kind">{msgLabel(m)}</span>
                      <span className="mailbox-body">{String(m.body || '')}</span>
                    </div>
                  ))}
                </div>
              ))}
              {outbox.map((o) => (
                <div key={o.taskId} className="mailbox-outbox">
                  <span className="mailbox-task">{o.taskId}</span>
                  <span className="mailbox-status">{String(o.result?.status || '无')}</span>
                  <span className="mailbox-summary">{String(o.result?.summary || '')}</span>
                </div>
              ))}
              {!inbox.length && !outbox.length && !board ? <p className="mailbox-empty">邮箱里还没有消息</p> : null}
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}

export default MailboxView
