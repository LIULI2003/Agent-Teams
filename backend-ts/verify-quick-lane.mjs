/**
 * 快速通道完成判定（纯函数，不需要网关）。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-quick-lane.mjs
 */
import { quickLanePassed, runTaskGraph } from './core/orchestrator.ts'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

check('无任务不算快速完成', quickLanePassed([], true) === false)
check('只交付未验收不算完成', quickLanePassed([{ ok: true, verified: false }], true) === false)
check('整轮验证失败不算完成', quickLanePassed([{ ok: true, verified: true }], false) === false)
check('有任务未交付不算完成', quickLanePassed([{ ok: true, verified: true }, { ok: false, verified: false }], true) === false)
check('全部交付、验收且整轮通过才算完成', quickLanePassed([{ ok: true, verified: true }, { ok: true, verified: true }], true))

const dir = mkdtempSync(join(tmpdir(), 'at-quick-lane-'))
try {
  const outcomes = await runTaskGraph(
    [{
      id: 't1',
      title: '快速修复',
      owner: 'coder',
      ask: '写文件',
      deps: [],
      deliverable: ['fixed.txt'],
    }],
    {
      workspace: dir,
      concurrency: 1,
      deadlineMs: 10_000,
      skipSmoke: true,
      call: async () => {
        writeFileSync(join(dir, 'fixed.txt'), 'fixed', 'utf8')
        return { agent: 'coder', agentId: 'a1', text: 'done', ok: true }
      },
    },
  )
  check('快速通道跳过冒烟时不能伪造 verified', outcomes[0]?.ok === true && outcomes[0]?.verified === false, JSON.stringify(outcomes[0]))
  check('快速通道未验收不能显示成功', quickLanePassed(outcomes, true) === false)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '快速通道完成判定通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
