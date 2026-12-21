/**
 * 依赖推导回归（2026-12-06）
 *
 * 产品要求：成员按任务并行，但**不能靠写死的角色规则**拆依赖——那早晚会错。
 * 这里钉住「只保留有证据的数据依赖」：
 *   · 任务声明 `needs` 或说明/验收里出现上游产物 → 降为文件级依赖；
 *   · 没有证据的任务级 deps → 拆掉（契约由批准时冻结的契约承载）；
 *   · 同成员 / 显式文件依赖 / 测试任务 → 保留。
 *
 * 用法：node backend-ts/verify-parallel-dev.mjs
 */
import { applyMilestoneGates } from './core/taskplan.ts'
import { resolveTaskDependencies } from './core/orchestrator.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const task = (id, owner, deps = [], extra = {}) => ({
  id,
  title: id,
  owner,
  ask: `${id} 的任务`,
  deps: [...deps],
  deliverable: [],
  verify: '',
  phase: 'dev',
  ...extra,
})

// 1) 说明里没有上游产物 → 任务级依赖拆掉，前后端可以同时跑
{
  const tasks = [
    task('T1', 'kimi', [], { deliverable: ['server/index.js', 'server/db.js'] }),
    task('T2', 'Qwen', ['T1'], { ask: '静态页面 fetch 调用后端：登录、商品列表、购物车、下单', deliverable: ['public/index.html', 'public/app.js'] }),
    task('T3', 'deepseek', ['T1', 'T2'], { phase: 'test', ask: '启动服务并跑完整验证' }),
  ]
  const changes = resolveTaskDependencies(tasks)
  check('没有文件证据时拆掉任务级依赖', tasks[1].deps.length === 0, JSON.stringify(tasks[1].deps))
  check('拆依赖有日志原因', changes.some((c) => c.id === 'T2' && c.dropped.some((d) => d.to === 'T1')), JSON.stringify(changes))
  check('测试任务保留前后端依赖', ['T1', 'T2'].every((d) => tasks[2].deps.includes(d)), JSON.stringify(tasks[2].deps))
}

// 2) 说明里出现上游产物文件名 → 保留，但降为文件级
{
  const tasks = [
    task('T1', 'kimi', [], { deliverable: ['server/auth.js'] }),
    task('T2', 'Qwen', ['T1'], { ask: '前端复用 server/auth.js 的 token 校验', deliverable: ['public/app.js'] }),
  ]
  resolveTaskDependencies(tasks)
  const deps = tasks[1].deps
  check('文本引用上游文件 → 文件级依赖', deps.includes('file:server/auth.js'), JSON.stringify(deps))
  check('同时不再保留任务级依赖', !deps.includes('T1'), JSON.stringify(deps))
}

// 3) 负责人声明 needs → 同样转成文件级依赖（不靠猜）
{
  const tasks = [
    task('T1', 'kimi', [], { deliverable: ['server/db.js'] }),
    task('T2', 'Qwen', ['T1'], { needs: ['server/db.js'], deliverable: ['public/app.js'] }),
  ]
  resolveTaskDependencies(tasks)
  check('needs 声明 → 文件级依赖', tasks[1].deps.includes('file:server/db.js'), JSON.stringify(tasks[1].deps))
  check('needs 声明后不再等整个任务', !tasks[1].deps.includes('T1'))
}

// 4) 同一成员 / 显式文件依赖：永远保留
{
  const tasks = [
    task('T1', 'kimi', [], { deliverable: ['server/index.js'] }),
    task('T2', 'kimi', ['T1']),
    task('T3', 'Qwen', ['file:server/index.js']),
  ]
  resolveTaskDependencies(tasks)
  check('同成员依赖保留', tasks[1].deps.includes('T1'), JSON.stringify(tasks[1].deps))
  check('显式文件依赖保留', tasks[2].deps.includes('file:server/index.js'))
}

// 5) 计划没写依赖、但文本引用了产物 → 自动补文件级依赖
{
  const tasks = [
    task('T1', 'kimi', [], { deliverable: ['server/index.js'] }),
    task('T2', 'Qwen', [], { ask: '按 server/index.js 的路由写页面', deliverable: ['public/app.js'] }),
  ]
  resolveTaskDependencies(tasks)
  check('只引用产物也会补文件依赖', tasks[1].deps.includes('file:server/index.js'), JSON.stringify(tasks[1].deps))
}

// 6) 测试任务：没有显式依赖时自动等全部开发任务
{
  const tasks = [
    task('T1', 'kimi', [], { deliverable: ['server/index.js'] }),
    task('T2', 'Qwen', [], { deliverable: ['public/app.js'] }),
    task('T3', 'deepseek', [], { phase: 'test' }),
  ]
  resolveTaskDependencies(tasks)
  check('测试任务补齐全量开发任务', ['T1', 'T2'].every((d) => tasks[2].deps.includes(d)), JSON.stringify(tasks[2].deps))
}

// 7) 里程碑：推导之后再让显式阶段闸门串行
{
  const tasks = [
    task('T1', 'kimi', [], { deliverable: ['server/index.js'], milestone: 'M1' }),
    task('T2', 'Qwen', ['T1'], { ask: '做页面', deliverable: ['public/app.js'], milestone: 'M2' }),
  ]
  resolveTaskDependencies(tasks)
  check('推导阶段前后端并行', tasks[1].deps.length === 0)
  applyMilestoneGates(tasks)
  check('显式里程碑仍把跨阶段串回去', tasks[1].deps.includes('T1'), JSON.stringify(tasks[1].deps))
}

// 8) 总开关可回滚
{
  const tasks = [task('T1', 'kimi'), task('T2', 'Qwen', ['T1'])]
  process.env.AT_DEP_INFER = '0'
  const changes = resolveTaskDependencies(tasks)
  delete process.env.AT_DEP_INFER
  check('AT_DEP_INFER=0 原样保留 deps', tasks[1].deps.includes('T1') && changes.length === 0)
}

// 9) 共享同一组 API 路径（契约联调）不算互相依赖
{
  const tasks = [
    task('T1', 'kimi', [], { ask: '实现 GET /api/v1/products 与 POST /api/v1/cart', deliverable: ['server/index.js'] }),
    task('T2', 'Qwen', ['T1'], { ask: '页面调用 GET /api/v1/products 与 POST /api/v1/cart', deliverable: ['public/app.js'] }),
  ]
  resolveTaskDependencies(tasks)
  check('共享契约路径不产生任务级依赖', tasks[1].deps.length === 0, JSON.stringify(tasks[1].deps))
}

// 10) 不变量：处理完后，任务级依赖只能是同成员 / 上游是 test / 有文件证据的已降级
{
  const tasks = [
    task('T1', 'kimi', [], { deliverable: ['server/index.js'] }),
    task('T2', 'Qwen', ['T1'], { needs: ['server/index.js'] }),
    task('T3', 'deepseek', ['T1'], { ask: '测试', phase: 'test' }),
    task('T4', 'GLM', ['T2'], { ask: '集成' }),
  ]
  resolveTaskDependencies(tasks)
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const bad = []
  for (const t of tasks) {
    for (const d of t.deps) {
      const up = byId.get(d)
      if (!up) continue
      if (up.owner === t.owner || up.phase === 'test' || t.phase === 'test') continue
      bad.push(`${t.id}->${d}`)
    }
  }
  check('没有无证据的跨成员任务级依赖', bad.length === 0, bad.join(', '))
}

console.log(`\n${failures === 0 ? '依赖推导校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
