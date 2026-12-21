/** 工作模式的规模预算：用产物数量和需求规模决定任务步数/任务数。 */

export function stepBudgetForDeliverables(
  deliverableCount: unknown,
  base = 18,
  cap = 32,
  phase: 'dev' | 'test' = 'dev',
): number {
  const requestedFloor = Math.max(1, Math.round(Number(base) || 18))
  const requestedCeiling = Math.max(requestedFloor, Math.round(Number(cap) || 32))
  // 测试任务需要启动进程、等就绪、跑接口和写报告，20 步左右很容易在收尾前耗尽。
  const floor = phase === 'test' ? Math.max(40, requestedFloor) : requestedFloor
  const ceiling = phase === 'test' ? Math.max(56, requestedCeiling, floor) : requestedCeiling
  const files = Math.max(0, Math.round(Number(deliverableCount) || 0))
  return Math.min(ceiling, Math.max(floor, 16 + files * 2))
}

/**
 * 短小、单产品的需求先按 MVP 拆，避免一个“个人工作台”膨胀成
 * 后端 + 前端 + 两个 Review + 测试 + 收口六条模型任务。
 */
export function taskCapForRequest(text: unknown, configured = 12): number {
  const max = Math.max(1, Math.min(24, Math.round(Number(configured) || 12)))
  const raw = String(text ?? "").replace(/\s+/g, " ").trim()
  const simple = raw.length > 0 &&
    raw.length <= 100 &&
    /做|搭建|实现|开发|创建|写|个人|工作台|看板|页面|小工具/i.test(raw) &&
    !/企业|完整|多端|重构|迁移|上线|微服务|多阶段/i.test(raw)
  return simple ? Math.min(max, 4) : max
}

