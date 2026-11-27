/**
 * 写范围冲突 / 串行化验收（照 CrewVela 的 shared_write 串行写，2026-11-27）
 *
 * 钉两件事：
 *   ① 路径比较：同一文件、目录包含、Windows 分隔符/大小写、通配符前缀都算冲突；
 *      不同文件、只有相似前缀（`a.ts` vs `ab.ts`）不算。
 *   ② 调度器：两个任务都要写同一份文件时**不并发**（后一个等前一个收工）；
 *      写不同文件时保持并发（不能把整轮退化成串行）。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-write-scope.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { scopesOverlap } from './core/writeScope.ts'
import { runTaskGraph } from './core/orchestrator.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ── ① 路径比较 ──
check('同一文件冲突', scopesOverlap(['src/a.ts'], ['src/a.ts']))
check('Windows 分隔符 + 大小写不敏感', scopesOverlap(['src\\A.ts'], ['SRC/a.ts']))
check('目录包含冲突（文件 vs 子目录）', scopesOverlap(['src/a'], ['src/a/b.ts']))
check('通配符按字面前缀比较', scopesOverlap(['src/*.ts'], ['src/a.ts']))
check('不同文件不冲突', !scopesOverlap(['src/a.ts'], ['src/b.ts']))
check('相似前缀不是包含关系', !scopesOverlap(['src/a.ts'], ['src/ab.ts']))
check('空范围不参与排队', !scopesOverlap([], ['src/a.ts']) && !scopesOverlap(['src/a.ts'], []))
check('前导 ./ 归一化', scopesOverlap(['./src/a.ts'], ['src/a.ts']))

// ── ② 调度器并发行为 ──
async function runPair(files) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'at-scope-'))
  let active = 0
  let maxActive = 0
  try {
    const tasks = [
      { id: 't1', title: '写 A', owner: 'A', ask: files[0], deps: [], deliverable: [files[0]] },
      { id: 't2', title: '写 B', owner: 'B', ask: files[1], deps: [], deliverable: [files[1]] },
    ]
    const outcomes = await runTaskGraph(tasks, {
      workspace: ws,
      concurrency: 2,
      maxAttempts: 1,
      retryBackoffSeconds: 0,
      allMembers: [],
      handoffOf: () => '',
      addHandoff: () => {},
      call: async (_owner, _ask, _persist, _busy, cwd, taskId) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        try {
          await new Promise((r) => setTimeout(r, 80))
          const target = taskId === 't1' ? files[0] : files[1]
          fs.writeFileSync(path.join(cwd || ws, target), 'x', 'utf8')
        } finally {
          active -= 1
        }
        return { text: 'done', ok: true }
      },
      taskWrites: () => [],
      log: () => {},
    })
    return { outcomes, maxActive }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
}

{
  const { outcomes, maxActive } = await runPair(['shared.txt', 'shared.txt'])
  check('同一文件：两个任务不并发', maxActive === 1, `maxActive=${maxActive}`)
  check('同一文件：两个任务都完成（排队不死锁）', outcomes.every((o) => o?.ok === true), JSON.stringify(outcomes.map((o) => o?.ok)))
}
{
  const { outcomes, maxActive } = await runPair(['a.txt', 'b.txt'])
  check('不同文件：保持并发', maxActive === 2, `maxActive=${maxActive}`)
  check('不同文件：两个任务都完成', outcomes.every((o) => o?.ok === true), JSON.stringify(outcomes.map((o) => o?.ok)))
}

console.log(`\n${failures === 0 ? '写范围 / 串行化验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
