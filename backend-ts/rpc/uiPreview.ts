/**
 * 应用设计后的实时预览：真正启动前端 dev server，并把 URL / 日志返回给 UI。
 *
 * 设计原则：
 *   · 不伪造“已搭好”：启动失败就返回失败 + 日志，页面显示错误和重试；
 *   · 一个团队只保留一个预览进程，重复点“实时预览”复用同一个 URL；
 *   · 端口被占就顺延，不抢成员已经跑起来的 dev server；
 *   · 进程输出走 ownShell（后台句柄），HMR 由 dev server 自己负责。
 */
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { ownShell } from '../own/shell.ts'

type Row = Record<string, unknown>
type ShellHandle = Awaited<ReturnType<typeof ownShell.execute>>

export interface UiPreviewRpcDeps {
  currentGroupId: (body: Row) => string
  /** 工作区解析（与任务执行同一套 workspaceFor） */
  workspaceFor: (gid: string, bodyPath: string) => string
  runTrace?: (message: string) => void
}

type PreviewSession = {
  gid: string
  url: string
  port: number
  command: string
  workspace: string
  startedAt: string
  logs: string
  exited: boolean
  handle: ShellHandle
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function freePort(start = 5173, span = 24): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = start
    const tryOne = () => {
      if (port >= start + span) {
        reject(new Error(`端口 ${start}-${start + span - 1} 都被占用`))
        return
      }
      const server = createServer()
      server.unref()
      server.once('error', () => {
        port += 1
        tryOne()
      })
      server.listen({ host: '127.0.0.1', port }, () => {
        const picked = (server.address() as { port?: number } | null)?.port ?? port
        server.close(() => resolve(picked))
      })
    }
    tryOne()
  })
}

function devScriptOf(workspace: string): { command: string; error: string } {
  const pkgFile = join(workspace, 'package.json')
  if (!existsSync(pkgFile)) {
    return { command: '', error: '工作区没有 package.json，无法启动 dev server' }
  }
  let pkg: Record<string, unknown> = {}
  try {
    pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as Record<string, unknown>
  } catch {
    return { command: '', error: 'package.json 不是合法 JSON' }
  }
  const scripts = (pkg.scripts ?? {}) as Record<string, string>
  if (scripts.dev) return { command: 'dev', error: '' }
  if (scripts.start) return { command: 'start', error: '' }
  return { command: '', error: 'package.json 没有 dev/start 脚本' }
}

export function createUiPreviewRpc(deps: UiPreviewRpcDeps) {
  const sessions = new Map<string, PreviewSession>()

  function readLogs(session: PreviewSession): string {
    try {
      const read = session.handle.readOutput()
      if (read.output) session.logs = `${session.logs}${read.output}`.slice(-48_000)
    } catch {
      /* 进程已退出 */
    }
    return session.logs
  }

  async function start(gid: string, body: Row): Promise<Record<string, unknown>> {
    const workspace = deps.workspaceFor(gid, String(body.workspacePath ?? ''))
    const existing = sessions.get(gid)
    if (existing) {
      const logs = readLogs(existing)
      if (!existing.exited) {
        return {
          ok: true,
          url: existing.url,
          port: existing.port,
          command: existing.command,
          workspace: existing.workspace,
          logs: logs.slice(-6000),
          reused: true,
        }
      }
      sessions.delete(gid)
    }
    const picked = devScriptOf(workspace)
    if (picked.error) {
      return { ok: false, error: picked.error, logs: '', workspace }
    }
    let port = 0
    try {
      port = await freePort(Number(body.port) > 0 ? Number(body.port) : 5173)
    } catch (error) {
      return { ok: false, error: String((error as Error)?.message ?? error), logs: '', workspace }
    }
    const command = `npm run ${picked.command} -- --host 127.0.0.1 --port ${port}`
    let handle: ShellHandle
    try {
      handle = await ownShell.execute(
        ownShell.resolve({
          command,
          description: 'UI 设计实时预览 dev server',
          workdir: workspace,
          timeoutMs: 30 * 60_000,
        }),
      )
    } catch (error) {
      return {
        ok: false,
        error: `启动 dev server 失败：${String((error as Error)?.message ?? error)}`,
        logs: '',
        workspace,
        command,
      }
    }
    const session: PreviewSession = {
      gid,
      url: '',
      port,
      command,
      workspace,
      startedAt: new Date().toISOString(),
      logs: '',
      exited: false,
      handle,
    }
    sessions.set(gid, session)
    void handle.done.then(() => {
      session.exited = true
    })
    const deadline = Date.now() + Math.max(8_000, Number(process.env.AT_UI_PREVIEW_START_MS ?? 45_000))
    while (Date.now() < deadline) {
      const logs = readLogs(session)
      const match = logs.match(/https?:\/\/(?:localhost|127\.0\.0\.1):(\d{2,5})[^\s"'）)】\]]*/i)
      if (match) {
        session.url = match[0]
        deps.runTrace?.(`ui-preview started gid=${gid} url=${session.url}`)
        return {
          ok: true,
          url: session.url,
          port: session.port,
          command,
          workspace,
          logs: logs.slice(-6000),
        }
      }
      if (session.exited) {
        return {
          ok: false,
          url: '',
          port,
          command,
          workspace,
          logs: logs.slice(-6000),
          error: `dev server 启动后退出（端口 ${port}）`,
        }
      }
      await sleep(500)
    }
    readLogs(session)
    deps.runTrace?.(`ui-preview timeout gid=${gid} port=${port}`)
    return {
      ok: false,
      url: `http://127.0.0.1:${port}/`,
      port,
      command,
      workspace,
      logs: session.logs.slice(-6000),
      error: '启动超时，dev server 可能仍在编译；可点重试或直接打开地址',
    }
  }

  return {
    async uiDesignStartPreview(body: Row) {
      const gid = deps.currentGroupId(body)
      if (!gid) throw new Error('还没有选中会话')
      return start(gid, body)
    },

    uiDesignPreviewStatus(body: Row) {
      const gid = deps.currentGroupId(body)
      const session = sessions.get(gid)
      if (!session) return { ok: false, error: '还没有启动预览', logs: '' }
      return {
        ok: !session.exited,
        url: session.url,
        port: session.port,
        command: session.command,
        workspace: session.workspace,
        startedAt: session.startedAt,
        logs: readLogs(session).slice(-6000),
        exited: session.exited,
      }
    },

    uiDesignStopPreview(body: Row) {
      const gid = deps.currentGroupId(body)
      const session = sessions.get(gid)
      if (!session) return { ok: true, stopped: false }
      try {
        session.handle.kill('abort')
      } catch {
        /* 已经退出 */
      }
      sessions.delete(gid)
      deps.runTrace?.(`ui-preview stopped gid=${gid}`)
      return { ok: true, stopped: true }
    },
  }
}
