/**
 * dsh 常驻通道（TypeScript 版，对应 Rust 的 dsh_sdk.rs）
 *
 * 为什么需要：`dsh --profile headless --json` 每次调用都要重新起进程 + 激活
 * ~110 个插件，实测冷启动 6.4–8.6 秒。SDK 通道 `dsh --profile sdk` 是长连接：
 * initialize 付一次启动成本，之后每轮只发 session/prompt（实测热路径 1.4–2.4 秒）。
 *
 * 协议（newline-delimited JSON-RPC over stdio）：
 *   → initialize      {cwd, provider, model, maxTokens}
 *   → session/prompt  {sessionId, contentBlocks}
 *   ← session.event   {sessionId, event:{type, data}}    type=assistant/message 里带 text
 *   ← session.status  {sessionId, status: running|idle}
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { buildPatch, nodeRuntime, shellPaths } from './engine.ts'
import { clearStaleLocks, homeFor } from './dsh_home.ts'

const ROOT = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'))
const VENDOR = join(ROOT, 'vendor', 'deepseek-harness')
const CLI = join(VENDOR, 'apps', 'cli', 'lib', 'bin.js')

export interface WorkerKey {
  baseUrl: string
  model: string
  keyTail: string
  /**
   * 成员名（2026-11-04）。
   *
   * ★ 为什么身份必须进池键：
   *   sdk worker 是**按网关+模型复用**的 —— 以前同一个 worker 可能轮流
   *   服务不同的成员。而 worker 的 patch 是构造时一次性生成的，
   *   MCP 的 env（AT_AGENT_NAME）在那一刻就定死了。
   *   于是：A 先用它 → 它的看板动作全记成 A；B 再用它 → 还是记成 A。
   *   成员之间互相冒用身份，看板和信箱全乱。
   *
   * 现在身份进键：**每个成员一个 worker**，身份固定且正确。
   * 代价是多几个常驻进程 —— 但一个成员本来就需要独立会话。
   *
   * ★ 这里**故意没有 gid 字段**（2026-11-04 修正）：
   *   gid 是会话级的、worker 是进程级的。把 gid 烤进 spawn env，
   *   那个组在 worker 活着期间切走了就会记错地方；
   *   而且预热时还没有 gid，会导致预热建的 worker 干活时命中不了。
   *   gid 由后端按"当前活跃组"解析，不进 worker。
   */
  agentName?: string
  /** 推理档位（2026-11-07）：进键，不同档位不共用 worker */
  reasoningEffort?: string
  /** 模型真实上下文窗口（2026-11-07），进键 */
  contextWindow?: number
}

export interface TurnResult {
  ok: boolean
  text: string
  error: string | null
  firstTextMs: number | null
  elapsedMs: number
}

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
}

/** worker 尾号，方便在日志里区分是哪个模型 */
function keyTailOf(key: WorkerKey): string {
  return `${key.model}…${key.keyTail}`
}

/**
 * worker 的 stderr 落盘。
 *
 * 之前 worker 崩溃对前端只表现为「Error: worker 已退出」，
 * 根因（插件没激活 / 凭据锁超时 / 端点写错）全在 stderr 里，
 * 不落盘就等于黑盒。
 */
let stderrLog: ReturnType<typeof createWriteStream> | null = null
function workerStderr(text: string): void {
  try {
    if (!stderrLog) {
      const dir = join(ROOT, 'Release', 'data')
      mkdirSync(dir, { recursive: true })
      stderrLog = createWriteStream(join(dir, 'dsh-worker.log'), { flags: 'a' })
    }
    stderrLog.write(`[${new Date().toISOString()}] ${text}`)
  } catch {
    /* 日志失败不能影响主流程 */
  }
  // 同时转发到后端 stdout：Electron 会把后端输出写进自己的日志文件，
  // 这样「worker 已退出」时能在应用日志里直接看到根因，不用去翻 dsh-worker.log。
  const trimmed = text.trim()
  if (trimmed) console.warn(`[dsh-worker] ${trimmed.slice(0, 500)}`)
}

class Worker {
  private child: ChildProcessWithoutNullStreams
  private buf = ''
  private nextId = 1
  private pending = new Map<number, Pending>()
  private ready = false
  private alive = true
  private readonly key: WorkerKey
  private readonly onLog?: (msg: string) => void

  constructor(
    key: WorkerKey,
    apiKey: string,
    workspace: string,
    maxTokens: number,
    onLog?: (msg: string) => void,
  ) {
    this.key = key
    this.onLog = onLog
    const runtime = nodeRuntime()
    if (!runtime) throw new Error('找不到 Node 运行时')
    const patch = buildPatch({
      prompt: '',
      model: key.model,
      baseUrl: key.baseUrl,
      apiKey,
      workspace,
      permission: 'workspace-write',
      maxTokens,
      contextWindow: key.contextWindow,
      timeoutSecs: 60,
      // ★ 身份跟着 worker 一起定死（2026-11-04）：MCP 的 env 在 patch 里。
      //
      //   只定死**成员名**，不定死 gid ——
      //   worker 跨会话复用，gid 早晚会过期（见 workerFor 的注释）。
      //   gid 留给后端按"当前活跃组"解析。
      gid: '',
      agentName: key.agentName,
    })
    const args: string[] = []
    if (runtime.electron) args.push('--expose-internals')
    args.push(CLI, '--profile', 'sdk', '--patch', patch)

    // ★ 每个 worker 一个独立 home
    // 共享 home 时，N 个 worker 同时启动会抢 `$DSH_HOME/.credentials.yaml.lock`；
    // 而 harness 的锁接管在 Windows 上因 EPERM≠ESRCH 而失效，
    // 一次强杀就会留下永久陈旧锁，之后所有 worker 都起不来
    // （"dsh: startup failed: 1 required plugin did not activate" → "worker 已退出"）。
    // 独立 home 让锁各写各的，从根上消除竞争；陈旧锁清理作为兜底。
    const home = homeFor(`sdk|${key.baseUrl}|${key.model}|${maxTokens}`, ['sdk'])
    const stale = clearStaleLocks(home)
    if (stale.length) console.warn(`[dsh] 清理陈旧锁：${stale.join(', ')}`)

    const tmp = join(home, 'tmp')
    mkdirSync(home, { recursive: true })
    mkdirSync(tmp, { recursive: true })

    this.child = spawn(runtime.exe, args, {
      cwd: existsSync(workspace) ? workspace : dirname(patch),
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: runtime.electron ? '1' : '',
        AGENTTEAMS_DSH_KEY: apiKey,
        DSH_HOME: home,
        TMP: tmp,
        TEMP: tmp,
        // ★ 不要把 NODE_OPTIONS 传下去
        // 某些宿主环境（如 WorkBuddy 终端）会注入 --require 的 fs shim，
        // 它会劫持 fs.rm 做"安全删除"，而 harness 的 atomic-write 正是用
        // rm 释放锁文件 —— 被劫持后锁释放失败，
        // 表现为 "SAFE_DELETE_BULK_GUARD_ERROR: failed to acquire lock"。
        NODE_OPTIONS: '',
        PATH: [...shellPaths(), process.env.PATH ?? ''].join(';'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    }) as ChildProcessWithoutNullStreams

    this.child.stdout.on('data', (c: Buffer) => this.onData(c))
    this.child.stdout.on('error', (e: Error) => {
      workerStderr(`[stdout error] ${e.message}\n`)
    })
    this.child.on('error', (e: Error) => {
      workerStderr(`[spawn error] ${e.message}\n`)
      this.alive = false
    })
    // stdin 的错误（EPIPE：worker 先死了）必须有监听器，
    // 否则会变成未捕获异常把整个后端进程带走。
    this.child.stdin.on('error', (e: Error) => {
      workerStderr(`[stdin error] ${e.message}\n`)
      this.alive = false
    })
    this.child.stderr.on('data', (c: Buffer) => {
      const text = c.toString('utf8')
      // ★ stderr 必须留痕：worker 启动失败（插件没激活、凭据锁超时…）
      // 只会写到 stderr，不落盘的话前端只能看到「worker 已退出」四个字，
      // 完全查不到原因。这里无条件追加到日志文件，调用方也可以再接一份。
      workerStderr(text)
      this.onLog?.(text)
    })
    this.child.on('exit', (code, signal) => {
      workerStderr(`\n[worker ${keyTailOf(this.key)}] 退出 code=${code} signal=${signal}\n`)
      this.alive = false
      this.ready = false
      for (const [, p] of this.pending) p.reject(new Error('worker 已退出'))
      this.pending.clear()
    })
  }

  private onData(chunk: Buffer): void {
    this.buf += chunk.toString('utf8')
    const lines = this.buf.split('\n')
    this.buf = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      const id = msg.id as number | undefined
      if (id !== undefined && this.pending.has(id)) {
        const p = this.pending.get(id)!
        this.pending.delete(id)
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error)))
        else p.resolve(msg.result)
        continue
      }
      this.notify(msg)
    }
  }

  private notifyHandlers: Array<(msg: Record<string, unknown>) => void> = []

  onNotify(fn: (msg: Record<string, unknown>) => void): void {
    this.notifyHandlers.push(fn)
  }

  private notify(msg: Record<string, unknown>): void {
    for (const fn of this.notifyHandlers) fn(msg)
  }

  request(method: string, params: unknown, timeoutMs = 90000): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject })
      // ★ worker 可能已经死了：这时写 stdin 会 EPIPE。
      // 不兜住的话，stream 的 'error' 事件没有监听器 → 未捕获异常 → 整个后端进程退出，
      // 前端只看到连接被重置（ECONNRESET），连「worker 已退出」都看不到。
      try {
        this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      } catch (e) {
        this.pending.delete(id)
        reject(new Error(`worker 管道已断开：${String(e)}`))
        return
      }
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error(`${method} 超时`))
        }
      }, timeoutMs)
    })
  }

  /**
   * 握手。
   *
   * `reasoningEffort` 是 DSH SDK 协议里 InitializeParams 的正式字段
   * （见 packages/sdk/protocol 的 types.d.ts），可选值 off/low/medium/high。
   * 只有在 patch 里声明了 reasoningEfforts 的模型才会被适配器接受 ——
   * 两者配套，见 engine.ts 的 buildPatch。
   */
  async initialize(workspace: string, maxTokens: number, reasoningEffort?: string): Promise<void> {
    if (this.ready) return
    const effort = String(reasoningEffort ?? this.key.reasoningEffort ?? '').trim()
    await this.request('initialize', {
      cwd: workspace,
      provider: 'agentteams',
      model: this.key.model,
      maxTokens: maxTokens > 0 ? maxTokens : null,
      ...(effort ? { reasoningEffort: effort } : {}),
    })
    this.ready = true
  }
  /** 一轮对话：发 prompt，收 assistant/message 文本，idle 收尾 */
  async turn(
    sessionId: string,
    prompt: string,
    timeoutMs: number,
    /**
     * ★ 步数上限（2026-11-06）
     *
     * 默认 **undefined = 不设上限**，即 DSH 原生行为
     * （agent-loop 就是 `while (await this.turn()) {}`，靠模型停止调工具来收尾）。
     *
     * 只有"团队里无人值守跑的任务"才传这个值 —— 那种场景没人盯着，
     * 一旦陷入工具循环就是纯粹烧钱。直聊/规划/收口这些有人交互的路径不传。
     */
    opts?: { maxSteps?: number },
  ): Promise<TurnResult> {
    const started = Date.now()
    let text = ''
    let firstTextMs: number | null = null
    let done = false
    let error: string | null = null
    // ★ 步数上限（2026-11-06）
    //
    // 实测事故：测试任务一个回合里反复调工具（读文件/跑命令），
    // 单轮吃了 147 万输入 token —— 因为每调一次工具，整个上下文就重新计费一次。
    // 预算闸门只能事后止血；步数上限是事前就不让它转那么多圈。
    //
    // 计的是 assistant/message 里的 tool_use 块（= 一次工具调用 = 一次往返）。
    // 超限：直接 kill 掉这个 worker（turn 立刻结束），返回明确错误，让上层判失败。
    const MAX_STEPS = Number(opts?.maxSteps ?? 0)
    const capped = MAX_STEPS > 0
    let steps = 0
    let stepExceeded = false

    this.onNotify((msg) => {
      if (msg.method !== 'session.event') return
      const params = msg.params as { sessionId?: string; event?: Record<string, unknown> } | undefined
      if (!params || params.sessionId !== sessionId) return
      const ev = params.event ?? {}
      const type = String(ev.type ?? '')
      const data = (ev.data ?? {}) as Record<string, unknown>
      if (type === 'assistant/message') {
        const message = data.message as { content?: Array<Record<string, unknown>> } | undefined
        for (const block of message?.content ?? []) {
          if (block.type === 'text' && typeof block.text === 'string' && block.text) {
            if (firstTextMs === null) firstTextMs = Date.now() - started
            text += block.text
          } else if (block.type === 'tool_use') {
            steps += 1
            if (capped && steps > MAX_STEPS && !stepExceeded) {
              stepExceeded = true
              error = `步数超限：本轮已调用 ${MAX_STEPS} 次工具仍未收尾（已强制中断，避免继续烧 token）`
              done = true
              this.kill()
              return
            }
          }
        }
      } else if (type === 'turn/end') {
        const reason = data.reason as Record<string, unknown> | undefined
        if (reason && reason.kind !== 'completed') {
          const err = reason.error as { message?: string; code?: string } | undefined
          error = `${err?.code ?? ''}: ${err?.message ?? '模型调用失败'}`
        }
        done = true
      }
    })

    try {
      await this.request('session/prompt', {
        sessionId,
        contentBlocks: [{ type: 'text', text: prompt }],
      })
    } catch (e) {
      // 会话已存在：先 resume 再重试
      if (String(e).includes('already exists')) {
        await this.request('session/resume', { sessionId })
        await this.request('session/prompt', {
          sessionId,
          contentBlocks: [{ type: 'text', text: prompt }],
        })
      } else {
        return { ok: false, text: '', error: String(e), firstTextMs, elapsedMs: Date.now() - started }
      }
    }

    const deadline = Date.now() + timeoutMs
    while (!done && Date.now() < deadline) {
      // stop 把 worker 杀掉后必须立刻退出，不能一直空转到超时
      if (!this.alive) {
        return { ok: false, text: text.trim(), error: '已停止', firstTextMs, elapsedMs: Date.now() - started }
      }
      await new Promise((r) => setTimeout(r, 50))
    }

    return {
      ok: text.trim() !== '' && error === null,
      text: text.trim(),
      error: stepExceeded ? (error ?? '步数超限') : done ? error : '本轮超时',
      firstTextMs,
      elapsedMs: Date.now() - started,
    }
  }

  /** worker 是否还活着（被 stop 杀掉后为 false） */
  isAlive(): boolean {
    return this.alive
  }

  kill(): void {
    this.alive = false
    try {
      this.child.kill()
    } catch {
      /* 已退出 */
    }
  }
}

const pool = new Map<string, Worker>()

function keyOf(baseUrl: string, model: string): string {
  return `${baseUrl}|${model}`
}

/**
 * 取（或创建）某个 provider 路由的常驻 worker。
 *
 * ★ 预算必须进 key：
 *   maxTokens 在 Worker 构造时就被烤进 patch（写文件的补丁），
 *   而 initialize() 在 worker 已就绪时会直接返回，**不会**用新预算重设。
 *   所以如果 key 里不含预算，聊天模式（4096）预热出来的 worker
 *   会被工作模式（16384）复用 —— 写长文档时又被截断，
 *   正是"定时炸弹"换了个马甲。
 *
 * 代价：换预算会多起一个进程。但预算在一次会话里基本不变，
 * 实际只有"预热用工作预算、聊天模式再要一个"这一种情况。
 */
export function workerFor(
  baseUrl: string,
  model: string,
  apiKey: string,
  workspace: string,
  maxTokens: number,
  onLog?: (msg: string) => void,
  identity?: { agentName?: string },
  /** 推理档位（off/low/medium/high）；进池键，不同档位不能共用 worker */
  reasoningEffort?: string,
  /** 模型真实上下文窗口；进池键（窗口不同 = 压缩策略不同） */
  contextWindow?: number,
): Worker {
  const budget = Number(maxTokens) > 0 ? Math.round(Number(maxTokens)) : 0
  // ★ 身份进键：worker 的 MCP env 在构造时定死，复用就会串身份。
  //
  // ★ 但**只有成员名进键，gid 不进**（2026-11-04 修正）：
  //   gid 是**会话级**的（一个团队组一个），worker 是**进程级**的（跨会话复用）。
  //   把 gid 烤进池键 + spawn env，等于让进程记住"我属于哪个组"，
  //   而那个组在 worker 活着期间可能早就切走了 —— 看板动作会记到旧组名下。
  //
  //   而且这会让**预热白做**：预热时还没有 gid（gid 是开会话才有的），
  //   池键算出来跟干活时不一样，真正干活时照样冷启动 —— 预热的意义全没了。
  //
  //   所以 gid 改成由后端按"当前活跃组"解析（MCP 侧不传 groupId，
  //   server.ts 的 currentGroupId 会回退到 current_group 设置）。
  //   成员名进键就够了：成员名来自 agents.name，是全局唯一的，
  //   而"谁领的活""谁发的信"要认的正是人，不是组。
  //
  // ★ workspace **必须**进键（2026-11-04 修正）：
  //   worker 的 cwd 是**首次 initialize 时**定死的 ——
  //   `initialize()` 开头就是 `if (this.ready) return`，
  //   而每轮的 `session/prompt` 请求并不带 cwd。
  //   也就是说：worker 一旦初始化过，之后复用它就永远待在**当时那个目录**。
  //
  //   以前池键是 baseUrl|model|budget，不含 workspace ——
  //   预热时用 Release/data/dsh-e2e 初始化，干活时复用同一个 worker，
  //   agent 就在 e2e 目录里干活，而不是用户选的工作目录。
  //   交付物写错地方、隔离工作区形同虚设、验收门永远判"没产出"。
  //
  //   修法是让池键跟着 workspace 走：不同工作目录 → 不同 worker → cwd 正确。
  //   代价是切组会起新进程（冷启动几秒），换来的是"agent 真的在干活的那个目录里"。
  const who = String(identity?.agentName ?? '')
  const ws = String(workspace ?? '')
  const k = `${keyOf(baseUrl, model)}|${budget}|${who}|${ws}|${String(reasoningEffort ?? '')}|${Number(contextWindow) || 0}`
  let w = pool.get(k)
  // 被 stop 杀掉 / 自己退出的 worker 不能复用，否则下一轮直接失败
  if (w && !w.isAlive()) {
    pool.delete(k)
    w = undefined
  }
  if (!w) {
    w = new Worker(
      { baseUrl, model, keyTail: apiKey.slice(-4), agentName: identity?.agentName, reasoningEffort, contextWindow },
      apiKey,
      workspace,
      budget,
      onLog,
    )
    pool.set(k, w)
  }
  return w
}

export function disposeWorkers(): void {
  for (const [, w] of pool) w.kill()
  pool.clear()
}
