/**
 * 成员级原生 CLI 执行后端。
 *
 * 默认成员仍走统一的 DSH 工具栈；开启后，Codex / Claude Code / DeepSeek DSH /
 * Qwen Code / Kimi Code / 自定义非交互 CLI 会在成员自己的工作目录里执行同一份
 * 任务提示，并使用该 CLI 自己的登录态、工具与权限。产品层只负责路由、超时、
 * 停止和输出映射。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { killTree } from '../own/shell.ts'
import { presetArgv } from './agentAdapters/presets.ts'

export type MemberCliMode = 'builtin' | 'cli'
export type MemberCliPreset = 'codex' | 'claude' | 'dsh' | 'qwen' | 'kimi' | 'gemini' | 'minimax' | 'crush' | 'custom'

export interface MemberCliConfig {
  mode: MemberCliMode
  preset: MemberCliPreset
  command: string
  args: string[]
  useMemberModel: boolean
}

export interface MemberCliStep {
  id: string
  name: string
  target: string
}

export interface MemberCliTurnResult {
  ok: boolean
  text: string
  rawError: string
  steps: number
  elapsedMs: number
  firstTextMs: number | null
  usage: { input: number; output: number; reasoning: number; estimated: boolean } | null
  timedOut: boolean
  cancelled: boolean
}

export interface MemberCliTurnParams {
  sessionKey: string
  cfg: MemberCliConfig
  workspace: string
  prompt: string
  model?: string
  permission: 'read-only' | 'workspace-write' | 'danger-full-access'
  maxSteps?: number
  timeoutMs?: number
  memberName?: string
  taskId?: string
  runId?: string
  /** 本次尝试的 dispatch 凭证（R3）：CLI 写 outbox 时必须原样带回来 */
  dispatchId?: string
  onText?: (delta: string) => void
  onStepStart?: (step: MemberCliStep) => void
  onStepEnd?: (step: MemberCliStep, ok: boolean, ms: number) => void
}

const PRESET_COMMANDS: Record<Exclude<MemberCliPreset, 'custom'>, string> = {
  codex: 'codex',
  claude: 'claude',
  dsh: 'dsh',
  qwen: 'qwen',
  kimi: 'kimi',
  gemini: 'gemini',
  minimax: 'mcode',
  crush: 'crush',
}

function splitArgs(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String).map((item) => item.trim()).filter(Boolean)
  }
  const text = String(value ?? '').trim()
  if (!text) return []
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text) as unknown
      if (Array.isArray(parsed)) return parsed.map(String).map((item) => item.trim()).filter(Boolean)
    } catch {
      /* 不是 JSON 就按逐行参数解析 */
    }
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

/** 解析成员配置；空值/坏 JSON 都 fail-closed 回内置 DSH。 */
export function parseMemberCliConfig(raw: unknown): MemberCliConfig {
  let value: any = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      value = null
    }
  }
  const preset: MemberCliPreset = ['codex', 'claude', 'dsh', 'qwen', 'kimi', 'gemini', 'minimax', 'crush', 'custom']
    .includes(String(value?.preset))
    ? String(value.preset) as MemberCliPreset
    : 'codex'
  const mode: MemberCliMode = String(value?.mode) === 'cli' ? 'cli' : 'builtin'
  return {
    mode,
    preset,
    command: String(value?.command ?? '').trim()
      || (preset === 'custom' ? '' : PRESET_COMMANDS[preset]),
    args: splitArgs(value?.args),
    useMemberModel: value?.useMemberModel === true,
  }
}

export function readMemberCliConfig(
  db: { prepare: (sql: string) => { get: (...args: unknown[]) => unknown } } | null | undefined,
  agentId: string,
): MemberCliConfig {
  if (!db || !agentId) return parseMemberCliConfig(null)
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key=?1').get(`memberCli.${agentId}`) as
      | { value?: string }
      | undefined
    return parseMemberCliConfig(row?.value)
  } catch {
    return parseMemberCliConfig(null)
  }
}

/** 按预设生成非交互参数；实现已收敛到 `agentAdapters/presets.ts`（R4，适配器共用）。 */
export function memberCliArgs(
  cfg: MemberCliConfig,
  permission: MemberCliTurnParams['permission'],
  model = '',
): string[] {
  return presetArgv(cfg, permission, model)
}

const activeCliRuns = new Map<string, AbortController>()

function quoteWindowsArg(value: string): string {
  const text = String(value ?? '')
  if (!/[\s"&|<>^]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

/**
 * 生成 spawn 用的 (command, args)。
 *
 * Windows 下 .cmd/.bat 或**裸命令名**（npm/pnpm 全局 shim 常是 `claude`/`qwen` 这种
 * 裸名，Node 的 shell:false 只认 .exe/.com，直接 spawn 会 ENOENT/EINVAL）必须交给
 * cmd.exe 包装。只有明确的 .exe/.com 才直接 spawn。
 */
function cliSpawnSpec(command: string, args: string[]): { command: string; args: string[] } {
  if (process.platform === 'win32' && !/\.(?:exe|com)$/i.test(command)) {
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', [quoteWindowsArg(command), ...args.map(quoteWindowsArg)].join(' ')],
    }
  }
  return { command, args }
}

export function cancelMemberCliTurn(sessionKey: string): boolean {
  const controller = activeCliRuns.get(String(sessionKey || ''))
  if (!controller) return false
  controller.abort(new Error('用户停止'))
  return true
}

/** 成员设置里的“测试连接”：只跑 CLI 的 --version，不调用模型、不消耗额度。 */
export async function probeMemberCli(
  cfg: MemberCliConfig,
  cwd = process.cwd(),
  timeoutMs = 8_000,
): Promise<{ ok: boolean; output: string; error: string; ms: number }> {
  const started = Date.now()
  if (!cfg.command) return { ok: false, output: '', error: 'CLI 命令为空', ms: 0 }
  const launch = cliSpawnSpec(cfg.command, ['--version'])
  return await new Promise((resolve) => {
    let output = ''
    let error = ''
    let settled = false
    let child: ReturnType<typeof spawn>
    const finish = (result: { ok: boolean; output: string; error: string; ms: number }): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    try {
      child = spawn(launch.command, launch.args, {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e: any) {
      finish({ ok: false, output: '', error: String(e?.message ?? e), ms: Date.now() - started })
      return
    }
    const timer = setTimeout(() => {
      killTree(child.pid)
      finish({ ok: false, output, error: `CLI 检查超过 ${timeoutMs}ms`, ms: Date.now() - started })
    }, Math.max(1_000, timeoutMs))
    child.stdout?.on('data', (chunk: Buffer) => {
      output = `${output}${chunk.toString('utf8')}`.slice(-4_000)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      error = `${error}${chunk.toString('utf8')}`.slice(-4_000)
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      finish({ ok: false, output, error: e.message, ms: Date.now() - started })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      finish({
        ok: code === 0,
        output: output.trim(),
        error: code === 0 ? '' : (error.trim() || `CLI 退出码 ${code}`),
        ms: Date.now() - started,
      })
    })
  })
}

/**
 * 带缓存的可用性探测（2026-12-06）：成员每轮都进 CLI 分支前先探一次太浪费，
 * 同一个命令 + 参数在一个进程里只探一次；失败结果 30 秒后过期，装好 CLI 不用重启。
 */
const probeCache = new Map<string, Promise<{ ok: boolean; output: string; error: string; ms: number }>>()

export function probeMemberCliCached(cfg: MemberCliConfig): Promise<{ ok: boolean; output: string; error: string; ms: number }> {
  const key = `${cfg.command}\u0000${cfg.args.join('\u0000')}`
  const hit = probeCache.get(key)
  if (hit) return hit
  const pending = probeMemberCli(cfg).then((result) => {
    if (!result.ok) {
      const timer = setTimeout(() => probeCache.delete(key), 30_000)
      if (typeof timer.unref === 'function') timer.unref()
    }
    return result
  })
  probeCache.set(key, pending)
  return pending
}

/**
 * 跑一轮成员 CLI。提示只通过 stdin 传入，不拼进 shell 命令，避免任务文本变成命令参数。
 */
export async function runMemberCliTurn(params: MemberCliTurnParams): Promise<MemberCliTurnResult> {
  const started = Date.now()
  const cfg = params.cfg
  if (!cfg.command) {
    return {
      ok: false,
      text: '',
      rawError: 'CLI 执行命令为空',
      steps: 0,
      elapsedMs: 0,
      firstTextMs: null,
      usage: null,
      timedOut: false,
      cancelled: false,
    }
  }
  const args = memberCliArgs(cfg, params.permission, params.model)
  // ★ 统一任务文件（2026-12-07）：所有 CLI 都从工作区的 .agentteams/team/prompts/
  //   读完整任务（含身份卡/契约/历史补灌），stdin 只递一句不含空格的短指令。
  //   这样 Kimi 的 `-p` 长度限制、Windows 命令行上限、以及各家"裸 stdin 行为不一致"
  //   都不再是分叉点；custom 保留原样（未知 CLI 的契约）。
  let promptFile = ''
  let cliPrompt = params.prompt
  // ★ 用户插话（2026-12-24）：CLI 成员没有会话记忆，也收不到产品消息 ——
  //   收件箱里那条 type=steer 是他唯一能知道"用户临时改主意"的通道。
  //   所以把"每步读一次收件箱"写进任务提示：他每个工具步都会照这条规则去看一眼。
  //   （custom 预设也带 —— 规则说的是工作区里的文件路径，跟 CLI 厂商无关。）
  const steerMember = String(params.memberName ?? '').trim()
  const steerRule = steerMember
    ? `\n\n【用户插话（随时可能出现）】\n` +
      `· 每一步开始前，读一次你的收件箱 \`.agentteams/team/inbox/${steerMember}.jsonl\`，只看 type=steer 的行。\n` +
      `· 读到还没处理过的 steer（它的 ts 不在 \`.agentteams/team/inbox/${steerMember}.ack.jsonl\` 里）就立刻按它调整当前方向；没有新 steer 就继续原任务。\n` +
      `· 处理完把那条 steer 的 ts 追加进 \`.agentteams/team/inbox/${steerMember}.ack.jsonl\`（每行一个时间戳字符串），别重复处理同一条。\n`
    : ''
  if (cfg.preset !== 'custom') {
    try {
      const dir = join(params.workspace, '.agentteams', 'team', 'prompts')
      mkdirSync(dir, { recursive: true })
      const id = createHash('sha1').update(String(params.sessionKey) + cfg.preset).digest('hex').slice(0, 12)
      const rel = `.agentteams/team/prompts/${cfg.preset}-${id}.md`
      promptFile = join(params.workspace, rel)
      writeFileSync(promptFile, `${params.prompt}${steerRule}`, 'utf8')
      const read = `读取${rel}并严格执行其中的任务`
      if (cfg.preset === 'kimi') args.push('-p', read)
      else cliPrompt = `${read}；执行完只输出最终结果，不要复述过程`
    } catch (e) {
      return {
        ok: false,
        text: '',
        rawError: `CLI 任务提示落盘失败：${String((e as Error)?.message ?? e)}`,
        steps: 0,
        elapsedMs: Date.now() - started,
        firstTextMs: null,
        usage: null,
        timedOut: false,
        cancelled: false,
      }
    }
  } else if (steerRule) {
    cliPrompt = `${params.prompt}${steerRule}`
  }
  const controller = new AbortController()
  activeCliRuns.set(params.sessionKey, controller)
  let child: ReturnType<typeof spawn> | null = null
  let lineBuffer = ''
  let stderr = ''
  let text = ''
  let firstTextMs: number | null = null
  let usage: MemberCliTurnResult['usage'] = null
  let timedOut = false
  let cancelled = false
  let errorText = ''
  let stepCount = 0
  let stepLimitHit = false
  let processStep: MemberCliStep | null = null
  const startedSteps = new Map<string, number>()
  const emittedText = new Map<string, number>()
  const timeoutMs = Math.max(1_000, Number(params.timeoutMs) || 30 * 60 * 1000)

  const appendText = (piece: string): void => {
    const clean = String(piece ?? '')
    if (!clean) return
    text += clean
    if (firstTextMs === null) firstTextMs = Date.now() - started
    params.onText?.(clean)
  }
  const maxStepReached = (): boolean => {
    const max = Math.max(0, Number(params.maxSteps) || 0)
    if (max === 0) return false
    if (stepCount < max) return false
    stepLimitHit = true
    controller.abort(new Error(`步数超限：${max}`))
    return true
  }
  const startStep = (id: string, name: string, target: string): void => {
    if (maxStepReached()) return
    startedSteps.set(id, Date.now())
    params.onStepStart?.({ id, name, target })
  }
  const endStep = (id: string, ok: boolean, target = ''): void => {
    const startedAt = startedSteps.get(id)
    if (startedAt === undefined) return
    startedSteps.delete(id)
    params.onStepEnd?.({ id, name: '', target }, ok, Date.now() - startedAt)
  }
  const consumeJsonLine = (line: string): void => {
    let event: any
    try {
      event = JSON.parse(line)
    } catch {
      appendText(`${line}\n`)
      return
    }
    if (cfg.preset === 'codex') {
      const item = event?.item
      const id = String(item?.id ?? event?.call_id ?? `step-${stepCount + 1}`)
      if ((event?.type === 'item.started' || event?.type === 'item.updated') && item?.type === 'command_execution') {
        if (!startedSteps.has(id)) {
          stepCount += 1
          startStep(id, 'command_execution', String(item.command ?? item.aggregated_output ?? '命令'))
        }
      }
      if (event?.type === 'item.completed' && item?.type === 'command_execution') {
        if (!startedSteps.has(id)) {
          stepCount += 1
          startStep(id, 'command_execution', String(item.command ?? '命令'))
        }
        endStep(id, Number(item.exit_code ?? 0) === 0, String(item.command ?? ''))
      }
      if (event?.type === 'item.completed' && item?.type === 'agent_message') {
        const next = String(item.text ?? '')
        const seen = emittedText.get(id) || 0
        appendText(next.slice(seen))
        emittedText.set(id, next.length)
      }
      if (event?.type === 'turn.completed' && event?.usage) {
        usage = {
          input: Number(event.usage.input_tokens ?? 0) || 0,
          output: Number(event.usage.output_tokens ?? 0) || 0,
          reasoning: Number(event.usage.reasoning_output_tokens ?? 0) || 0,
          estimated: false,
        }
      }
      if (event?.type === 'error' || event?.type === 'turn.failed') {
        errorText = String(event?.message ?? event?.error?.message ?? event?.error ?? 'CLI 执行失败')
      }
      return
    }
    if (cfg.preset === 'kimi') {
      // Kimi stream-json：assistant.tool_calls / tool 结果 / assistant.content。
      if (event?.role === 'assistant' && Array.isArray(event?.tool_calls)) {
        for (const [index, call] of event.tool_calls.entries()) {
          const id = String(call?.id ?? `${event?.session_id ?? 'kimi'}-${index}`)
          stepCount += 1
          startStep(id, String(call?.function?.name ?? 'tool'), String(call?.function?.arguments ?? '').slice(0, 160))
        }
      }
      if (event?.role === 'tool') {
        endStep(String(event.tool_call_id ?? ''), true, String(event.content ?? '').slice(0, 160))
      }
      if (event?.role === 'assistant' && typeof event?.content === 'string') {
        appendText(event.content)
      }
      if (event?.role === 'error') {
        errorText = String(event?.content ?? event?.message ?? 'Kimi 执行失败')
      }
      return
    }
    if (cfg.preset === 'claude' || cfg.preset === 'qwen') {
      if (event?.type === 'assistant' && Array.isArray(event?.message?.content)) {
        for (const [index, block] of event.message.content.entries()) {
          if (block?.type === 'text') appendText(String(block.text ?? ''))
          if (block?.type === 'thinking' || block?.type === 'redacted_thinking') {
            const think = String(block.thinking ?? block.text ?? '').trim()
            if (think) {
              const id = `${event.message.id ?? 'msg'}-think-${index}`
              stepCount += 1
              startStep(id, 'thinking', think.slice(0, 300))
              endStep(id, true, '')
            }
          }
          if (block?.type === 'tool_use') {
            const id = String(block.id ?? `${event.message.id}-${index}`)
            stepCount += 1
            startStep(id, String(block.name ?? 'tool'), String(JSON.stringify(block.input ?? {}).slice(0, 160)))
          }
        }
      }
      if (event?.type === 'user' && Array.isArray(event?.message?.content)) {
        for (const block of event.message.content) {
          if (block?.type !== 'tool_result') continue
          endStep(String(block.tool_use_id ?? ''), block.is_error !== true, '')
        }
      }
      if (event?.type === 'result') {
        if (!text.trim()) appendText(String(event.result ?? ''))
        if (event?.usage) {
          usage = {
            input: Number(event.usage.input_tokens ?? 0) || 0,
            output: Number(event.usage.output_tokens ?? 0) || 0,
            reasoning: 0,
            estimated: false,
          }
        }
        if (event.is_error) errorText = String(event.result ?? 'CLI 执行失败')
      }
      return
    }
    if (cfg.preset === 'minimax') {
      const item = event?.item
      const id = String(item?.id ?? `step-${stepCount + 1}`)
      // mcode 的 headless 事件：item.completed/agent_message 带最终正文；
      // command_execution 与 codex 同名，按同一套步骤语义处理。
      if (event?.type === 'item.started' || event?.type === 'item.updated') {
        if (item?.type === 'command_execution' && !startedSteps.has(id)) {
          stepCount += 1
          startStep(id, 'command_execution', String(item.command ?? '命令'))
        }
      }
      if (event?.type === 'item.completed' && item?.type === 'command_execution') {
        if (!startedSteps.has(id)) {
          stepCount += 1
          startStep(id, 'command_execution', String(item.command ?? '命令'))
        }
        endStep(id, Number(item.exitCode ?? item.exit_code ?? 0) === 0, String(item.command ?? ''))
      }
      if (event?.type === 'item.completed' && (item?.type === 'reasoning' || item?.type === 'thinking')) {
        const think = String(item.content ?? item.text ?? '').trim()
        if (think) {
          const rid = `${id}:reasoning`
          stepCount += 1
          startStep(rid, 'thinking', think.slice(0, 300))
          endStep(rid, true, '')
        }
      }
      if (event?.type === 'item.completed' && item?.type === 'agent_message') {
        const next = String(item.content ?? item.text ?? '')
        const seen = emittedText.get(id) || 0
        appendText(next.slice(seen))
        emittedText.set(id, next.length)
      }
      if (event?.type === 'turn.completed' && event?.usage) {
        usage = {
          input: Number(event.usage.inputTokens ?? event.usage.input_tokens ?? 0) || 0,
          output: Number(event.usage.outputTokens ?? event.usage.output_tokens ?? 0) || 0,
          reasoning: Number(event.usage.reasoningTokens ?? event.usage.reasoning_output_tokens ?? 0) || 0,
          estimated: false,
        }
      }
      if (event?.type === 'exec.completed' && !text.trim() && event?.result?.output) {
        appendText(String(event.result.output))
      }
      if (event?.type === 'turn.failed' || event?.type === 'error' || event?.type === 'exec.failed') {
        errorText = String(event?.message ?? event?.error?.message ?? event?.error ?? 'CLI 执行失败')
      }
      return
    }
    appendText(`${line}\n`)
  }
  const consumeChunk = (chunk: string): void => {
    if (cfg.preset === 'custom' || cfg.preset === 'crush') {
      appendText(chunk)
      return
    }
    lineBuffer += chunk
    let newline = lineBuffer.indexOf('\n')
    while (newline >= 0) {
      const line = lineBuffer.slice(0, newline).replace(/\r$/, '')
      lineBuffer = lineBuffer.slice(newline + 1)
      if (line.trim()) consumeJsonLine(line)
      newline = lineBuffer.indexOf('\n')
    }
  }

  return await new Promise<MemberCliTurnResult>((resolve) => {
    const finish = (code: number | null): void => {
      if (lineBuffer.trim()) consumeJsonLine(lineBuffer)
      for (const id of [...startedSteps.keys()]) endStep(id, code === 0)
      if (promptFile) {
        try {
          rmSync(promptFile, { force: true })
        } catch {
          /* 临时提示文件删不掉不影响结论 */
        }
      }
      if (processStep) {
        params.onStepEnd?.(processStep, code === 0 && !timedOut && !cancelled, Date.now() - started)
      }
      activeCliRuns.delete(params.sessionKey)
      const hasFailure = Boolean(errorText || timedOut || cancelled || stepLimitHit || (code !== null && code !== 0))
      const failure = [
        errorText,
        hasFailure ? stderr.trim() : '',
        timedOut ? `CLI 超过 ${Math.round(timeoutMs / 1000)} 秒未结束` : '',
        cancelled ? 'CLI 已被用户停止' : '',
        stepLimitHit ? `CLI 超过 ${params.maxSteps} 步预算` : '',
        code && code !== 0 ? `CLI 退出码 ${code}` : '',
      ].filter(Boolean).join('\n')
      if (cfg.preset === 'kimi' && !usage && code === 0) {
        // Kimi 的 stream-json 不带 usage；按字符数做保守估算，并标 estimated，
        // 避免聊天框的 token 栏完全空白（不是账单口径）。
        usage = {
          input: Math.ceil(params.prompt.length / 4),
          output: Math.ceil(text.length / 4),
          reasoning: 0,
          estimated: true,
        }
      }
      resolve({
        ok: !failure && code === 0,
        text: text.trim(),
        rawError: failure.slice(0, 2_000),
        steps: stepCount,
        elapsedMs: Date.now() - started,
        firstTextMs,
        usage,
        timedOut,
        cancelled,
      })
    }

    try {
      const launch = cliSpawnSpec(cfg.command, args)
      child = spawn(launch.command, launch.args, {
        cwd: params.workspace,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          AT_MEMBER_NAME: params.memberName || '',
          AT_TASK_ID: params.taskId || '',
          AT_RUN_ID: params.runId || '',
          AT_DISPATCH_ID: params.dispatchId || '',
        },
      })
    } catch (error: any) {
      activeCliRuns.delete(params.sessionKey)
      resolve({
        ok: false,
        text: '',
        rawError: String(error?.message ?? error),
        steps: 0,
        elapsedMs: Date.now() - started,
        firstTextMs: null,
        usage: null,
        timedOut: false,
        cancelled: false,
      })
      return
    }

    processStep = { id: 'cli', name: cfg.preset, target: cfg.command }
    params.onStepStart?.(processStep)
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('CLI 超时'))
    }, timeoutMs)
    const abort = (): void => {
      if (!timedOut && !stepLimitHit) cancelled = true
      killTree(child?.pid)
    }
    controller.signal.addEventListener('abort', abort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      consumeChunk(chunk.toString('utf8'))
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-12_000)
    })
    child.on('error', (error) => {
      errorText = error.message
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      controller.signal.removeEventListener('abort', abort)
      finish(code)
    })
    child.stdin?.end(cfg.preset === 'kimi' ? undefined : cliPrompt)
  })
}
