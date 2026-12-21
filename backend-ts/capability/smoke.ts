/**
 * 通用「功能验收」runner（2026-11-20）
 *
 * 背景：测试任务一直卡住 —— 模型自己拼"查端口 → 起服务 → Start-Sleep 轮询 → 打接口"，
 * 前台命令一挂就是十几分钟（实测 kimi 916 秒零产出）。根因不是模型笨，是这件事
 * 本来就不该由模型临场发挥。
 *
 * 这里做的是一个**跟技术栈无关**的 runner：
 *   · 项目根放 `.agentteams/test.json` → 完全按配方跑；
 *   · 没有配方 → 按 pom.xml / package.json / pyproject / go.mod 猜一套默认值；
 *   · 步骤固定：install(可选) → build(可选) → 端口预检 → start(后台) → 等端口(硬超时) →
 *     逐个 probe(HTTP 断言) → 杀进程树 → 写 tests/last-run.json + .log。
 * 整个过程有界、可观测，模型只需要读结论。
 *
 * 只依赖 node 内置模块，方便单独跑（node --experimental-strip-types smoke.ts 也能测）。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect, createServer } from 'node:net'
import { request } from 'node:http'
// 我们自己的命令执行器（超时杀树 / 输出截断 / 编码固定 都走它，见 own/shell.ts）
import { ownShell } from '../own/shell.ts'

export interface SmokeProbe {
  name?: string
  method?: string
  path: string
  body?: unknown
  headers?: Record<string, string>
  /** 期望状态码，默认 200；可写数组表示任一命中即可 */
  expect?: number | number[]
  /** 期望响应 JSON 里的字段（浅比较），例如 { code: 0 } */
  json?: Record<string, unknown>
  timeoutMs?: number
}

export interface SmokeLogin {
  /** 登录接口，例如 /api/v1/auth/login */
  path: string
  method?: string
  body?: unknown
  headers?: Record<string, string>
  /** 默认自动寻找 data.token / token / accessToken */
  tokenField?: string
  expect?: number | number[]
}

export interface SmokeRecipe {
  name?: string
  install?: string
  build?: string
  start: string
  port: number
  health?: string
  readyTimeoutMs?: number
  probes?: SmokeProbe[]
  /**
   * 可选的登录步骤。成功后自动把 Bearer token 注入后续 probes，
   * 用来真实验证“登录 → 列表 → CRUD”，而不是只探测首页 200。
   */
  login?: SmokeLogin
  /**
   * ★ 2026-11-22：命令实际在哪个子目录跑（相对 workspace）。
   *
   * 为什么要它：前后端分离的项目根目录既没有 pom.xml 也没有 package.json
   * （`D:\Agent Project` 就是这种：backend/ 是 Maven、frontend/ 是 Vite），
   * 旧的 detectRecipe 只认根目录，于是返回 unknown + start:'' →
   * run_smoke 一律报"没有可用的测试配方" → 测试任务直接跳过，没人验。
   *
   * 空/不传 = 就在 workspace 根跑（旧行为）。
   */
  cwd?: string
}

export interface SmokeStep {
  name: string
  ok: boolean
  ms: number
  output?: string
  skipped?: boolean
}

export interface SmokeProbeResult {
  name: string
  method: string
  path: string
  ok: boolean
  status: number
  expect: string
  ms: number
  detail: string
}

export interface SmokeResult {
  ok: boolean
  stack: string
  recipePath: string
  customRecipe: boolean
  started: boolean
  port: number
  ms: number
  steps: SmokeStep[]
  probes: SmokeProbeResult[]
  logPath: string
  reportPath: string
  error?: string
}

const RECIPE_REL = '.agentteams/test.json'
const READY_TIMEOUT_MS = 60_000
const BUILD_TIMEOUT_MS = 10 * 60_000
const PROBE_TIMEOUT_MS = 15_000

function posix(p: string): string {
  return p.replace(/\\/g, '/')
}

/** 读配方：优先项目自带，其次按栈猜 */
export function loadRecipe(workspace: string): { recipe: SmokeRecipe; stack: string; recipePath: string; custom: boolean } {
  const recipePath = join(workspace, RECIPE_REL)
  if (existsSync(recipePath)) {
    try {
      const raw = JSON.parse(readFileSync(recipePath, 'utf8')) as SmokeRecipe
      if (raw && typeof raw.start === 'string' && Number(raw.port) > 0) {
        return {
          recipe: { readyTimeoutMs: READY_TIMEOUT_MS, probes: defaultProbes(raw), ...raw, port: Number(raw.port) },
          stack: raw.name || 'custom',
          recipePath: RECIPE_REL,
          custom: true,
        }
      }
    } catch {
      /* 配方坏了就退回自动探测 */
    }
  }
  return { ...detectRecipe(workspace), recipePath: RECIPE_REL, custom: false }
}

function defaultProbes(recipe: SmokeRecipe): SmokeProbe[] {
  if (recipe.health) return [{ name: 'health', path: recipe.health, expect: [200, 204] }]
  return [{ name: 'root', path: '/', expect: [200, 204, 301, 302, 401, 403] }]
}

/** 按项目文件猜一套默认配方（覆盖常见栈 + 前后端分离的子目录布局） */
function detectRecipe(workspace: string): { recipe: SmokeRecipe; stack: string } {
  const has = (f: string) => existsSync(join(workspace, f))

  // ★ 2026-11-22 前后端分离：根目录没有构建文件，但 backend/ frontend/ 里有。
  //
  //   实测项目（D:\Agent Project）就是这种布局，旧逻辑返回 unknown →
  //   run_smoke 一律"没有配方" → 测试任务全员跳过，等于没人验证。
  //
  //   优先挑**后端**：接口能通才说明这一轮的活真的跑起来了；
  //   前端单独起需要先 build，而且"页面白屏但 200"骗人（见 run_smoke 的局限）。
  //   两边都有时先验后端，配方里带上 frontend 的存在信息给报告看。
  const sub = (d: string, f: string) => existsSync(join(workspace, d, f))
  if (!has('pom.xml') && !has('package.json')) {
    if (sub('backend', 'pom.xml')) {
      const be = join(workspace, 'backend')
      const jar = findJar(be)
      return {
        stack: 'maven-backend',
        recipe: {
          cwd: 'backend',
          install: '',
          build: 'mvn -q -DskipTests package',
          start: jar ? `java --add-opens java.base/java.lang=ALL-UNNAMED -jar "${jar}"` : 'mvn -q spring-boot:run',
          port: 8080,
          health: '/actuator/health',
          readyTimeoutMs: READY_TIMEOUT_MS,
          probes: [
            { name: 'health', path: '/actuator/health', expect: [200, 404] },
            { name: 'auth-401', path: '/api/v1/balances', expect: [401, 403, 404] },
          ],
        },
      }
    }
    if (sub('frontend', 'package.json')) {
      let pkg: { scripts?: Record<string, string> } = {}
      try {
        pkg = JSON.parse(readFileSync(join(workspace, 'frontend', 'package.json'), 'utf8'))
      } catch {
        /* ignore */
      }
      const scripts = pkg.scripts || {}
      return {
        stack: 'node-frontend',
        recipe: {
          cwd: 'frontend',
          install: sub('frontend', 'package-lock.json') ? 'npm ci' : 'npm install',
          build: scripts.build ? 'npm run build' : '',
          start: scripts.preview ? 'npm run preview -- --port 4173 --host 127.0.0.1' : 'npm run dev -- --port 5173 --host 127.0.0.1',
          port: scripts.preview ? 4173 : 5173,
          readyTimeoutMs: READY_TIMEOUT_MS,
          probes: [{ name: 'page', path: '/', expect: [200] }],
        },
      }
    }
  }

  if (has('pom.xml')) {
    const jar = findJar(workspace)
    return {
      stack: 'maven',
      recipe: {
        install: '',
        build: 'mvn -q -DskipTests package',
        start: jar ? `java --add-opens java.base/java.lang=ALL-UNNAMED -jar "${jar}"` : 'mvn -q spring-boot:run',
        port: 8080,
        health: '/actuator/health',
        readyTimeoutMs: READY_TIMEOUT_MS,
        probes: [
          { name: 'health', path: '/actuator/health', expect: [200, 404] },
          { name: 'auth-401', path: '/api/v1/balances', expect: [401, 403, 404] },
        ],
      },
    }
  }

  if (has('package.json')) {
    let pkg: { scripts?: Record<string, string> } = {}
    try {
      pkg = JSON.parse(readFileSync(join(workspace, 'package.json'), 'utf8'))
    } catch {
      /* ignore */
    }
    const scripts = pkg.scripts || {}
    const start = scripts.start ? 'npm start' : scripts.dev ? 'npm run dev' : 'node dist/main.js'
    return {
      stack: 'node',
      recipe: {
        install: has('package-lock.json') ? 'npm ci' : 'npm install',
        build: scripts.build ? 'npm run build' : '',
        start,
        port: 3000,
        health: '/healthz',
        readyTimeoutMs: READY_TIMEOUT_MS,
        probes: [
          { name: 'health', path: '/healthz', expect: [200, 404] },
          { name: 'auth-401', path: '/api/vendors', expect: [401, 403, 404, 200] },
        ],
      },
    }
  }

  if (has('pyproject.toml') || has('requirements.txt')) {
    return {
      stack: 'python',
      recipe: {
        install: has('requirements.txt') ? 'pip install -r requirements.txt' : '',
        build: '',
        start: 'python -m uvicorn main:app --port 8000',
        port: 8000,
        health: '/health',
        readyTimeoutMs: READY_TIMEOUT_MS,
        probes: [{ name: 'health', path: '/health', expect: [200, 404] }],
      },
    }
  }

  if (has('go.mod')) {
    return {
      stack: 'go',
      recipe: { install: 'go mod download', build: 'go build -o app.exe ./...', start: './app.exe', port: 8080, readyTimeoutMs: READY_TIMEOUT_MS, probes: defaultProbes({ start: '', port: 8080 }) },
    }
  }

  return {
    stack: 'unknown',
    recipe: {
      start: '',
      port: 8080,
      readyTimeoutMs: READY_TIMEOUT_MS,
      probes: [],
    },
  }
}

function findJar(workspace: string): string {
  try {
    const dir = join(workspace, 'target')
    if (!existsSync(dir)) return ''
    const jars = readdirSync(dir).filter((f) => f.endsWith('.jar') && !f.endsWith('-sources.jar') && !f.endsWith('-javadoc.jar'))
    if (!jars.length) return ''
    const plain = jars.find((f) => !f.includes('original')) || jars[0]
    return posix(join('target', plain))
  } catch {
    return ''
  }
}

/** 给 UI 用：这个项目会被怎么测（不执行任何命令） */
export function recipeInfo(workspace: string): {
  stack: string
  recipePath: string
  custom: boolean
  start: string
  port: number
  build: string
  probes: number
} {
  const { recipe, stack, recipePath, custom } = loadRecipe(workspace)
  return {
    stack,
    recipePath,
    custom,
    start: recipe.start || '',
    port: Number(recipe.port) || 0,
    build: recipe.build || '',
    probes: (recipe.probes || []).length,
  }
}

/**
 * 跑一条构建/安装命令（2026-11-22：改走我们自己的执行器 own/shell.ts）。
 *
 * 以前这里是自研 spawn + taskkill 逻辑 —— 和 own/shell 重复。
 * 换掉之后超时杀树、输出截断、编码固定都由 own/shell 统一负责
 * （它那套已经过了 16 项单测：前台/后台/超时/增量读/杀树不留孤儿）。
 *
 * 注意：own/shell 的 shell 是 PowerShell（pwsh 7 → 5.1 → cmd 兜底），
 * 所以配方里的命令必须是单条（不能用 bash 的 `&&`）。现有配方
 * （npm install / npm run build / mvn package）都满足。
 */
async function runCommand(cmd: string, cwd: string, timeoutMs: number): Promise<SmokeStep & { code: number }> {
  const t0 = Date.now()
  if (!cmd.trim()) return { name: '', ok: true, ms: 0, skipped: true, code: 0 }
  try {
    const spec = ownShell.resolve({ command: cmd, workdir: cwd, timeoutMs })
    const ex = await ownShell.execute(spec)
    const r = await ex.result()
    return {
      name: cmd,
      ok: r.ok,
      ms: Date.now() - t0,
      output: String(r.tail ?? '').slice(-4000),
      code: r.timedOut ? -2 : Number(r.exitCode ?? -1),
    }
  } catch (e) {
    return { name: cmd, ok: false, ms: Date.now() - t0, output: String(e).slice(0, 2000), code: -1 }
  }
}

function waitPort(port: number, timeoutMs: number, isAlive: () => boolean): Promise<{ ok: boolean; ms: number }> {
  const t0 = Date.now()
  return new Promise((resolve) => {
    const tick = () => {
      if (Date.now() - t0 > timeoutMs) return resolve({ ok: false, ms: Date.now() - t0 })
      if (!isAlive()) return resolve({ ok: false, ms: Date.now() - t0 })
      const sock = connect({ host: '127.0.0.1', port })
      sock.setTimeout(800)
      const done = (ok: boolean) => {
        sock.removeAllListeners()
        sock.destroy()
        if (ok) resolve({ ok: true, ms: Date.now() - t0 })
        else setTimeout(tick, 300)
      }
      sock.once('connect', () => done(true))
      sock.once('timeout', () => done(false))
      sock.once('error', () => done(false))
    }
    tick()
  })
}

/**
 * 测试只能连接本 runner 刚启动的进程。
 *
 * 以前没有这道检查：遗留服务占着 8080 时，waitPort 会在几毫秒内成功，
 * 测试其实打到了旧进程；随后 runner 杀掉的是刚启动、可能已经退出的新进程，
 * 旧服务继续占端口，下一轮又以同样方式失败。
 */
function portAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
    const done = (ok: boolean): void => {
      server.removeAllListeners()
      resolve(ok)
    }
    server.once('error', () => done(false))
    server.once('listening', () => {
      server.close(() => done(true))
    })
    server.listen({ host: '127.0.0.1', port })
  })
}

function httpProbe(port: number, p: SmokeProbe, authToken = ''): Promise<SmokeProbeResult> {
  const method = String(p.method || 'GET').toUpperCase()
  const expect = Array.isArray(p.expect) ? p.expect : [p.expect ?? 200]
  const t0 = Date.now()
  const label = `${method} ${p.path}`
  return new Promise((resolve) => {
    const payload = p.body === undefined ? '' : JSON.stringify(p.body)
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: p.path,
        method,
        timeout: p.timeoutMs ?? PROBE_TIMEOUT_MS,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(p.headers || {}),
          ...(authToken && !Object.keys(p.headers || {}).some((key) => key.toLowerCase() === 'authorization')
            ? { Authorization: `Bearer ${authToken}` }
            : {}),
        },
      },
      (res) => {
        let body = ''
        res.on('data', (b) => {
          body += b.toString('utf8')
          if (body.length > 20_000) body = body.slice(0, 20_000)
        })
        res.on('end', () => {
          const status = res.statusCode || 0
          const statusOk = expect.includes(status)
          let jsonOk = true
          let jsonDetail = ''
          if (p.json && p.json !== null) {
            try {
              const obj = JSON.parse(body) as Record<string, unknown>
              for (const [k, v] of Object.entries(p.json)) {
                if (JSON.stringify(obj[k]) !== JSON.stringify(v)) {
                  jsonOk = false
                  jsonDetail = ` 字段 ${k} 期望 ${JSON.stringify(v)} 实际 ${JSON.stringify(obj[k])}`
                  break
                }
              }
            } catch {
              jsonOk = false
              jsonDetail = ' 响应不是 JSON'
            }
          }
          resolve({
            name: p.name || label,
            method,
            path: p.path,
            ok: statusOk && jsonOk,
            status,
            expect: expect.join('/'),
            ms: Date.now() - t0,
            detail: `${statusOk ? '' : `状态码 ${status} 不在 [${expect.join('/')}]；`}${jsonDetail}${body ? ` 响应前 120 字：${body.slice(0, 120).replace(/\s+/g, ' ')}` : ''}`.trim(),
          })
        })
      },
    )
    req.on('timeout', () => {
      req.destroy()
      resolve({ name: p.name || label, method, path: p.path, ok: false, status: 0, expect: expect.join('/'), ms: Date.now() - t0, detail: `超时（${p.timeoutMs ?? PROBE_TIMEOUT_MS}ms）` })
    })
    req.on('error', (e) => {
      resolve({ name: p.name || label, method, path: p.path, ok: false, status: 0, expect: expect.join('/'), ms: Date.now() - t0, detail: `请求失败：${String(e).slice(0, 160)}` })
    })
    if (payload) req.write(payload)
    req.end()
  })
}

function readToken(body: string, tokenField?: string): string {
  try {
    let value: unknown = JSON.parse(body)
    const path = String(tokenField || '').trim()
    if (path) {
      for (const key of path.split('.').filter(Boolean)) {
        value = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined
      }
    } else if (value && typeof value === 'object') {
      const root = value as Record<string, unknown>
      const data = root.data && typeof root.data === 'object' ? (root.data as Record<string, unknown>) : root
      value = data.token ?? data.accessToken ?? root.token
    }
    return typeof value === 'string' ? value : ''
  } catch {
    return ''
  }
}

function loginForSmoke(
  port: number,
  login: SmokeLogin,
): Promise<{ ok: boolean; token: string; detail: string; ms: number }> {
  const started = Date.now()
  const method = String(login.method || 'POST').toUpperCase()
  const expect = Array.isArray(login.expect) ? login.expect : login.expect ? [login.expect] : [200, 201]
  const payload = login.body === undefined ? '' : JSON.stringify(login.body)
  return new Promise((resolve) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path: login.path,
        method,
        timeout: PROBE_TIMEOUT_MS,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(login.headers || {}),
        },
      },
      (res) => {
        let body = ''
        res.on('data', (chunk) => {
          body += chunk.toString('utf8')
          if (body.length > 50_000) body = body.slice(0, 50_000)
        })
        res.on('end', () => {
          const status = res.statusCode || 0
          const token = readToken(body, login.tokenField)
          const statusOk = expect.includes(status)
          resolve({
            ok: statusOk && Boolean(token),
            token,
            ms: Date.now() - started,
            detail: !statusOk
              ? `登录状态码 ${status} 不在 [${expect.join('/')}]`
              : token
                ? '已取得 token（内容不写入日志）'
                : '响应里没有找到 token',
          })
        })
      },
    )
    req.on('timeout', () => {
      req.destroy()
      resolve({ ok: false, token: '', ms: Date.now() - started, detail: '登录请求超时' })
    })
    req.on('error', (error) => {
      resolve({ ok: false, token: '', ms: Date.now() - started, detail: `登录请求失败：${String(error).slice(0, 200)}` })
    })
    if (payload) req.write(payload)
    req.end()
  })
}

function killTree(pid: number | undefined): void {
  if (!pid) return
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
    else process.kill(-pid, 'SIGKILL')
  } catch {
    /* ignore */
  }
}

/** 跑一次验收：有界、可观测，返回结构化结果 */
export async function runSmoke(
  workspace: string,
  opts: {
    port?: number
    skipBuild?: boolean
    /** 依赖/构建已在 readiness/verify 阶段成功时，避免重复安装。 */
    skipInstall?: boolean
    /** 从机器契约取一条受保护 GET 路径，检查未登录时确实返回 401/403。 */
    authProbePath?: string
  } = {},
): Promise<SmokeResult> {
  const t0 = Date.now()
  const { recipe, stack, recipePath, custom } = loadRecipe(workspace)
  if (!custom && opts.authProbePath) {
    const auth = (recipe.probes ?? []).find((probe) => /auth|401|unauth/i.test(String(probe.name ?? '')))
    if (auth) {
      auth.path = opts.authProbePath
      auth.expect = [401, 403]
      auth.json = { code: 40100 }
    }
  }
  const port = Number(opts.port || recipe.port) || 0
  // ★ 2026-11-22：命令实际在哪个目录跑（前后端分离时是 backend/ 或 frontend/）
  const workDir = recipe.cwd ? join(workspace, recipe.cwd) : workspace
  const steps: SmokeStep[] = []
  const probes: SmokeProbeResult[] = []
  const logDir = join(workspace, 'tests')
  const logPath = join(logDir, 'last-run.log')
  const reportPath = join(logDir, 'last-run.json')
  let serverOut = ''
  const base: SmokeResult = {
    ok: false,
    stack,
    recipePath,
    customRecipe: custom,
    started: false,
    port,
    ms: 0,
    steps,
    probes,
    logPath: posix(logPath),
    reportPath: posix(reportPath),
  }

  if (!recipe.start || !port) {
    return { ...base, error: '没有可用的测试配方（项目根建 .agentteams/test.json，或补 pom.xml/package.json）', ms: Date.now() - t0 }
  }

  try {
    mkdirSync(logDir, { recursive: true })
  } catch {
    /* ignore */
  }

  // 端口归属先于 install/build：端口已被旧服务占用时，构建结果没有意义，
  // 更不能先花几十秒构建再报端口冲突。
  const portT0 = Date.now()
  const portFree = await portAvailable(port)
  steps.push({
    name: 'port-preflight',
    ok: portFree,
    ms: Date.now() - portT0,
    output: portFree ? `端口 ${port} 空闲` : `端口 ${port} 已被其他进程占用`,
  })
  if (!portFree) {
    const result: SmokeResult = {
      ...base,
      ms: Date.now() - t0,
      steps,
      error: `端口 ${port} 已被其他进程占用；为避免误测旧服务，本次没有启动新进程`,
    }
    writeReports(result, '', logPath, reportPath)
    return result
  }

  // ① install（可跳过）
  if (recipe.install && !opts.skipInstall) {
    const r = await runCommand(recipe.install, workDir, BUILD_TIMEOUT_MS)
    steps.push({ name: 'install', ok: r.ok, ms: r.ms, output: r.output })
  }

  // ② build
  if (recipe.build && !opts.skipBuild) {
    const r = await runCommand(recipe.build, workDir, BUILD_TIMEOUT_MS)
    steps.push({ name: 'build', ok: r.ok, ms: r.ms, output: r.output })
    if (!r.ok) {
      const result: SmokeResult = { ...base, ms: Date.now() - t0, error: '构建失败（看 tests/last-run.json 的 build 步骤）' }
      writeReports(result, '', logPath, reportPath)
      return result
    }
  }

  // ④ start（后台，不阻塞）—— 走 own/shell 的后台句柄
  //
  // 2026-11-22：原来是自研 spawn + 手动收 stdout。现在换成 own/shell：
  //   句柄的 done 表示进程结束、readOutput() 增量读、kill() 杀整棵树。
  //   和 runCommand 用同一套执行器，超时/编码/杀树语义统一。
  let ex: ShellExec | null = null
  let pump: NodeJS.Timeout | null = null
  let alive = true
  try {
    const spec = ownShell.resolve({ command: recipe.start, workdir: workDir, timeoutMs: 30 * 60_000 })
    ex = await ownShell.execute(spec)
    void ex.done.then(() => {
      alive = false
    })
    // 长驻进程：每 300ms 抽一次增量输出，攒进 serverOut（诊断要用的服务日志）
    pump = setInterval(() => {
      try {
        const rd = ex?.readOutput()
        if (rd?.output) {
          serverOut += rd.output
          if (serverOut.length > 200_000) serverOut = serverOut.slice(-200_000)
        }
      } catch {
        /* ignore */
      }
    }, 300)
  } catch (e) {
    const result: SmokeResult = { ...base, ms: Date.now() - t0, error: `启动失败：${String(e).slice(0, 200)}` }
    writeReports(result, serverOut, logPath, reportPath)
    return result
  }

  // ⑤ 等端口（硬超时）
  const ready = await waitPort(port, Number(recipe.readyTimeoutMs || READY_TIMEOUT_MS), () => alive)
  steps.push({ name: 'start', ok: ready.ok, ms: ready.ms, output: ready.ok ? `端口 ${port} 就绪` : `等待端口 ${port} 超时` })

  // 收尾：停抽输出 + 杀进程树
  const teardown = (): void => {
    if (pump) clearInterval(pump)
    try {
      ex?.kill('abort')
    } catch {
      /* ignore */
    }
  }

  // ⑥ probes
  let result: SmokeResult
  if (!ready.ok) {
    teardown()
    result = { ...base, started: false, ms: Date.now() - t0, steps, probes, error: `服务没有在 ${recipe.readyTimeoutMs || READY_TIMEOUT_MS}ms 内监听 ${port}` }
  } else {
    let authToken = ''
    if (recipe.login) {
      const login = await loginForSmoke(port, recipe.login)
      steps.push({
        name: 'login',
        ok: login.ok,
        ms: login.ms,
        output: login.detail,
      })
      if (login.ok) authToken = login.token
    }
    if (steps.some((step) => step.name === 'login' && !step.ok)) {
      teardown()
      result = {
        ...base,
        started: true,
        ms: Date.now() - t0,
        steps,
        probes,
        error: '登录失败，未执行需要鉴权的列表/CRUD 探针',
      }
      writeReports(result, serverOut, logPath, reportPath)
      return result
    }
    for (const p of recipe.probes || []) {
      probes.push(await httpProbe(port, p, authToken))
    }
    teardown()
    const ok = steps.every((s) => s.ok) && probes.length > 0 && probes.every((p) => p.ok)
    result = { ...base, ok, started: true, ms: Date.now() - t0, steps, probes, error: ok ? undefined : '有探针未通过' }
  }

  writeReports(result, serverOut, logPath, reportPath)
  return result
}

function writeReports(result: SmokeResult, serverOut: string, logPath: string, reportPath: string): void {
  const lines: string[] = []
  lines.push(`# 功能验收 ${new Date().toISOString()}`)
  lines.push(`栈：${result.stack}  配方：${result.recipePath}${result.customRecipe ? '（项目自带）' : '（自动探测）'}`)
  lines.push(`端口：${result.port}  启动成功：${result.started ? '是' : '否'}  耗时：${result.ms}ms  结论：${result.ok ? '通过' : '不通过'}`)
  if (result.error) lines.push(`原因：${result.error}`)
  lines.push('')
  for (const s of result.steps) {
    lines.push(`[${s.ok ? 'OK' : 'FAIL'}] ${s.name} (${s.ms}ms)`)
    if (s.output) lines.push(s.output.split('\n').slice(-40).join('\n'))
    lines.push('')
  }
  for (const p of result.probes) {
    lines.push(`[${p.ok ? 'OK' : 'FAIL'}] ${p.method} ${p.path} → ${p.status} (期望 ${p.expect}, ${p.ms}ms)${p.detail ? ` · ${p.detail}` : ''}`)
  }
  if (serverOut.trim()) {
    lines.push('')
    lines.push('--- 服务输出（末尾 200 行）---')
    lines.push(serverOut.split('\n').slice(-200).join('\n'))
  }
  try {
    writeFileSync(logPath, lines.join('\n'), 'utf8')
  } catch {
    /* ignore */
  }
  try {
    writeFileSync(reportPath, JSON.stringify(result, null, 2), 'utf8')
  } catch {
    /* ignore */
  }
}
