/**
 * DSH 风格的聊天时间线（2026-11-27，L1）
 *
 * 只接管"聊天时间线内部的行"，外面那层 Agent Teams 的壳（团队头像、成员执行卡、
 * 计划审批卡、文件区、窗口按钮）一概不动：
 *
 *   messages / reasoning / steps / questions
 *        │
 *        ├─ chatSnapshotFromThread()  ← L2 投影器（lib/chatSnapshot.js）
 *        │
 *   user → (思考 / 工具 / 提问) → assistant → 运行中
 *
 * 行组件全部是 DSH 对应物的移植（见 rows.jsx），间距/字号/折叠行为与 DSH 同源。
 */
import React, { useEffect, useMemo, useState } from 'react'
import { chatSnapshotFromThread } from '../../lib/chatSnapshot.js'
import { RoundSheet } from '../output/RoundSheet.jsx'
import {
  AssistantMessage,
  ContextInjectionRow,
  ProcessRows,
  QuestionRow,
  ReasoningRow,
  RunningStatus,
  ToolRow,
  TurnProcessNode,
  UserMessage,
} from './rows.jsx'

export function ChatTimeline({
  thread,
  questions,
  members,
  liveStreams,
  workerStreams,
  filterAuthor = '',
  showTags = false,
  onOpenLink,
  tailSlot,
  expandProcess = false,
  className = '',
}) {
  const [now, setNow] = useState(() => Date.now())
  const busy = Boolean(thread?.busy)
  useEffect(() => {
    if (!busy) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [busy])

  // 投影器里的 now 只影响"已结算耗时"，不需要每秒重算整棵树；
  // 运行中的秒数由 RunningStatus/ToolRow 自己拿着 now 走。
  const snapshot = useMemo(
    () =>
      chatSnapshotFromThread(thread, {
        questions,
        liveStreams,
        filterAuthor,
      }),
    [thread, questions, liveStreams, filterAuthor],
  )

  const memberByName = useMemo(() => {
    const map = new Map()
    for (const member of members || []) map.set(member.name, member)
    return map
  }, [members])

  const [processOpen, setProcessOpen] = useState({})
  const isProcessOpen = (node) =>
    expandProcess
    || (node.key in processOpen ? !!processOpen[node.key] : (busy && node.live ? true : !!node.open))

  const renderNode = (key) => {
    const node = snapshot.nodes[key]
    if (!node) return null
    switch (node.kind) {
      case 'user':
        return <UserMessage key={node.key} node={node} />
      case 'assistant-step':
        return (
          <AssistantMessage
            key={node.key}
            node={node}
            member={memberByName.get(node.author)}
            onOpenLink={onOpenLink}
            showTag={showTags}
          />
        )
      case 'reasoning':
        return <ReasoningRow key={node.key} node={node} />
      case 'tool-call':
        return <ToolRow key={node.key} node={node} now={now} />
      case 'round':
        return <RoundSheet key={node.key} node={node} workerStreams={workerStreams} />
      case 'context':
        return <ContextInjectionRow key={node.key} node={node} />
      case 'question':
        return <QuestionRow key={node.key} node={node} />
      case 'running':
        return (
          <React.Fragment key={node.key}>
            {tailSlot}
            <RunningStatus node={node} />
          </React.Fragment>
        )
      case 'turn-process': {
        const open = isProcessOpen(node)
        return (
          <React.Fragment key={node.key}>
            <TurnProcessNode
              node={node}
              open={open}
              now={now}
              onToggle={() => setProcessOpen((prev) => ({ ...prev, [node.key]: !open }))}
            />
            {open ? (
              <div className="dsh-turn-process__body">
                <ProcessRows node={node} nodes={snapshot.nodes} renderNode={renderNode} />
              </div>
            ) : null}
          </React.Fragment>
        )
      }
      default:
        return null
    }
  }

  if (!snapshot.entries.length) {
    return <p className="dsh-hint">还没有消息，在下面输入框里说点什么</p>
  }

  const hasRunning = snapshot.entries.some((entry) => snapshot.nodes[entry.key]?.kind === 'running')
  // 最后一轮是任务单：成员实时正文已经写进任务行，尾部那张「成员执行卡」不再单独出现
  const sheetAtTail = Boolean(snapshot.turns?.[snapshot.turns.length - 1]?.roundNode)
  return (
    <div className={('dsh-flow ' + className).trim()} data-dsh-chat-flow="">
      {snapshot.entries.map((entry) => renderNode(entry.key))}
      {hasRunning || sheetAtTail ? null : tailSlot}
    </div>
  )
}

export default ChatTimeline
