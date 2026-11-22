/**
 * engine/ 的冒烟测试（2026-11-22）
 *
 * 回答一个问题：**抄进来的 DSH 引擎，到底只是"文件在那"，还是真的能跑？**
 *
 * 三层验证，逐层加码：
 *   1. 模块能加载（import 不炸）
 *   2. 纯函数算得对（输入 → 输出符合预期）
 *   3. **核心机制能跑**（cordis 容器 / 插件注册 / 服务解析 / 事件系统）
 *
 * 用法：node engine/smoke.mjs
 * 退出码：0 = 全过，1 = 有失败
 */
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const imp = (pkg) => import(pathToFileURL(join(HERE, pkg, 'lib', 'index.js')).href)

const results = []
function ok(name, detail = '') {
  results.push(['✓', name, detail])
}
function bad(name, detail = '') {
  results.push(['✗', name, detail])
}
function warn(name, detail = '') {
  results.push(['⚠', name, detail])
}

// ════════ 第 1 层：全部能加载 ════════
console.log('════════ 第 1 层：模块加载 ════════')
// 需要不可搬运依赖的包（原生 addon / 第三方 SDK / vendor 里根本不存在的包）
const KNOWN_UNAVAILABLE = new Set([
  'sandbox-sandbox-local', // node-addon-system（原生 .node，vendor 无源码）
  'session-session-persistence-jsonl', // 同上
  'interaction-tool-ask-user', // dsh-user-questions（vendor 里不存在）
  'subagent-subagent-codex', // dsh-sdk-protocol（在 sdk/client 里，非独立包）
  'subagent-subagent-dsh-sdk', // dsh-sdk-client（同上）
  'subagent-subagent-claude-code', // @anthropic-ai/claude-agent-sdk（第三方，装不进来）
])
let loaded = 0
let skipped = 0
for (const d of readdirSync(HERE, { withFileTypes: true })) {
  if (!d.isDirectory()) continue
  const idx = join(HERE, d.name, 'lib', 'index.js')
  if (!existsSync(idx)) continue
  try {
    await import(pathToFileURL(idx).href)
    loaded++
  } catch (e) {
    if (KNOWN_UNAVAILABLE.has(d.name)) {
      skipped++
      continue
    }
    bad(`加载 ${d.name}`, String(e && e.message ? e.message : e).slice(0, 120))
  }
}
ok(`模块加载：${loaded} 个成功，${skipped} 个已知不可用`)

// ════════ 第 2 层：纯函数算得对 ════════
console.log('\n════════ 第 2 层：纯函数行为 ════════')

// fs-fs-patch：解析并应用补丁
try {
  const { parsePatch, applyHunks } = await imp('fs-fs-patch')
  const [file] = parsePatch(`*** Begin Patch
*** Update File: hello.txt
@@
 line one
-line two
+line 2 changed
 line three
*** End Patch`)
  const r = applyHunks('line one\nline two\nline three\n', file.hunks)
  if (r.ok && r.after.includes('line 2 changed')) ok('fs-fs-patch 应用补丁', JSON.stringify(r.after))
  else bad('fs-fs-patch 应用补丁', JSON.stringify(r).slice(0, 100))
} catch (e) {
  bad('fs-fs-patch', String(e.message).slice(0, 100))
}

// util-code-language：文件名 → 语言
try {
  const { languageForPath } = await imp('util-code-language')
  const got = [languageForPath('a.ts'), languageForPath('b.py'), languageForPath('c.rs')]
  if (got.join('/') === 'typescript/python/rust') ok('languageForPath', got.join('/'))
  else bad('languageForPath', got.join('/'))
} catch (e) {
  bad('languageForPath', String(e.message).slice(0, 100))
}

// util-deque：pushBack / popFront
try {
  const { Deque } = await imp('util-deque')
  const d = new Deque()
  d.pushBack(1)
  d.pushBack(2)
  d.pushBack(3)
  const a = d.popFront()
  const b = d.popFront()
  if (a === 1 && b === 2) ok('Deque pushBack×3 → popFront×2', `${a},${b}`)
  else bad('Deque', `${a},${b}`)
} catch (e) {
  bad('Deque', String(e.message).slice(0, 100))
}

// util-chunked-list：追加 + 迭代
try {
  const { appendChunkedList, iterateChunkedList } = await imp('util-chunked-list')
  let head
  for (const v of ['a', 'b', 'c']) head = appendChunkedList(head, v)
  const all = [...iterateChunkedList(head)]
  if (JSON.stringify(all) === '["a","b","c"]') ok('chunked-list 追加/迭代', JSON.stringify(all))
  else bad('chunked-list', JSON.stringify(all))
} catch (e) {
  bad('chunked-list', String(e.message).slice(0, 100))
}

// util-brand
try {
  const { brandString, brandNumber } = await imp('util-brand')
  if (brandString('abc') === 'abc' && brandNumber(42) === 42) ok('brandString / brandNumber')
  else bad('brandString / brandNumber')
} catch (e) {
  bad('brandString', String(e.message).slice(0, 100))
}

// llm-llm 的 HarnessError：code 是机器可路由字段
try {
  const { HarnessError } = await imp('llm-llm')
  const e = new HarnessError('bad key', 'INVALID_CREDENTIAL_CODE')
  if (e.code === 'INVALID_CREDENTIAL_CODE') ok('HarnessError(message, code)', e.code)
  else bad('HarnessError', e.code)
} catch (e) {
  bad('HarnessError', String(e.message).slice(0, 100))
}

// core-tools 的 JsonSchemaError：violations 拼进 message
try {
  const { JsonSchemaError } = await imp('core-tools')
  const e = new JsonSchemaError(['a must be string', 'b is required'])
  if (e.message.includes('a must be string') && e.code === 'UNSUPPORTED_SCHEMA') ok('JsonSchemaError', e.code)
  else bad('JsonSchemaError', e.code)
} catch (e) {
  bad('JsonSchemaError', String(e.message).slice(0, 100))
}

// BlockAssembler：流式 chunk → 完整 assistant 消息（agent 循环的消息层）
try {
  const { BlockAssembler } = await imp('llm-llm')
  const a = new BlockAssembler()
  a.push({ type: 'block-start', index: 0, blockType: 'text' })
  a.push({ type: 'text-delta', index: 0, text: '我先读一下文件。' })
  a.push({ type: 'block-end', index: 0, block: { type: 'text', text: '我先读一下文件。' } })
  a.push({ type: 'block-start', index: 1, blockType: 'tool-call' })
  a.push({ type: 'tool-call-delta', index: 1, id: 'call_1', name: 'read_file' })
  a.push({ type: 'tool-call-delta', index: 1, argumentsDelta: '{"file_path":' })
  a.push({ type: 'tool-call-delta', index: 1, argumentsDelta: '"a.txt"}' })
  a.push({ type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call_1', name: 'read_file', arguments: '{"file_path":"a.txt"}' } })
  a.push({ type: 'finish', reason: 'tool-calls' })
  const msg = a.message()
  const s = JSON.stringify(msg)
  const good =
    msg.role === 'assistant' &&
    Array.isArray(msg.content) &&
    msg.content.length === 2 &&
    s.includes('read_file') &&
    s.includes('a.txt') &&
    msg.source?.kind === 'model'
  if (good) ok('BlockAssembler 流式 → assistant 消息（含 tool-call）', 'content 2 项')
  else bad('BlockAssembler', s.slice(0, 150))
} catch (e) {
  bad('BlockAssembler', String(e.message).slice(0, 100))
}

// AssistantStreamAccumulator：思考 / 正文分离
try {
  const { AssistantStreamAccumulator, joinAssistantStreamText } = await imp('llm-llm')
  const acc = new AssistantStreamAccumulator()
  let t = 1000
  const feed = (chunk) => {
    acc.push({ time: t, chunk })
    t += 25
  }
  feed({ type: 'reasoning-delta', index: 0, text: '先想想…' })
  feed({ type: 'text-delta', index: 0, text: '好的，' })
  feed({ type: 'text-delta', index: 0, text: '这就写。' })
  const text = joinAssistantStreamText(acc.snapshot())
  if (text === '好的，这就写。') ok('AssistantStreamAccumulator 思考/正文分离', JSON.stringify(text))
  else bad('AssistantStreamAccumulator', JSON.stringify(text))
} catch (e) {
  bad('AssistantStreamAccumulator', String(e.message).slice(0, 100))
}

// ════════ 第 3 层：核心机制能跑 ════════
console.log('\n════════ 第 3 层：cordis 容器 ════════')
try {
  const { Context, EventsService, RegistryService, LoggerService } = await imp('cordis')
  const ctx = new Context()
  ok('new Context()')

  ctx.plugin(EventsService)
  ctx.plugin(RegistryService)
  ctx.plugin(LoggerService)
  await new Promise((r) => setTimeout(r, 200))
  if (ctx.events && ctx.registry && ctx.logger) ok('ctx.plugin ×3（events/registry/logger）')
  else bad('插件注册', '服务没解析到 ctx 上')

  // 事件系统
  let got = null
  ctx.events.on('smoke-event', (x) => {
    got = x
  })
  ctx.emit('smoke-event', 42)
  if (got === 42) ok('事件系统 emit → on', '收到 42')
  else bad('事件系统', String(got))

  // 真正的 DSH 服务能不能挂上去
  try {
    const { TokenMeter } = await imp('llm-token-meter')
    ctx.plugin(TokenMeter)
    await new Promise((r) => setTimeout(r, 150))
    ok('ctx.plugin(TokenMeter) —— 真的是 DSH 的服务')
  } catch (e) {
    bad('ctx.plugin(TokenMeter)', String(e.message).slice(0, 120))
  }

  try {
    const storageMod = await imp('storage-storage')
    ctx.plugin(storageMod.default)
    await new Promise((r) => setTimeout(r, 150))
    if (ctx.storage !== undefined) ok('ctx.plugin(storage) → ctx.storage 可解析', typeof ctx.storage)
    else warn('ctx.plugin(storage)', '注册了但 ctx.storage 还是 undefined')
  } catch (e) {
    bad('ctx.plugin(storage)', String(e.message).slice(0, 120))
  }
} catch (e) {
  bad('cordis 容器', String(e && e.stack ? e.stack : e).slice(0, 300))
}

// ════════ 汇总 ════════
const pass = results.filter((r) => r[0] === '✓').length
const fail = results.filter((r) => r[0] === '✗').length
const warnN = results.filter((r) => r[0] === '⚠').length
console.log('\n════════ 汇总 ════════')
for (const [mark, name, detail] of results) {
  if (mark === '✓' && name.startsWith('模块加载')) console.log(`  ${mark} ${name}`)
  else if (mark !== '✓' || detail) console.log(`  ${mark} ${name}${detail ? '  → ' + detail : ''}`)
  else console.log(`  ${mark} ${name}`)
}
console.log(`\n  ${pass} 通过 / ${fail} 失败 / ${warnN} 警告`)
process.exitCode = fail > 0 ? 1 : 0
