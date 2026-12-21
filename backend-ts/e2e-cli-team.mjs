/**
 * M3 产品级 e2e（**手动跑，会真实调用 claude、花钱**，不进 verify-all 套件）：
 * 临时工作区 + 真实 claude 走完整编排器跑通一个 3 任务商城（后端→前端→测试）。
 *
 * 用法：node backend-ts/e2e-cli-team.mjs   （前置：claude 已登录可用）
 * 验收：3/3 任务 outbox=done 且 deliverable 文件齐，即 M3 验收通过。
 */
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runTaskGraph } from './core/orchestrator.ts'
import { parseMemberCliConfig, runMemberCliTurn } from './capability/memberCli.ts'
import { collectOutcome, readBoard, readTask } from './core/mailbox.ts'

process.env.AT_CLI_TEAM = '1'
const workspace = mkdtempSync(join(tmpdir(), 'at-e2e-3task-'))

const tasks = [
  { id: 't1', title: '商品接口', owner: 'claude', ask: '写一个商品查询接口（返回商品 id/名称/价格）', deliverable: ['backend/ProductApi.java'], deps: [], verify: '', phase: 'dev', role: '后端' },
  { id: 't2', title: '商品列表页', owner: 'claude', ask: '写一个商品列表页（展示 id/名称/价格）', deliverable: ['frontend/ProductView.vue'], deps: ['t1'], verify: '', phase: 'dev', role: '前端' },
  { id: 't3', title: '商品测试', owner: 'claude', ask: '写一个商品接口的冒烟测试', deliverable: ['tests/product.test.js'], deps: ['t2'], verify: '', phase: 'dev', role: '测试' },
]

try {
  const outcomes = await runTaskGraph(tasks, {
    workspace,
    concurrency: 1,
    maxAttempts: 2,
    call: async (owner, ask, _persist, _busy, cwd, taskId) => {
      const cfg = parseMemberCliConfig({ mode: 'cli', preset: 'claude', command: 'claude', args: [], useMemberModel: false })
      const r = await runMemberCliTurn({
        sessionKey: `e2e-${taskId}-${Date.now()}`,
        cfg,
        workspace: cwd,
        prompt: ask,
        permission: 'workspace-write',
        timeoutMs: 240_000,
        taskId,
        memberName: owner,
      })
      return { ok: r.ok, text: r.text, rawError: r.rawError }
    },
    handoffOf: () => '',
    addHandoff: () => {},
    readFeedback: () => [],
    allMembers: ['claude'],
  })

  let pass = 0
  for (const t of tasks) {
    const task = readTask(workspace, t.id)
    const outcome = collectOutcome(workspace, task)
    const filesOk = t.deliverable.every((f) => existsSync(join(workspace, f)))
    const line = `[${t.id}] ok=${outcome.ok} status=${outcome.status} files=${filesOk} missing=${outcome.missingFiles.join(',') || '-'}`
    console.log(line)
    if (outcome.ok && filesOk) pass += 1
  }
  console.log(`board.md:\n${readBoard(workspace)}`)
  console.log(`\n结果：${pass}/${tasks.length} 任务交付成立`)
} finally {
  rmSync(workspace, { recursive: true, force: true })
}
