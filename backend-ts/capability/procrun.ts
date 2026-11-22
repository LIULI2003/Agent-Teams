/**
 * 项目运行进程管理（2026-11-22 从 server.ts 抽出）
 *
 * 负责 App 里「运行」按钮起的那些子进程：
 *   · 记录 pid（含 App 重启前遗留的孤儿，落盘到 Release/data/run-pids.json）
 *   · 记录每个进程的日志路径与输出
 *   · 停止全部 / 清理占着本项目端口的陈旧进程
 *   · 从输出里抓 dev server 地址（Vite/Next/Spring 都会打印 localhost:端口）
 *
 * 为什么独立成文件：这组状态被 fileRun / fileStop / runStatus 三个 RPC 共享，
 * 而且它碰的是**真实进程**，出事代价高（2026-11-22 就在隔离环境里误杀了
 * 用户正在跑的服务）。集中到一个模块后，作用域限制只需在这里做一次。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve as resolvePath } from 'node:path'

/** 应用根目录（和 server.ts 同一套解析：AT_ROOT 优先，否则上一级） */
const ROOT_DIR = resolvePath(process.env.AT_ROOT ?? resolvePath(process.cwd(), '..'))
const DATA_DIR = join(ROOT_DIR, 'Release', 'data')
const RUN_PIDS_FILE = join(DATA_DIR, 'run-pids.json')
const RUN_LOGS_FILE = join(DATA_DIR, 'run-logs.json')

/** 单个进程（对应最早的单进程版 Rust state.run_pid） */
let runPid: number | null = null
/** 运行中的进程（多进程版，2026-11-07 重建） */
let runPids: Array<{ pid: number; label: string }> = []
/** label → 日志路径；停止后仍保留，便于回看输出 */
const runUrls = new Map<string, string>()
const runLogs = new Map<string, string>()

/** 诊断日志回调（由 server.ts 注入 runTrace） */
let trace: (msg: string) => void = () => {}
export function setProcTrace(fn: (msg: string) => void): void {
  trace = fn
}

export function getRunPids(): Array<{ pid: number; label: string }> {
  return runPids
}

export function setRunPids(list: Array<{ pid: number; label: string }>): void {
  runPids = list
  runPid = null
}

export function getRunLogs(): Map<string, string> {
  return runLogs
}

export function getRunUrls(): Map<string, string> {
  return runUrls
}

export function setRunLog(label: string, logPath: string): void {
  runLogs.set(label, logPath)
}

export function setRunUrl(label: string, url: string): void {
  runUrls.set(label, url)
}

export function saveRunPids(): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    writeFileSync(RUN_PIDS_FILE, JSON.stringify(runPids), 'utf8')
  } catch {
    /* 落盘失败不影响运行 */
  }
}

export function saveRunLogs(): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    writeFileSync(
      RUN_LOGS_FILE,
      JSON.stringify([...runLogs.entries()].map(([label, log]) => ({ label, log }))),
      'utf8',
    )
  } catch {
    /* ignore */
  }
}

export function readRunLogs(): Array<{ label: string; log: string }> {
  try {
    const raw = JSON.parse(readFileSync(RUN_LOGS_FILE, 'utf8')) as Array<{ label?: string; log?: string }>
    return raw
      .filter((x) => x && typeof x.label === 'string' && typeof x.log === 'string')
      .map((x) => ({ label: String(x.label), log: String(x.log) }))
  } catch {
    return []
  }
}

/**
 * 杀掉所有记录在案的运行进程（含 App 重启前遗留的孤儿），返回杀掉的个数。
 */
export function killRunProcesses(): number {
  const targets = new Map<number, string>()
  for (const p of runPids) targets.set(p.pid, p.label)
  try {
    const prev = JSON.parse(readFileSync(RUN_PIDS_FILE, 'utf8')) as Array<{ pid?: number; label?: string }>
    for (const p of prev) if (p?.pid) targets.set(Number(p.pid), String(p.label ?? ''))
  } catch {
    /* 没有历史记录 */
  }
  let n = 0
  for (const pid of targets.keys()) {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
      n += 1
    } catch {
      /* 早就没了 */
    }
  }
  runPids = []
  runPid = null
  saveRunPids()
  return n
}

/**
 * 清掉「上一次遗留的、还在占着本项目端口的进程」（2026-11-09）
 *
 * 实测事故：成员用 shell 跑 `mvn spring-boot:run` 起了一个 java 进程，
 * 跑完没人收；下次启动时 8080 被它占着 → 服务换到 8081 →
 * 模型看到"启动超时" → 以为失败 → 删数据库重试 → 死循环十几分钟。
 *
 * 这里按「命令行里包含本项目目录」来识别孤儿（只动本项目的进程，
 * 不会误杀用户的其它 java/node）。
 *
 * ★ 2026-11-22 加了 allowRoot 保护：只有 dir 落在 allowRoot 之内才真的杀。
 *   起因是在隔离环境（AT_ROOT 指向临时目录）里测 fileRun，
 *   它无条件扫了真实工作区路径，把用户正在跑的前后端服务杀了。
 *   传了 allowRoot 就必须匹配，不传则保持旧行为（向后兼容）。
 */
export function killStaleProjectProcesses(dir: string, allowRoot?: string): number {
  const target = String(dir ?? '').trim()
  if (!target) return 0
  if (allowRoot) {
    const root = String(allowRoot).replace(/[\\/]+$/, '').toLowerCase()
    const t = target.replace(/[\\/]+$/, '').toLowerCase()
    if (root && t !== root && !t.startsWith(root + '\\') && !t.startsWith(root + '/')) {
      trace(`skip-stale 越界（${target} 不在 ${allowRoot} 内）`)
      return 0
    }
  }
  let pids: number[] = []
  try {
    // -like 通配符里要转义 ' 和 [ ]；路径用单引号包住传给 PowerShell
    const pattern = target.replace(/'/g, "''")
    const script =
      `Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ` +
      `Where-Object { $_.CommandLine -ne $null -and $_.CommandLine.Contains('${pattern}') -and ` +
      `$_.Name -notmatch '^(node|electron)\\.exe$' -and $_.ProcessId -ne ${process.pid} } | ` +
      `Select-Object -ExpandProperty ProcessId`
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
    })
    pids = String(r.stdout ?? '')
      .split(/\r?\n/)
      .map((x) => Number(x.trim()))
      .filter((x) => Number.isFinite(x) && x > 0)
  } catch {
    return 0
  }
  let n = 0
  for (const pid of pids) {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
      n += 1
    } catch {
      /* 早就没了 */
    }
  }
  if (n) {
    trace(`clean-stale ${n} 个进程（${target}）`)
    // 给系统一点时间释放端口
    try {
      spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 600'], {
        windowsHide: true,
        timeout: 5000,
      })
    } catch {
      /* ignore */
    }
  }
  return n
}

/** 运行日志放哪个目录（fileRun 建日志文件用） */
export function runLogDir(): string {
  return DATA_DIR
}

/** App 根目录（fileRun 建日志路径用） */
export function appRoot(): string {
  return ROOT_DIR
}

/** 判断某个目录是否在允许清理的根之内（给 fileRun 传 allowRoot 用） */
export function insideRoot(dir: string, root: string): boolean {
  const r = String(root ?? '').replace(/[\\/]+$/, '').toLowerCase()
  const d = String(dir ?? '').replace(/[\\/]+$/, '').toLowerCase()
  if (!r) return false
  return d === r || d.startsWith(r + '\\') || d.startsWith(r + '/')
}

/** 这个目录看起来像不像一个项目（给上层判断要不要起服务） */
export function looksLikeProject(dir: string): boolean {
  return (
    existsSync(join(dir, 'package.json')) ||
    existsSync(join(dir, 'pom.xml')) ||
    existsSync(join(dir, 'Cargo.toml'))
  )
}
