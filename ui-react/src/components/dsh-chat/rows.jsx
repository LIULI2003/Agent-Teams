/**
 * 聊天时间线的过程行（2026-12-08 对齐 Qoder 的执行块模板；2026-12-19 整块按工具种类合并）
 *
 *   ✦ 助手正文
 *   ⌄ 正在执行中 · 9 秒          ← 组头（圆圈箭头 + 计时）
 *     ✓ 读文件 3 次
 *     ✓ 思考 8 次 · 最后一句…
 *     ✕ 读取文件 · 失败 · [MEMORY.md]   ← 失败 / 正在跑的行不并进摘要，留在原位
 *   ⣿ 思考中…                     ← 底部实时行（流式遮罩）
 *
 * 行内只有：状态图标 · 名称 · 内联状态 · 一句话目标；不再挂成员/模型徽标，
 * 也不再右对齐逐行耗时（耗时只在组头出现一次）；成功行不再写「已运行」。
 * 组名用成员的标题（都是人话时），否则退回种类名词（混了多种工具 / 标题是原始工具名）。
 * 合并行点开、工具行点开，仍是完整参数/输出/思考原文。
 */
import React, { useEffect, useState } from 'react'
import { Avatar } from '../avatar.jsx'
import { MarkdownText } from '../../markdown/MarkdownText.tsx'
import { firstLine, formatDurationText } from '../../lib/chatSnapshot.js'
import { TOOL_LABEL } from '../../lib/constants.js'
import { DisclosureRow, TextShimmer, useDisclosure } from './primitives.jsx'
import { IconChevronDown, IconContext, IconQuestion } from './icons.jsx'

const MD_LABELS = {
  code: { copyLabel: '复制', copiedLabel: '已复制' },
  footnotes: '脚注',
}

/** 行首状态图标：✓ 已完成 / ○ 进行中（空心）/ ✕ 失败 / 转圈 = 工具正在跑 */
function StatusIcon({ state = 'ok', spinning = false }) {
  if (state === 'error') {
    return (
      <svg className="dsh-status" data-state="error" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  }
  if (state === 'running' && spinning) {
    return (
      <svg className="dsh-status" data-state="running" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.22" />
        <path d="M8 1.6a6.4 6.4 0 0 1 6.4 6.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  }
  if (state === 'running' || state === 'pending') {
    return (
      <svg className="dsh-status" data-state="pending" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    )
  }
  return (
    <svg className="dsh-status" data-state="ok" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M4.9 8.2l2.1 2.1 4.2-4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** 思考行：○ 思考中 · 首行摘要；展开后是完整 Markdown */
export function ReasoningRow({ node, defaultOpen = false }) {
  const { expanded, toggle } = useDisclosure(defaultOpen)
  const running = Boolean(node.running)
  const chars = String(node.text || '').length
  const summary = firstLine(node.text).replaceAll('**', '')
  const collapsed = summary ? (
    <>
      <span className="dsh-row__sep" aria-hidden="true">·</span>
      <span className="dsh-reasoning__summary" title={summary}>
        {summary}
      </span>
    </>
  ) : null
  return (
    <div
      className="dsh-reasoning"
      data-variant="think"
      data-state={running ? 'running' : 'ok'}
      data-expanded={expanded || undefined}
    >
      <DisclosureRow
        rowClassName="dsh-reasoning__row"
        leadingClassName="dsh-reasoning__leading"
        titleClassName="dsh-reasoning__title"
        icon={<StatusIcon state={running ? 'pending' : 'ok'} />}
        title={running ? '思考中' : '思考'}
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={toggle}
        collapsedContent={collapsed}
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

/**
 * CLI 成员的步骤 label 是后端拼的「CLI · <工具名>」（server.ts 的 onStepStart）：
 * 剥掉前缀，工具名再走 constants 的人话表，行里不再每行重复一遍「CLI ·」。
 * 其它来源的 label 原样不动。
 */
function rowTitle(node) {
  const raw = String(node?.label || '')
  const hit = /^CLI\s*·\s*(.+)$/.exec(raw)
  if (!hit) return raw
  const tool = String(node?.name || '').split(':').pop()
  if (/^thinking$/i.test(tool)) return '思考'
  // 只认表里自己有的键：工具名撞上 Object 原型成员（constructor / toString…）时不能把函数当标题渲染
  return Object.prototype.hasOwnProperty.call(TOOL_LABEL, tool) ? TOOL_LABEL[tool] : hit[1]
}

/** 合并行的种类：思考 / 读 / 写 / 搜 / 命令 / 联网 / 计划 / 其它（CLI 的 thinking 步骤也归到思考） */
const GROUP_NOUN = {
  thinking: '思考',
  read: '读取',
  write: '写入',
  search: '搜索',
  bash: '运行命令',
  web: '联网',
  plan: '计划',
  others: '其它工具',
}

function groupKindOf(node) {
  if (node.kind === 'reasoning') return 'thinking'
  const tool = String(node?.name || '').split(':').pop()
  if (/^thinking$/i.test(tool)) return 'thinking'
  return node.variant || 'others'
}

/** 组名能不能直接用成员标题：空标题、或者标题就是原始工具名（CLI 表里没收的 glob / grep 之类）都不是人话，组名改用种类名词 */
function titleIsHuman(node) {
  const title = rowTitle(node)
  if (!title) return false
  const tool = String(node?.name || '').split(':').pop()
  return !tool || title !== tool
}

/** 失败 / 正在跑的行不并进摘要，留在原位单独一行；其它节点（助手正文、提问…）也原样保留 */
function staysAlone(node) {
  if (node.kind === 'reasoning') return Boolean(node.running)
  if (node.kind !== 'tool-call') return true
  return node.state === 'running' || node.state === 'error'
}

/** 工具行：状态图标 · 工具名 · 运行中/失败 · 目标（命令等宽 / 文件胶囊）；成功行不再写「已运行」 */
export function ToolRow({ node, defaultOpen = false }) {
  const { expanded, toggle } = useDisclosure(defaultOpen)
  const running = node.state === 'running'
  const stateText = running ? '运行中' : node.state === 'error' ? '失败' : ''
  const bodyText = String(node.tail || node.args || node.detail || '')
  const expandable = bodyText.trim() !== ''
  const title = rowTitle(node)
  // 目标已经写在工具名里（「CLI · crush」+ 目标「crush」）就不再重复一遍
  const target = node.target && !String(title || '').includes(node.target) ? node.target : ''
  const targetKind =
    node.variant === 'read' || node.variant === 'write'
      ? 'file'
      : node.variant === 'bash' || node.variant === 'search' || node.variant === 'web'
        ? 'cmd'
        : 'text'
  const collapsed = (
    <>
      {stateText ? (
        <span className="dsh-row__state" data-state={node.state}>
          {stateText}
        </span>
      ) : null}
      {target ? (
        <>
          {stateText ? (
            <span className="dsh-row__sep" aria-hidden="true">·</span>
          ) : null}
          <span className="dsh-tool__target" data-kind={targetKind} title={target}>
            {target}
          </span>
        </>
      ) : null}
    </>
  )
  return (
    <div className="dsh-tool" data-tool={node.name} data-state={node.state}>
      <DisclosureRow
        rowClassName="dsh-tool__row"
        leadingClassName="dsh-tool__leading"
        titleClassName="dsh-tool__title"
        icon={<StatusIcon state={node.state} spinning={running} />}
        title={title}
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

/** 合并行：一个过程块里每种工具一行（数量 + 思考的最后一句），点开还是原来的逐行明细 */
function ProcessGroupRow({ kind, items, renderNode }) {
  const { expanded, toggle } = useDisclosure(false)
  const titles = new Set(items.map(rowTitle))
  const noun =
    titles.size === 1 && items.every(titleIsHuman) ? [...titles][0] : GROUP_NOUN[kind] || GROUP_NOUN.others
  const agents = [...new Set(items.map((item) => String(item?.agent || '').split('::')[0]).filter(Boolean))]
  const last = items[items.length - 1]
  // 思考原文可能落在 text（思考节点）/ target / tail / detail（CLI 的 thinking 步骤）任意一处
  const tail =
    kind === 'thinking'
      ? firstLine(String(last?.text || last?.target || last?.tail || last?.detail || '')).replaceAll('**', '').trim()
      : ''
  const title = `${noun} ${items.length} 次` + (agents.length > 1 ? ` · ${agents.join('、')}` : '')
  return (
    <div className="dsh-group" data-kind={kind} data-open={expanded || undefined}>
      <DisclosureRow
        rowClassName="dsh-group__row"
        leadingClassName="dsh-group__leading"
        titleClassName="dsh-group__title"
        icon={<StatusIcon state="ok" />}
        title={title}
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={toggle}
        collapsedContent={
          tail ? (
            <>
              <span className="dsh-row__sep" aria-hidden="true">·</span>
              <span className="dsh-group__tail" title={tail}>
                {tail}
              </span>
            </>
          ) : null
        }
      >
        <div className="dsh-group__body">{items.map((item) => renderNode(item.key))}</div>
      </DisclosureRow>
    </div>
  )
}

/**
 * 过程块里的行（2026-12-19 整合）：整块按工具种类各合一行，行数从「每步一行」降到「每种一行」；
 * 失败 / 正在跑的行不进摘要，留在原位；合并行点开还是原来的逐行明细，什么都不丢。
 * 一种工具只有一步时不套合并行，直接画那一行（省一次点击）。
 */
export function ProcessRows({ node, nodes, renderNode }) {
  const plan = []
  const groups = new Map()
  for (const key of node?.children || []) {
    const child = nodes?.[key]
    if (!child) continue
    if (staysAlone(child)) {
      plan.push({ row: child })
      continue
    }
    const kind = groupKindOf(child)
    let group = groups.get(kind)
    if (!group) {
      group = { kind, items: [] }
      groups.set(kind, group)
      plan.push({ group })
    }
    group.items.push(child)
  }
  return plan.map((entry) => {
    if (entry.row) return renderNode(entry.row.key)
    const { kind, items } = entry.group
    if (items.length === 1) return renderNode(items[0].key)
    return <ProcessGroupRow key={kind} kind={kind} items={items} renderNode={renderNode} />
  })
}

/** 上下文注入行（计划草稿等） */
export function ContextInjectionRow({ node }) {
  const { expanded, toggle } = useDisclosure(false)
  return (
    <div className="dsh-context">
      <DisclosureRow
        rowClassName="dsh-context__row"
        leadingClassName="dsh-context__leading"
        titleClassName="dsh-context__title"
        icon={<IconContext />}
        title="上下文"
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={toggle}
        collapsedContent={
          <>
            <span className="dsh-context__summary">{node.summary}</span>
            <span className="dsh-context__source">{node.source}</span>
          </>
        }
      >
        <div className="dsh-context__body">{node.content}</div>
      </DisclosureRow>
    </div>
  )
}

/** 提问行：摘要按 DSH 的口径写「提问 · 问题首行 · 1/1 已回答」 */
export function QuestionRow({ node }) {
  const { expanded, toggle } = useDisclosure(false)
  const summary = node.pending
    ? `${node.total - node.answered}/${node.total} 已回答`
    : `${node.total}/${node.total} 已回答`
  const brief = String(node.items?.[0]?.question || '').split('\n')[0]
  return (
    <div className="dsh-question">
      <DisclosureRow
        rowClassName="dsh-question__row"
        leadingClassName="dsh-question__leading"
        titleClassName="dsh-question__title"
        icon={<IconQuestion />}
        title={node.title}
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={toggle}
        collapsedContent={
          <>
            {brief ? <span className="dsh-question__brief">{brief}</span> : null}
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

/** 组头：圆圈箭头 + 「正在执行中 / 执行过程」· 计时 */
export function TurnProcessNode({ node, open, onToggle, now }) {
  const live = Boolean(node.live)
  const label = node.label || '执行过程'
  const elapsed = live
    ? node.startAt
      ? Math.max(1000, Number(now || Date.now()) - Number(node.startAt))
      : 0
    : Number(node.durationMs || 0)
  return (
    <button
      type="button"
      className="dsh-turn-process"
      data-open={open || undefined}
      data-live={live || undefined}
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
      {node.hasContent ? (
        <span className="dsh-exec-caret" aria-hidden="true">
          <IconChevronDown />
        </span>
      ) : (
        <span className="dsh-exec-caret" data-empty="true" aria-hidden="true" />
      )}
      <span className="dsh-turn-process__label">{label}</span>
      {elapsed ? (
        <>
          <span className="dsh-row__sep" aria-hidden="true">·</span>
          <span className="dsh-turn-process__duration">{formatDurationText(elapsed)}</span>
        </>
      ) : null}
    </button>
  )
}

/** 底部实时行：点阵图标 + 流式文案（思考中… / 正在调用工具…） */
export function RunningStatus({ node }) {
  const label = node.label || '思考中…'
  return (
    <div className="dsh-running" data-chat-running="">
      <span className="dsh-running__grid" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
      <TextShimmer active className="dsh-running__text">
        {label}
      </TextShimmer>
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
      <span>本轮交互</span>
      {node.durationMs ? (
        <span className="dsh-turn-tail__duration">{formatDurationText(node.durationMs)}</span>
      ) : null}
    </div>
  )
}
