/**
 * 构建/测试失败的「定位到人」（2026-11-21）
 *
 * 背景：产物现在直接写工作区，收口时构建挂了 —— 以前只会说"验证未通过"，
 * 用户看不出是哪个人、哪个文件的问题，成员也不知道自己该改什么。
 *
 * 这个模块只做一件事：从构建/测试的输出里**抠出出错的文件**，再按任务的
 * deliverable 把文件归到人头上，产出「谁 · 哪些文件 · 什么错」的清单，
 * 交给 server 去开缺陷工单、在聊天里点名。
 *
 * 纯函数，不碰磁盘/数据库，方便单测。
 */

export interface BuildError {
  /** 相对工作区的路径（统一 / 分隔） */
  file: string
  line: number
  /** 原始错误行（截断） */
  message: string
}

export interface TaskLike {
  id: string
  owner: string
  deliverable: string[]
}

export interface BlameHit extends BuildError {
  taskId: string
  owner: string
}

export interface BlameGroup {
  owner: string
  taskId: string
  /** 这个人名下出错的文件（去重，最多 8 个） */
  files: string[]
  /** 错误样例（最多 3 条） */
  samples: string[]
  /** 错误总数 */
  count: number
}

const EXTS = 'ts|tsx|js|jsx|mjs|cjs|vue|svelte|java|kt|go|rs|py|cs|php|rb|scss|less|css|json'

/** 一行里能认出"某文件第几行"的常见格式 */
const PATTERNS: RegExp[] = [
  // tsc: src/App.tsx(12,5): error TS2304: Cannot find name 'x'.
  new RegExp(`^(?<file>[^\\s()]+\\.(?:${EXTS}))\\((?<line>\\d+),\\d+\\):\\s*(?<msg>.*)$`, 'i'),
  // vite / esbuild: src/App.tsx:12:5 - error TS2304
  new RegExp(`^(?<file>[^\\s:]+\\.(?:${EXTS})):(?<line>\\d+):\\d+\\s*[-–:]?\\s*(?<msg>.*)$`, 'i'),
  // maven: [ERROR] /D:/Agent Project/backend/src/main/java/Foo.java:[12,5] cannot find symbol
  //   路径里可能有空格（"Agent Project"）和盘符冒号，所以这里不能用 [^\s:]
  new RegExp(`^\\[ERROR\\]\\s+(?<file>.+?\\.(?:${EXTS})):\\[(?<line>\\d+),\\d+\\]\\s*(?<msg>.*)$`, 'i'),
  // javac / gradle: Foo.java:12: error: cannot find symbol
  new RegExp(`^(?<file>[^\\s:]+\\.(?:${EXTS})):(?<line>\\d+):\\s*(?<msg>.*)$`, 'i'),
  // webpack: ERROR in ./src/x.js 12:5
  new RegExp(
    `^(?:ERROR in|error in)\\s+(?<file>.+?\\.(?:${EXTS}))(?:\\s+(?<line>\\d+):\\d+)?\\s*[-:]?\\s*(?<msg>.*)$`,
    'i',
  ),
]

/** 这些行不算"错误"（常见的前缀/汇总），避免把噪音当问题 */
const NOISE = /^(?:npm (?:ERR|WARN)|yarn|pnpm|\[INFO\]|---|=== |>\s|vite v|ready in|localhost:|Found \d+ errors?)/i

/**
 * 从构建/测试输出里提取"文件:行号 + 错误信息"。
 * 同一文件同一行只留一条。最多 200 条，防止大日志把内存吃满。
 */
export function parseBuildErrors(text: string): BuildError[] {
  const out: BuildError[] = []
  const seen = new Set<string>()
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/\u001b\[[0-9;]*m/g, '').trimEnd()
    if (!line || line.length > 2000) continue
    if (NOISE.test(line.trim())) continue
    for (const re of PATTERNS) {
      const m = re.exec(line.trim())
      if (!m || !m.groups?.file) continue
      const file = m.groups.file.replace(/\\/g, '/')
      const lineNo = Number(m.groups.line || 0) || 0
      const key = `${file.toLowerCase()}:${lineNo}`
      if (seen.has(key)) break
      seen.add(key)
      out.push({
        file,
        line: lineNo,
        message: String(m.groups.msg || '').replace(/\s+/g, ' ').trim().slice(0, 300),
      })
      break
    }
    if (out.length >= 200) break
  }
  return out
}

/** 去掉盘符/绝对前缀，转成工作区相对路径（统一小写比较用另一份） */
export function toWorkspaceRelative(file: string, workspace: string): string {
  let f = file.replace(/\\/g, '/').trim()
  // maven 常输出 "/D:/proj/..." 这种"带前导斜杠的盘符路径"
  f = f.replace(/^\/([A-Za-z]:)/, '$1')
  const ws = String(workspace || '').replace(/\\/g, '/').replace(/\/+$/, '')
  if (ws && f.toLowerCase().startsWith(ws.toLowerCase() + '/')) f = f.slice(ws.length + 1)
  f = f.replace(/^\.?\//, '')
  // 去掉可能残留的盘符
  f = f.replace(/^[A-Za-z]:\//, '')
  return f
}

/** 一个出错文件属于哪个任务：精确 → 后缀 → 同目录（取最长前缀，减少误判） */
export function ownerOfFile(
  relFile: string,
  tasks: TaskLike[],
  _workspace = '',
): { taskId: string; owner: string } {
  const f = relFile.toLowerCase()
  const norm = (p: string) => toWorkspaceRelative(p, '').toLowerCase()
  // ① 精确命中
  for (const t of tasks) {
    for (const d of t.deliverable || []) {
      if (norm(d) === f) return { taskId: t.id, owner: t.owner }
    }
  }
  // ② 后缀命中（构建输出常只给相对路径，deliverable 可能带前缀目录）
  for (const t of tasks) {
    for (const d of t.deliverable || []) {
      const dn = norm(d)
      if (!dn) continue
      if (f.endsWith('/' + dn) || dn.endsWith('/' + f)) return { taskId: t.id, owner: t.owner }
    }
  }
  // ③ 同目录兜底：出错文件在某人交付物的目录下（例如他只写了 App.tsx，
  //    但同目录的 Card.tsx 报错 —— 那也是他的活）。取最长的目录前缀，避免跨目录误判。
  let best: { taskId: string; owner: string; len: number } | null = null
  for (const t of tasks) {
    for (const d of t.deliverable || []) {
      const dn = norm(d)
      const slash = dn.lastIndexOf('/')
      if (slash <= 0) continue
      const dirPrefix = dn.slice(0, slash + 1)
      if (!f.startsWith(dirPrefix)) continue
      if (!best || dirPrefix.length > best.len) {
        best = { taskId: t.id, owner: t.owner, len: dirPrefix.length }
      }
    }
  }
  if (best) return { taskId: best.taskId, owner: best.owner }
  // ④ 目录名兜底：构建常在子项目目录里跑（frontend/），输出只有 "src/App.tsx"，
  //    而 deliverable 写的是 "frontend/src/App.tsx"。用"交付物目录的最后一段"再匹配一次。
  let best2: { taskId: string; owner: string; len: number } | null = null
  for (const t of tasks) {
    for (const d of t.deliverable || []) {
      const dn = norm(d)
      const slash = dn.lastIndexOf('/')
      if (slash <= 0) continue
      const dirName = dn.slice(0, slash).split('/').filter(Boolean).pop() || ''
      if (!dirName) continue
      const prefix = dirName.toLowerCase() + '/'
      if (!f.startsWith(prefix)) continue
      if (!best2 || dirName.length > best2.len) {
        best2 = { taskId: t.id, owner: t.owner, len: dirName.length }
      }
    }
  }
  if (best2) return { taskId: best2.taskId, owner: best2.owner }
  return { taskId: '', owner: '' }
}

/** 把解析出来的错误按人分组 */
export function blameErrors(
  text: string,
  tasks: TaskLike[],
  workspace = '',
): { hits: BlameHit[]; groups: BlameGroup[]; unattributed: number } {
  const errors = parseBuildErrors(text)
  const hits: BlameHit[] = errors.map((e) => {
    const rel = toWorkspaceRelative(e.file, workspace)
    const own = ownerOfFile(rel, tasks, workspace)
    return { ...e, file: rel, taskId: own.taskId, owner: own.owner }
  })
  const byOwner = new Map<string, BlameGroup>()
  let unattributed = 0
  for (const h of hits) {
    if (!h.owner) {
      unattributed += 1
      continue
    }
    const key = h.owner + '\u0000' + h.taskId
    let g = byOwner.get(key)
    if (!g) {
      g = { owner: h.owner, taskId: h.taskId, files: [], samples: [], count: 0 }
      byOwner.set(key, g)
    }
    g.count += 1
    if (!g.files.includes(h.file) && g.files.length < 8) g.files.push(h.file)
    if (g.samples.length < 3) g.samples.push(`${h.file}:${h.line} ${h.message}`.trim())
  }
  const groups = [...byOwner.values()].sort((a, b) => b.count - a.count)
  return { hits, groups, unattributed }
}

/** 给聊天/工单用的一段人话 */
export function formatBlame(groups: BlameGroup[], unattributed: number): string {
  if (!groups.length && !unattributed) return ''
  const lines: string[] = []
  for (const g of groups) {
    lines.push(`· ${g.owner}（${g.taskId || '任务未知'}）：${g.files.slice(0, 3).join('、')}${g.files.length > 3 ? ` 等 ${g.files.length} 个文件` : ''}`)
    for (const s of g.samples.slice(0, 2)) lines.push(`    ${s}`)
  }
  if (unattributed) lines.push(`· 另有 ${unattributed} 处错误没有对应到具体任务（可能是公共文件或契约问题，由负责人判断）`)
  return lines.join('\n')
}
