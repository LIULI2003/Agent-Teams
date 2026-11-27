/**
 * DSH 基础组件（2026-11-27，L1 移植）
 *
 * 从 @deepseek-ai/dsh-client-ui-primitives 抄的两个共享件：
 *   - DisclosureRow：24px 行高 + 16px leading + 13px 标题；收起时图标 → 悬停变箭头；
 *   - TextShimmer：流式文字的一层高光扫过（真实文字保持可选中，装饰层 aria-hidden）。
 *
 * 只保留 Agent Teams 用得到的参数；组件语义/属性名与 DSH 一致，方便以后对照升级。
 */
import React, { useCallback, useState } from 'react'
import { IconChevronDown, IconChevronUp } from './icons.jsx'

/** 独立展开状态；外层 Turn 重置时传 key 重新挂载即可（DSH 同款约定） */
export function useDisclosure(initial = false) {
  const [expanded, setExpanded] = useState(initial)
  const toggle = useCallback(() => setExpanded((v) => !v), [])
  return { expanded, toggle, setExpanded }
}

export function TextShimmer({ children, active = false, className = '', contentClassName = '' }) {
  const contentCls = 'dsh-shimmer__content' + (contentClassName ? ' ' + contentClassName : '')
  return (
    <span className={'dsh-shimmer' + (className ? ' ' + className : '')} data-shimmer={active || undefined}>
      <span className={contentCls}>{children}</span>
      {active ? (
        <span className="dsh-shimmer__decoration" aria-hidden="true" inert="">
          <span className="dsh-shimmer__sweep">
            <span className={contentCls + ' dsh-shimmer__highlight'}>{children}</span>
          </span>
        </span>
      ) : null}
    </span>
  )
}

/**
 * 一行折叠头 + 展开内容。
 * @param {object} props
 * @param {React.ReactNode} props.icon 收起态图标
 * @param {React.ReactNode} props.title 标题
 * @param {boolean} props.open 受控展开
 * @param {boolean} props.expandable 是否可展开
 * @param {() => void} props.onToggle
 * @param {boolean} [props.running] 流式高光
 * @param {React.ReactNode} [props.collapsedContent] 收起时跟在标题后的摘要
 */
export function DisclosureRow({
  icon,
  title,
  open,
  expandable,
  onToggle,
  running = false,
  expandOnRowClick = false,
  previewChevron = expandable,
  keepContentWhenOpen = false,
  collapsedContent,
  headerAccessory,
  children,
  className = '',
  rowClassName = '',
  contentClassName = '',
  contentLayoutClassName = '',
  leadingClassName = '',
  chevronClassName = '',
  titleClassName = '',
}) {
  const rowExpands = expandable && expandOnRowClick
  const toggleFromLeading = (event) => {
    event.stopPropagation()
    onToggle()
  }
  const toggleFromKeyboard = (event) => {
    if (!rowExpands || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onToggle()
  }
  const collapsedLeading = previewChevron ? (
    <>
      <span className="dsh-disclosure__icon-idle">{icon}</span>
      <IconChevronDown className={(chevronClassName + ' dsh-disclosure__chevron-hover').trim()} />
    </>
  ) : (
    icon
  )
  const leading = open ? <IconChevronUp className={chevronClassName} /> : collapsedLeading
  return (
    <div className={('dsh-disclosure ' + className).trim()} data-open={open || undefined}>
      <div
        className="dsh-disclosure__header"
        data-disclosure-header=""
        data-has-accessory={!!headerAccessory || undefined}
      >
        <div
          className={('dsh-disclosure__row ' + rowClassName).trim()}
          data-disclosure-row=""
          data-expandable={rowExpands || undefined}
          role={rowExpands ? 'button' : undefined}
          tabIndex={rowExpands ? 0 : undefined}
          aria-expanded={rowExpands ? open : undefined}
          onClick={rowExpands ? onToggle : undefined}
          onKeyDown={rowExpands ? toggleFromKeyboard : undefined}
        >
          {expandable && !rowExpands ? (
            <button
              type="button"
              className={('dsh-disclosure__leading ' + leadingClassName).trim()}
              aria-label={typeof title === 'string' ? title : undefined}
              aria-expanded={open}
              onClick={toggleFromLeading}
            >
              {leading}
            </button>
          ) : (
            <span className={('dsh-disclosure__leading ' + leadingClassName).trim()}>{leading}</span>
          )}
          <TextShimmer
            active={running}
            className={contentClassName}
            contentClassName={contentLayoutClassName}
          >
            <span className={('dsh-disclosure__title ' + titleClassName).trim()}>{title}</span>
            {keepContentWhenOpen || !open ? collapsedContent : null}
          </TextShimmer>
        </div>
        {headerAccessory}
      </div>
      {open ? children : null}
    </div>
  )
}
