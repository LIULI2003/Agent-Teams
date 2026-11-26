/**
 * 用量统计 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 * 两个只读查询：按天/按成员的 token 用量。没有副作用，也不需要编排层，
 * 唯一依赖是数据库句柄和"补 token_usage 表/列"的幂等函数。
 *
 * 为什么单独成模块：handlers 那个对象有 3,400 多行，一个 RPC 出错要在一屏 3,000 行里找。
 */
type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

export interface UsageRpcDeps {
  db: Db | null
  /** 幂等补表补列（token_usage 可能缺 thinking 列） */
  ensureUsageSchema: () => void
}

export function createUsageRpc(deps: UsageRpcDeps) {
  const { db, ensureUsageSchema } = deps

  return {
    usageStats: () => {
      const dayStr = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      // 先补表补列：老库没有 thinking 列时，下面 SUM(thinking) 会直接抛错，
      // 抛错 → 整个 /cmd 失败 → 前端拿到空数组 → 看板看着像"没花过钱"。
      ensureUsageSchema()
      // 列可能仍然补不上（只读库/被锁），那就退回不带 thinking 的旧查询。
      const hasThinking = (() => {
        try {
          const cols = db
            ? (db.prepare('PRAGMA table_info(token_usage)').all() as Array<{ name?: string }>).map((r) =>
                String(r.name ?? ''),
              )
            : []
          return cols.includes('thinking')
        } catch {
          return false
        }
      })()
      const sumDay = (d: string) => {
        if (!db) return { tin: 0, tout: 0, req: 0, think: 0 }
        try {
          const row = db
            .prepare(
              hasThinking
                ? 'SELECT COALESCE(SUM(tin),0) AS tin, COALESCE(SUM(tout),0) AS tout, COALESCE(SUM(req),0) AS req, COALESCE(SUM(thinking),0) AS think FROM token_usage WHERE day = ?1'
                : 'SELECT COALESCE(SUM(tin),0) AS tin, COALESCE(SUM(tout),0) AS tout, COALESCE(SUM(req),0) AS req, 0 AS think FROM token_usage WHERE day = ?1',
            )
            .get(d) as { tin?: number; tout?: number; req?: number; think?: number } | undefined
          return {
            tin: Number(row?.tin ?? 0),
            tout: Number(row?.tout ?? 0),
            req: Number(row?.req ?? 0),
            think: Number(row?.think ?? 0),
          }
        } catch {
          return { tin: 0, tout: 0, req: 0, think: 0 }
        }
      }
      const now = new Date()
      const today = dayStr(now)
      const t = sumDay(today)
      const y = sumDay(dayStr(new Date(now.getTime() - 86400000)))
      const total = t.tin + t.tout
      const ytotal = y.tin + y.tout
      const delta = ytotal > 0 ? ((total - ytotal) / ytotal) * 100 : 0
  
      let agents: Array<{ name: string; tokens: number; share: number; thinking: number }> = []
      if (db) {
        try {
          const rows = db
            .prepare(
              hasThinking
                ? 'SELECT agent AS agent, SUM(tin + tout) AS t, COALESCE(SUM(thinking),0) AS th FROM token_usage WHERE day = ?1 GROUP BY agent ORDER BY t DESC'
                : 'SELECT agent AS agent, SUM(tin + tout) AS t, 0 AS th FROM token_usage WHERE day = ?1 GROUP BY agent ORDER BY t DESC',
            )
            .all(today) as Array<{ agent?: string; t?: number; th?: number }>
          agents = rows.map((r) => {
            const tokens = Number(r.t ?? 0)
            const share = total > 0 ? (tokens / total) * 100 : 0
            return {
              name: String(r.agent ?? ''),
              tokens,
              share: Math.round(share * 10) / 10,
              thinking: Number(r.th ?? 0),
            }
          })
        } catch {
          agents = []
        }
      }
  
      const p2 = (n: number) => String(n).padStart(2, '0')
      return {
        today: { total, input: t.tin, output: t.tout, requests: t.req, thinking: t.think },
        yesterday: { total: ytotal },
        deltaPct: Math.round(delta * 10) / 10,
        agents,
        updated: `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
        hasData: total > 0 || ytotal > 0,
        // 上游多数没回 usage，这里的数字按字符估算（≈4 字符/token）
        estimated: true,
        // 思维链 token 单列：推理模型的思考按输出计费，
        // 这一项能直接告诉用户"钱到底花在思考上还是正文上"。
        thinkingTotal: t.think,
      }
    },

    usageReport: () => {
      if (!db) return null
      const day = (d: Date) => d.toISOString().slice(0, 10)
      const today = day(new Date())
      const weekAgo = day(new Date(Date.now() - 6 * 86400000))
      const agg = (rows: Array<{ tin?: number; tout?: number; req?: number }>) => {
        let tin = 0
        let tout = 0
        let req = 0
        for (const r of rows) {
          tin += Number(r.tin ?? 0)
          tout += Number(r.tout ?? 0)
          req += Number(r.req ?? 0)
        }
        return { tin, tout, req }
      }
      let all: Array<{ agent: string; day: string; tin: number; tout: number; req: number }> = []
      try {
        all = db
          .prepare('SELECT agent, day, COALESCE(tin,0) AS tin, COALESCE(tout,0) AS tout, COALESCE(req,0) AS req FROM token_usage')
          .all() as Array<{ agent: string; day: string; tin: number; tout: number; req: number }>
      } catch {
        return { today: { tin: 0, tout: 0, req: 0 }, week: { tin: 0, tout: 0, req: 0 }, total: { tin: 0, tout: 0, req: 0 }, byAgent: [] }
      }
      const byAgent = new Map<string, { agent: string; tin: number; tout: number; req: number }>()
      for (const r of all) {
        const cur = byAgent.get(r.agent) ?? { agent: r.agent, tin: 0, tout: 0, req: 0 }
        cur.tin += Number(r.tin ?? 0)
        cur.tout += Number(r.tout ?? 0)
        cur.req += Number(r.req ?? 0)
        byAgent.set(r.agent, cur)
      }
      return {
        today: agg(all.filter((r) => r.day === today)),
        week: agg(all.filter((r) => r.day >= weekAgo)),
        total: agg(all),
        byAgent: [...byAgent.values()].sort((a, b) => b.tin - a.tin),
      }
    },
  }
}
