/**
 * DAP 宿主验收（2026-12-22）
 *
 * 用法：node backend-ts/verify-dap-host.mjs
 *
 * 只钉协议层与安全性，不起真的调试适配器：
 *   · 切帧：完整一帧 / 粘包（多帧一次到）/ 半包（先到不误判）/ 坏 JSON（不崩）/ 超上限（丢弃）
 *   · 写帧：管道通了一次写完 / 管道堵死判超时 / 管道断了报出来
 *   · connect 的参数校验：adapter 必须是非空的绝对路径且真实存在的文件，
 *     目录、相对路径、不存在的文件一律拒绝，而且**绝不 spawn**
 *   · 会话清理：关端口、杀子进程、从会话表里摘掉，且幂等
 *
 * 真正的 spawn 路径不在这里跑（会拉起一个真实进程），所以所有 connect 用例
 * 都喂一个"一旦被调用就抛"的假 spawn —— 抛出来即说明契约破了。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const dapHost = require('../electron/dap-host.js')

const {
  registerDapHost,
  closeAllDap,
  closeSession,
  createFrameParser,
  validateAdapterPayload,
  sessions,
  MAX_MESSAGE_BYTES,
} = dapHost

let failed = 0
// 用例可能是同步的也可能是异步的，统一 await —— 异步用例失败必须算数
const check = async (name, fn) => {
  try {
    await fn()
    console.log(`✓ ${name}`)
  } catch (e) {
    failed += 1
    console.log(`✗ ${name} — ${String(e && e.message ? e.message : e).split('\n')[0]}`)
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-dap-'))
const fakeAdapter = path.join(tmp, 'adapter.exe')
fs.writeFileSync(fakeAdapter, 'not a real adapter')
const missingAdapter = path.join(tmp, 'missing.exe')

/** 按 DAP 的线协议拼一帧：Content-Length 头 + JSON body。 */
const frame = (obj) => {
  const body = Buffer.from(JSON.stringify(obj), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8'), body])
}

/** 收集切帧结果：消息进 got，出错进 errs。 */
const collector = () => {
  const got = []
  const errs = []
  const parser = createFrameParser(
    (m) => got.push(m),
    (e) => errs.push(String(e)),
  )
  return { got, errs, parser }
}

await check('导出面齐：注册 / 全量关闭 / 切帧器 / 参数校验', () => {
  assert.equal(typeof registerDapHost, 'function')
  assert.equal(typeof closeAllDap, 'function')
  assert.equal(typeof closeSession, 'function')
  assert.equal(typeof createFrameParser, 'function')
  assert.equal(typeof validateAdapterPayload, 'function')
  assert.ok(MAX_MESSAGE_BYTES > 0, '必须有单条消息上限')
})

await check('切帧：一整帧能拆出来', () => {
  const { got, errs, parser } = collector()
  parser.push(frame({ seq: 1, type: 'request', command: 'initialize' }))
  assert.equal(got.length, 1, `应该拆出 1 条消息，实际 ${got.length}`)
  assert.deepEqual(got[0], { seq: 1, type: 'request', command: 'initialize' })
  assert.equal(errs.length, 0, `不该有错：${errs.join(' / ')}`)
})

await check('切帧：粘包（多帧一次到）拆成多条', () => {
  const { got, errs, parser } = collector()
  parser.push(Buffer.concat([frame({ n: 1 }), frame({ n: 2 }), frame({ n: 3 })]))
  assert.equal(got.length, 3, `应该拆出 3 条消息，实际 ${got.length}`)
  assert.deepEqual(got.map((m) => m.n), [1, 2, 3])
  assert.equal(errs.length, 0)
})

await check('切帧：半包先到不误判，补齐后才出消息', () => {
  const { got, parser } = collector()
  const one = frame({ n: 9 })
  parser.push(one.subarray(0, 12))
  assert.equal(got.length, 0, '半包不能当完整消息')
  assert.equal(parser.pending(), true, '半包时应该还欠着数据')
  parser.push(one.subarray(12))
  assert.equal(got.length, 1, '补齐后应该出一条')
  assert.deepEqual(got[0], { n: 9 })
  assert.equal(parser.pending(), false, '补齐后不该再欠数据')
})

await check('切帧：头和 body 分开到也能拼上', () => {
  const { got, parser } = collector()
  const one = frame({ n: 42 })
  const cut = one.indexOf('\r\n\r\n') + 4
  parser.push(one.subarray(0, cut))
  assert.equal(got.length, 0)
  parser.push(one.subarray(cut))
  assert.equal(got.length, 1)
  assert.deepEqual(got[0], { n: 42 })
})

await check('切帧：坏 JSON 不抛异常，只记错', () => {
  const { got, errs, parser } = collector()
  const bad = Buffer.concat([Buffer.from('Content-Length: 5\r\n\r\n', 'utf8'), Buffer.from('{oops', 'utf8')])
  parser.push(bad)
  assert.equal(got.length, 0, '坏 JSON 不能变成消息')
  assert.equal(errs.length, 1, `坏 JSON 应该记一条错，实际 ${errs.length}`)
})

await check('切帧：坏 JSON 之后还能继续拆后面的正常帧', () => {
  const { got, errs, parser } = collector()
  const bad = Buffer.concat([Buffer.from('Content-Length: 5\r\n\r\n', 'utf8'), Buffer.from('{oops', 'utf8')])
  parser.push(Buffer.concat([bad, frame({ n: 7 })]))
  assert.equal(errs.length, 1)
  assert.equal(got.length, 1, '坏帧不能把后面的帧带偏')
  assert.deepEqual(got[0], { n: 7 })
})

await check('切帧：缺 Content-Length 的头被跳过，后面的帧照常', () => {
  const { got, errs, parser } = collector()
  parser.push(Buffer.concat([Buffer.from('X-Other: 1\r\n\r\n', 'utf8'), frame({ n: 8 })]))
  assert.equal(errs.length, 1, '缺 Content-Length 应该记一条错')
  assert.equal(got.length, 1)
  assert.deepEqual(got[0], { n: 8 })
})

await check('切帧：超过上限的帧被丢弃，后面的帧不跟着错位', () => {
  const { got, errs, parser } = collector()
  const body = Buffer.alloc(MAX_MESSAGE_BYTES + 1, 0x20)
  const tooBig = Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8'), body])
  parser.push(Buffer.concat([tooBig, frame({ n: 11 })]))
  assert.equal(got.length, 1, '超限帧不能变成消息')
  assert.deepEqual(got[0], { n: 11 }, '超限帧之后的帧要能正常拆出来')
  assert.ok(errs.length >= 1, '超限帧应该记一条错')
})

await check('写帧：管道通的时候一次写完，头和 body 连在一起', async () => {
  const writes = []
  const stream = { write: (buf) => { writes.push(buf); return true } }
  const r = await dapHost.writeFrame(stream, { id: 1, type: 'request' })
  assert.equal(r.ok, true)
  assert.equal(writes.length, 1, '头和 body 应该一次写完')
  const text = writes[0].toString('utf8')
  assert.ok(text.startsWith('Content-Length: '), `帧头不对：${text.slice(0, 40)}`)
  const body = JSON.parse(text.slice(text.indexOf('\r\n\r\n') + 4))
  assert.deepEqual(body, { id: 1, type: 'request' })
})

await check('写帧：管道堵死算写超时，不是不动声色地挂着', async () => {
  const stream = { write: () => false, on: () => {} }
  const r = await dapHost.writeFrame(stream, { a: 1 }, 30)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'timeout')
})

await check('写帧：管道已经断了要报出来，不能抛', async () => {
  const stream = { write: () => { throw new Error('EPIPE') } }
  const r = await dapHost.writeFrame(stream, { a: 1 })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'write')
})

await check('参数校验：adapter 必须非空', () => {
  const r = validateAdapterPayload({ adapter: '' })
  assert.equal(r.ok, false)
  assert.equal(typeof r.error, 'string')
  assert.ok(r.error.length > 0)
})

await check('参数校验：相对路径不算绝对路径', () => {
  assert.equal(validateAdapterPayload({ adapter: 'relative/adapter.exe' }).ok, false)
  assert.equal(validateAdapterPayload({ adapter: path.join('.', 'adapter.exe') }).ok, false)
})

await check('参数校验：不存在的文件不算适配器', () => {
  const r = validateAdapterPayload({ adapter: missingAdapter })
  assert.equal(r.ok, false)
  assert.ok(r.error.includes(missingAdapter), '错误里要说明是哪个路径')
})

await check('参数校验：目录不能当适配器', () => {
  const r = validateAdapterPayload({ adapter: tmp })
  assert.equal(r.ok, false)
  assert.ok(r.error.includes(tmp))
})

await check('参数校验：存在的文件才放行', () => {
  const r = validateAdapterPayload({ adapter: fakeAdapter })
  assert.equal(r.ok, true)
  assert.equal(r.adapter, fakeAdapter)
  assert.deepEqual(r.args, [])
  assert.equal(r.cwd, '')
})

await check('参数校验：args 必须是数组，cwd 必须是存在的目录，env 必须是对象', () => {
  assert.equal(validateAdapterPayload({ adapter: fakeAdapter, args: 'x' }).ok, false)
  assert.equal(validateAdapterPayload({ adapter: fakeAdapter, args: [1, 2] }).ok, true)
  assert.equal(validateAdapterPayload({ adapter: fakeAdapter, cwd: 'relative/dir' }).ok, false)
  assert.equal(validateAdapterPayload({ adapter: fakeAdapter, cwd: missingAdapter }).ok, false)
  assert.equal(validateAdapterPayload({ adapter: fakeAdapter, cwd: fakeAdapter }).ok, false)
  assert.equal(validateAdapterPayload({ adapter: fakeAdapter, cwd: tmp }).ok, true)
  assert.equal(validateAdapterPayload({ adapter: fakeAdapter, env: [] }).ok, false)
  assert.equal(validateAdapterPayload({ adapter: fakeAdapter, env: { A: '1' } }).ok, true)
})

await check('connect：非法参数一律拒绝，而且不 spawn', () => {
  const calls = []
  const fakeSpawn = (...a) => {
    calls.push(a)
    throw new Error('不该被调用的 spawn')
  }
  const event = { sender: {} }
  const bad = [
    { adapter: '' },
    { adapter: 'relative/adapter.exe' },
    { adapter: missingAdapter },
    { adapter: tmp },
  ]
  for (const payload of bad) {
    const r = dapHost.connectDap(event, payload, { spawn: fakeSpawn })
    assert.equal(r.ok, false, `应该拒绝：${JSON.stringify(payload)}`)
    assert.equal(typeof r.error, 'string')
    assert.ok(r.error.length > 0)
  }
  assert.equal(calls.length, 0, '拒绝时绝不能 spawn')
})

await check('connect：不在 Electron 主进程里时拒绝，而不是抛异常', () => {
  const calls = []
  const fakeSpawn = (...a) => {
    calls.push(a)
    throw new Error('不该被调用的 spawn')
  }
  const r = dapHost.connectDap({ sender: {} }, { adapter: fakeAdapter }, { spawn: fakeSpawn })
  assert.equal(r.ok, false)
  assert.equal(calls.length, 0, '拿不到 electron 时也不能 spawn')
})

await check('会话清理：关端口、杀子进程、从会话表摘掉，且幂等', () => {
  let closed = 0
  let killed = 0
  const fake = {
    id: 'dap-test-session',
    closed: false,
    port: { close: () => { closed += 1 } },
    child: { kill: () => { killed += 1 } },
  }
  sessions.set(fake.id, fake)
  closeSession(fake, 'test')
  assert.equal(fake.closed, true)
  assert.equal(closed, 1, '端口要关一次')
  assert.equal(killed, 1, '子进程要杀一次')
  assert.equal(sessions.has(fake.id), false, '会话要从表里摘掉')
  closeSession(fake, 'test-again')
  assert.equal(closed, 1, '重复关闭不能重复关端口')
  assert.equal(killed, 1, '重复关闭不能重复杀进程')
})

await check('会话清理：closeAllDap 把所有会话都收掉', () => {
  let killed = 0
  sessions.set('a', { id: 'a', closed: false, port: { close: () => {} }, child: { kill: () => { killed += 1 } } })
  sessions.set('b', { id: 'b', closed: false, port: { close: () => {} }, child: { kill: () => { killed += 1 } } })
  closeAllDap()
  assert.equal(killed, 2, '两个会话的子进程都要杀掉')
  assert.equal(sessions.size, 0, '会话表要清空')
})

await check('registerDapHost 注册的通道名是 dap:connect', () => {
  const handlers = new Map()
  registerDapHost({ ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) } })
  assert.ok(handlers.has('dap:connect'), '通道名必须是 dap:connect')
  assert.equal(typeof handlers.get('dap:connect'), 'function')
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${failed === 0 ? 'DAP 宿主验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
