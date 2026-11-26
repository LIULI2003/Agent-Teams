/**
 * 斜杠命令 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 *   slashSuggest  输入 `/` 时的补全（命令 + 说明 + 参数，按编辑距离排序）
 *   slashRun      执行一条斜杠命令（/model、/help 之类；部分命令直接改 settings）
 *
 * 命令清单来自磁盘上的 `SLASH.md` 一类文档（readSlashSpecs），所以这层不写死任何命令名。
 */
type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
}

export interface SlashRpcDeps {
  db: Db | null
  convDb: (gid: string) => Db | null | undefined
  currentGroupId: (body: Row) => string
  /** 预设模型清单（/model 用） */
  PRESET_MODELS: readonly string[]
  /** 当前被 /model 指定的模型（模块级可变状态，必须走 getter/setter） */
  getModelOverride: () => string | null
  setModelOverride: (value: string | null) => void
  /** 权限档位 */
  resolvedPerm: (gid: string) => string
  /** 读一个命令的详细说明（/help <cmd>） */
  readSlashHelp: () => string
  /** 读全部命令定义（名称/说明/参数） */
  readSlashSpecs: () => Array<Record<string, unknown>>
  /** 编辑距离（补全排序） */
  levenshtein: (a: string, b: string) => number
  /** 读 settings 的一项（原始值） */
  /** 跑一条 SQL 并返回首行首列（字符串形式） */
  scalar: (sql: string) => string
  /** 写 settings */
  setSetting: (key: string, value: string) => void
}

export function createSlashRpc(deps: SlashRpcDeps) {
  const {
    db,
    convDb,
    currentGroupId,
    PRESET_MODELS,
    getModelOverride: _getModelOverride,
    setModelOverride,
    resolvedPerm,
    readSlashHelp,
    readSlashSpecs,
    levenshtein,
    scalar,
    setSetting,
  } = deps

  return {
    slashRun: (body) => {
      if (!db) throw new Error('数据库不可用')
      const full = String(body.command ?? '').trim()
      const parts = full.replace(/^\/+/, '').split(/\s+/).filter(Boolean)
      const name = parts[0] ?? ''
      const arg = parts[1] ?? ''
      const gid = currentGroupId(body)
  
      switch (name) {
        case 'help':
          return { ok: true, kind: 'text', text: readSlashHelp() }
        case 'status': {
          const g = db
            .prepare(
              "SELECT COALESCE(name,'') AS name, COALESCE(kind,'') AS kind, COALESCE(workspace_path,'') AS ws FROM groups WHERE id = ?1",
            )
            .get(gid) as { name?: string; kind?: string; ws?: string } | undefined
          const msgs = (
            db.prepare('SELECT COUNT(*) AS n FROM messages WHERE group_id = ?1').get(gid) as { n?: number } | undefined
          )?.n
          const agentsCount = Number(scalar('SELECT COUNT(*) FROM agents'))
          const gw = g?.ws ?? ''
          return {
            ok: true,
            kind: 'text',
            text: `会话：${g?.name ?? ''}（${g?.kind ?? ''}）\n工作区：${gw === '' ? '(未绑定)' : gw}\n消息：${Number(msgs ?? 0)} 条\n引擎：内联\n模型数：${agentsCount}`,
          }
        }
        case 'cost': {
          const tokens = scalar(
            'SELECT COALESCE(SUM(COALESCE(prompt_tokens,0) + COALESCE(completion_tokens,0)),0) FROM messages',
          )
          return { ok: true, kind: 'text', text: `累计 token：${Number(tokens)}` }
        }
        case 'model': {
          if (arg === '') {
            const out: string[] = []
            if (db) {
              const rows = db.prepare("SELECT DISTINCT COALESCE(model, '') AS m FROM agents").all() as Array<{
                m: string
              }>
              for (const row of rows) {
                const m = (row.m ?? '').trim()
                if (m && !out.includes(m)) out.push(m)
              }
            }
            for (const p of PRESET_MODELS) if (!out.includes(p)) out.push(p)
            return { ok: true, kind: 'list', items: out }
          }
          setModelOverride(arg)
          return { ok: true, kind: 'text', text: `已切换模型：${arg}` }
        }
        case 'permissions': {
          const permKey = `perm.${gid}`
          if (arg === '') {
            // Rust 用 Value 的 Display 格式化，字符串会带引号，这里照抄（parity 优先）
            return {
              ok: true,
              kind: 'text',
              text: `当前权限："${resolvedPerm(gid)}"`,
            }
          }
          if (['read-only', 'workspace-write', 'danger-full-access'].includes(arg)) {
            setSetting(permKey, arg)
          }
          return { ok: true, kind: 'text', text: `权限已设为："${resolvedPerm(gid)}"` }
        }
        case 'clear': {
          const src = convDb(gid) ?? db
          let n = 0
          try {
            n = Number(src.prepare('DELETE FROM messages WHERE group_id = ?1').run(gid).changes ?? 0)
          } catch {
            n = 0
          }
          if (src !== db) {
            try {
              db.prepare('DELETE FROM messages WHERE group_id = ?1').run(gid)
            } catch {
              /* 与 Rust 一致：附带清理失败不影响结果 */
            }
          }
          return { ok: true, kind: 'text', text: `已清空当前会话的 ${n} 条消息` }
        }
        default:
          return {
            ok: false,
            kind: 'unsupported',
            text: `/${name} 需要终端上下文（session / 权限 / 仓库操作），当前面板暂不支持执行；\n可用的有：/help /status /cost /model /permissions /clear`,
          }
      }
    },

    slashSuggest: (body) => {
      const query = String(body.prefix ?? '').trim().replace(/^\/+/, '').toLowerCase()
      if (!query) return { items: [] }
      const specs = readSlashSpecs()
      type Cand = { rank: number; dist: number; len: number; name: string }
      const out: Cand[] = []
      for (const spec of specs) {
        let best: [number, number] | null = null
        for (const raw of [spec.name, ...(spec.aliases ?? [])]) {
          const cand = String(raw).toLowerCase()
          const rank =
            cand.startsWith(query) || query.startsWith(cand)
              ? 0
              : cand.includes(query) || query.includes(cand)
                ? 1
                : 2
          const dist = levenshtein(cand, query)
          if (best === null || rank < best[0] || (rank === best[0] && dist < best[1])) best = [rank, dist]
        }
        if (best && (best[0] <= 1 || best[1] <= 2)) {
          out.push({ rank: best[0], dist: best[1], len: spec.name.length, name: spec.name })
        }
      }
      // Rust 的 sort_unstable 是对元组排序：rank → distance → name.len() → name
      out.sort((a, b) =>
        a.rank !== b.rank
          ? a.rank - b.rank
          : a.dist !== b.dist
            ? a.dist - b.dist
            : a.len !== b.len
              ? a.len - b.len
              : a.name < b.name
                ? -1
                : a.name > b.name
                  ? 1
                  : 0,
      )
      return { items: out.slice(0, 12).map((c) => '/' + c.name) }
    },
  }
}
