/**
 * 计划生成中（2026-11-26）
 *
 * 背景：`exit_plan_mode` 的 `plan` 参数是一大段 Markdown，模型要写几十秒才收完；
 * 收完之前我们的界面什么都没有 —— 用户体感就是"审批卡出现得特别慢"。
 * DSH 的客户端会把工具调用参数**边生成边渲染**，这里照同一个思路：
 * 审批卡出现前先显示这份草稿（尾部预览），写完立刻换成正式的批准/继续规划卡。
 */
import React from 'react'

export function PlanDraftCard({ draft }) {
  const text = String(draft?.text || '')
  if (!text.trim()) return null
  const chars = Number(draft?.chars) || text.length
  return (
    <div className="plan-draft-card">
      <div className="plan-draft-head">
        <span className="dot-pulse"><i /><i /><i /></span>
        <span className="plan-draft-title">正在生成计划…</span>
        <span className="plan-draft-meta">
          {chars} 字{draft?.closed ? ' · 提交审批中' : ''}
        </span>
      </div>
      <pre className="plan-draft-body">{text.slice(-4000)}</pre>
      <div className="plan-draft-hint">写完会自动弹出「批准 / 继续规划」审批卡</div>
    </div>
  )
}

export default PlanDraftCard
