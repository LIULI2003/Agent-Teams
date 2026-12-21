/**
 * 文件浏览 / 读写 / 构建 / 运行 RPC（从 server.ts 拆出，2026-11-22）
 *
 * 第一批：文件树 + 代码区（files / readFile / fileOpen / fileSave）
 * 第二批：构建与诊断（fileBuild / problems / exec / highlight）
 * 第三批：项目进程（fileRun / fileStop / runStatus）
 *
 * 进程状态（pid / 日志路径 / 抓到的地址）在 capability/procrun.ts，
 * 这里直接 import —— 它碰的是真实进程，作用域保护也集中在那里做。
 */
import { spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  getRunPids,
  getRunUrls,
  killRunProcesses,
  killStaleProjectProcesses,
  readRunLogs,
  runLogDir,
  saveRunLogs,
  saveRunPids,
  setRunLog,
  setRunPids,
  setRunUrl,
} from '../capability/procrun.ts'
import { npmInstallArgs } from '../capability/npmInstall.ts'

type Row = Record<string, unknown>
type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown
    run: (...args: unknown[]) => unknown
  }
}

export type FileRpcDeps = {
  /** 当前工作区绝对路径 */
  workspacePath: (body: Row) => string
  /** 拼路径并做越界保护 */
  resolvePath: (base: string, name: string) => string
  /** 读文本（>512KB 置 tooBig，不返回正文） */
  readTextFile: (body: Row) => unknown
  // ── 构建与诊断（第二批） ──────────────────────────────────────
  /** 从 body 里解析出要构建的目录 */
  buildDirPath: (body: Row) => string
  /** 这个目录该用什么命令构建（Cargo / dotnet / npm…） */
  detectBuildCmd: (dir: string) => { prog: string; args: string[] } | null
  /** 把编译器/测试输出里的错误解析成结构化列表 */
  parseProblems: (text: string) => unknown[]
  // ── 运行中的项目进程（第三批） ────────────────────────────────
  /** 杀掉所有 fileRun 起的进程，返回杀掉的个数 */
  killRunProcesses: () => number
  /** 当前记录的运行进程（label → pid） */
  getRunPids: () => Array<{ pid: number; label: string }>
  /** 磁盘上记录的 label → 日志路径 */
  readRunLogs: () => Array<{ label: string; log: string }>
  /** 诊断日志（install-start / run-url / clean-stale 之类） */
  runTrace: (msg: string) => void
  /** LSP 转发（诊断 / 补全 / 跳转） */
  lspDispatch: (
    action: string,
    file: string,
    text: string,
    line: number,
    column: number,
  ) => Promise<unknown>
  // ── 搜索需要（跨会话库 + 主库） ──────────────────────────────
  currentGroupId: (body: Row) => string
  getDb: () => Db | null
  convDb: (gid: string) => Db | null
}

export function createFileRpc(deps: FileRpcDeps) {
  return {
    /** 无窗口模式没有系统对话框（保留给前端做能力探测） */
    dialogs: () => ({ items: [] }),
    pickFolder: () => ({ ok: false, headless: true, error: '无窗口模式拿不到系统对话框' }),

    /** 列目录：给文件树用 */
    files: (body: Row) => {
      const ws = deps.workspacePath(body)
      const rootOverride = typeof body.root === 'string' && body.root.trim() !== '' ? body.root : null
      const target =
        (typeof body.path === 'string' && body.path !== '' ? body.path : null) ?? rootOverride ?? ws

      const entries: Array<{ name: string; path: string; dir: boolean; size: number }> = []
      const exists = target !== '' && existsSync(target) && statSync(target).isDirectory()
      if (exists) {
        for (const name of readdirSync(target).slice(0, 600)) {
          // harness 原子写留下的临时目录（.文件名.pid.uuid.tmpdir）：不该出现在文件树里
          if (name.startsWith('.') && name.endsWith('.tmpdir')) continue
          const p = deps.resolvePath(target, name)
          let dir = false
          let size = 0
          try {
            const st = statSync(p)
            dir = st.isDirectory()
            size = st.size
          } catch {
            /* 权限/竞态：当作 0 字节文件 */
          }
          entries.push({ name, path: p, dir, size })
        }
      }
      // Rust 用 str::cmp（按字节序），这里必须用码点序，不能用 localeCompare
      entries.sort((a, b) => {
        if (a.dir !== b.dir) return a.dir ? -1 : 1
        return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
      })
      return { root: rootOverride ?? ws, path: target, exists, entries }
    },

    /** 读文件：超过 512KB 不返回正文，只置 tooBig */
    readFile: (body: Row) => deps.readTextFile(body),
    fileOpen: (body: Row) => deps.readTextFile(body),

    /** 写文件：与 Rust 一致，失败也返回 ok:false 而不是抛错 */
    fileSave: (body: Row) => {
      const path = String(body.path ?? '')
      const text = String(body.text ?? '')
      if (!path) return { ok: false, error: '没有当前文件' }
      try {
        writeFileSync(path, text, 'utf8')
        return { ok: true }
      } catch (e) {
        return { ok: false, error: String((e as Error).message ?? e) }
      }
    },

    // ── 构建与诊断（第二批） ─────────────────────────────────────
    /** 构建这个目录（自动识别 Cargo / dotnet / npm），返回结构化问题列表 */
    fileBuild: (body: Row) => {
      const dir = deps.buildDirPath(body)
      const det = deps.detectBuildCmd(dir)
      if (!det) {
        return {
          ok: false,
          error: '这个目录里没找到可构建的工程（Cargo.toml / *.csproj / *.sln / package.json）',
        }
      }
      const spawned = spawnSync(det.prog, det.args, {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        timeout: 10 * 60 * 1000,
      })
      if (spawned.error) {
        // Rust 的 resolve_tool 找不到程序时给的是 "program not found"，这里对齐文案
        const msg =
          String((spawned.error as NodeJS.ErrnoException).code ?? '') === 'ENOENT'
            ? 'program not found'
            : String(spawned.error.message ?? spawned.error)
        return { ok: false, error: `启动 ${det.prog} 失败：${msg}` }
      }
      const text = `${spawned.stdout ?? ''}${spawned.stderr ?? ''}`
      const code = spawned.status ?? -1
      return {
        ok: code === 0,
        exit: code,
        cmd: `${det.prog} ${det.args.join(' ')}`,
        dir,
        problems: deps.parseProblems(text),
        // 只保留最后 20000 个字符（Rust 同口径）
        output: text.length > 20000 ? text.slice(-20000) : text,
      }
    },

    /** 只跑构建、只取问题列表（不返回完整输出，面板用） */
    problems: (body: Row) => {
      const dir = deps.buildDirPath(body)
      const det = deps.detectBuildCmd(dir)
      if (!det) return { problems: [], ok: false }
      const spawned = spawnSync(det.prog, det.args, {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10 * 60 * 1000,
      })
      const text = `${spawned.stdout ?? ''}${spawned.stderr ?? ''}`
      return { problems: deps.parseProblems(text), ok: (spawned.status ?? -1) === 0 }
    },

    /**
     * 跑一条 shell 命令（有界：10 分钟超时，输出全带回）。
     * Rust 版按退出码判成败：非 0 就是失败，输出照样带回去给用户看。
     */
    exec: (body: Row) => {
      const command = String(body.command ?? '').trim()
      if (!command) return { ok: false, error: 'command 为空' }
      const dir = String(body.dir ?? '').trim()
      const cwd = dir && existsSync(dir) ? dir : process.cwd()
      const spawned = spawnSync('cmd', ['/C', command], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10 * 60 * 1000,
      })
      if (spawned.error) {
        return { ok: false, error: String(spawned.error.message ?? spawned.error) }
      }
      const output = `${spawned.stdout ?? ''}${spawned.stderr ?? ''}`
      if (spawned.status !== 0) {
        return { ok: false, error: output.trim() || `命令退出码 ${spawned.status}`, output }
      }
      return { ok: true, output }
    },

    /** 纯前端用：把一段代码包成高亮用的 HTML 壳（转义由后端做，前端直接插） */
    highlight: (body: Row) => {
      const code = String(body.code ?? '')
      const lang = String(body.lang ?? '')
      const esc = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      return { html: `<pre class="code-block"><code class="language-${lang}">${esc}</code></pre>` }
    },

    // ── 运行中的项目进程（第三批）────────────────────────────────
    /** 停掉所有由 fileRun 起的进程（含 App 重启前的孤儿） */
    fileStop: () => {
      const n = deps.killRunProcesses()
      if (!n) return { ok: false, note: '没有正在运行的进程' }
      return { ok: true, stopped: n }
    },

    /**
     * 正在跑 / 跑过的进程列表（终端面板用）。
     * 每个进程带：pid、label、是否还活着、日志文件名、日志大小、最后 12k 字符。
     */
    runStatus: () => {
      const seen = new Set<string>()
      const items: Array<{
        pid: number
        label: string
        alive: boolean
        log: string
        size: number
        tail: string
        url?: string
      }> = []
      const push = (label: string, pid: number, logPath: string) => {
        if (!label || seen.has(label)) return
        seen.add(label)
        let alive = false
        if (pid > 0) {
          try {
            process.kill(pid, 0)
            alive = true
          } catch {
            alive = false
          }
        }
        let tail = ''
        let size = 0
        try {
          const text = readFileSync(logPath, 'utf8')
          size = text.length
          tail = text.slice(-12000)
        } catch {
          tail = ''
        }
        items.push({ pid, label, alive, log: logPath ? logPath.split(/[\\/]/).pop() ?? '' : '', size, tail })
      }
      // readRunLogs() 返回的是 [{label, log}] 对象数组（不是 [k,v] 元组），
      // 之前按元组解构 → TypeError: .for is not iterable → runStatus 一直报错
      for (const rec of deps.readRunLogs()) {
        const live = deps.getRunPids().find((x) => x.label === rec.label)
        push(rec.label, live?.pid ?? 0, rec.log)
      }
      return { ok: true, items }
    },

    /**
     * 跑起来（App 里那个「运行」按钮）。
     *
     * 做的事：识别前端/后端 → 清掉上一轮遗留的孤儿 → 缺依赖先 npm install
     * → 起进程 → 输出写日志 + 抓 localhost 地址 → 记 pid 落盘。
     *
     * ★ 作用域保护：killStaleProjectProcesses 只允许清理**目标目录之内**的进程。
     *   2026-11-22 的教训：在隔离环境里测这个接口时，它无条件扫真实工作区路径，
     *   把用户正在跑的前后端服务杀了。
     */
    fileRun: async (body: Row) => {
      const dir = deps.buildDirPath(body)
      const specs: Array<{ cwd: string; prog: string; args: string[]; label: string }> = []
      const fe = join(dir, 'frontend')
      const be = join(dir, 'backend')
      if (existsSync(join(be, 'pom.xml'))) {
        specs.push({
          cwd: be,
          prog: 'mvn',
          args: ['-q', '-DskipTests', 'spring-boot:run'],
          label: 'backend: mvn spring-boot:run',
        })
      } else if (existsSync(join(be, 'package.json'))) {
        specs.push({ cwd: be, prog: 'npm', args: ['run', 'dev'], label: 'backend: npm run dev' })
      }
      if (existsSync(join(fe, 'package.json'))) {
        specs.push({ cwd: fe, prog: 'npm', args: ['run', 'dev'], label: 'frontend: npm run dev' })
      } else if (existsSync(join(dir, 'package.json'))) {
        specs.push({ cwd: dir, prog: 'npm', args: ['run', 'dev'], label: 'frontend: npm run dev' })
      }
      if (!specs.length && existsSync(join(dir, 'Cargo.toml'))) {
        specs.push({ cwd: dir, prog: 'cargo', args: ['run'], label: 'cargo run' })
      }
      if (!specs.length) {
        return { ok: false, error: '不知道这个目录该怎么跑（找 package.json / pom.xml / Cargo.toml）' }
      }

      // 先收掉上一轮（含 App 重启前遗留的孤儿）
      killRunProcesses()
      // 再清掉「上一轮用 shell 起的、还在占端口」的进程 —— 只允许清理目标目录之内的
      for (const sp of specs) killStaleProjectProcesses(sp.cwd, dir)

      const logDir = runLogDir()
      try {
        mkdirSync(logDir, { recursive: true })
      } catch {
        /* ignore */
      }

      const started: Array<{ pid: number; label: string }> = []

      // 先补依赖再启动：用户根本没有终端可以敲 npm install
      const needInstall = specs.filter((sp) => {
        if (sp.prog !== 'npm') return false
        const binDir = join(sp.cwd, 'node_modules', '.bin')
        if (!existsSync(join(sp.cwd, 'node_modules'))) return true
        try {
          return readdirSync(binDir).length === 0
        } catch {
          return true
        }
      })
      for (const sp of needInstall) {
        const logPath = join(logDir, `install-${sp.label.replace(/[^\w]+/g, '_')}.log`)
        deps.runTrace(`install-start ${sp.label}`)
        try {
          writeFileSync(
            logPath,
            `$ npm ${npmInstallArgs(sp.cwd).join(' ')}\n`,
            'utf8',
          )
          const inst = spawn('npm', npmInstallArgs(sp.cwd), {
            cwd: sp.cwd,
            windowsHide: true,
            shell: process.platform === 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          const w = (d: Buffer) => {
            try {
              appendFileSync(logPath, d.toString('utf8'), 'utf8')
            } catch {
              /* ignore */
            }
          }
          inst.stdout?.on('data', w)
          inst.stderr?.on('data', w)
          const code = await new Promise<number>((resolve, reject) => {
            inst.once('error', reject)
            inst.once('close', (exitCode) => resolve(typeof exitCode === 'number' ? exitCode : 1))
          })
          if (code !== 0) {
            let tail = ''
            try {
              tail = readFileSync(logPath, 'utf8').slice(-2400)
            } catch {
              /* 日志读取失败时至少保留退出码 */
            }
            deps.runTrace(`install-fail ${sp.label} exit=${code}`)
            return {
              ok: false,
              error:
                `依赖安装失败（${sp.label}，退出码 ${code}）。没有启动项目；` +
                `完整日志：${logPath}`,
              exitCode: code,
              logPath,
              tail,
              items: started,
            }
          }
          deps.runTrace(`install-done ${sp.label}`)
        } catch (e) {
          deps.runTrace(`install-fail ${sp.label} ${String((e as Error)?.message ?? e).slice(0, 80)}`)
          return {
            ok: false,
            error: `依赖安装无法执行（${sp.label}）：${String((e as Error)?.message ?? e).slice(0, 300)}`,
            logPath,
            items: started,
          }
        }
      }

      for (const sp of specs) {
        const logPath = join(logDir, `run-${sp.label.replace(/[^\w]+/g, '_')}.log`)
        try {
          writeFileSync(logPath, '', 'utf8')
        } catch {
          /* ignore */
        }
        setRunLog(sp.label, logPath)
        try {
          const child = spawn(sp.prog, sp.args, {
            cwd: sp.cwd,
            windowsHide: true,
            // Windows 上 npm/mvn 是 .cmd，必须走 shell，否则 EINVAL
            shell: process.platform === 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          const onData = (d: Buffer) => {
            const text = d.toString('utf8')
            try {
              appendFileSync(logPath, text, 'utf8')
            } catch {
              /* ignore */
            }
            // 抓 dev server 地址（Vite/Next/Spring 都会打印 localhost:端口）
            try {
              const m = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+/i)
              const seen = getRunUrls()
              if (m && !seen.has(sp.label)) {
                setRunUrl(sp.label, m[0])
                deps.runTrace(`run-url ${sp.label} ${m[0]}`)
              }
            } catch {
              /* ignore */
            }
          }
          child.stdout?.on('data', onData)
          child.stderr?.on('data', onData)
          if (child.pid) started.push({ pid: child.pid, label: sp.label })
          child.on('exit', () => {
            setRunPids(getRunPids().filter((x) => x.pid !== child.pid))
            saveRunPids()
          })
        } catch (e) {
          return { ok: false, error: `启动失败：${String((e as Error).message ?? e)}` }
        }
      }
      if (!started.length) return { ok: false, error: '启动失败：没有拿到进程号' }
      setRunPids(started)
      saveRunPids()
      saveRunLogs()
      return { ok: true, pid: started[0].pid, items: started }
    },

    /**
     * LSP 请求（诊断/补全/跳转）。
     * 正文没传就从磁盘读（编辑器里改了还没保存时前端会传 text）。
     */
    lsp: async (body: Row) => {
      const action = String(body.action ?? 'diagnostics')
      const file = String(body.file ?? '')
      if (!file) return { ok: false, error: 'file 为空' }
      const line = Number(body.line ?? 1)
      const col = Number(body.column ?? 1)
      const text =
        typeof body.text === 'string' ? body.text : (deps.readTextFile({ path: file }) as { text?: string }).text
      try {
        const result = await deps.lspDispatch(action, file, text ?? '', line, col)
        return { ok: true, action, result }
      } catch (e) {
        return { ok: false, error: String((e as Error).message ?? e) }
      }
    },

    /**
     * 全局搜索：同时查聊天消息（会话库）和运行事件（主库），按时间倒序合并。
     * 两段各自 try/catch —— 某个库打不开时另一段照样出结果。
     */
    search: (body: Row) => {
      const gid = deps.currentGroupId(body)
      const q = String(body.q ?? '').trim()
      const db = deps.getDb()
      if (!q || !db) return { gid, q, items: [] }
      const limit = Math.max(1, Math.min(50, Number(body.limit ?? 20)))
      const like = `%${q.replace(/[%_]/g, '')}%`
      const items: Array<Record<string, unknown>> = []
      try {
        const conn = deps.convDb(gid) ?? db
        const rows = conn
          .prepare(
            `SELECT id,agent_name,role,content,created_at FROM messages
             WHERE group_id=?1 AND content LIKE ?2
             ORDER BY created_at DESC LIMIT ?3`,
          )
          .all(gid, like, limit) as Array<Record<string, unknown>>
        for (const r of rows) {
          items.push({
            kind: 'message',
            id: String(r.id ?? ''),
            who: String(r.agent_name ?? ''),
            text: String(r.content ?? '').slice(0, 2000),
            at: String(r.created_at ?? ''),
          })
        }
      } catch {
        /* 会话库可能不存在 */
      }
      try {
        const rows = db
          .prepare(
            'SELECT id,type,task_id,payload,created_at FROM run_events WHERE gid=?1 AND (payload LIKE ?2 OR type LIKE ?2) ORDER BY id DESC LIMIT ?3',
          )
          .all(gid, like, limit) as Array<Record<string, unknown>>
        for (const r of rows) {
          items.push({
            kind: 'event',
            id: String(r.id ?? ''),
            who: String(r.type ?? ''),
            text: String(r.payload ?? '').slice(0, 1000),
            at: String(r.created_at ?? ''),
            taskId: String(r.task_id ?? ''),
          })
        }
      } catch {
        /* 老库没有 run_events */
      }
      items.sort((a, b) => String(b.at).localeCompare(String(a.at)))
      return { gid, q, items: items.slice(0, limit) }
    },
  }
}
