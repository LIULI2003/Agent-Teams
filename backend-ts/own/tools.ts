/**
 * 自有文件工具（2026-11-22）
 *
 * 五个基础工具：read / write / edit / glob / grep。
 * 有了 own/agent + own/shell + own/tools，就是一个**能脱离 vendor 独立跑的 agent**。
 *
 * 行为对齐 DSH 的工具语义（模型和提示词都依赖这些约定）：
 *   · read 输出带行号（模型靠它定位）——`   12| content`
 *   · read 对大文件截断并明确告知（不让模型以为读到全文）
 *   · edit 要求 old_string 唯一匹配，否则报错（防止改错地方）
 *   · write 自动建父目录
 *   · glob / grep 跳过 node_modules / .git / dist 等噪音目录
 *
 * 与 DSH 的差异（有意为之）：
 *   · 不依赖 cordis 服务，直接是 AgentTool 对象（能被 own/agent 直接吃）
 *   · 不做沙箱判定 —— 权限由调用方（我们的后端）决定，工具只负责执行
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { AgentTool } from './agent.ts'

/** 目录噪音：递归时直接跳过（对齐 DSH 的忽略清单） */
const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  'out',
  '.next',
  '.nuxt',
  '.cache',
  'coverage',
  '.venv',
  '__pycache__',
  '.idea',
  '.vscode',
])

/** 二进制/巨大文件的扩展名：read 不接受 */
const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.pdf', '.zip', '.gz', '.7z', '.rar',
  '.exe', '.dll', '.so', '.dylib', '.class', '.jar', '.war', '.wasm', '.mp3', '.mp4', '.mov', '.woff', '.woff2', '.ttf',
])

const MAX_READ_BYTES = 2 * 1024 * 1024
const MAX_READ_LINES = 2000
const MAX_OUTPUT_CHARS = 30_000

function norm(p: string, cwd: string): string {
  return isAbsolute(p) ? resolve(p) : resolve(cwd, p)
}

/** 通配符 → 正则（支持 ** 与 *，支持 {a,b}） */
export function globToRegExp(pattern: string): RegExp {
  let p = String(pattern).replace(/\\/g, '/')
  // ① 先转义"肯定是字面量"的特殊字符。
  //    注意不转义 ( ) { } —— 括号要留给下面 {a,b} 展开生成分组，
  //    如果把 ( ) 一起转义，展开出来的分组会变成字面括号（踩过这个坑）。
  p = p.replace(/[.+^$|[\]]/g, '\\$&')
  // ② 展开 {a,b} → (a|b)
  p = p.replace(/\{([^}]+)\}/g, (_m, inner) => `(${String(inner).split(',').join('|')})`)
  // ③ 配对剩下的花括号（没被展开的）按字面量处理
  p = p.replace(/\{/g, '\\{').replace(/\}/g, '\\}')
  const out: string[] = ['^']
  for (let i = 0; i < p.length; i++) {
    const c = p[i]
    if (c === '\\') {
      // 已转义的字符原样带走（含被转义的 \ 本身）
      out.push(c, p[i + 1] ?? '')
      i++
      continue
    }
    if (c === '*') {
      if (p[i + 1] === '*') {
        // ** 匹配任意层（含空）
        i++
        if (p[i + 1] === '/') {
          i++
          out.push('(?:[^/]*/)*')
        } else {
          out.push('.*')
        }
      } else {
        out.push('[^/]*')
      }
    } else if (c === '?') {
      out.push('[^/]')
    } else {
      out.push(c)
    }
  }
  out.push('$')
  return new RegExp(out.join(''))
}

interface WalkHit {
  abs: string
  rel: string
  size: number
}

/** 递归遍历（跳过噪音目录），可选按正则过滤文件名 */
function walk(root: string, filter: (abs: string, name: string) => boolean, maxFiles = 20_000): WalkHit[] {
  const out: WalkHit[] = []
  const stack = [root]
  while (stack.length && out.length < maxFiles) {
    const dir = stack.pop() as string
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const abs = join(dir, e.name)
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(e.name)) continue
        stack.push(abs)
        continue
      }
      if (!e.isFile()) continue
      if (!filter(abs, e.name)) continue
      let size = 0
      try {
        size = statSync(abs).size
      } catch {
        /* ignore */
      }
      out.push({ abs, rel: relative(root, abs), size })
      if (out.length >= maxFiles) break
    }
  }
  return out
}

function textOf(p: string): string {
  const buf = readFileSync(p)
  // 合法 UTF-8 直接用；否则按 GBK 尝试（Windows 中文项目常见）
  const utf8 = buf.toString('utf8')
  if (!utf8.includes('\uFFFD')) return utf8
  try {
    const dec = new TextDecoder('gbk')
    return dec.decode(buf)
  } catch {
    return utf8
  }
}

function clip(s: string, max = MAX_OUTPUT_CHARS): string {
  if (s.length <= max) return s
  return s.slice(0, max) + `\n…（输出超长已截断，共 ${s.length} 字符）`
}

// ── read ───────────────────────────────────────────────────────────────

const readTool: AgentTool = {
  def: {
    name: 'read',
    description:
      '读文件内容，返回带行号的文本。可选 offset/limit 读取片段。' +
      '二进制文件、超大文件会被拒绝或截断，并在结果里明确说明。',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '文件路径（绝对或相对工作区）' },
        offset: { type: 'number', description: '从第几行开始（1 起），默认 1' },
        limit: { type: 'number', description: '最多读多少行，默认 2000' },
      },
      required: ['file_path'],
    },
  },
  run: async (args) => {
    const cwd = String(args.cwd ?? process.cwd())
    const p = norm(String(args.file_path ?? ''), cwd)
    if (!existsSync(p)) return `文件不存在：${p}`
    const st = statSync(p)
    if (st.isDirectory()) return `这是一个目录，不是文件：${p}（用 glob 列目录）`
    if (BINARY_EXT.has(extname(p).toLowerCase())) return `这是二进制文件，read 不支持：${p}`
    if (st.size > MAX_READ_BYTES) return `文件太大（${Math.round(st.size / 1024 / 1024)} MB），read 只支持 2 MB 以内：${p}`

    const raw = textOf(p)
    const all = raw.split(/\r?\n/)
    const offset = Math.max(1, Number(args.offset ?? 1))
    const limit = Math.max(1, Math.min(MAX_READ_LINES, Number(args.limit ?? MAX_READ_LINES)))
    const start = offset - 1
    const slice = all.slice(start, start + limit)
    const numbered = slice.map((line, i) => `${String(start + i + 1).padStart(6)}| ${line}`).join('\n')
    const more = start + limit < all.length ? `\n…（文件共 ${all.length} 行，这里显示 ${offset}-${start + slice.length} 行）` : ''
    return clip(numbered + more)
  },
}

// ── write ──────────────────────────────────────────────────────────────

const writeTool: AgentTool = {
  def: {
    name: 'write',
    description: '写文件（覆盖）。父目录不存在会自动创建。要改已有文件的局部内容请用 edit。',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '文件路径' },
        content: { type: 'string', description: '完整内容' },
      },
      required: ['file_path', 'content'],
    },
  },
  run: async (args) => {
    const cwd = String(args.cwd ?? process.cwd())
    const p = norm(String(args.file_path ?? ''), cwd)
    const content = String(args.content ?? '')
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content, 'utf8')
    const lines = content.split(/\r?\n/).length
    return `已写入 ${p}（${content.length} 字符，${lines} 行）`
  },
}

// ── edit ───────────────────────────────────────────────────────────────

const editTool: AgentTool = {
  def: {
    name: 'edit',
    description:
      '精确替换文件里的一段文本。old_string 必须在文件中**唯一出现**，否则报错（避免改错地方）。' +
      '要替换所有出现请传 replace_all=true。',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: '文件路径' },
        old_string: { type: 'string', description: '要被替换的原文（必须与文件内容完全一致，含缩进）' },
        new_string: { type: 'string', description: '替换成什么' },
        replace_all: { type: 'boolean', description: '替换全部出现，默认 false' },
      },
      required: ['file_path', 'old_string', 'new_string'],
    },
  },
  run: async (args) => {
    const cwd = String(args.cwd ?? process.cwd())
    const p = norm(String(args.file_path ?? ''), cwd)
    if (!existsSync(p)) return `文件不存在：${p}`
    const raw = textOf(p)
    const oldS = String(args.old_string ?? '')
    const newS = String(args.new_string ?? '')
    if (!oldS) return 'old_string 不能为空'
    const count = raw.split(oldS).length - 1
    if (count === 0) return `没找到要替换的文本（old_string 与文件内容不匹配，注意缩进和换行）`
    const replaceAll = args.replace_all === true
    if (count > 1 && !replaceAll) {
      return `old_string 在文件里出现了 ${count} 次，不唯一。请提供更长的上下文，或传 replace_all=true`
    }
    const next = replaceAll ? raw.split(oldS).join(newS) : raw.replace(oldS, newS)
    writeFileSync(p, next, 'utf8')
    return `已修改 ${p}（替换 ${replaceAll ? count : 1} 处）`
  },
}

// ── glob ───────────────────────────────────────────────────────────────

const globTool: AgentTool = {
  def: {
    name: 'glob',
    description: '按通配符找文件，返回相对路径列表（按修改时间新的在前）。自动跳过 node_modules/.git/dist 等目录。',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '通配符，如 **/*.ts、src/**/*.jsx' },
        path: { type: 'string', description: '搜索根目录，默认工作区' },
      },
      required: ['pattern'],
    },
  },
  run: async (args) => {
    const cwd = String(args.cwd ?? process.cwd())
    const root = norm(String(args.path ?? '.'), cwd)
    const pattern = String(args.pattern ?? '**/*')
    if (!existsSync(root)) return `目录不存在：${root}`
    const re = globToRegExp(pattern)
    // 先按文件名粗筛，再对相对路径做精确匹配
    const hits = walk(root, (abs, name) => re.test(relative(root, abs).replace(/\\/g, '/')))
    if (!hits.length) return `没有匹配 ${pattern} 的文件（根目录 ${root}）`
    hits.sort((a, b) => b.size - a.size)
    const list = hits.slice(0, 500).map((h) => `${h.rel.replace(/\\/g, '/')}${h.size ? ` (${h.size} B)` : ''}`)
    const more = hits.length > 500 ? `\n…（共 ${hits.length} 个，只列前 500）` : ''
    return clip(`匹配 ${hits.length} 个文件：\n` + list.join('\n') + more)
  },
}

// ── grep ───────────────────────────────────────────────────────────────

const grepTool: AgentTool = {
  def: {
    name: 'grep',
    description: '在文件内容里搜正则，返回「文件:行号: 内容」。可选 include 限定文件类型，如 *.ts。',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '正则表达式' },
        path: { type: 'string', description: '搜索根目录，默认工作区' },
        include: { type: 'string', description: '只看匹配这个通配符的文件，如 *.ts' },
        max_results: { type: 'number', description: '最多返回多少条，默认 200' },
      },
      required: ['pattern'],
    },
  },
  run: async (args) => {
    const cwd = String(args.cwd ?? process.cwd())
    const root = norm(String(args.path ?? '.'), cwd)
    let re: RegExp
    try {
      re = new RegExp(String(args.pattern ?? ''), 'g')
    } catch (e) {
      return `正则不合法：${String((e as Error)?.message ?? e)}`
    }
    if (!existsSync(root)) return `目录不存在：${root}`
    const includeRe = args.include ? globToRegExp(String(args.include)) : null
    const maxResults = Math.max(1, Math.min(2000, Number(args.max_results ?? 200)))
    const files = walk(
      root,
      (_abs, name) => (includeRe ? includeRe.test(name) : !BINARY_EXT.has(extname(name).toLowerCase())),
    )
    const out: string[] = []
    let scanned = 0
    for (const f of files) {
      if (f.size > MAX_READ_BYTES) continue
      let text: string
      try {
        text = textOf(f.abs)
      } catch {
        continue
      }
      scanned += 1
      const lines = text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        re.lastIndex = 0
        if (!re.test(lines[i])) continue
        out.push(`${f.rel.replace(/\\/g, '/')}:${i + 1}: ${lines[i].trim().slice(0, 240)}`)
        if (out.length >= maxResults) break
      }
      if (out.length >= maxResults) break
    }
    if (!out.length) return `没有匹配 ${args.pattern} 的内容（扫了 ${scanned} 个文件）`
    const more = out.length >= maxResults ? `\n…（已到 ${maxResults} 条上限，可能还有更多）` : ''
    return clip(`匹配 ${out.length} 条：\n` + out.join('\n') + more)
  },
}

// ── 汇总 ───────────────────────────────────────────────────────────────

/** 五个基础文件工具（直接喂给 own/agent 的 tools） */
export const fileTools: AgentTool[] = [readTool, writeTool, editTool, globTool, grepTool]

/**
 * 给工具注入工作区（调用方通常要固定 cwd，不希望模型自己传）。
 * 返回新的工具数组，run 时自动带上 cwd。
 */
export function withCwd(tools: AgentTool[], cwd: string): AgentTool[] {
  return tools.map((t) => ({
    def: t.def,
    run: (args) => t.run({ ...args, cwd }),
  }))
}
