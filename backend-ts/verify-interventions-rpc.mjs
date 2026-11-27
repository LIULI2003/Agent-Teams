/**
 * 全局待处理中心 RPC 验收（`rpc/interventions.ts`，2026-11-27）
 *
 * 钉住：
 *   ① 三类来源（审批 / 成员提问 / 待合并）都能聚合，字段按 CrewVela 的
 *      kind / severity / recommended_action 翻译；
 *   ② 跨团队：不传 gid 时能看到多个团队，传 gid 时只过滤不改变 total 之外的语义；
 *   ③ 排序：先严重度、再时间倒序；limit 夹取；
 *   ④ 没有库时返回结构化失败，不抛。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-interventions-rpc.mjs
 */
import { createInterventionsRpc } from './rpc/interventions.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  if (cond) console.log(`✓ ${name}`)
  else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

const ROWS = {
  groups: [
    { id: 'g1', name: '后端组' },
    { id: 'g2', name: '前端组' },
  ],
  approvals: [
    { id: 'a1', gid: 'g1', kind: 'destructive', title: '删除数据库', payload: 'rm -rf /', requested_by: '甲', created_at: '2026-11-27T10:00:00Z' },
    { id: 'a2', gid: 'g2', kind: 'merge', title: '合并本轮', payload: '', requested_by: '乙', created_at: '2026-11-27T09:00:00Z' },
  ],
  questions: [
    { id: 'q1', gid: 'g1', kind: 'ask', question: '要不要用 OAuth？', asked_by: '丙', created_at: '2026-11-27T10:30:00Z' },
  ],
  work_run_items: [
    { task_id: 't9', who: 'GLM', task: '实现支付回调', updated_at: '2026-11-27T11:00:00Z', gid: 'g1' },
  ],
  merges: [
    { id: 'm1', gid: 'g2', status: 'blocked', summary: '构建失败', note: '测试没过', created_at: '2026-11-27T10:10:00Z' },
    { id: 'm2', gid: 'g2', status: 'pending', summary: '待确认合并', note: '', created_at: '2026-11-27T08:00:00Z' },
  ],
}

function fakeDb() {
  return {
    exec: () => undefined,
    prepare(sql) {
      const one = sql.replace(/\s+/g, ' ').trim()
      return {
        get: () => undefined,
        all: () => {
          if (one.includes('FROM groups')) return ROWS.groups
          if (one.includes('FROM approvals')) return ROWS.approvals
          if (one.includes('FROM pending_questions')) return ROWS.questions
          if (one.includes('FROM pending_merges')) return ROWS.merges
          if (one.includes('FROM work_run_items')) return ROWS.work_run_items
          return []
        },
        run: () => ({ changes: 0 }),
      }
    },
  }
}

const rpc = createInterventionsRpc({ db: fakeDb() })
const out = rpc.interventionList({})
check('返回 ok', out.ok === true, JSON.stringify(out).slice(0, 120))
check('聚合四类来源共 6 条', out.total === 6 && out.items.length === 6, `total=${out.total} items=${out.items.length}`)
check(
  'counts 按来源统计',
  out.counts.approval === 2 && out.counts.question === 1 && out.counts.merge === 2 && out.counts.run === 1,
  JSON.stringify(out.counts),
)

const byId = new Map(out.items.map((x) => [x.id, x]))
check('审批 → high / approve', byId.get('approval:a1')?.severity === 'high' && byId.get('approval:a1')?.recommendedAction === 'approve')
check('提问 → agent_input_required / respond', byId.get('input:q1')?.kind === 'agent_input_required' && byId.get('input:q1')?.recommendedAction === 'respond')
check('验证未过的合并 → merge_blocked / high / review', byId.get('merge:m1')?.kind === 'merge_blocked' && byId.get('merge:m1')?.severity === 'high' && byId.get('merge:m1')?.recommendedAction === 'review')
check('待确认的合并 → merge_pending / medium', byId.get('merge:m2')?.kind === 'merge_pending' && byId.get('merge:m2')?.severity === 'medium')
check('跨团队都带团队名', byId.get('approval:a1')?.groupName === '后端组' && byId.get('merge:m1')?.groupName === '前端组', `${byId.get('approval:a1')?.groupName} / ${byId.get('merge:m1')?.groupName}`)
check('指纹唯一', new Set(out.items.map((x) => x.fingerprint)).size === out.items.length)
check('重试耗尽最严重，排第一', out.items[0]?.id === 'retry:g1:t9' && out.items[0]?.severity === 'critical' && out.items[0]?.recommendedAction === 'retry', JSON.stringify(out.items[0]))
check('排序：high 在 medium 前', out.items.findIndex((x) => x.id === 'merge:m2') === out.items.length - 1, out.items.map((x) => x.severity).join(','))
check(
  '同严重度按时间倒序（提问 10:30 在审批 10:00 前）',
  out.items.findIndex((x) => x.id === 'input:q1') < out.items.findIndex((x) => x.id === 'approval:a1'),
  out.items.map((x) => `${x.id}@${x.createdAt}`).join(' | '),
)

{
  const filtered = rpc.interventionList({ gid: 'g2' })
  check('按团队过滤', filtered.items.length === 3 && filtered.items.every((x) => x.gid === 'g2'), JSON.stringify(filtered.items.map((x) => x.id)))
  check('过滤后 total 是过滤后的总数', filtered.total === 3, String(filtered.total))
}
{
  const limited = rpc.interventionList({ limit: 2 })
  check('limit 生效但 total 仍报全量', limited.items.length === 2 && limited.total === 6, `${limited.items.length}/${limited.total}`)
  const clamped = rpc.interventionList({ limit: 9999 })
  check('limit 上限夹取到 300（不报错）', clamped.items.length === 6, String(clamped.items.length))
}
{
  const noDb = createInterventionsRpc({ db: null }).interventionList({})
  check('没有数据库时结构化失败', noDb.ok === false && /数据库不可用/.test(String(noDb.error)), JSON.stringify(noDb))
}
{
  // 老库没有某张表：prepare 抛错，不能把整个中心打挂
  const broken = createInterventionsRpc({
    db: {
      prepare: (sql) => {
        if (sql.includes('FROM approvals')) throw new Error('no such table: approvals')
        return fakeDb().prepare(sql)
      },
    },
  })
  const out2 = broken.interventionList({})
  check('缺表时其余来源仍可用', out2.ok === true && out2.items.every((x) => x.source !== 'approval'), JSON.stringify(out2.items.map((x) => x.source)))
}

// ── 依赖阻塞（上游 blocked/failed → 下游被跳过）──
{
  const depRows = [
    { run_id: 'wr-d', task_id: 't1', state: 'blocked', deps: '[]', task: '写接口', who: 'GLM', updated_at: '2026-11-27T11:00:00Z', gid: 'g1' },
    { run_id: 'wr-d', task_id: 't2', state: 'blocked', deps: '["t1"]', task: '联调页面', who: 'Qwen', updated_at: '2026-11-27T11:01:00Z', gid: 'g1' },
  ]
  const depDb = {
    exec: () => undefined,
    prepare(sql) {
      const one = sql.replace(/\s+/g, ' ').trim()
      return {
        get: () => undefined,
        all: () => {
          if (one.includes('FROM work_run_items i JOIN work_runs')) return depRows
          if (one.includes('FROM groups')) return ROWS.groups
          return []
        },
        run: () => ({ changes: 1 }),
      }
    },
  }
  const depOut = createInterventionsRpc({ db: depDb }).interventionList({})
  const dep = depOut.items.find((x) => x.kind === 'dependency_blocked')
  check(
    '上游挂了下游被跳过 → dependency_blocked（medium）',
    dep?.severity === 'medium' && dep?.gid === 'g1' && /t1/.test(String(dep?.summary)),
    JSON.stringify(dep),
  )
  check('只有被连坐的下游才提醒（上游自己不报依赖阻塞）', depOut.items.filter((x) => x.kind === 'dependency_blocked').length === 1, String(depOut.items.filter((x) => x.kind === 'dependency_blocked').length))
}

// ── 静默期收口（core/governance.ts 的 evaluate_quiescence）──
{
  const ackWrites = []
  const govDb = {
    exec: () => undefined,
    prepare(sql) {
      const one = sql.replace(/\s+/g, ' ').trim()
      return {
        get: () => undefined,
        all: () => {
          if (one.includes('FROM groups')) return ROWS.groups
          if (one.includes('FROM work_run_items i JOIN work_runs')) return []
          if (one.includes('FROM work_run_items')) return [{ state: 'done' }, { state: 'in_review' }]
          if (one.includes('FROM work_runs')) {
            return [{ run_id: 'wr-1', gid: 'g1', status: 'done', updated_at: '2026-11-27T11:00:00Z' }]
          }
          return []
        },
        run: (...args) => {
          ackWrites.push({ sql: one, args })
          return { changes: 1 }
        },
      }
    },
  }
  const govRpc = createInterventionsRpc({ db: govDb })
  const out2 = govRpc.interventionList({})
  const gov = out2.items.find((x) => x.source === 'governance')
  check(
    '静默轮次产生 semantic_review（high / review）',
    gov?.kind === 'semantic_review' && gov?.severity === 'high' && gov?.recommendedAction === 'review',
    JSON.stringify(gov),
  )
  check('semantic_review 带静默指纹', /^semantic:[0-9a-f]{16}$/.test(String(gov?.fingerprint)), String(gov?.fingerprint))
  check('semantic_review 计入 counts.governance', out2.counts.governance === 1, JSON.stringify(out2.counts))
  const dis = govRpc.interventionDismiss({ gid: 'g1', fingerprint: gov?.fingerprint })
  check('已复核写入 settings gov.ack', dis.ok === true && ackWrites.some((w) => /INSERT OR REPLACE INTO settings/.test(w.sql)), JSON.stringify(dis))
  check('缺 fingerprint 时拒绝', govRpc.interventionDismiss({ gid: 'g1' }).ok === false)
  const sn = govRpc.interventionDismiss({ gid: 'g1', fingerprint: gov?.fingerprint, snoozeMinutes: 60 })
  check('暂缓 1 小时：返回到期时间', sn.ok === true && Number(sn.snoozedUntil) > Date.now(), JSON.stringify(sn))
  check(
    '暂缓写 settings gov.snooze.<gid>',
    ackWrites.some((w) => /INSERT OR REPLACE INTO settings/.test(w.sql) && String(w.args?.[0]).startsWith('gov.snooze.')),
    JSON.stringify(ackWrites.map((w) => w.args?.[0])),
  )
}

console.log(`\n${failures === 0 ? '全局待处理中心 RPC 验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
