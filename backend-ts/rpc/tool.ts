/**
 * 工具面板的"直接跑一个工具"（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 * 前端「文件 / 工具」页可以不经过模型，直接在某个目录里读写文件、建目录、改名、删除。
 * 所以它是一个**有边界的本地执行器**，边界规则如下（2026-11-25 实测后写准）：
 *
 *   · **破坏性操作必须在 root 内**：写文件 / 建目录 / 改名 / 复制 / 删除 —— 越界直接拒（insideRoot）。
 *     以前只有删除/改名/复制做了校验，`write_file` 能覆盖 root 外的任意文件（能删不能写是自相矛盾的）。
 *   · **读取允许绝对路径**：read_file / list_dir 不限制 —— 文件浏览器要能打开用户在别处选中的文件。
 *     注意这意味着 `/cmd` 的 `tool` 命令能读本机任意文件（见 docs/DECISIONS.md D11）。
 *   · 读文件有 512KB 上限（避免把整个日志/二进制塞回前端）；
 *   · 写操作自动建父目录。
 *
 * 它不依赖 server.ts 的任何状态（不碰数据库、不碰会话），所以能整块搬出来 —— 这也意味着
 * **它可以被单测**：给一个临时目录当 root，验证越界拒绝、大小限制、读写往返。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath, sep as pathSep } from 'node:path'
import { spawnSync } from 'node:child_process'

export function createToolRpc() {
  return {
    tool: (body) => {
      const name = String(body.name ?? '')
      if (!name) return { ok: false, error: 'name 为空' }
      const input = (body.input ?? {}) as Record<string, unknown>
      const root = String(body.root ?? '') || process.cwd()
      const rel = (p: unknown) => {
        const s = String(p ?? '')
        if (!s) return root
        return /^[A-Za-z]:[\\/]/.test(s) ? s : resolvePath(root, s)
      }
      /** 文件区写操作的安全边界：只允许 root 之内（含 root 本身） */
      const insideRoot = (p: string) => {
        const r = resolvePath(root)
        const q = resolvePath(p)
        const prefix = r.endsWith(pathSep) ? r : r + pathSep
        return q === r || q.toLowerCase().startsWith(prefix.toLowerCase())
      }
      let text = ''
      try {
        switch (name) {
          case 'read_file': {
            const p = rel(input.path ?? input.file_path)
            if (!existsSync(p)) {
              text = `Error: File not found: ${p}`
              break
            }
            const st = statSync(p)
            if (st.size > 512 * 1024) {
              text = `Error: File too large (${st.size} bytes > 512KB)`
              break
            }
            text = readFileSync(p, 'utf8')
            break
          }
          case 'write_file': {
            const p = rel(input.path ?? input.file_path)
            if (!insideRoot(p)) {
              text = `Error: 拒绝写入 ${p}（越界）`
              break
            }
            mkdirSync(dirname(p), { recursive: true })
            const content = String(input.content ?? input.text ?? '')
            writeFileSync(p, content, 'utf8')
            text = `Wrote ${content.length} chars to ${p}`
            break
          }
          case 'list_dir': {
            const p = rel(input.path)
            const names = readdirSync(p, { withFileTypes: true })
              .map((d) => (d.isDirectory() ? `${d.name}/` : d.name))
              .sort()
            text = names.join('\n')
            break
          }
          case 'glob_workspace':
          case 'grep_workspace': {
            const pattern = String(input.pattern ?? input.query ?? '')
            const hits: string[] = []
            const walk = (dir: string, depth: number) => {
              if (depth > 6 || hits.length > 200) return
              let names: string[] = []
              try {
                names = readdirSync(dir)
              } catch {
                return
              }
              for (const n of names) {
                if (n === 'node_modules' || n === '.git' || n === 'target') continue
                const p = resolvePath(dir, n)
                let isDir = false
                try {
                  isDir = statSync(p).isDirectory()
                } catch {
                  continue
                }
                if (isDir) {
                  walk(p, depth + 1)
                  continue
                }
                if (name === 'glob_workspace') {
                  if (!pattern || n.includes(pattern.replace(/\*/g, ''))) hits.push(p)
                } else {
                  try {
                    const body2 = readFileSync(p, 'utf8')
                    if (body2.includes(pattern)) hits.push(p)
                  } catch {
                    /* 二进制跳过 */
                  }
                }
              }
            }
            walk(root, 0)
            text = hits.join('\n')
            break
          }
          case 'git_diff': {
            const mode = String(input.mode ?? '').trim()
            const onePath = String(input.path ?? '').trim()
            const args =
              mode === 'staged'
                ? ['diff', '--cached', '--no-ext-diff', '--unified=3']
                : mode === 'head'
                  ? ['diff', 'HEAD', '--no-ext-diff', '--unified=3']
                  : mode === 'worktree'
                    ? ['diff', '--no-ext-diff', '--unified=3']
                    : ['diff', '--stat']
            if (onePath) args.push('--', onePath)
            const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true })
            text = r.error ? `Error: ${String(r.error.message ?? r.error)}` : String(r.stdout ?? '')
            break
          }
          case 'git_status': {
            const r = spawnSync(
              'git',
              ['status', '--porcelain=v1', '--untracked-files=all'],
              { cwd: root, encoding: 'utf8', windowsHide: true },
            )
            text = r.error ? `Error: ${String(r.error.message ?? r.error)}` : String(r.stdout ?? '')
            break
          }
          case 'git_log': {
            const r = spawnSync('git', ['log', '-n', '10', '--oneline'], { cwd: root, encoding: 'utf8', windowsHide: true })
            text = r.error ? `Error: ${String(r.error.message ?? r.error)}` : String(r.stdout ?? '')
            break
          }
          // ── 2026-11-21：文件区右键菜单需要的四个写操作（对齐 VS Code 资源管理器）──
          //   全部限制在 root 之内：越界直接报错，不做任何"顺手"处理。
          case 'mkdir': {
            const p = rel(input.path)
            if (!insideRoot(p)) {
              text = `Error: 越界路径 ${p}`
              break
            }
            mkdirSync(p, { recursive: true })
            text = `Created folder ${p}`
            break
          }
          case 'rename':
          case 'move': {
            const from = rel(input.from ?? input.path ?? input.from_path)
            const to = rel(input.to ?? input.newPath ?? input.to_path)
            if (!insideRoot(from) || !insideRoot(to)) {
              text = 'Error: 越界路径'
              break
            }
            if (!existsSync(from)) {
              text = `Error: 源不存在 ${from}`
              break
            }
            mkdirSync(dirname(to), { recursive: true })
            renameSync(from, to)
            text = `Renamed ${from} -> ${to}`
            break
          }
          case 'copy_path': {
            const from = rel(input.from ?? input.path)
            const to = rel(input.to)
            if (!insideRoot(from) || !insideRoot(to)) {
              text = 'Error: 越界路径'
              break
            }
            if (!existsSync(from)) {
              text = `Error: 源不存在 ${from}`
              break
            }
            mkdirSync(dirname(to), { recursive: true })
            cpSync(from, to, { recursive: true, force: false, errorOnExist: true })
            text = `Copied ${from} -> ${to}`
            break
          }
          case 'delete': {
            const p = rel(input.path)
            const rootAbs = resolvePath(root)
            if (!insideRoot(p) || resolvePath(p) === rootAbs) {
              text = `Error: 拒绝删除 ${p}（越界或是根目录本身）`
              break
            }
            if (!existsSync(p)) {
              text = `Error: 不存在 ${p}`
              break
            }
            rmSync(p, { recursive: true, force: false })
            text = `Deleted ${p}`
            break
          }
          default:
            text = `Error: 未实现的工具 ${name}`
        }
      } catch (e) {
        text = `Error: ${String((e as Error).message ?? e)}`
      }
      return { ok: true, tool: name, text }
    },
  }
}
