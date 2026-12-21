/**
 * 产出行：一个任务一行（2026-12-08 重排；2026-12-19 卡片改扁平行）
 *
 * 头就是一行：头像 · 名字 · 角色 · #工单号 · 状态药丸 · 标题（单行省略，悬停看全）·
 * 产物/步骤/耗时 · 箭头。体只在展开时出现 = 失败原因 / 产物清单（横排一行）/ 验收行。
 *
 * 三条是实测踩出来的：
 *   · 验收输出不默认平铺 —— 一条 `Get-ChildItem -Recurse` 的 1000 字能把整块撑爆；
 *     只有**失败**才整段给，通过时进「命令原文」开关。
 *   · 行数增减是 0 就不显示（`+0 −0` 是纯噪音）。
 *   · 原因和"没有产出文件"只说一遍。
 */
import React, { useState } from 'react'
import { Avatar } from '../avatar.jsx'
import { formatDurationText } from '../../lib/chatSnapshot.js'
import { IconChevronDown } from '../dsh-chat/icons.jsx'

const TAIL_LIMIT = 4000

function deltaText(file) {
  const added = Number(file?.added)
  const removed = Number(file?.removed)
  const hasAdd = Number.isFinite(added) && added > 0
  const hasDel = Number.isFinite(removed) && removed > 0
  if (!hasAdd && !hasDel) return null
  return { added: hasAdd ? added : 0, removed: hasDel ? removed : 0 }
}

function verifyLabel(verify) {
  if (verify.ok === true) return '验收通过'
  if (verify.ok === false) return '验收未过'
  return '验收中'
}

export function DeliverableCard({ task }) {
  const [open, setOpen] = useState(true)
  const [rawOpen, setRawOpen] = useState(false)
  if (!task) return null
  const files = Array.isArray(task.files) ? task.files : []
  const verify = task.verify || null
  const failed = Boolean(verify && verify.ok === false)
  const rawText = String(verify?.output || '')
  const rawShown = rawText.length > TAIL_LIMIT ? `…${rawText.slice(-TAIL_LIMIT)}` : rawText
  const attempts = Number(task.attempts || 1)
  return (
    <article className="ou-card" data-state={task.state}>
      <button
        type="button"
        className="ou-card__head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="ou-card__ava">
          <Avatar name={task.who || '?'} src={task.avatar} />
        </span>
        <span className="ou-card__name">{task.who || '未指派'}</span>
        {task.role ? <span className="ou-card__role">{task.role}</span> : null}
        {task.ticketNo ? <span className="ou-card__no">#{task.ticketNo}</span> : null}
        <span className="ou-card__state" data-state={task.state}>
          {task.stateLabel}
        </span>
        <span className="ou-card__title" title={task.title}>
          {task.title}
        </span>
        <span className="ou-card__meta">
          {files.length} 个产物
          {task.stepCount > 0 ? ` · ${task.stepCount} 步` : ''}
          {task.ms > 0 ? ` · ${formatDurationText(task.ms)}` : ''}
          {attempts > 1 ? ` · 第 ${attempts} 次` : ''}
        </span>
        <IconChevronDown className="ou-card__chevron" />
      </button>

      {open ? (
        <div className="ou-card__body">
          {task.reason ? <p className="ou-card__line ou-card__line--bad">{task.reason}</p> : null}

          {files.length ? (
            <ul className="ou-card__files">
              {files.map((file) => {
                const delta = deltaText(file)
                return (
                  <li className="ou-card__file" key={file.path}>
                    <span className="ou-card__path">{file.path}</span>
                    {delta ? (
                      <span className="ou-card__delta">
                        {delta.added > 0 ? (
                          <span className="ou-card__delta--add">+{delta.added}</span>
                        ) : null}
                        {delta.removed > 0 ? (
                          <span className="ou-card__delta--del">−{delta.removed}</span>
                        ) : null}
                      </span>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          ) : task.reason ? null : (
            <p className="ou-card__line ou-card__line--faint">没有产出文件</p>
          )}

          {verify ? (
            <div className="ou-card__verify" data-ok={String(verify.ok)}>
              <p className="ou-card__line">
                <span className="ou-card__verdict">{verifyLabel(verify)}</span>
                <code className="ou-card__cmd">{verify.command}</code>
              </p>

              {failed && rawText ? <pre className="ou-card__out">{rawText}</pre> : null}

              {rawText && !failed ? (
                <>
                  <button
                    type="button"
                    className="ou-card__toggle"
                    aria-expanded={rawOpen}
                    onClick={() => setRawOpen((value) => !value)}
                  >
                    命令原文 / 完整日志（{rawText.length} 字）
                  </button>
                  {rawOpen ? <pre className="ou-card__out">{rawShown}</pre> : null}
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  )
}

export default DeliverableCard
