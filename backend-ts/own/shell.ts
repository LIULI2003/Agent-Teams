/**
 * 自有 shell 执行器（2026-11-22 起，替代 vendor 里的 DSH bash/pwsh 能力）
 *
 * 这是"让引擎变成我们自己的"的第一块：成员跑命令的能力，我们自己实现。
 *
 * 行为契约对齐 DSH 的 shell seam（读 vendor 的 d.ts 确认的语义）：
 *   · resolve(request) → spec：填默认值 + 钳制上限（DSH 的 ShellExecutor.resolve）
 *   · execute(spec) → 进程句柄：前台 = 调用方 await result；后台 = 只拿句柄
 *   · result() 只在基础设施失败时 reject；非零退出 / 超时 / 中止都 resolve
 *     （带 timedOut / aborted 标记）—— 和 DSH 完全一致，调用方不用改
 *   · readOutput() 增量读：连续读取不重复输出（DSH 的 ShellProcess.readOutput）
 *   · 超时：Windows 上 taskkill /T /F 杀整棵进程树（DSH 的 grace kill 等价物）
 *
 * 实现差异（不是复制）：
 *   · 不依赖 cordis / ctx.subprocess —— 直接用 node:child_process
 *   · 输出缓冲：内存 64KB 上限，超出 spill 到临时文件（对齐 DSH 的 maxSpillBytes 思路）
 *   · 编码：固定 UTF-8 输出，前置语句钉死编码（对齐 DSH 的 ENCODING_PREAMBLE 目的）
 */
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, createWriteStream, existsSync, mkdtempSync, openSync, readSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 找可用的 shell（按优先级）：
 *   ① pwsh 7（绝对路径）—— UTF-8 原生，前置编码语句可靠
 *   ② powershell.exe 5.1（系统必带）—— 支持 UTF8 前置
 *   ③ cmd.exe（最后兜底）—— 需要 chcp 65001
 * 返回 { prog, makeArgs }：makeArgs(command) 生成 argv。
 */
interface ShellChoice {
  prog: string
  makeArgs: (command: string) => string[]
}

function pickShell(): ShellChoice {
  const pwshCandidates = [
    String(process.env.PWSH_PATH ?? '').trim(),
    'C:/Program Files/PowerShell/7/pwsh.exe',
    'C:/Program Files (x86)/PowerShell/7/pwsh.exe',
  ].filter(Boolean)
  for (const p of pwshCandidates) {
    if (existsSync(p)) {
      return {
        prog: p,
        makeArgs: (cmd) => [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
          '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' + cmd,
        ],
      }
    }
  }
  // 系统 PowerShell 5.1 一定在（Windows 10/11）
  const ps51 = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
  if (existsSync(ps51)) {
    return {
      prog: ps51,
      makeArgs: (cmd) => [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); ' + cmd,
      ],
    }
  }
  // 兜底 cmd（UTF-8 代码页）
  return {
    prog: process.env.ComSpec ?? 'cmd.exe',
    makeArgs: (cmd) => ['/D', '/C', 'chcp 65001 >nul & ' + cmd],
  }
}

// ── 请求 / 规格 / 结果（名字刻意用自己的，但字段语义对齐 DSH）──────────

export interface ShellExecRequest {
  command: string
  description?: string
  workdir?: string
  /** 后台执行：true 时 execute 立刻返回句柄 */
  runInBackground?: boolean
  /** 单条命令上限，默认 120s */
  timeoutMs?: number
  /** 输出静默多久算"告一段落"（前台等待用），默认 1200ms */
  silenceMs?: number
  /** 输出直写这个日志文件（沙箱安全，不 pipe）；设了就没法增量读 */
  logFile?: ShellLogFileOptions
}

export interface ShellExecSpec {
  command: string
  description: string
  workdir: string
  timeoutMs: number
  silenceMs: number
  logFile?: ShellLogFileOptions
}

export interface ShellRunResult {
  spec: ShellExecSpec
  exitCode: number | null
  ok: boolean
  timedOut: boolean
  aborted: boolean
  /** 输出尾部（增量读取之外的最后收尾） */
  tail: string
  elapsedMs: number
}

export interface ShellRead {
  output: string
  truncated: boolean
  spillFile?: string
}

export interface ShellExec {
  id: string
  spec: ShellExecSpec
  /** 进程结束（含被杀）时 settle；从不 reject */
  done: Promise<void>
  /** 前台语义：等进程结束拿结果 */
  result(): Promise<ShellRunResult>
  /** 增量读：返回自上次读取以来的新输出 */
  readOutput(): ShellRead
  /** 杀进程（连同进程树） */
  kill(reason?: 'timeout' | 'abort'): void
}

// ── 常量（对齐 DSH 的默认值，但不抄实现）────────────────────────────

const DEFAULT_TIMEOUT_MS = 120_000
const MAX_TIMEOUT_MS = 10 * 60_000
const DEFAULT_SILENCE_MS = 1_200
/** 内存输出上限；超出 spill 到临时文件 */
const MAX_IN_MEMORY_BYTES = 64 * 1024
/** 增量读的游标基座 */
const TICK = 64

/**
 * 输出直写日志文件（可选）。
 *
 * 为什么需要它（verify.ts 的教训，见那边的注释）：
 *   ① 沙箱/企业安全策略会禁止子进程开命名管道 → `stdio:'pipe'` 直接 spawn EPERM；
 *   ② 构建日志动辄几万行，pipe + 内存截断容易出问题；
 *   ③ 跑崩了日志还在，用户/成员能自己去看完整输出。
 * 设了 logFile 之后，stdout/stderr 都继承这个文件句柄，进程内不再收 pipe。
 */
export interface ShellLogFileOptions {
  /** 日志文件绝对路径（父目录必须存在） */
  path: string
  /** true = 追加，false/省略 = 覆盖 */
  append?: boolean
}

/**
 * 杀整棵进程树（Windows 用 taskkill /T /F，其余用进程组 SIGKILL）。
 *
 * 导出给别的模块复用：verify.ts / terminals.ts / procrun.ts 各自都写过一遍
 * 同样的逻辑，那是真正该合并的重复。
 */
export function killTree(pid: number | undefined): void {
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 })
    } else {
      process.kill(-pid, 'SIGKILL')
    }
  } catch {
    /* 进程可能已经没了 */
  }
}

export class OwnShell {
  constructor() {}

  /** 填默认值 + 钳制上限（对齐 DSH 的 resolve） */
  resolve(req: ShellExecRequest): ShellExecSpec {
    const command = String(req.command ?? '')
    if (!command.trim()) throw new Error('command 不能为空')
    return {
      command,
      description: String(req.description ?? '').slice(0, 200),
      workdir: String(req.workdir ?? process.cwd()),
      timeoutMs: Math.min(Math.max(1, Number(req.timeoutMs ?? DEFAULT_TIMEOUT_MS)), MAX_TIMEOUT_MS),
      silenceMs: Math.max(200, Number(req.silenceMs ?? DEFAULT_SILENCE_MS)),
      ...(req.logFile?.path ? { logFile: { path: String(req.logFile.path), append: req.logFile.append === true } } : {}),
    }
  }

  /** 起一个进程，返回句柄（前台/后台只是调用方怎么 await 的区别） */
  execute(spec: ShellExecSpec): Promise<ShellExec> {
    return new Promise((resolveExec, rejectExec) => {
      const id = `sh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

      // 输出缓冲：内存块 + 溢出文件
      const chunks: Buffer[] = []
      let memBytes = 0
      let spillPath = ''
      let spillStream: ReturnType<typeof createWriteStream> | null = null
      let truncated = false
      let cursor = 0 // 增量读游标

      // 状态
      let exitCode: number | null = null
      let timedOut = false
      let aborted = false
      let settleErr: string | null = null
      let finished = false

      const startedAt = Date.now()
      let child: ReturnType<typeof spawn>

      // 找可用的 shell（pwsh 7 → PowerShell 5.1 → cmd）
      const shellChoice = pickShell()

      const collectTail = (): string => {
        let out = Buffer.concat(chunks).toString('utf8')
        if (spillPath) {
          try {
            const size = statSync(spillPath).size
            const fd = openSync(spillPath, 'r')
            try {
              const start = Math.max(0, size - 16_000)
              const buf = Buffer.alloc(size - start)
              readSync(fd, buf, 0, buf.length, start)
              out += buf.toString('utf8')
            } finally {
              closeSync(fd)
            }
          } catch {
            /* ignore */
          }
        }
        return out.slice(-16_000)
      }

      const settle = (): void => {
        if (finished) return
        finished = true
        try {
          spillStream?.end()
        } catch {
          /* ignore */
        }
      }

      const finish = (): ShellRunResult => {
        settle()
        const tail = collectTail()
        return {
          spec,
          exitCode,
          ok: exitCode === 0 && !timedOut && !aborted,
          timedOut,
          aborted,
          tail,
          elapsedMs: Date.now() - startedAt,
        }
      }

      const onData = (buf: Buffer): void => {
        if (memBytes + buf.length <= MAX_IN_MEMORY_BYTES) {
          chunks.push(buf)
          memBytes += buf.length
          return
        }
        // 溢出：开 spill 文件，把已有内存块也倒进去
        truncated = true
        try {
          if (!spillStream) {
            spillPath = join(mkdtempSync(join(tmpdir(), 'ownshell-')), 'out.log')
            spillStream = createWriteStream(spillPath, { flags: 'a' })
            for (const c of chunks) spillStream.write(c)
            chunks.length = 0
            memBytes = 0
          }
          spillStream.write(buf)
        } catch {
          /* spill 失败就把这块丢掉，不影响命令本身 */
        }
      }

      let killReason: 'timeout' | 'abort' | null = null
      let timer: NodeJS.Timeout | null = null
      // logFile 模式：输出直写文件，进程内不收 pipe（沙箱安全，见 ShellLogFileOptions）
      let logFd = -1

      try {
        let stdio: 'pipe' | number = 'pipe'
        if (spec.logFile?.path) {
          logFd = openSync(spec.logFile.path, spec.logFile.append ? 'a' : 'w')
          stdio = logFd
        }
        child = spawn(shellChoice.prog, shellChoice.makeArgs(spec.command), {
          cwd: spec.workdir,
          windowsHide: true,
          shell: false,
          stdio: ['ignore', stdio === 'pipe' ? 'pipe' : stdio, stdio === 'pipe' ? 'pipe' : stdio],
        })
        // 句柄已由子进程继承，父进程立刻关掉
        if (logFd >= 0) {
          try {
            closeSync(logFd)
          } catch {
            /* ignore */
          }
          logFd = -1
        }
      } catch (e) {
        settleErr = String((e as Error)?.message ?? e)
        const exec: ShellExec = {
          id,
          spec,
          done: Promise.resolve(),
          result: () => Promise.reject(new Error(settleErr ?? 'spawn 失败')),
          readOutput: () => ({ output: '', truncated: false }),
          kill: () => {},
        }
        resolveExec(exec)
        return
      }

      child.stdout?.on('data', onData)
      child.stderr?.on('data', onData)

      child.on('error', (e) => {
        settleErr = String(e.message ?? e)
        settle()
      })

      child.on('close', (code) => {
        exitCode = typeof code === 'number' ? code : 1
        if (timer) clearTimeout(timer)
        settle()
      })

      // 超时 → 杀整棵进程树（对齐 DSH onExpiry: 'kill'）
      timer = setTimeout(() => {
        if (!finished) {
          timedOut = true
          killReason = 'timeout'
          killTree(child.pid)
        }
      }, spec.timeoutMs)

      const done = new Promise<void>((res) => {
        child.on('close', () => res())
        child.on('error', () => res())
      })

      const exec: ShellExec = {
        id,
        spec,
        done,
        result: () =>
          new Promise<ShellRunResult>((res, rej) => {
            if (settleErr) {
              rej(new Error(settleErr))
              return
            }
            done.then(() => res(finish()))
          }),
        readOutput: (): ShellRead => {
          const raw = Buffer.concat(chunks).toString('utf8')
          if (cursor >= raw.length && !spillPath) {
            // 没有任何新输出：返回空增量
            return { output: '', truncated: false }
          }
          const slice = raw.slice(cursor)
          cursor = raw.length
          return { output: slice.slice(-16_000), truncated: truncated || slice.length > 16_000, spillFile: spillPath || undefined }
        },
        kill: (reason = 'abort') => {
          if (finished) return
          aborted = reason === 'abort'
          killReason = reason
          killTree(child.pid)
        },
      }
      resolveExec(exec)
    })
  }
}

/** 单个共享实例（本模块导出的唯一入口） */
export const ownShell = new OwnShell()
