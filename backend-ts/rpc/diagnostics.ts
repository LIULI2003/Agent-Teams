/**
 * 诊断 RPC（从 server.ts 的 handlers 里拆出，2026-11-25）
 *
 * 三件事：跑一次 `cargo build` 把编译器消息解析成结构化列表、把日志打成 zip、记一条布局痕迹。
 * 它们都用 `spawnSync` 调外部命令，所以把 spawn 做成依赖 —— 单测里能直接喂假输出。
 */
import { existsSync, mkdirSync } from 'node:fs'

type Row = Record<string, unknown>

export interface DiagnosticsRpcDeps {
  ROOT_DIR: string
  resolvePath: (...parts: string[]) => string
  /** 把请求里的目录解析成绝对路径（server.ts 的 buildDirPath） */
  buildDirPath: (body: Row) => string
  runTrace: (msg: string) => void
  /** 注入 node:child_process 的 spawnSync，便于测试 */
  spawn: (cmd: string, args: string[], opts: Row) => { status?: number | null; stdout?: unknown; stderr?: unknown }
}

export function createDiagnosticsRpc(deps: DiagnosticsRpcDeps) {
  // 依赖叫 spawn，函数体里沿用原名 spawnSync（搬出来时少改一处是一处）
  const { ROOT_DIR, resolvePath, buildDirPath, runTrace, spawn: spawnSync } = deps

  return {
    diagnostics: (body) => {
      const dir = buildDirPath(body)
      const isCargo = existsSync(resolvePath(dir, 'Cargo.toml'))
      const cmd = isCargo ? 'cargo' : 'cargo'
      const args = isCargo ? ['build', '--message-format=json'] : ['build']
      const r = spawnSync(cmd, args, {
        cwd: dir,
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 20 * 60 * 1000,
      })
      const raw = `${r.stdout ?? ''}`
      const items: Array<Record<string, unknown>> = []
      for (const line of raw.split('\n')) {
        const t = line.trim()
        if (!t.startsWith('{')) continue
        let v: Record<string, unknown>
        try {
          v = JSON.parse(t) as Record<string, unknown>
        } catch {
          continue
        }
        if (v.reason !== 'compiler-message') continue
        const m = v.message as Record<string, unknown> | undefined
        if (!m) continue
        const spans = Array.isArray(m.spans) ? (m.spans as Array<Record<string, unknown>>) : []
        const span = spans[0] ?? {}
        items.push({
          level: String(m.level ?? ''),
          message: String(m.message ?? ''),
          code: m.code ? String((m.code as Record<string, unknown>).code ?? '') : '',
          file: String(span.file_name ?? ''),
          line: Number(span.line_start ?? 0),
          column: Number(span.column_start ?? 0),
        })
        if (items.length >= 200) break
      }
      return { ok: (r.status ?? -1) === 0, items, count: items.length, dir }
    },

    exportDiagnostics: () => {
      try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        const dir = resolvePath(ROOT_DIR, 'Release/data/diag')
        mkdirSync(dir, { recursive: true })
        const file = resolvePath(dir, `diag-${stamp}.zip`)
        const items: string[] = []
        for (const name of ['run-trace.log', 'ops.log', 'dsh-worker.log']) {
          const src = resolvePath(ROOT_DIR, 'Release/data', name)
          if (existsSync(src)) items.push(src)
        }
        if (!items.length) return { ok: false, error: '没有可导出的日志' }
        const zip = spawnSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path ${items.map((p) => `'${p}'`).join(',')} -DestinationPath '${file}' -Force`], { windowsHide: true })
        if (zip.status !== 0) return { ok: false, error: '打包失败' }
        return { ok: true, path: file }
      } catch (e) {
        return { ok: false, error: String((e as Error)?.message ?? e) }
      }
    },

    diagLayout: (body) => {
      try {
        const d = body.data ?? {}
        runTrace(`layout ${JSON.stringify(d).slice(0, 600)}`)
      } catch {
        /* ignore */
      }
      return { ok: true }
    },
  }
}
