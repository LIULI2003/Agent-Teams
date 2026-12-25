/**
 * 共享黑板版本号 + 乐观锁验收（P0-2，2026-12-22）
 *
 * 钉住 mailbox.ts 的黑板 CAS 语义：
 *   1. 首次写：version 0→1，条目落盘；
 *   2. 带 expectedVersion 的正确写：成功、version 递增；
 *   3. 别人先改过（version 对不上）：不写盘，返回 conflict + 当前 version；
 *   4. 不传 expectedVersion：强制写（不校验）；
 *   5. 只追加：之前的条目不会丢；
 *   6. 冲突后重读再写（模拟调用方重试）能成功。
 *
 * 用法：node backend-ts/verify-board-version.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { readBoardState, writeBoardState, appendBoardEntry } from './core/mailbox.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (cond) return
  failures += 1
}

const ws = mkdtempSync(join(tmpdir(), 'at-board-'))
try {
  // 1) 首次写（不带 expectedVersion）
  const r1 = appendBoardEntry(ws, { by: 'GLM', text: '后端接口写完了', taskId: 't1' })
  check('首次写 ok', r1.ok === true, JSON.stringify(r1))
  check('首次写 version=1', r1.version === 1, JSON.stringify(r1))
  check('首次写后落盘 1 条', readBoardState(ws).entries.length === 1, String(readBoardState(ws).entries.length))

  // 2) 带正确版本写
  const r2 = appendBoardEntry(ws, { by: 'Qwen', text: '前端接好接口了', taskId: 't2' }, 1)
  check('带正确版本写 ok', r2.ok === true && r2.version === 2, JSON.stringify(r2))
  check('两条都在', readBoardState(ws).entries.length === 2)

  // 3) 冲突：expectedVersion 过期（传 1，实际是 2）
  const r3 = appendBoardEntry(ws, { by: 'Kimi', text: '冲突的写', taskId: 't3' }, 1)
  check('冲突写 ok=false', r3.ok === false, JSON.stringify(r3))
  check('冲突写 conflict=true', r3.conflict === true, JSON.stringify(r3))
  check('冲突写返回当前 version=2', r3.version === 2, JSON.stringify(r3))
  check('冲突写没落盘（仍是 2 条）', readBoardState(ws).entries.length === 2, String(readBoardState(ws).entries.length))

  // 4) 不传 expectedVersion = 强制写
  const r4 = appendBoardEntry(ws, { by: 'Kimi', text: '强制写', taskId: 't4' })
  check('强制写 ok', r4.ok === true, JSON.stringify(r4))
  check('强制写 version 递增到 3', r4.version === 3, JSON.stringify(r4))

  // 5) 只追加：之前条目都在
  const st = readBoardState(ws)
  check('只追加：3 条且文字都在', st.entries.length === 3 && st.entries[0].text === '后端接口写完了' && st.entries[1].text === '前端接好接口了', JSON.stringify(st.entries.map((e) => e.text)))

  // 6) 冲突后重读再写
  const cur = readBoardState(ws).version // 3
  const r6 = appendBoardEntry(ws, { by: 'Kimi', text: '重读再写', taskId: 't5' }, cur)
  check('冲突后重读再写 ok', r6.ok === true && r6.version === 4, JSON.stringify(r6))

  // 额外：writeBoardState 的 mutate 拿到的就是当前状态
  const rw = writeBoardState(ws, (s) => [{ by: 'orchestrator', text: `当前有 ${s.entries.length} 条`, at: new Date().toISOString() }], 4)
  check('writeBoardState mutate 拿到当前状态', rw.ok === true && readBoardState(ws).entries[4].text === '当前有 4 条', JSON.stringify(rw))
} finally {
  rmSync(ws, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} 项失败` : '\n共享黑板版本号验收通过')
process.exitCode = failures ? 1 : 0
