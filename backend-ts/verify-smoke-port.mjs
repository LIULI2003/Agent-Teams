/**
 * 功能验收 runner 的端口归属回归。
 *
 * 必须证明：
 *   1. 端口已被占用时立即失败，不能连接到旧服务；
 *   2. 端口空闲时能启动本轮进程、命中探针并完成收尾。
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runSmoke } from './capability/smoke.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

function listen(port = 0) {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.end('HTTP/1.1 503 Busy\r\nContent-Length: 0\r\n\r\n'))
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port }, () => resolve(server))
  })
}

function close(server) {
  return new Promise((resolve) => server.close(resolve))
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

function makeWorkspace(name, port, extra = {}) {
  const root = mkdtempSync(join(tmpdir(), `at-smoke-${name}-`))
  mkdirSync(join(root, '.agentteams'), { recursive: true })
  writeFileSync(
    join(root, '.agentteams', 'test.json'),
    JSON.stringify({
      name: 'port-check',
      start: 'node server.mjs',
      port,
      health: '/health',
      probes: [{ name: 'health', path: '/health', expect: [200] }],
      readyTimeoutMs: 5000,
      ...extra,
    }),
  )
  writeFileSync(
    join(root, 'server.mjs'),
    `import { createServer } from 'node:http'\n` +
      `createServer((req,res)=>{res.writeHead(req.url==='/health'?200:404);res.end(req.url==='/health'?'ok':'no')}).listen(${port},'127.0.0.1')\n`,
  )
  return root
}

const occupied = await listen()
const occupiedPort = occupied.address().port
const busyRoot = makeWorkspace('busy', occupiedPort, {
  build: 'node -e "require(\'fs\').writeFileSync(\'build-ran\',\'1\')"',
})
try {
  const busy = await runSmoke(busyRoot)
  check('端口被占用时判定失败', busy.ok === false, JSON.stringify(busy))
  check('端口被占用时不探测旧服务', busy.probes.length === 0, JSON.stringify(busy.probes))
  check('结果为端口冲突', /端口 .*占用/.test(String(busy.error)), String(busy.error))
  check(
    '报告包含端口预检失败',
    busy.steps.some((step) => step.name === 'port-preflight' && step.ok === false),
    JSON.stringify(busy.steps),
  )
  check('端口预检在构建前执行', busy.steps[0]?.name === 'port-preflight', JSON.stringify(busy.steps))
  check('端口冲突时没有执行构建', !existsSync(join(busyRoot, 'build-ran')))
} finally {
  await close(occupied)
  rmSync(busyRoot, { recursive: true, force: true })
}

const port = await freePort()
const freeRoot = makeWorkspace('free', port)
try {
  const pass = await runSmoke(freeRoot)
  check('空闲端口时功能验收通过', pass.ok === true, JSON.stringify(pass))
  check('确实启动了本轮进程', pass.started === true)
  check('健康探针返回 200', pass.probes[0]?.status === 200, JSON.stringify(pass.probes[0]))
} finally {
  rmSync(freeRoot, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '功能验收端口校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
