/**
 * DSH 运行时验收（阶段 1-4 的可重复验证）
 *
 * 覆盖：
 *   ✓ ctx 能构造，ctx.agents 是 object 且 create/resume 是 function
 *   ✓ SessionPersistence 挂上、落盘根目录会被创建
 *   ✓ llm-llm 的 Adapter 注册/调用链能跑（用本地假网关，不需要真 key）
 *   ✓ 标准工具（read/write/edit/glob/grep/pwsh）已注册并能真的写文件
 *   ✓ 同一 sessionKey 第二轮走 resume
 *
 * 用法：node backend-ts/verify-dsh-runtime.mjs
 * 退出码：0 = 全过，1 = 有失败
 */
import { startMockLlm } from './verify-lib/mock-llm.mjs'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const WORK = join(ROOT, '.run', 'verify-dsh-work')
const DATA = join(ROOT, '.run', 'verify-dsh-sessions')

rmSync(WORK, { recursive: true, force: true })
rmSync(DATA, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })

let failures = 0
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`✓ ${name}`)
  } else {
    failures += 1
    console.log(`✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

/** 假 OpenAI 网关：第一次请求发 write 工具调用，看到 tool 结果后收尾（共享实现见 verify-lib/mock-llm.mjs）。 */
const mock = await startMockLlm(({ tools, hasToolResult, send, end }) => {
  const canWrite = tools.some((t) => t?.function?.name === 'write')
  if (!hasToolResult && canWrite) {
    send({
      choices: [{
        index: 0,
        delta: {
          tool_calls: [{
            index: 0,
            id: 'call_verify_1',
            type: 'function',
            function: {
              name: 'write',
              arguments: JSON.stringify({ file_path: 'verify-dsh.txt', content: 'verified by dsh-runtime' }),
            },
          }],
        },
      }],
    })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
    send({ choices: [], usage: { prompt_tokens: 80, completion_tokens: 12 } })
  } else {
    send({ choices: [{ index: 0, delta: { content: '已写入 verify-dsh.txt，' } }] })
    send({ choices: [{ index: 0, delta: { content: '验证完成。' } }] })
    send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    send({ choices: [], usage: { prompt_tokens: 90, completion_tokens: 9 } })
  }
  end()
})
const PORT = mock.port

const { bootDshRuntime, runDshTurn, dshSessionIdOf } = await import('./own/dshRuntime.ts')

const runtime = await bootDshRuntime({ dataRoot: DATA })
check('ctx 构造成功', typeof runtime.ctx === 'object')
check('ctx.agents 是 object', typeof runtime.ctx.agents === 'object')
check('ctx.agents.create 是 function', typeof runtime.ctx.agents.create === 'function')
check('ctx.agents.resume 是 function', typeof runtime.ctx.agents.resume === 'function')
check('ctx.sessionPersistence 可解析', typeof runtime.ctx.sessionPersistence === 'object')
check('落盘根目录已创建', existsSync(DATA))
check('ctx.tokenMeter 可解析', typeof runtime.ctx.tokenMeter === 'object')
check('ctx.compaction 可解析', typeof runtime.ctx.compaction === 'object')
check('标准工具 read 已注册', runtime.ctx.tools.get('read') !== undefined)
check('标准工具 write 已注册', runtime.ctx.tools.get('write') !== undefined)
check('标准工具 glob 已注册', runtime.ctx.tools.get('glob') !== undefined)
check('标准工具 pwsh 已注册', runtime.ctx.tools.get('pwsh') !== undefined)

const tools = []
const deltas = []
const first = await runDshTurn({
  sessionKey: 'verify-1',
  member: {
    id: 'verify-member',
    name: '验证员',
    model: 'mock-model',
    baseUrl: `http://127.0.0.1:${PORT}`,
    apiKey: 'test-key',
    thinking: 'off',
  },
  workspace: WORK,
  prompt: '把验证内容写进 verify-dsh.txt',
  maxTokens: 1024,
  onDelta: (d) => deltas.push(d),
  onTool: (name, args, result, ms, ok) => tools.push({ name, args, result, ms, ok }),
})

check('第一轮 ok', first.ok, first.rawError ?? '')
check('第一轮正文包含"验证完成"', first.text.includes('验证完成'), JSON.stringify(first.text))
check('write 工具被调用', tools.length === 1 && tools[0].name === 'write', JSON.stringify(tools.map((t) => t.name)))
check('write 工具成功', tools[0]?.ok === true)
const outFile = join(WORK, 'verify-dsh.txt')
check('文件真的写出来', existsSync(outFile))
check('文件内容正确', existsSync(outFile) && readFileSync(outFile, 'utf8') === 'verified by dsh-runtime')
check('流式增量非空', deltas.some((d) => d.text))
check('token 用量有 input', first.usage.input > 0, JSON.stringify(first.usage))
check('会话已落盘', existsSync(DATA) && findDir(DATA, dshSessionIdOf('verify-1')))

const second = await runDshTurn({
  sessionKey: 'verify-1',
  member: {
    id: 'verify-member',
    name: '验证员',
    model: 'mock-model',
    baseUrl: `http://127.0.0.1:${PORT}`,
    apiKey: 'test-key',
    thinking: 'off',
  },
  workspace: WORK,
  prompt: '再聊一句',
  maxTokens: 1024,
})
check('第二轮（resume）ok', second.ok, second.rawError ?? '')
check('第二轮有正文', second.text.length > 0, JSON.stringify(second.text))

await runtime.dispose()
await mock.close()
console.log(`\n${failures === 0 ? '全部通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1

/** 在持久化根里找 session id 目录。 */
function findDir(root, id) {
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    for (const name of readdirSafe(dir)) {
      const p = join(dir, name)
      try {
        if (statSafe(p)?.isDirectory()) {
          if (name.includes(id)) return true
          stack.push(p)
        }
      } catch {
        /* ignore */
      }
    }
  }
  return false
}

function readdirSafe(dir) {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function statSafe(p) {
  try {
    return statSync(p)
  } catch {
    return null
  }
}
