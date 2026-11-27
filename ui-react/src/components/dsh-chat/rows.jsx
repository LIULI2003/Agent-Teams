/**
 * DSH 聊天时间线行（2026-11-27，L1 移植）
 *
 * 每个组件都能在 DSH 客户端包里找到对应物：
 *   ReasoningRow      ← ui-chat/chat/ReasoningRow.tsx
 *   TurnProcessNode   ← ui-chat/chat/TurnProcessNodeView.tsx
 *   ContextInjection  ← ui-chat/chat/ContextInjectionRow.tsx
 *   RunningStatus     ← ui-chat/chat/RunningStatus.tsx
 *   ToolRow           ← ui-tool/tool/components/ToolRow.tsx（砍掉 DSH 的 diff/terminal 专用卡）
 *   QuestionRow       ← ui-tool 的 AskQuestionCard 摘要口径
 *   UserMessage / AssistantMessage ← ui-chat/chat/MessageItem.tsx
 *
 * 与 DSH 的差异只有"数据来源"：DSH 从 ChatSnapshot 节点读，这里从投影器给的节点字段读。
 * 行高、字号、灰阶、2px 分隔点、等宽耗时、streaming 遮罩都照抄，方便并排对比。
 */
import React, { useEffect, useMemo, useState } from 'react'
import { Avatar } from '../avatar.jsx'
import { MarkdownText } from '../../markdown/MarkdownText.tsx'
import {
  formatDurationParts,
  formatDurationText,
  firstLine,
  latestCompletedParagraphFirstLine,
} from '../../lib/chatSnapshot.js'
import { DisclosureRow, TextShimmer, useDisclosure } from './primitives.jsx'
import {
  IconApi,
  IconBrowse,
  IconChevronDown,
  IconContext,
  IconEdit,
  IconQuestion,
  IconSearch,
  IconSparkle,
  IconThink,
} from './icons.jsx'

const MD_LABELS = {
  code: { copyLabel: '复制', copiedLabel: '已复制' },
  footnotes: '脚注',
}

const TOOL_ICONS = {
  search: <IconSearch />,
  read: <IconBrowse />,
  write: <IconEdit />,
  bash: <IconApi />,
  plan: <IconSparkle />,
  others: <IconSparkle />,
}

/** 思考行：收起时首行摘要 + 流式遮罩，展开后是完整 Markdown */
export function ReasoningRow({ node, defaultOpen = false }) {
  const { expanded, toggle } = useDisclosure(defaultOpen)
  const running = Boolean(node.running)
  const summaryText = running
    ? latestCompletedParagraphFirstLine(node.text) || firstLine(node.text)
    : firstLine(node.text)
  const summary = useMemo(() => summaryText.replaceAll('**', ''), [summaryText])
  const preview = !expanded && summary !== ''
  const chars = String(node.text || '').length
  const collapsed = (
    <>
      <span className="dsh-reasoning__sep" data-shimmer-decoration="" aria-hidden="true" />
      <span className="dsh-reasoning__summary" data-streaming={running || undefined}>
        <span className="dsh-reasoning__summary-text">
          <TextShimmer active={running}>{summary}</TextShimmer>
        </span>
      </span>
    </>
  )
  return (
    <div
      className="dsh-reasoning"
      data-variant="think"
      data-state={running ? 'running' : 'ok'}
      data-expanded={expanded || undefined}
      data-preview={preview || undefined}
    >
      <DisclosureRow
        rowClassName="dsh-reasoning__row"
        leadingClassName="dsh-reasoning__leading"
        titleClassName="dsh-reasoning__title"
        icon={<IconThink />}
        title="思考"
        running={running}
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={toggle}
        collapsedContent={collapsed}
        headerAccessory={
          node.agent ? <span className="dsh-reasoning__agent">{node.agent}</span> : undefined
        }
      >
        <div className="dsh-reasoning__body">
          <div className="dsh-reasoning__body-label">思考原文（{chars} 字）</div>
          <div className="dsh-reasoning__markdown">
            <MarkdownText text={String(node.text || '')} labels={MD_LABELS} />
          </div>
        </div>
      </DisclosureRow>
    </div>
  )
}

/** 工具行：图标 + 工具名 + 2px 点 + 目标 + 成员 + 等宽耗时；失败整行转红 */
export function ToolRow({ node, now, defaultOpen = false }) {
  const { expanded, toggle } = useDisclosure(defaultOpen)
  const running = node.state === 'running'
  const elapsed = node.ms
    ? node.ms
    : running && node.startedAt
      ? Math.max(1000, Number(now || Date.now()) - node.startedAt)
      : 0
  const duration = elapsed ? formatDurationText(elapsed) : ''
  const bodyText = String(node.tail || node.args || node.detail || '')
  const expandable = bodyText.trim() !== ''
  const collapsed = (
    <>
      {node.target ? (
        <>
          <span className="dsh-tool__sep" data-shimmer-decoration="" aria-hidden="true" />
          <span className="dsh-tool__summary" title={node.target}>
            <TextShimmer>{node.target}</TextShimmer>
          </span>
        </>
      ) : null}
      {node.agent ? <span className="dsh-tool__agent">{node.agent}</span> : null}
      {duration ? (
        <span className="dsh-tool__suffix">
          <span className="dsh-tool__duration">{duration}</span>
        </span>
      ) : null}
    </>
  )
  return (
    <div className="dsh-tool" data-tool={node.name} data-state={node.state}>
      <DisclosureRow
        rowClassName="dsh-tool__row"
        leadingClassName="dsh-tool__leading"
        titleClassName="dsh-tool__title"
        icon={TOOL_ICONS[node.variant] || TOOL_ICONS.others}
        title={node.label}
        running={running}
        open={expanded && expandable}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={collapsed}
      >
        <div className="dsh-tool__body">
          <div className="dsh-tool__body-label">{node.tail ? '输出' : '参数'}</div>
          <pre className="dsh-tool__output" data-error={node.state === 'error' || undefined}>
            {bodyText.length > 4000 ? '…' + bodyText.slice(-4000) : bodyText}
          </pre>
        </div>
      </DisclosureRow>
    </div>
  )
}

/** 上下文注入行（计划草稿等） */
export function ContextInjectionRow({ node }) {
  const { expanded, toggle } = useDisclosure(false)
  return (
    <div className="dsh-context">
      <DisclosureRow
        leadingClassName="dsh-context__leading"
        icon={<IconContext />}
        title="上下文"
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={toggle}
        collapsedContent={
          <>
            <span className="dsh-context__sep" data-shimmer-decoration="" aria-hidden="true" />
            <span className="dsh-context__source">{node.source}</span>
            <span className="dsh-context__sep" data-shimmer-decoration="" aria-hidden="true" />
            <span className="dsh-context__summary">{node.summary}</span>
          </>
        }
      >
        <div className="dsh-context__body">{node.content}</div>
      </DisclosureRow>
    </div>
  )
}

/** 提问行：摘要按 DSH 的口径写「提问 · 1/1 已回答」 */
export function QuestionRow({ node }) {
  const { expanded, toggle } = useDisclosure(false)
  const summary = node.pending
    ? `${node.total - node.answered}/${node.total} 已回答`
    : `${node.total}/${node.total} 已回答`
  return (
    <div className="dsh-question">
      <DisclosureRow
        icon={<IconQuestion />}
        title={node.title}
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={toggle}
        collapsedContent={
          <>
            <span className="dsh-question__sep" data-shimmer-decoration="" aria-hidden="true" />
            <span className="dsh-question__summary">{summary}</span>
          </>
        }
      >
        <div className="dsh-question__body">
          {node.items.map((item, index) => (
            <div className="dsh-question__item" key={(item.id || '') + index}>
              <p className="dsh-question__q">{item.question}</p>
              <p className="dsh-question__a" data-pending={item.status !== 'answered' || undefined}>
                {item.status === 'answered' ? item.answer : '等待回答…'}
              </p>
            </div>
          ))}
        </div>
      </DisclosureRow>
    </div>
  )
}

/** 整轮折叠：DSH 的「本次处理用时 1 分 23 秒」+ 箭头；运行中可折「更早的 N 步」 */
export function TurnProcessNode({ node, open, onToggle }) {
  const label = node.label || (node.durationMs ? '本次处理用时 ' : '本轮处理过程')
  const parts = !node.label && node.durationMs ? formatDurationParts(node.durationMs) : []
  return (
    <button
      type="button"
      className="dsh-turn-process"
      data-open={open || undefined}
      data-turn-process=""
      data-turn-process-messages={node.messageCount}
      data-turn-process-tool-calls={node.toolCallCount}
      data-turn-process-subagents={node.subagentCount}
      disabled={!node.hasContent}
      aria-expanded={node.hasContent ? open : undefined}
      onClick={(event) => {
        event.currentTarget.focus()
        onToggle()
      }}
    >
      <span className="dsh-turn-process__label">
        {label}
        {parts.map((part, index) => (
          <span className={part.numeric ? 'dsh-turn-process__duration' : undefined} key={index}>
            {part.text}
          </span>
        ))}
      </span>
      {node.hasContent ? <IconChevronDown className="dsh-turn-process__chevron" /> : null}
    </button>
  )
}

/** 运行中：分隔线 + 呼吸点 + 文案 + 秒数（每秒跳一次，不触发整棵树重渲染） */
export function RunningStatus({ node, now: nowProp }) {
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    if (node.startTime === undefined) return undefined
    const timer = setInterval(() => setTick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [node.startTime])
  const now = Number(nowProp) || tick
  const elapsed =
    node.startTime === undefined ? 0 : Math.max(1000, Number(now) - Number(node.startTime))
  const label = node.label || '正在思考…'
  return (
    <div className="dsh-running" data-chat-running="">
      <span className="dsh-running__divider" aria-hidden="true" />
      <span className="dsh-running__content">
        <span className="dsh-running__dot" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <TextShimmer active className="dsh-running__text">
          {label}
          {elapsed ? `（${formatDurationText(elapsed)}）` : ''}
        </TextShimmer>
        {(node.agents || []).slice(0, 3).map((agent) => (
          <span className="dsh-running__agent" key={agent}>
            {agent}
          </span>
        ))}
      </span>
    </div>
  )
}

/** 用户气泡（DSH MessageItem.userRow / bubble） */
export function UserMessage({ node }) {
  return (
    <div className="dsh-msg-user">
      <div className="dsh-msg-user__stack">
        <div className="dsh-msg-user__bubble">{node.text}</div>
      </div>
      {node.time ? <div className="dsh-msg-user__time">{node.time}</div> : null}
    </div>
  )
}

/** 助手消息（DSH AssistantMarkdown 的行高/字号；头像与成员名保留 Agent Teams 的） */
export function AssistantMessage({ node, member, onOpenLink, showTag = false }) {
  const text = String(node.text || '')
  return (
    <div className="dsh-msg-ai" data-streaming={node.streaming || undefined}>
      <div className="dsh-msg-ai__who">
        <Avatar name={node.author || 'AI'} src={member?.avatar} />
        <span className="dsh-msg-ai__name">{node.author || 'AI'}</span>
        {showTag && node.streaming ? <span className="dsh-msg-ai__tag">生成中</span> : null}
      </div>
      <div
        className="dsh-msg-ai__body"
        data-streaming={node.streaming || undefined}
        onClick={(event) => {
          const link = event.target?.closest?.('a[href]')
          const href = link?.getAttribute?.('href') || ''
          if (/^https?:\/\//i.test(href) && onOpenLink) {
            event.preventDefault()
            onOpenLink(href)
          }
        }}
      >
        <MarkdownText text={node.streaming ? text.slice(-2000) : text} labels={MD_LABELS} />
        {node.streaming ? <span className="dsh-msg-ai__stream-tail" aria-hidden="true" /> : null}
      </div>
      {node.time && !node.streaming ? <div className="dsh-msg-ai__time">{node.time}</div> : null}
    </div>
  )
}

/** 收尾行：整轮耗时（DSH turn-tail 的口径） */
export function TurnTail({ node }) {
  return (
    <div className="dsh-turn-tail">
      <span>本轮完成</span>
      <span className="dsh-turn-tail__duration">{formatDurationText(node.durationMs)}</span>
    </div>
  )
}
