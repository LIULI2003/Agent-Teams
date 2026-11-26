/**
 * 团队管理 RPC 测试（`rpc/teams.ts`）
 *
 * 用法：node backend-ts/verify-teams-rpc.mjs
 *
 * createTeam / saveTeam 只写库和文件系统（不调模型），所以能完整覆盖。
 * 契约（读代码确认过的，不是猜的）：
 *   createTeam 入参 { name, description, workspacePath?, mode?, members:[{agentId, tag?}], ... }
 *   返回 { ok, id, host }；成员按 agentId 绑定，tag 只用于派活时找唯一解（可重复？不 —— 重复要拒绝）
 */
import { existsSync, rmSync, statSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTeamsRpc } from './rpc/teams.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = mkdtempSync(join(tmpdir(), 'at-teams-'))

/** 记录所有写操作 */
function recorder() {
  const writes = []
  return {
    writes,
    prepare(sql) {
      return {
        get: () => undefined,
        all: () => [],
        run: (...args) => {
          writes.push({ sql: sql.replace(/\s+/g, ' ').trim(), args })
          return { changes: 1 }
        },
      }
    },
  }
}

const make = (db, over = {}) =>
  createTeamsRpc({
    db,
    requireCurrent: () => 'g1',
    newId: () => 'gid-new',
    stampIso: () => '2026-01-01T00:00:00.000Z',
    normalizeMode: (raw) => (['team', 'work', 'router'].includes(String(raw)) ? String(raw) : 'team'),
    groupMode: () => 'team',
    MODES: ['team', 'work', 'router'],
    ...over,
  })

const member = (agentId, tag) => ({ agentId, tag })

// ── 1) 建团队：写 groups + 绑定成员 + 建工作区目录 ──
{
  const db = recorder()
  const rpc = make(db)
  const ws = join(ROOT, 'ws-1')
  const out = await rpc.createTeam({
    name: '登录模块',
    description: '做登录',
    workspacePath: ws,
    members: [member('a1', '后端'), member('a2', '前端')],
  })
  check('createTeam 返回 ok + id', out?.ok === true && out.id === 'gid-new', JSON.stringify(out))
  const insert = db.writes.find((w) => w.sql.startsWith('INSERT INTO groups'))
  check('写了 groups 行', Boolean(insert), JSON.stringify(db.writes.map((w) => w.sql.slice(0, 30))))
  check('groups 行带上了工作区路径', insert?.args?.includes(ws), JSON.stringify(insert?.args))
  check('工作区目录已建', existsSync(ws) && statSync(ws).isDirectory())
  const bind = db.writes.filter((w) => w.sql.includes('group_agents'))
  check('把 2 个成员绑进团队', bind.length === 2, String(bind.length))
  check('绑定写了 agentId', bind[0]?.args?.includes('a1'), JSON.stringify(bind[0]?.args))
  check('负责人默认取第一个成员', out.host === 'a1', String(out.host))
}

// ── 1b) 单负责人团队（2026-11-26）：默认 Work；负责人没填标签自动补「负责人」──
{
  const db = recorder()
  const rpc = make(db)
  const out = await rpc.createTeam({ name: '负责人自己拉人', members: [member('a1', '')] })
  check('单负责人团队创建成功', out?.ok === true && out.id === 'gid-new', JSON.stringify(out))
  check('单负责人团队默认 Work 模式', out?.mode === 'Work', String(out?.mode))
  const insert = db.writes.find((w) => w.sql.startsWith('INSERT INTO groups'))
  check('groups 行写入 Work 模式', insert?.args?.includes('Work'), JSON.stringify(insert?.args))
  const bind = db.writes.find((w) => w.sql.includes('group_agents'))
  check('负责人没填标签时自动补「负责人」', bind?.args?.includes('负责人'), JSON.stringify(bind?.args))
}

// ── 1c) 随时加人（2026-11-26）：RPC 直接加成员/改角色，不等规划轮 ──
{
  function memberDb(opts = {}) {
    const writes = []
    return {
      writes,
      prepare(sql) {
        const s = sql.replace(/\s+/g, ' ').trim()
        return {
          get: (...args) => {
            if (/FROM agents/.test(s)) return opts.agent ?? null
            if (/FROM group_agents/.test(s)) return opts.current ?? null
            return null
          },
          all: () => [],
          run: (...args) => {
            writes.push({ sql: s, args })
            return { changes: 1 }
          },
        }
      },
    }
  }
  const db1 = memberDb({ agent: { id: 'a9', name: 'GLM' } })
  const out1 = await make(db1).recruitMember({ groupId: 'g1', agentName: 'GLM', role: '前端' })
  check('加新成员返回 added=true', out1?.ok === true && out1?.added === true, JSON.stringify(out1))
  const ins = db1.writes.find((w) => w.sql.startsWith('INSERT OR REPLACE INTO group_agents'))
  check('新成员写入 group_agents 并带角色', ins?.args?.includes('前端'), JSON.stringify(ins?.args))

  const db2 = memberDb({ agent: { id: 'a9', name: 'GLM' }, current: { role: '后端' } })
  const out2 = await make(db2).recruitMember({ groupId: 'g1', agentId: 'a9', role: '前端' })
  check('已存在成员改角色', out2?.added === false && out2?.updated === true && out2?.member?.role === '前端', JSON.stringify(out2))
  check('改角色走 UPDATE', db2.writes.some((w) => w.sql.startsWith('UPDATE group_agents SET role')), JSON.stringify(db2.writes))

  let missing = ''
  try {
    await make(memberDb({ agent: null })).recruitMember({ groupId: 'g1', agentName: '不存在' })
  } catch (e) {
    missing = String(e?.message ?? e)
  }
  check('找不到 AI 时报错', /找不到/.test(missing), missing)
  let empty = ''
  try {
    await make(memberDb({})).recruitMember({ groupId: 'g1' })
  } catch (e) {
    empty = String(e?.message ?? e)
  }
  check('agentId/agentName 必填', /必填/.test(empty), empty)
}

// ── 2) 负责人按标签优先（含"负责人/产品/PM/lead"）──
{
  const rpc = make(recorder())
  const out = await rpc.createTeam({ name: 'x', members: [member('a1', '前端'), member('a2', '负责人')] })
  check('标签含负责人时选它', out.host === 'a2', String(out.host))
}

// ── 3) 校验 ──
{
  const rpc = make(recorder())
  for (const [label, body, expect] of [
    ['空名称', { name: '', members: [member('a1', '后端')] }, /名称为空/],
    ['没有成员', { name: 'x', members: [] }, /至少选择一个成员/],
    ['标签重复', { name: 'x', members: [member('a1', '后端'), member('a2', '后端')] }, /重复/],
  ]) {
    let msg = null
    try {
      await rpc.createTeam(body)
    } catch (e) {
      msg = String(e?.message ?? e)
    }
    check(`${label} 被拒绝`, msg !== null && expect.test(msg), String(msg))
  }
  let noDb = null
  try {
    await make(null).createTeam({ name: 'x', members: [member('a1', '后端')] })
  } catch (e) {
    noDb = String(e?.message ?? e)
  }
  check('没有库时报错', noDb !== null && /数据库/.test(noDb), String(noDb))
}

// ── 4) saveTeam：切模式 ──
{
  const db = recorder()
  const rpc = make(db)
  const out = await rpc.saveTeam({ mode: 'work' })
  check('saveTeam 返回 ok', out?.ok !== false, JSON.stringify(out))
  const upd = db.writes.find((w) => w.sql.startsWith('UPDATE groups SET mode'))
  check('切模式写了 UPDATE', Boolean(upd), JSON.stringify(db.writes.map((w) => w.sql.slice(0, 40))))
  check('写入的模式是 work', upd && String(upd.args[0]) === 'work', JSON.stringify(upd?.args))
}

rmSync(ROOT, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '团队管理 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
