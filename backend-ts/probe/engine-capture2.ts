/**
 * 引擎实发请求抓包（fetch 拦截版）：
 *
 * 与 engine-capture.ts 的区别 —— 上一版把 baseURL 改成了本地代理地址，
 * 这会让 pi-ai 的 detectCompat 看到错误的 baseUrl（例如 GLM 认不出
 * "open.bigmodel.cn" → 误判成非标准网关），抓到的字段不真实。
 *
 * 这一版保留**真实 baseURL**，只把底层 fetch 换掉：
 *   ① 记录引擎实际发出的请求体
 *   ② 原样转发到真实网关，拿到真实响应
 * 于是既看到真实请求，又拿到网关真实反应。
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentKeys } from '../core/dpapi.ts'

const here = process.cwd()
const ROOT = existsSync(resolve(here, 'Release/data')) ? here : resolve(here, '..')
process.env.AT_ROOT = ROOT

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

// ── 拦截全局 fetch ──
const realFetch = globalThis.fetch
const seen = new Set<string>()
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = typeof input === 'string' ? input : String(input?.url ?? input)
  const body = typeof init?.body === 'string' ? init.body : undefined

  if (/chat\/completions/.test(url) && body) {
    const who = targets.find((t) => url.includes(t.base_url.replace(/\/$/, '').split('/')[2]))?.name ?? 'unknown'
    let parsed: any = {}
    try {
      parsed = JSON.parse(body)
    } catch {
      /* ignore */
    }
    const roles = (parsed.messages ?? []).map((m: any) => m.role)
    const sig = `${who}|${Object.keys(parsed).sort().join(',')}|${roles.join('>')}`
    if (!seen.has(sig)) {
      seen.add(sig)
      console.log(`\n[抓包] ${who}  ${url}`)
      console.log(`  顶层字段: ${Object.keys(parsed).join(', ')}`)
      console.log(`  roles    : ${roles.join(' → ')}`)
      for (const k of [
        'max_tokens',
        'max_completion_tokens',
        'reasoning_effort',
        'thinking',
        'enable_thinking',
        'store',
        'temperature',
        'top_p',
        'tool_choice',
        'parallel_tool_calls',
      ]) {
        if (parsed[k] !== undefined) console.log(`  ${k} = ${JSON.stringify(parsed[k])}`)
      }
      if (parsed.tools) console.log(`  tools: ${parsed.tools.length} 个`)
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
await ensureBooted(configs, 2048, ROOT)
console.log('\n引擎已启动，开始逐个调用\n')

for (const t of targets) {
  console.log('\n' + '='.repeat(74))
  console.log(`▶ 引擎调用成员 ${t.name}（model=${t.model}, thinking=${t.thinking}）`)
  const res = await inprocTurn({
    agentId: t.id,
    sessionId: `cap2-${t.name}-${Date.now()}`,
    prompt: '用一句话介绍你自己。',
    cwd: ROOT,
    maxTokens: 1024,
    timeoutMs: 120000,
  })
  console.log(`\n  结果 ok=${res.ok}  error=${res.error ?? '(无)'}`)
  console.log(`  正文: ${res.text.slice(0, 240) || '(空)'}`)
}
process.exit(0)
