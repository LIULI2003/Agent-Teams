/**
 * LSP 客户端（TypeScript 版，对应 Rust 的 backend/rust/crates/at-server/src/lsp.rs）
 *
 * 结构一一对应：
 *   languageOf()   ↔ language_of()
 *   serverFor()    ↔ server_for()
 *   projectRoot()  ↔ project_root()
 *   fileUri()      ↔ file_uri()
 *   LspClient      ↔ struct Client（Content-Length 帧协议、会话复用）
 *   dispatch()     ↔ dispatch()（diagnostics / diagnosticsAll / hover / definition / completion）
 *
 * 会话缓存键与 Rust 一致：`{lang}::{root}`，同语言同工程复用一个服务器进程。
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const ROOT = resolve(process.env.AT_ROOT ?? join(process.cwd(), '..'))

export interface ServerSpec {
  program: string
  args: string[]
}

// ─────────────────────────── 环境探测 ───────────────────────────

function repoRoot(): string | null {
  return existsSync(ROOT) ? ROOT : null
}

/** 在 PATH 与仓库工具目录里找可执行文件（对应 Rust which()） */
function which(name: string): string | null {
  const exe = process.platform === 'win32' ? `${name}.exe` : name
  const dirs = (process.env.PATH ?? '').split(';').filter(Boolean)
  const extra = [
    join(ROOT, '.run/rust/cargo/bin'),
    join(ROOT, '.run/ls/py/bin'),
    join(ROOT, '.run/ls/node_modules/.bin'),
  ]
  for (const dir of [...extra, ...dirs]) {
    const cand = join(dir, exe)
    try {
      if (existsSync(cand) && statSync(cand).isFile()) return cand
    } catch {
      /* 目录不可读就跳过 */
    }
  }
  return null
}

/** node 可执行文件：优先随包 Node（与后端同一运行时） */
function nodeExe(): string | null {
  const bundled = join(ROOT, 'vendor/node/node.exe')
  if (existsSync(bundled)) return bundled
  return process.execPath
}

/** 语言 → 服务器启动方式（与 Rust server_for 完全一致，含报错文案） */
export function serverFor(lang: string): ServerSpec {
  const l = lang.toLowerCase()
  const root = repoRoot()
  switch (l) {
    case 'rust': {
      const exe = which('rust-analyzer')
      if (!exe) throw new Error('未找到 rust-analyzer（应随 Rust 工具链安装在 .run\\rust\\cargo\\bin）')
      return { program: exe, args: [] }
    }
    case 'typescript':
    case 'ts':
    case 'tsx':
    case 'javascript':
    case 'js':
    case 'jsx': {
      const node = nodeExe()
      if (!node) throw new Error('未找到 node')
      const cli = root ? join(root, '.run/ls/node_modules/typescript-language-server/lib/cli.mjs') : ''
      if (!cli || !existsSync(cli)) throw new Error('未安装 typescript-language-server（.run\\ls\\node_modules）')
      return { program: node, args: [cli, '--stdio'] }
    }
    case 'python':
    case 'py': {
      const exe = which('pyright-langserver') ?? which('pyright')
      if (!exe) throw new Error('未找到 pyright-langserver（.run/ls/py/bin）')
      return { program: exe, args: ['--stdio'] }
    }
    case 'csharp':
    case 'cs': {
      if (!root) throw new Error('找不到仓库根')
      const exe = join(root, '.run/ls/omnisharp/OmniSharp.exe')
      if (!existsSync(exe)) throw new Error('未安装 OmniSharp（.run\\ls\\omnisharp）')
      return { program: exe, args: ['-lsp'] }
    }
    case 'java': {
      if (!root) throw new Error('找不到仓库根')
      const base = join(root, '.run/ls/jdtls')
      let hasLauncherJar = false
      try {
        hasLauncherJar = readdirSync(join(base, 'plugins')).some(
          (n) => n.startsWith('org.eclipse.equinox.launcher_') && n.endsWith('.jar'),
        )
      } catch {
        hasLauncherJar = false
      }
      if (!hasLauncherJar) throw new Error('未安装 jdtls（.run\\ls\\jdtls）')
      const python =
        which('python') ??
        (existsSync('D:/Python/python.exe') ? 'D:/Python/python.exe' : null)
      if (!python) throw new Error('未找到 python（jdtls 启动器需要）')
      const launcher = join(base, 'bin', 'jdtls')
      if (!existsSync(launcher)) throw new Error('未安装 jdtls（.run\\ls\\jdtls）')

      let jdk: string | null = null
      try {
        for (const entry of readdirSync(join(root, '.run/jdk25'))) {
          const cand = join(root, '.run/jdk25', entry, 'bin/java.exe')
          if (existsSync(cand)) {
            jdk = cand
            break
          }
        }
      } catch {
        jdk = null
      }
      if (!jdk) {
        for (const cand of ['D:/JDK25/bin/java.exe', 'D:/jdk25/bin/java.exe', 'D:/JDK21/bin/java.exe']) {
          if (existsSync(cand)) {
            jdk = cand
            break
          }
        }
      }
      const args = [launcher, '-data', join(root, '.run/ls/jdtls-workspace')]
      if (jdk) args.push('--java-executable', jdk)
      return { program: python, args }
    }
    case 'go':
      throw new Error('Go 需要 gopls（本机没有 Go 工具链，gopls 需 go install 或独立二进制）')
    case 'c':
    case 'cpp':
    case 'cc':
    case 'h':
    case 'hpp': {
      if (!root) throw new Error('找不到仓库根')
      const exe = join(root, '.run/ls/clangd/clangd_18.1.3/bin/clangd.exe')
      if (!existsSync(exe)) throw new Error('未安装 clangd（.run\\ls\\clangd）')
      return { program: exe, args: ['--background-index'] }
    }
    default:
      throw new Error(`未知语言: ${lang}`)
  }
}

/** 扩展名 → 语言（与 Rust language_of 一致） */
export function languageOf(path: string): string {
  const dot = path.lastIndexOf('.')
  const ext = dot >= 0 ? path.slice(dot + 1).toLowerCase() : ''
  switch (ext) {
    case 'rs':
      return 'rust'
    case 'ts':
      return 'typescript'
    case 'tsx':
      return 'tsx'
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript'
    case 'jsx':
      return 'jsx'
    case 'py':
    case 'pyi':
      return 'python'
    case 'cs':
      return 'csharp'
    case 'java':
      return 'java'
    case 'go':
      return 'go'
    case 'c':
    case 'h':
      return 'c'
    case 'cpp':
    case 'cc':
    case 'hpp':
      return 'cpp'
    default:
      return ''
  }
}

/** 从文件往上找工程根 */
function projectRoot(file: string): string | null {
  const marks = ['Cargo.toml', 'package.json', 'pyproject.toml', 'tsconfig.json', '.git']
  let cur = dirname(file)
  for (let i = 0; i < 40; i++) {
    for (const mark of marks) if (existsSync(join(cur, mark))) return cur
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return null
}

/** 绝对路径 → file:// URI（去掉 Windows 的 \\?\ 前缀，空格等转义，与 Rust 一致） */
export function fileUri(path: string): string {
  let abs = isAbsolute(path) ? path : resolve(path)
  if (abs.startsWith('\\\\?\\')) abs = abs.slice(4)
  let s = abs.replace(/\\/g, '/')
  if (!s.startsWith('/')) s = `/${s}`
  let out = 'file://'
  for (const ch of s) {
    if (ch === ' ') out += '%20'
    else if (ch === '#') out += '%23'
    else if (ch === '?') out += '%3F'
    else out += ch
  }
  return out
}

// ─────────────────────────── 客户端 ───────────────────────────

interface PendingWrite {
  resolve: () => void
  reject: (e: Error) => void
}

export class LspClient {
  private child: ChildProcess
  private buf = Buffer.alloc(0)
  private headersDone = false
  private contentLength = -1
  private messages: Array<Record<string, unknown>> = []
  private waiters: Array<() => void> = []
  private nextId = 1
  private opened = new Map<string, number>()
  private closed = false

  constructor(spec: ServerSpec, root: string, lang: string) {
    const env: NodeJS.ProcessEnv = { ...process.env }
    const repoRootDir = repoRoot()
    if (repoRootDir) {
      const rust = join(repoRootDir, '.run/rust')
      const cargoBin = join(rust, 'cargo/bin')
      const mingw = join(repoRootDir, '.run/mingw64/mingw64/bin')
      env.PATH = `${cargoBin};${mingw};${env.PATH ?? ''}`
      env.CARGO_HOME = join(rust, 'cargo')
      env.RUSTUP_HOME = join(rust, 'rustup')
      env.TMP = join(repoRootDir, '.run/tmp')
      env.TEMP = join(repoRootDir, '.run/tmp')
      env.DOTNET_ROLL_FORWARD = 'LatestMajor'
      env.DOTNET_CLI_TELEMETRY_OPTOUT = '1'
    }

    this.child = spawn(spec.program, spec.args, {
      cwd: root,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    // stderr 落盘，便于排障（与 Rust 一致：.run/tmp/lsp-<lang>.log）
    if (repoRootDir) {
      try {
        const tmpDir = join(repoRootDir, '.run/tmp')
        mkdirSync(tmpDir, { recursive: true })
        const fd = openSync(join(tmpDir, `lsp-${lang}.log`), 'w')
        this.child.stderr?.on('data', (chunk: Buffer) => {
          try {
            require('node:fs').writeSync(fd, chunk)
          } catch {
            /* 日志写失败不影响协议 */
          }
        })
      } catch {
        this.child.stderr?.resume()
      }
    } else {
      this.child.stderr?.resume()
    }

    this.child.stdout?.on('data', (chunk: Buffer) => this.onData(chunk))
    this.child.on('exit', () => {
      this.closed = true
      while (this.waiters.length) this.waiters.pop()?.()
    })

    this.initialize(root)
  }

  /** 解析 Content-Length 帧（对应 Rust read_frame） */
  private onData(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk])
    for (;;) {
      if (!this.headersDone) {
        const idx = this.buf.indexOf('\r\n\r\n')
        if (idx < 0) return
        const head = this.buf.subarray(0, idx).toString('utf8')
        const m = /Content-Length:\s*(\d+)/i.exec(head)
        this.buf = this.buf.subarray(idx + 4)
        if (!m) continue
        this.contentLength = Number(m[1])
        this.headersDone = true
        continue
      }
      if (this.buf.length < this.contentLength) return
      const body = this.buf.subarray(0, this.contentLength).toString('utf8')
      this.buf = this.buf.subarray(this.contentLength)
      this.headersDone = false
      this.contentLength = -1
      try {
        this.messages.push(JSON.parse(body) as Record<string, unknown>)
      } catch {
        /* 坏帧丢弃 */
      }
      while (this.waiters.length) this.waiters.pop()?.()
    }
  }

  private write(msg: Record<string, unknown>): void {
    if (this.closed) return
    const body = Buffer.from(JSON.stringify(msg), 'utf8')
    try {
      this.child.stdin?.write(`Content-Length: ${body.length}\r\n\r\n`)
      this.child.stdin?.write(body)
    } catch {
      /* 对端已退出 */
    }
  }

  private sendRequest(method: string, params: unknown): number {
    const id = this.nextId++
    this.write({ jsonrpc: '2.0', id, method, params })
    return id
  }

  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  /** 服务端发来的请求（如 window/workDoneProgress/create）一律回 null（与 Rust 一致） */
  private answerServerRequest(msg: Record<string, unknown>): void {
    if (msg.id !== undefined && msg.method !== undefined) {
      this.write({ jsonrpc: '2.0', id: msg.id, result: null })
    }
  }

  /** 等指定 id 的响应 */
  private async waitResponse(id: number, timeoutMs: number): Promise<Record<string, unknown> | null> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const idx = this.messages.findIndex((m) => Number(m.id) === id)
      if (idx >= 0) return this.messages.splice(idx, 1)[0]
      if (this.closed) return null
      if (Date.now() > deadline) return null
      const consumed = this.messages.shift()
      if (consumed) this.answerServerRequest(consumed)
      await new Promise<void>((r) => {
        this.waiters.push(r)
        setTimeout(r, 30)
      })
    }
  }

  /** 等索引就绪：连续 3 次 2 秒静默即认为好了（有总上限） */
  private async waitReady(maxMs: number): Promise<boolean> {
    const start = Date.now()
    let quiet = 0
    while (Date.now() - start < maxMs) {
      if (quiet >= 3) return true
      const msg = await this.nextMessage(2000)
      if (msg) {
        quiet = 0
        this.answerServerRequest(msg)
      } else {
        quiet += 1
      }
    }
    return true
  }

  private async nextMessage(timeoutMs: number): Promise<Record<string, unknown> | null> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (this.messages.length > 0) return this.messages.shift() ?? null
      if (this.closed) return null
      if (Date.now() > deadline) return null
      await new Promise<void>((r) => {
        this.waiters.push(r)
        setTimeout(r, 30)
      })
    }
  }

  private initialize(root: string): void {
    const rootUri = fileUri(root)
    const id = this.nextId++
    this.write({
      jsonrpc: '2.0',
      id,
      method: 'initialize',
      params: {
        processId: process.pid,
        rootUri,
        capabilities: {
          textDocument: {
            hover: { contentFormat: ['markdown', 'plaintext'] },
            completion: { completionItem: { snippetSupport: false } },
            definition: { linkSupport: true },
            publishDiagnostics: { relatedInformation: true },
          },
        },
        workspaceFolders: [{ uri: rootUri, name: 'workspace' }],
      },
    })
  }

  /** 启动后的初始化握手 + 等索引（对应 Rust start 的尾部） */
  async ready(lang: string): Promise<void> {
    void lang
    await this.waitResponse(1, 25000)
    this.notify('initialized', {})
    await this.waitReady(240000)
  }

  /** didOpen / didChange（同一文件不能重复 didOpen） */
  open(path: string, text: string, lang: string): void {
    const uri = fileUri(path)
    const prev = this.opened.get(uri)
    if (prev === undefined) {
      this.opened.set(uri, 1)
      this.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: lang, version: 1, text },
      })
    } else {
      const nv = prev + 1
      this.opened.set(uri, nv)
      this.notify('textDocument/didChange', {
        textDocument: { uri, version: nv },
        contentChanges: [{ text }],
      })
    }
  }

  /** 收集本文件的 publishDiagnostics */
  async diagnostics(path: string, waitMs: number): Promise<unknown[]> {
    const uri = fileUri(path)
    const deadline = Date.now() + waitMs
    let best: unknown[] = []
    while (Date.now() < deadline) {
      const msg = await this.nextMessage(deadline - Date.now())
      if (!msg) break
      if (msg.method === 'textDocument/publishDiagnostics') {
        const p = (msg.params ?? {}) as { uri?: string; diagnostics?: unknown[] }
        if (p.uri === uri && Array.isArray(p.diagnostics)) {
          best = p.diagnostics
          if (best.length > 0) break
        }
      } else {
        this.answerServerRequest(msg)
      }
    }
    return best
  }

  /** 收集一段时间内所有文件的诊断 */
  async diagnosticsAll(waitMs: number): Promise<Array<{ uri: string; diagnostics: unknown[] }>> {
    const deadline = Date.now() + waitMs
    const out: Array<{ uri: string; diagnostics: unknown[] }> = []
    while (Date.now() < deadline) {
      const msg = await this.nextMessage(deadline - Date.now())
      if (!msg) break
      if (msg.method === 'textDocument/publishDiagnostics') {
        const p = (msg.params ?? {}) as { uri?: string; diagnostics?: unknown[] }
        out.push({ uri: String(p.uri ?? ''), diagnostics: Array.isArray(p.diagnostics) ? p.diagnostics : [] })
      } else {
        this.answerServerRequest(msg)
      }
    }
    return out
  }

  async hover(path: string, line: number, col: number): Promise<Record<string, unknown> | null> {
    const id = this.sendRequest('textDocument/hover', {
      textDocument: { uri: fileUri(path) },
      position: { line, character: col },
    })
    return this.waitResponse(id, 15000)
  }

  async definition(path: string, line: number, col: number): Promise<Record<string, unknown> | null> {
    const id = this.sendRequest('textDocument/definition', {
      textDocument: { uri: fileUri(path) },
      position: { line, character: col },
    })
    return this.waitResponse(id, 20000)
  }

  async completion(path: string, line: number, col: number): Promise<Record<string, unknown> | null> {
    const id = this.sendRequest('textDocument/completion', {
      textDocument: { uri: fileUri(path) },
      position: { line, character: col },
    })
    return this.waitResponse(id, 20000)
  }

  shutdown(): void {
    this.notify('shutdown', null)
    this.notify('exit', null)
    try {
      this.child.kill()
    } catch {
      /* 已退出 */
    }
  }
}

// ─────────────────────────── 会话缓存与对外入口 ───────────────────────────

const sessions = new Map<string, LspClient>()

/** 取（或创建）同语言同工程的服务器进程；新建时要等初始化完成 */
export async function clientFor(lang: string, root: string): Promise<LspClient> {
  const key = `${lang}::${root}`
  const hit = sessions.get(key)
  if (hit) return hit
  const spec = serverFor(lang)
  const client = new LspClient(spec, root, lang)
  sessions.set(key, client)
  await client.ready(lang)
  return client
}

function useful(v: Record<string, unknown> | null): boolean {
  if (!v) return false
  if (v.error !== undefined) return false
  if ('result' in v) return v.result !== null
  return true
}

/** 对外入口：action = diagnostics | diagnosticsAll | hover | definition | completion */
export async function dispatch(
  action: string,
  file: string,
  text: string,
  line: number,
  col: number,
): Promise<unknown> {
  if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`文件不存在: ${file}`)
  const lang = languageOf(file)
  if (!lang) throw new Error(`未支持的语言后缀: ${file}`)
  const root = projectRoot(file) ?? repoRoot() ?? dirname(file)
  const client = await clientFor(lang, root)
  client.open(file, text, lang)

  const line0 = Math.max(0, line - 1)
  const col0 = Math.max(0, col - 1)

  if (action === 'diagnostics') {
    const [first, second] = lang === 'java' ? [90000, 60000] : [20000, 30000]
    let items = await client.diagnostics(file, first)
    const onlyNonProject = items.every((d) =>
      String((d as { message?: string }).message ?? '').includes('non-project'),
    )
    if (items.length === 0 || onlyNonProject) items = await client.diagnostics(file, second)
    return { count: items.length, items, language: lang }
  }

  if (action === 'diagnosticsAll') {
    client.open(file, text, lang)
    const wait = lang === 'java' ? 120000 : 30000
    const all = await client.diagnosticsAll(wait)
    const files = all
      .filter((x) => x.diagnostics.length > 0)
      .map((x) => ({
        file: x.uri.replace(/^file:\/\/\//, '').split('%20').join(' ').split('/').join('\\'),
        diagnostics: x.diagnostics,
        count: x.diagnostics.length,
      }))
    const total = files.reduce((n, f) => n + f.count, 0)
    return { files, total, language: lang }
  }

  if (action === 'hover' || action === 'definition' || action === 'completion') {
    let last: Record<string, unknown> | null = null
    for (let attempt = 0; attempt < 8; attempt++) {
      const got =
        action === 'hover'
          ? await client.hover(file, line0, col0)
          : action === 'definition'
            ? await client.definition(file, line0, col0)
            : await client.completion(file, line0, col0)
      if (useful(got)) return got
      last = got
      // 索引还在跑：退避后再试（rust-analyzer 会取消请求）
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
    }
    return last
  }

  throw new Error(`未知 action: ${action}`)
}

/** 关闭所有语言服务器（进程退出时用） */
export function shutdownAll(): void {
  for (const [, c] of sessions) c.shutdown()
  sessions.clear()
}
