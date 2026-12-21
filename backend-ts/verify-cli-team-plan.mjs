/**
 * CLI-first 规划回归（M2）：负责人 CLI 出 JSON 任务表。
 *
 * 用假 CLI 验证：极短提示 → 跑 CLI → 抠 JSON → 归一化任务 → 落 run.json。
 *
 * 用法：node backend-ts/verify-cli-team-plan.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPlanPrompt, parsePlanJson, planWithCli } from './capability/planCli.ts'
import { parseMemberCliConfig } from './capability/memberCli.ts'
import { readRun } from './core/mailbox.ts'
import { planTasks } from './core/taskplan.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

// 1) 规划提示：目标 + 成员名单 + 固定 JSON schema
const prompt = buildPlanPrompt('做一个商城', ['GLM', 'Qwen', 'Kimi'])
check('规划提示包含目标', prompt.includes('做一个商城'))
check('规划提示包含成员名单', prompt.includes('GLM') && prompt.includes('Qwen') && prompt.includes('Kimi'))
check('规划提示要求 JSON 数组', prompt.includes('JSON') && prompt.includes('deliverable'))
const promptOutside = buildPlanPrompt('做一个商城', ['GLM'], [{ name: 'Mavis', model: 'gpt-5' }])
check('规划提示带组外名册（可拉人）', promptOutside.includes('组外名册') && promptOutside.includes('Mavis') && promptOutside.includes('gpt-5') && promptOutside.includes('加进团队'))

// 2) 解析：从正文抠 JSON + 归一化 + fail-closed
const raw = '先说明一下任务划分：\n[{"taskId":"t1","owner":"GLM","role":"后端","ask":"写商品接口","deliverable":["backend/ProductApi.java"],"deps":[],"verify":"mvn test","phase":"dev"}]\n收尾。'
const tasks = parsePlanJson(raw)
check('从正文抠出 JSON 数组', tasks.length === 1 && tasks[0].owner === 'GLM')
check('字段归一化正确', tasks[0].taskId === 't1' && tasks[0].phase === 'dev' && tasks[0].deliverable[0] === 'backend/ProductApi.java' && tasks[0].verify === 'mvn test')
check('缺 taskId 自动补号', parsePlanJson('[{"owner":"GLM","ask":"x"}]')[0]?.taskId === 't1')
check('坏 JSON 返回空', parsePlanJson('这里没有 json').length === 0)
check('缺 owner/ask 的任务被丢弃', parsePlanJson('[{"owner":"GLM"},{"ask":"x"}]').length === 0)

const bin = mkdtempSync(join(tmpdir(), 'at-cli-plan-bin-'))
const workspace = mkdtempSync(join(tmpdir(), 'at-cli-plan-ws-'))
const fakeCli = join(bin, 'fake-plan-cli.mjs')
writeFileSync(
  fakeCli,
  [
    "let input = ''",
    "process.stdin.setEncoding('utf8')",
    "process.stdin.on('data', (c) => { input += c })",
    "process.stdin.on('end', () => {",
    "  if (input.includes('FAIL_NO_PLAN')) { process.stdout.write('no json here'); process.exit(0) }",
    "  process.stdout.write('规划如下：\\n' + JSON.stringify([",
    "    { taskId: 't1', owner: 'GLM', role: '后端', ask: '写商品接口', deliverable: ['backend/ProductApi.java'], deps: [], verify: 'mvn test', phase: 'dev' },",
    "    { taskId: 't2', owner: 'Qwen', role: '前端', ask: '写列表页', deliverable: ['frontend/ProductView.vue'], deps: ['t1'], verify: 'npx vue-tsc --noEmit', phase: 'dev' },",
    "  ]) + '\\n结束')",
    "  process.exit(0)",
    "})",
  ].join('\n'),
  'utf8',
)

try {
  const cfg = parseMemberCliConfig({ mode: 'cli', preset: 'custom', command: process.execPath, args: [fakeCli], useMemberModel: false })
  // 3) 端到端：假 CLI 规划
  const plan = await planWithCli({ workspace, goal: '做一个商城', members: ['GLM', 'Qwen'], cfg, timeoutMs: 20_000 })
  check('假 CLI 规划出任务表', plan.ok && plan.tasks.length === 2, JSON.stringify(plan.tasks))
  check('任务依赖被保留', plan.tasks[1]?.deps[0] === 't1')
  check('run.json 落盘了计划', (readRun(workspace)?.plan ?? '').includes('t1'))

  // 4) 规划失败（CLI 没吐 JSON）→ 不 ok
  const badCfg = parseMemberCliConfig({ mode: 'cli', preset: 'custom', command: process.execPath, args: [fakeCli], useMemberModel: false })
  const bad = await planWithCli({ workspace, goal: 'FAIL_NO_PLAN', members: ['GLM'], cfg: badCfg, timeoutMs: 20_000 })
  check('CLI 没吐 JSON 判失败', bad.ok === false && bad.tasks.length === 0)

  // 5) 字段映射：CliPlanTask → raw(id) → planTasks（server.ts 接线用的同一套映射）
  const cliTasks = parsePlanJson(raw)
  const mapped = cliTasks.map((t) => ({ id: t.taskId, owner: t.owner, role: t.role, ask: t.ask, deliverable: t.deliverable, deps: t.deps, verify: t.verify, phase: t.phase }))
  const resolved = planTasks(mapped, (name) => name)
  check('CliPlanTask → planTasks 产出合法任务', resolved.tasks.length === 1 && resolved.tasks[0].id === 't1' && resolved.tasks[0].owner === 'GLM' && resolved.tasks[0].deliverable[0] === 'backend/ProductApi.java', JSON.stringify(resolved.tasks))
} finally {
  rmSync(workspace, { recursive: true, force: true })
  rmSync(bin, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? 'CLI-first 规划校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
