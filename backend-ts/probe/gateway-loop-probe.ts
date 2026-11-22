/**
 * 完整循环验证：GLM / Qwen 各跑一次真实的多轮工具任务。
 *
 * 这是生产路径真正会走的流程：
 *   第 1 轮：模型出工具调用 → 引擎执行工具 → 结果回灌 → 第 2 轮 → ……
 * 重点观察：
 *   · 工具调用能否被引擎正确解析
 *   · 思考内容（reasoning_content）在多轮里怎么回传
 *   · max_tokens 够不够（思考吃光额度 → 正文空 → 判"没有产出"）
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentKeys } from '../core/dpapi.ts'

const here = process.cwd()
const ROOT = existsSync(resolve(here, 'Release/data')) ? here : resolve(here, '..')
process.env.AT_ROOT = ROOT

const WS = resolve(ROOT, 'Release/data/_gate-probe-ws')
rmSync(WS, { recursive: true, force: true })
mkdirSync(WS, { recursive: true })

const db = new DatabaseSync(resolve(ROOT, 'Release/data/agentteams.db'))
const rows = db.prepare('SELECT id,name,base_url,model,api_key,thinking FROM agents').all() as Array<{
  id: string
  name: string
  base_url: string
  model: string
  api_key: string
  thinking: string
}>
const keys = await agentKeys(rows)
const targets = rows.filter((r) => /GLM|Qwen/i.test(r.name))

// 记录每个成员发出的请求，观察多轮里字段与角色的变化
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = typeof input === 'string' ? input : String(input?.url ?? input)
  const body = typeof init?.body === 'string' ? init.body : undefined
  if (/chat\/completions/.test(url) && body) {
    try {
      const p = JSON.parse(body)
      const who = targets.find((t) => url.includes(new URL(t.base_url).host))?.name ?? '?'
      const roles = (p.messages ?? []).map((m: any) => m.role)
      const hasReason = (p.messages ?? []).some((m: any) => m.reasoning_content || m.reasoning)
      console.log(
        `   [${who}] 字段=${Object.keys(p).join(',')} | roles=${roles.join('>')} | 上一轮带思考=${hasReason}`,
      )
    } catch {
      /* ignore */
    }
  }
  return realFetch(input, init)
}) as typeof fetch

const { ensureBooted, inprocTurn } = await import('../core/inproc.ts')

const configs = targets.map((t) => ({
  agentId: t.id,
  baseUrl: t.base_url,
  model: t.model,
  apiKey: keys.get(t.id) ?? '',
  thinking: t.thinking,
}))
await ensureBooted(configs, 4096, WS)
console.log('引擎已启动\n')

for (const t of targets) {
  console.log('\n' + '='.repeat(74))
  console.log(`▶ ${t.name}（${t.model}）跑一个真任务：写文件 + 读回来`)
  const t0 = Date.now()
  const res = await inprocTurn({
    agentId: t.id,
    sessionId: `loop-${t.name}-${Date.now()}`,
    prompt:
      '在工作区根目录创建 hello.txt，内容就一行 hi。写完用 read 工具把内容读出来确认。完成后用一句话告诉我文件路径。',
    cwd: WS,
    maxTokens: 4096,
    timeoutMs: 240000,
  })
  console.log(`\n  → ok=${res.ok}  耗时=${Date.now() - t0}ms  error=${res.error ?? '(无)'}`)
  console.log(`  → 正文: ${res.text.slice(0, 300) || '(空)'}`)
}
process.exit(0)
