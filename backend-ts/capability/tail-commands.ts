/**
 * 这一批是「收尾命令」：全是 DB/文件/HTTP 的小操作，
 * 语义逐条照搬 Rust 的 main.rs（注释里标明对应函数名）。
 *
 * 由 server.ts 在 handlers 里展开使用（见 patch 脚本），单独成文件是为了让 server.ts 别继续膨胀。
 */

import { existsSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getOrCreateAnonymousUserId } from '../../engine/identity-anonymous-user-id/lib/index.js'

/** 遥测里的匿名 id：进程内只读一次，失败留空（不阻塞 telemetry）。 */
let telemetryAnonId: string | null = null
function anonymousIdForTelemetry(): string {
  if (telemetryAnonId !== null) return telemetryAnonId
  try {
    telemetryAnonId = getOrCreateAnonymousUserId()
  } catch {
    telemetryAnonId = ''
  }
  return telemetryAnonId
}

export interface Ctx {
  root: string
  dataDir: string
}

/** 备份目录：data 的兄弟目录 data-backups（对应 Rust backup_dir） */
export function backupDir(dataDir: string): string {
  const parent = dataDir.replace(/[\\/][^\\/]+$/, '')
  return join(parent, 'data-backups')
}

/** 简单 HTTP JSON（对应 Rust http_json） */
export async function httpJson(
  url: string,
  method: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<unknown> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    })
    const text = await res.text()
    try {
      return JSON.parse(text) as unknown
    } catch {
      return { raw: text }
    }
  } finally {
    clearTimeout(timer)
  }
}

/** RAG 服务地址（对应 Rust rag_base） */
export function ragBase(): string {
  return process.env.AT_RAG_URL ?? 'http://127.0.0.1:47830'
}

/** 目录大小与文件名的轻量列举（用于备份列表） */
export function listZipBackups(dir: string): Array<{ name: string; time: string; size: number }> {
  const items: Array<{ mtime: number; name: string; size: number }> = []
  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.zip')) continue
    const p = join(dir, name)
    try {
      const st = statSync(p)
      items.push({ mtime: st.mtimeMs, name, size: st.size })
    } catch {
      /* 取不到就跳过 */
    }
  }
  items.sort((a, b) => b.mtime - a.mtime)
  return items.slice(0, 30).map((x) => {
    const d = new Date(x.mtime)
    const p = (n: number) => String(n).padStart(2, '0')
    return {
      name: x.name,
      time: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`,
      size: x.size,
    }
  })
}

/** 遥测文件路径 */
export function telemetryPath(dataDir: string): string {
  return join(dataDir, 'telemetry.jsonl')
}

/** 追加一条遥测事件，返回累计条数（对应 Rust telemetry_record） */
export function telemetryRecord(dataDir: string, event: string): number {
  const path = telemetryPath(dataDir)
  const record = {
    ts: new Date().toISOString(),
    service: 'at-server',   // 历史字段名：保持与既有 telemetry.jsonl 的取值一致
    event,
    // 匿名用户 id（2026-11-27，DSH identity 的口径）：只用于事件关联，不含个人信息
    anonymousId: anonymousIdForTelemetry(),
  }
  try {
    let prev = ''
    try {
      prev = readFileSync(path, 'utf8')
    } catch {
      prev = ''
    }
    const next = `${prev}${JSON.stringify(record)}\n`
    writeFileSync(path, next, 'utf8')
    return next.split('\n').filter((l) => l.trim() !== '').length
  } catch {
    return 0
  }
}

/** 把破坏性操作写进 data/ops.log（对应 Rust ops_log） */
export function opsLog(dataDir: string, action: string, detail: string): void {
  const path = join(dataDir, 'ops.log')
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const line = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} | ${action} | ${detail}\n`
  try {
    let prev = ''
    try {
      prev = readFileSync(path, 'utf8')
    } catch {
      prev = ''
    }
    writeFileSync(path, prev + line, 'utf8')
  } catch {
    /* 审计日志写不进去不影响主流程 */
  }
}

/** 删除文件（忽略不存在） */
export function removeQuiet(path: string): boolean {
  try {
    if (!existsSync(path)) return false
    unlinkSync(path)
    return true
  } catch {
    return false
  }
}
