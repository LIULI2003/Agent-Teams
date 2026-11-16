#!/usr/bin/env node
/**
 * agentteams-mcp —— 给团队里的 AI 用的委派工具（参考 codeg 的 codeg-mcp 设计）。
 *
 * 传输：stdio + JSON-RPC（MCP 标准），由 dsh 的 mcp-client 插件拉起。
 * 后端：所有动作通过本机 HTTP /cmd 打回 Node 后端（AT_TS_PORT 指定端口）。
 *
 * 工具：
 *   delegate_to_agent(agent, task, working_dir?)   异步派活，立刻返回 task_id
 *   get_delegation_status(task_ids[], wait_ms?)    轮询 / 阻塞收集结果
 *   task_progress(task_id, message)                汇报进度（写到工单与记忆池）
 *   task_complete(task_id, verdict, summary)       汇报结论
 *   cancel_delegation(task_id)                     取消
 *
 * ── 共享任务板 + 信箱（2026-11-04 新增）─────────────────────
 *   board_list(who?)                    看板上有什么活（待领 / 我领的）
 *   board_claim(task_id)                认领一张待领的任务卡（原子，不会两个人领到同一张）
 *   board_update(task_id, status, result)更新任务卡状态与结论
 *   mail_send(to, subject, body)        给另一个成员发消息（to='*' 是广播）
 *   mail_read(limit?)                   收信箱（增量，只给没读过的）
 *
 * 刻意不依赖任何 npm 包：只用 node 内置模块，避免 vendor 依赖问题。
 */

const PORT = process.env.AT_TS_PORT || '47822'
const HOST = process.env.AT_TS_HOST || '127.0.0.1'
const GID = process.env.AT_GID || ''
const PARENT = process.env.AT_PARENT_AGENT || ''

/** 我是谁 —— 身份由启动这个 MCP 进程时注入的环境变量决定 */
const ME = process.env.AT_AGENT_NAME || PARENT || 'unknown'

const TOOLS = [
  {
    name: 'delegate_to_agent',
    description:
      '把一个自包含的子任务派给团队里的另一个 AI。异步：立刻返回 task_id，对方在独立会话里继续跑，' +
      '你可以在同一轮里并发派多个，然后用 get_delegation_status 一次性收取结果。' +
      '对方看不到当前对话，所以 task 必须自带全部信息（目标、文件路径、约束、验收方式）。',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', description: '接活的成员名，例如 deepseek / Qwen / kimi / GLM' },
        task: { type: 'string', description: '完整、自包含的任务描述（对方看不到本对话）' },
        working_dir: { type: 'string', description: '可选：子任务的工作目录，默认继承当前会话的工作区' },
      },
      required: ['agent', 'task'],
    },
  },
  {
    name: 'get_delegation_status',
    description:
      '按 delegate_to_agent 返回的 task_id 收集结果。把多个 id 一起传就是一次收取整个 fan-out。' +
      '返回 { tasks: [{ task_id, status, result, progress }] }；status ∈ running/completed/failed/canceled。' +
      'wait_ms 省略则不阻塞（快照）；传正数最多阻塞那么久（上限 60000）；传 0 一直等到有结果。',
    inputSchema: {
      type: 'object',
      properties: {
        task_ids: { type: 'array', items: { type: 'string' }, description: '一个或多个 task_id' },
        wait_ms: { type: 'number', description: '可选：等待毫秒数，0 表示一直等' },
      },
      required: ['task_ids'],
    },
  },
  {
    name: 'task_progress',
    description: '汇报一句进度（会显示在工单与泳道卡片上，让用户实时看到你在做什么）。不阻塞。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: '你在执行的任务 id（可省略，省略时按当前成员名找）' },
        message: { type: 'string', description: '一句话进度，例如「依赖装完，开始跑测试」' },
      },
      required: ['message'],
    },
  },
  {
    name: 'task_complete',
    description:
      '汇报最终结论，只调一次。verdict: success（完成可验） / needs_review（能跑但需要人看一眼） / blocked（做不下去）。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: '任务 id（可省略）' },
        verdict: { type: 'string', enum: ['success', 'needs_review', 'blocked'] },
        summary: { type: 'string', description: '简短结论：改了什么、哪里需要复核' },
        deliverable: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：显式交付物（相对路径），让验收知道该看哪些文件',
        },
        evidence: {
          type: 'string',
          description: '可选：验证证据（命令、测试结果、截图路径）',
        },
      },
      required: ['verdict', 'summary'],
    },
  },
  {
    name: 'cancel_delegation',
    description: '按 task_id 停止一个还在跑的子任务（不再需要它的结果时才用）。',
    inputSchema: {
      type: 'object',
      properties: { task_id: { type: 'string' } },
      required: ['task_id'],
    },
  },

  // ── 共享任务板 ──

  {
    name: 'board_publish',
    description:
      '往共享任务板上发布一张新任务卡。**通常不用你发** —— 负责人派活时已经自动上板了。' +
      '只有在你发现了一个没人认领的新活、且它确实是团队该做的事时才用。' +
      '发了之后任何成员都能 board_claim 领走。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '一句话说清要做什么' },
        detail: { type: 'string', description: '可选：补充说明（背景、约束、验收标准）' },
        deliverable: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：交付物文件名列表（相对工作目录）',
        },
        deps: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：依赖的任务卡 id',
        },
        touch_paths: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：这张卡会改哪些文件/目录（相对工作区）。两个在做的卡碰同一批文件会提醒',
        },
      },
      required: ['title'],
    },
  },
  {
    name: 'board_list',
    description:
      '看共享任务板：整个组在干什么。有两种看法 —— 默认返回「待领的」和「我领的」。' +
      '**任务卡是团队共享的**：如果你看到一个待领的活没人做，你可以直接 board_claim 领走，' +
      '不用等负责人派。所有成员看到的是同一块板子。',
    inputSchema: {
      type: 'object',
      properties: {
        who: { type: 'string', description: '可选：看某个成员的活（默认看自己的）' },
        limit: { type: 'number', description: '可选：最多返回多少张卡（默认 20）' },
      },
    },
  },
  {
    name: 'board_claim',
    description:
      '认领一张待领的任务卡。**原子操作**：如果别人同一刻也在领，只有一个能领到，' +
      '另一个会收到「已被 X 领走」。领到之前先看 board_list 里这张卡的 detail 和 deliverable，' +
      '确认自己做得了再领 —— 领了就得做。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: '要领的任务卡 id' },
        expected_revision: {
          type: 'number',
          description: '可选：你从 board_list 看到的 revision。不传则用当前 revision（仍防并发）',
        },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'board_update',
    description:
      '更新任务卡的状态与结论。status: done（做完了）/ blocked（做不下去，卡在哪写进 result）。' +
      '注意：**你干完活直接说就行，不必非调这个工具** —— 你的最后一条回复就是报告。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: '任务卡 id' },
        status: { type: 'string', enum: ['done', 'blocked'] },
        result: { type: 'string', description: '结论：改了什么、产出在哪儿' },
        expected_revision: {
          type: 'number',
          description: '可选：你从 board_list 看到的 revision；别人先改过就会拒绝',
        },
      },
      required: ['task_id', 'status'],
    },
  },
  {
    name: 'board_wait',
    description:
      '等任务板或信箱的下一批变化。不要用 sleep 轮询：传上次返回的 after，' +
      '最多等 timeout_ms（最高 30 秒）。超时会返回 changed=false，你可以继续干别的或再看 board_list。',
    inputSchema: {
      type: 'object',
      properties: {
        after: {
          type: 'number',
          description: '可选：上次返回的 lastEventId；第一次传 0',
        },
        timeout_ms: {
          type: 'number',
          description: '可选：最长等待毫秒数，默认 20000，最高 30000',
        },
      },
    },
  },

  // ── 信箱 ──

  {
    name: 'mail_send',
    description:
      '给团队里的另一个成员发消息 —— 不必经过负责人转述。' +
      "to 填成员名（例如 deepseek / Qwen / kimi / GLM）；to='*' 是给全组广播。" +
      '典型用法：前端发现后端字段对不上，直接问后端，不用等用户手动转述。',
    inputSchema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: "收件成员名；'*' 或留空表示广播给全组" },
        subject: { type: 'string', description: '一句话标题' },
        body: { type: 'string', description: '正文：说清楚你要什么、需要对方回什么' },
      },
      required: ['body'],
    },
  },
  {
    name: 'mail_read',
    description:
      '收信箱：读别人给你留的、还没读过的消息（增量，读过的不再重复给）。' +
      '每轮开头你的提示里也会带一份最新的，这里是想提前拿、或者想看全量时用。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '可选：最多取几条（默认 10）' },
      },
    },
  },
]

/** 这个会话是不是直聊？直聊不该有团队工具（团队工具描述会让模型以为自己是团队一员） */
let groupKindCache = null
async function isDirectChat() {
  if (groupKindCache !== null) return groupKindCache
  try {
    const data = await backend('groups')
    const items = Array.isArray(data) ? data : (data?.items ?? [])
    const me = items.find((g) => String(g?.id ?? '') === GID)
    groupKindCache = String(me?.kind ?? 'group') === 'direct'
  } catch {
    groupKindCache = false
  }
  return groupKindCache
}

/**
 * 每个角色需要的工具（不在这张表里的成员按"开发"处理）。
 * 原则：谁能分派、谁能发布任务、谁能改文件，边界要清楚。
 */
const TOOLS_BY_ROLE = {
  负责人: null, // null = 全部工具（它要分派、要发布、要收发）
  测试: [
    'board_list',
    'board_update',
    'board_wait',
    'mail_send',
    'mail_read',
    'task_progress',
    'task_complete',
  ],
  __dev: [
    'board_list',
    'board_claim',
    'board_update',
    'board_wait',
    'mail_send',
    'mail_read',
    'task_progress',
    'task_complete',
  ],
}

let roleCache = null
/** 问后端：我是谁（角色 / 是不是负责人） */
async function myRole() {
  if (roleCache) return roleCache
  try {
    const d = await backend('memberRole', { name: ME })
    roleCache = { role: String(d?.role ?? ''), isHost: !!d?.isHost }
  } catch {
    roleCache = { role: '', isHost: false }
  }
  return roleCache
}

async function backend(cmd, args = {}) {
  const res = await fetch(`http://${HOST}:${PORT}/cmd`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cmd, groupId: GID, parentAgent: PARENT, ...args }),
  })
  const json = await res.json()
  if (json.error) throw new Error(String(json.error))
  return json.data
}

function textResult(text, isError = false) {
  return { content: [{ type: 'text', text: String(text) }], isError }
}

async function callTool(name, args) {
  switch (name) {
    case 'delegate_to_agent': {
      const d = await backend('delegateCreate', {
        agent: String(args.agent || ''),
        task: String(args.task || ''),
        workingDir: args.working_dir ? String(args.working_dir) : '',
      })
      return textResult(JSON.stringify(d))
    }
    case 'get_delegation_status': {
      const ids = Array.isArray(args.task_ids) ? args.task_ids.map(String) : []
      const d = await backend('delegateStatus', {
        taskIds: ids,
        waitMs: typeof args.wait_ms === 'number' ? args.wait_ms : undefined,
      })
      return textResult(JSON.stringify(d))
    }
    case 'task_progress': {
      const d = await backend('delegateProgress', {
        taskId: args.task_id ? String(args.task_id) : '',
        message: String(args.message || ''),
      })
      return textResult(JSON.stringify(d))
    }
    case 'task_complete': {
      const d = await backend('delegateComplete', {
        taskId: args.task_id ? String(args.task_id) : '',
        verdict: String(args.verdict || 'success'),
        summary: String(args.summary || ''),
        deliverable: Array.isArray(args.deliverable) ? args.deliverable.map(String) : [],
        evidence: args.evidence ? String(args.evidence) : '',
      })
      return textResult(JSON.stringify(d))
    }
    case 'cancel_delegation': {
      const d = await backend('delegateCancel', { taskId: String(args.task_id || '') })
      return textResult(JSON.stringify(d))
    }

    // ── 共享任务板 ──

    case 'board_publish': {
      const d = await backend('boardPublish', {
        title: String(args.title || ''),
        detail: String(args.detail || ''),
        deliverable: Array.isArray(args.deliverable) ? args.deliverable.map(String) : [],
        deps: Array.isArray(args.deps) ? args.deps.map(String) : [],
        touchPaths: Array.isArray(args.touch_paths) ? args.touch_paths.map(String) : [],
        createdBy: ME,
      })
      return textResult(JSON.stringify(d))
    }
    case 'board_list': {
      const d = await backend('boardList', {
        who: args.who ? String(args.who) : ME,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      })
      return textResult(JSON.stringify(d))
    }
    case 'board_claim': {
      const d = await backend('boardClaim', {
        taskId: String(args.task_id || ''),
        who: ME,
        expectedRevision:
          typeof args.expected_revision === 'number' ? args.expected_revision : undefined,
      })
      return textResult(JSON.stringify(d))
    }
    case 'board_update': {
      const d = await backend('boardUpdate', {
        taskId: String(args.task_id || ''),
        status: String(args.status || ''),
        result: String(args.result || ''),
        who: ME,
        expectedRevision:
          typeof args.expected_revision === 'number' ? args.expected_revision : undefined,
      })
      return textResult(JSON.stringify(d))
    }
    case 'board_wait': {
      const d = await backend('boardWait', {
        after: typeof args.after === 'number' ? args.after : 0,
        timeoutMs: typeof args.timeout_ms === 'number' ? args.timeout_ms : 20000,
      })
      return textResult(JSON.stringify(d))
    }

    // ── 信箱 ──

    case 'mail_send': {
      const d = await backend('mailSend', {
        from: ME,
        to: args.to ? String(args.to) : '*',
        subject: String(args.subject || ''),
        body: String(args.body || ''),
      })
      return textResult(JSON.stringify(d))
    }
    case 'mail_read': {
      const d = await backend('mailInbox', {
        who: ME,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      })
      return textResult(JSON.stringify(d))
    }

    default:
      return textResult(`未知工具：${name}`, true)
  }
}

// ── stdio JSON-RPC ──
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let idx
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    void handleLine(line)
  }
})

function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

async function handleLine(line) {
  let req
  try {
    req = JSON.parse(line)
  } catch {
    return
  }
  const { id, method, params } = req
  try {
    if (method === 'initialize') {
      return write({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'agentteams', version: '1.0.0' },
        },
      })
    }
    if (method === 'notifications/initialized' || method === 'initialized') return
    if (method === 'tools/list') {
      // 直聊没有团队：不暴露 delegate/看板/信箱，免得模型自称"团队助手"
      if (await isDirectChat()) {
        return write({ jsonrpc: '2.0', id, result: { tools: [] } })
      }
      // ★ 按角色裁剪（2026-11-05）：每个成员的清单只留它真正需要的，
      //   工具 schema 每轮都随 prompt 发送 —— 少 4 个工具 ≈ 每轮省 ~800 token。
      const { role, isHost } = await myRole()
      const allow = isHost ? null : TOOLS_BY_ROLE[role] || TOOLS_BY_ROLE.__dev
      const tools = allow ? TOOLS.filter((t) => allow.includes(t.name)) : TOOLS
      return write({ jsonrpc: '2.0', id, result: { tools } })
    }
    if (method === 'tools/call') {
      const name = String(params?.name || '')
      const args = params?.arguments || {}
      const result = await callTool(name, args)
      return write({ jsonrpc: '2.0', id, result })
    }
    if (method === 'ping') return write({ jsonrpc: '2.0', id, result: {} })
    return write({ jsonrpc: '2.0', id, error: { code: -32601, message: `unknown method ${method}` } })
  } catch (e) {
    return write({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: String((e && e.message) || e).slice(0, 300) },
    })
  }
}
