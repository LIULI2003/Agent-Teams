/**
 * 用量 RPC 单测（`rpc/usage.ts`）
 *
 * 用法：node backend-ts/verify-usage-rpc.mjs
 *
 * 这两个 RPC 2026-11-25 从 server.ts 的 handlers 里搬出来。搬完必须证明两件事：
 *   1. 正常有数据时，聚合数字对；
 *   2. 老库缺列 / 缺表 / 没有 db 时，**不许抛**（以前抛了会让整个 /cmd 失败，
 *      前端拿到空数组，看板看着像"没花过钱"）。
 *
 * 用假 db 直接喂 SQL 结果，不碰真库。
 */
import { createUsageRpc } from './rpc/usage.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

/** 假 db：按 SQL 里的特征返回不同结果；`fail` 里的模式会抛错。 */
function fakeDb({ rows = [], fail = [] } = {}) {
  const calls = []
  return {
    calls,
    exec: () => undefined,
    prepare(sql) {
      calls.push(sql)
      const boom = fail.some((f) => sql.includes(f))
      return {
        all: (...args) => {
          if (boom) throw new Error('no such table')
          if (sql.includes('PRAGMA table_info')) return [{ name: 'tin' }, { name: 'tout' }, { name: 'req' }, { name: 'thinking' }]
          if (sql.includes('GROUP BY agent')) return [{ agent: '甲', t: 30, th: 5 }, { agent: '乙', t: 20, th: 0 }]
          if (sql.includes('FROM token_usage')) return rows
          if (sql.includes('FROM feedback')) return rows
          return []
        },
        get: (...args) => {
          if (boom) throw new Error('no such table')
          if (sql.includes('SUM(tin)')) return { tin: 30, tout: 20, req: 2, think: 5 }
          return undefined
        },
        run: () => undefined,
      }
    },
  }
}

const today = new Date().toISOString().slice(0, 10)

// ── 1) 有数据 ──
{
  const db = fakeDb({
    rows: [
      { agent: '甲', day: today, tin: 10, tout: 5, req: 1 },
      { agent: '乙', day: today, tin: 20, tout: 10, req: 2 },
    ],
  })
  const rpc = createUsageRpc({ db, ensureUsageSchema: () => {} })
  const rep = rpc.usageReport()
  check('usageReport 有 today/week/total', !!rep?.today && !!rep?.week && !!rep?.total)
  check('usageReport 合计正确', rep.total.tin === 30 && rep.total.tout === 15 && rep.total.req === 3, JSON.stringify(rep.total))
  check('usageReport 按成员分组（2 人）', rep.byAgent.length === 2, String(rep.byAgent.length))
  check('usageReport 按 input 降序', rep.byAgent[0].agent === '乙', JSON.stringify(rep.byAgent.map((a) => a.agent)))

  const st = rpc.usageStats()
  check('usageStats 返回今日/昨日/占比', !!st?.today && !!st?.yesterday && typeof st?.deltaPct === 'number')
  check('usageStats 今日合计 = 输入+输出', st.today.total === st.today.input + st.today.output, JSON.stringify(st.today))
  check('usageStats 有 thinking 列时统计思考', st.thinkingTotal === 5, String(st.thinkingTotal))
  check('usageStats 有 hasData 标记', st.hasData === true)
}

// ── 2) 老库缺表 / 缺列：不抛 ──
{
  const db = fakeDb({ fail: ['token_usage'] })
  const rpc = createUsageRpc({ db, ensureUsageSchema: () => {} })
  let rep
  let st
  let threw = null
  try {
    rep = rpc.usageReport()
    st = rpc.usageStats()
  } catch (e) {
    threw = e
  }
  check('缺表时不抛', threw === null, String(threw))
  check('缺表时 usageReport 返回零值', rep?.total?.tin === 0 && rep?.byAgent?.length === 0, JSON.stringify(rep?.total))
  check('缺表时 usageStats 仍返回结构', !!st?.today && st.hasData === false, JSON.stringify(st?.today))
}

// ── 3) 没有数据库（服务还没就绪）──
{
  const rpc = createUsageRpc({ db: null, ensureUsageSchema: () => {} })
  check('db=null 时 usageReport 返回 null', rpc.usageReport() === null)
  const st = rpc.usageStats()
  check('db=null 时 usageStats 返回零值结构', st?.today?.total === 0 && st.hasData === false, JSON.stringify(st?.today))
}

// ── 4) ensureUsageSchema 必须被调用（补列逻辑的前提）──
{
  let called = 0
  const rpc = createUsageRpc({ db: fakeDb(), ensureUsageSchema: () => { called += 1 } })
  rpc.usageStats()
  check('usageStats 先补表补列', called === 1, String(called))
}

console.log(`\n${failures === 0 ? '用量 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
