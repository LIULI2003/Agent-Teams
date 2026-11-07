/**
 * reasoning 档位探测（2026-11-07）
 *
 * 目的：确认四家网关各自接受哪种"关掉/压低思考"的写法，
 *       好决定 buildPatch 里给每个模型声明哪种 thinkingFormat。
 *
 * 对每个成员发 4 个极小请求（max_tokens 32），只问一句 "1+1=?"：
 *   A  基线：什么都不带
 *   B  reasoning_effort: "low"
 *   C  thinking: { type: "disabled" }
 *   D  enable_thinking: false
 *
 * 记录：HTTP 状态 / 是否报错 / reasoning_tokens（能拿到就记）。
 * 判读：
 *   · 400 或 error     → 这家不接受该写法
 *   · 200 且能跑       → 接受
 *   · reasoning 变少   → 该写法真的生效
 */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

const ROOT = process.env.AT_ROOT || process.cwd()
const DB = process.env.AT_DB || join(ROOT, 'Release', 'data', 'agentteams.db')

const VARIANTS = [
  { key: 'A-base', extra: {} },
  { key: 'B-effort', extra: { reasoning_effort: 'low' } },
  { key: 'C-thinking', extra: { thinking: { type: 'disabled' } } },
  { key: 'D-enable', extra: { enable_thinking: false } },
]

function endpoint(base) {
  const b = String(base || '').replace(/\/+$/, '')
  if (!b) return ''
  return /\/v\d+$|\/v1$/i.test(b) ? `${b}/chat/completions` : `${b}/v1/chat/completions`
}

async function probe(agent, variant) {
  const url = endpoint(agent.base_url)
  const body = {
    model: agent.model,
    messages: [{ role: 'user', content: '只回复两个字：收到' }],
    max_tokens: 32,
    stream: false,
    ...variant.extra,
  }
  const started = Date.now()
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${agent.api_key}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45000),
    })
    const text = await res.text()
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch {
      /* 非 JSON */
    }
    const usage = parsed?.usage ?? {}
    const reasoning =
      usage.completion_tokens_details?.reasoning_tokens ??
      usage.reasoning_tokens ??
      parsed?.choices?.[0]?.message?.reasoning_content?.length ??
      undefined
    const errMsg = parsed?.error
      ? String(parsed.error.message ?? parsed.error).slice(0, 120)
      : res.status >= 400
        ? text.slice(0, 120).replace(/\s+/g, ' ')
        : ''
    return {
      ok: res.status < 400,
      status: res.status,
      ms: Date.now() - started,
      reasoning,
      completion: usage.completion_tokens,
      err: errMsg,
    }
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - started, err: String(e?.message ?? e).slice(0, 120) }
  }
}

const db = new DatabaseSync(DB)
const agents = db
  .prepare('SELECT name, base_url, model, api_key FROM agents')
  .all()
  .filter((a) => a.api_key && a.base_url)

console.log(`探测 ${agents.length} 个成员，每个 ${VARIANTS.length} 种写法\n`)

for (const agent of agents) {
  console.log(`=== ${agent.name} · ${agent.model} · ${agent.base_url}`)
  for (const variant of VARIANTS) {
    const r = await probe(agent, variant)
    const flag = r.ok ? '✅' : '❌'
    const extra = r.ok
      ? `completion=${r.completion ?? '-'} reasoning=${r.reasoning ?? '-'}`
      : `err=${r.err}`
    console.log(`  ${flag} ${variant.key.padEnd(11)} ${String(r.status).padEnd(4)} ${String(r.ms).padStart(6)}ms  ${extra}`)
  }
  console.log('')
}

db.close?.()
console.log('探测结束')
