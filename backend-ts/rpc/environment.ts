/**
 * 环境 / 资源清单 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 * 四个只读查询，回答"这台机器上有什么"：技能目录、插件目录、模块用量、MCP 服务器。
 * 它们都只读文件系统 + settings，不写库、不跑编排，所以没有理由挤在 3,400 行的
 * handlers 里。路径根和"读设置"由调用方注入，模块自己只依赖 node:fs。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'

type Row = Record<string, unknown>

export interface EnvironmentRpcDeps {
  ROOT_DIR: string
  resolvePath: (...parts: string[]) => string
  /** 技能目录列表（server.ts 里的 skillRoots()） */
  skillRoots: () => string[]
  /** 读 settings 表的一项（没有则 null） */
  setting: (key: string) => string | null | undefined
  /** 当前注册了多少个 RPC（modules 面板要展示；原来直接读 handlers，搬出来必须注入） */
  handlerCount: () => number
}

export function createEnvironmentRpc(deps: EnvironmentRpcDeps) {
  const { ROOT_DIR, resolvePath, skillRoots, setting, handlerCount } = deps

  return {
    skillList: () => {
      const items: Array<{ name: string; desc: string; from: string }> = []
      const seen = new Set<string>()
      for (const root of skillRoots()) {
        let entries: Array<{ name: string; isDir: boolean }> = []
        try {
          entries = readdirSync(root, { withFileTypes: true }).map((d) => ({ name: d.name, isDir: d.isDirectory() }))
        } catch {
          continue
        }
        for (const d of entries) {
          if (!d.isDir) continue
          if (d.name.startsWith('_') || d.name.startsWith('.')) continue // _archive 之类不列
          const key = d.name.toLowerCase()
          if (seen.has(key)) continue
          seen.add(key)
          let desc = ''
          try {
            const md = readFileSync(resolvePath(root, d.name, 'SKILL.md'), 'utf8')
            const m = md.match(/^#\s+(.+)$/m)
            const fm = md.match(/^description:\s*(.+)$/m)
            desc = String((fm && fm[1]) || (m && m[1]) || '').trim().slice(0, 60)
          } catch {
            /* 没有 SKILL.md 就不列（选了也没内容） */
            continue
          }
          items.push({ name: d.name, desc, from: root })
        }
      }
      return { items: items.sort((a, b) => a.name.localeCompare(b.name)), roots: skillRoots() }
    },

    plugins: () => {
      const dataDir = resolvePath(ROOT_DIR, 'Release/data')
      const dir = resolvePath(dataDir, 'plugins')
      mkdirSync(dir, { recursive: true })
      const roots = [dir]
      if (process.env.USERPROFILE) roots.push(resolvePath(process.env.USERPROFILE, '.claw/plugins'))
  
      const items: Array<Record<string, unknown>> = []
      for (const root of roots) {
        let names: string[] = []
        try {
          names = readdirSync(root)
        } catch {
          continue
        }
        for (const entry of names) {
          const dirPath = resolvePath(root, entry)
          let isDir = false
          try {
            isDir = statSync(dirPath).isDirectory()
          } catch {
            isDir = false
          }
          if (!isDir) continue
          for (const rel of ['.claw-plugin/plugin.json', '.claude-plugin/plugin.json', 'plugin.json']) {
            // Rust 的 PathBuf::join 对含正斜杠的相对路径会保留正斜杠，这里照抄
            const manifest = `${dirPath}\\${rel}`
            if (!existsSync(resolvePath(dirPath, rel))) continue
            let v: Record<string, unknown> = {}
            try {
              const parsed = JSON.parse(readFileSync(resolvePath(dirPath, rel), 'utf8'))
              v = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
            } catch {
              v = {}
            }
            const tools = Array.isArray(v.tools) ? (v.tools as unknown[]).length : 0
            items.push({
              name: typeof v.name === 'string' && v.name ? v.name : entry,
              version: typeof v.version === 'string' ? v.version : '',
              tools,
              path: dirPath,
              manifest,
              valid: typeof v === 'object' && v !== null,
            })
            break
          }
        }
      }
      return { dir, items }
    },

    modules: async () => {
      const dataDir = resolvePath(ROOT_DIR, 'Release/data')
      const sessDir = resolvePath(dataDir, 'sessions')
      let sessFiles = 0
      try {
        sessFiles = readdirSync(sessDir).filter((f) => f.endsWith('.json')).length
      } catch {
        sessFiles = 0
      }
      const hooksCfg = setting('hooks') ?? ''
      const mcpCfg = setting('mcp_servers') ?? ''
      let mcpCount = 0
      try {
        const parsed = JSON.parse(mcpCfg)
        mcpCount = Array.isArray(parsed) ? parsed.length : parsed && typeof parsed === 'object' ? Object.keys(parsed).length : 0
      } catch {
        mcpCount = 0
      }
      const telemetryFile = resolvePath(dataDir, 'telemetry.jsonl')
      let events = 0
      try {
        events = readFileSync(telemetryFile, 'utf8')
          .split('\n')
          .filter((l) => l.trim() !== '').length
      } catch {
        events = 0
      }
      // 插件目录：data/plugins、.claw/plugins（当前目录）、~/.claw/plugins
      const pluginRoots = [resolvePath(dataDir, 'plugins'), resolvePath('.claw/plugins')]
      if (process.env.USERPROFILE) pluginRoots.push(resolvePath(process.env.USERPROFILE, '.claw/plugins'))
      const found: Array<{ name: string; path: string }> = []
      for (const root of pluginRoots) {
        let names: string[] = []
        try {
          names = readdirSync(root)
        } catch {
          continue
        }
        for (const entry of names) {
          const dirPath = resolvePath(root, entry)
          const hasManifest =
            existsSync(resolvePath(dirPath, '.claw-plugin/plugin.json')) ||
            existsSync(resolvePath(dirPath, '.claude-plugin/plugin.json'))
          if (hasManifest) found.push({ name: entry, path: dirPath })
        }
      }
  
      // commands 计数：直接数本地已实现的命令（Rust 下线后不再有遗留后端可问）
      const commandCount = handlerCount()
  
      return {
        session: { enabled: true, files: sessFiles, dir: sessDir },
        plugins: { enabled: found.length > 0, found, dir: resolvePath(dataDir, 'plugins') },
        telemetry: { enabled: events > 0, events, note: '他的 JsonlTelemetrySink' },
        hooks: { enabled: hooksCfg.trim() !== '', configured: hooksCfg.trim() !== '' },
        mcp: { enabled: mcpCount > 0, servers: mcpCount },
        commands: { enabled: true, count: commandCount, note: '他的命令表 + 「/」建议面板' },
        sdk: { enabled: false, note: '保留未使用' },
        mock: { enabled: process.env.AT_MOCK !== undefined, note: '启动加 --mock 启用' },
        // 2026-11-25：这里原本写死 'inlined'（own 引擎当年就在本进程内），
        // 现在只剩 DSH 一条通道，如实报 'dsh'。
        engine: 'dsh',
      }
    },
  }
}
