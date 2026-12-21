/**
 * DSH 图标（2026-11-27，L1 移植）
 *
 * 路径逐字取自 @deepseek-ai/dsh-client-ui-primitives 的 artwork：
 *   IconContextInjectionOutline / IconQuestionOutline /
 *   IconChevronDownOutline / IconChevronUpOutline
 *
 * 统一 16 的 viewBox、1px stroke、14px 默认尺寸（DisclosureRow 的 leading 是 16px 盒子，
 * CSS 再把 svg 压到 14px —— 这样并排时图标光学尺寸和 DSH 一致）。
 */
import React from 'react'

function Svg({ size = 14, className, children }) {
  return (
    <svg
      width={size}
      height={size}
      className={className}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      strokeWidth="1"
    >
      {children}
    </svg>
  )
}

export function IconChevronDown(props) {
  return (
    <Svg {...props}>
      <path
        d="M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6"
        stroke="currentColor"
      />
    </Svg>
  )
}

export function IconChevronUp(props) {
  return (
    <Svg {...props}>
      <path
        d="M12 10L8.70711 6.70711C8.31658 6.31658 7.68342 6.31658 7.29289 6.70711L4 10"
        stroke="currentColor"
      />
    </Svg>
  )
}


export function IconContext(props) {
  return (
    <Svg {...props}>
      <path
        d="M5 2.5H3.5C3.23478 2.5 2.98043 2.60536 2.79289 2.79289C2.60536 2.98043 2.5 3.23478 2.5 3.5V13.5C2.5 13.7652 2.60536 14.0196 2.79289 14.2071C2.98043 14.3946 3.23478 14.5 3.5 14.5H12.5C12.7652 14.5 13.0196 14.3946 13.2071 14.2071C13.3946 14.0196 13.5 13.7652 13.5 13.5V3.5C13.5 3.23478 13.3946 2.98043 13.2071 2.79289C13.0196 2.60536 12.7652 2.5 12.5 2.5H11"
        stroke="currentColor"
      />
      <path d="M8 0.5V7.5" stroke="currentColor" />
      <path d="M5.5 5L8 7.5L10.5 5" stroke="currentColor" />
      <path d="M5.5 11H10.5" stroke="currentColor" />
    </Svg>
  )
}

export function IconQuestion(props) {
  return (
    <Svg {...props}>
      <path
        d="M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z"
        stroke="currentColor"
      />
      <path
        d="M5.75 6.69646C5.75 6.29865 5.88196 5.90976 6.12919 5.57899C6.37643 5.24821 6.72783 4.99041 7.13896 4.83817C7.5501 4.68593 8.0025 4.6461 8.43895 4.72371C8.87541 4.80132 9.27632 4.99289 9.59099 5.27419C9.90566 5.55549 10.12 5.91388 10.2068 6.30406C10.2936 6.69423 10.249 7.09866 10.0787 7.4662C9.90843 7.83373 9.62004 8.14787 9.25003 8.36889C9.19476 8.4019 9.13803 8.43262 9.08004 8.46099C8.52566 8.73217 8 9.20817 8 9.82532"
        stroke="currentColor"
      />
      <path d="M8 10.7416V11.7416" stroke="currentColor" />
    </Svg>
  )
}





