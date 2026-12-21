import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scopeOrphanedMessages } from './core/conversationScope.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const dir = mkdtempSync(join(tmpdir(), 'at-conversation-scope-'))
const db = new DatabaseSync(join(dir, 'messages.db'))
db.exec(`
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    content TEXT NOT NULL,
    session_id TEXT,
    ws TEXT
  );
`)
db.prepare('INSERT INTO messages (id,group_id,content,session_id,ws) VALUES (?1,?2,?3,?4,?5)').run(
  'user-1',
  'g1',
  '做一个余额看板',
  null,
  null,
)
db.prepare('INSERT INTO messages (id,group_id,content,session_id,ws) VALUES (?1,?2,?3,?4,?5)').run(
  'ai-1',
  'g1',
  '收到',
  'session-1',
  'ws-1',
)
db.prepare('INSERT INTO messages (id,group_id,content,session_id,ws) VALUES (?1,?2,?3,?4,?5)').run(
  'other-1',
  'g2',
  '别的会话',
  null,
  null,
)

const changed = scopeOrphanedMessages(db, 'g1', 'session-1', 'ws-1')
const user = db.prepare("SELECT session_id,ws FROM messages WHERE id='user-1'").get()
const ai = db.prepare("SELECT session_id,ws FROM messages WHERE id='ai-1'").get()
const other = db.prepare("SELECT session_id,ws FROM messages WHERE id='other-1'").get()

check('首条无会话用户消息被归到当前会话', changed === 1 && user?.session_id === 'session-1', JSON.stringify({ changed, user }))
check('同时补齐工作区标记', user?.ws === 'ws-1', JSON.stringify(user))
check('已有归属的 AI 消息不被改写', ai?.session_id === 'session-1' && ai?.ws === 'ws-1', JSON.stringify(ai))
check('其他会话不受影响', other?.session_id === null && other?.ws === null, JSON.stringify(other))
check('重复执行是空操作', scopeOrphanedMessages(db, 'g1', 'session-1', 'ws-1') === 0)

db.close()
rmSync(dir, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '会话消息归位校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
