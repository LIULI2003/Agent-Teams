/**
 * 群聊健康检查：某一轮里**哪些成员没产出文本 / 谁在复读同一句话**
 *
 * 用法：
 *   node --experimental-strip-types backend-ts/probe/chat-health.ts            # 最近 3 天有活动的团队
 *   node --experimental-strip-types backend-ts/probe/chat-health.ts <gid>      # 指定团队
 *
 * 场景（2026-11-25 实际遇到的）：群聊里某个成员（MiniMax）收到"出列"后没有回话，
 * 而是转去跑 glob/pwsh 探索文件系统 —— 界面上看起来像"卡住了"。
 * 这个脚本把"这一轮谁没回、谁在复读"直接列出来，比对着界面猜快。
 *
 * 只读：不写库、不改状态。
 *
 * 数据来源：每个团队的会话库 `Release/data/group/<gid>.db`（表 messages）
 *          + 主库 `groups` / `group_agents`（成员名单）。
 */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const MAIN = path.join(ROOT, 'Release/data/agentteams.db')
const GROUP_DIR = path.join(ROOT, 'Release/data/group')

if (!fs.existsSync(MAIN)) {
  console.log('没找到主库，跳过')
  process.exit(2)
}

const main = new DatabaseSync(MAIN, { readOnly: true })

/** 目标团队 */
let targets: Array<{ id: string; name: string }> = []
const arg = process.argv[2]
if (arg) {
  const g = main.prepare('SELECT id, name FROM groups WHERE id = ?1').get(arg)
  if (g) targets = [g]
} else {
  // 没有参数就找最近 3 天有写入的会话库
  if (fs.existsSync(GROUP_DIR)) {
    const cutoff = Date.now() - 3 * 24 * 3600 * 1000
    for (const f of fs.readdirSync(GROUP_DIR)) {
      if (!f.endsWith('.db')) continue
      const p = path.join(GROUP_DIR, f)
      if (fs.statSync(p).mtimeMs < cutoff) continue
      const gid = f.replace(/\.db$/, '')
      const g = main.prepare('SELECT id, name FROM groups WHERE id = ?1').get(gid)
      if (g) targets.push(g)
    }
  }
}

if (!targets.length) {
  console.log('没有最近有活动的团队（可传 gid：node --experimental-strip-types backend-ts/probe/chat-health.ts <gid>）')
  console.log('现有团队：')
  for (const g of main.prepare('SELECT id, name FROM groups ORDER BY created_at DESC LIMIT 10').all()) {
    console.log(`  ${g.id}  ${g.name}`)
  }
  process.exit(0)
}

let problems = 0
for (const g of targets) {
  const dbPath = path.join(GROUP_DIR, `${g.id}.db`)
  if (!fs.existsSync(dbPath)) {
    console.log(`\n=== ${g.name}（${g.id}）：没有会话库 ===`)
    continue
  }
  const members = main
    .prepare('SELECT a.name FROM group_agents ga JOIN agents a ON a.id = ga.agent_id WHERE ga.group_id = ?1')
    .all(g.id)
    .map((r) => String(r.name))
  const db = new DatabaseSync(dbPath, { readOnly: true })
  const rows = db
    .prepare('SELECT rowid, role, agent_name, content, created_at FROM messages ORDER BY rowid')
    .all()
  db.close()

  // 按 role=1（用户）切轮
  const rounds = []
  let cur = null
  for (const r of rows) {
    if (Number(r.role) === 1) {
      cur = { user: String(r.content ?? ''), at: r.created_at, replies: [] }
      rounds.push(cur)
    } else if (cur) {
      cur.replies.push({ who: String(r.agent_name ?? '?'), text: String(r.content ?? ''), at: r.created_at })
    }
  }

  console.log(`\n=== ${g.name}（${g.id}）  成员 ${members.length} 人：${members.join(' / ')} ===`)
  console.log(`共 ${rounds.length} 轮对话`)

  for (const r of rounds.slice(-4)) {
    const answered = new Set(r.replies.map((x) => x.who))
    const missing = members.filter((m) => !answered.has(m))
    const empty = r.replies.filter((x) => x.text.trim() === '').map((x) => x.who)
    // "只调工具没产出正文"的占位说明（server.ts 会写一条，2026-11-25 起）
    const noText = r.replies.filter((x) => x.text.includes('本轮没有产出正文')).map((x) => x.who)
    // 复读检测：同一句出现 ≥2 次
    const byText = new Map()
    for (const x of r.replies) {
      const t = x.text.trim()
      if (!t) continue
      byText.set(t, (byText.get(t) ?? 0) + 1)
    }
    const dup = [...byText].filter(([, n]) => n >= 2)

    console.log(`\n  ── 用户：${JSON.stringify(r.user.slice(0, 60))}  (${String(r.at).slice(0, 19)})`)
    console.log(`     回复 ${r.replies.length}/${members.length} 人`)
    if (missing.length) {
      problems++
      console.log(`     ✗ 没回话：${missing.join(', ')}`)
    }
    if (noText.length) {
      console.log(`     ⚠ 只调工具没产出正文：${noText.join(', ')}（已写占位说明，见「运行」页签）`)
    }
    if (empty.length) {
      problems++
      console.log(`     ✗ 空回复：${empty.join(', ')}`)
    }
    for (const [text, n] of dup) {
      console.log(`     · 复读：「${text.slice(0, 24)}」×${n}`)
    }
  }
}

main.close()
console.log(`\n${problems === 0 ? '最近几轮没有"漏回 / 空回"' : `${problems} 处异常（漏回或空回）`}`)
