/**
 * DSH SDK 适配层（2026-11-22 起，替换 core/dsh_sdk.ts 的手写 JSON-RPC）
 *
 * 之前 490 行手写了 initialize / session/prompt / NDJSON 解析 / worker 池。
 * DSH 官方 SDK（@deepseek-ai/dsh-sdk-client）把这些全做掉了：
 *   子进程生命周期（start/close/重试）、握手、run() 等到整轮 idle、
 *   onNotification 事件流、会话句柄。
 *
 * 这里只保留 server.ts 依赖的对外接口（Worker / workerFor / TurnResult），
 * 内部换成 SDK —— 调用方一行不用改。
 *
 * 保留自己写的东西（SDK 没有的）：
 *   · worker 池（baseUrl|model|budget|身份|workspace|档位|窗口 进键）
 *   · 步数上限（turn 时数 tool_use 块，超限 kill）
 *   · stderr 落盘
 *
 * 注：这是短期替换（删自研协议层）；长期目标里这一层会随 agent 循环
 * 一起换成完全自有的实现。
 */
import { createWriteStream, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'))
const VENDOR = join(ROOT, 'vendor', 'deepseek-harness')
const CLI = join(VENDOR, 'apps', 'cli', 'lib', 'bin.js')
const SDK_PATH = pathToFileURL(join(VENDOR, 'packages', 'sdk', 'client', 'lib', 'index.js')).href

// ── 类型（保持与旧 dsh_sdk.ts 一致）───────────────────────────────────

export interface WorkerKey {
  baseUrl: string
  model: string
  keyTail: string
  agentName?: string
  reasoningEffort?: string
  contextWindow?: number
}

export interface TurnResult {
  ok: boolean
  text: string
  error: string | null
  firstTextMs: number | null
  elapsedMs: number
}

// ── patch 生成（沿用 engine.ts 的 buildPatch，它是自己的代码）──────────

import { buildPatch } from '../core/engine.ts'

// ── Worker ─────────────────────────────────────────────────────────────

let sdkMod: typeof import('@deepseek-ai/dsh-sdk-client') | null = null
async function loadSdk(): Promise<typeof sdkMod> {
  if (!sdkMod) sdkMod = (await import(SDK_PATH)) as typeof import('@deepseek-ai/dsh-sdk-client')
  return sdkMod!
}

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
    /* ignore */
  }
  const trimmed = text.trim()
  if (trimmed) console.warn(`[dsh-worker] ${trimmed.slice(0, 500)}`)
}

interface PendingPatch {
  file: string
}

class Worker {
  private harness: Awaited<ReturnType<NonNullable<typeof sdkMod>['DeepSeekHarness']['prototype']['start']>> | null = null
  private harnessObj: any = null
  private alive = true
  private readonly key: WorkerKey
  private readonly apiKey: string
  private readonly workspace: string
  private readonly maxTokens: number
  private readonly onLog?: (msg: string) => void
  private patch: PendingPatch | null = null

  constructor(key: WorkerKey, apiKey: string, workspace: string, maxTokens: number, onLog?: (msg: string) => void) {
    this.key = key
    this.apiKey = apiKey
    this.workspace = workspace
    this.maxTokens = maxTokens
    this.onLog = onLog
  }

  /** 起子进程 + initialize（惰性，第一次 turn 前调） */
  async initialize(workspace: string, maxTokens: number): Promise<void> {
    if (this.harnessObj) return
    try {
      const { DeepSeekHarness } = (await loadSdk())!
      // 生成 patch（buildPatch 是我们自己的代码）
      const patchFile = buildPatch({
        prompt: '',
        model: this.key.model,
        baseUrl: this.key.baseUrl,
        apiKey: this.apiKey,
        workspace,
        permission: 'workspace-write',
        maxTokens: Number(maxTokens) > 0 ? Number(maxTokens) : 0,
        timeoutSecs: 60 * 30,
      })
      this.patch = { file: patchFile }
      const home = join(ROOT, 'Release', 'data', 'dsh-home', 'sdk')
      mkdirSync(home, { recursive: true })
      // key 通过环境变量传给 SDK 子进程（buildPatch 里 provider 的 apiKeyEnv 名）
      process.env.AGENTTEAMS_DSH_KEY = this.apiKey
      this.harnessObj = new DeepSeekHarness({
        dshBin: CLI,
        profile: 'sdk',
        patches: [patchFile],
        dshHome: home,
        cwd: workspace,
        // 路由必须指向 buildPatch 里注册的 provider（agentteams），
        // SDK 默认 deepseek-official 会去找 DEEPSEEK_API_KEY 而不是我们的 patch 路由
        provider: 'agentteams',
        model: this.key.model,
        maxTokens: Number(maxTokens) > 0 ? Number(maxTokens) : 4096,
      })
      await this.harnessObj.start()
      this.onLog?.(`sdk worker ready ${this.key.model}`)
    } catch (e) {
      this.alive = false
      const msg = String((e as Error)?.message ?? e)
      workerStderr(`initialize 失败：${msg}\n`)
      throw new Error(`SDK worker 启动失败：${msg.slice(0, 300)}`)
    }
  }

  isAlive(): boolean {
    return this.alive
  }

  kill(): void {
    this.alive = false
    try {
      void this.harnessObj?.close?.()
    } catch {
      /* ignore */
    }
    this.harnessObj = null
  }

  /** 一轮 agent 循环：SDK 的 run() 等到整轮 idle（含工具循环） */
  async turn(sessionId: string, prompt: string, timeoutMs: number, opts?: { maxSteps?: number }): Promise<TurnResult> {
    const started = Date.now()
    if (!this.harnessObj) {
      await this.initialize(this.workspace, this.maxTokens)
      if (!this.harnessObj) {
        return { ok: false, text: '', error: 'SDK worker 未就绪', firstTextMs: null, elapsedMs: Date.now() - started }
      }
    }
    let firstTextMs: number | null = null
    let steps = 0
    const MAX_STEPS = Number(opts?.maxSteps ?? 0)
    const capped = MAX_STEPS > 0
    let stepExceeded = false

    try {
      const res = await this.harnessObj.run(prompt, {
        sessionId,
        onNotification: (n: { method: string; params: Record<string, unknown> }) => {
          if (n.method !== 'session.event') return
          const p = n.params as { sessionId?: string; event?: Record<string, unknown> } | undefined
          if (!p || p.sessionId !== sessionId) return
          const ev = p.event ?? {}
          const type = String(ev.type ?? '')
          const data = (ev.data ?? {}) as Record<string, unknown>
          if (type === 'assistant/message') {
            const message = data.message as { content?: Array<Record<string, unknown>> } | undefined
            for (const block of message?.content ?? []) {
              if (block.type === 'text' && typeof block.text === 'string' && block.text) {
                if (firstTextMs === null) firstTextMs = Date.now() - started
              } else if (block.type === 'tool_use') {
                steps += 1
                if (capped && steps > MAX_STEPS && !stepExceeded) {
                  stepExceeded = true
                }
              }
            }
          }
        },
      })
      if (stepExceeded) {
        this.kill()
        return {
          ok: false,
          text: '',
          error: `步数超限：本轮已调用 ${MAX_STEPS} 次工具仍未收尾（已强制中断，避免继续烧 token）`,
          firstTextMs,
          elapsedMs: Date.now() - started,
        }
      }
      return { ok: true, text: res.finalResponse ?? '', error: null, firstTextMs, elapsedMs: Date.now() - started }
    } catch (e) {
      this.alive = false
      const msg = String((e as Error)?.message ?? e)
      workerStderr(`turn 失败：${msg}\n`)
      return { ok: false, text: '', error: msg.slice(0, 500), firstTextMs, elapsedMs: Date.now() - started }
    }
  }
}

// ── worker 池（沿用旧逻辑：池键含身份/工作区/档位/窗口）─────────────────

const pool = new Map<string, Worker>()

function keyOf(baseUrl: string, model: string): string {
  return `${baseUrl}::${model}`
}

export function workerFor(
  baseUrl: string,
  model: string,
  apiKey: string,
  workspace: string,
  maxTokens: number,
  onLog?: (msg: string) => void,
  identity?: { agentName?: string },
  reasoningEffort?: string,
  contextWindow?: number,
): Worker {
  const budget = Number(maxTokens) > 0 ? Math.round(Number(maxTokens)) : 0
  const who = String(identity?.agentName ?? '')
  const ws = String(workspace ?? '')
  const k = `${keyOf(baseUrl, model)}|${budget}|${who}|${ws}|${String(reasoningEffort ?? '')}|${Number(contextWindow) || 0}`
  let w = pool.get(k)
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
