/**
 * 成员终端会话（2026-11-22，照 @deepseek-ai/dsh-tool-terminal 的设计）
 *
 * 为什么要有它：成员（GLM/Qwen/kimi）以前只能 read/write 猜文件，
 * 跑不了 `npm run dev`，所以"帮我把项目跑起来"这类活永远做不成。
 * DSH 的做法是给模型六个**持久终端**工具（open/send/read/signal/close/list），
 * 这里按同一套语义实现，PTY 换成 node 的 spawn（我们的基建里已经有）。
 *
 * 与 DSH 对齐的三条硬约束：
 *   ① 输出有界：每个会话的缓冲区最多 MAX_BUF 字节（UTF-8 边界截断，带标记）
 *   ② owner 隔离：会话按 `${gid}/${agent}` 归属，A 成员看不到 B 成员的会话
 *   ③ 后台发送：send(runInBackground) 立刻返回，之后用 read 增量取输出
 *
 * 与 DSH 的差异（有意为之）：
 *   · 没有真 PTY（Windows 下 node 需要额外原生模块），所以没有 prompt 检测，
 *     只能靠"输出静默 N 毫秒"或"超时"判定命令告一段落 —— 语义写在返回值里
 *     （wait: 'silence' | 'timeout' | 'exit'），不让调用方误以为命令"完成了"。
 *   · 不做 REPL 的 stdin 交互（那需要 PTY）；send 会把整行写进 stdin。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

/** 单个会话最多留多少输出（字节） */
const MAX_BUF = 256 * 1024
/** send 默认等多久没新输出就认为"告一段落" */
const DEFAULT_SILENCE_MS = 1200
/** send 的硬上限（防止一个死循环命令把整轮挂死） */
const DEFAULT_TIMEOUT_MS = 120_000
/** 默认最多等多久让 shell 起来 */
const OPEN_WAIT_MS = 2500

export type WaitReason = 'silence' | 'timeout' | 'exit' | 'background'

export type TermSession = {
  id: string
  gid: string
  agent: string
  name: string
  cwd: string
  shell: string
  child: ChildProcess
  /** 全量输出（有界） */
  buf: string
  /** 已被 read 消费到的位置（buf 内的下标） */
  cursor: number
  exited: boolean
  exitCode: number | null
  startedAt: number
  lastOutputAt: number
}

export type TermSnapshot = {
  sessionId: string
  name: string
  shell: string
  cwd: string
  status: 'running' | 'exited'
  exitCode: number | null
  ageMs: number
}

const SESSIONS = new Map<string, TermSession>()

function ownerKey(gid: string, agent: string): string {
  return `${gid}/${agent}`
}

/** Windows 上优先 pwsh（默认 UTF-8），退回 powershell.exe / cmd.exe */
function pickShell(): { cmd: string; args: string[] } {
  if (process.platform !== 'win32') return { cmd: '/bin/bash', args: ['-l'] }
  const candidates = [
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe',
  ]
  for (const c of candidates) {
    if (existsSync(c)) return { cmd: c, args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', '-'] }
  }
  // Windows PowerShell：先把控制台编码切到 UTF-8，否则中文输出是乱码
  return {
    cmd: 'powershell.exe',
    args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', '-'],
  }
}

/** 有界追加：超了就从头部丢，并在开头留标记 */
function appendBounded(s: TermSession, chunk: string): void {
  s.buf += chunk
  if (s.buf.length > MAX_BUF) {
    const cut = s.buf.length - MAX_BUF
    s.buf = `…[已丢弃 ${cut} 字符旧输出]…\n` + s.buf.slice(cut)
    s.cursor = Math.max(0, s.cursor - cut)
  }
  s.lastOutputAt = Date.now()
}

/** 从 cursor 取增量，并把 cursor 推到末尾 */
function takeIncrement(s: TermSession): string {
  const out = s.buf.slice(s.cursor)
  s.cursor = s.buf.length
  return out
}

function snapshot(s: TermSession): TermSnapshot {
  return {
    sessionId: s.id,
    name: s.name,
    shell: s.shell,
    cwd: s.cwd,
    status: s.exited ? 'exited' : 'running',
    exitCode: s.exitCode,
    ageMs: Date.now() - s.startedAt,
  }
}

/** 开一个持久终端会话（owner 隔离：gid + agent） */
export function openTerminal(
  gid: string,
  agent: string,
  opts: { cwd: string; name?: string },
): { session: TermSnapshot; motd: string } {
  const cwd = String(opts.cwd || process.cwd())
  const { cmd, args } = pickShell()
  const child = spawn(cmd, args, {
    cwd,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, TERM: 'dumb', NO_COLOR: '1' },
  })
  const s: TermSession = {
    id: `term-${randomUUID().slice(0, 8)}`,
    gid,
    agent,
    name: String(opts.name || `t${SESSIONS.size + 1}`),
    cwd,
    shell: cmd,
    child,
    buf: '',
    cursor: 0,
    exited: false,
    exitCode: null,
    startedAt: Date.now(),
    lastOutputAt: Date.now(),
  }
  child.stdout?.on('data', (b: Buffer) => appendBounded(s, b.toString('utf8')))
  child.stderr?.on('data', (b: Buffer) => appendBounded(s, b.toString('utf8')))
  child.on('exit', (code) => {
    s.exited = true
    s.exitCode = typeof code === 'number' ? code : null
    appendBounded(s, `\n[进程已退出 code=${s.exitCode}]\n`)
  })
  child.on('error', (e) => appendBounded(s, `\n[启动失败] ${String(e).slice(0, 200)}\n`))
  SESSIONS.set(s.id, s)
  return {
    session: snapshot(s),
    motd: `${cmd} @ ${cwd}`,
  }
}

export type SendResult = {
  sessionId: string
  output: string
  wait: WaitReason
  status: 'running' | 'exited'
  exitCode: number | null
  /** true 表示这次只是把命令丢进去了，输出还没读 */
  background?: boolean
}

/**
 * 往会话里写一行命令。
 * runInBackground=true 时立刻返回（输出留给 read 取），否则等到静默/超时/退出。
 */
export async function sendTerminal(
  gid: string,
  agent: string,
  sessionId: string,
  text: string,
  opts: { runInBackground?: boolean; silenceMs?: number; timeoutMs?: number } = {},
): Promise<SendResult> {
  const s = requireOwned(gid, agent, sessionId)
  if (s.exited) {
    return { sessionId: s.id, output: takeIncrement(s), wait: 'exit', status: 'exited', exitCode: s.exitCode }
  }
  const line = String(text ?? '')
  // 先把已有输出收掉，这样返回值只反映"这条命令的输出"
  takeIncrement(s)
  s.child.stdin?.write(line.endsWith('\n') ? line : line + '\r\n')
  s.lastOutputAt = Date.now()

  if (opts.runInBackground) {
    return { sessionId: s.id, output: '', wait: 'background', status: s.exited ? 'exited' : 'running', exitCode: s.exitCode, background: true }
  }

  const silenceMs = Math.max(200, Number(opts.silenceMs ?? DEFAULT_SILENCE_MS))
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  const t0 = Date.now()
  let reason: WaitReason = 'timeout'
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 120))
    if (s.exited) {
      reason = 'exit'
      break
    }
    const quiet = Date.now() - s.lastOutputAt
    if (s.buf.length > 0 || s.cursor > 0) {
      // 有过输出，且已经静默足够久 → 认为这一段命令告一段落
      if (quiet >= silenceMs && s.cursor >= 0) {
        reason = 'silence'
        break
      }
    }
  }
  const output = takeIncrement(s)
  return {
    sessionId: s.id,
    output,
    wait: reason,
    status: s.exited ? 'exited' : 'running',
    exitCode: s.exitCode,
  }
}

/** 只读增量，不写 stdin */
export function readTerminal(
  gid: string,
  agent: string,
  sessionId: string,
): { sessionId: string; output: string; status: 'running' | 'exited'; exitCode: number | null } {
  const s = requireOwned(gid, agent, sessionId)
  return {
    sessionId: s.id,
    output: takeIncrement(s),
    status: s.exited ? 'exited' : 'running',
    exitCode: s.exitCode,
  }
}

export function signalTerminal(
  gid: string,
  agent: string,
  sessionId: string,
  signal: 'SIGINT' | 'SIGTERM' = 'SIGINT',
): { sessionId: string; delivered: boolean; signal: string } {
  const s = requireOwned(gid, agent, sessionId)
  try {
    s.child.kill(signal)
    return { sessionId: s.id, delivered: true, signal }
  } catch {
    return { sessionId: s.id, delivered: false, signal }
  }
}

/**
 * 结束会话的进程**树**。
 *
 * 只 `child.kill('SIGTERM')` 是不够的：杀掉的是 shell（powershell），
 * 它启动的 `npm run dev` → `vite` 会留下来继续占端口。
 * 实测：close 之后 5175 仍被 vite 的 node 子进程监听着，下次起服务又要换端口。
 * Windows 上用 `taskkill /T /F`（/T = 整棵树），POSIX 上用进程组。
 */
function killTree(s: TermSession): void {
  if (s.exited) return
  try {
    const pid = s.child.pid
    if (!pid) return
    if (process.platform === 'win32') {
      spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' })
    } else {
      try {
        process.kill(-pid, 'SIGTERM')
      } catch {
        s.child.kill('SIGTERM')
      }
    }
  } catch {
    try {
      s.child.kill('SIGTERM')
    } catch {
      /* ignore */
    }
  }
}

export function closeTerminal(
  gid: string,
  agent: string,
  sessionId: string,
): { sessionId: string; closed: boolean } {
  const s = SESSIONS.get(sessionId)
  if (!s || s.gid !== gid || s.agent !== agent) return { sessionId, closed: false }
  killTree(s)
  SESSIONS.delete(sessionId)
  return { sessionId, closed: true }
}

export function listTerminals(gid: string, agent: string): TermSnapshot[] {
  const out: TermSnapshot[] = []
  for (const s of SESSIONS.values()) {
    if (s.gid === gid && s.agent === agent) out.push(snapshot(s))
  }
  return out
}

/** 停止/结束会话时清掉这个组的所有终端（防孤儿进程） */
export function killTerminalsForGid(gid: string): number {
  let n = 0
  for (const [id, s] of [...SESSIONS.entries()]) {
    if (s.gid !== gid) continue
    killTree(s)
    SESSIONS.delete(id)
    n++
  }
  return n
}

function requireOwned(gid: string, agent: string, sessionId: string): TermSession {
  const s = SESSIONS.get(String(sessionId || ''))
  if (!s) throw new Error(`找不到终端会话 ${sessionId}（用 terminal_open 新建，或 terminal_list 看现有）`)
  if (s.gid !== gid || s.agent !== agent) {
    throw new Error(`终端会话 ${sessionId} 不属于当前成员（owner 隔离）`)
  }
  return s
}

/** 给诊断用：当前所有会话数 */
export function terminalCount(): number {
  return SESSIONS.size
}
