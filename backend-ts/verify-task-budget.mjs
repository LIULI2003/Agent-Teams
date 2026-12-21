/** 工作模式规模预算。 */
import { stepBudgetForDeliverables, taskCapForRequest } from './core/taskBudget.ts'
import fs from 'node:fs'
import { runTaskGraph } from './core/orchestrator.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

check('单文件任务保持基础步数', stepBudgetForDeliverables(0) === 18)
check('四文件任务增加步数', stepBudgetForDeliverables(4) === 24)
check('八文件任务达到上限', stepBudgetForDeliverables(8) === 32)
check('步数预算有硬上限', stepBudgetForDeliverables(100) === 32)
check('测试任务有独立的最低步数', stepBudgetForDeliverables(2, 18, 32, 'test') === 40)
check('测试任务步数上限更高', stepBudgetForDeliverables(100, 18, 32, 'test') === 56)
check('短小产品需求最多四个任务', taskCapForRequest('做一个个人工作台') === 4)
check('普通新功能仍受全局上限', taskCapForRequest('做一个企业多端工作台', 12) === 12)
check('较长需求不触发 MVP 收紧', taskCapForRequest('实现'.repeat(60), 12) === 12)

const serverSource = fs.readFileSync(new URL('./server.ts', import.meta.url), 'utf8')
const orchestratorSource = fs.readFileSync(new URL('./core/orchestrator.ts', import.meta.url), 'utf8')
check(
  '任务调用接入动态步数预算',
  orchestratorSource.includes('stepBudgetForDeliverables(') &&
    orchestratorSource.includes("t.phase === 'test' ? 'test' : 'dev'") &&
    serverSource.includes('maxSteps: stepBudget'),
)
check(
  'Review 文档任务不会被系统冒烟测试替代',
  orchestratorSource.includes('reviewOnlyTask') &&
    orchestratorSource.includes("t.phase === 'test' && !reviewOnlyTask"),
)
check('规划输入带任务数量预算', serverSource.includes('maxTasks: maxRoundTasks') && serverSource.includes('preferMinimalTasks'))

let dispatchedBudget = 0
await runTaskGraph(
  [{
    id: 'budget-task',
    title: '多文件任务',
    owner: 'Qwen',
    ask: '写 8 个产物',
    deps: [],
    deliverable: Array.from({ length: 8 }, (_, i) => `src/f${i}.ts`),
  }],
  {
    workspace: process.cwd(),
    concurrency: 1,
    call: async (_owner, _ask, _persist, _busy, _cwd, _taskId, maxSteps) => {
      dispatchedBudget = maxSteps
      return { ok: true, text: 'done' }
    },
    handoffOf: () => '',
    addHandoff: () => {},
  },
)
check('多文件任务实际派发 32 步预算', dispatchedBudget === 32, String(dispatchedBudget))

console.log(`\n${failures === 0 ? '任务规模预算校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
