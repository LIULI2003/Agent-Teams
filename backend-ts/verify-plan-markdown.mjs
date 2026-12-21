/**
 * Markdown 计划解析验收（纯函数，不需要网关）。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-plan-markdown.mjs
 */
import { parsePlanMarkdown, parsedPlanToJson } from './core/planMarkdown.ts'
import { inferTaskPhase, normalizeDeps, planTasks, validatePlannedTasks } from './core/taskplan.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const FULL = [
  '# 计划：实现登录页',
  '',
  '## 目标',
  '给后台加一个登录页，并用 JWT 保护接口。',
  '',
  '## 任务分工',
  '| 编号 | 负责人 | 任务 | 产出文件 | 依赖 | 验收命令 | 阶段 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| t1 | 后端 | 实现登录接口并签发 JWT | src/auth.ts、src/token.ts | - | `npm run build` | dev |',
  '| t2 | 前端 | 实现登录页并接接口 | src/Login.vue | t1 | npm run build | dev |',
  '| t3 | 测试 | 登录接口与页面回归 | tests/login.spec.ts | t1、t2 | npm test | test |',
  '',
  '## 验收标准',
  '- 错误密码返回 401',
  '- 登录成功后跳转到首页',
  '',
  '## 假设',
  '- 已有用户表',
  '',
  '## 约定',
  '统一响应体 { code, message, data }；接口前缀 /api。',
].join('\n')

const plan = parsePlanMarkdown(FULL)
check('目标解析', plan.goal === '给后台加一个登录页，并用 JWT 保护接口。', plan.goal)
check('验收解析', plan.acceptance.length === 2 && plan.acceptance[0] === '错误密码返回 401', JSON.stringify(plan.acceptance))
check('假设解析', plan.assumptions.length === 1, JSON.stringify(plan.assumptions))
check('约定解析', plan.contract.startsWith('统一响应体'), plan.contract)
check('任务数 = 3', plan.tasks.length === 3, JSON.stringify(plan.tasks))
check('任务字段：编号/负责人/任务', plan.tasks[0].id === 't1' && plan.tasks[0].to === '后端' && String(plan.tasks[0].ask).includes('登录接口'), JSON.stringify(plan.tasks[0]))
check('产出文件按顿号拆开', Array.isArray(plan.tasks[0].deliverable) && plan.tasks[0].deliverable.length === 2, JSON.stringify(plan.tasks[0].deliverable))
check('依赖 - 解析为空', Array.isArray(plan.tasks[0].deps) && plan.tasks[0].deps.length === 0, JSON.stringify(plan.tasks[0].deps))
check('依赖按顿号拆开', plan.tasks[2].deps.join(',') === 't1,t2', JSON.stringify(plan.tasks[2].deps))
check('验收命令去掉反引号', plan.tasks[0].verify === 'npm run build', String(plan.tasks[0].verify))
check('测试阶段识别', plan.tasks[2].phase === 'test', JSON.stringify(plan.tasks[2].phase))
check('开发阶段不误判', plan.tasks[0].phase === undefined, JSON.stringify(plan.tasks[0].phase))
check('原始 Markdown 保留', plan.markdown === FULL)

// 列顺序乱 + 多一列里程碑 + 单元格里有反引号
const SHUFFLED = [
  '# 计划：改接口',
  '',
  '## 任务分工',
  '| 负责人 | 任务 | 依赖 | 编号 | 阶段 | 里程碑 | 产出文件 | 验收命令 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| GLM | 修 `user.ts` 的空指针 | - | t1 | dev | M1 | src/user.ts | `npm run build` |',
].join('\n')
const shuffled = parsePlanMarkdown(SHUFFLED)
check('列顺序无关', shuffled.tasks.length === 1 && shuffled.tasks[0].id === 't1' && shuffled.tasks[0].to === 'GLM', JSON.stringify(shuffled.tasks))
check('里程碑列可识别', shuffled.tasks[0].milestone === 'M1', JSON.stringify(shuffled.tasks[0]))
check('没有 ## 目标 时用标题兜底', shuffled.goal === '改接口', shuffled.goal)

// 没有任务表：纯计划 / 纯回答
const NO_TABLE = ['# 计划：先调研', '', '## 目标', '调研一下现有登录实现。', '', '## 验收标准', '- 给出调研结论'].join('\n')
const noTable = parsePlanMarkdown(NO_TABLE)
check('没有任务表 → tasks 为空', noTable.tasks.length === 0, JSON.stringify(noTable.tasks))
check('没有任务表 → 目标仍在', noTable.goal === '调研一下现有登录实现。', noTable.goal)

// 小节标题不是 ##（模型写成 ###）：全文兜底找带「负责人/任务」表头的表
const H3_TABLE = ['# 计划：小修', '', '### 任务分工', '| 负责人 | 任务 | 依赖 | 编号 |', '| --- | --- | --- | --- |', '| GLM | 修 user.ts 空指针 | - | t1 |'].join('\n')
const h3 = parsePlanMarkdown(H3_TABLE)
check('### 小节标题也能解析任务表', h3.tasks.length === 1 && h3.tasks[0].to === 'GLM', JSON.stringify(h3.tasks))

// 约定写“无”
const NO_CONTRACT = ['# 计划：小修', '', '## 约定', '无'].join('\n')
check('约定“无” → 空串', parsePlanMarkdown(NO_CONTRACT).contract === '', parsePlanMarkdown(NO_CONTRACT).contract)

// 角色列（2026-11-26）：负责人给成员定固定身份；占位符表示"保留原角色"
const WITH_ROLE = [
  '# 计划：组队',
  '',
  '## 任务分工',
  '| 编号 | 负责人 | 角色 | 任务 | 产出文件 | 依赖 | 验收命令 | 阶段 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| t1 | kimi | 后端 | 写登录接口 | src/auth.ts | - | npm run build | dev |',
  '| t2 | glm | - | 写登录页 | src/Login.vue | t1 | npm run build | dev |',
].join('\n')
const withRole = parsePlanMarkdown(WITH_ROLE)
check('角色列可识别', withRole.tasks[0].role === '后端', JSON.stringify(withRole.tasks[0]))
check('角色占位符 - 不落值', withRole.tasks[1].role === undefined, JSON.stringify(withRole.tasks[1]))
check('加角色列不影响其他字段', withRole.tasks[0].to === 'kimi' && withRole.tasks[1].deps.join(',') === 't1', JSON.stringify(withRole.tasks))

// 给旧计划卡/落库用的 JSON
const json = parsedPlanToJson(plan)
check('parsedPlanToJson 字段对齐', Array.isArray(json.tasks) && json.goal === plan.goal && json.contract === plan.contract, JSON.stringify(Object.keys(json)))

// 计划执行前校验：找不到人 / 依赖写错 / 编号重复都不能静默执行
{
  const resolved = planTasks(
    [
      { id: 't1', to: '后端', ask: '实现接口', deps: ['t404'] },
      { id: 't2', to: '不存在的人', ask: '页面联调' },
    ],
    (name) => (name === '后端' ? 'GLM' : null),
  )
  const dep = normalizeDeps(resolved.tasks)
  const issues = validatePlannedTasks(resolved.tasks, resolved.unmatched, dep.unresolved)
  check('校验拦住找不到负责人', issues.some((x) => x.includes('找不到负责人')), JSON.stringify(issues))
  check('校验拦住无效依赖', issues.some((x) => x.includes('依赖对不上')), JSON.stringify(issues))
  const dup = planTasks(
    [
      { id: 't1', to: '后端', ask: '实现接口' },
      { id: 't1', to: '前端', ask: '页面联调' },
    ],
    (name) => (name === '后端' ? 'GLM' : name === '前端' ? 'Qwen' : null),
  )
  const dupIssues = validatePlannedTasks(dup.tasks, dup.unmatched, [])
  check('校验拦住重复编号', dupIssues.some((x) => x.includes('任务编号重复')), JSON.stringify(dupIssues))

  const devBuild = planTasks(
    [{ id: 't1', to: '前端', ask: '实现页面', verify: 'npm --prefix frontend run build' }],
    (name) => (name === '前端' ? 'Qwen' : null),
  )
  const devBuildIssues = validatePlannedTasks(devBuild.tasks, devBuild.unmatched, [])
  check('校验拦住 dev 任务里的全量构建', devBuildIssues.some((x) => x.includes('开发任务') && x.includes('完整构建')), JSON.stringify(devBuildIssues))

  const testBuild = planTasks(
    [{ id: 't1', to: '前端', ask: '验证页面', phase: 'test', verify: 'npm --prefix frontend run build' }],
    (name) => (name === '前端' ? 'kimi' : null),
  )
  const testBuildIssues = validatePlannedTasks(testBuild.tasks, testBuild.unmatched, [])
  check('test 任务可以跑一次全量构建', !testBuildIssues.some((x) => x.includes('完整构建')), JSON.stringify(testBuildIssues))

  const devSuite = planTasks(
    [{ id: 't1', to: '前端', ask: '实现卡片', verify: 'npm test' }],
    (name) => (name === '前端' ? 'Qwen' : null),
  )
  const devSuiteIssues = validatePlannedTasks(devSuite.tasks, devSuite.unmatched, [])
  check('校验拦住 dev 任务里的整套测试', devSuiteIssues.some((x) => x.includes('整套测试')), JSON.stringify(devSuiteIssues))

  const targetedSuite = planTasks(
    [{ id: 't1', to: '前端', ask: '实现卡片', verify: 'npm test -- src/Card.test.tsx' }],
    (name) => (name === '前端' ? 'Qwen' : null),
  )
  const targetedSuiteIssues = validatePlannedTasks(targetedSuite.tasks, targetedSuite.unmatched, [])
  check('dev 任务可以只跑单文件测试', !targetedSuiteIssues.some((x) => x.includes('整套测试')), JSON.stringify(targetedSuiteIssues))

  const duplicateBuild = planTasks(
    [
      { id: 't1', to: '前端', ask: '验证页面', phase: 'test', verify: 'npm run build' },
      { id: 't2', to: '后端', ask: '验证接口', phase: 'test', verify: 'npm --prefix frontend run build' },
    ],
    (name) => name,
  )
  const duplicateBuildIssues = validatePlannedTasks(duplicateBuild.tasks, duplicateBuild.unmatched, [])
  check('完整构建只允许一个最终任务', duplicateBuildIssues.some((x) => x.includes('完整构建只保留一次')), JSON.stringify(duplicateBuildIssues))
}
{
  const resolved = planTasks(
    [
      { id: 't1', to: '后端', ask: '实现接口', deps: [] },
      { id: 't2', to: '前端', ask: '接入接口', deps: ['t1'] },
    ],
    (name) => (name === '后端' ? 'GLM' : name === '前端' ? 'Qwen' : null),
  )
  const dep = normalizeDeps(resolved.tasks)
  check('有效计划没有执行校验问题', validatePlannedTasks(resolved.tasks, resolved.unmatched, dep.unresolved).length === 0)
}
{
  const resumed = planTasks(
    [
      { id: 't5', to: '测试', ask: '跑接口测试', deps: ['t1', 't2'] },
      { id: 't6', to: '集成', ask: '最终收口', deps: ['t3', 't4', 't5'] },
    ],
    (name) => name,
  )
  const dep = normalizeDeps(resumed.tasks, ['t1', 't2', 't3', 't4'])
  check(
    '续跑把已完成任务的历史依赖视为已满足',
    dep.unresolved.length === 0 &&
      JSON.stringify(resumed.tasks.find((t) => t.id === 't5')?.deps) === '[]' &&
      JSON.stringify(resumed.tasks.find((t) => t.id === 't6')?.deps) === '["t5"]',
    JSON.stringify({ unresolved: dep.unresolved, tasks: resumed.tasks }),
  )
  check('Review 文档任务推断为测试类', inferTaskPhase('Review 后端实现并写文档', ['docs/review-backend.md'], '') === 'test')
  check('接口测试任务推断为测试类', inferTaskPhase('写接口测试并跑通', ['tests/last-run.log'], 'mvn test') === 'test')
  check('普通实现任务保持开发类', inferTaskPhase('按契约实现后端骨架', ['backend/pom.xml'], 'mvn package') === 'dev')
}

console.log(`\n${failures === 0 ? 'Markdown 计划解析验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
