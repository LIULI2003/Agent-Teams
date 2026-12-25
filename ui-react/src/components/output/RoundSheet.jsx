/**
 * 多 agent 轮次「任务单」（2026-12-25）
 *
 * 用户原话：「多 agent 输出一起工作，看着还是太乱，而且不美观」。
 * 上一版（V3）一轮里有五种块（轮次头 / 任务行 / 并发条 / 协同轨 / 执行过程），
 * 同一件事出现三四次，「谁在跑」同时有四处。这一版只留一件事：**任务**。
 *
 *   1. 一轮一块：用户消息 → 负责人的计划 → 任务单 → 结论（顺序由 chatSnapshot 排）；
 *   2. 块里只有任务：按工单顺序固定排（**不按状态重排** —— 行会跳），每行 =
 *      标题 + 负责人 + 状态词 + 成员最新的话 + 产物；正在跑的任务，实时正文就写在自己那一行；
 *   3. 明细按需展开：点开一行才看该任务的工具流水与验收输出；验收未过 / 等谁单独标一行；
 *      原始流水由 chatSnapshot 收成一个默认收起的入口（什么都不丢）。
 *
 * 数据仍来自 lib/output-model.js 的 buildRound（归组口径不动），这里只管怎么画。
 */
import React, { useMemo, useState } from 'react'
import { formatDurationText, toolTargetOf } from '../../lib/chatSnapshot.js'
import { STATE_SYMBOL } from '../../lib/output-model.js'
import { stepHumanLabel } from '../../lib/constants.js'
import { lastLine } from '../../lib/liveStreams.js'

/** 派活 / 交回 / 换人这类记账步骤不进工具流水：负责人和状态已经在行上了 */
const ORCHESTRATION = new Set(['delegate', 'delegate_result', 'task_reassign'])
const ORCHESTRATION_KIND = new Set(['dispatch', 'deliver', 'reassign'])
/** 验收输出最多留最后这么多字（一条 `Get-ChildItem -Recurse` 的输出能有上千字） */
const OUTPUT_LIMIT = 4000

const isRunning = (step) => step?.ok === null || step?.ok === undefined
const isOrchestration = (step) =>
  ORCHESTRATION.has(String(step?.name || '')) || ORCHESTRATION_KIND.has(String(step?.kind || ''))

/** 状态词：给状态符号配的那一个词（计算层的 stateLabel 是另一套口径，这里不混用） */
function stateWord(task) {
  switch (task.state) {
    case 'running':
      return '进行中'
    case 'done':
      return '已交回'
    case 'pending':
      return '未验收'
    case 'failed':
      return task.verify?.ok === false ? '验收未过' : '交付失败'
    case 'blocked':
      return '未开始'
    case 'reassigned':
      return '已换人'
    default:
      return '未完成'
  }
}

/** 这一行需要人关注的地方：只列问题，正常状态不占地方 */
function flagsOf(task) {
  const flags = []
  const verifyFailed = task.verify?.ok === false
  if (verifyFailed) flags.push({ mark: '✕', text: '验收未过', code: task.verify.command })
  if (task.state === 'blocked') {
    // 等谁：挡路的任务按「#工单号 标题」写，不甩内部任务号
    const wait = (Array.isArray(task.blockers) ? task.blockers : [])
      .map((blocker) => blocker.label)
      .filter(Boolean)
      .join('、')
    flags.push({ mark: '–', text: wait ? `等 ${wait}` : task.reason || '被阻塞' })
    return flags
  }
  const reason = String(task.reason || '').trim()
  // 原因只在比状态词多说了东西时才单独占一行（否则「交付失败」会一行出现两次）
  if (!verifyFailed && reason && reason !== stateWord(task)) {
    const mark = task.state === 'failed' ? '✕' : task.state === 'reassigned' ? '↻' : '·'
    flags.push({ mark, text: reason })
  }
  return flags
}

/**
 * 交回那句话。账本收口的第一行是合成摘要（「✅ 标题｜产物 N 个：…」），
 * 标题已经在行首了，这里只留成员自己的话（与 output-model 的 memberLine 同一个口径）。
 */
function handText(last) {
  const full = String(last?.full || '').trim()
  const detail = String(last?.detail || '').trim()
  if (full.includes('｜产物')) return detail || full
  return full || detail
}

/** 最后一步：动作 + 目标（没有目标就只写动作，不留一个孤零零的冒号） */
function actionText(last) {
  const action = String(last?.action || '').trim()
  const detail = String(last?.detail || last?.observe || '').trim()
  if (action && detail) return `${action}：${detail}`
  return action || detail
}

/** 成员最新的话：实时正文 → 交回原文 → 最后一步 */
function sayOf(task, liveText) {
  const last = task.last || null
  if (task.state === 'running') {
    const live = lastLine(String(liveText || ''), 200)
    if (live) return { kind: 'live', label: '', text: live }
    if (last) return { kind: 'doing', label: '最后一步', text: actionText(last) }
    return { kind: 'idle', label: '', text: '已派出，还没动手' }
  }
  if (last?.kind === 'deliver') {
    const text = handText(last)
    return text ? { kind: 'hand', label: '交回', text } : null
  }
  // 被阻塞：等谁已经在下面那行说了，理由只说一遍
  if (task.state === 'blocked') return null
  if (last) {
    const text = actionText(last)
    return text ? { kind: 'doing', label: '最后一步', text } : null
  }
  return null
}

function TaskRow({ task, steps, liveText }) {
  const [open, setOpen] = useState(false)
  // task.raw 是 buildRound 收到的那张步骤表的下标，展开时按它取回原始步骤
  const raw = useMemo(
    () => (Array.isArray(task.raw) ? task.raw : []).map((index) => steps[index]).filter(Boolean),
    [task.raw, steps],
  )
  const toolSteps = raw.filter((step) => !isOrchestration(step))
  const runningStep = toolSteps.filter(isRunning).pop() || null
  const say = sayOf(task, liveText)
  const flags = flagsOf(task)
  const files = Array.isArray(task.files) ? task.files : []
  const verify = task.verify || null
  const last = task.last || null
  // 行上那句和全文不一样时（账本收口），展开体里补一份全文，什么都不丢
  const full = String(last?.full || '').trim()
  const fullText = last?.kind === 'deliver' && full && full !== say?.text ? full : ''
  const doing = runningStep ? toolTargetOf(runningStep) || stepHumanLabel(runningStep.label, runningStep.name) : ''
  const verifyOutput = String(verify?.output || '')
  const verifyShown = verifyOutput.length > OUTPUT_LIMIT ? `…${verifyOutput.slice(-OUTPUT_LIMIT)}` : verifyOutput

  return (
    <li className="ou-task" data-state={task.state} data-open={open || undefined}>
      <span className="ou-task__mark" aria-hidden="true">{STATE_SYMBOL[task.state] || '·'}</span>
      <button
        type="button"
        className="ou-task__head"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="ou-task__title" title={task.title}>{task.title}</span>
        <span className="ou-task__who">
          {task.who || '未指派'}
          {task.role ? ` · ${task.role}` : ''}
        </span>
        <span className="ou-task__state">{stateWord(task)}</span>
        <span className="ou-task__chev" aria-hidden="true">{open ? '⌄' : '›'}</span>
      </button>

      {say ? (
        <p className="ou-task__say" data-kind={say.kind}>
          {say.kind === 'live' ? <i className="ou-live-dot" aria-hidden="true" /> : null}
          {say.label ? <span className="ou-task__k">{say.label}</span> : null}
          {say.text}
        </p>
      ) : null}

      {doing ? (
        <p className="ou-task__doing">
          正在 <code>{doing}</code>
        </p>
      ) : null}

      {flags.map((flag, index) => (
        <p className="ou-task__flag" key={index}>
          <span className="ou-task__flag-mark" aria-hidden="true">{flag.mark}</span>
          {flag.text}
          {flag.code ? <code>{flag.code}</code> : null}
        </p>
      ))}

      {files.length ? (
        <p className="ou-task__files">
          {files.map((file) => {
            // 增删为 0 就不写：`+0 −0` 是纯噪音
            const added = Number(file.added) > 0 ? `+${file.added}` : ''
            const removed = Number(file.removed) > 0 ? `−${file.removed}` : ''
            const delta = [added, removed].filter(Boolean).join(' ')
            return (
              <span key={file.path}>
                {file.path}
                {delta ? <i className="ou-task__delta">{delta}</i> : null}
              </span>
            )
          })}
        </p>
      ) : null}

      {open ? (
        <div className="ou-task__body">
          {toolSteps.length ? (
            <ul className="ou-proc">
              {toolSteps.map((step, index) => {
                const target = toolTargetOf(step)
                return (
                  <li key={index} data-ok={String(step.ok)}>
                    <span className="ou-proc__mark" aria-hidden="true">
                      {isRunning(step) ? '▸' : step.ok ? '✓' : '✕'}
                    </span>
                    <span className="ou-proc__act">{stepHumanLabel(step.label, step.name)}</span>
                    <span className="ou-proc__target" title={target}>{target}</span>
                    <span className="ou-proc__ms">{step.ms > 0 ? formatDurationText(step.ms) : ''}</span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="ou-task__empty">这个任务还没有工具步骤</p>
          )}
          {verify ? (
            <div className="ou-verify" data-ok={String(verify.ok)}>
              验收命令 <code>{verify.command}</code> ·{' '}
              {verify.ok === true ? '通过' : verify.ok === false ? '未通过' : '运行中'}
              {verify.ok === false && verifyShown ? <pre className="ou-task__out">{verifyShown}</pre> : null}
            </div>
          ) : null}
          {fullText ? <pre className="ou-task__out">{fullText}</pre> : null}
        </div>
      ) : null}
    </li>
  )
}

export function RoundSheet({ node, workerStreams }) {
  const [notesOpen, setNotesOpen] = useState(false)
  const round = node?.round
  const steps = Array.isArray(node?.steps) ? node.steps : []
  // 接活成员的实时正文：按成员名对到任务行上（数据来自 thread.streams 的拆分）
  const live = useMemo(() => {
    const map = new Map()
    for (const item of Array.isArray(workerStreams) ? workerStreams : []) {
      const name = String(item?.nm || '').trim()
      if (name) map.set(name, String(item?.txt || ''))
    }
    return map
  }, [workerStreams])
  if (!round) return null

  // 按工单顺序固定排（**不按状态重排**：行一重排，刚展开的那一行就跳走了）
  const tasks = [...(Array.isArray(round.tasks) ? round.tasks : [])].sort(
    (a, b) => (Number(a.ticketNo) || 999) - (Number(b.ticketNo) || 999) || Number(a.at || 0) - Number(b.at || 0),
  )
  const totals = round.totals || {}
  const agents = Number(totals.agents || 0)
  const attention = tasks.filter((task) => flagsOf(task).length > 0).length
  const running = Boolean(node.live)
  // 负责人的过程备注：运行中给最新一条（更早的收在开关里），收口后全部收在开关里
  const remarks = Array.isArray(node.remarks) ? node.remarks : []
  const latest = running && remarks.length ? remarks[remarks.length - 1] : null
  const noteList = running ? remarks.slice(0, -1) : remarks
  const noteLabel = running ? `更早 ${noteList.length} 条 · ` : `负责人过程备注 ${noteList.length} 条 · `

  return (
    <section className="ou-round" aria-label="本轮任务">
      <header className="ou-round__head">
        {running ? <i className="ou-live-dot" aria-hidden="true" /> : null}
        <span>
          <b>{tasks.length}</b> 个任务
        </span>
        {agents ? (
          <>
            <i className="ou-round__sep" aria-hidden="true" />
            <span>{agents} 个成员</span>
          </>
        ) : null}
        <i className="ou-round__sep" aria-hidden="true" />
        <span>用时 {totals.wallMs > 0 ? formatDurationText(totals.wallMs) : '0 秒'}</span>
        {attention ? <span className="ou-round__alert">{attention} 个需要关注</span> : null}
      </header>

      <ol className="ou-round__list">
        {tasks.map((task) => (
          <TaskRow
            key={task.key}
            task={task}
            steps={steps}
            liveText={live.get(String(task.who || '')) || ''}
          />
        ))}
      </ol>

      {latest ? (
        <p className="ou-note ou-note--latest">
          <b>{latest.author}</b>
          {latest.text}
        </p>
      ) : null}
      {noteList.length ? (
        <div className="ou-notes">
          <button
            type="button"
            className="ou-notes__btn"
            aria-expanded={notesOpen}
            onClick={() => setNotesOpen((value) => !value)}
          >
            {noteLabel}
            {notesOpen ? '收起' : '展开'}
          </button>
          {notesOpen
            ? noteList.map((note) => (
                <p className="ou-note" key={note.key}>
                  <b>{note.author}</b>
                  {note.text}
                </p>
              ))
            : null}
        </div>
      ) : null}
    </section>
  )
}

export default RoundSheet
