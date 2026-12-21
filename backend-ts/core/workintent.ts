/**
 * 工作模式的意图/契约小工具（2026-11-27 从 server.ts 抽出）
 *
 * 这几段都是**纯判断**（读文本 / 读工作区文档），不碰运行时状态：
 *   · `isResumeIntent`        —— 用户这句"继续"是不是续跑
 *   · `looksLikeBugReport`    —— 用户是不是在报一个错（触发小修直达）
 *   · `looksLikeQuestionAboutError` —— 是"这错怎么处理？"的提问，不自动改代码
 *   · `readContractBrief`     —— 把契约文档正文摘出来喂给每个任务
 *
 * 搬出来只为让 server.ts 保持在线数预算内（D-1）；语义逐字未改。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * 把负责人（规划轮）写下的契约 / 计划文档正文摘出来。
 *
 * 为什么必须摘正文而不是只给文件名：
 * 成员拿到的任务描述往往只有一句"按 CONTRACT.md 搭后端骨架"，
 * 只有文件名没有内容 —— 成员只能自己去猜契约里写了什么，
 * 猜错就写出一套跟别人对不上的代码（前端按 A 写、后端按 B 写，最后谁也合不上）。
 * 把正文直接喂进去，成员开局就握着同一份基准。
 */
export function readContractBrief(workspace: string, candidates: string[]): string {
  const picked: string[] = []
  const push = (rel: string) => {
    const clean = String(rel || '').replace(/^[./\\]+/, '').trim()
    if (!clean || picked.includes(clean)) return
    picked.push(clean)
  }
  // ① 规划轮里负责人亲手写的文档（最准：就是这一轮定稿的契约）
  for (const c of candidates) push(c)
  // ② 兜底：工作区里约定俗成的契约文档名
  for (const n of ['CONTRACT.md', 'PROJECT_PLAN.md', 'PLAN.md', 'API.md', 'SPEC.md']) push(n)

  const parts: string[] = []
  const budget = Number(process.env.AT_CONTRACT_CHARS ?? 12000)
  let used = 0
  for (const rel of picked) {
    if (used >= budget) break
    let body = ''
    try {
      body = readFileSync(resolve(workspace, rel), 'utf8')
    } catch {
      continue
    }
    body = body.replace(/\s+$/, '').trim()
    if (!body) continue
    const room = budget - used
    if (body.length > room) body = body.slice(0, room) + '\n…（其余省略）'
    used += body.length
    parts.push(`【${rel}】\n${body}`)
  }
  if (!parts.length) return ''
  return (
    `【项目契约 —— 负责人已定稿，全员必须严格遵守，不得自行发挥】\n` +
    parts.join('\n\n') +
    `\n\n（以上就是你的唯一技术基准：接口路径、字段命名、响应体、目录划分都以它为准。` +
    `如果它跟你的任务描述有冲突，以契约为准；有疑问就在产出里写清楚，不要自己另发明一套。）`
  )
}

/**
 * 用户是不是在"报一个错误"（2026-11-09）
 *
 * 报错和"做新功能"是两种活：报错必须**先读代码定位**再派活，
 * 否则负责人只能凭空推演（实测 3547 字全是猜测，一个文件没读，最后什么也没修）。
 */
export function looksLikeBugReport(text: string): boolean {
  const t = String(text || '')
  if (!t.trim()) return false
  const hasSymptom =
    /(报错|错误|失败|异常|崩溃|不工作|打不开|白屏|没反应|超时|堆栈|闪退|500|502|503|404|400|Exception|Error|Traceback|failed|crash|should only be used|multiple keys|duplicate key|constraint|SQLException|NullPointerException|Caused by:)/i.test(
      t,
    )
  if (!hasSymptom) return false
  // “做一个/实现/新建……”首先是在要新功能，即使句子里提到“失败要提示”
  // （比如“状态失败时标红”）也不能自动降级成小修。确需跳过规划时，
  // 用户仍可显式点「直接修」。
  const looksLikeBuildRequest =
    /(做一个|做个|实现|开发|新建|搭建|加一个|加个|生成|设计|重写|改造|制作|编写)/.test(t)
  if (looksLikeBuildRequest) return false
  return true
}

/** 像在问"这报错怎么处理"，而不是"帮我修掉" —— 不自动改代码 */
export function looksLikeQuestionAboutError(text: string): boolean {
  const t = String(text ?? '').trim()
  if (!t) return false
  if (/[?？]\s*$/.test(t)) return true
  return /(怎么|为什么|为何|如何|是什么|能否|可以吗|解释一下|分析一下|排查一下)/.test(t)
}

/**
 * 判断用户这句话是不是"接着干"的意思。
 *
 * 为什么需要识别：
 * 工作模式一旦中断（引擎退出、数据库锁、用户点停），
 * 用户最自然的反应就是回一句"继续"。
 * 而以前这句话会被当成**全新的需求**再规划一遍 ——
 * 于是同一件事被拆解两次、派活两次、烧两遍钱，
 * 而且第二次规划出来的任务 id 跟第一次对不上，
 * 已经完成的活被当成没做过又重做一遍。
 *
 * 判定要保守：只有"短且明确"才当成续跑，
 * 否则一句"继续说说你的方案"会被误判成续跑，
 * 反而丢掉了用户的真实意图。
 */
export function isResumeIntent(text: string): boolean {
  const t = String(text ?? '').trim()
  if (!t) return false
  if (t.length > 24) return false
  return /^(继续|接着|接着干|继续干|继续做|接着做|恢复|恢复执行|继续吧|go on|continue|resume)[\s。！!，,、.]*$/i.test(t)
}
