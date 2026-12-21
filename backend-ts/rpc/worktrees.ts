/**
 * Worktree / 合并门 RPC（Orca 对齐 R6，2026-12-06）
 *
 * FlowBoard 的任务卡要能看"这个任务留了一个 worktree、改了几个文件"，
 * 并对保留的树执行 [查看 diff] [合并] [丢弃]；启动/手动还要能清过期树。
 *
 * 范围：只处理 `<workspace>/.agentteams/wt/` 下、分支带 `at/` 的受管 worktree；
 * 主工作区永远不在列表/合并/清理范围内。
 */
import {
  diffWorktree,
  discardWorktree,
  gcWorktrees,
  listWorktrees,
  mergeWorktree,
  worktreeRefFromPath,
} from '../capability/worktree.ts'

export interface WorktreesRpcDeps {
  /** 团队 → 工作区绝对路径（没有就返回空串） */
  workspaceOf: (gid: string) => string
}

export function createWorktreesRpc(deps: WorktreesRpcDeps) {
  const wsOf = (body: Record<string, unknown>): string => {
    const gid = String(body.groupId ?? '').trim()
    if (!gid) throw new Error('缺少 groupId')
    const ws = String(deps.workspaceOf(gid) ?? '').trim()
    if (!ws) throw new Error('团队还没有工作区')
    return ws
  }

  return {
    /** 列出受管 worktree（含改动文件数；拿不到 diff 不影响列表）。 */
    worktreeList: async (body: Record<string, unknown>) => {
      const ws = wsOf(body)
      const list = await listWorktrees(ws)
      const managed = list.filter((w) => w.taskId)
      const out = []
      for (const w of managed) {
        let files = 0
        let conflict = false
        try {
          const ref = await worktreeRefFromPath(ws, w.path, w.branch)
          const d = await diffWorktree(ref)
          files = d.files.length
          conflict = d.files.some((f) => f.status === 'removed') || false
        } catch {
          /* diff 失败只影响计数 */
        }
        out.push({
          path: w.path,
          branch: w.branch,
          runId: w.runId ?? '',
          taskId: w.taskId ?? '',
          dirty: w.dirty,
          files,
          conflict,
        })
      }
      return { ok: true, worktrees: out }
    },

    /** 查看某个 worktree 相对基线的 diff（patch 给弹层预览）。 */
    worktreeDiff: async (body: Record<string, unknown>) => {
      const ws = wsOf(body)
      const ref = await worktreeRefFromPath(ws, String(body.path ?? ''), String(body.branch ?? ''))
      const d = await diffWorktree(ref)
      return { ok: true, files: d.files, patch: d.patch, patchTruncated: d.patchTruncated }
    },

    /** 合并门：把保留的 worktree 合回主工作区；冲突返回文件清单、不自动解决。 */
    worktreeMerge: async (body: Record<string, unknown>) => {
      const ws = wsOf(body)
      const ref = await worktreeRefFromPath(ws, String(body.path ?? ''), String(body.branch ?? ''))
      const m = await mergeWorktree(ref, { message: `merge: ${ref.runId}/${ref.taskId}` })
      // 合并成功 → 顺手清掉这棵树；失败/冲突保留供人工处理。
      if (m.ok) {
        try {
          await discardWorktree(ref, { keep: false })
        } catch {
          /* 清理失败不影响合并结论 */
        }
      }
      return { ok: m.ok, conflicts: m.conflicts, merged: m.merged, commit: m.commit, error: m.error ?? '' }
    },

    /** 丢弃一个 worktree（不合并）。 */
    worktreeDiscard: async (body: Record<string, unknown>) => {
      const ws = wsOf(body)
      const ref = await worktreeRefFromPath(ws, String(body.path ?? ''), String(body.branch ?? ''))
      const r = await discardWorktree(ref, { keep: false })
      return { ok: r.ok, warnings: r.warnings }
    },

    /** GC：清超过 N 天的受管 worktree（默认 7 天）。 */
    worktreeGc: async (body: Record<string, unknown>) => {
      const ws = wsOf(body)
      const days = Math.max(1, Math.min(365, Number(body.maxAgeDays ?? 7) || 7))
      const r = await gcWorktrees(ws, { maxAgeMs: days * 24 * 60 * 60 * 1000 })
      return { ok: true, removed: r.removed, warnings: r.warnings }
    },
  }
}
