/**
 * 目录遍历（2026-11-25 合并）
 *
 * 以前有两份一样的递归 walk：
 *   · `capability/worktree.ts` 的 `listFiles()` —— 影子目录复制前要列文件（相对路径）
 *   · `core/orchestrator.ts` 的 `snapshotWorkspace()` —— 验收门要看工作区动没动（mtime 快照）
 *
 * 骨架完全相同（深度限制、跳过重目录、readdir 失败静默），只是产物不同。
 * 现在只有这一份实现，产物交给调用方的 `onFile` 决定。
 *
 * 遍历顺序：readdir 的自然顺序，深度优先；子目录先递归、再继续同级。
 * 文件刚被删/无权限一律跳过 —— 快照和复制都不该因为读不到一个文件就整轮失败。
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

export interface WalkOptions {
  /** 这些目录名直接跳过（node_modules / dist 之类） */
  skip?: ReadonlySet<string>
  /**
   * 最大深度（root 为 0），默认 64。
   *
   * ★ 2026-11-27：默认值从 8 提到 64 —— 深度不是产品参数。
   *   以前验收快照写死 4 层，`backend/src/main/java/com/x/Foo.java` 这种
   *   Java 标准目录直接漏掉；现在 64 只是防符号链接/异常目录成环的安全上限。
   */
  depth?: number
  /** 每找到一个文件调一次，参数是绝对路径 */
  onFile: (abs: string) => void
}

/** 递归遍历 `root` 下所有文件；返回实际访问的文件数。 */
export function walkFiles(root: string, opts: WalkOptions): number {
  const skip: ReadonlySet<string> = opts.skip ?? new Set<string>()
  const maxDepth = opts.depth ?? 64
  let count = 0

  const walk = (dir: string, level: number): void => {
    if (level > maxDepth) return
    let entries: Array<{ name: string; isDirectory(): boolean }>
    try {
      entries = readdirSync(dir, { withFileTypes: true }) as unknown as Array<{
        name: string
        isDirectory(): boolean
      }>
    } catch {
      return
    }
    for (const e of entries) {
      if (skip.has(e.name)) continue
      const abs = join(dir, e.name)
      if (e.isDirectory()) {
        walk(abs, level + 1)
        continue
      }
      count += 1
      opts.onFile(abs)
    }
  }

  walk(root, 0)
  return count
}
