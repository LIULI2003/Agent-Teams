/**
 * 计划交叉审查 / 集成任务校验（照 CrewVela plan_validation.rs，2026-11-27）
 *
 * 触发条件与原文一致：**并行实现任务 ≥2 且跨 ≥2 个 Runtime（模型）**。
 * 钉住：
 *   ① 每个实现任务必须有"另一个模型 + 依赖它"的 Review；
 *   ② 必须有集成任务依赖全部 Review；
 *   ③ 同模型多任务不触发（不误伤现有单模型团队）；
 *   ④ 角色可以从计划「角色」列取，也可以从成员档案兜底；phase=test 同样算 Review。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-plan-review.mjs
 */
import { repairPlanReviewDependencies, validateReviewGraph } from './core/planValidation.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const RUNTIME = { GLM: 'glm-5', Qwen: 'qwen-max', Kimi: 'kimi-k2', Tester: 'claude-sonnet' }
const lookup = {
  runtimeOf: (owner) => RUNTIME[owner] ?? owner,
  roleOf: (owner) => (owner === 'Tester' ? '测试' : ''),
}
const t = (id, owner, extra = {}) => ({ id, owner, deps: [], ask: `任务${id}`, ...extra })

// ① 单个实现任务：不触发
check('单实现任务不触发', validateReviewGraph([t('t1', 'GLM')], lookup).length === 0)

// ② 同模型多任务：不触发
check(
  '同模型两个实现任务不触发',
  validateReviewGraph([t('t1', 'GLM'), t('t2', 'GLM')], lookup).length === 0,
)

// ③ 跨模型两个实现任务：缺 Review + 缺集成
{
  const issues = validateReviewGraph([t('t1', 'GLM'), t('t2', 'Qwen')], lookup)
  check('跨模型并行：每个实现任务都要审查', issues.filter((x) => x.includes('缺少由不同模型')).length === 2, JSON.stringify(issues))
  check('跨模型并行：缺集成任务被拦', issues.some((x) => x.includes('集成任务')), JSON.stringify(issues))
}

// ④ 补了 Review、但没集成
{
  const tasks = [
    t('t1', 'GLM'),
    t('t2', 'Qwen'),
    t('r1', 'Kimi', { phase: 'test', deps: ['t1'] }),
    t('r2', 'Tester', { phase: 'test', deps: ['t2'] }),
  ]
  const issues = validateReviewGraph(tasks, lookup)
  check('有交叉审查、缺集成仍被拦', issues.length === 1 && issues[0].includes('集成任务'), JSON.stringify(issues))
}

// ⑤ 完整图：通过
{
  const tasks = [
    t('t1', 'GLM'),
    t('t2', 'Qwen'),
    t('r1', 'Kimi', { phase: 'test', deps: ['t1'] }),
    t('r2', 'Tester', { phase: 'test', deps: ['t2'] }),
    t('i1', 'Kimi', { role: '集成', deps: ['r1', 'r2'] }),
  ]
  check('交叉审查 + 集成依赖全部 Review：通过', validateReviewGraph(tasks, lookup).length === 0, JSON.stringify(validateReviewGraph(tasks, lookup)))
}

// ⑥ Review 和实现同模型 → 不算交叉审查
{
  const tasks = [
    t('t1', 'GLM'),
    t('t2', 'Qwen'),
    t('r1', 'GLM', { phase: 'test', deps: ['t1'] }), // 与 t1 同模型
    t('r2', 'Kimi', { phase: 'test', deps: ['t2'] }),
    t('i1', 'Kimi', { role: '集成', deps: ['r1', 'r2'] }),
  ]
  const issues = validateReviewGraph(tasks, lookup)
  check('同模型 Review 不算交叉审查', issues.some((x) => x.includes('缺少由不同模型')), JSON.stringify(issues))
}

// ⑦ 集成任务漏依赖一个 Review
{
  const tasks = [
    t('t1', 'GLM'),
    t('t2', 'Qwen'),
    t('r1', 'Kimi', { phase: 'test', deps: ['t1'] }),
    t('r2', 'Tester', { phase: 'test', deps: ['t2'] }),
    t('i1', 'Kimi', { role: '集成', deps: ['r1'] }),
  ]
  const issues = validateReviewGraph(tasks, lookup)
  check('集成漏依赖 Review 被拦', issues.some((x) => x.includes('没有依赖全部 Review') && x.includes('r2')), JSON.stringify(issues))
}

// ⑧ 角色从成员档案兜底（计划没写角色）；phase=test 无角色也算 Review
{
  const tasks = [
    t('t1', 'GLM'),
    t('t2', 'Qwen'),
    t('r1', 'Kimi', { phase: 'test', deps: ['t1'] }),
    t('r2', 'Tester', { deps: ['t2'] }), // 角色来自成员档案「测试」
    t('i1', 'Kimi', { role: '集成', deps: ['r1', 'r2'] }),
  ]
  check('角色可回退成员档案 / phase=test 仍算 Review', validateReviewGraph(tasks, lookup).length === 0, JSON.stringify(validateReviewGraph(tasks, lookup)))
}

// ⑨ 集成任务自身不能顶替 Review
{
  const tasks = [
    t('t1', 'GLM'),
    t('t2', 'Qwen'),
    t('i1', 'Kimi', { role: '集成', deps: ['t1', 't2'] }),
  ]
  const issues = validateReviewGraph(tasks, lookup)
  check('只有集成任务不够，仍要 Review', issues.filter((x) => x.includes('缺少由不同模型')).length === 2, JSON.stringify(issues))
}

// ⑩ 集成任务漏 Review 依赖：产品层直接补全，不再让模型重规划一整轮
{
  const tasks = [
    t('t1', 'GLM'),
    t('t2', 'Qwen'),
    t('r1', 'Kimi', { phase: 'test', deps: ['t1'] }),
    t('r2', 'Tester', { phase: 'test', deps: ['t2'] }),
    t('i1', 'Kimi', { role: '集成', deps: ['r1'] }),
  ]
  const markdown = [
    '| 编号 | 负责人 | 角色 | 任务 | 产出文件 | 依赖 | 验收命令 | 阶段 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    '| t1 | GLM | 后端 | 实现一 | a.ts | - | echo ok | dev |',
    '| t2 | Qwen | 前端 | 实现二 | b.ts | - | echo ok | dev |',
    '| r1 | Kimi | 测试 | 审查一 | a.md | t1 | echo ok | test |',
    '| r2 | Tester | 测试 | 审查二 | b.md | t2 | echo ok | test |',
    '| i1 | Kimi | 集成 | 收口 | c.md | r1 | echo ok | test |',
  ].join('\n')
  const repaired = repairPlanReviewDependencies(markdown, tasks, lookup)
  check('集成漏 Review 依赖可自动补全', repaired.markdown.includes('| i1 | Kimi | 集成 | 收口 | c.md | r1、r2 | echo ok | test |'), repaired.markdown)
  check('自动补全记录修复项', repaired.repairs.some((x) => x.includes('i1') && x.includes('r2')), JSON.stringify(repaired.repairs))
  const repairedTasks = tasks.map((task) => (task.id === 'i1' ? { ...task, deps: ['r1', 'r2'] } : task))
  const complete = repairPlanReviewDependencies(repaired.markdown, repairedTasks, lookup)
  check('依赖已完整时不再改写', complete.markdown === repaired.markdown && complete.repairs.length === 0)
}

// ⑪ 负责人即集成人：传 leadName 时，缺显式「集成」任务也通过（2026-12-06）
{
  const tasks = [
    t('t1', 'GLM'),
    t('t2', 'Qwen'),
    t('r1', 'Kimi', { phase: 'test', deps: ['t1'] }),
    t('r2', 'Tester', { phase: 'test', deps: ['t2'] }),
  ]
  const withLead = { ...lookup, leadName: 'GLM' }
  check('负责人即集成人：缺显式集成任务也通过', validateReviewGraph(tasks, withLead).length === 0, JSON.stringify(validateReviewGraph(tasks, withLead)))
  check('不传 leadName 时仍要求集成任务（向后兼容）', validateReviewGraph(tasks, lookup).length === 1 && validateReviewGraph(tasks, lookup)[0].includes('集成任务'))
}

console.log(`\n${failures === 0 ? '计划交叉审查校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
