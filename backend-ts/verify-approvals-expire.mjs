/**
 * 审批的懒过期要被真的触发
 *
 * 用法：node --experimental-strip-types backend-ts/verify-approvals-expire.mjs
 *
 * 背景（2026-11-25 体检）：`expireApprovals` 原来只在**读某个团队的列表**时按 gid 调，
 * 于是从不打开的团队里，过期审批永远停在 pending（实测有 1 条挂了 205 小时）。
 * 修法：启动时做一次**全库**过期清扫 `expireApprovals(db)`。
 *
 * 这条用例同时钉住三条语义：
 *   1. `expires_at` 已过 → 变 expired；
 *   2. `expires_at` 为空（ttl=0 的高危确认）→ **不动**（按设计永不过期）；
 *   3. 未到期 / 已决定 → 不动。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureApprovalTable, expireApprovals, rejectPendingApprovals } from './capability/approvals.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const dir = mkdtempSync(join(tmpdir(), 'at-appr-'))
const db = new DatabaseSync(join(dir, 'test.db'))
ensureApprovalTable(db)

const iso = (msFromNow) => new Date(Date.now() + msFromNow).toISOString()
const ins = (id, gid, status, expiresAt, kind = 'plan') =>
  db
    .prepare(
      'INSERT INTO approvals (id,gid,kind,ref_id,title,payload,status,requested_by,decided_by,created_at,decided_at,expires_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)',
    )
    .run(id, gid, kind, `ref-${id}`, 't', '{}', status, 'u', '', iso(-3600e3), '', expiresAt)

const H = 3600 * 1000
ins('expired-1', 'g1', 'pending', iso(-2 * H)) // 过期
ins('expired-2', 'g2', 'pending', iso(-1 * H)) // 另一个团队也过期
ins('future', 'g1', 'pending', iso(+2 * H)) // 未到期
ins('ttl0', 'g1', 'pending', '') // ttl=0：永不过期
ins('done', 'g1', 'approved', iso(-2 * H)) // 已决定

const st = (id) => db.prepare('SELECT status FROM approvals WHERE id=?1').get(id).status

const n = expireApprovals(db)
check('全库清扫返回 2 条', n === 2, `实际 ${n}`)
check('已过期的（g1）变 expired', st('expired-1') === 'expired', st('expired-1'))
check('已过期的（g2，另一个团队）也变 expired', st('expired-2') === 'expired', st('expired-2'))
check('未到期的不动', st('future') === 'pending', st('future'))
check('ttl=0 的不动（按设计永不过期）', st('ttl0') === 'pending', st('ttl0'))
check('已决定的不动', st('done') === 'approved', st('done'))

// 幂等
check('再扫一次返回 0', expireApprovals(db) === 0)

// 按团队扫只影响那个团队
ins('expired-g3', 'g3', 'pending', iso(-H))
check('按 gid 扫只动该团队', expireApprovals(db, 'g3') === 1)
check('g3 已过期', st('expired-g3') === 'expired')

check('没有 db 时返回 0', expireApprovals(null) === 0)

// 停止时：只拒掉 pending 的破坏性审批，不动 plan/merge（2026-11-26）
ins('destr-1', 'g2', 'pending', iso(+H), 'destructive')
ins('plan-keep', 'g2', 'pending', iso(+H), 'plan')
check('停止拒掉 1 条破坏性审批', rejectPendingApprovals(db, 'g2', 'stop') === 1)
check('破坏性审批变 rejected', st('destr-1') === 'rejected', st('destr-1'))
check('plan 审批不动', st('plan-keep') === 'pending', st('plan-keep'))
check('停止拒审批只动指定团队', rejectPendingApprovals(db, 'g1', 'stop') === 0)
check('没有 db 时拒审批返回 0', rejectPendingApprovals(null, 'g1') === 0)

db.close()
try {
  rmSync(dir, { recursive: true, force: true })
} catch {
  /* ignore */
}

console.log(`\n${failures === 0 ? '审批过期校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
