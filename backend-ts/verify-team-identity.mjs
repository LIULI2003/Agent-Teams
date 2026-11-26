/**
 * 角色 / 身份链路验收（纯函数，不需要网关、不需要数据库）
 *
 * 覆盖三件事：
 *   ① 计划里的「角色」列能落到任务上（负责人招人时写角色）；
 *   ② planTasks 保留角色，同时不破坏成员匹配；
 *   ③ AGENTS.md 名册显示角色，且不再出现过期的「未绑定身份卡」文案。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-team-identity.mjs
 */
import { parsePlanMarkdown } from './core/planMarkdown.ts'
import { planTasks } from './core/taskplan.ts'
import { buildAgentsBlock } from './core/agentctx.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const PLAN = [
  '# 计划：做一个登录功能',
  '',
  '## 任务分工',
  '| 编号 | 负责人 | 角色 | 任务 | 产出文件 | 依赖 | 验收命令 | 阶段 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| t1 | kimi | 后端 | 写登录接口 | src/auth.ts | - | npm run build | dev |',
  '| t2 | glm | 前端 | 写登录页 | src/Login.vue | t1 | npm run build | dev |',
  '| t3 | 新人 | 测试 | 回归 | tests/login.spec.ts | t1、t2 | npm test | test |',
].join('\n')

const parsed = parsePlanMarkdown(PLAN)
check('计划解析出 3 个任务', parsed.tasks.length === 3, JSON.stringify(parsed.tasks))
check('角色列进入原始任务', parsed.tasks[0].role === '后端' && parsed.tasks[1].role === '前端', JSON.stringify(parsed.tasks))

const { tasks, unmatched } = planTasks(parsed.tasks, (name) =>
  ['kimi', 'glm', '新人'].includes(name) ? name : null,
)
check('planTasks 保留角色', tasks[0].role === '后端' && tasks[2].role === '测试', JSON.stringify(tasks.map((t) => [t.owner, t.role])))
check('角色不干扰成员匹配', tasks.length === 3 && unmatched.length === 0, JSON.stringify(unmatched))

const block = buildAgentsBlock(
  [
    { name: 'kimi', agentId: 'a1', role: '负责人', body: '' },
    { name: 'glm', agentId: 'a2', role: '前端', body: '' },
    { name: '新人', agentId: 'a3', role: '', body: '' },
  ],
  { hasPackage: true, hasNodeModules: false },
)
check('名册显示负责人角色', block.includes('kimi（负责人）'), block.slice(0, 200))
check('名册显示成员角色', block.includes('glm（前端）'), block.slice(0, 200))
check('没角色的成员明确标注', block.includes('新人（角色未指定）'), block.slice(0, 200))
check('不再输出过期文案「未绑定身份卡」', !block.includes('未绑定身份卡'))
check('硬规矩要求按角色做事、身份跨任务不变', block.includes('角色做事') && block.includes('整个项目周期'))

console.log(`\n${failures === 0 ? '角色 / 身份链路验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
