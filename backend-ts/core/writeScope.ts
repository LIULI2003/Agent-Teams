/**
 * 任务写范围（write scope）——防止两个任务同时改同一个文件（2026-11-27，照 CrewVela 的
 * `workspace_mode` / 串行写思路）
 *
 * 背景：调度器按 DAG 并发，但 DAG 只表达"先后"，不表达"两个任务会不会写到同一份文件"。
 * 前端任务和后端任务同时改 `vite.config.ts`、两个任务都改 `package.json`，后收工的那份
 * 会把先收工的覆盖掉（或者留下半合并状态）。CrewVela 的做法是给任务声明
 * `read_only / worktree / shared_write`，shared_write 与非 git 的 worktree 串行写。
 *
 * 我们这里做更细的一层：用计划里的「产出文件」当写范围，**只有范围重叠才排队**。
 * 没有声明产出物的任务不参与（否则整轮退化成串行，违背并发的意义）。
 *
 * 比较规则（Windows 友好）：
 *   · 反斜杠统一成 `/`，去掉开头的 `./`、`/`，忽略大小写；
 *   · 完全相同 → 冲突；
 *   · 一个是另一个的目录前缀（`a/b` vs `a/b/c`）→ 冲突；
 *   · 通配符（`*` / `?`）按"最长字面前缀"比较：`src/*` 与 `src/a.ts` 冲突。
 */

function normalize(p: string): string {
  return String(p ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

/** 通配符之前的字面前缀（`src/*.ts` → `src/`；没有通配符 → 原样） */
function literalPrefix(p: string): string {
  const i = p.search(/[*?]/)
  return i < 0 ? p : p.slice(0, i)
}

/** 两个路径是否有"同一个文件或目录包含"关系 */
function pathConflict(a: string, b: string): boolean {
  const x = literalPrefix(a)
  const y = literalPrefix(b)
  if (!x || !y) return false
  if (x === y) return true
  // 通配符把路径截成目录前缀（`src/`）：另一侧只要落在里面就算冲突
  if (x.endsWith('/') && y.startsWith(x)) return true
  if (y.endsWith('/') && x.startsWith(y)) return true
  // 文件 vs 目录：`a/b` 与 `a/b/c` 冲突（一个在另一个里面）
  return x.startsWith(`${y}/`) || y.startsWith(`${x}/`)
}

/**
 * 两组写范围是否有冲突。
 *
 * 任一组为空 → 不冲突（没有声明写范围 = 不参与排队，保持旧并发行为）。
 */
export function scopesOverlap(a: string[], b: string[]): boolean {
  const left = (a ?? []).map(normalize).filter(Boolean)
  const right = (b ?? []).map(normalize).filter(Boolean)
  if (!left.length || !right.length) return false
  for (const x of left) {
    for (const y of right) {
      if (pathConflict(x, y)) return true
    }
  }
  return false
}
