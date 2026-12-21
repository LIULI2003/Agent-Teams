/**
 * 机器契约、自动类型、Review 返修和 npm 安装口径回归。
 *
 * 用法：node backend-ts/verify-contract-delivery.mjs
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import {
  auditContractImplementation,
  extractMachineContract,
  materializeContractObject,
  validatePlanContract,
} from './core/contractGate.ts'
import {
  buildReviewReworkPlan,
  collectReviewFindings,
  mergeOutcomes,
  runFinalDeliveryGate,
} from './core/deliveryGate.ts'
import { npmInstallArgs } from './capability/npmInstall.ts'
import { runSmoke } from './capability/smoke.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const openapi = {
  openapi: '3.1.0',
  info: { title: 'Todo API', version: '1.0.0' },
  paths: {
    '/api/v1/todos': {
      get: {
        parameters: [
          { in: 'query', name: 'page', schema: { type: 'integer' } },
          { in: 'query', name: 'keyword', schema: { type: 'string' } },
        ],
        responses: {
          200: {
            description: 'ok',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/TodoResponse' } } },
          },
        },
      },
      post: {
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/CreateTodoRequest' } },
          },
        },
        responses: {
          200: {
            description: 'ok',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/TodoResponse' } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      CreateTodoRequest: {
        type: 'object',
        required: ['title'],
        properties: {
          title: { type: 'string' },
          priority: { type: 'integer', enum: [0, 1, 2] },
        },
      },
      TodoResponse: {
        type: 'object',
        required: ['id', 'title', 'doneAt'],
        properties: {
          id: { type: 'integer' },
          title: { type: 'string' },
          doneAt: { type: ['string', 'null'] },
        },
      },
    },
  },
}

const planBase = [
  '# 计划：待办应用',
  '## 目标',
  '交付待办应用',
  '## 任务分工',
  '| 编号 | 负责人 | 角色 | 任务 | 产出文件 | 依赖 | 验收命令 | 阶段 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
  '| t1 | 后端A | 后端 | 实现 Spring 接口 | backend/TodoController.java | - | mvn test | dev |',
  '| t2 | 前端B | 前端 | 实现 Vue 页面 | frontend/Todo.ts | t1 | npm run build | dev |',
  '| t3 | ReviewC | 测试 | Review 前后端并交付运行验收配方 | docs/review.md、.agentteams/test.json | t1、t2 | npm test | test |',
  '## 验收标准',
  '- 构建通过',
  '## 约定',
]
const tasks = [
  { id: 't1', owner: '后端A', role: '后端', ask: '实现 Spring 接口', phase: 'dev', deps: [] },
  { id: 't2', owner: '前端B', role: '前端', ask: '实现 Vue 页面', phase: 'dev', deps: ['t1'] },
  {
    id: 't3',
    owner: 'ReviewC',
    role: '测试',
    ask: 'Review',
    phase: 'test',
    deps: ['t1', 't2'],
    deliverable: ['docs/review.md', '.agentteams/test.json'],
  },
]

{
  const missing = validatePlanContract(planBase.join('\n'), tasks)
  check('跨前后端计划没有 OpenAPI 时会被退回', missing.some((issue) => /OpenAPI/.test(issue)), JSON.stringify(missing))
  const valid = `${planBase.join('\n')}\n\`\`\`json\n${JSON.stringify(openapi, null, 2)}\n\`\`\``
  check('合法 OpenAPI 通过计划契约校验', validatePlanContract(valid, tasks).length === 0)
  check('可从计划中提取 OpenAPI', extractMachineContract(valid).contract?.paths?.['/api/v1/todos'] !== undefined)
}

const root = mkdtempSync(join(tmpdir(), 'at-contract-delivery-'))
try {
  const validPlan = `${planBase.join('\n')}\n\`\`\`json\n${JSON.stringify(openapi, null, 2)}\n\`\`\``
  const materialized = materializeContractObject(
    root,
    'wr-contract',
    extractMachineContract(validPlan).contract,
  )
  check('机器契约落盘成功', materialized.ok && materialized.files.every(existsSync), JSON.stringify(materialized))
  const ts = readFileSync(join(root, '.agentteams', 'wr-contract', 'generated', 'api-contract.generated.ts'), 'utf8')
  const java = readFileSync(join(root, '.agentteams', 'wr-contract', 'generated', 'ContractTypes.java'), 'utf8')
  check('自动生成前端类型', /interface TodoResponse/.test(ts) && /doneAt/.test(ts), ts)
  check('自动生成后端类型', /record TodoResponse/.test(java) && /doneAt/.test(java), java)

  mkdirSync(join(root, 'backend'), { recursive: true })
  mkdirSync(join(root, 'frontend'), { recursive: true })
  writeFileSync(
    join(root, 'backend', 'TodoController.java'),
    `package x;
import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping("/api/v1/todos")
public class TodoController {
  @GetMapping
  public TodoResponse list(@RequestParam(defaultValue="1") int page) { return null; }
  @PostMapping
  public TodoResponse create(@RequestBody CreateTodoRequest req) { return null; }
}
`,
  )
  writeFileSync(
    join(root, 'backend', 'TodoModels.java'),
    `package x;
public class TodoModels {
  public record CreateTodoRequest(String title, Integer priority) {}
  public record TodoResponse(Long id, String title, String doneAt) {}
}
`,
  )
  writeFileSync(
    join(root, 'frontend', 'todo.ts'),
    `export interface TodoPayload { title: string; priority?: number }
export interface Todo { id: number; title: string; done_at: string | null }
export function listTodos() {
  return request<Todo>({ url: '/api/v1/todos', method: 'GET', params: { page: 1, keyword: 'x' } })
}
export function createTodo(payload: TodoPayload) {
  return request<Todo>({ url: '/api/v1/todos', method: 'POST', data: payload })
}
`,
  )
  const bad = auditContractImplementation(root, openapi, 'all')
  check('契约测试抓出缺失查询参数', bad.issues.some((issue) => /keyword/.test(issue)), JSON.stringify(bad.issues))
  check('契约测试抓出响应字段命名不一致', bad.issues.some((issue) => /done_at|doneAt/.test(issue)), JSON.stringify(bad.issues))

  writeFileSync(
    join(root, 'backend', 'TodoController.java'),
    `package x;
import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping("/api/v1/todos")
public class TodoController {
  @GetMapping
  public TodoResponse list(@RequestParam int page, @RequestParam String keyword) { return null; }
  @PostMapping
  public TodoResponse create(@RequestBody CreateTodoRequest req) { return null; }
}
`,
  )
  writeFileSync(
    join(root, 'frontend', 'todo.ts'),
    `export interface TodoPayload { title: string; priority?: number }
export interface Todo { id: number; title: string; doneAt: string | null }
export function listTodos() {
  return request<Todo>({ url: '/api/v1/todos', method: 'GET', params: { page: 1, keyword: 'x' } })
}
export function createTodo(payload: TodoPayload) {
  return request<Todo>({ url: '/api/v1/todos', method: 'POST', data: payload })
}
`,
  )
  const good = auditContractImplementation(root, openapi, 'all')
  check('一致的实现通过契约测试', good.ok, JSON.stringify(good.issues))

  const frontonly = auditContractImplementation(root, openapi, 'frontend')
  check('前端任务契约检查可独立运行', frontonly.ok, JSON.stringify(frontonly.issues))

  const graphTasks = [
    { id: 't1', title: '后端', owner: 'A', ask: '', deps: [], deliverable: [], role: '后端', phase: 'dev' },
    { id: 't2', title: 'Review', owner: 'C', ask: '', deps: ['t1'], deliverable: [], role: '测试', phase: 'test' },
  ]
  const findings = collectReviewFindings(graphTasks, [
    { id: 't1', title: '后端', owner: 'A', ok: true, verified: true, blocked: false, attempt: 1, elapsedMs: 1, files: [], text: '' },
    {
      id: 't2',
      title: 'Review',
      owner: 'C',
      ok: true,
      verified: false,
      blocked: true,
      attempt: 1,
      elapsedMs: 1,
      files: [],
      text: '结论：不通过\nP0 字段不一致',
      testFailed: true,
      phase: 'test',
    },
  ])
  const rework = buildReviewReworkPlan(graphTasks, findings.findings)
  check('Review 失败会追溯回原开发任务', rework.devTasks.map((task) => task.id).join(',') === 't1', JSON.stringify(rework.devTasks))
  check('Review 返修后复测原 Review', rework.reviewTasks.map((task) => task.id).join(',') === 't2', JSON.stringify(rework.reviewTasks))
  const p0Only = collectReviewFindings(graphTasks, [
    { id: 't1', title: '后端', owner: 'A', ok: true, verified: true, blocked: false, attempt: 1, elapsedMs: 1, files: [], text: '' },
    {
      id: 't2',
      title: 'Review',
      owner: 'C',
      ok: true,
      verified: true,
      blocked: false,
      attempt: 1,
      elapsedMs: 1,
      files: [],
      text: '结论：通过\nP0-1 字段名不一致，需返工',
      phase: 'test',
    },
  ])
  check('Review 结论写通过但列出 P0 时仍会返工', p0Only.findings.length === 1, JSON.stringify(p0Only))
  const merged = mergeOutcomes(
    [
      { id: 't1', title: '后端', owner: 'A', ok: false, verified: false, blocked: true, attempt: 1, elapsedMs: 1, files: [], text: 'old' },
      { id: 't2', title: 'Review', owner: 'C', ok: false, verified: false, blocked: true, attempt: 1, elapsedMs: 1, files: [], text: 'old' },
    ],
    [{ id: 't1', title: '后端', owner: 'A', ok: true, verified: true, blocked: false, attempt: 2, elapsedMs: 1, files: [], text: 'new' }],
  )
  check('返修结果按任务 id 覆盖且保留其他任务', merged.length === 2 && merged.find((item) => item.id === 't1')?.ok === true)
} finally {
  rmSync(root, { recursive: true, force: true })
}

{
  const ws = mkdtempSync(join(tmpdir(), 'at-npm-command-'))
  try {
    check('无锁文件使用 npm install', npmInstallArgs(ws)[0] === 'install', JSON.stringify(npmInstallArgs(ws)))
    writeFileSync(join(ws, 'package-lock.json'), '{}')
    check('有锁文件优先 npm ci', npmInstallArgs(ws)[0] === 'ci', JSON.stringify(npmInstallArgs(ws)))
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

{
  const ws = mkdtempSync(join(tmpdir(), 'at-login-smoke-'))
  const server = createServer()
  const port = await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  await new Promise((resolve) => server.close(resolve))
  try {
    mkdirSync(join(ws, '.agentteams'), { recursive: true })
    writeFileSync(
      join(ws, '.agentteams', 'test.json'),
      JSON.stringify({
        name: 'login-flow',
        start: 'node server.mjs',
        port,
        readyTimeoutMs: 5000,
        login: {
          path: '/api/login',
          body: { username: 'tester', password: 'secret' },
          tokenField: 'data.token',
        },
        probes: [
          { name: 'list', method: 'GET', path: '/api/items', expect: [200] },
          { name: 'create', method: 'POST', path: '/api/items', body: { title: 'x' }, expect: [201] },
        ],
      }),
    )
    writeFileSync(
      join(ws, 'server.mjs'),
      `import { createServer } from 'node:http'\n` +
        `createServer((req,res)=>{\n` +
        `  if(req.url==='/api/login'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({data:{token:'test-token'}}));return}\n` +
        `  if(req.headers.authorization!=='Bearer test-token'){res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({code:40100}));return}\n` +
        `  if(req.url==='/api/items'&&req.method==='GET'){res.writeHead(200,{'content-type':'application/json'});res.end('[]');return}\n` +
        `  if(req.url==='/api/items'&&req.method==='POST'){res.writeHead(201,{'content-type':'application/json'});res.end('{}');return}\n` +
        `  res.writeHead(404);res.end()\n` +
        `}).listen(${port},'127.0.0.1')\n`,
    )
    const smoke = await runSmoke(ws, { skipInstall: true, skipBuild: true })
    check(
      '冒烟会登录并自动注入 Bearer token',
      smoke.ok && smoke.steps.some((step) => step.name === 'login' && step.ok) && smoke.probes.every((probe) => probe.ok),
      JSON.stringify(smoke),
    )
    const delivery = await runFinalDeliveryGate(ws, { authRequired: true })
    check('最终交付门要求并验证登录后列表与 CRUD', delivery.ok, JSON.stringify(delivery))
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
}

console.log(`\n${failures === 0 ? '契约与交付门校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
