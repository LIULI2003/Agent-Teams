/**
 * 成员上下文落盘：AGENTS.md（团队级静态）+ 身份卡文件（成员级）+ 已读文件清单
 *
 * ★ 为什么必须落盘（2026-11-04 优化）
 *
 * harness 的会话历史是**每轮都要重发**的。所以凡是"每轮都带的静态文字"，
 * 都会被反复计费：跑 N 轮就是 N 份。
 *
 *   · 身份卡正文      4~7KB / 轮   ← 最肥的一块
 *   · 工作目录说明    ~400B  / 轮
 *   · 成本约束        ~120B  / 轮
 *
 * 而 harness 的 agent-instructions 插件（base bundle 已启用，maxBytes 65536）
 * 会把**工作目录下的 AGENTS.md 当作会话基线注入一次**，之后作为历史常驻 ——
 * 正好是"付一次而不是付 N 次"的形态。
 *
 * 于是分工变成：
 *   · 静态、跟人无关 → AGENTS.md（harness 基线，一次）
 *   · 静态、跟人有关（身份卡）→ .agentctx/<成员>.md（每成员一份，prompt 只给路径）
 *   · 动态（依赖状态、已读清单、记忆增量）→ prompt 里一行
 *
 * ★ 为什么身份卡不直接放进 AGENTS.md
 *
 * AGENTS.md 是**工作目录级**的文件，而一个组里多个成员共用同一个工作目录。
 * 若把各成员的卡片正文都塞进去：
 *   ① 4 张卡合计 ~21K 字符（约 60KB UTF-8），逼近甚至超过 maxBytes=65536，
 *      会被截断；而且每个成员每轮都要为别人的卡付费 —— 比现在更贵。
 *   ② 成员并发时改写同一个文件会互相污染（谁看到谁的卡）。
 * 所以：**卡正文按成员拆到独立文件**，AGENTS.md 里只放名册与路径，
 * 这两个都是组级静态内容，天然无冲突。
 *
 * ★ SHA-1 去重
 *
 * 每轮都算一遍内容摘要，跟盘上的一致就不写 —— 避免每轮都动文件、
 * 也避免把 harness 的文件监听（fs 工具 touch 后会重新注入指令）无谓地唤醒。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 工作目录级说明文件（harness 的指令候选名之一） */
export const AGENTS_FILE = 'AGENTS.md'
/** 身份卡目录（每成员一份） */
export const CARD_DIR = '.agentctx'
/** 已读文件清单 */
export const MANIFEST_FILE = '.read-manifest'
/** 我们托管的那一段的边界标记（用户自己的内容原样保留） */
export const BLOCK_BEGIN = '<!-- agentteams:begin -->'
export const BLOCK_END = '<!-- agentteams:end -->'

/** 成员名册里的一项 */
export interface RosterMember {
  /** 成员名（kimi / deepseek / glm …） */
  name: string
  /** 成员唯一 id */
  agentId: string
  /** 身份卡角色名（前端 / 后端 / 测试 / 负责人） */
  role: string
  /** 身份卡正文 */
  body: string
}

/** 工作目录的动态状态（会随时间变，所以只进 AGENTS.md 的说明、不进 prompt 的每轮正文） */
export interface WorkspaceFacts {
  hasPackage: boolean
  hasNodeModules: boolean
}

/** 内容指纹（去重用） */
export function sha1(text: string): string {
  return createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex')
}

/** 文件名安全化：成员名 + agentId 短哈希（防重名、防中文路径问题） */
export function slugFor(name: string, agentId = ''): string {
  const base =
    String(name ?? '')
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'member'
  const h = agentId ? createHash('sha1').update(String(agentId)).digest('hex').slice(0, 6) : ''
  return h ? `${base}-${h}` : base
}

/**
 * 从身份卡正文里提炼一句"角色摘要"。
 *
 * 身份卡的结构统一是「## 规则文档」+ 一段角色说明 + 「## Skill: xxx」，
 * 所以取第一段有效正文正好就是"这个人是谁、要遵守什么"，
 * 拿来当提示词里的一行角色提醒、以及 AGENTS.md 名册里的说明都够用。
 */
export function roleSummary(body: string, max = 140): string {
  let s = String(body ?? '')
  // 去掉最前面那行标题（## 规则文档 / # 角色 SKILL 之类）
  s = s.replace(/^\s*#{1,6}[^\n]*\n+/, '')
  const out: string[] = []
  for (const raw of s.split(/\r?\n/)) {
    const t = raw.trim()
    if (!t) {
      // 空行：前面已经收到内容就收尾；还没收到就继续往下找
      if (out.length) break
      continue
    }
    if (/^<br\s*\/?>$/i.test(t)) continue // <br /> 只是排版分隔，忽略
    if (/^#{1,6}\s/.test(t)) break // 到了下一节（如 ## Skill: xxx），收尾
    out.push(t.replace(/\s+/g, ' '))
    if (out.join(' ').length >= max) break
  }
  let t = out.join(' ').replace(/\s+/g, ' ').trim()
  if (t.length > max) t = `${t.slice(0, Math.max(1, max - 1))}…`
  return t
}

export function agentsMdPath(ws: string): string {
  return join(ws, AGENTS_FILE)
}

/** 身份卡文件名（不含目录） */
export function cardFileName(m: { name: string; agentId?: string }): string {
  return `${slugFor(m.name, m.agentId ?? '')}.md`
}

/** 身份卡相对工作目录的路径（写进提示词用，避免绝对路径泄露到无关地方） */
export function cardRelPath(m: { name: string; agentId?: string }): string {
  return `${CARD_DIR}/${cardFileName(m)}`
}

/** 我们托管的那一段的正文 */
export function buildAgentsBlock(members: RosterMember[], facts: WorkspaceFacts): string {
  const depLine = facts.hasNodeModules
    ? '依赖已经装好（node_modules 已存在）：先直接跑测试/命令，只有 package.json 变了或明确提示缺模块时才重新 npm install，不要每次开工都装一遍。'
    : facts.hasPackage
      ? '需要依赖时执行一次 npm install。'
      : '这里还没有 package.json，需要时再初始化。'
  // ★ 只有**真的绑定了身份卡**的成员才给卡片路径
  //   否则模型会照着名册去 read 一个根本不存在的文件（实测踩过：
  //   名册写着 .agentctx/deepseek-xxx.md，read 回来是"文件不存在"）。
  const withCard = members.filter((m) => String(m.body ?? '').trim())
  const noCard = members.filter((m) => !String(m.body ?? '').trim())
  const lines: string[] = []
  lines.push(BLOCK_BEGIN)
  lines.push('## 本工作区约定（Agent Teams 自动维护，请勿删除本块）')
  lines.push('')
  lines.push('### 工作目录规则')
  lines.push(
    '- **目录结构以计划/契约为准**：契约里写了 `backend/`、`frontend/` 就照它写，' +
      '不要另建 web/、app/、project/ 这类多余层级；契约没写清楚时才默认写在根下。',
  )
  lines.push(
    '- **命令的工作目录是项目根**：要跑 backend 的构建，必须显式指过去，' +
      '例如 `mvn -f backend/pom.xml` 或 `cd backend && mvn ...`；' +
      '直接 `mvn` 会在根目录找 pom.xml 然后报 "POM not found" —— 那不是文件没写成功。',
  )
  lines.push('- 缓存/依赖目录（.pnpm-store、.npm-cache、node_modules）不要建在项目里；安装时不要把 --cache 指到项目目录里。')
  lines.push(`- 依赖状态：${depLine}`)
  lines.push('')
  lines.push('### 成本约束')
  lines.push(
    '思维链只写判断和下一步（不超过 5 句）。禁止在思维链里写代码、写文件内容、写完整实现方案 —— ' +
      '那些是**产物**，要用 write 工具落到文件里；把代码写在思考里等于写了两遍，' +
      '思考按输出价计费、下一轮还要再抄进文件，一轮账单会翻几倍而产出为零。' +
      '要动手就直接调工具，不要先用思考把方案写完。' +
      '**要写的文件一次全部写完**：一条响应里把该写的都发出来，不要写一个等一次结果。' +
      '不要为了确认存在性去 ls/glob —— 项目快照已经给你了。' +
      '默认只跑受影响文件的定向检查；任务卡上的验收命令由系统在交付后执行，不要提前重复。完整 build 和整套测试只执行一次，源码未变化时复用成功结果。',
  )
  lines.push(
    '**并行批处理**：同一轮里能做几件事就一起做 —— 读多个文件、写多个文件、跑多条互不依赖的命令，' +
      '都在一次响应里把工具调用一起发出来，不要一次只发一个再想一遍。' +
      '每多分一轮，就多付一次完整上下文的钱、多写一段思维链。',
  )
  lines.push('')
  lines.push('### 团队名册与角色')
  if (members.length === 0) {
    lines.push('- （暂无成员）')
  } else {
    for (const m of withCard) {
      const rel = cardRelPath(m)
      const sum = roleSummary(m.body)
      lines.push(`- ${m.name}（${m.role || '成员'}）—— 身份卡全文：\`${rel}\``)
      if (sum) lines.push(`  角色要点：${sum}`)
    }
    for (const m of noCard) {
      lines.push(
        m.role
          ? `- ${m.name}（${m.role}）—— 在本项目里担任这个角色，跨任务不变`
          : `- ${m.name}（角色未指定）—— 按负责人指派行事即可`,
      )
    }
  }
  lines.push('')
  lines.push('### 两条硬规矩')
  if (withCard.length || members.some((m) => String(m.role ?? '').trim())) {
    lines.push(
      '1. 按名册里**你自己**那一行的角色做事，不要越界改别人的职责范围；' +
        '任务卡只是你当前要做的事，你的角色在整个项目周期里不变。',
    )
  } else {
    lines.push('1. 本组还没给成员定角色，直接按负责人指派做事。')
  }
  lines.push(`2. 已经读过的文件记在 \`${MANIFEST_FILE}\`（按成员分节）。你那一节里已有的文件不必重复读；确实需要内容时自己再 read 一次。`)
  lines.push('')
  lines.push(
    `> 注意：本文件、\`.${CARD_DIR}/\`、\`${MANIFEST_FILE}\` 是 Agent Teams 自动生成的**脚手架**，不是项目成果。` +
      `如果目录里除了它们没有别的文件，说明项目还没开始 —— 按新项目来做（先出计划书再派活）。`,
  )
  lines.push('')
  lines.push(BLOCK_END)
  return lines.join('\n')
}

/**
 * 把托管段写进工作目录的 AGENTS.md。
 *
 * ★ 用户自己的 AGENTS.md 内容原样保留
 *   工作区可能是用户真正的项目，里面已经有 AGENTS.md —— 直接覆盖会把人家的
 *   项目说明冲掉。所以只替换我们自己的标记块，没有标记块就追加到末尾。
 */
export function ensureAgentsMd(
  ws: string,
  members: RosterMember[],
  facts: WorkspaceFacts,
): { path: string; written: boolean; sha: string } {
  const path = agentsMdPath(ws)
  const block = buildAgentsBlock(members, facts)
  let current = ''
  try {
    if (existsSync(path)) current = readFileSync(path, 'utf8')
  } catch {
    current = ''
  }
  let next: string
  const bIdx = current.indexOf(BLOCK_BEGIN)
  const eIdx = current.indexOf(BLOCK_END)
  if (bIdx >= 0 && eIdx > bIdx) {
    // 正常情况：整块替换
    next = current.slice(0, bIdx) + block + current.slice(eIdx + BLOCK_END.length)
  } else if (bIdx >= 0) {
    // ★ 只有起始标记（上次写到一半被截断 / 手工改坏）—— 把残块整段丢掉再写，
    //   否则会攒出两个起始标记，名册越写越乱。
    next = current.slice(0, bIdx) + block + '\n'
  } else if (current.trim()) {
    next = `${current.replace(/\s+$/, '')}\n\n${block}\n`
  } else {
    next = `${block}\n`
  }
  const digest = sha1(next)
  if (current === next) return { path, written: false, sha: digest }
  try {
    writeFileSync(path, next, 'utf8')
    return { path, written: true, sha: digest }
  } catch {
    return { path, written: false, sha: digest }
  }
}

/** 从一行笔记里取出文件路径（模型会写成 "- todo.html — 覆盖前已读（旧版 254 行）"） */
function pathOfNote(line: string): string {
  const t = line.trim().replace(/^[-*]\s*/, '')
  if (!t) return ''
  // 失败/没读到的不要算"已读"
  if (/不存在|失败|未能|没读到/.test(t)) return ''
  const m = /^([^—–]+?)(?:\s+[—–]\s+.*)?$/.exec(t)
  const p = (m ? m[1] : t).trim()
  return p
}

/**
 * 角色提醒那一行（提示词里唯一与身份卡有关的内容）。
 *
 * ★ 关键：这里**不包含身份卡正文**
 *   正文在 .agentctx/<成员>.md 里，由 harness 的 AGENTS.md 基线指路；
 *   提示词只留一行（约 60 字符），原来每轮要带 4~7KB。
 */
/**
 * 成员必读段（内联进提示）—— 技术栈 / 工程结构**不在里面**：
 * 那两样归负责人管，成员从负责人派出的任务里拿，不在自己 prompt 里背。
 * 成员只背"怎么写才合格"：分层红线 / 请求封装 / 自检 / 交付 / 缺陷流程。
 */
const MEMBER_CORE_RE = /分层|红线|请求封装|自检|交付|流程|检查点|缺陷|必测点/

/** 负责人必读段 —— 它才是技术栈/工程结构/职责/分派/闸门的所有者 */
const LEAD_CORE_RE = /技术栈|工程结构|职责|分派|闸门|检查清单|契约|里程碑|交付|自检/

/**
 * 开工快照：一次把"项目长什么样"告诉它，省掉它自己 glob/read 的 2~3 轮。
 *
 * 只列结构 + 关键文件是否存在，**不塞文件正文** —— 正文按需读，
 * 塞正文会让每轮多几千 token，比省下的那两轮还贵。
 */
export function snapshotHint(ws: string, maxEntries = 40): string {
  if (!ws) return ''
  const skip = new Set([
    'node_modules', '.git', 'dist', 'build', 'target', '.idea', '.vscode',
    '.agentctx', '__pycache__', '.venv', 'venv', '.next', 'coverage',
  ])
  const lines: string[] = []
  let count = 0
  const walk = (dir: string, depth: number, prefix: string): void => {
    if (depth > 2 || count >= maxEntries) return
    let names: string[] = []
    try {
      names = readdirSync(dir).sort()
    } catch {
      return
    }
    for (const n of names) {
      if (count >= maxEntries) {
        lines.push(`${prefix}…（更多省略）`)
        return
      }
      if (skip.has(n) || n.startsWith('.read-manifest')) continue
      const full = join(dir, n)
      let isDir = false
      try {
        isDir = statSync(full).isDirectory()
      } catch {
        continue
      }
      lines.push(`${prefix}${n}${isDir ? '/' : ''}`)
      count += 1
      if (isDir) walk(full, depth + 1, `${prefix}  `)
    }
  }
  walk(ws, 1, '')
  if (!lines.length) {
    // 空工作区是正常起点（新项目）：明说一句，省掉它 glob 一圈发现空目录的那一轮
    return (
      '【项目快照】工作目录是空的（还没有任何文件）。' +
      '这是新项目：直接按任务创建骨架（package.json / pom.xml / 目录结构等），' +
      '不要去找现成文件、也不要先 ls 确认。'
    )
  }
  // 关键配置存在性：一句话说清，避免它再去 read 一遍确认
  const marks: string[] = []
  for (const f of ['package.json', 'pom.xml', 'build.gradle', 'vite.config.ts', 'tsconfig.json', 'docker-compose.yml', 'README.md']) {
    if (existsSync(join(ws, f))) marks.push(f)
  }
  return (
    // NOTE 2026-11-07: tell the model not to recite the snapshot.
    // Observed: planner spent 4045 chars of thinking copying these file names.
    `【项目快照】工作目录现有结构（不完整，省略了依赖/构建目录；` +
    `**看个大概就行，不要在思维里复述或逐条抄写**）：\n` +
    lines.join('\n') +
    (marks.length ? `\n已存在的关键文件：${marks.join('、')}（要用直接 read，不用先 ls 确认）` : '')
  )
}
