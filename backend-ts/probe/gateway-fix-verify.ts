/**
 * 修复验证探针：
 *   ① Qwen 去掉 developer role 后，完整工具调用流程是否跑通
 *   ② Qwen 对 max_completion_tokens vs max_tokens 是否真的限长
 *   ③ GLM 按引擎实际发的参数（含 thinking+reasoning_effort+23个工具）能否正常出工具调用
 */
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { agentKeys } from '../core/dpapi.ts'

const here = process.cwd()
const ROOT = existsSync(resolve(here, 'Release/data')) ? here : resolve(here, '..')
process.env.AT_ROOT = ROOT

const db = new DatabaseSync(resolve(ROOT, 'Release/data/agentteams.db'))
const rows = db.prepare('SELECT id,name,base_url,model,api_key FROM agents').all() as Array<{
  id: string
  name: string
  base_url: string
  model: string
  api_key: string
}>
const keys = await agentKeys(rows)

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '写入文件',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
    },
  },
]

async function call(
  who: string,
  t: { base_url: string; model: string },
  key: string,
  body: Record<string, unknown>,
  label: string,
): Promise<void> {
  const url = `${t.base_url.replace(/\/$/, '')}/chat/completions`
  const t0 = Date.now()
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 90_000)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    const text = await res.text()
    let detail = text.replace(/\s+/g, ' ').slice(0, 260)
    try {
      const j = JSON.parse(text)
      if (j.choices?.[0]?.message) {
        const m = j.choices[0].message
        const tc = m.tool_calls
          ? `tool_calls=${m.tool_calls.map((x: any) => `${x.function?.name}(${String(x.function?.arguments).slice(0, 60)})`).join(',')}`
          : ''
        detail = `content=${JSON.stringify(String(m.content ?? '').slice(0, 70))} ${tc} usage=${JSON.stringify(j.usage ?? {})}`
      }
    } catch {
      /* 原样 */
    }
    console.log(`  [${res.ok ? 'OK ' : 'ERR'}] ${label}\n        ${res.status} (${Date.now() - t0}ms) ${detail}`)
  } catch (e) {
    console.log(`  [ERR] ${label}\n        异常 (${Date.now() - t0}ms): ${String((e as Error)?.message ?? e).slice(0, 180)}`)
  }
}

for (const name of ['Qwen', 'GLM']) {
  const t = rows.find((r) => r.name === name)
  if (!t) continue
  const key = keys.get(t.id) ?? ''
  console.log('\n' + '#'.repeat(74))
  console.log(`成员 ${name} | ${t.model}`)

  if (name === 'Qwen') {
    console.log('\n-- ① 去掉 developer role 后的完整流程 --')
    await call(name, t, key, {
      model: t.model,
      messages: [
        { role: 'system', content: '你是一个会写文件的助手。需要写文件时必须调用 write_file 工具。' },
        { role: 'user', content: '在工作区根目录写 hello.txt，内容一行 hi。' },
      ],
      tools: TOOLS,
      tool_choice: 'auto',
      max_tokens: 2048,
      enable_thinking: true,
      reasoning_effort: 'low',
      stream: false,
    }, 'system role + tools + max_tokens + enable_thinking')

    console.log('\n-- ② max_completion_tokens 是否真的限长 --')
    await call(name, t, key, {
      model: t.model,
      messages: [{ role: 'user', content: '用中文详细介绍一下量子计算的历史、原理与现状，不少于 800 字。' }],
      max_completion_tokens: 100,
      stream: false,
    }, 'max_completion_tokens=100（期望被截断到 ~100）')
    await call(name, t, key, {
      model: t.model,
      messages: [{ role: 'user', content: '用中文详细介绍一下量子计算的历史、原理与现状，不少于 800 字。' }],
      max_tokens: 100,
      stream: false,
    }, 'max_tokens=100（期望被截断到 ~100）')
  } else {
    console.log('\n-- ③ 按引擎实际发的参数（system role + thinking + reasoning_effort）出工具调用 --')
    await call(name, t, key, {
      model: t.model,
      messages: [
        { role: 'system', content: '你是一个会写文件的助手。需要写文件时必须调用 write_file 工具。' },
        { role: 'user', content: '在工作区根目录写 hello.txt，内容一行 hi。' },
      ],
      tools: TOOLS,
      tool_choice: 'auto',
      max_tokens: 2048,
      thinking: { type: 'enabled', clear_thinking: false },
      reasoning_effort: 'low',
      stream: false,
    }, 'system role + tools + thinking + reasoning_effort')
  }
}
process.exit(0)
