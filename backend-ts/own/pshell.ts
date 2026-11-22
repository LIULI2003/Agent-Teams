/**
 * 持久 shell（2026-11-22）
 *
 * 解决什么问题：`own/shell.ts` 的 bash 工具每次调用都是**新进程**，
 * 所以成员必须每条命令都 `cd 项目目录`，`export` 的变量下一条就没了，
 * 激活过的虚拟环境也丢。DSH 的 `tool-bash-persistent` 就是为这个而存在的。
 *
 * 做法（和 tool-bash-persistent 同思路，自己实现）：
 *   · 长驻一个 PowerShell 子进程
 *   · 每条命令前写唯一 START 标记、后写 END 标记（带退出码）
 *   · 从 stdout 里按标记切出这条命令的输出
 *   · 状态（cwd / 环境变量 / 函数）天然保留在同一个进程里
 *
 * 可靠性优先于花哨：
 *   · **串行**：同一时刻只跑一条（内部队列），避免输出交错
 *   · **超时就重建**：命令挂住（等输入 / 死循环）时杀掉整棵进程树并重建，
 *     绝不让一个卡住的 shell 污染后面所有命令
 *   · **失败也重建**：输出里没等到 END 标记一律按"状态不可信"处理
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'

export interface PShellRunResult {
  /** 合并后的输出（stdout + stderr） */
  output: string
  /** 退出码；拿不到时为 null */
  exitCode: number | null
  timedOut: boolean
  /** 是否因为异常重建了 shell（调用方可能要在日志里标注） */
  reset: boolean
  elapsedMs: number
}

/** 找可用的 PowerShell（和 own/shell.ts 同一套优先级） */
function pickPowerShell(): string {
  const candidates = [
    String(process.env.PWSH_PATH ?? '').trim(),
    'C:/Program Files/PowerShell/7/pwsh.exe',
    'C:/Program Files (x86)/PowerShell/7/pwsh.exe',
  ].filter(Boolean)
  for (const p of candidates) if (existsSync(p)) return p
  const ps51 = 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
  if (existsSync(ps51)) return ps51
  return 'powershell.exe'
}

function killTree(pid: number | undefined): void {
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

const MARK_START = '__AT_PS_START__'
const MARK_END = '__AT_PS_END__'

export class PersistentShell {
  private child: ChildProcessWithoutNullStreams | null = null
  private buf = ''
  private seq = 0
  private busy = false
  private waiters: Array<() => void> = []
  private readonly cwd: string
  private readonly prog: string

  constructor(cwd: string) {
    this.cwd = cwd
    this.prog = pickPowerShell()
  }

  private ensure(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child
    const child = spawn(
      this.prog,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'],
      {
        cwd: this.cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    ) as ChildProcessWithoutNullStreams
    this.buf = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      this.buf += d
    })
    child.stderr.on('data', (d: string) => {
      this.buf += d
    })
    child.on('error', () => {
      /* 由 exec 的超时/标记缺失路径处理 */
    })
    // 初始化：关掉进度条之类会污染输出的东西
    child.stdin.write('$ProgressPreference = "SilentlyContinue"\n')
    child.stdin.write('[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n')
    this.child = child
    return child
  }

  /** 杀掉当前 shell（下次 exec 会自动重建） */
  reset(): void {
    const child = this.child
    this.child = null
    this.buf = ''
    if (child) killTree(child.pid)
  }

  /** 释放（进程退出时调） */
  dispose(): void {
    this.reset()
  }

  /** 等前面排队的 exec 跑完 */
  private async acquire(): Promise<void> {
    if (!this.busy) {
      this.busy = true
      return
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve))
  }

  private release(): void {
    const next = this.waiters.shift()
    if (next) next()
    else this.busy = false
  }

  /**
   * 跑一条命令。
   *
   * 返回的 output 不含标记行；exitCode 来自 PowerShell 侧的 `$LASTEXITCODE`/`$?` 合成。
   */
  async exec(command: string, timeoutMs = 120_000): Promise<PShellRunResult> {
    const startedAt = Date.now()
    await this.acquire()
    try {
      const child = this.ensure()
      const id = `${++this.seq}`
      const startMark = `${MARK_START}${id}`
      const endMark = `${MARK_END}${id}`

      // 清掉上一次残留
      this.buf = ''

      // ★ 命令必须是**单行**：实测（见下）PowerShell 的 `-Command -`（stdin 模式）
      //   对"跨行 try{} 块"不会立即执行，会一直等更多输入 → 我们等不到 END 标记
      //   就超时。单行用 `;` 分隔则立刻执行：
      //     stdin: Write-Output "S1:hello"        → stdout: S1:hello ✓
      //     stdin: Write-Output "S2:a"; ...       → stdout: S2:a, S2:b ✓
      //   所以这里把用户命令里的换行压成 `; `，出错用 trap 兜住后继续打 END。
      const oneLine = String(command).replace(/\r?\n/g, '; ')
      const script = [
        'trap { Write-Output ("[异常] " + $_.Exception.Message); Write-Output "END_PLACEHOLDER:1"; continue }',
        `Write-Output "${startMark}";`,
        `${oneLine};`,
        `Write-Output ("${endMark}:" + $(if ($LASTEXITCODE -ne $null) { $LASTEXITCODE } elseif ($?) { 0 } else { 1 }))`,
        '',
      ].join(' ') + '\n'
      // trap 里的占位符换成真实 endMark（避免模板里再嵌一层引号）
      const finalScript = script.replace(/END_PLACEHOLDER/g, endMark)

      child.stdin.write(finalScript)

      const deadline = startedAt + Math.max(1000, timeoutMs)
      let out = ''
      let exitCode: number | null = null
      let timedOut = false

      // 轮询读 buffer（比监听 'data' + 事件简单，标记缺失时也好兜底）
      while (true) {
        const endIdx = this.buf.indexOf(`${endMark}:`)
        if (endIdx >= 0) {
          const nl = this.buf.indexOf('\n', endIdx)
          const line = nl >= 0 ? this.buf.slice(endIdx, nl) : this.buf.slice(endIdx)
          const m = line.match(/:(-?\d+)/)
          exitCode = m ? Number(m[1]) : null
          const startIdx = this.buf.indexOf(startMark)
          const bodyStart = startIdx >= 0 ? this.buf.indexOf('\n', startIdx) + 1 : 0
          out = this.buf.slice(bodyStart, endIdx)
          // 消费掉这条命令的所有输出，避免污染下一条
          this.buf = nl >= 0 ? this.buf.slice(nl + 1) : ''
          break
        }
        if (Date.now() > deadline) {
          timedOut = true
          out = this.buf
          // 超时：状态不可信，重建 shell
          this.reset()
          break
        }
        await new Promise((r) => setTimeout(r, 15))
      }

      return {
        output: cleanOutput(out, startMark, endMark),
        exitCode,
        timedOut,
        reset: timedOut,
        elapsedMs: Date.now() - startedAt,
      }
    } finally {
      this.release()
    }
  }
}

/** 去掉标记残留和 PowerShell 的回显噪音 */
function cleanOutput(raw: string, startMark: string, endMark: string): string {
  let s = String(raw ?? '')
  s = s.split(startMark).join('')
  s = s.split(endMark).join('')
  // 去掉 "> " 续行提示（写到 stdin 时 PowerShell 可能回显）
  s = s.replace(/^>\s?/gm, '')
  // 去尾部空行（保留中间空行）
  s = s.replace(/\s+$/, '')
  return s
}
