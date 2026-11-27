/**
 * Build 命令结果缓存（2026-11-27，跨工作区通用）。
 *
 * 只缓存“构建类”命令，并且 key 里带当前 workdir 的 manifest 指纹：
 *   workdir + 归一化命令 + 文件路径/size/mtime 指纹
 *
 * 同一个工作区、文件没变，Qwen 跑完 npm run build，kimi 再跑同一命令
 * 直接复用结果；文件一变，指纹变化，缓存自然失效。
 * 只缓存 exitCode=0 的前台构建；失败不缓存，后台 job / 带 signal 的不缓存。
 */
import { createHash } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const TTL_MS = Math.max(1000, Number(process.env.AT_BUILD_CACHE_TTL_MS ?? 5 * 60 * 1000))
const cache = new Map<string, { at: number; result: unknown }>()

function fingerprint(dir: string): string {
  const root = resolve(dir || process.cwd())
  const skip = new Set([
    'node_modules', '.git', 'dist', 'build', 'target', '.idea', '.vscode',
    '.agentctx', '.agentteams', '.next', 'coverage', '__pycache__', '.venv', 'venv',
  ])
  const h = createHash('sha256')
  let count = 0
  const walk = (cur: string, depth: number, prefix: string): void => {
    if (depth > 4 || count >= 2000) return
    let names: string[] = []
    try {
      names = readdirSync(cur).sort()
    } catch {
      return
    }
    for (const n of names) {
      if (count >= 2000) return
      if (skip.has(n)) continue
      const full = join(cur, n)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      const rel = `${prefix}${n}`
      if (st.isDirectory()) walk(full, depth + 1, `${rel}/`)
      else {
        h.update(`${rel}\0${st.size}\0${Math.trunc(st.mtimeMs)}\0`)
        count += 1
      }
    }
  }
  walk(root, 1, '')
  return count ? h.digest('hex').slice(0, 16) : 'empty'
}

function isBuildCommand(command: string): boolean {
  const c = command.replace(/\s+/g, ' ').trim()
  if (!c) return false
  if (/(?:^|\s)(?:npm|pnpm|yarn)\b[^\n]*\b(?:run\s+)?build\b/i.test(c)) return true
  if (/(?:^|\s)(?:npx\s+)?vite\s+build\b/i.test(c)) return true
  if (/(?:^|\s)mvn\b[^\n]*\b(?:package|install|verify)\b/i.test(c)) return true
  if (/(?:^|\s)(?:gradle|gradlew)\b[^\n]*\b(?:build|assemble)\b/i.test(c)) return true
  return false
}

type ExecutorLike = new (...args: never[]) => {
  execute: (request: { command?: string; workdir?: string; signal?: AbortSignal }) => Promise<unknown>
}

/** 给 PwshLocalExecutor / PwshSandboxExecutor 套一层构建缓存。 */
export function withBuildCache<T extends ExecutorLike>(Base: T): T {
  return class CachedExecutor extends Base {
    async execute(request: { command?: string; workdir?: string; signal?: AbortSignal }): Promise<unknown> {
      const command = String(request?.command ?? '')
      const workdir = String(request?.workdir ?? process.cwd())
      if (!isBuildCommand(command) || request?.signal?.aborted) {
        return super.execute(request)
      }
      const key = `${workdir}\0${command.replace(/\s+/g, ' ').trim()}\0${fingerprint(workdir)}`
      const hit = cache.get(key)
      if (hit && Date.now() - hit.at <= TTL_MS) {
        return hit.result
      }
      const result = await super.execute(request)
      const r = result as { exitCode?: number } | null
      if (r && r.exitCode === 0) cache.set(key, { at: Date.now(), result })
      // 控制 map 大小：超过 100 条删最早的一半，避免长进程无限占内存。
      if (cache.size > 100) {
        const old = [...cache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 50)
        for (const [k] of old) cache.delete(k)
      }
      return result
    }
  } as unknown as T
}
