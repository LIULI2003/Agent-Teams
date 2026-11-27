/**
 * 工具面板执行器单测（`rpc/tool.ts`）
 *
 * 用法：node backend-ts/verify-tool-rpc.mjs
 *
 * 这个 handler 让前端**不经过模型**就能在某个目录里读写文件 —— 所以它是一个带边界
 * 的本地执行器，边界错了就是安全事故。2026-11-25 从 server.ts 搬出来时补上这组断言：
 *   · 读写在 root 内正常往返；
 *   · 路径越界要拒绝（`../` 逃不出去）；
 *   · 大文件要拦（512KB 上限）；
 *   · list_dir / mkdir / rename / delete 的语义。
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createToolRpc } from './rpc/tool.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = mkdtempSync(join(tmpdir(), 'at-tool-rpc-'))
const OUTSIDE = mkdtempSync(join(tmpdir(), 'at-tool-out-'))
const rpc = createToolRpc()
// handler 返回 { ok, tool, text }：断言统一看 text
const call = (name, input) => {
  const out = rpc.tool({ name, input, root: ROOT })
  return out && typeof out === 'object' ? String(out.text ?? '') : String(out)
}

// ── 1) 写入 / 读回 ──
{
  const w = call('write_file', { path: 'hello.txt', content: '你好，工具面板' })
  check('write_file 返回 ok', String(w).toLowerCase().includes('ok') || String(w).includes('hello.txt'), String(w).slice(0, 80))
  const r = call('read_file', { path: 'hello.txt' })
  check('read_file 读回同样内容', String(r).includes('你好，工具面板'), String(r).slice(0, 80))
}

// ── 2) 子目录写入自动建父目录 ──
{
  call('write_file', { path: 'a/b/c.txt', content: 'nested' })
  const r = call('read_file', { path: 'a/b/c.txt' })
  check('自动建父目录', String(r).includes('nested'), String(r).slice(0, 60))
}

// ── 3) 边界：破坏性操作不能越界；读取允许绝对路径（文件浏览器要用）──
{
  writeFileSync(join(OUTSIDE, 'secret.txt'), 'SECRET', 'utf8')
  const r = String(call('read_file', { path: join(OUTSIDE, 'secret.txt') }))
  check('读 root 外文件允许（文件浏览器需要）', r.includes('SECRET'), r.slice(0, 80))

  const w = String(call('write_file', { path: join(OUTSIDE, 'evil.txt'), content: 'x' }))
  check('写 root 外被拒', /越界/.test(w), w.slice(0, 80))
  check('越界写没有真的落盘', !existsSafe(join(OUTSIDE, 'evil.txt')))

  const del = String(call('delete', { path: join(OUTSIDE, 'secret.txt') }))
  check('删 root 外被拒', /拒绝|越界/.test(del), del.slice(0, 80))
  check('越界删没有真的删掉', existsSafe(join(OUTSIDE, 'secret.txt')))
}

// ── 4) 大文件拦截（>512KB）──
{
  writeFileSync(join(ROOT, 'big.bin'), Buffer.alloc(600 * 1024, 65))
  const r = String(call('read_file', { path: 'big.bin' }))
  check('大文件返回错误说明', /too large|512/i.test(r), r.slice(0, 80))
}

// ── 5) 目录列举 ──
{
  const r = String(call('list_dir', { path: '.' }))
  check('list_dir 能看到 hello.txt', r.includes('hello.txt'), r.slice(0, 120))
  check('list_dir 能看到子目录 a', r.includes('a'), r.slice(0, 120))
}

// ── 6) mkdir / rename / delete ──
{
  call('mkdir', { path: 'made' })
  check('mkdir 建出目录', statSync(join(ROOT, 'made')).isDirectory())
  call('write_file', { path: 'made/x.txt', content: 'x' })
  call('rename', { from: 'made/x.txt', to: 'made/y.txt' })
  check('rename 生效', existsSafe(join(ROOT, 'made/y.txt')) && !existsSafe(join(ROOT, 'made/x.txt')))
  call('delete', { path: 'made/y.txt' })
  check('delete 生效', !existsSafe(join(ROOT, 'made/y.txt')))
}

// ── 7) 未知工具名不抛 ──
{
  let err = null
  let r = ''
  try {
    r = String(call('not_a_real_tool', {}))
  } catch (e) {
    err = e
  }
  check('未知工具名返回错误而不抛', err === null && r.length > 0, `${err} / ${r.slice(0, 60)}`)
}

// ── 8) 文件页的 Git 状态 / 差异 ──
{
  const git = (args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true })
  git(['init'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'AgentTeams Test'])
  writeFileSync(join(ROOT, 'tracked.txt'), 'before\n', 'utf8')
  git(['add', '.'])
  git(['commit', '-m', 'init'])
  writeFileSync(join(ROOT, 'tracked.txt'), 'after\n', 'utf8')
  const status = call('git_status', {})
  check('git_status 列出未暂存改动', /tracked\.txt/.test(status), status.slice(0, 160))
  const diff = call('git_diff', { mode: 'worktree', path: 'tracked.txt' })
  check('git_diff 返回指定文件差异', /before/.test(diff) && /after/.test(diff), diff.slice(0, 160))
  git(['add', 'tracked.txt'])
  const staged = call('git_diff', { mode: 'staged', path: 'tracked.txt' })
  check('git_diff 支持已暂存差异', /before/.test(staged) && /after/.test(staged), staged.slice(0, 160))
}

function existsSafe(p) {
  try {
    return Boolean(statSync(p))
  } catch {
    return false
  }
}

rmSync(ROOT, { recursive: true, force: true })
rmSync(OUTSIDE, { recursive: true, force: true })
console.log(`\n${failures === 0 ? '工具面板执行器校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
