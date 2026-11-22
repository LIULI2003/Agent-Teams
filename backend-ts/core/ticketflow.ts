/**
 * 工单状态机（纯函数，不碰数据库）。
 *
 * 为什么单独抽出来：状态流转白名单以前是 server.ts 里的一个函数，
 * 想验证「测试关卡那几条流转到底允不允许」只能把整个后端跑起来。
 * 抽成纯模块之后，流转规则可以单测，server.ts 只负责落库。
 *
 * 状态含义（任务工单）：
 *   new        新建
 *   reproduced 已复现（缺陷）
 *   assigned   已指派（AI 已接取）
 *   fixing     修复中 / 开发中
 *   testing    测试中 ←── 开发做完先到这一关，不是直接进验收
 *   verify     待验收（测试通过，等负责人确认）
 *   closed     已关闭
 *   rejected   已作废
 */

export const TICKET_STATES = [
  'new',
  'reproduced',
  'assigned',
  'fixing',
  'testing',
  'verify',
  'closed',
  'rejected',
]

/** 允许的状态流转白名单 */
const FLOW = new Set([
  'new>reproduced',
  'new>assigned',
  'new>rejected',
  'reproduced>assigned',
  'reproduced>rejected',
  'assigned>fixing',
  'assigned>closed',
  'assigned>rejected',
  // ── 测试关卡 ──
  // 开发做完不能直接进验收：先交给测试人员测一遍（testing），
  // 测过了才允许走回归/验收（verify），没过就打回开发（fixing）。
  'fixing>testing',
  'testing>verify',
  'testing>fixing',
  'testing>rejected',
  'testing>assigned',
  'assigned>testing',
  'fixing>verify',
  'fixing>rejected',
  'verify>closed',
  'verify>fixing',
  'verify>rejected',
  'rejected>new',
  'closed>fixing',
])

export function ticketStatusOk(from: string, to: string): boolean {
  if (from === to) return true
  return FLOW.has(`${from}>${to}`)
}
