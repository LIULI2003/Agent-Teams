/**
 * 团队协作工具（2026-11-22）
 *
 * 给自有引擎（own/engine.ts）提供 board / mail / delegate / task 这一组工具。
 * 有了它，`AT_OWN_ENGINE=1` 才能跑**完整的团队任务**，而不只是单成员聊天。
 *
 * 实现方式：走本机 /cmd RPC，而不是直接调 server.ts 里的内部函数。
 * 理由：
 *   · 这些 handler 都在 `rpc/board.ts` / `server.ts` 里以 RPC 形式存在，
 *     直接调要拿到 db / deps / currentGroupId 一大堆内部状态；
 *   · 走 HTTP 就自动复用它们的**权限检查、组解析、事件落库、看板广播**，
 *     和我们自己的 mcp-delegate.mjs 行为完全一致；
 *   · 本机往返 <1ms，可忽略。
 *
 * ⚠️ 从 mcp-delegate.mjs 抄过来的教训：后端 /cmd 的响应是 { rpcId, ok, value }，
 *    读错字段会让所有工具返回 "undefined"（那边刚踩过）。
 */
import type { AgentTool } from './agent.ts'

export interface TeamToolOptions {
  /** 后端端口（本机） */
  port: number | string
  /** 组 id */
  gid: string
  /** 当前成员名（用于身份：谁发的信、谁领的活） */
  agent: string
  /** 可选：宿主/负责人名（ask_coordinator 用） */
  host?: string
}

async function callCmd(port: number | string, body: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`http://127.0.0.1:${port}/cmd`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = (await res.json()) as Record<string, unknown>
  if (json.error) throw new Error(String(json.error))
  // 后端响应是 { rpcId, ok, value }；兼容 data 以防以后改字段
  if (json.value !== undefined) return json.value
  if (json.data !== undefined) return json.data
  return json.ok === true ? null : undefined
}

function str(v: unknown): string {
  return String(v ?? '')
}
function arr(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : []
}

/** 把结果压成字符串（模型的上下文有限，别把整份 JSON 塞进去） */
function brief(v: unknown, max = 4000): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return String(s ?? '').slice(0, max)
}

export function teamTools(opts: TeamToolOptions): AgentTool[] {
  const { port, gid, agent } = opts
  const call = (cmd: string, extra: Record<string, unknown> = {}) =>
    callCmd(port, { cmd, groupId: gid, parentAgent: agent, ...extra })

  const tools: AgentTool[] = [
    // ── 共享任务板 ────────────────────────────────────────────────
    {
      def: {
        name: 'board_list',
        description: '查看共享任务板：有哪些任务、谁在做、状态如何。开工前先看一眼，避免重复做同一件事。',
        parameters: { type: 'object', properties: {} },
      },
      run: async () => brief(await call('boardList', { who: agent })),
    },
    {
      def: {
        name: 'board_publish',
        description: '把一个新任务发布到共享任务板（给团队其他人认领）。要拆活时用。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '一句话标题' },
            detail: { type: 'string', description: '详细描述' },
            deliverable: { type: 'array', items: { type: 'string' }, description: '交付物路径列表' },
            deps: { type: 'array', items: { type: 'string' }, description: '依赖的任务 id' },
            touch_paths: { type: 'array', items: { type: 'string' }, description: '会改动的文件路径' },
          },
          required: ['title'],
        },
      },
      run: async (a) =>
        brief(
          await call('boardPublish', {
            title: str(a.title),
            detail: str(a.detail),
            deliverable: arr(a.deliverable),
            deps: arr(a.deps),
            touchPaths: arr(a.touch_paths),
            createdBy: agent,
          }),
        ),
    },
    {
      def: {
        name: 'board_claim',
        description: '认领任务板上的一条任务（别人发布的，或你准备开始做的）。',
        parameters: {
          type: 'object',
          properties: { task_id: { type: 'string' } },
          required: ['task_id'],
        },
      },
      run: async (a) => brief(await call('boardClaim', { taskId: str(a.task_id), who: agent })),
    },
    {
      def: {
        name: 'board_update',
        description: '更新任务状态或补一句进展备注。',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string' },
            status: { type: 'string', description: 'todo / doing / done / blocked' },
            note: { type: 'string' },
          },
          required: ['task_id'],
        },
      },
      run: async (a) =>
        brief(await call('boardUpdate', { taskId: str(a.task_id), status: str(a.status), result: str(a.note), who: agent })),
    },

    // ── 信箱 ──────────────────────────────────────────────────────
    {
      def: {
        name: 'mail_send',
        description: '给团队里某个成员发一条消息（异步，对方下轮会看到）。',
        parameters: {
          type: 'object',
          properties: {
            to: { type: 'string', description: '收件人成员名' },
            subject: { type: 'string' },
            body: { type: 'string' },
          },
          required: ['to', 'body'],
        },
      },
      run: async (a) => brief(await call('mailSend', { to: str(a.to), subject: str(a.subject), body: str(a.body), from: agent })),
    },
    {
      def: {
        name: 'mail_read',
        description: '读自己的信箱（有没有人给你发消息）。',
        parameters: { type: 'object', properties: {} },
      },
      run: async () => brief(await call('mailInbox', { agent })),
    },

    // ── 任务状态 ──────────────────────────────────────────────────
    {
      def: {
        name: 'task_progress',
        description: '报告当前任务的进展（干到一半、需要较久时用，避免被当成卡死）。',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string' },
            note: { type: 'string' },
          },
          required: ['note'],
        },
      },
      run: async (a) =>
        brief(await call('delegateProgress', { taskId: str(a.task_id), message: str(a.note), agent })),
    },
    {
      def: {
        name: 'task_complete',
        description:
          '报告任务完成（或失败）。**干完活必须调它**，否则调度器不知道你已经交付。' +
          'evidence 写你实际验证过的证据（跑过的命令、看到的输出）。',
        parameters: {
          type: 'object',
          properties: {
            task_id: { type: 'string' },
            verdict: { type: 'string', description: 'success / fail' },
            summary: { type: 'string', description: '做了什么' },
            deliverable: { type: 'array', items: { type: 'string' }, description: '交付物路径' },
            evidence: { type: 'string', description: '验证证据' },
          },
          required: ['summary'],
        },
      },
      run: async (a) =>
        brief(
          await call('delegateComplete', {
            taskId: str(a.task_id),
            verdict: str(a.verdict) || 'success',
            summary: str(a.summary),
            deliverable: arr(a.deliverable),
            evidence: str(a.evidence),
          }),
        ),
    },

    // ── 派活 / 求助 ───────────────────────────────────────────────
    {
      def: {
        name: 'delegate_to_agent',
        description: '把一件子任务派给另一个成员（会等他做完再回来）。',
        parameters: {
          type: 'object',
          properties: {
            agent: { type: 'string', description: '目标成员名' },
            task: { type: 'string', description: '要他做什么' },
            working_dir: { type: 'string', description: '可选：在哪个目录做' },
          },
          required: ['agent', 'task'],
        },
      },
      run: async (a) =>
        brief(
          await call('delegateCreate', {
            agent: str(a.agent),
            task: str(a.task),
            workingDir: str(a.working_dir),
          }),
        ),
    },
    {
      def: {
        name: 'ask_coordinator',
        description: '向负责人提出一个必须由他决定的问题（问完就结束本回合，等他回信唤醒）。',
        parameters: {
          type: 'object',
          properties: { message: { type: 'string' } },
          required: ['message'],
        },
      },
      run: async (a) => brief(await call('askCoordinator', { from: agent, message: str(a.message), host: opts.host ?? '' })),
    },
  ]

  return tools
}
