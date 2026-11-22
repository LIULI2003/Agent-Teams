/**
 * dsh home 目录管理（锁隔离 + 陈旧锁清理）
 *
 * ★ 为什么要单独一个文件
 *
 * harness 把凭据写在 `$DSH_HOME/.credentials.yaml`，写之前用 `wx` 建一个
 * 锁文件 `<file>.lock`，把持锁者的 pid 写进去。harness 的锁接管逻辑
 * （vendor/deepseek-harness/packages/util/atomic-write/lib/index.js）
 * 判定"持锁者已死"的条件是 `process.kill(pid, 0)` 抛 **ESRCH**：
 *
 *   catch (error) { return error.code === "ESRCH"; }
 *
 * 但在 **Windows** 上，对一个已经消失的 pid，这个调用抛的是 **EPERM**
 * （libuv 的 OpenProcess 失败映射），不是 ESRCH。
 * 于是 harness 永远认为"持锁者还活着" → 永远不接管 → 锁再也拿不到，
 * 而等锁上限只有 2 秒（DEFAULT_LOCK_WAIT_MS）。
 *
 * 后果：只要有一次 dsh 进程被强杀（关应用、崩溃、超时被杀），
 * `Release/data/dsh-home/.credentials.yaml.lock` 就成了永久地雷：
 *   - client-connection 插件激活失败（它是 required）
 *   - → "dsh: startup failed: 1 required plugin did not activate"
 *   - → dsh 进程退出
 *   - → 前端看到「模型调用失败：Error: worker 已退出」
 *
 * 而且它**不会自愈**：还有一个残留的 `.credentials.yaml.lock.takeover-*`
 * claim 文件在位，接管逻辑每次写 claim 都会撞 EEXIST 直接放弃
 * （takeOverExitedLock 里 `if (code === "EEXIST") return false`）。
 *
 * ★ 两道防线
 *   1. per-worker 独立 home：锁文件各写各的，压根不共享 —— 根治并发竞争；
 *   2. 启动前清理陈旧锁：用正确的 Windows 存活探测判断持锁者是否已死 ——
 *      兜底，处理历史遗留和被强杀的 worker。
 */

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'))

/** 共享 home：既是 profile 模板来源，也是种子凭据来源 */
export const BASE_HOME = join(ROOT, 'Release', 'data', 'dsh-home')

/** 各 profile 名字：sdk = 常驻 worker，inproc = 同进程引擎，headless = 子进程引擎 */
const PROFILES = ['sdk', 'inproc', 'headless'] as const

/**
 * 取（或建）某个 scope 专属的 home 目录。
 *
 * 同一个 scope 复用同一个目录（同一 worker 的 session/日志连续），
 * 不同 scope 互不干扰（锁不共享）。
 */
export function homeFor(scope: string, profiles: readonly string[] = PROFILES): string {
  const dir = join(BASE_HOME, 'w-' + createHash('sha1').update(scope).digest('hex').slice(0, 12))
  mkdirSync(dir, { recursive: true })

  // profile 模板：dsh 要求 $DSH_HOME/profiles/<name> 存在
  for (const p of profiles) {
    const src = join(BASE_HOME, 'profiles', p)
    const dst = join(dir, 'profiles', p)
    if (!existsSync(dst) && existsSync(src)) {
      try {
        cpSync(src, dst, { recursive: true, force: true })
      } catch {
        /* 复制失败就让它在启动时自己 materialize */
      }
    }
  }

  // 种子凭据：保留已有的浏览器会话授权，别让新 home 从零开始
  for (const f of ['.credentials.yaml', '.anonymous-user-id']) {
    const src = join(BASE_HOME, f)
    const dst = join(dir, f)
    if (existsSync(src) && !existsSync(dst)) {
      try {
        copyFileSync(src, dst)
      } catch {
        /* 复制失败不致命 */
      }
    }
  }
  return dir
}

/** 锁文件里记录的 pid */
function readPid(file: string): number | null {
  try {
    const m = /^(\d+)\s*$/.exec(readFileSync(file, 'utf8'))
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}

/** tasklist 二次确认（只用于 EPERM 这种说不准的情况） */
function tasklistHas(pid: number): boolean {
  try {
    const out = spawnSync('tasklist.exe', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    })
    if (out.status !== 0 || !out.stdout) return false
    return out.stdout.includes(`"${pid}"`)
  } catch {
    return false
  }
}

/**
 * 这个 pid 还活着吗？
 *
 * 关键：Windows 上 `process.kill(pid, 0)` 对已消失的 pid 抛 **EPERM**，
 * 不能当成"已死"，也不能当成"活着"——必须用 tasklist 再确认一次。
 */
export function pidAlive(pid: number): boolean {
  if (!pid || pid <= 0 || pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return false
    if (code !== 'EPERM') return true
    return tasklistHas(pid)
  }
}

/**
 * 清掉 home 下已经没有主人的 credentials 锁。
 *
 * 包括 `.credentials.yaml.lock` 和残留的 `.credentials.yaml.lock.takeover-*`
 * —— 后者是接管失败留下的"墓碑"，它会让后续所有接管尝试撞 EEXIST 直接放弃，
 * 是死锁永久化的关键一环。
 *
 * @returns 被删除的文件名（便于记日志）
 */
export function clearStaleLocks(home: string): string[] {
  const removed: string[] = []
  let names: string[]
  try {
    names = readdirSync(home)
  } catch {
    return removed
  }
  for (const name of names) {
    if (!name.startsWith('.credentials.yaml.lock')) continue
    const file = join(home, name)
    const pid = readPid(file)
    // pid 读不出来（记录损坏）也算陈旧：持锁者无法再释放它
    if (pid !== null && pidAlive(pid)) continue
    try {
      rmSync(file, { force: true })
      removed.push(name)
    } catch {
      /* 删不掉就留着，下一轮再说 */
    }
  }
  return removed
}
