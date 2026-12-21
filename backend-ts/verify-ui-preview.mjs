#!/usr/bin/env node
/**
 * P2 实时预览 RPC 验收：真正启动 dev server、拿到 URL/日志、复用、失败可诊断。
 *
 * 用法：node backend-ts/verify-ui-preview.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createUiPreviewRpc } from './rpc/uiPreview.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const root = mkdtempSync(join(tmpdir(), 'at-ui-preview-'))
writeFileSync(join(root, 'package.json'), JSON.stringify({
  name: 'preview-demo',
  scripts: {
    dev: 'node server.mjs',
  },
}, null, 2))
writeFileSync(join(root, 'server.mjs'), [
  "import { createServer } from 'node:http'",
  "const args = process.argv",
  "const idx = args.indexOf('--port')",
  "const port = Number(args[idx + 1] || 5173)",
  "createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('preview-ok') })",
  "  .listen(port, '127.0.0.1', () => console.log('Local: http://127.0.0.1:' + port + '/'))",
].join('\n'))

const rpc = createUiPreviewRpc({
  currentGroupId: () => 'g1',
  workspaceFor: () => root,
  runTrace: () => {},
})

try {
  const started = await rpc.uiDesignStartPreview({})
  check('真实启动 dev server 并返回 URL', started.ok === true && /^http:\/\/127\.0\.0\.1:\d+\//.test(String(started.url)), JSON.stringify(started).slice(0, 300))
  check('返回启动日志', String(started.logs || '').includes('Local: http://127.0.0.1'))
  check('返回实际端口与命令', Number(started.port) > 0 && String(started.command).startsWith('npm run dev'), JSON.stringify({ port: started.port, command: started.command }))
  if (started.ok) {
    const response = await fetch(started.url)
    check('dev server 真的可访问', response.ok && (await response.text()) === 'preview-ok')
  }
  const again = await rpc.uiDesignStartPreview({})
  check('重复启动复用同一个 dev server', again.ok === true && again.reused === true && again.url === started.url)
  const status = rpc.uiDesignPreviewStatus({})
  check('状态接口返回 URL 与日志', status.ok === true && status.url === started.url && String(status.logs).length > 0)
  const stopped = rpc.uiDesignStopPreview({})
  check('可以停止预览进程', stopped.ok === true && stopped.stopped === true)
  await new Promise((resolve) => setTimeout(resolve, 300))
  const afterStop = rpc.uiDesignPreviewStatus({})
  check('停止后状态不再声称可用', afterStop.ok === false, JSON.stringify(afterStop).slice(0, 160))
} finally {
  rpc.uiDesignStopPreview({})
  rmSync(root, { recursive: true, force: true })
}

const empty = mkdtempSync(join(tmpdir(), 'at-ui-preview-empty-'))
try {
  const failedRpc = createUiPreviewRpc({
    currentGroupId: () => 'g1',
    workspaceFor: () => empty,
    runTrace: () => {},
  })
  const failed = await failedRpc.uiDesignStartPreview({})
  check('没有 package.json 时明确失败而不是伪造成功', failed.ok === false && /package\.json/.test(String(failed.error)), JSON.stringify(failed))
} finally {
  rmSync(empty, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '实时预览验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
