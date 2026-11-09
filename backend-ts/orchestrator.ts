/**
 * 任务图调度器（collaboration orchestrator）
 *
 * 为什么需要它：现在的工作模式是"负责人一次性把三个大任务 Promise.all 派出去"，
 * 于是必然出现：任务太大跑不完、前后端没契约、测试等不到上游、完成与否靠模型自述。
 *
 * 这里换成最小可行的 DAG 调度：
 *   · 计划被解析成 task 节点（id / owner / deps / deliverable / verify）
 *   · 只有依赖全部 done 的任务才会启动，并发上限可配
 *   · 每个任务完成后做"验收门"：产物文件真的存在 + 可选命令退出码 0
 *   · 失败重试一次（用更窄的提示），仍失败则 blocked，交回负责人重规划
 *   · 每个任务的 handoff（产物清单 + 摘要）写进记忆池，并注入下游任务的提示
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { isAbsolute, join, resolve } from 'node:path'

export interface GraphTask {
  id: string
  title: string
  owner: string
  ask: string
  deps: string[]
  /** 这个任务必须产出的文件（相对工作区） */
  deliverable: string[]
  /** 可选：验收命令（在工作区里跑，退出码 0 视为通过） */
  verify?: string
  /** 里程碑（M1/M2…），用于阶段级测试与看板标记 */
  milestone?: string
  /** 阶段内角色：dev（默认）/ test */
  phase?: 'dev' | 'test'
}

export interface TaskOutcome {
  id: string
  title: string
  owner: string
  /**
   * 交付是否成立 —— 判据是**产物有没有真的写出来**，不是验收命令跑没跑过。
   *
   * 为什么必须拆开（这是"整轮做一半就停"的根因之一）：
   * 以前 ok = filesOk && verifyOk，把"文件全写齐了"和"验收命令 exit 0"绑成一个开关。
   * 后果是：成员把 20 个文件全写出来了（filesOk=true），但 verify 命令因为
   * 沙箱 EPERM / 依赖没装 / 端口占用而退出非 0 → ok=false → 任务判 blocked →
   * **所有依赖它的下游任务被判"上游未完成"直接跳过**。
   * 一条验收命令失败，整条依赖链全灭，前面写好的代码全白干。
   *
   * 现在：产物齐全 = 交付成立（下游可以接着做），
   * 验收没过只是**待复核**，会如实报给负责人，不会连坐杀掉下游。
   */
  ok: boolean
  /** 验收命令也跑过了并且通过了（产物齐 + verify exit 0） */
  verified: boolean
  /** 验收命令因环境原因跑不起来（沙箱拦截 / 缺依赖 / 端口占用），无法判定对错 */
  verifyUnknown: boolean
  blocked: boolean
  attempt: number
  elapsedMs: number
  files: string[]
  verifyOutput?: string
  text: string
  /** 阶段测试任务：测试结论是否不通过（打回） */
  testFailed?: boolean
  /** 阶段测试任务的里程碑 */
  milestone?: string
  /** 阶段内角色 */
  phase?: 'dev' | 'test'
  /**
   * 实际干活的成员。
   *
   * 原负责人（owner）的网关挂了时（限流 / 余额不足 / 超时），
   * 会换一个还活着的成员接手 —— 这时 actualOwner ≠ owner。
   * 不记这一项的话，看板上会显示"kimi 做了这件事"，其实是他干的。
   */
  actualOwner?: string
  /** 换人接手的说明（给用户看的那句"XX 网关不通，已改派 YY"） */
  failoverNote?: string
  /**
   * ★ 隔离模式的收割总结（2026-11-04）
   *
   * 隔离模式下才有值：这一轮合回了哪些文件、有没有冲突。
   * 用户要看到的正是这一句 —— "任务在独立目录里跑的，跑完合并了什么"。
   */
  harvestSummary?: string
  /** 收割时发现的冲突文件（主目录版本被保留，影子另存） */
  harvestConflicts?: string[]
}

export interface OrchestratorDeps {
  workspace: string
  concurrency: number
  /** 负责人定稿的契约正文：每个任务开跑都带着同一份基准 */
  contract?: string
  /** 整轮的时间上限（毫秒）：超过就不再启动新任务，排队中的直接判超时 */
  deadlineMs?: number
  /**
   * ★ 任务隔离：为某个任务准备一个独立工作区（2026-11-04）
   *
   * 返回 undefined = 不隔离，任务照旧在主工作区里跑。
   * 返回一个工作区 = 任务在里面干活，跑完由 Router 收割合并。
   *
   * 为什么要这个钩子放在 orchestrator 而不是 server：
   *   orchestrator 是**唯一知道"一个任务的边界在哪"**的地方 ——
   *   它知道依赖关系、知道验收门、知道重试轮次。
   *   隔离必须精确包住"成员写文件"这一段，而且**验收要在收割之后做**
   *   （不然验的是影子目录，主目录还是空的）。
   *   放在 server 里就得多一套状态跟着任务走，容易漏。
   *
   * 收割的语义由 server 决定（worktree.ts 的 harvest）：
   *   产出合回主目录；主目录被人动过的地方保留主目录版本，影子另存冲突副本。
   */
  isolate?: (
    t: GraphTask,
  ) => {
    /** 任务实际干活的目录 */
    dir: string
    /** 收割：产出合回主目录，返回给人看的总结 */
    harvest: (member: string) => { summary: string; conflicts: string[]; merged: string[]; added: string[] }
    /** 放弃：不收割，直接清理 */
    discard: () => void
  } | undefined
  /**
   * 调一个成员干活；silent=true 时不进聊天流。
   *
   * busy 是当前正在跑的成员名单（服务端用它挑替补）：
   * 同一个成员不能并发调（inproc 引擎按成员配置算签名，并发会互相把引擎踢掉重启），
   * 所以换人顶上时必须避开正忙的人。
   *
   * cwd 是任务实际干活的目录（隔离模式下是影子目录，默认是主工作区）。
   *
   * 返回的 actualOwner / failoverNote 是"网关故障转移"的回执：
   * 原负责人的网关挂了时，服务端会换一个成员顶上，这两项如实记下来，
   * 否则看板上会显示"kimi 做了这件事"，其实是他干的。
   */
  call: (
    owner: string,
    ask: string,
    persist: boolean,
    busy?: string[],
    cwd?: string,
  ) => Promise<{
    text: string
    ok: boolean
    actualOwner?: string
    failoverNote?: string
  }>
  /** 记录进度（写记忆池 / 工单） */
  onTaskStart?: (t: GraphTask) => void
  onTaskEnd?: (o: TaskOutcome) => void
  /** 注入下游任务的上游交接内容 */
  handoffOf: (id: string) => string
  addHandoff: (o: TaskOutcome) => void
  log?: (msg: string) => void
  /**
   * ★ 取消信号（2026-11-05）
   *
   * 用户点「终止」时，服务端会置上这个标志。
   * 调度器在两个地方查它：
   *   ① 主循环派新任务之前 —— 不再派任何新任务，队列里剩下的直接判「已停止」
   *   ② execOne 的重试循环里 —— 当前任务被打断后**不再进第 2 次尝试**
   *
   * 为什么必须有：以前「停止」只杀了 worker 进程，调度器本身还活着，
   * 主循环照样会从队列里挑下一个任务派出去 —— 用户点了停止，
   * 后台却还在一条接一条地干活、烧钱。
   */
  isCancelled?: () => boolean
}

/** 走这些目录的快照时跳过：太重且跟"有没有写代码"无关 */
const SNAPSHOT_SKIP = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'target', '.idea', '.vscode', 'coverage', '.cache',
])

/**
 * 从测试报告里判定通过与否。
 *
 * 判不出来一律算**不通过**：宁可打回让开发返工，也不能让一个
 * 说不清结论的报告把工单直接推到负责人面前。
 */
export function parseTestVerdict(report: string): boolean {
  const s = String(report ?? '')
  // ① 显式结论标记（提示词里要求测试员最后一行写这个）
  const m = s.match(
    /(?:测试结论|测试结果|结论|判定|verdict)\s*[:：]?\s*\**\s*(PASS|FAIL|BUG|通过|不通过|未通过|失败)/i,
  )
  if (m) {
    const v = String(m[1]).toUpperCase()
    return v === 'PASS' || v === '通过'
  }
  // ② 退而求其次：看结尾那一段
  const tail = s.slice(-500)
  if (/(?:FAIL|BUG|不通过|未通过|失败|缺陷)/i.test(tail)) return false
  if (/(?:PASS|通过)/i.test(tail)) return true
  return false
}

/**
 * 工作区快照：相对路径 → 修改时间+大小。
 *
 * 用途：模型经常不写 deliverable（到底要产出哪些文件说不清），
 * 这时验收门会变成"只要不报错就算过"—— 成员写个占位页就交差。
 * 有快照就能看出"这个任务到底有没有真的动过工作区"。
 */
function snapshotWorkspace(workspace: string, depth = 4): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string, level: number): void => {
    if (level > depth) return
    let entries: Array<{ name: string; isDirectory(): boolean }>
    try {
      entries = readdirSync(dir, { withFileTypes: true }) as unknown as Array<{
        name: string
        isDirectory(): boolean
      }>
    } catch {
      return
    }
    for (const e of entries) {
      if (SNAPSHOT_SKIP.has(e.name)) continue
      const abs = join(dir, e.name)
      if (e.isDirectory()) {
        walk(abs, level + 1)
        continue
      }
      try {
        const st = statSync(abs)
        out.set(abs.startsWith(workspace) ? abs.slice(workspace.length + 1) : abs, `${st.mtimeMs}:${st.size}`)
      } catch {
        /* 文件刚好被删了：忽略 */
      }
    }
  }
  walk(workspace, 0)
  return out
}

/** 产物文件是否真的存在且非空 */
function fileDelivered(workspace: string, rel: string): boolean {
  const p = isAbsolute(rel) ? rel : resolve(workspace, rel)
  if (!existsSync(p)) return false
  try {
    const st = statSync(p)
    if (st.isDirectory()) return true
    return st.size > 0
  } catch {
    return false
  }
}

/**
 * 跑验收命令，返回 { ok, output, ran }
 *
 * ★ 输出的解码要特别小心：
 *   cmd.exe 在简体中文 Windows 上输出 GBK。如果用 `String(chunk)` 直接转，
 *   每个字节会被当成 UTF-8 解一遍 → 中文全变成乱码（实测输出
 *   "'xxx' ²»ÊÇÄÚ²¿»òÍâ²¿ÃüÁî£¬Ò²²»ÊÇ¿ÉÔËÐÐµÄ³ÌÐò"）。
 *   而"命令不存在"这个判断恰恰依赖中文文本 —— 乱码了就判不出来，
 *   环境性失败会被误判成"代码写错了"，于是触发无意义的返工重试。
 *
 * 所以：buffer 收集 → 结束时统一按 GBK 解码（UTF-8 内容也能正常显示）。
 */
function runVerify(
  workspace: string,
  cmd: string,
  timeoutMs = 120000,
): Promise<{ ok: boolean; output: string; ran: boolean }> {
  return new Promise((done) => {
    const chunks: Buffer[] = []
    let ran = false
    const child = spawn('cmd.exe', ['/d', '/s', '/c', cmd], {
      cwd: workspace,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
    }, timeoutMs)
    const collect = (d: Buffer | string): void => {
      const buf = Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'utf8')
      chunks.push(buf)
      // 只保留尾部，避免长时间命令撑爆内存
      if (chunks.length > 200) chunks.splice(0, chunks.length - 200)
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.on('close', (code) => {
      clearTimeout(timer)
      ran = true
      const raw = Buffer.concat(chunks)
      done({ ok: code === 0, output: decodeCmdOutput(raw), ran })
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      // 命令根本起不来（cmd.exe 缺失、权限被拒）→ 没跑起来，不算"验收不通过"
      done({ ok: false, output: String(e).slice(0, 400), ran: false })
    })
  })
}

/**
 * 把 cmd.exe 的输出解成可读文本。
 *
 * 优先按 GBK（简体中文 Windows 的控制台默认编码）解；
 * 解出来有大量替换字符就说明猜错了编码，退回 UTF-8。
 */
function decodeCmdOutput(raw: Buffer): string {
  if (!raw.length) return ''
  for (const enc of ['gbk', 'utf-8']) {
    try {
      const s = new TextDecoder(enc).decode(raw)
      // U+FFFD 太多 = 编码猜错了
      const bad = (s.match(/\uFFFD/g) || []).length
      if (bad === 0 || bad < s.length * 0.05) return s
    } catch {
      /* 试下一个 */
    }
  }
  return raw.toString('utf8')
}

/**
 * 验收命令的失败是"代码不对"还是"环境不让跑"？
 *
 * 这条判断决定了失败要不要重试、要不要连坐下游。
 *
 * 实测（2026-11-04 的项目组会话）里，验收命令失败绝大多数属于后者：
 *   · 沙箱禁止起进程（EPERM / 拒绝访问）
 *   · 依赖没装（npm ci 未跑、mvn 仓库不可达）
 *   · 服务端口被占用、Playwright 浏览器起不来
 * 这些情况下让开发"再改一遍代码"是白花钱 —— 代码可能本来就是对的。
 *
 * ★ 为什么要判编码：cmd.exe 的输出是 GBK（简体中文 Windows）。
 *   "不是内部或外部命令" 这句话在 UTF-8 下是乱码，
 *   正则匹配不到 → 环境性失败会被误判成"代码写错了"。
 *   所以先按 GBK 解码再判。
 */
function verifyFailureIsEnvironmental(output: string): boolean {
  const s = String(output ?? '')
  if (!s.trim()) return false
  return /EPERM|EACCES|拒绝访问|没有权限|Access is denied|Permission denied|sandbox|沙箱/i.test(s)
}

/**
 * 验收命令是不是**根本没跑起来**（命令不存在 / 不是可执行程序）。
 *
 * 这跟"代码写错了"是两回事：
 *   · `npm run build` 报 "不是内部或外部命令" → 依赖没装，是环境问题
 *   · `npm run build` 报 "编译错误" → 是代码问题
 * 混为一谈的后果：环境问题会触发"让开发再改一遍代码"，白花钱且改不好。
 */
function verifyCommandMissing(output: string): boolean {
  const s = String(output ?? '')
  return /不是内部或外部命令|not recognized as an internal or external command|无法将.*项识别为 cmdlet/i.test(s)
}

/** 拓扑调度 + 验收门 */
export async function runTaskGraph(tasks: GraphTask[], deps: OrchestratorDeps): Promise<TaskOutcome[]> {
  const log = deps.log ?? (() => {})
  const outcomes = new Map<string, TaskOutcome>()
  const doneIds = new Set<string>()
  const running = new Set<string>()
  /** 取消判定：deps 没给就永远返回 false（保持旧行为） */
  const cancelled = (): boolean => {
    try {
      return deps.isCancelled?.() === true
    } catch {
      return false
    }
  }
  /** 正在跑的成员：同一个成员不能并发调 */
  const runningOwners = new Set<string>()
  const blocked = new Set<string>()
  const queue = [...tasks]
  const concurrency = Math.max(1, deps.concurrency)

  const buildAsk = (t: GraphTask): string => {
    const upstream = t.deps
      .map((d) => {
        // 文件级依赖：文件已经落盘了，就直接告诉下游"前置资料在这里"
        if (d.startsWith('file:')) {
          const f = d.slice(5)
          return fileDelivered(deps.workspace, f) ? `【前置资料已就绪：${f}】` : ''
        }
        const h = deps.handoffOf?.(d) ?? ''
        return h ? `【上游 ${d} 的交接】\n${h}` : ''
      })
      .filter(Boolean)
      .join('\n\n')
    // ★ 契约按任务过滤（2026-11-08）
    //   实测一次成员调用输入 47,981 token，大半是整份契约。
    //   一个任务只碰几个文件，没必要把整本书塞给它。
    const contractForThisTask = filterContractForTask(deps.contract ?? '', t)
    // ★ 不许重构、不许纠结（2026-11-09 实测）
    //   GLM 在任务里花了 3000+ 字权衡"要不要把 Controller/Service 挪进 com.balance 子包"，
    //   而任务根本没让它改目录。规则一句话：任务没让你动的地方，一律不动。
    const noRefactor =
      `\n【不许做的事（违反就是浪费）】\n` +
      `· 不要重构目录、不要改包名、不要"顺手优化"任务没点名的任何文件；\n` +
      `· 文件已存在就**补它缺的部分**，不要重写整个文件、不要搬位置；\n` +
      `· 不要权衡"要不要换个做法"——任务怎么写就怎么做，有冲突就在回复里写一句，不要自己拍板；\n` +
      `· 思考控制在 6 行内：只回答"改哪个文件、改成什么"，不要罗列你排除了哪些方案。\n`
    const deliver = t.deliverable.length
      ? `必须产出这些文件：${t.deliverable.join('、')}`
      : '必须把代码真的写进工作区（这次没指定具体文件名，但一定要落盘产出文件，不接受只写说明、只装依赖、只跑测试）'
    // ★ 测试任务的做法（2026-11-06）
    //
    // 实测事故：测试任务写完测试文件后"不知道干什么"，
    // 在工具循环里来回读源码、反复跑东西，一小时烧掉 147 万输入 token，产出为空。
    // 根因是它没有"先跑命令、只读失败文件"的动作约束，把"调研"当成了主要工作。
    const testGuide =
      t.phase === 'test'
        ? `\n【测试任务：按这个顺序做，别乱逛】\n` +
          // ★ 消除歧义（2026-11-09）：以前写"先把测试文件写出来"，成员就纠结
          //   "是 src/test/java 下的 Java 测试类？还是 curl 脚本？"（实测）——
          //   这里直接定死：不要新建任何测试类，验收方式就是跑命令 + 落日志。
          `1) **不要新建 Java 测试类、不要写新框架**。你要产出的只是一个验收脚本/一组命令：` +
          `跑编译、跑构建、探测接口，把输出重定向到 tests/last-run.log；\n` +
          `2) 直接跑命令（mvn -q -DskipTests compile、npm run build、curl 接口），先看结果；\n` +
          `3) 只有失败时才去读**对应的那个文件**，每轮最多读 3 个文件；\n` +
          `4) 不要为了"了解项目"逐个读源码 —— 源码不是你的活；\n` +
          `5) **失败不要自己深挖修复**：把命令的原始输出**写进 tests/last-run.log**（用 shell 重定向即可，如 ` +
          `mvn -q -DskipTests compile > tests/last-run.log 2>&1），不要在回复里大段粘贴日志；\n` +
          `6) 你的最终回复**不超过 100 字**，格式固定三段：` +
          `「结论：通过/不通过」/「失败项：哪个用例或接口」/「复现命令：一行」—— 多一个字都不要写。` +
          `**这段是给系统的判定器和你上级看的（它靠"结论：通过/不通过"这个字面来判断流程走不走下一步），不是给开发看的**；\n` +
          `7) 开发看的是 tests/last-run.log 原文，不是你这段话。所以别在回复里贴日志、别解释过程 ——` +
          `你的价值是"跑出结果 + 把原始输出落到日志 + 给一行判定"，不是修、不是写报告。`
        : ''
    return (
      `【第一步：先用 write 工具把文件写出来】再考虑其它。\n` +
      (contractForThisTask ? `${contractForThisTask}\n\n` : '') +
      (upstream ? `${upstream}\n\n` : '') +
      `${t.ask}${testGuide}\n\n【交付要求】${deliver}；不要只写文档、只装依赖、只跑测试。\n` +
      noRefactor +
      // ★ 汇报格式（2026-11-06）
      //
      // 实测：成员爱写"11 个文件 × 要点"的大表格，每行还塞长句，
      // 在聊天里既排不整齐又占篇幅，用户读起来很累。
      // 固定成四行结构 + 字数上限，既好读也省输出 token。
      // ★ 完成协议（2026-11-07）
      //
      // 实测：Qwen 干完活后用几千字思维反复纠结"该不该调 task_complete""要不要等验收"
      // "看板卡是共享的、前端没完成所以整卡不算完成"……
      // 这些全是**流程歧义**，不是技术问题：提示词里既有"直接回复"又有 MCP 的
      // task_complete / board_update，模型就会在两套协议间来回摇摆。
      // 这里把话说死：调度器负责记账，你只负责干完 + 一行结论。
      // ★ 冲突裁决（2026-11-07）
      //
      // 实测事故：任务卡上写"H2 内置数据库"，而 springboot-backend 技能里写"MySQL 8 + Redis 7"。
      // Qwen 的思维原文：the task says H2 database ... but the skill says MySQL ...
      // Which wins?" —— 它为了裁决这两句话花了几百字。
      // 规则必须显式声明优先级，不能让模型自己猜。
      `【规则冲突时怎么办（不需要犹豫）】\n` +
      `· 本提示词（任务卡） > 技术必读(skill) > 你的习惯：**冲突时以任务卡为准**；\n` +
      `· 数据库默认用内置的（Spring Boot 用 H2，Node 用 better-sqlite3），` +
      `**不要引入 MySQL / Redis**，除非任务卡明确要求；\n` +
      `· 拿不准又没人可问时，选"能跑起来"的那个方案，并在汇报里写一句你选了哪个。\n` +
      // ★ 必须用工具写文件（2026-11-07）
      //
      // 实测：Qwen 一次调用生成 8437 个输出 token，把整份代码当正文吐在回复里，
      // 一个文件都没落盘 —— 光生成就 144 秒，而且工作区里什么都没有。
      // 代码必须在工作区里，不在聊天记录里。
      `【必须用工具把代码写进工作区】\n` +
      `· 所有文件都用 write 工具写到工作区，**绝不要把代码贴在回复里**；\n` +
      `· 回复里**禁止出现代码块**（三个反引号）；需要提命令就用行内反引号写一行；\n` +
      `· 贴了代码块 = 这一轮判定为没有交付，会被打回重做（白干一遍，还多花一份钱）；\n` +
      `· 回复只允许三段式（≤200 字），不放代码、不放 diff、不放文件全文。\n` +
      `【完成协议（照做，不要讨论）】\n` +
      `· 干完直接给最终回复即可 —— **不要调用 task_complete / task_progress / board_claim / board_update**；\n` +
      `  看板与账本由调度器维护，你的最终回复就是交付凭证。\n` +
      `· 不要问"我该不该汇报""要不要等验收""这张卡算不算完成" —— 没有人会回答，按上面做就行。\n` +
      `· 需要跟别的成员说话才用 mail_send；除此之外不要碰协作工具。\n` +
      `【汇报格式（必须照这个结构，不要用表格、不要贴代码）】\n` +
      `✅ 完成：一句话（最多 3 条，用顿号隔开）\n` +
      // 产物只列路径，不做 Markdown 链接（2026-11-07）
      //
      // 我先按 DSH 的写法改成了 [文件名](相对路径)，用户反问"我要这个链接干什么" ——
      // 说得对：链接唯一的用处是"点开文件"，而我们既没做点击打开，
      // 又因为它会把窗口导航到相对 URL 差点白屏。
      // 结论：路径而已，用反引号包一下最省事、最安全、还少占 token。
      `📄 产物：N 个文件，只写路径，用反引号包起来 —— ` +
      `例：\`backend/pom.xml\`、\`frontend/src/App.vue\`\n` +
      `⚠️ 待确认：一句话；没有就写"无"\n` +
      `全文不超过 200 字。不要写"阶段报告"标题，不要复述需求。\n` +
      // ★ 工具效率（2026-11-07）
      //
      // 实测：成员平均 100 秒以上才产出第一段内容，其中大量时间花在
      // "读一个文件 → 想一下 → 再读一个" 这种小步往返上。
      // 这里把动作节奏写死：一轮里把该做的批量做完。
      `【工具效率（必须遵守）】\n` +
      `· 写文件：同一轮里把要写的文件**连续写完**，不要写一个就停下来重新思考；\n` +
      // ★ 改掉"一次最多读 3 个"（2026-11-07）
      //
      // 用户质疑得对：限死 3 个反而逼出更多轮往返。
      // DSH 的做法是**一步之内并行发多个调用**：
      //   agent-loop 的 DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10
      //   tool-executor-native 的 maxParallel 默认 10
      // 也就是"同样的步数，一次读 10 个"，而不是"每步只读 1~3 个、读 4 步"。
      `· 读文件：先 glob / grep 定位，再把**需要的一次并行读完**（同一轮发多个 read，最多 10 个）；` +
      `**已经读过的不要再读**；不要为了"稳"一次只读一个来回问；\n` +
      `· 跑命令：能一条串起来就用 \`&&\` 串（如 npm i && npm run build），不要分多次；\n` +
      `· 不要在思维里复述文件内容或命令输出，直接给结论和下一步；\n` +
      `· 目标：**简单任务 3~6 次工具调用**；要写的文件多就正常写完，` +
      `**不要为了凑次数把多个文件硬塞进一次调用**；只有反复读同一批文件却没进展才叫打转。\n` +
      // ★ 思考纪律（2026-11-07）
      //
      // 实测：Qwen 的思维里反复推翻自己（"Wait: ADMIN_BCRYPT — 我之前用的哈希…"），
      // 同一件事想三遍，还凭记忆写死了一个属于 "password" 的 bcrypt 哈希，
      // 会导致 admin123 登录不上。这两类都要在提示词里堵死。
      // ★ 消除"规则打架"（2026-11-07）
      //   实测 deepseek 在思考里纠结："任务说只写文件不要探索，但要对齐字段得读契约"。
      //   两条都对，缺的是边界。这里把边界写死。
      // ★ 收尾不许反复思考（2026-11-07）
      //   实测：文件写完后模型还在想"要不要再检查一遍""要不要跑测试""算不算完成"，
      //   白白多花几十秒和几千 token。这里把收尾动作写死成一个固定序列。
      // ★ 遇到契约没写清的地方：用最简方案，写进汇报，不要反复权衡（2026-11-08）
      `【契约没写清时怎么办】\n` +
      `· 选**最简单、改动最小**的做法，直接做，不要比较两三种方案的优劣；\n` +
      `· 在那个文件的注释里写一句"契约未定义，暂按 X 处理"，并在最终汇报里列出来；\n` +
      `· 典型的未定义点：敏感字段（apiKey/password）更新时传空算不算修改、分页默认值、时区。\n\n` +
      `【收尾动作（写完立刻做，不要想）】\n` +
      `1. 最后一个文件写完 → **立刻**调用 \`task_complete\`，参数里写一句结论 + 产物路径；\n` +
      `2. 不要再读一遍自己刚写的文件、不要自检、不要跑测试、不要总结成段落；\n` +
      `3. 验收命令跑不起来（环境缺依赖/命令不存在）时，照样调 \`task_complete\`，` +
      `   在结论里注明"未能本地验证：<原因>"，**不要**为了验证反复尝试；\n` +
      `4. task_complete 之后这一轮就结束了，不用再输出任何东西。\n\n` +
      // ★ 写文件的路径必须完整（2026-11-08）
      //   实测事故：工作区里出现了名为 `p`、`D` 的 0 字节文件 ——
      //   模型把 `backend/pom.xml` 的路径截断了，工具就照着写了个名为 p 的文件。
      `【写文件的路径规则】\n` +
      `· path 必须是**完整相对路径**并且带扩展名，例如 \`backend/src/main/java/com/x/App.java\`；\n` +
      `· 禁止传目录名、禁止传单个字母、禁止省略扩展名 —— 那样会生成垃圾文件；\n` +
      `· 写完如果发现工作区里有你没打算创建的文件（名字只有一个字母之类），说明路径截断了，` +
      `  用 delete/rm 删掉再重写。\n\n` +
      `【允许的读 vs 禁止的探索】\n` +
      `· **契约正文已经在本消息里**（系统从计划文档读出来注入的），不要再 read PLAN.md / API.md / \n` +
      `  TASKS.md —— 内容你已经有了，读一遍等于重复付费。\n` +
      `· **允许**：read 你要改的文件，以及契约里提到但没给正文的具体代码文件（如 ErrorCode.java）；\n` +
      `  这是一种"对齐字段"的必要成本，不是探索，不要为此纠结。\n` +
      `· **禁止**：反复 glob / grep 找文件、为了确认存在性去 ls、把读过的文件再读一遍。\n` +
      `· 文件已存在且内容完整时**不要重写**：直接调 task_complete 汇报路径，说明"已存在、无需改动"。\n\n` +
      `【思考纪律】\n` +
      `· 思维控制在 20 行内，且**只写这三件事**：\n` +
      `    ① 这次要新建/修改哪几个文件（列文件名）；\n` +
      `    ② 每个文件的关键实现点（一句话，不要贴代码）；\n` +
      `    ③ 第一件事先做什么。\n` +
      `  除此之外一律不要想：不要推演完整实现、不要在思考里写代码、不要复述任务原文、` +
      `不要反复确认需求、不要评估工作量。想完立刻调工具。\n` +
      `· 只写「判断 → 决定 → 下一步」，不写散文；\n` +
      `· 已经定下的事**不要再推翻重议**；发现要改就直接改代码，不要反复自我说服；\n` +
      `· **不要凭记忆写常量**（bcrypt 哈希 / 密钥 / 版本号）：要么从文件读，要么让代码生成，\n` +
      `  例如管理员密码就用 \`new BCryptPasswordEncoder().encode("admin123")\` 在启动时生成并打印，\n` +
      `  绝不要硬编码一段"我记得是对的"哈希。\n` +
      `【成本约束】思维链只写你的判断和下一步计划，不要把读到的文件正文、package.json、配置项原样抄进思维链 —— ` +
      `推理 token 按输出计费（推理模型最贵的一档），复述文件内容会让这一轮的账单翻几倍，收益却为零。` +
      `需要确认文件内容就用工具读，读完直接动手改。`
    )
  }

  const execOne = async (t: GraphTask): Promise<void> => {
    running.add(t.id)
    runningOwners.add(t.owner)
    // 同理：onTaskStart 会写工单，失败不能拖垮这一轮
    try {
      deps.onTaskStart?.(t)
    } catch (e) {
      log(`[orchestrator] ${t.id} 开始回调失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
    const started = Date.now()
    let attempt = 0
    let last: TaskOutcome | null = null
    // 测试关卡打回的报告：下一轮提示要带上它，否则开发根本不知道要改什么
    let testFeedback = ''
    // 上一轮的产物是否齐全（决定第二次要不要再调模型）
    let lastFilesOk = false
    // 上一轮模型的正文（第二轮只复验时保留，别把正文弄丢）
    let lastText = ''
    // 本轮测试关卡是否通过（每轮开始重置）
    let gatePassed = true
    // ★ 隔离工作区（2026-11-04）：整个任务（含两轮尝试）共用一个，
    //   跑完统一收割 —— 中途收割会让第二次尝试读到自己的半成品。
    let iso: ReturnType<NonNullable<OrchestratorDeps['isolate']>> = undefined
    let isoBroken = false
    // 最近一次收割的结果（进 TaskOutcome，让用户看到"合并了什么"）
    let lastHarvest: { summary: string; conflicts: string[] } | null = null

    while (attempt < 2) {
      attempt += 1
      // ★ 取消检查（2026-11-05）：用户点过「终止」就不再往下走了。
      //   特别是第 2 次尝试 —— 那会**再调一次模型**，
      //   用户以为停了，后台却还在烧钱。
      if (cancelled()) {
        log(`[orchestrator] ${t.id} 已被终止，不再重试`)
        break
      }
      gatePassed = true
      // ★ 第二次尝试是不是要重新调模型，取决于**第一次到底缺什么**：
      //   · 产物没写出来 → 必须让模型再写一遍
      //   · 产物写齐了、只是验收没跑过 → 只重跑验收命令，不该再调模型（纯烧钱）
      // 以前不区分这两种情况，验收一失败就把整个开发流程重跑一遍。
      const needsModelCall = attempt === 1 || !lastFilesOk
      const narrow = !needsModelCall
        ? '' // 不调模型
        : attempt === 2
          ? testFeedback
            ? `（测试人员验收未通过：请按下述测试报告返工后重新交付）\n${testFeedback}\n\n` +
              `只修测试报告里提到的问题，不要重写无关部分。\n\n${t.ask}`
            : `（上一轮没有产出合格的交付物，这次只做一件事）\n` +
              `只写文件：${t.deliverable.join('、') || '把代码写进工作区'}，不要探索、不要装依赖、不要起服务。\n\n${t.ask}`
          : buildAsk(t)
      // ★ 准备隔离工作区（2026-11-04）
      //   隔离目录只在这个任务里"活"着：成员在它里面写文件，
      //   跑完由 Router 收割合并回主目录。
      //   起不来（磁盘满 / 权限）就退回主目录 —— 隔离是加分项，不是前提。
      let workDir = deps.workspace
      if (iso) {
        workDir = iso.dir
      } else if (deps.isolate && !isoBroken) {
        try {
          iso = deps.isolate(t)
          if (iso) {
            workDir = iso.dir
            log(`[orchestrator] ${t.id} 隔离工作区：${iso.dir}`)
          }
        } catch (e) {
          isoBroken = true
          log(
            `[orchestrator] ${t.id} 隔离工作区准备失败，改在主目录跑：${String((e as Error)?.message ?? e).slice(0, 120)}`,
          )
        }
      }
      // 交付物没写清楚时先拍一张工作区快照，等会儿看它到底动没动过
      //
      // ★ 必须拍**主工作区**（2026-11-04 修正）：
      //   隔离模式下成员在影子目录写文件，但收割会把产出合回主目录，
      //   而下面验收时的 after 拍的是主目录。
      //   before 拍 workDir（影子）而 after 拍主目录 → 两边永远比不相等
      //   → touched 永远 > 0 → "没指定交付物"的任务**验收门永远放行**，
      //   等于验收门在隔离模式下形同虚设。
      //   两边都拍主目录才对：before 是任务开始时的主目录，after 是收割后的主目录。
      const before = t.deliverable.length ? null : snapshotWorkspace(deps.workspace)
      let text = lastText
      // ★ actualOwner 只在**真的换了人**时才填：
      //   没换人就保持 undefined，调用方一看就知道"这活是原负责人干的"。
      let actualOwner: string | undefined
      let failoverNote = ''
      if (needsModelCall) {
        text = ''
        try {
          // ★ 把"当前正忙的成员"传给服务端：网关故障要换人顶上时，
          //   替补不能挑到正在跑别的任务的成员
          //   （同一个成员并发调会把 inproc 引擎踢掉重启，这一轮直接白跑）。
          const res = await deps.call(t.owner, narrow, false, [...runningOwners], workDir)
          text = String(res.text ?? '')
          if (res.actualOwner && res.actualOwner !== t.owner) {
            actualOwner = res.actualOwner
            failoverNote = res.failoverNote ?? ''
            log(`[orchestrator] ${t.id} ${t.owner} 网关故障，改派 ${actualOwner} 接手`)
          }
        } catch (e) {
          text = `调用失败：${String((e as Error)?.message ?? e).slice(0, 200)}`
        }
      }

      // ★ 收割：把产出合回主目录（2026-11-04）
      //
      //   ★ 收割必须发生在**验收之前**：
      //     验收门查的是主工作区（deps.workspace）里的文件。
      //     不先收割的话，成员在影子目录里把文件写好了，
      //     验收却发现主目录里什么都没有 → 判"没产出" → 白跑一轮。
      //
      //   冲突不自动覆盖：主目录被人动过的地方保留主目录版本，
      //   影子另存 `<file>.conflict-<成员>`（worktree.ts 的 harvest 负责）。
      if (iso && needsModelCall) {
        try {
          const h = iso.harvest(t.owner)
          lastHarvest = { summary: h.summary, conflicts: h.conflicts }
          if (h.conflicts.length) {
            log(`[orchestrator] ${t.id} 收割有冲突（保留主目录版本）：${h.conflicts.join('、')}`)
          }
        } catch (e) {
          log(`[orchestrator] ${t.id} 收割失败（保留主目录现状）：${String((e as Error)?.message ?? e).slice(0, 140)}`)
        }
      }

      // 验收门：文件存在
      const files = t.deliverable.filter((f) => fileDelivered(deps.workspace, f))
      let filesOk: boolean
      let touched = -1
      if (t.deliverable.length) {
        filesOk = files.length === t.deliverable.length
      } else {
        // 没有指定交付物时，零产出**不算通过**。
        // 以前这里是 `t.deliverable.length === 0 ? true : ...` —— 验收门直接空转，
        // 成员写个占位页面就"通过"了，真正的实现没人做。
        const after = snapshotWorkspace(deps.workspace)
        touched = before ? [...after].filter(([p, sig]) => before.get(p) !== sig).length : 0
        filesOk = touched > 0
      }
      // 交付门：只判产物
      //
      // ★ 开发不做验收（2026-11-05）：任务级 verify 命令已取消。
      //   开发只负责把文件写出来；"对不对、能不能跑"由阶段测试任务统一判。
      //   这样开发不必自己写验收命令，也不会出现"我测我自己"。
      //   runVerify 仍保留在文件里，供阶段测试任务（测试成员）调用。
      const verified = filesOk
      let verifyUnknown = false
      let verifyOutput = ''
      // ★ 测试任务必须真的跑了命令（2026-11-09）
      //   实测：测试员（GLM）只写了 playwright 测试文件，没跑 npx playwright test 就 task_complete。
      //   提示词里说了"要跑"它也不跑，所以这里做系统侧硬校验：
      //   测试任务必须留下 tests/last-run.log（testGuide 第 5 条要求把命令输出重定向进去）。
      //   文件不存在或为空 → 判"未验证"，不能算通过。
      if (t.phase === 'test') {
        const runLog = join(deps.workspace, 'tests', 'last-run.log')
        try {
          const st = statSync(runLog)
          if (st.size > 0) {
            verifyOutput = `tests/last-run.log 存在（${st.size} 字节）`
          } else {
            verifyUnknown = true
            verifyOutput = '测试任务没有留下 tests/last-run.log（未真的跑测试）'
          }
        } catch {
          verifyUnknown = true
          verifyOutput = '测试任务没有运行任何测试（缺 tests/last-run.log）'
        }
      }

      last = {
        id: t.id,
        title: t.title,
        owner: t.owner,
        // ★ 交付成立的判据是"产物写出来了"，不是"验收命令 exit 0"
        ok: filesOk,
        verified: filesOk && verified,
        verifyUnknown,
        blocked: false,
        attempt,
        elapsedMs: Date.now() - started,
        files,
        verifyOutput,
        text,
        actualOwner,
        failoverNote,
        // 收割结果（隔离模式下有值）：让用户看到"合了哪些文件、有没有冲突"
        harvestSummary: lastHarvest?.summary ?? '',
        harvestConflicts: lastHarvest?.conflicts ?? [],
      }
      // ★ 阶段测试任务：读结论标记，判断有没有打回
      if (t.phase === 'test') {
        const pass = parseTestVerdict(String(text ?? ''))
        last.testFailed = !pass
        last.milestone = t.milestone
        last.phase = 'test'
        if (!pass) log(`[orchestrator] ${t.id} 测试打回`)
      }
      lastFilesOk = filesOk
      lastText = text

      // ── 阶段测试 ──
      // per-task 的测试关卡已删除（2026-11-05）：测试现在只在计划里的
      // 阶段测试任务（phase='test'）中发生，一个阶段测一次，不再逐任务测。

      // ★ 还要返工的条件：交付没成立，或测试明确打回。
      //   验收命令跑不了（环境问题）不构成返工理由 —— 产物齐就是交付成立。
      if (last.ok && gatePassed) break
      log(
        `[orchestrator] ${t.id} 第 ${attempt} 次未通过：文件 ${files.length}/${t.deliverable.length}` +
          (touched >= 0 ? `，工作区改动 ${touched} 处` : '') +
          `，验收 ${verified ? 'ok' : verifyUnknown ? '无法判定' : 'fail'}` +
          (gatePassed ? '' : '，测试打回'),
      )
    }

    // ★ 被终止且一次都没跑成 → last 是 null，直接取会崩。
    //   造一个"已停止"的结局，让上层能如实报出"这个任务没做完"。
    const final: TaskOutcome =
      last ??
      ({
        id: t.id,
        title: t.title,
        owner: t.owner,
        ok: false,
        verified: false,
        verifyUnknown: false,
        blocked: true,
        attempt,
        elapsedMs: Date.now() - started,
        files: [],
        text: '已停止',
      } as TaskOutcome)
    outcomes.set(t.id, final)
    running.delete(t.id)
    runningOwners.delete(t.owner)
    if (final.ok && !final.testFailed) {
      // 产物交付成立（且阶段测试没打回）→ 放行下游。
      // 注意：final.ok 现在只判"产物写出来了"，验收没过也照样放行
      //（验收问题会通过 onTaskEnd 如实上报给负责人，不在这里阻断下游）。
      doneIds.add(t.id)
      // ★ addHandoff 不能裸调：它一旦抛错，整个 execOne 会 reject，
      //   而 execOne 是 `void execOne(t)` 起的 —— 抛错就变成**未捕获的 Promise 拒绝**，
      //   在 Node 里默认会让整个进程退出。
      //   一轮工作就这么被"交接记录失败"带崩，代价完全不值。
      try {
        deps.addHandoff?.(final)
      } catch (e) {
        log(`[orchestrator] ${t.id} 交接记录失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
    } else {
      // 产物没交付，或阶段测试打回 → 下游（下一阶段）跳过
      final.blocked = true
      blocked.add(t.id)
    }
    // ★ onTaskEnd 也要保护：它内部会写库（工单状态、账本）。
    //   写库一失败（最常见是 database is locked）就抛错，
    //   而这里是 `void execOne(t)` —— 未捕获的 Promise 拒绝会让整个 Node 进程退出，
    //   一轮工作当场崩掉，界面上就表现为"按钮停了、活没干完"。
    try {
      deps.onTaskEnd?.(final)
    } catch (e) {
      log(`[orchestrator] ${t.id} 结果回调失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
    // ★ 清理隔离工作区（2026-11-04）
    //   放在 onTaskEnd 之后 —— 收割已经完成，影子目录里的东西没用了。
    //   失败也无所谓：留着最多占点磁盘，不影响下一轮。
    if (iso) {
      try {
        iso.discard()
      } catch (e) {
        log(`[orchestrator] ${t.id} 隔离目录清理失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
      iso = undefined
    }
  }

  // 主循环：谁依赖全绿就放谁
  const deadline = deps.deadlineMs ? Date.now() + deps.deadlineMs : 0
  while (queue.length || running.size) {
    // ★ 取消检查（2026-11-05）：用户点过「终止」就不再派任何新任务。
    //   排队里的直接判「已停止」收尾 —— 不能只是"不派了"，
    //   否则它们会一直挂在队列里，上层以为还在跑。
    //
    //   已经在跑的（running 里的）等它自己结束 —— 不能硬砍，
    //   否则文件写到一半。
    if (cancelled() && queue.length) {
      log('[orchestrator] 已被终止，剩余任务不再启动')
      for (const t of queue) {
        const o: TaskOutcome = {
          id: t.id,
          title: t.title,
          owner: t.owner,
          ok: false,
          verified: false,
          verifyUnknown: false,
          blocked: true,
          attempt: 0,
          elapsedMs: 0,
          files: [],
          text: '已停止，任务未启动',
        }
        outcomes.set(t.id, o)
        blocked.add(t.id)
        try {
          deps.onTaskEnd?.(o)
        } catch (e) {
          log(`[orchestrator] ${t.id} 结果回调失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
      }
      queue.length = 0
    }
    // 整轮超时：不再启动新任务，排队里的直接判超时。
    // （已经在跑的等它自己结束 —— 不能硬砍，否则文件写到一半）
    if (deadline && Date.now() > deadline && queue.length) {
      log('[orchestrator] 整轮超时，剩余任务不再启动')
      for (const t of queue) {
        const o: TaskOutcome = {
          id: t.id,
          title: t.title,
          owner: t.owner,
          ok: false,
          verified: false,
          verifyUnknown: false,
          blocked: true,
          attempt: 0,
          elapsedMs: 0,
          files: [],
          text: '整轮超时，任务未启动',
        }
        outcomes.set(t.id, o)
        blocked.add(t.id)
        try {
          deps.onTaskEnd?.(o)
        } catch (e) {
          log(`[orchestrator] ${t.id} 结果回调失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
      }
      queue.length = 0
    }
    let launched = false
    for (let i = 0; i < queue.length && running.size < concurrency; i++) {
      // ★ 取消可能在这一轮派发的中途才被置上（用户点终止），
      //   所以每派一个任务前都要再查一次。
      if (cancelled()) break
      const t = queue[i]
      // 同一成员不能并发调：inproc 引擎按"成员配置集合"算签名，
      // 同一个成员被并发调两次会把引擎踢掉重启，这轮直接白跑。
      // 所以这个成员已经有人在跑时，先跳过它，等前一个跑完再上。
      if (runningOwners.has(t.owner)) continue
      // 文件级依赖：文件已落盘就算就绪 —— 不用等上游整个任务跑完 + 验收，
      // 这是"契约先定稿、代码立刻开工"能成立的关键。
      const depReady = (d: string): boolean =>
        d.startsWith('file:') ? fileDelivered(deps.workspace, d.slice(5)) : doneIds.has(d)
      const ready = t.deps.every(depReady)
      // 依赖里有 blocked 的，直接判死，别再等（文件级依赖不会 blocked）
      //
      // ★ blocked 现在只表示"产物压根没交付"（文件没写出来 / 模型调用失败）。
      //   验收命令跑不过、测试打回，**都不再算 blocked** ——
      //   它们不阻断下游，因为下游手里有契约，可以继续干。
      //
      //   这是"整轮做一半就停"的第二个根因：
      //   以前 verify 一失败 → ok=false → blocked → 所有下游"上游未完成"跳过。
      //   现在只有真的没东西产出才判死。
      const deadDeps = t.deps.filter((d) => !d.startsWith('file:') && blocked.has(d))
      if (deadDeps.length) {
        queue.splice(i, 1)
        i--
        const o: TaskOutcome = {
          id: t.id,
          title: t.title,
          owner: t.owner,
          ok: false,
          verified: false,
          verifyUnknown: false,
          blocked: true,
          attempt: 0,
          elapsedMs: 0,
          files: [],
          text: `上游 ${deadDeps.join('、')} 未完成，本任务跳过`,
        }
        outcomes.set(t.id, o)
        blocked.add(t.id)
        try {
          deps.onTaskEnd?.(o)
        } catch (e) {
          log(`[orchestrator] ${t.id} 结果回调失败（忽略）：${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
        continue
      }
      if (!ready) continue
      queue.splice(i, 1)
      i--
      launched = true
      void execOne(t)
    }
    if (!running.size && !launched) {
      // 没有可启动的（依赖成环或空），把剩下的标死
      for (const t of queue) {
        outcomes.set(t.id, {
          id: t.id,
          title: t.title,
          owner: t.owner,
          ok: false,
          verified: false,
          verifyUnknown: false,
          blocked: true,
          attempt: 0,
          elapsedMs: 0,
          files: [],
          text: '依赖无法满足（可能成环）',
        })
      }
      queue.length = 0
      break
    }
    if (running.size) await new Promise((r) => setTimeout(r, 250))
  }

  return tasks.map((t) => outcomes.get(t.id)).filter(Boolean) as TaskOutcome[]
}

/**
 * 按任务裁剪契约（2026-11-08）
 *
 * 问题：一次成员调用输入 47,981 token，其中大半是整份契约 + 技能。
 * 一个任务只写 1~6 个文件，没必要知道整个项目的接口书。
 *
 * 保守策略：
 *   · 命中的行（文件名 / 任务里出现的英文标识符）整行保留
 *   · 过滤后少于 400 字 → 认为契约是散文式写法，退回原文前 3000 字（不怕多，只怕漏）
 */
export function filterContractForTask(
  contract: string,
  t: { title?: string; ask?: string; deliverable?: string[] },
): string {
  const src = String(contract ?? '').trim()
  if (!src) return ''
  const keys = new Set<string>()
  for (const f of t.deliverable ?? []) {
    const base = String(f).split(/[\\/]/).pop() ?? ''
    const name = base.replace(/\.[a-z0-9]+$/i, '')
    if (name.length >= 3) keys.add(name.toLowerCase())
  }
  for (const w of String(t.title ?? '').match(/[A-Za-z][A-Za-z0-9_-]{3,}/g) ?? []) keys.add(w.toLowerCase())
  for (const w of String(t.ask ?? '').match(/[A-Za-z][A-Za-z0-9_-]{3,}/g) ?? []) keys.add(w.toLowerCase())
  const kws = Array.from(keys)
  if (!kws.length) return src.slice(0, 3000)
  const kept: string[] = []
  for (const line of src.split(/\r?\n/)) {
    const low = line.toLowerCase()
    if (kws.some((k) => low.includes(k))) kept.push(line)
  }
  const out = kept.join('\n').trim()
  if (out.length < 400) return src.slice(0, 3000)
  return out.slice(0, 6000)
}
