/**
 * DSH vs Agent Teams 并排对比探针（2026-11-27）
 *
 * 左列：DSH 原始 CSS + 原始 DOM 结构（ref.css 是逐字摘录的 module CSS）
 * 右列：Agent Teams 的 dsh-chat.css / rows.jsx 实装
 *
 * 同一份内容、同一套 token，肉眼比对行高/字号/灰阶/图标/箭头/耗时字体/streaming 遮罩；
 * 下面再自动读一遍 computed style，把"看起来一样"变成可核对的数字。
 */
import React, { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/styles.css'
import '../src/markdown/typography.css'
import '../src/dsh-chat.css'
import './ref.css'
import {
  AssistantMessage,
  ReasoningRow,
  RunningStatus,
  ToolRow,
  TurnProcessNode,
  UserMessage,
} from '../src/components/dsh-chat/rows.jsx'
import { ChatTimeline } from '../src/components/dsh-chat/ChatTimeline.jsx'

const S = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', strokeWidth: 1, 'aria-hidden': true }
const IconThink = () => (
  <svg {...S}>
    <path d="M10.2854 5.71481C12.9673 8.39663 14.1182 11.5938 12.8562 12.8559C11.5942 14.1179 8.39706 12.9669 5.71518 10.2851C3.03333 7.60323 1.88236 4.40608 3.14441 3.14403C4.40644 1.882 7.6036 3.03297 10.2854 5.71481Z" stroke="currentColor" />
    <path d="M10.2854 10.2851C7.6036 12.9669 4.40644 14.1179 3.14441 12.8559C1.88236 11.5938 3.03333 8.39663 5.71518 5.71481C8.39706 3.03297 11.5942 1.882 12.8562 3.14403C14.1182 4.40608 12.9673 7.60323 10.2854 10.2851Z" stroke="currentColor" />
    <path d="M8.86291 8.0002C8.86291 8.47549 8.47762 8.86087 8.00224 8.86087C7.52694 8.86087 7.1416 8.47549 7.1416 8.0002C7.1416 7.52485 7.52694 7.13953 8.00224 7.13953C8.47762 7.13953 8.86291 7.52485 8.86291 8.0002Z" fill="currentColor" />
  </svg>
)
const IconBrowse = () => (
  <svg {...S}>
    <path d="M4.9375 5.90295H11.0625" stroke="currentColor" />
    <path d="M4.9375 9.02991H8.27841" stroke="currentColor" />
    <path d="M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V13.2246C13.9996 14.0489 13.3036 14.6738 12.5 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5ZM3.5 2.32617C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H12.5C12.8004 13.6738 12.9996 13.4489 13 13.2246V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5Z" fill="currentColor" />
  </svg>
)
const IconEdit = () => (
  <svg {...S}>
    <path d="M8.85596 2.69971H4.19971C3.37141 2.69971 2.69992 3.37146 2.69971 4.19971V11.8003C2.69992 12.6285 3.37141 13.3003 4.19971 13.3003H11.8003C12.6283 13.2999 13.3001 12.6283 13.3003 11.8003V7.89893H14.3003V11.8003C14.3001 13.1806 13.1806 14.2999 11.8003 14.3003H4.19971C2.81913 14.3003 1.69992 13.1808 1.69971 11.8003V4.19971C1.69992 2.81918 2.81913 1.69971 4.19971 1.69971H8.85596V2.69971Z" fill="currentColor" />
    <path d="M7.7849 8.23878L13.888 2.13574" stroke="currentColor" />
  </svg>
)
const IconApi = () => (
  <svg {...S}>
    <path d="M3 4L7 8L3 12" stroke="currentColor" />
    <path d="M9 12H13" stroke="currentColor" />
  </svg>
)
const IconChevronDown = (props) => (
  <svg {...S} {...props}>
    <path d="M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6" stroke="currentColor" />
  </svg>
)
const IconChevronUp = (props) => (
  <svg {...S} {...props}>
    <path d="M12 10L8.70711 6.70711C8.31658 6.31658 7.68342 6.31658 7.29289 6.70711L4 10" stroke="currentColor" />
  </svg>
)

const REF_SUMMARY = '正在分析登录页的改法，先看现有结构和校验逻辑，再决定动哪一层…'
const REF_REASON =
  '第一段：先读 Login.vue，确认表单校验和提交路径。\n第二段：把手机号校验抽成独立规则，避免和注册页重复。'

function RefTag() {
  return <span className="probe-tag">DSH 原始 CSS + DOM</span>
}
function AtTag() {
  return <span className="probe-tag">Agent Teams 实装（dsh-chat.css）</span>
}

function RefDisclosure({ icon, title, summary, streaming, expanded }) {
  return (
    <div className={'refd-root'} data-open={expanded || undefined}>
      <div className="refd-header" data-disclosure-header="">
        <div className="refd-row" data-disclosure-row="" data-expandable="">
          <span className="refd-leading">
            {expanded ? <IconChevronUp /> : <span className="refd-iconIdle">{icon}</span>}
            {expanded ? null : <IconChevronDown className="refd-chevronHover" />}
          </span>
          <span className="reft-root">
            <span className="reft-content">
              <span className="refd-title">{title}</span>
              {!expanded ? (
                <>
                  <span className="lcKema_separator" />
                  <span className="lcKema_summary" data-streaming={streaming || undefined}>
                    <span className="lcKema_summaryText">{summary}</span>
                  </span>
                </>
              ) : null}
            </span>
          </span>
        </div>
      </div>
      {expanded ? <div className="lcKema_thinkBody">{expanded}</div> : null}
    </div>
  )
}

const REASON_TEXT = REF_REASON

function Section({ id, title, hint, dsh, at }) {
  return (
    <section className="probe-section">
      <h3>
        {title}
        {hint ? <span>{hint}</span> : null}
      </h3>
      <div className="probe-pair" data-pair={id}>
        <div className="probe-col" data-side="dsh">
          <RefTag />
          {dsh}
        </div>
        <div className="probe-col at" data-side="at">
          <AtTag />
          {at}
        </div>
      </div>
    </section>
  )
}

const METRICS = [
  { id: 'reasoning', name: '思考行高', dsh: '.lcKema_root', at: '.dsh-reasoning', box: true },
  { id: 'reasoning', name: '思考行副文本字号/行高', dsh: '.lcKema_summary', at: '.dsh-reasoning__summary' },
  { id: 'reasoning', name: '思考标题颜色', dsh: '.refd-title', at: '.dsh-disclosure__title', color: true },
  { id: 'tool', name: '工具行高', dsh: '.o3BgMG_root .refd-row', at: '.dsh-tool .dsh-disclosure__row', box: true },
  { id: 'tool', name: '目标（命令）字体', dsh: '.probe-duration-dsh', at: '.dsh-tool__target[data-kind="cmd"]', font: true },
  { id: 'turn', name: '整轮折叠高度', dsh: '.l_V-RG_root', at: '.dsh-turn-process', box: true },
  { id: 'running', name: '运行中字号', dsh: '.EvIC1a_runningText', at: '.dsh-running__text' },
  { id: 'user', name: '用户气泡圆角', dsh: '.Sixlwa_bubble', at: '.dsh-msg-user__bubble', radius: true },
  { id: 'assistant', name: '助手正文行高', dsh: '.hWmORq_root', at: '.dsh-msg-ai__body' },
]

function Metrics() {
  const [rows, setRows] = useState([])
  useEffect(() => {
    const read = (side, pair, selector, kinds) => {
      const el = document.querySelector(`[data-pair="${pair}"] [data-side="${side}"] ${selector}`)
      if (!el) return '—'
      const cs = getComputedStyle(el)
      const bits = [`${cs.fontSize}/${cs.lineHeight}`]
      if (kinds?.color) bits.push(cs.color)
      if (kinds?.font) bits.push(cs.fontFamily.split(',')[0])
      if (kinds?.radius) bits.push(`radius ${cs.borderTopLeftRadius}`)
      if (kinds?.box) bits.push(`h ${Math.round(el.getBoundingClientRect().height)}px`)
      return bits.join(' · ')
    }
    setRows(
      METRICS.map((m) => {
        const left = read('dsh', m.id, m.dsh, m)
        const right = read('at', m.id, m.at, m)
        return { ...m, left, right, same: left === right && left !== '—' }
      }),
    )
  }, [])
  return (
    <div className="metrics">
      <h3>Computed style 对照（同一份 tokens，浏览器实际算出来的值）</h3>
      <table>
        <thead>
          <tr>
            <th>指标</th>
            <th>DSH 原始</th>
            <th>Agent Teams</th>
            <th>一致</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id + row.name}>
              <td>{row.name}</td>
              <td className="mono">{row.left}</td>
              <td className="mono">{row.right}</td>
              <td className={row.same ? 'ok' : 'bad'}>{row.same ? '✓' : '✗'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function App() {
  const readNode = useMemo(
    () => ({ key: 'read', kind: 'tool-call', agent: 'GLM', name: 'read', label: '读取', target: 'src/Login.vue', state: 'ok', ms: 1200, variant: 'read', args: '', tail: '' }),
    [],
  )
  const editNode = useMemo(
    () => ({ key: 'edit', kind: 'tool-call', agent: 'GLM', name: 'edit', label: '编辑', target: 'src/Login.vue', state: 'error', ms: 340, variant: 'write', args: '{"path":"src/Login.vue"}', tail: '' }),
    [],
  )
  const runNode = useMemo(
    () => ({ key: 'run', kind: 'tool-call', agent: 'Qwen', name: 'pwsh', label: '运行命令', target: 'npm test', state: 'running', ms: 0, startedAt: Date.now() - 12400, variant: 'bash', args: '', tail: 'RUNS  src/login.test.ts' }),
    [],
  )
  const turnNode = useMemo(
    () => ({ key: 'turn', kind: 'turn-process', durationMs: 83000, messageCount: 3, toolCallCount: 5, subagentCount: 0, hasContent: true }),
    [],
  )

  const fixture = useMemo(() => {
    const now = Date.now()
    const today = new Date()
    const at = (m, s = 0) => new Date(today.getFullYear(), today.getMonth(), today.getDate(), 10, m, s).getTime()
    return {
      gid: 'probe',
      group: '对比探针',
      busy: true,
      messages: [
        { id: 'p1', seq: 1, role: 'user', author: '你', text: '把登录页的手机号校验改一下，改完跑测试', time: '10:00', createdAt: new Date(at(0)).toISOString() },
        { id: 'p2', seq: 2, role: 'ai', author: 'GLM', text: '先读 Login.vue 和校验规则，再动样式。', time: '10:03', createdAt: new Date(at(3)).toISOString() },
      ],
      steps: [
        { agent: 'GLM', name: 'read', label: '读取', target: 'src/Login.vue', ok: true, ms: 1200, ts: '10:01:00', startedAt: at(1) },
        { agent: 'GLM', name: 'edit', label: '编辑', target: 'src/Login.vue', ok: false, ms: 340, ts: '10:04:00', startedAt: at(4) },
        { agent: 'Qwen', name: 'pwsh', label: '运行命令', target: 'npm test', ok: null, ms: 0, ts: '10:04:30', startedAt: now - 12400, tail: 'RUNS  src/login.test.ts' },
      ],
      reasoning: { 'GLM::main': REF_REASON },
      thinking: {},
      activity: [{ agent: 'Qwen', text: 'Qwen 正在调用工具…（12s，持续产出中）' }],
      streams: {},
      pendingPlanQuestion: null,
      tickets: [],
      workers: {},
      members: [{ name: 'GLM', avatar: '', color: '#000' }],
    }
  }, [])

  return (
    <div className="page">
      <header className="page-head">
        <h1>DSH 聊天行样式 vs Agent Teams 实装</h1>
        <p>2026-11-27 · 左：DSH 原始 module CSS + DOM；右：ui-react/src/dsh-chat.css</p>
      </header>
      <div className="legend">
        <span>
          <b>对比项</b>：行高 / 字号 / 灰色层级 / 图标 / 折叠箭头 / 耗时字体 / streaming 遮罩
        </span>
        <span>
          <b>共同输入</b>：同一份会话（思考、工具、整轮、运行中、用户、助手）
        </span>
      </div>

      <Section
        id="reasoning"
        title="思考 · 流式收起"
        hint="首行摘要 + data-streaming 右侧渐隐遮罩"
        dsh={
          <div className="lcKema_root" data-preview="" data-state="running">
            <RefDisclosure icon={<IconThink />} title="思考" summary={REF_SUMMARY} streaming />
          </div>
        }
        at={<ReasoningRow node={{ key: 'p-r1', kind: 'reasoning', agent: 'GLM', running: true, text: REF_REASON }} />}
      />

      <Section
        id="reasoning-expanded"
        title="思考 · 展开"
        hint="完整 Markdown + 22px 左缩进；右列多加「思考原文（N 字）」标签"
        dsh={
          <div className="lcKema_root" data-preview="" data-expanded="">
            <RefDisclosure icon={<IconThink />} title="思考" expanded={REASON_TEXT} />
          </div>
        }
        at={
          <ReasoningRow
            node={{ key: 'p-r2', kind: 'reasoning', agent: 'GLM', running: false, text: REF_REASON }}
            defaultOpen
          />
        }
      />

      <Section
        id="tool"
        title="工具 · 成功 / 失败 / 运行中"
        hint="图标 14px、13px 摘要、2px 分隔点、等宽耗时；失败整行转红"
        dsh={
          <div className="probe-rows">
            <div className="o3BgMG_root" data-tool="read" data-state="ok">
              <div className="refd-root">
                <div className="refd-header">
                  <div className="refd-row">
                    <span className="refd-leading"><span className="refd-iconIdle"><IconBrowse /></span></span>
                    <span className="reft-root"><span className="reft-content">
                      <span className="refd-title">读取</span>
                      <span className="o3BgMG_sep" />
                      <span className="o3BgMG_summary">src/Login.vue</span>
                      <span className="o3BgMG_summarySuffix"><span className="probe-duration-dsh" style={{ fontFamily: 'var(--ds-font-family-code)', fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-caption)' }}>1 秒</span></span>
                    </span></span>
                  </div>
                </div>
              </div>
            </div>
            <div className="o3BgMG_root" data-tool="edit" data-state="error">
              <div className="refd-root">
                <div className="refd-header">
                  <div className="refd-row">
                    <span className="refd-leading"><span className="refd-iconIdle" style={{ color: 'var(--dsw-alias-state-error-primary)' }}><IconEdit /></span></span>
                    <span className="reft-root"><span className="reft-content">
                      <span className="refd-title" style={{ color: 'var(--dsw-alias-state-error-primary)' }}>编辑</span>
                      <span className="o3BgMG_sep" />
                      <span className="o3BgMG_summary o3BgMG_errorSummary">src/Login.vue</span>
                      <span className="o3BgMG_summarySuffix"><span className="probe-duration-dsh" style={{ fontFamily: 'var(--ds-font-family-code)', fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-caption)' }}>1 秒</span></span>
                    </span></span>
                  </div>
                </div>
              </div>
            </div>
            <div className="o3BgMG_root" data-tool="pwsh" data-state="running">
              <div className="refd-root">
                <div className="refd-header">
                  <div className="refd-row">
                    <span className="refd-leading"><span className="refd-iconIdle"><IconApi /></span></span>
                    <span className="reft-root"><span className="reft-content">
                      <span className="refd-title">运行命令</span>
                      <span className="o3BgMG_sep" />
                      <span className="o3BgMG_summary">npm test</span>
                      <span className="o3BgMG_summarySuffix"><span className="probe-duration-dsh" style={{ fontFamily: 'var(--ds-font-family-code)', fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-caption)' }}>12 秒</span></span>
                    </span></span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        }
        at={
          <div className="probe-rows">
            <ToolRow node={readNode} now={Date.now()} />
            <ToolRow node={editNode} now={Date.now()} />
            <ToolRow node={runNode} now={Date.now()} />
          </div>
        }
      />

      <Section
        id="turn"
        title="整轮折叠"
        hint="33px 行高 + .5px 底边；数字段等宽"
        dsh={
          <button type="button" className="l_V-RG_root" data-turn-process="">
            <span className="l_V-RG_label">
              本次处理用时 <span className="l_V-RG_durationNumber">1</span> 分 <span className="l_V-RG_durationNumber">23</span> 秒
            </span>
            <IconChevronDown className="l_V-RG_chevron" />
          </button>
        }
        at={<TurnProcessNode node={turnNode} open={false} onToggle={() => {}} />}
      />

      <Section
        id="running"
        title="运行中"
        hint="深潜蓝 + 呼吸点 + 等宽秒数（DSH 用鲸鱼尾，这里保留 Agent Teams 的呼吸点）"
        dsh={
          <div className="EvIC1a_running">
            <span className="EvIC1a_runningDivider" />
            <span className="EvIC1a_runningContent">
              <span className="EvIC1a_runningText">正在调用工具…（12 秒）</span>
            </span>
          </div>
        }
        at={<RunningStatus node={{ key: 'p-run', kind: 'running', startTime: Date.now() - 12400, label: '正在调用工具…', agents: ['Qwen'] }} />}
      />

      <Section
        id="user"
        title="用户气泡"
        hint="右对齐、20px 圆角、10×16 内边距"
        dsh={
          <div className="Sixlwa_userRow">
            <div className="Sixlwa_userStack">
              <div className="Sixlwa_bubble">把登录页的手机号校验改一下，改完跑测试</div>
            </div>
          </div>
        }
        at={<UserMessage node={{ key: 'p-u', kind: 'user', text: '把登录页的手机号校验改一下，改完跑测试', time: '10:00' }} />}
      />

      <Section
        id="assistant"
        title="助手正文"
        hint="14px / 24px，与 DSH AssistantMarkdown 同口径"
        dsh={<div className="hWmORq_root">先读 Login.vue 和校验规则，再动样式。</div>}
        at={<AssistantMessage node={{ key: 'p-a', kind: 'assistant-step', author: 'GLM', text: '先读 Login.vue 和校验规则，再动样式。' }} />}
      />

      <Metrics />

      <div className="timeline-wrap">
        <h3>完整时间线（Agent Teams 实装 · 同一份会话）</h3>
        <div className="timeline-stage">
          <ChatTimeline thread={fixture} members={fixture.members} onOpenLink={() => {}} />
        </div>
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')).render(<App />)
