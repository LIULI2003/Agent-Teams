/**
 * 小修直达的 owner 路由（2026-11-26）
 *
 * 目标：用户贴一条报错时，别让负责人先规划再派活 ——
 *   ① 从堆栈/报错里抽出文件（`VendorMapper.java:46`、`backend/src/...`）；
 *   ② 用最近工单的交付物建立「文件 → owner」索引；
 *   ③ 命中不了就按文件类型猜角色（后端/前端/测试），最后才回退负责人。
 *
 * 这里保持纯函数：不读库、不调用模型，方便单测。
 */

export interface RouteMember {
  name: string
  role?: string
  id?: string
}

export interface RouteTicket {
  assignee?: string
  files?: string[]
  title?: string
  kind?: string
  updatedAt?: string
}

export interface FastFixRoute {
  /** 最终执行人 */
  owner: string
  /** exact-ticket | role | history | fallback-host */
  reason: 'exact-ticket' | 'role' | 'history' | 'fallback-host'
  /** 从报错里抽到的文件（已归一化） */
  files: string[]
  /** 文件对应的角色提示，可能为空 */
  roleHint: string
}

const CODE_EXT =
  '(?:java|kt|kts|ts|tsx|js|jsx|vue|py|go|rs|cs|sql|xml|json|css|scss|html|md)'

/** 统一成小写、正斜杠、去掉前导 ./ 的路径 */
export function normalizeFilePath(raw: string): string {
  let p = String(raw ?? '').trim()
  if (!p) return ''
  p = p.replace(/^file:\/+/i, '')
  p = p.replace(/^["'`]+|["'`]+$/g, '')
  p = p.replace(/[),;]+$/g, '')
  p = p.replace(/\\/g, '/')
  p = p.replace(/\/+/g, '/')
  p = p.replace(/^\.\//, '')
  return p.toLowerCase()
}

/**
 * 从报错文本里抽文件路径。
 * 覆盖三种常见形态：
 *   at com.x.VendorMapper.insert(VendorMapper.java:46)
 *   backend/src/main/java/com/x/VendorMapper.java:46
 *   C:\proj\src\main\java\VendorMapper.java
 */
export function extractErrorFiles(text: string): string[] {
  const src = String(text ?? '')
  const out: string[] = []
  const add = (raw: string) => {
    const p = normalizeFilePath(raw)
    if (!p || p.includes('://')) return
    if (!new RegExp(`\\.${CODE_EXT}$`).test(p)) return
    if (!out.includes(p)) out.push(p)
  }

  // Java/Kotlin 堆栈帧：at ...(File.java:46)
  for (const m of src.matchAll(/\bat\s+[\w.$]+\(([^():\s]+\.(?:java|kt|kts))(?::\d+)?\)/g)) {
    add(m[1])
  }
  // 带目录的路径（Windows / Unix / 相对路径）
  const pathRe = new RegExp(
    `(?:[A-Za-z]:[\\\\/]|(?:[\\.]{0,2}[\\\\/]))?(?:[\\w@()-]+[\\\\/])+[\\w .@()-]+\\.${CODE_EXT}\\b`,
    'g',
  )
  for (const m of src.matchAll(pathRe)) add(m[0])
  // 只有文件名（如 VendorMapper.java:46）：只在堆栈帧没抽到时兜底
  if (!out.length) {
    const bare = new RegExp(`\\b([\\w.-]+\\.${CODE_EXT})(?::\\d+)?`, 'g')
    for (const m of src.matchAll(bare)) add(m[1])
  }
  return out.slice(0, 8)
}

/** 文件 → 角色提示（后端 / 前端 / 测试），猜不出返回空串 */
export function roleForFile(raw: string): string {
  const p = normalizeFilePath(raw)
  if (!p) return ''
  if (/\.(spec|test|e2e)\./.test(p) || /(^|\/)(test|tests|__tests__|e2e)\//.test(p)) return '测试'
  if (
    /\.(vue|tsx|jsx|css|scss|html)$/.test(p) ||
    /(^|\/)(frontend|web|ui|client|components|pages|views|hooks)\//.test(p)
  ) {
    return '前端'
  }
  if (
    /\.(java|kt|kts|sql|xml)$/.test(p) ||
    /(^|\/)(backend|server|api|routes|controllers|services|dao|repository)\//.test(p)
  ) {
    return '后端'
  }
  return ''
}

/** 文本里的技术关键词 → 角色提示（没有文件时用） */
export function roleForText(text: string): string {
  const t = String(text ?? '').toLowerCase()
  if (/\b(jest|vitest|playwright|cypress)\b|测试|回归/.test(t)) return '测试'
  if (/\b(vue|element-plus|vite|css|scss)\b/.test(t) || /页面|组件/.test(t)) return '前端'
  if (/\b(java|spring|springboot|mybatis|mapper|sql|database|entity|dao|repository|jdbc|hibernate|jpa|getkey|created_at|updated_at)\b/.test(t)) return '后端'
  return ''
}

/**
 * 把"一次贴多个错误"拆成多条 issue（2026-11-26）
 *
 * 只在**明显是多个问题**时才拆：
 *   · 显式分隔线 `---` / `***`；
 *   · 或 1. / 2. / 错误1 / Issue 2 这种编号块，且每块都带报错线索。
 * 单条堆栈里的空行不会被误拆。
 */
export function splitErrorIssues(text: string): string[] {
  const raw = String(text ?? '').trim()
  if (!raw) return []
  const hasCue = (s: string) =>
    /\b(?:exception|error|failed|failure|bug)\b|报错|错误|异常|失败|崩溃|不通过|堆栈|stack\s*trace/i.test(s) ||
    /\bat\s+[\w.$]+\([^()]+\)/.test(s)

  let parts = raw.split(/\n\s*(?:-{3,}|\*{3,})\s*\n/)
  if (parts.length < 2) {
    const lines = raw.split(/\r?\n/)
    const starts: number[] = []
    for (let i = 0; i < lines.length; i += 1) {
      if (/^\s*(?:\d+[.)、]\s*|错误\s*\d+\s*[：:]|issue\s*\d+\s*[：:])/i.test(lines[i])) starts.push(i)
    }
    if (starts.length >= 2) {
      parts = starts.map((start, i) => lines.slice(start, starts[i + 1] ?? lines.length).join('\n'))
    }
  }
  if (parts.length < 2) return [raw]
  const out = parts.map((p) => p.trim()).filter((p) => p.length >= 8)
  // 编号块里可能混着"复现步骤"之类，不像报错的块不单独成单
  const issues = out.filter(hasCue)
  return issues.length >= 2 ? issues.slice(0, 6) : [raw]
}

/**
 * 从用户话里抽一条**确定性的验收命令**（2026-11-26）
 *
 * 只接受测试/构建类命令，且拒绝 `; && | > < ` $()` 等 shell 组合符 ——
 * 这条命令会真的在 workspace 里执行，不能让自然语言里的任意文本变成 shell。
 */
export function extractVerifyCommand(text: string): string {
  const lines = String(text ?? '').split(/\r?\n/)
  for (const raw of lines) {
    let line = raw.trim().replace(/^[$>]\s*/, '').replace(/^`+|`+$/g, '').trim()
    line = line.replace(/^(?:验证|执行|运行|跑|验收命令)\s*[：:]\s*/, '').trim()
    if (!line || /[;&|<>`]|\$\(/.test(line)) continue
    if (
      /^(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|build|lint|typecheck)\b/.test(line) ||
      /^mvn\s+(?:-[A-Za-z0-9=._-]+\s+)*(?:test|verify|package)\b/.test(line) ||
      /^gradlew?\s+(?:test|build|check)\b/.test(line) ||
      /^(?:python(?:3)?\s+-m\s+)?pytest\b/.test(line) ||
      /^go test\b/.test(line) ||
      /^cargo test\b/.test(line) ||
      /^dotnet test\b/.test(line) ||
      /^npx\s+(?:jest|vitest|playwright)\b/.test(line)
    ) {
      return line.slice(0, 300)
    }
  }
  return ''
}

function ticketTime(t: RouteTicket): number {
  const n = Date.parse(String(t.updatedAt ?? ''))
  return Number.isFinite(n) ? n : 0
}

/**
 * 0 = 不匹配，1 = 只匹配到裸文件名，2 = 路径后缀匹配，3 = 完整路径一致。
 *
 * 裸文件名只能作为弱证据：React/Vue/Node 项目里同名 index.ts 很常见，
 * 不能因为都叫 index.ts 就把问题派给别人。
 */
function sameFileScore(a: string, b: string): number {
  const x = normalizeFilePath(a)
  const y = normalizeFilePath(b)
  if (!x || !y) return 0
  if (x === y) return 3
  const xHasDir = x.includes('/')
  const yHasDir = y.includes('/')
  if (xHasDir && yHasDir && (x.endsWith('/' + y) || y.endsWith('/' + x))) return 2
  const bx = x.split('/').pop() ?? x
  const by = y.split('/').pop() ?? y
  return bx === by ? 1 : 0
}

function roleMatches(memberRole: string, hint: string): boolean {
  const r = String(memberRole ?? '').toLowerCase()
  if (!r) return false
  const words =
    hint === '后端'
      ? ['后端', 'backend', '服务端', 'java', 'spring']
      : hint === '前端'
        ? ['前端', 'frontend', 'vue', 'web', 'ui']
        : hint === '测试'
          ? ['测试', 'test', 'qa']
          : []
  return words.some((w) => r.includes(w))
}

/** 从历史工单标题/交付物里认角色，替代"让用户手工标角色" */
function roleWords(hint: string): string[] {
  return hint === '后端'
    ? ['后端', 'backend', 'java', 'spring', 'api', '接口', '数据库', 'sql', 'mapper', 'controller', 'service', 'mybatis']
    : hint === '前端'
      ? ['前端', 'frontend', 'vue', 'react', '页面', '组件', 'css', 'ui']
      : hint === '测试'
        ? ['测试', 'test', 'spec', 'playwright', 'jest', '回归', 'qa']
        : []
}

/**
 * 选小修执行人。
 * 优先级：最近工单里改过这个文件的非负责人 → 角色匹配的非负责人 → 工单 owner 是负责人时也认 → 负责人。
 */
export function chooseFastFixOwner(input: {
  text: string
  host: string
  members: RouteMember[]
  tickets?: RouteTicket[]
}): FastFixRoute {
  const host = String(input.host ?? '')
  const members = (input.members ?? []).filter((m) => String(m.name ?? '').trim())
  const files = extractErrorFiles(input.text)
  const roleHint = roleForFile(files[0] ?? '') || roleForText(input.text)

  const tickets = [...(input.tickets ?? [])].sort((a, b) => ticketTime(b) - ticketTime(a))
  const matched = new Map<string, { score: number; time: number }>()
  for (const t of tickets) {
    const assignee = String(t.assignee ?? '').trim()
    if (!assignee) continue
    if (!members.some((m) => m.name === assignee)) continue
    const score = Math.max(
      0,
      ...files.flatMap((f) => (t.files ?? []).map((tf) => sameFileScore(f, tf))),
    )
    if (!score) continue
    const prev = matched.get(assignee)
    const at = ticketTime(t)
    matched.set(assignee, {
      score: Math.max(score, prev?.score ?? 0),
      time: Math.max(at, prev?.time ?? 0),
    })
  }
  const ranked = [...matched.entries()]
    .map(([owner, hit]) => ({ owner, ...hit }))
    .sort((a, b) => b.score - a.score || b.time - a.time)
  const top = ranked[0]
  const second = ranked[1]
  if (top && (top.score >= 2 || !second || second.score < top.score)) {
    if (top.owner !== host) {
      return { owner: top.owner, reason: 'exact-ticket', files, roleHint }
    }
  }

  if (roleHint) {
    const cand = members.find((m) => m.name !== host && roleMatches(String(m.role ?? ''), roleHint))
    if (cand) return { owner: cand.name, reason: 'role', files, roleHint }
    // 没有角色标签：看最近工单标题/交付物，谁实际干过这类活。
    // 这样角色由"干过什么"决定，不需要用户先手工标一遍。
    const words = roleWords(roleHint)
    const scored = members
      .filter((m) => m.name !== host)
      .map((m) => {
        let score = 0
        for (const t of tickets) {
          if (String(t.assignee ?? '') !== m.name) continue
          const text = `${String(t.title ?? '')} ${(t.files ?? []).join(' ')}`.toLowerCase()
          for (const w of words) if (text.includes(w)) score += 1
        }
        return { name: m.name, score }
      })
      .sort((a, b) => b.score - a.score)
    if (scored[0]?.score > 0) {
      return { owner: scored[0].name, reason: 'history', files, roleHint }
    }
  }

  if (top?.owner === host) return { owner: host, reason: 'exact-ticket', files, roleHint }
  return { owner: host, reason: 'fallback-host', files, roleHint }
}
