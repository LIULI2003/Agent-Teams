/**
 * 团队协作工具（2026-11-22；2026-11-24 补齐到 23 个；2026-11-26 加 recruit_agent 到 24 个；
 * 2026-11-29 加 Uiverse 搜索/读取到 26 个）
 *
 * 给 DSH 运行时（own/dshRuntime.ts）提供 board / mail / delegate / task / 服务 / 终端
 * 这一整组工具。DSH 通过 `extraTools` 把它们注册进 agent 的 scoped 工具层。
 *
 * 实现方式：走本机 /cmd RPC，而不是直接调 server.ts 里的内部函数。
 * 理由：
 *   · 这些 handler 都在 `rpc/board.ts` / `rpc/file.ts` / `rpc/terminal.ts` / server.ts 里
 *     以 RPC 形式存在，直接调要拿到 db / deps / currentGroupId 一大堆内部状态；
 *   · 走 HTTP 就自动复用它们的**权限检查、组解析、事件落库、看板广播**；
 *   · 本机往返 <1ms，可忽略。
 *
 * 2026-11-24：原来的 `mcp-delegate.mjs`（23 个工具的 stdio MCP server）已经没有进程
 * 去 spawn 了 —— 唯一的 spawner 是 inproc，随通道收敛一起删了。这里把它多出来的 13 个
 * 工具（delegation 查询/取消、board_wait、smoke、service、terminal 六件套）逐个搬进来，
 * 然后删掉那个 823 行的 MCP server：工具面从此只有一份。
 *
 * ⚠️ 后端 /cmd 的响应是 { rpcId, ok, value }，读错字段会让所有工具返回 "undefined"。
 */
import type { AgentTool } from './toolTypes.ts'

export interface TeamToolOptions {
  /** 后端端口（本机） */
  port: number | string
  /** 组 id */
  gid: string
  /** 当前成员名（用于身份：谁发的信、谁领的活） */
  agent: string
  /** 可选：宿主/负责人名（ask_coordinator 用） */
  host?: string
  /**
   * 可选：当前任务 id（ask_coordinator 用）。
   * 不带的话，负责人回答后系统只会投一封信，不会重开任务/唤醒整轮。
   */
  taskId?: string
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

    // ── Uiverse 真实组件 ───────────────────────────────────────────
    {
      def: {
        name: 'uiverse_search',
        description:
          '搜索本地缓存的 Uiverse 社区组件（按钮、卡片、输入框、加载动画等）。' +
          '每条结果带视觉适配分：适配分低的（多色、渐变、动画、重投影、依赖外部资源）不要直接搬进项目。' +
          '返回的是摘要，拿到组件 id 后再用 uiverse_get 读取原 HTML/CSS。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '用途或视觉关键词，例如 primary button、card、spinner' },
            category: {
              type: 'string',
              description: '可选分类：Buttons / Cards / Inputs / Forms / loaders / Toggle-switches / Checkboxes / Radio-buttons / Tooltips / Notifications / Patterns',
            },
            tags: { type: 'array', items: { type: 'string' }, description: '可选标签，需全部匹配' },
            limit: { type: 'number', description: '最多返回多少条摘要，默认 12，最高 40' },
          },
        },
      },
      run: async (a) =>
        brief(
          await call('uiverseSearch', {
            query: str(a.query),
            category: str(a.category),
            tags: arr(a.tags),
            limit: Math.max(1, Math.min(40, Number(a.limit) || 12)),
          }),
        ),
    },
    {
      def: {
        name: 'uiverse_get',
        description:
          '读取一个 Uiverse 组件的真实 HTML、CSS、作者、许可证、来源和视觉适配画像。' +
          '社区组件只是参考：落到项目里必须改写成本项目的色板与层级，去掉渐变/动画/外部资源，' +
          '不得引入新的 UI 库；也不要用视觉近似组件顶替真实代码。',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string', description: 'uiverse_search 返回的组件 id' } },
          required: ['id'],
        },
      },
      run: async (a) => brief(await call('uiverseGet', { id: str(a.id) }), 16_000),
    },

    {
      def: {
        name: 'dawnui_search',
        description:
          '搜索本地缓存的 DawnUI 社区组件（8 个合集、10 种类型：按钮、开关、滑块、输入、菜单、列表、加载、状态、文字、图表）。' +
          '结果带视觉适配分：适配分低的（多色、渐变、动画、重投影）不要直接搬进项目。' +
          '注意：DawnUI 仅限非商业用途，商业交付（含客户项目）必须先取得作者许可。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '用途或视觉关键词，例如 slider、menu、status、仪表盘' },
            setId: {
              type: 'string',
              description: '可选合集：04 弹性 / 05 瞬间 / 06 机制 / 07 仪器 / 08 精简 / 09 仪表盘 / 11 构件 / 12 构件',
            },
            type: { type: 'string', description: '可选类型：buttons / toggles / sliders / inputs / menus / lists / loaders / status / text / charts' },
            limit: { type: 'number', description: '最多返回多少条摘要，默认 12，最高 40' },
          },
        },
      },
      run: async (a) =>
        brief(
          await call('dawnuiSearch', {
            query: str(a.query),
            setId: str(a.setId),
            type: str(a.type),
            limit: Math.max(1, Math.min(40, Number(a.limit) || 12)),
          }),
        ),
    },
    {
      def: {
        name: 'dawnui_get',
        description:
          '读取一个 DawnUI 组件的真实代码、样式、来源、许可与视觉适配画像，并给出可直接运行的单文件。' +
          '社区组件只是参考：落到项目里必须改写成本项目的色板与层级，去掉渐变/动画/外部资源，不得引入新的 UI 库。' +
          '许可提醒：DawnUI 仅限非商业用途；商业交付（含客户项目）须先取得作者许可，否则只可参考思路自行实现。',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string', description: 'dawnui_search 返回的组件 id（例如 07/01）' } },
          required: ['id'],
        },
      },
      run: async (a) => brief(await call('dawnuiGet', { id: str(a.id) }), 20_000),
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
        name: 'recruit_agent',
        description:
          '项目中途缺人时，从本机 AI 里拉一个进团队（可指定角色）。' +
          '按任务需要选人即可，不必知道对方"擅长什么"；角色写清、契约写死，谁做都按同一份标准验收。' +
          '拉完立刻用 delegate_to_agent 把活交给他；他下一轮会带着这个角色和团队名册。' +
          '不需要等负责人重新规划。',
        parameters: {
          type: 'object',
          properties: {
            agent: { type: 'string', description: 'AI 名字（从本机 AI 清单里选）' },
            role: { type: 'string', description: '角色：前端 / 后端 / 测试…（建议写，身份会贯穿项目）' },
          },
          required: ['agent'],
        },
      },
      run: async (a) =>
        brief(await call('recruitMember', { agentName: str(a.agent), role: str(a.role) })),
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
      run: async (a) =>
        brief(
          await call('askCoordinator', {
            from: agent,
            message: str(a.message),
            host: opts.host ?? '',
            taskId: opts.taskId ?? '',
          }),
        ),
    },

    // ── 委派结果查询 / 取消 ───────────────────────────────────────
    {
      def: {
        name: 'get_delegation_status',
        description:
          '按 delegate_to_agent 返回的 task_id 收集结果。把多个 id 一起传就是一次收取整个 fan-out。' +
          '返回 { tasks: [{ task_id, status, result, progress }] }；status ∈ running/completed/failed/canceled。' +
          'wait_ms 省略则不阻塞（快照）；传正数最多阻塞那么久（上限 60000）；传 0 一直等到有结果。',
        parameters: {
          type: 'object',
          properties: {
            task_ids: { type: 'array', items: { type: 'string' }, description: '一个或多个 task_id' },
            wait_ms: { type: 'number', description: '可选：等待毫秒数，0 表示一直等' },
          },
          required: ['task_ids'],
        },
      },
      run: async (a) =>
        brief(
          await call('delegateStatus', {
            taskIds: arr(a.task_ids),
            waitMs: typeof a.wait_ms === 'number' ? a.wait_ms : undefined,
          }),
        ),
    },
    {
      def: {
        name: 'cancel_delegation',
        description: '按 task_id 停止一个还在跑的子任务（不再需要它的结果时才用）。',
        parameters: {
          type: 'object',
          properties: { task_id: { type: 'string' } },
          required: ['task_id'],
        },
      },
      run: async (a) => brief(await call('delegateCancel', { taskId: str(a.task_id) })),
    },

    // ── 看板等待（不要用 sleep 轮询）────────────────────────────────
    {
      def: {
        name: 'board_wait',
        description:
          '等任务板或信箱的下一批变化。不要用 sleep 轮询：传上次返回的 after，' +
          '最多等 timeout_ms（最高 30 秒）。超时会返回 changed=false，你可以继续干别的或再看 board_list。',
        parameters: {
          type: 'object',
          properties: {
            after: { type: 'number', description: '可选：上次返回的 lastEventId；第一次传 0' },
            timeout_ms: { type: 'number', description: '可选：最长等待毫秒数，默认 20000，最高 30000' },
          },
        },
      },
      run: async (a) =>
        brief(
          await call('boardWait', {
            after: typeof a.after === 'number' ? a.after : 0,
            timeoutMs: typeof a.timeout_ms === 'number' ? a.timeout_ms : 20000,
          }),
        ),
    },

    // ── 功能验收（起服务 → 等端口 → 打探针 → 杀进程）────────────────
    {
      def: {
        name: 'run_smoke',
        description:
          '跑一次功能验收：起服务 → 等端口 → 打探针 → 杀进程 → 写 tests/last-run.json。' +
          '改完接口/页面后用它自检，比"看起来没问题"可信。',
        parameters: {
          type: 'object',
          properties: {
            port: { type: 'number', description: '可选：期望的端口' },
            skip_build: { type: 'boolean', description: '可选：跳过构建（已经构建过时）' },
          },
        },
      },
      run: async (a) => {
        const d = (await call('smokeRun', {
          port: typeof a.port === 'number' ? a.port : undefined,
          skipBuild: a.skip_build === true,
        })) as any
        const r = d ?? {}
        return brief({
          ok: r.ok === true,
          started: r.started === true,
          port: r.port,
          ms: r.ms,
          error: r.error || '',
          steps: (r.steps || []).map((s: any) => `${s.ok ? 'OK' : 'FAIL'} ${s.name} ${s.ms}ms`),
          probes: (r.probes || []).map(
            (p: any) =>
              `${p.ok ? 'OK' : 'FAIL'} ${p.method} ${p.path} → ${p.status}（期望 ${p.expect}）${
                p.detail ? ' ' + String(p.detail).slice(0, 120) : ''
              }`,
          ),
          reportPath: r.reportPath,
          logPath: r.logPath,
        })
      },
    },

    // ── 后台服务（绕开沙箱 EPERM；底层走 App 的 fileRun）──────────────
    {
      def: {
        name: 'start_service',
        description:
          '在后台起服务（npm run dev / mvn spring-boot:run 之类）。' +
          '起完用 service_status 看日志，确认出现 "Local: http://localhost:端口" 或端口监听，' +
          '再把访问地址告诉用户。',
        parameters: {
          type: 'object',
          properties: {
            dir: { type: 'string', description: '可选：在哪个子目录起（默认工作区根）' },
          },
        },
      },
      run: async (a) => {
        const d = (await call('fileRun', { path: str(a.dir) })) as any
        return brief({
          ok: d?.ok === true,
          pid: d?.pid ?? null,
          items: (d?.items || []).map((x: any) => `${x.label} (pid ${x.pid})`),
          error: d?.error || '',
          next:
            d?.ok === true
              ? '服务已在后台起了。下一步用 service_status 看日志，确认端口监听后再告诉用户访问地址。'
              : '起服务失败：看 error。常见原因是没有 package.json/pom.xml（用 dir 指定子目录）、或依赖没装（先 npm install）。',
        })
      },
    },
    {
      def: {
        name: 'service_status',
        description: '看后台服务的状态与日志尾部（每个服务只回最后 2000 字符）。',
        parameters: { type: 'object', properties: {} },
      },
      run: async () => {
        const d = (await call('runStatus', {})) as any
        const items = (d?.items || []).map((x: any) => ({
          label: x.label,
          pid: x.pid,
          alive: x.alive === true,
          log: x.log,
          size: x.size,
          tail: String(x.tail || '').slice(-2000),
        }))
        return brief({ ok: d?.ok === true, count: items.length, items })
      },
    },
    {
      def: {
        name: 'stop_service',
        description: '停掉本组所有后台服务（连同子进程）。',
        parameters: { type: 'object', properties: {} },
      },
      run: async () => brief(await call('fileStop', {})),
    },

    // ── 持久终端（照 DSH 的 dsh-tool-terminal）──────────────────────
    {
      def: {
        name: 'terminal_open',
        description: '开一个持久终端（cwd 跨命令保留、环境变量保留）。适合要连续敲多条命令的调试。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '可选：给这个终端起个名字' },
            cwd: { type: 'string', description: '可选：工作目录（默认工作区根）' },
          },
        },
      },
      run: async (a) =>
        brief(await call('terminalOpen', { agent, name: str(a.name), cwd: str(a.cwd) })),
    },
    {
      def: {
        name: 'terminal_send',
        description:
          '往持久终端里敲一条命令并等输出（默认等到安静为止）。' +
          'run_in_background 用于启动不会退出的进程（dev server 之类）。',
        parameters: {
          type: 'object',
          properties: {
            session_id: { type: 'string' },
            text: { type: 'string', description: '要执行的命令（单行）' },
            run_in_background: { type: 'boolean' },
            silence_ms: { type: 'number', description: '可选：多久没新输出算结束' },
            timeout_ms: { type: 'number', description: '可选：最长等多久' },
          },
          required: ['session_id', 'text'],
        },
      },
      run: async (a) =>
        brief(
          await call('terminalSend', {
            agent,
            sessionId: str(a.session_id),
            text: str(a.text),
            runInBackground: a.run_in_background === true,
            silenceMs: typeof a.silence_ms === 'number' ? a.silence_ms : undefined,
            timeoutMs: typeof a.timeout_ms === 'number' ? a.timeout_ms : undefined,
          }),
        ),
    },
    {
      def: {
        name: 'terminal_read',
        description: '读持久终端的当前输出（不敲命令）。',
        parameters: {
          type: 'object',
          properties: { session_id: { type: 'string' } },
          required: ['session_id'],
        },
      },
      run: async (a) => brief(await call('terminalRead', { agent, sessionId: str(a.session_id) })),
    },
    {
      def: {
        name: 'terminal_signal',
        description: '给持久终端里的进程发信号（SIGINT 中断、SIGTERM 结束）。',
        parameters: {
          type: 'object',
          properties: {
            session_id: { type: 'string' },
            signal: { type: 'string', description: 'SIGINT / SIGTERM / SIGKILL' },
          },
          required: ['session_id'],
        },
      },
      run: async (a) =>
        brief(await call('terminalSignal', { agent, sessionId: str(a.session_id), signal: str(a.signal) || 'SIGINT' })),
    },
    {
      def: {
        name: 'terminal_close',
        description: '关掉持久终端（连同里面的进程）。',
        parameters: {
          type: 'object',
          properties: { session_id: { type: 'string' } },
          required: ['session_id'],
        },
      },
      run: async (a) => brief(await call('terminalClose', { agent, sessionId: str(a.session_id) })),
    },
    {
      def: {
        name: 'terminal_list',
        description: '列出当前组成员开着的持久终端。',
        parameters: { type: 'object', properties: {} },
      },
      run: async () => brief(await call('terminalList', { agent })),
    },
  ]

  return tools
}
