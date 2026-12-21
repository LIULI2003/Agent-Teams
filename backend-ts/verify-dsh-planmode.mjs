/**
 * DSH plan mode 验收（抄 DSH 的规划轮）：不需要真 key，用假网关跑完整审批链路。
 *
 * 覆盖：
 *   ✓ 规划轮进入 plan mode：system prompt 里有 plan:policy（Markdown 计划规则）
 *   ✓ 规划轮只保留只读探索工具 read/glob/grep + exit_plan_mode（不加载 skill、不跑 pwsh）
 *   ✓ 步数不固定：模型先 exit_plan_mode、被 Keep planning 后还能再提交一次
 *   ✓ 审批：问题带 intent=plan-review，选项是 Approve / Keep planning，detail 是整份 Markdown
 *   ✓ Approve 后退出 plan mode（plan/mode true → false），本轮正常收尾
 *
 * 用法：node --experimental-strip-types backend-ts/verify-dsh-planmode.mjs
 * 退出码：0 = 全过，1 = 有失败
 */
import { selfAssignWarning } from './core/planPolicy.ts'
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { mkdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const RUN = join(ROOT, '.run', 'verify-dsh-planmode')
rmSync(RUN, { recursive: true, force: true })
mkdirSync(RUN, { recursive: true })

let failures = 0
function check(name, cond, detail = '') {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const PLAN_1 = [
  '# 计划：实现登录页',
  '',
  '## 目标',
  '给后台加一个登录页，并用 JWT 保护接口。',
  '',
  '## 任务分工',
  '| 编号 | 负责人 | 任务 | 产出文件 | 依赖 | 验收命令 | 阶段 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| t1 | 后端 | 实现登录接口并签发 JWT | backend/src/auth.ts | - | node --check backend/src/auth.ts | dev |',
  '| t2 | 前端 | 实现登录页并接接口 | frontend/src/Login.vue | t1 | npm run build | dev |',
  '| t3 | 测试 | 登录接口与页面回归并交付运行配方 | tests/login.spec.ts、.agentteams/test.json | t1、t2 | npm run build | test |',
  '',
  '## 验收标准',
  '- 错误密码返回 401',
  '- 登录成功后跳转到首页',
  '',
  '## 约定',
  '统一响应体 { code, message, data }；接口前缀 /api。',
  '```json',
  JSON.stringify(
    {
      openapi: '3.1.0',
      info: { title: 'Login API', version: '1.0.0' },
      paths: {
        '/api/login': {
          post: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/LoginRequest' },
                },
              },
            },
            responses: {
              200: {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/LoginResponse' },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          LoginRequest: {
            type: 'object',
            required: ['username', 'password'],
            properties: {
              username: { type: 'string' },
              password: { type: 'string' },
            },
          },
          LoginResponse: {
            type: 'object',
            required: ['token'],
            properties: { token: { type: 'string' } },
          },
        },
      },
    },
    null,
    2,
  ),
  '```',
].join('\n')

const PLAN_2 = PLAN_1.replace(
  '| t3 | 测试 | 登录接口与页面回归并交付运行配方 |',
  '| t3 | 测试 | 登录接口与页面回归并交付运行配方（补：退出登录用例） |',
)

/** 假网关：按「第几次请求」推进剧本；每次运行前设 global.__script。 */
const requests = []
const mock = await startMockLlm(({ body, toolCall, send, end }) => {
  requests.push(body)
  const script = global.__script ?? []
  const step = global.__step ?? 0
  global.__step = step + 1
  const entry = script[step] ?? { text: 'done' }
  if (entry.exitPlan !== undefined) {
    toolCall('exit_plan_mode', { plan: entry.exitPlan }, `call_exit_${step}`)
  } else {
    send({ choices: [{ index: 0, delta: { content: entry.text ?? 'done' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
  }
  send({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } })
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn } = await import('./own/dshRuntime.ts')
const rt = await bootDshRuntime({ dataRoot: join(RUN, 'sessions'), features: ['askuser'] })

const planModeEvents = []
rt.ctx.on('session/event', (_session, event) => {
  if (String(event?.type ?? '') === 'plan/mode') planModeEvents.push(event.data)
})

const member = { id: 'planner', name: '规划员', model: 'mock', baseUrl: `http://127.0.0.1:${PORT}`, apiKey: 'k', thinking: 'off' }

// ── 场景 A：一次提交 → Approve ─────────────────────────────
requests.length = 0
global.__step = 0
global.__script = [{ exitPlan: PLAN_1 }]
const asksA = []
const a = await runDshTurn({
  sessionKey: 'plan-approve',
  member,
  workspace: RUN,
  prompt: '给后台加一个登录页',
  maxTokens: 2048,
  mode: 'plan',
  askUser: async (request) => {
    asksA.push(request)
    return 'Approve'
  },
})

const first = requests[0] ?? {}
const toolNames = (first.tools ?? []).map((t) => String(t?.function?.name ?? t?.name ?? ''))
const systemText = (first.messages ?? [])
  .filter((m) => m.role === 'system')
  .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
  .join('\n')

check('A 轮次 ok', a.ok, a.rawError ?? '')
check('A 请求次数 = 1（提交计划后即停轮，不再收尾）', requests.length === 1, `requests=${requests.length}`)
check('A plan:policy 进入 system（Markdown 计划规则）', systemText.includes('计划模式') && systemText.includes('## 任务分工'), systemText.slice(0, 300))
check('A plan:policy 带"不猜专长"分工规则', systemText.includes('不猜专长'), systemText.slice(0, 300))
check('A plan:policy 禁止负责人自派多个开发任务', systemText.includes('负责人默认不接执行任务'), systemText.slice(0, 300))
check('A 不再要求输出 JSON 计划', !systemText.includes('"tasks":[{"id"'), '')
check('A 工具全部保留：read', toolNames.includes('read'), toolNames.join(','))
check('A 工具只保留只读探索：read', toolNames.includes('read'), toolNames.join(','))
check('A 工具只保留只读探索：glob/grep', toolNames.includes('glob') && toolNames.includes('grep'), toolNames.join(','))
check('A 规划阶段不暴露 write/pwsh/skill', !toolNames.includes('write') && !toolNames.includes('pwsh') && !toolNames.includes('skill'), toolNames.join(','))
check('A exit_plan_mode 已披露', toolNames.includes('exit_plan_mode'), toolNames.join(','))
check('A 问了一次计划审批', asksA.length === 1, JSON.stringify(asksA.map((x) => x.question)))
check('A 问题是计划评审 intent', asksA[0]?.intent?.kind === 'plan-review', JSON.stringify(asksA[0]?.intent ?? null))
check('A 选项是 Approve / Keep planning', (asksA[0]?.options ?? []).join(',') === 'Approve,Keep planning', JSON.stringify(asksA[0]?.options ?? []))
check('A detail 是整份 Markdown 计划', String(asksA[0]?.detail ?? '').startsWith('# 计划：'), String(asksA[0]?.detail ?? '').slice(0, 60))
check('A 批准后本轮直接停轮（不再给模型发收尾轮）', a.text.trim() === '', a.text)

// ── 场景 B：先 Keep planning（带反馈）→ 改计划再提交 → Approve ──
requests.length = 0
global.__step = 0
global.__script = [{ exitPlan: PLAN_1 }, { exitPlan: PLAN_2 }]
const asksB = []
const answers = ['请补一个退出登录用例', 'Approve']
const b = await runDshTurn({
  sessionKey: 'plan-keep',
  member,
  workspace: RUN,
  prompt: '给后台加一个登录页',
  maxTokens: 2048,
  mode: 'plan',
  askUser: async (request) => {
    asksB.push(request)
    return answers[asksB.length - 1] ?? 'Approve'
  },
})
const keepFeedback = (() => {
  const msgs = requests[1]?.messages ?? []
  const tool = [...msgs].reverse().find((m) => m.role === 'tool')
  return tool ? JSON.stringify(tool) : ''
})()
const revisedShown = String(asksB[1]?.detail ?? '')

check('B 轮次 ok', b.ok, b.rawError ?? '')
check('B 请求次数 = 2（提交→被打回→再提交；批准后直接停轮）', requests.length === 2, `requests=${requests.length}`)
check('B 问了两次计划审批', asksB.length === 2, JSON.stringify(asksB.map((x) => x.question)))
check('B 第一次反馈回到模型', keepFeedback.includes('请补一个退出登录用例'), keepFeedback.slice(0, 300))
check('B 第二次提交的是修改后的计划', revisedShown.includes('退出登录用例'), revisedShown.slice(0, 120))
check('B 批准后本轮直接停轮（不再给模型发收尾轮）', b.text.trim() === '', b.text)

// ── 场景 C：同一会话的普通轮不再带 plan:policy / exit_plan_mode ─────
requests.length = 0
global.__step = 0
global.__script = [{ text: 'normal-done' }]
const c = await runDshTurn({
  sessionKey: 'plan-approve',
  member,
  workspace: RUN,
  prompt: '普通一轮',
  maxTokens: 2048,
})
const normalFirst = requests[0] ?? {}
const normalTools = (normalFirst.tools ?? []).map((t) => String(t?.function?.name ?? t?.name ?? ''))
const normalSystem = (normalFirst.messages ?? [])
  .filter((m) => m.role === 'system')
  .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
  .join('\n')
check('C 普通轮 ok', c.ok, c.rawError ?? '')
check('C 普通轮不再注入 plan:policy', !normalSystem.includes('计划模式（Plan mode）'), normalSystem.slice(0, 200))
check('C 普通轮工具仍正常', normalTools.includes('read') && normalTools.includes('write'), normalTools.join(','))
// DSH 语义：exit_plan_mode 的“准入”随会话保留（调用时再校验 active），所以这里不要求消失；
// 生产里规划轮用独立会话，普通轮看不到它。

// ── plan/mode 状态日志 ─────────────────────────────────────
const modes = planModeEvents.map((e) => e.active)
check('plan/mode 有 true→false（进入后退出）', modes[0] === true && modes[modes.length - 1] === false, JSON.stringify(modes))

// ── 负责人自派警告 ─────────────────────────────────────────
check(
  '自派 2 个执行任务 → 警告',
  selfAssignWarning(
    [
      { owner: 'deepseek', phase: 'dev' },
      { owner: 'deepseek', phase: 'dev' },
    ],
    'deepseek',
    4,
  ).includes('2 个'),
)
check(
  '自派 1 个执行任务 → 不警告',
  selfAssignWarning([{ owner: 'deepseek', phase: 'dev' }], 'deepseek', 4) === '',
)
check(
  '测试任务不算执行任务',
  selfAssignWarning(
    [
      { owner: 'deepseek', phase: 'dev' },
      { owner: 'deepseek', phase: 'test' },
    ],
    'deepseek',
    4,
  ) === '',
)

await rt.dispose()
await mock.close()
console.log(`\n${failures === 0 ? 'DSH 计划模式验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
