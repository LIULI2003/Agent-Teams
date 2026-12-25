/**
 * IDE 增强 RPC（2026-12-22）
 *
 * 为什么单独成文件：server.ts 有一万五千行，往里塞文件索引 / 符号抽取 / Git 结构化操作
 * 会让那个文件继续膨胀。这一块是纯本机文件系统的读 + git 命令行的封装，
 * 不碰数据库、不碰会话状态，所以能整块搬出来并单测。
 *
 * 提供三组能力：
 *   ① 工作区索引：递归列出文件 + 抽取符号（Search Everywhere / Go to Symbol 的数据源）。
 *      索引在服务端缓存（默认 30 秒），前端只拿一份快照在本地做模糊匹配，
 *      所以打字时不用每次往返。
 *   ② Git 结构化操作：状态 / 分支 / 提交 / 单文件 diff（并排对比要拿两侧原文）。
 *   ③ Git 写操作：暂存 / 取消暂存 / 切换分支 / 提交。全部限制在工作区内。
 *
 * 安全边界（和 rpc/tool.ts 同一套规矩）：
 *   · 读操作允许绝对路径 —— 文件浏览器要能打开用户在别处选中的文件。
 *   · 写操作（stage/unstage/checkout/commit）必须在 root 之内，路径越界直接拒。
 *   · 所有 git 调用都用 spawnSync + cwd=root，不拼 shell 字符串。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve as resolvePath, sep as pathSep } from 'node:path'

type Row = Record<string, unknown>

export type IdeRpcDeps = {
  /** 当前会话的工作区绝对路径 */
  workspacePath: (body: Row) => string
  /** 拼路径并做越界保护 */
  resolvePath: (base: string, name: string) => string
  /** 审计日志 */
  auditLog: (action: string, detail: string) => void
}

/* ── 索引 ──────────────────────────────────────────────────────────────── */

/** 目录名黑名单：这些目录既大又不含用户代码，进索引只会拖慢搜索。 */
const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', 'target', 'coverage',
  '.next', '.nuxt', '.cache', '.turbo', '.parcel-cache', '.gradle', '.mvn',
  '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache',
  '.idea', '.openidea', '.vscode', '.vs', '.run', '.vite', '.tmp-dawnui',
  '.workbuddy', '.crush', '.screenshots', 'screenshots', 'Release',
  '安装包', 'bin', 'obj',
])

/** 二进制 / 超大文件不进索引：读进来只会卡住搜索。 */
const SKIP_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.svgz', '.tiff',
  '.pdf', '.zip', '.gz', '.tar', '.7z', '.rar', '.exe', '.dll', '.so', '.dylib',
  '.mp3', '.wav', '.flac', '.mp4', '.mov', '.avi', '.webm', '.mkv',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.db', '.sqlite', '.sqlite3',
  '.class', '.jar', '.wasm', '.pyc', '.pyd', '.node',
])

/** 单文件读取上限（字节）：超过这个大小不进符号索引。 */
const MAX_INDEX_FILE = 512 * 1024

/** 索引最多收录多少文件 —— 防止误指到磁盘根目录时把内存吃光。 */
const MAX_INDEX_FILES = 20000

/** 索引缓存有效期（毫秒）。 */
const INDEX_TTL = 30_000

export type IndexedFile = { path: string; name: string; dir: string; size: number }
export type IndexedSymbol = {
  name: string
  kind: string
  path: string
  line: number
  column: number
  container: string
}

type IndexCache = { root: string; at: number; files: IndexedFile[]; symbols: IndexedSymbol[] }
let indexCache: IndexCache | null = null

/** 语言判定：按扩展名决定用哪套符号规则。 */
function langOf(rel: string): string {
  const lower = rel.toLowerCase()
  const dot = lower.lastIndexOf('.')
  const ext = dot >= 0 ? lower.slice(dot + 1) : ''
  if (['ts', 'tsx', 'mts', 'cts'].includes(ext)) return 'ts'
  if (['js', 'jsx', 'mjs', 'cjs'].includes(ext)) return 'js'
  if (ext === 'py' || ext === 'pyi') return 'py'
  if (ext === 'java') return 'java'
  if (ext === 'go') return 'go'
  if (ext === 'rs') return 'rs'
  if (['c', 'h', 'cc', 'cpp', 'hpp', 'cxx'].includes(ext)) return 'cpp'
  if (['cs'].includes(ext)) return 'cs'
  if (ext === 'php') return 'php'
  if (ext === 'rb') return 'rb'
  if (ext === 'swift') return 'swift'
  if (['sh', 'bash', 'zsh'].includes(ext)) return 'sh'
  if (ext === 'kt' || ext === 'kts') return 'kt'
  if (ext === 'vue') return 'vue'
  if (ext === 'svelte') return 'svelte'
  return ''
}

/**
 * 单行符号匹配规则。
 * kind 用 LSP 的符号分类词（function / class / interface / method / type / variable / enum / struct / constant）。
 */
function matchSymbol(trimmed: string, lang: string): { name: string; kind: string } | null {
  const name = '[A-Za-z_$][\\w$]*'
  const push = (re: RegExp, kind: string) => {
    const m = re.exec(trimmed)
    // 有的规则有两个分支（各有各的捕获组），取第一个非空的
    const hit = m ? m[1] || m[2] : ''
    return hit ? { name: hit, kind } : null
  }

  if (lang === 'ts' || lang === 'js' || lang === 'vue' || lang === 'svelte') {
    return (
      push(new RegExp(`^(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s+\\*?\\s*(${name})`), 'function') ||
      push(new RegExp(`^(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+(${name})`), 'class') ||
      push(new RegExp(`^(?:export\\s+)?interface\\s+(${name})`), 'interface') ||
      push(new RegExp(`^(?:export\\s+)?(?:declare\\s+)?enum\\s+(${name})`), 'enum') ||
      push(new RegExp(`^(?:export\\s+)?type\\s+(${name})`), 'type') ||
      push(new RegExp(`^(?:export\\s+)?(?:const|let)\\s+(${name})\\s*[:=]\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>|[A-Za-z_$][\\w$]*\\s*=>)`), 'function') ||
      push(new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+(${name})`), 'variable') ||
      push(new RegExp(`^(?:public\\s+|private\\s+|protected\\s+|static\\s+|readonly\\s+|async\\s+|get\\s+|set\\s+)*(${name})\\s*\\([^)]*\\)\\s*[:{]`), 'method')
    )
  }
  if (lang === 'py') {
    return (
      push(/^(?:async\s+)?def\s+([A-Za-z_]\w*)/, 'function') ||
      push(/^class\s+([A-Za-z_]\w*)/, 'class')
    )
  }
  if (lang === 'java' || lang === 'kt' || lang === 'cs') {
    return (
      push(/^(?:[\w@]+\s+)*(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/, 'class') ||
      push(/^(?:[\w@<>,\[\].]+\s+)*([A-Za-z_]\w*)\s*\([^)]*\)\s*[{;]/, 'method')
    )
  }
  if (lang === 'go') {
    return (
      push(/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, 'function') ||
      push(/^type\s+([A-Za-z_]\w*)/, 'type') ||
      push(/^(?:var|const)\s+([A-Za-z_]\w*)/, 'variable')
    )
  }
  if (lang === 'rs') {
    return (
      push(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/, 'function') ||
      push(/^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|union|type)\s+([A-Za-z_]\w*)/, 'type') ||
      push(/^(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Za-z_]\w*)/, 'constant')
    )
  }
  if (lang === 'cpp') {
    return (
      push(/^(?:class|struct|union|namespace|enum)\s+([A-Za-z_]\w*)/, 'class') ||
      push(/^(?:[\w*&:<>,\[\]]+\s+)+([A-Za-z_]\w*)\s*\([^)]*\)\s*\{?$/, 'function')
    )
  }
  if (lang === 'php') {
    return (
      push(/^(?:abstract\s+|final\s+)?class\s+([A-Za-z_]\w*)/, 'class') ||
      push(/^(?:public\s+|private\s+|protected\s+|static\s+|abstract\s+)*function\s+([A-Za-z_]\w*)/, 'function')
    )
  }
  if (lang === 'rb') {
    return push(/^def\s+([A-Za-z_]\w*[?!=]?)/, 'function') || push(/^class\s+([A-Za-z_]\w*)/, 'class')
  }
  if (lang === 'swift') {
    return (
      push(/^(?:public\s+|private\s+|internal\s+|open\s+|static\s+)*func\s+([A-Za-z_]\w*)/, 'function') ||
      push(/^(?:public\s+|private\s+|internal\s+|open\s+|final\s+)*(?:class|struct|enum|protocol|extension)\s+([A-Za-z_]\w*)/, 'class')
    )
  }
  if (lang === 'sh') {
    return push(/^(?:function\s+([A-Za-z_]\w*)|([A-Za-z_]\w*)\s*\(\)\s*\{?$)/, 'function')
  }
  return null
}
/** 会形成「容器」的符号：它们下面的更深缩进属于它。 */
const CONTAINER_KINDS = new Set(['class', 'interface', 'enum', 'struct', 'trait'])

/** 从一份源码里抽符号（按行扫，行号天然对得上）。 */
export function extractSymbols(rel: string, text: string): IndexedSymbol[] {
  const lang = langOf(rel)
  if (!lang) return []
  const out: IndexedSymbol[] = []
  const stack: { name: string; indent: number }[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue
    const indent = line.length - line.trimStart().length
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop()
    const container = stack.length ? stack[stack.length - 1].name : ''
    const hit = matchSymbol(trimmed, lang)
    if (!hit || !hit.name) continue
    const at = line.indexOf(hit.name)
    out.push({
      name: hit.name,
      kind: hit.kind,
      path: rel,
      line: i + 1,
      column: at >= 0 ? at + 1 : 1,
      container,
    })
    if (CONTAINER_KINDS.has(hit.kind)) stack.push({ name: hit.name, indent })
  }
  return out
}

/** 递归列文件（跳过黑名单目录 / 二进制 / 超大文件）。 */
function walkFiles(root: string): IndexedFile[] {
  const out: IndexedFile[] = []
  const stack: string[] = [root]
  while (stack.length && out.length < MAX_INDEX_FILES) {
    const dir = stack.pop() as string
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (out.length >= MAX_INDEX_FILES) break
      const full = join(dir, name)
      let st: ReturnType<typeof statSync>
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        if (name.startsWith('.') && name !== '.github' && name !== '.config') continue
        stack.push(full)
        continue
      }
      if (!st.isFile()) continue
      const dot = name.lastIndexOf('.')
      const ext = dot >= 0 ? name.slice(dot).toLowerCase() : ''
      if (SKIP_EXT.has(ext)) continue
      if (st.size > MAX_INDEX_FILE) continue
      const rel = relative(root, full).split(pathSep).join('/')
      out.push({ path: rel, name, dir: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '', size: st.size })
    }
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return out
}

/** 建索引：文件列表 + 符号列表。 */
function buildIndex(root: string): IndexCache {
  const files = walkFiles(root)
  const symbols: IndexedSymbol[] = []
  for (const f of files) {
    if (!langOf(f.path)) continue
    let text = ''
    try {
      text = readFileSync(join(root, f.path), 'utf8')
    } catch {
      continue
    }
    // 二进制内容会带一堆控制字符，直接跳过
    if (text.includes('\u0000')) continue
    symbols.push(...extractSymbols(f.path, text))
  }
  return { root, at: Date.now(), files, symbols }
}

/** 取索引（带 TTL 缓存；refresh=true 强制重建）。 */
function getIndex(root: string, refresh = false): IndexCache {
  const now = Date.now();
  if (!refresh && indexCache && indexCache.root === root && now - indexCache.at < INDEX_TTL) {
    return indexCache
  }
  const built = buildIndex(root)
  indexCache = built
  return built
}

/* ── Git ───────────────────────────────────────────────────────────────── */

function git(root: string, args: string[]): { ok: boolean; out: string; err: string } {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
  if (r.error) return { ok: false, out: '', err: String(r.error.message ?? r.error) }
  if (r.status !== 0) return { ok: false, out: String(r.stdout ?? ''), err: String(r.stderr ?? '').trim() }
  return { ok: true, out: String(r.stdout ?? ''), err: '' }
}

/** 路径必须落在 root 之内（写操作的边界）。 */
function insideRoot(root: string, p: string): boolean {
  const r = resolvePath(root)
  const q = resolvePath(p)
  const prefix = r.endsWith(pathSep) ? r : r + pathSep
  return q === r || q.toLowerCase().startsWith(prefix.toLowerCase())
}

/** porcelain v1 的一行 → { x, y, path }（x=暂存区状态，y=工作区状态）。 */
function parsePorcelainLine(line: string): { x: string; y: string; path: string } | null {
  if (line.length < 4) return null
  const x = line[0]
  const y = line[1]
  const rest = line.slice(3)
  // 重命名会写成 "old -> new"，新路径才是我们要的
  const path = rest.includes(' -> ') ? rest.slice(rest.lastIndexOf(' -> ') + 4) : rest
  return { x, y, path }
}

export function createIdeRpc(deps: IdeRpcDeps) {
  /** 这次操作的工作区根：body.root 优先，否则当前会话的工作区。 */
  const rootOf = (body: Row): string => {
    const explicit = String(body.root ?? '').trim()
    if (explicit) return resolvePath(explicit)
    return deps.workspacePath(body) || process.cwd()
  }

  return {
    /**
     * 工作区索引：文件 + 符号。
     * 前端拿一次快照后在本地做模糊匹配，所以这里不做 query 过滤。
     */
    ideIndex: (body: Row) => {
      const root = rootOf(body)
      if (!existsSync(root)) return { ok: false, error: '工作区不存在' }
      const refresh = Boolean(body.refresh)
      const idx = getIndex(root, refresh)
      return {
        ok: true,
        root,
        at: idx.at,
        files: idx.files,
        symbols: idx.symbols,
      }
    },

    /** Git 状态：分支 + 暂存 / 未暂存 / 未跟踪。 */
    ideGitStatus: (body: Row) => {
      const root = rootOf(body)
      const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
      const r = git(root, ['status', '--porcelain=v1', '--untracked-files=all'])
      if (!r.ok && !r.out) return { ok: false, error: r.err || 'git 不可用' }
      const staged: { path: string; status: string }[] = []
      const unstaged: { path: string; status: string }[] = []
      const untracked: { path: string; status: string }[] = []
      for (const line of r.out.split(/\r?\n/)) {
        if (!line.trim()) continue
        const p = parsePorcelainLine(line)
        if (!p) continue
        if (p.x === '?' && p.y === '?') {
          untracked.push({ path: p.path, status: '?' })
          continue
        }
        if (p.x !== ' ' && p.x !== '?') staged.push({ path: p.path, status: p.x })
        if (p.y !== ' ' && p.y !== '?') unstaged.push({ path: p.path, status: p.y })
      }
      return {
        ok: true,
        root,
        branch: branch.ok ? branch.out.trim() : '',
        staged,
        unstaged,
        untracked,
        clean: !staged.length && !unstaged.length && !untracked.length,
      }
    },

    /**
     * 单文件 diff（并排对比用）。
     * 返回两侧原文：original = HEAD 里的版本（新增文件为空），modified = 工作区当前内容。
     */
    ideGitDiff: (body: Row) => {
      const root = rootOf(body)
      const rel = String(body.path ?? '').trim()
      if (!rel) return { ok: false, error: '缺少路径' }
      const abs = resolvePath(root, rel)
      if (!insideRoot(root, abs)) return { ok: false, error: '路径越界' }
      const gitRel = relative(root, abs).split(pathSep).join('/')
      const head = git(root, ['show', `HEAD:${gitRel}`])
      const original = head.ok ? head.out : ''
      let modified = ''
      try {
        modified = readFileSync(abs, 'utf8')
      } catch {
        modified = ''
      }
      const patch = git(root, ['diff', '--no-ext-diff', '--unified=3', '--', gitRel])
      const stagedPatch = git(root, ['diff', '--cached', '--no-ext-diff', '--unified=3', '--', gitRel])
      return {
        ok: true,
        path: gitRel,
        original,
        modified,
        patch: patch.out || stagedPatch.out || '',
        isNew: !head.ok,
      }
    },

    /** 提交历史。 */
    ideGitLog: (body: Row) => {
      const root = rootOf(body)
      const limit = Math.min(200, Math.max(1, Number(body.limit ?? 30) || 30))
      const sep = '\u001f'
      // %x1f = ASCII 单元分隔符：提交标题里可能带空格，用它切才不会被切坏
      const fmt = ['%H', '%h', '%an', '%ar', '%s'].join('%x1f')
      const r = git(root, ['log', `-n`, String(limit), `--format=${fmt}`])
      if (!r.ok) return { ok: true, root, commits: [] }
      const commits = r.out
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [hash, short, author, date, subject] = line.split(sep)
          return { hash: hash || '', short: short || '', author: author || '', date: date || '', subject: subject || '' }
        })
      return { ok: true, root, commits }
    },

    /** 分支列表 + 当前分支。 */
    ideGitBranches: (body: Row) => {
      const root = rootOf(body)
      const cur = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
      const r = git(root, ['branch', '--format=%(refname:short)%09%(upstream:short)%09%(HEAD)'])
      const branches = (r.out || '')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [name, upstream, head] = line.split('\t')
          return { name: name || '', upstream: upstream || '', current: head === '*' }
        })
      return { ok: true, root, current: cur.ok ? cur.out.trim() : '', branches }
    },

    /* ── 写操作：全部限制在工作区内 ─────────────────────────────────── */

    /** 暂存 / 取消暂存一个文件。 */
    ideGitStage: (body: Row) => {
      const root = rootOf(body)
      const rel = String(body.path ?? '').trim()
      if (!rel) return { ok: false, error: '缺少路径' }
      const abs = resolvePath(root, rel)
      if (!insideRoot(root, abs)) return { ok: false, error: '路径越界' }
      const gitRel = relative(root, abs).split(pathSep).join('/')
      const unstage = Boolean(body.unstage)
      const args = unstage
        ? ['restore', '--staged', '--', gitRel]
        : ['add', '--', gitRel]
      const r = git(root, args)
      if (!r.ok) return { ok: false, error: r.err || 'git 操作失败' }
      deps.auditLog(unstage ? 'ideGitUnstage' : 'ideGitStage', `root=${root} path=${gitRel}`)
      return { ok: true, path: gitRel }
    },

    /** 切换分支。 */
    ideGitCheckout: (body: Row) => {
      const root = rootOf(body)
      const name = String(body.branch ?? '').trim()
      if (!name) return { ok: false, error: '缺少分支名' }
      // 分支名只允许常规字符 —— 不给任何 shell 拼接的机会
      if (!/^[A-Za-z0-9._\-/]+$/.test(name)) return { ok: false, error: '分支名不合法' }
      const r = git(root, ['checkout', name])
      if (!r.ok) return { ok: false, error: r.err || '切换分支失败' }
      deps.auditLog('ideGitCheckout', `root=${root} branch=${name}`)
      return { ok: true, branch: name }
    },

    /** 提交。 */
    ideGitCommit: (body: Row) => {
      const root = rootOf(body)
      const message = String(body.message ?? '').trim()
      if (!message) return { ok: false, error: '提交信息不能为空' }
      const r = git(root, ['commit', '-m', message])
      if (!r.ok) return { ok: false, error: r.err || '提交失败' }
      deps.auditLog('ideGitCommit', `root=${root} message=${message.slice(0, 120)}`)
      return { ok: true, out: r.out.trim() }
    },
  }
}
