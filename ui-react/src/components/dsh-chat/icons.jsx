/**
 * DSH 图标（2026-11-27，L1 移植）
 *
 * 路径逐字取自 @deepseek-ai/dsh-client-ui-primitives 的 artwork：
 *   IconThinkOutline / IconContextInjectionOutline / IconQuestionOutline /
 *   IconChevronDownOutline / IconChevronUpOutline / IconSearchOutline /
 *   IconBrowseOutline / IconEditOutline / IconApiOutline / IconSparkle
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

export function IconThink(props) {
  return (
    <Svg {...props}>
      <path
        d="M10.2854 5.71481C12.9673 8.39663 14.1182 11.5938 12.8562 12.8559C11.5942 14.1179 8.39706 12.9669 5.71518 10.2851C3.03333 7.60323 1.88236 4.40608 3.14441 3.14403C4.40644 1.882 7.6036 3.03297 10.2854 5.71481Z"
        stroke="currentColor"
      />
      <path
        d="M10.2854 10.2851C7.6036 12.9669 4.40644 14.1179 3.14441 12.8559C1.88236 11.5938 3.03333 8.39663 5.71518 5.71481C8.39706 3.03297 11.5942 1.882 12.8562 3.14403C14.1182 4.40608 12.9673 7.60323 10.2854 10.2851Z"
        stroke="currentColor"
      />
      <path
        d="M8.86291 8.0002C8.86291 8.47549 8.47762 8.86087 8.00224 8.86087C7.52694 8.86087 7.1416 8.47549 7.1416 8.0002C7.1416 7.52485 7.52694 7.13953 8.00224 7.13953C8.47762 7.13953 8.86291 7.52485 8.86291 8.0002Z"
        fill="currentColor"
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

export function IconSearch(props) {
  return (
    <Svg {...props}>
      <path
        d="M6.58727 11.8586C9.55061 11.8586 11.9529 9.45637 11.9529 6.49304C11.9529 3.5297 9.55061 1.12744 6.58727 1.12744C3.62394 1.12744 1.22168 3.5297 1.22168 6.49304C1.22168 9.45637 3.62394 11.8586 6.58727 11.8586Z"
        stroke="currentColor"
      />
      <path d="M10.2991 10.3933L14.7783 14.8725" stroke="currentColor" />
    </Svg>
  )
}

export function IconBrowse(props) {
  return (
    <Svg {...props}>
      <path d="M4.9375 5.90295H11.0625" stroke="currentColor" />
      <path d="M4.9375 9.02991H8.27841" stroke="currentColor" />
      <path
        d="M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V13.2246C13.9996 14.0489 13.3036 14.6738 12.5 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5ZM3.5 2.32617C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H12.5C12.8004 13.6738 12.9996 13.4489 13 13.2246V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5Z"
        fill="currentColor"
      />
    </Svg>
  )
}

export function IconEdit(props) {
  return (
    <Svg {...props}>
      <path
        d="M8.85596 2.69971H4.19971C3.37141 2.69971 2.69992 3.37146 2.69971 4.19971V11.8003C2.69992 12.6285 3.37141 13.3003 4.19971 13.3003H11.8003C12.6283 13.2999 13.3001 12.6283 13.3003 11.8003V7.89893H14.3003V11.8003C14.3001 13.1806 13.1806 14.2999 11.8003 14.3003H4.19971C2.81913 14.3003 1.69992 13.1808 1.69971 11.8003V4.19971C1.69992 2.81918 2.81913 1.69971 4.19971 1.69971H8.85596V2.69971Z"
        fill="currentColor"
      />
      <path d="M7.7849 8.23878L13.888 2.13574" stroke="currentColor" />
    </Svg>
  )
}

export function IconApi(props) {
  return (
    <Svg {...props}>
      <path d="M3 4L7 8L3 12" stroke="currentColor" />
      <path d="M9 12H13" stroke="currentColor" />
    </Svg>
  )
}

export function IconSparkle(props) {
  return (
    <Svg {...props}>
      <path
        d="M5.875 3C5.875 6.33333 7.54167 8 10.875 8C7.54167 8 5.875 9.66667 5.875 13C5.875 9.66667 4.20833 8 0.875 8C4.20833 8 5.875 6.33333 5.875 3Z"
        stroke="currentColor"
      />
      <path
        d="M12.375 1.55823C12.375 3.39156 13.2917 4.30823 15.125 4.30823C13.2917 4.30823 12.375 5.22489 12.375 7.05823C12.375 5.22489 11.4583 4.30823 9.625 4.30823C11.4583 4.30823 12.375 3.39156 12.375 1.55823Z"
        stroke="currentColor"
      />
    </Svg>
  )
}
