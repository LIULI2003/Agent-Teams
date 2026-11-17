#!/usr/bin/env node
/**
 * DSH plan review 后端 E2E。
 *
 * 前置：
 *   AT_PLAN_PROBE=1 AT_PLAN_HUMAN_REVIEW=1 启动后端；
 *   已有 group，且负责人模型可用；
 *   目标文件在测试前不存在（read-only 下批准后也不能创建）。
 *
 * 用法：
 *   node scripts/e2e-plan-review.mjs --gid <gid> --workspace <dir> --file <path> [--base http://127.0.0.1:47991]
 */
const arg = (name, fallback = '') => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? String(process.argv[i + 1] || '') : fallback
}
const base = arg('base', 'http://127.0.0.1:47991').replace(/\/+$/, '')
const gid = arg('gid')
const workspace = arg('workspace')
const file = arg('file')
if (!gid || !workspace || !file) {
  console.error('用法: --gid <gid> --workspace <dir> --file <path>')
  process.exit(1)
}
if (await import('node:fs').then((m) => m.existsSync(file))) {
  console.error('目标文件已存在，换一个路径再测：', file)
  process.exit(1)
}
const rpc = async (cmd, body = {}) => {
  let last
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const r = await fetch(`${base}/cmd`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cmd, groupId: gid, ...body }),
      })
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return r.json()
    } catch (e) {
      last = e
      await new Promise((resolve) => setTimeout(resolve, 700))
    }
  }
  throw last
}
const probe = rpc('planProbe', {
  workspacePath: workspace,
  text: `Use plan mode. Call exit_plan_mode now with a one-line plan to create ${file}. Do not execute; do not write files.`,
})
let approval = null
for (let i = 0; i < 80; i += 1) {
  await new Promise((r) => setTimeout(r, 500))
  const t = await rpc('thread')
  approval = (t?.value?.approvals || []).find((a) => String(a.refId || '').startsWith('plan-review:'))
  if (approval) break
}
if (!approval) throw new Error('没有出现 plan-review approval')
console.log('approval', approval.refId)
const decided = await rpc('approvalDecide', {
  kind: approval.kind,
  refId: approval.refId,
  decision: 'approved',
})
if (!decided.ok) throw new Error('approvalDecide failed')
const result = await probe
console.log('probe', JSON.stringify(result?.value || result))
if (!result?.value?.ok) throw new Error('planProbe 未成功返回')
if (await import('node:fs').then((m) => m.existsSync(file))) {
  throw new Error(`read-only 批准后仍然写了文件：${file}`)
}
console.log('PLAN-REVIEW-E2E PASS (approved, read-only file absent)')
