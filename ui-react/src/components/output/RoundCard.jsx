/**
 * 多 agent 轮次：目标 → 参与人 → 任务卡 → 并发条 → 协同轨（2026-12-08 重排）
 *
 * 原来只有一行灰字（目标 · 状态 · N 个 agent · 墙钟），目标被省略号吃掉、
 * "几个 agent"只是个数字、结果好坏也看不出来。现在分三块：
 *   ① 目标整句换行显示 + 状态药丸；
 *   ② 结果拆分（有产物 / 待验收 / 未完成 / 进行中，只列非零项）；
 *   ③ 参与人花名册：头像 · 名字 · 角色 · 任务数 —— 一眼看出谁在干什么。
 *
 * 原始流水不删：chatSnapshot 仍保留这一轮的 `turn-process` 节点作为次级入口。
 */
import React from 'react'
import { formatDurationText } from '../../lib/chatSnapshot.js'
import { Avatar } from '../avatar.jsx'
import { ConcurrencyStrip } from './ConcurrencyStrip.jsx'
import { DeliverableCard } from './DeliverableCard.jsx'
import { EventRail } from './EventRail.jsx'

function AgentRoster({ agents }) {
  const list = Array.isArray(agents) ? agents : []
  if (!list.length) return null
  return (
    <ul className="ou-roster">
      {list.map((agent) => (
        <li className="ou-agent" key={agent.name} data-state={agent.state}>
          <span className="ou-agent__ava">
            <Avatar name={agent.name} src={agent.avatar} />
          </span>
          <span className="ou-agent__name">{agent.name}</span>
          {agent.role ? <span className="ou-agent__role">{agent.role}</span> : null}
          <span className="ou-agent__meta">{agent.tasks} 个任务</span>
        </li>
      ))}
    </ul>
  )
}

function RoundStats({ totals }) {
  const parts = [
    { kind: 'done', label: '有产物', value: Number(totals.done || 0) },
    { kind: 'pending', label: '待验收', value: Number(totals.pending || 0) },
    { kind: 'failed', label: '未完成', value: Number(totals.failed || 0) },
    { kind: 'running', label: '进行中', value: Number(totals.running || 0) },
  ].filter((part) => part.value > 0)
  return (
    <p className="ou-round__meta">
      <span>{Number(totals.agents || 0)} 个 agent</span>
      <span>{Number(totals.tasks || 0)} 个任务</span>
      {parts.map((part) => (
        <span className="ou-round__stat" data-kind={part.kind} key={part.kind}>
          {part.label} {part.value}
        </span>
      ))}
      <span>墙钟 {totals.wallMs > 0 ? formatDurationText(totals.wallMs) : '0 秒'}</span>
    </p>
  )
}

export function RoundCard({ node }) {
  const round = node?.round
  if (!round) return null
  const totals = round.totals || {}
  const tasks = Array.isArray(round.tasks) ? round.tasks : []
  return (
    <div className="ou-round">
      <div className="ou-round__head">
        <div className="ou-round__line">
          <span className="ou-round__goal">{round.goal || '（本轮没有目标描述）'}</span>
          <span className="ou-round__status" data-status={round.status}>
            {round.statusLabel}
          </span>
        </div>
        <RoundStats totals={totals} />
      </div>

      <AgentRoster agents={round.agents} />

      {tasks.map((task) => (
        <DeliverableCard key={task.key} task={task} />
      ))}

      <ConcurrencyStrip totals={totals} />
      <EventRail events={round.events} />
    </div>
  )
}

export default RoundCard
