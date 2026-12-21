import {
  existsSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { BLOCK_BEGIN, BLOCK_END } from './agentctx.ts'

const MANAGED_FILES: Array<{ rel: string; body: string }> = [
  { rel: '.mvn/maven.config', body: '-Dmaven.repo.local=.cache/m2' },
  { rel: '.npmrc', body: 'cache=.cache/npm' },
  { rel: 'backend/.mvn/maven.config', body: '-Dmaven.repo.local=../.cache/m2' },
  { rel: 'frontend/.npmrc', body: 'cache=../.cache/npm' },
  { rel: 'web/.npmrc', body: 'cache=../.cache/npm' },
  { rel: 'client/.npmrc', body: 'cache=../.cache/npm' },
]

function removeManagedFile(path: string, expected: string): boolean {
  if (!existsSync(path)) return false
  try {
    const current = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').trim()
    if (current !== expected) return false
    rmSync(path, { force: true })
    return true
  } catch {
    return false
  }
}

function removeEmptyDir(path: string): boolean {
  if (!existsSync(path)) return false
  try {
    if (readdirSync(path).length > 0) return false
    rmdirSync(path)
    return true
  } catch {
    return false
  }
}

/**
 * 删除旧版应用自动写入工作区的支撑内容。
 *
 * 只删除带 Agent Teams 标记的 AGENTS 块和内容与旧版完全一致的托管配置；
 * 用户自己写的 AGENTS.md、.npmrc、maven.config 保持不动。
 */
export function cleanupManagedWorkspaceScaffold(workspace: string): string[] {
  const root = String(workspace ?? '').trim()
  if (!root) return []
  const removed: string[] = []

  const agents = join(root, 'AGENTS.md')
  if (existsSync(agents)) {
    try {
      const current = readFileSync(agents, 'utf8')
      const begin = current.indexOf(BLOCK_BEGIN)
      const end = current.indexOf(BLOCK_END, begin + BLOCK_BEGIN.length)
      if (begin >= 0 && end >= 0) {
        const next = `${current.slice(0, begin)}${current.slice(end + BLOCK_END.length)}`
          .replace(/\n{3,}/g, '\n\n')
          .trim()
        if (next) writeFileSync(agents, `${next}\n`, 'utf8')
        else rmSync(agents, { force: true })
        removed.push('AGENTS.md#agentteams-block')
      }
    } catch {
      /* 只读或占用时下次再清理 */
    }
  }

  for (const item of MANAGED_FILES) {
    if (removeManagedFile(join(root, item.rel), item.body)) removed.push(item.rel)
  }

  for (const dir of [
    join(root, '.cache/m2'),
    join(root, '.cache/npm'),
    join(root, '.cache'),
    join(root, 'backend/.mvn'),
    join(root, '.mvn'),
  ]) {
    if (removeEmptyDir(dir)) removed.push(`${dir.slice(root.length).replace(/^[\\/]+/, '')}/`)
  }
  return removed
}
