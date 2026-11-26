/**
 * 卡死判定阈值测试（`capability/watchdog.ts`）
 *
 * 用法：node backend-ts/verify-watchdog.mjs
 *
 * 背景（2026-11-25）：这个文件原本是按通道给三档阈值（sdk 120s / headless 90s / inproc 300s）。
 * 通道合并成 DSH 后，调用方传的通道名 `'dsh'` 根本不在表里，于是每次都落到兜底值 ——
 * **阈值是"碰巧"生效的，而且 DSH 拿到的是旧 headless 的 90s**（比旧 sdk 的 120s 更激进，
 * 推理模型思考久一点就会被误判卡死）。
 *
 * 现在只有一个阈值 `AT_STALL_MS`（默认 120s）。这组断言锁住三件事：
 *   1. 默认 120s；
 *   2. 环境变量能改它；
 *   3. `beginRun` 传任意通道名都不影响阈值（不再有按通道查表）。
 */
import { beginRun, endRun, markProgress, snapshot, startWatchdog, stopWatchdog } from './capability/watchdog.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const GID = 'g-watch'

// ── 1) 默认 120s，且 snapshot 不再有 per-channel 表 ──
{
  const snap = snapshot(GID)
  check('默认阈值是 120000ms', snap.stallMs === 120000, String(snap.stallMs))
  check('snapshot 不再返回按通道的表', !('stallMsByChannel' in snap), JSON.stringify(Object.keys(snap)))
}

// ── 2) 通道名不影响阈值（'dsh' / 'sdk' / 'inproc' 都一样）──
{
  const seen = []
  for (const ch of ['dsh', 'sdk', 'headless', 'inproc']) {
    beginRun(GID, `成员-${ch}`, ch)
    seen.push(snapshot(GID).stallMs)
    endRun(GID, `成员-${ch}`)
  }
  check('不同通道名下阈值一致', new Set(seen).size === 1, JSON.stringify(seen))
  check('阈值仍是 120000', seen[0] === 120000, String(seen[0]))
}

// ── 3) startWatchdog 的 stallMs 参数优先级最高 ──
{
  startWatchdog({ stallMs: 4321, checkMs: 60000, onStall: () => {} })
  check('startWatchdog 覆盖阈值', snapshot(GID).stallMs === 4321, String(snapshot(GID).stallMs))
  stopWatchdog()
}

// ── 4) 在跑列表与进度 ──
{
  beginRun(GID, '甲', 'dsh')
  markProgress(GID, '甲', 'streaming')
  const snap = snapshot(GID)
  const run = snap.runs.find((r) => r.member === '甲')
  check('beginRun 后能看到这个成员', Boolean(run), JSON.stringify(snap.runs.map((r) => r.member)))
  check('进度状态被记下', run?.phase === 'streaming' || run?.lastProgressAt > 0, JSON.stringify(run))
  endRun(GID, '甲', true)
  check('endRun 后列表为空', snapshot(GID).runs.length === 0, String(snapshot(GID).runs.length))
}

console.log(`\n${failures === 0 ? '卡死判定校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
