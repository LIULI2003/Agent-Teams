/**
 * 诊断 RPC 单测（`rpc/diagnostics.ts`）
 *
 * 用法：node backend-ts/verify-diagnostics-rpc.mjs
 *
 * `diagnostics` 会跑 `cargo build --message-format=json` 再把输出解析成结构化列表。
 * 这段解析最容易出错（非 JSON 行、缺 spans、超大输出），所以把 spawn 做成依赖后用假输出喂它。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDiagnosticsRpc } from './rpc/diagnostics.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = mkdtempSync(join(tmpdir(), 'at-diag-rpc-'))
const traces = []

const make = (spawnImpl) =>
  createDiagnosticsRpc({
    ROOT_DIR: ROOT,
    resolvePath: (...parts) => join(...parts),
    buildDirPath: () => ROOT,
    runTrace: (m) => traces.push(m),
    spawn: spawnImpl,
  })

// ── 1) 正常：从 cargo JSON 里挑出 compiler-message ──
{
  const msg = (level, message, code, file, line, col) =>
    JSON.stringify({
      reason: 'compiler-message',
      message: { level, message, code: code ? { code } : null, spans: [{ file_name: file, line_start: line, column_start: col }] },
    })
  const stdout = [
    JSON.stringify({ reason: 'compiler-artifact' }),
    msg('error', 'cannot find value `x`', 'E0425', 'src/main.rs', 12, 5),
    'this line is not json',
    msg('warning', 'unused variable', 'unused_variables', 'src/lib.rs', 3, 9),
  ].join('\n')

  const rpc = make(() => ({ status: 101, stdout, stderr: '' }))
  const out = rpc.diagnostics({})
  check('diagnostics 解析出 2 条消息', out.items.length === 2, String(out.items.length))
  check('diagnostics 保留错误级别', out.items[0].level === 'error', JSON.stringify(out.items[0]))
  check('diagnostics 保留错误码', out.items[0].code === 'E0425', String(out.items[0].code))
  check('diagnostics 保留文件/行/列', out.items[0].file === 'src/main.rs' && out.items[0].line === 12 && out.items[0].column === 5, JSON.stringify(out.items[0]))
  check('diagnostics 解析 warning', out.items[1].level === 'warning', JSON.stringify(out.items[1]))
  check('diagnostics 把退出码非 0 当失败', out.ok === false)
  check('diagnostics 回报目录', out.dir === ROOT)
}

// ── 2) 非 cargo 项目：走普通 cargo build，输出为空也不炸 ──
{
  const rpc = make(() => ({ status: 0, stdout: '', stderr: '' }))
  const out = rpc.diagnostics({})
  check('空输出 → 0 条且 ok', out.ok === true && out.items.length === 0, JSON.stringify(out))
}

// ── 3) 消息超过 200 条要截断 ──
{
  const one = JSON.stringify({
    reason: 'compiler-message',
    message: { level: 'error', message: 'boom', code: null, spans: [] },
  })
  const rpc = make(() => ({ status: 1, stdout: Array(500).fill(one).join('\n'), stderr: '' }))
  const out = rpc.diagnostics({})
  check('超过 200 条会截断', out.items.length === 200, String(out.items.length))
  check('缺 spans 也不炸', out.items[0].file === '' && out.items[0].line === 0)
}

// ── 4) diagLayout 只记痕迹 ──
{
  const rpc = make(() => ({ status: 0, stdout: '', stderr: '' }))
  const out = rpc.diagLayout({ data: { a: 1, b: 'x' } })
  check('diagLayout 返回 ok', out.ok === true)
  check('diagLayout 写了 trace', traces.some((t) => t.startsWith('layout ')), JSON.stringify(traces))
}

// ── 5) exportDiagnostics：没有日志文件时给明确错误，不抛 ──
{
  const rpc = make(() => ({ status: 0, stdout: '', stderr: '' }))
  const out = rpc.exportDiagnostics()
  check('没有日志时返回 ok=false + 说明', out.ok === false && typeof out.error === 'string', JSON.stringify(out))
}

rmSync(ROOT, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '诊断 RPC 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
