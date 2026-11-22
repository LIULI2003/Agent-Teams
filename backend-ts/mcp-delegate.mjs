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
        request_id: {
          type: 'string',
          description:
            '可选：幂等键。同一个逻辑请求重试时传同一个值，服务端不会重复开单（B 档第 3 条）。',
        },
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
      'to 填成员名（例如 deepseek / Qwen / kimi / GLM）；也支持组地址：' +
      "@all（除自己外所有人）、@idle（当前空闲的人）、@running（正在跑的人）、@<成员名>。" +
      "to='*' 也是广播。" +
      '典型用法：前端发现后端字段对不上，直接问后端；要等一群人表态就发 @idle。',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          description:
            "收件人：成员名 / '@all' / '@idle' / '@running' / '@<成员名>' / '*'（广播）",
        },
        subject: { type: 'string', description: '一句话标题' },
        body: { type: 'string', description: '正文：说清楚你要什么、需要对方回什么' },
        request_id: {
          type: 'string',
          description: '可选：幂等键。同一条消息重试时传同一个值，服务端不会重复投递。',
        },
      },
      required: ['body'],
    },
  },
  {
    // ★ 2026-11-21 B 档第 2 条（照 Orca 的 ask）：问完就结束回合，等被唤醒。
    //   以前成员遇到需要人拍板的事只能在工具里等 / 反复重试，动辄卡十几分钟。
    name: 'ask_coordinator',
    description:
      '遇到需要负责人（或人）拍板的事，用它提问，然后**立刻结束本轮**。' +
      '问题会被记录下来，答案会作为下一轮的开场消息发给你 —— 不要在同一轮里等待、也不要反复重问。' +
      '适用：需求含糊、两个方案都可、要不要改公共代码、缺凭证之类。',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '一句话把问题说清楚，最好带上下文' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：你建议的几个选项，负责人可以直接挑一个',
        },
      },
      required: ['question'],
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
  {
    // ★ 2026-11-20：测试任务专用。以前测试员自己拼"查端口 → 起服务 → Start-Sleep
    //   轮询 → 打接口"，前台命令一挂就是十几分钟（实测 916 秒零产出）。
    //   这个工具把整件事交给后端 runner：起服务 → 等端口(硬超时 60s) → 打探针 →
    //   杀进程 → 写 tests/last-run.json，并且**有界**：不会无限等。
    name: 'run_smoke',
    description:
      '对当前项目跑一次功能验收（起服务 → 等端口 → 按配方打接口探针 → 杀进程 → 写报告）。' +
      '测试/冒烟任务**第一步就调它**，不要自己写 Start-Sleep 轮询或前台起服务。' +
      '返回 { ok, started, port, steps[], probes[], reportPath }；ok=false 时看 probes 里哪条断言失败。',
    inputSchema: {
      type: 'object',
      properties: {
        port: { type: 'number', description: '可选：覆盖配方里的端口' },
        skip_build: { type: 'boolean', description: '可选：跳过 build 步骤（已经构建过时用）' },
      },
    },
  },

  // ── 起服务（2026-11-22，绕开沙箱 EPERM）─────────────────────────────
  //
  // 为什么要这三个工具：成员在沙箱里 spawn 带 pipe 的长驻进程会 **EPERM**
  // （DSH 沙箱禁止子进程开命名管道），而 `npm run dev` / `vite preview`
  // 全是这种形态 —— 实测有个负责人反复试 pwsh / job_output 200 秒，
  // 一直在"确认是否 EPERM"，既跑不起来也答不出来。
  //
  // 后端的 fileRun 是**在 Electron 派的 Node 进程里** spawn 的（detached +
  // 日志落盘 + 不读 pipe），不受沙箱限制 —— 这是唯一能真正起服务的通道。
  {
    name: 'start_service',
    description:
      '起当前项目的服务（自动识别 frontend/ backend/ 或根目录的 package.json、pom.xml）。' +
      '**这是唯一能把 dev server 跑起来的通道**：它在后端进程里 detached 启动，不受沙箱限制。' +
      '不要用 pwsh/bash 起 npm run dev —— 那会 EPERM，试多少次都一样。' +
      '返回 { ok, pid, items[{label,pid}] }；起完用 service_status 看日志确认端口。',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '可选：项目目录，默认当前工作区' },
      },
    },
  },
  {
    name: 'service_status',
    description:
      '看服务/进程状态：每个进程的 label、pid、是否存活、日志文件、日志最后 12k 字符。' +
      '起完服务用它确认「Local: http://localhost:xxxx」出现、服务真的在监听。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'stop_service',
    description: '停掉所有由 start_service 起的进程（含 App 重启前遗留的孤儿）。跑完或放弃都要调，避免端口被占。',
    inputSchema: { type: 'object', properties: {} },
  },

  // ── 持久终端（2026-11-22，照 DSH 的 dsh-tool-terminal）────────────────
  //   以前成员只能 read/write 猜文件，跑不了 `npm run dev`，
  //   所以「把项目跑起来给我看」永远做不成。这六个工具补上这一环。
  {
    name: 'terminal_open',
    description:
      '开一个**持久**终端会话（shell 常驻，跨多次调用保持状态）。' +
      '要跑 dev server / 构建 / 任何要等输出的命令，先用它开会话，再用 terminal_send 发命令。' +
      '会话按成员隔离：只能看到、操作自己开的会话。用完记得 terminal_close。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '可选：给会话起个名字（如 dev / build）' },
        cwd: { type: 'string', description: '可选：工作目录，默认当前工作区' },
      },
    },
  },
  {
    name: 'terminal_send',
    description:
      '往终端会话里发一行命令。默认会等到「输出静默」或超时才返回（最多 120s）。' +
      '跑长驻服务（npm run dev / mvn spring-boot:run）时传 run_in_background=true：' +
      '立刻返回，然后隔一会儿用 terminal_read 增量取输出（从里面找 http://localhost:xxxx）。' +
      '返回 wait 字段说明是怎么结束等待的：silence=输出安静了 / timeout=到时间 / exit=进程退出了。' +
      '**timeout 或 silence 都不代表命令真的执行完了**，要看输出判断。',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: { type: 'string', description: 'terminal_open 返回的 sessionId' },
        text: { type: 'string', description: '要执行的命令（单行）' },
        run_in_background: { type: 'boolean', description: '长驻服务用 true：立刻返回，输出用 terminal_read 取' },
        silence_ms: { type: 'number', description: '多久没新输出算告一段落，默认 1200' },
        timeout_ms: { type: 'number', description: '最多等多久，默认 120000' },
      },
      required: ['session_id', 'text'],
    },
  },
  {
    name: 'terminal_read',
    description:
      '只读终端会话**自上次读取以来**的新输出（不写 stdin）。' +
      '配合 run_in_background 使用：send 之后隔 3~5 秒 read 一次，直到看到 "Local: http://localhost:端口"。',
    inputSchema: {
      type: 'object',
      properties: { session_id: { type: 'string', description: 'terminal_open 返回的 sessionId' } },
      required: ['session_id'],
    },
  },
  {
    name: 'terminal_signal',
    description: '给终端会话的前台进程发信号（SIGINT=Ctrl+C 中断，SIGTERM=要求退出）。',
    inputSchema: {
      type: 'object',
      properties: {
        session_id: { type: 'string', description: 'sessionId' },
        signal: { type: 'string', enum: ['SIGINT', 'SIGTERM'], description: '默认 SIGINT' },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'terminal_close',
    description: '关闭终端会话并结束它的进程（跑完/中途放弃都要关，避免留下占端口的孤儿进程）。',
    inputSchema: {
      type: 'object',
      properties: { session_id: { type: 'string', description: 'sessionId' } },
      required: ['session_id'],
    },
  },
  {
    name: 'terminal_list',
    description: '列出自己还开着的终端会话（sessionId / 状态 / 目录 / 存活时长）。',
    inputSchema: { type: 'object', properties: {} },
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
    'run_smoke',
    // ★ 2026-11-22：起服务的唯一通道（沙箱里 spawn dev server 会 EPERM）
    'start_service',
    'service_status',
    'stop_service',
    'terminal_open',
    'terminal_send',
    'terminal_read',
    'terminal_signal',
    'terminal_close',
    'terminal_list', // ★ 2026-11-20：测试角色的核心工具（起服务→等端口→打探针）
    'ask_coordinator', // ★ 2026-11-21 B 档第 2 条：问完就结束回合，等唤醒
    'board_list',
    'board_update',
    'board_wait',
    'mail_send',
    'mail_read',
    'task_progress',
    'task_complete',
  ],
  __dev: [
    'run_smoke', // ★ 开发者也要能自测（起服务打接口），同样走有界 runner
    // ★ 2026-11-22：起服务走 App 后端（不经沙箱），这是 dev server 唯一能起来的通道
    'start_service',
    'service_status',
    'stop_service',
    // ★ 2026-11-22：开发者必须有终端 —— 否则它跑不了 dev server，只能 read/write 猜文件
    'terminal_open',
    'terminal_send',
    'terminal_read',
    'terminal_signal',
    'terminal_close',
    'terminal_list',
    'ask_coordinator', // ★ 2026-11-21 B 档第 2 条：问完就结束回合，等唤醒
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
  // ★ 2026-11-22 修：后端 /cmd 的响应是 { rpcId, ok, value }，不是 { data }。
  //   原来读 json.data → **永远 undefined** → 所有工具（board_list / mail_read /
  //   terminal_read / task_complete …）返回给成员的都是字符串 "undefined"。
  //   成员拿不到任何工具结果，只能凭猜 —— 这就是"他根本不知道如何干活"的直接原因之一。
  //   兼容两种字段名，避免以后后端再改一次又静默失效。
  if (json.value !== undefined) return json.value
  if (json.data !== undefined) return json.data
  return json.ok === true ? null : undefined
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
        // 幂等键（B 档第 3 条）：重试同一逻辑请求时传同一个值
        requestId: args.request_id ? String(args.request_id) : undefined,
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
        requestId: args.request_id ? String(args.request_id) : undefined,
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
    case 'ask_coordinator': {
      // B 档第 2 条：记录问题即可，模型收到返回后立即结束本轮（不阻塞）
      const d = await backend('askCoordinator', {
        who: ME,
        question: String(args.question || ''),
        options: Array.isArray(args.options) ? args.options.map(String) : [],
      })
      const r = d?.data ?? d
      return textResult(
        JSON.stringify({
          ok: true,
          questionId: r?.questionId ?? '',
          instruction:
            r?.instruction ??
            '问题已记录。立刻结束本轮，不要等待；答案会作为下一轮开场消息给你。',
        }),
      )
    }
    case 'run_smoke': {
      // 后端有界执行：起服务 → 等端口 → 探针 → 杀进程 → 写 tests/last-run.json
      const d = await backend('smokeRun', {
        groupId: GID,
        port: typeof args.port === 'number' ? args.port : undefined,
        skipBuild: args.skip_build === true,
      })
      const r = d?.data ?? d
      if (!r || typeof r !== 'object') return textResult(JSON.stringify(d))
      // 给模型一份精简结论（完整结果在 tests/last-run.json）
      const brief = {
        ok: r.ok === true,
        started: r.started === true,
        port: r.port,
        ms: r.ms,
        error: r.error || '',
        steps: (r.steps || []).map((s) => `${s.ok ? 'OK' : 'FAIL'} ${s.name} ${s.ms}ms`),
        probes: (r.probes || []).map((p) => `${p.ok ? 'OK' : 'FAIL'} ${p.method} ${p.path} → ${p.status}（期望 ${p.expect}）${p.detail ? ' ' + String(p.detail).slice(0, 120) : ''}`),
        reportPath: r.reportPath,
        logPath: r.logPath,
      }
      return textResult(JSON.stringify(brief))
    }

    // ── 起服务（绕开沙箱 EPERM；底层走 App 的 fileRun）──────────────────
    case 'start_service': {
      const d = await backend('fileRun', {
        groupId: GID,
        path: args.dir ? String(args.dir) : '',
      })
      const r = d?.data ?? d
      if (!r || typeof r !== 'object') return textResult(JSON.stringify(d))
      const brief = {
        ok: r.ok === true,
        pid: r.pid ?? null,
        items: (r.items || []).map((x) => `${x.label} (pid ${x.pid})`),
        error: r.error || '',
        next: r.ok
          ? '服务已在后台起了。下一步用 service_status 看日志，确认出现 "Local: http://localhost:端口" 或端口监听，再告诉用户访问地址。'
          : '起服务失败：看 error。常见原因是没有 package.json/pom.xml（用 dir 指定子目录）、或依赖没装（先 npm install）。',
      }
      return textResult(JSON.stringify(brief))
    }
    case 'service_status': {
      const d = await backend('runStatus', { groupId: GID })
      const r = d?.data ?? d
      if (!r || typeof r !== 'object') return textResult(JSON.stringify(d))
      const items = (r.items || []).map((x) => ({
        label: x.label,
        pid: x.pid,
        alive: x.alive === true,
        log: x.log,
        size: x.size,
        // 只回尾部 2000 字符，避免把整段日志塞进上下文
        tail: String(x.tail || '').slice(-2000),
      }))
      return textResult(JSON.stringify({ ok: r.ok === true, count: items.length, items }))
    }
    case 'stop_service': {
      const d = await backend('fileStop', { groupId: GID })
      const r = d?.data ?? d
      return textResult(JSON.stringify(r ?? d))
    }

    // ── 持久终端（照 DSH 的 dsh-tool-terminal）────────────────────────
    case 'terminal_open': {
      const d = await backend('terminalOpen', {
        agent: ME,
        groupId: GID,
        name: args.name ? String(args.name) : '',
        cwd: args.cwd ? String(args.cwd) : '',
      })
      return textResult(JSON.stringify(d))
    }
    case 'terminal_send': {
      const d = await backend('terminalSend', {
        agent: ME,
        groupId: GID,
        sessionId: String(args.session_id || ''),
        text: String(args.text || ''),
        runInBackground: args.run_in_background === true,
        silenceMs: typeof args.silence_ms === 'number' ? args.silence_ms : undefined,
        timeoutMs: typeof args.timeout_ms === 'number' ? args.timeout_ms : undefined,
      })
      return textResult(JSON.stringify(d))
    }
    case 'terminal_read': {
      const d = await backend('terminalRead', {
        agent: ME,
        groupId: GID,
        sessionId: String(args.session_id || ''),
      })
      return textResult(JSON.stringify(d))
    }
    case 'terminal_signal': {
      const d = await backend('terminalSignal', {
        agent: ME,
        groupId: GID,
        sessionId: String(args.session_id || ''),
        signal: String(args.signal || 'SIGINT'),
      })
      return textResult(JSON.stringify(d))
    }
    case 'terminal_close': {
      const d = await backend('terminalClose', {
        agent: ME,
        groupId: GID,
        sessionId: String(args.session_id || ''),
      })
      return textResult(JSON.stringify(d))
    }
    case 'terminal_list': {
      const d = await backend('terminalList', { agent: ME, groupId: GID })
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
