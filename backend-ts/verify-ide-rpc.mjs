/**
 * IDE 增强 RPC 验收（2026-12-22）
 *
 * 用法：node backend-ts/verify-ide-rpc.mjs
 *
 * 覆盖三块：
 *   ① 符号抽取：TS / Python / Java / Go / Rust 的行号、类型、容器归属
 *   ② 工作区索引：递归列文件，跳过 node_modules 等黑名单目录，并带出符号
 *   ③ Git 结构化操作：状态 / 单文件 diff / 暂存 / 提交，以及越界与非法参数拒绝
 *
 * git 相关用例在临时目录里建一个真仓库跑，不碰工作区。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createIdeRpc, extractSymbols } from './rpc/ide.ts'

let failed = 0
const check = (name, fn) => {
  try {
    fn()
    console.log(`✓ ${name}`)
  } catch (e) {
    failed += 1
    console.log(`✗ ${name} — ${String(e && e.message ? e.message : e).split('\n')[0]}`)
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'at-ide-'))
const rpc = createIdeRpc({
  workspacePath: () => tmp,
  resolvePath: (base, name) => join(base, name),
  auditLog: () => {},
})

/* ── ① 符号抽取 ──────────────────────────────────────────────────────── */

check('TS：函数 / 类 / 接口 / 箭头函数 / 方法都能抽到，行号正确', () => {
  const src = [
    'export function alpha() {',
    '  return 1',
    '}',
    'export class Beta {',
    '  gamma() {',
    '    return 2',
    '  }',
    '}',
    'export interface Gamma {',
    '  x: number',
    '}',
    'const delta = (a) => a + 1',
  ].join('\n')
  const syms = extractSymbols('src/demo.ts', src)
  const byName = new Map(syms.map((s) => [s.name, s]))
  assert.ok(byName.has('alpha'), '没抽到 function alpha')
  assert.equal(byName.get('alpha').kind, 'function')
  assert.equal(byName.get('alpha').line, 1)
  assert.ok(byName.has('Beta'), '没抽到 class Beta')
  assert.equal(byName.get('Beta').kind, 'class')
  assert.ok(byName.has('Gamma'), '没抽到 interface Gamma')
  assert.equal(byName.get('Gamma').kind, 'interface')
  assert.ok(byName.has('delta'), '没抽到箭头函数 delta')
  assert.equal(byName.get('delta').kind, 'function')
  assert.ok(byName.has('gamma'), '没抽到方法 gamma')
  assert.equal(byName.get('gamma').kind, 'method')
  // 方法属于类：容器要写对
  assert.equal(byName.get('gamma').container, 'Beta')
  assert.equal(byName.get('alpha').container, '')
})

check('Python：def / class 抽得到，行号对', () => {
  const src = ['class Foo:', '    def bar(self):', '        return 1', '', 'def baz():', '    pass'].join('\n')
  const syms = extractSymbols('m.py', src)
  const byName = new Map(syms.map((s) => [s.name, s]))
  assert.equal(byName.get('Foo').kind, 'class')
  assert.equal(byName.get('Foo').line, 1)
  assert.equal(byName.get('bar').kind, 'function')
  assert.equal(byName.get('bar').line, 2)
  assert.equal(byName.get('bar').container, 'Foo')
  assert.equal(byName.get('baz').kind, 'function')
  assert.equal(byName.get('baz').line, 5)
})

check('Java：类 + 方法，方法归到类里', () => {
  const src = ['public class Hello {', '    public void run() {', '    }', '}'].join('\n')
  const syms = extractSymbols('Hello.java', src)
  const byName = new Map(syms.map((s) => [s.name, s]))
  assert.equal(byName.get('Hello').kind, 'class')
  assert.equal(byName.get('run').kind, 'method')
  assert.equal(byName.get('run').container, 'Hello')
})

check('Go / Rust：func / fn / struct 能抽到', () => {
  const go = extractSymbols('a.go', ['package main', '', 'func Add(a int) int {', '\treturn a', '}', 'type Thing struct {'].join('\n'))
  const goBy = new Map(go.map((s) => [s.name, s]))
  assert.equal(goBy.get('Add').kind, 'function')
  assert.equal(goBy.get('Thing').kind, 'type')

  const rs = extractSymbols('a.rs', ['pub fn run() {}', 'pub struct Config {', '    x: u32', '}'].join('\n'))
  const rsBy = new Map(rs.map((s) => [s.name, s]))
  assert.equal(rsBy.get('run').kind, 'function')
  assert.equal(rsBy.get('Config').kind, 'type')
})

check('不认识的语言不抽符号（不硬猜）', () => {
  assert.deepEqual(extractSymbols('a.txt', 'hello world'), [])
  assert.deepEqual(extractSymbols('a.bin', 'function x() {}'), [])
})

/* ── ② 工作区索引 ────────────────────────────────────────────────────── */

mkdirSync(join(tmp, 'src'), { recursive: true })
mkdirSync(join(tmp, 'node_modules', 'pkg'), { recursive: true })
writeFileSync(join(tmp, 'src', 'a.ts'), 'export function alpha() {}\n')
writeFileSync(join(tmp, 'src', 'b.py'), 'def beta():\n    pass\n')
writeFileSync(join(tmp, 'node_modules', 'pkg', 'index.js'), 'function hidden() {}\n')
writeFileSync(join(tmp, 'readme.md'), '# hi\n')

check('索引：递归列文件，跳过 node_modules，并带出符号', () => {
  const r = rpc.ideIndex({ root: tmp, refresh: true })
  assert.equal(r.ok, true)
  const paths = r.files.map((f) => f.path)
  assert.ok(paths.includes('src/a.ts'), '没索引到 src/a.ts')
  assert.ok(paths.includes('readme.md'), '没索引到 readme.md')
  assert.ok(!paths.some((p) => p.includes('node_modules')), 'node_modules 不该进索引')
  assert.ok(!paths.some((p) => p.includes('hidden')), 'node_modules 里的文件不该出现')
  const names = r.symbols.map((s) => s.name)
  assert.ok(names.includes('alpha'), '符号索引里没有 alpha')
  assert.ok(names.includes('beta'), '符号索引里没有 beta')
  assert.ok(!names.includes('hidden'), 'node_modules 里的符号不该出现')
})

check('索引有缓存：第二次拿的是同一份（不重复扫盘）', () => {
  const a = rpc.ideIndex({ root: tmp })
  const b = rpc.ideIndex({ root: tmp })
  assert.equal(a.at, b.at, 'TTL 内应该命中缓存')
  const c = rpc.ideIndex({ root: tmp, refresh: true })
  assert.ok(c.at >= a.at, 'refresh 后时间戳不该倒退')
})

/* ── ③ Git ───────────────────────────────────────────────────────────── */

const gitRepo = join(tmp, 'repo')
mkdirSync(gitRepo, { recursive: true })
const run = (args, cwd = gitRepo) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
run(['init', '-b', 'main'])
run(['config', 'user.email', 'test@example.com'])
run(['config', 'user.name', 'Tester'])
writeFileSync(join(gitRepo, 'a.txt'), 'one\n')
run(['add', 'a.txt'])
run(['commit', '-m', 'init'])

const gitRpc = createIdeRpc({
  workspacePath: () => gitRepo,
  resolvePath: (base, name) => join(base, name),
  auditLog: () => {},
})

check('Git 状态：分支名、改动文件、未跟踪文件都能认出来', () => {
  writeFileSync(join(gitRepo, 'a.txt'), 'one\ntwo\n')
  writeFileSync(join(gitRepo, 'b.txt'), 'new\n')
  const r = gitRpc.ideGitStatus({ root: gitRepo })
  assert.equal(r.ok, true)
  assert.equal(r.branch, 'main')
  assert.equal(r.clean, false)
  assert.ok(r.unstaged.some((x) => x.path === 'a.txt'), 'a.txt 应该是已修改未暂存')
  assert.ok(r.untracked.some((x) => x.path === 'b.txt'), 'b.txt 应该是未跟踪')
})

check('单文件 diff：拿到 HEAD 里的原版和工作区现版（并排对比要用）', () => {
  const r = gitRpc.ideGitDiff({ root: gitRepo, path: 'a.txt' })
  assert.equal(r.ok, true)
  assert.equal(r.path, 'a.txt')
  assert.equal(r.original, 'one\n')
  assert.equal(r.modified, 'one\ntwo\n')
  assert.equal(r.isNew, false)
})

check('新增文件：original 为空、isNew 为 true', () => {
  const r = gitRpc.ideGitDiff({ root: gitRepo, path: 'b.txt' })
  assert.equal(r.original, '')
  assert.equal(r.modified, 'new\n')
  assert.equal(r.isNew, true)
})

check('暂存 + 提交：状态能看出文件进了暂存区，提交后历史里出现新记录', () => {
  const st = gitRpc.ideGitStage({ root: gitRepo, path: 'a.txt' })
  assert.equal(st.ok, true)
  const after = gitRpc.ideGitStatus({ root: gitRepo })
  assert.ok(after.staged.some((x) => x.path === 'a.txt'), 'a.txt 应该在暂存区')

  const c = gitRpc.ideGitCommit({ root: gitRepo, message: 'second commit' })
  assert.equal(c.ok, true)
  const log = gitRpc.ideGitLog({ root: gitRepo, limit: 5 })
  assert.equal(log.commits.length, 2)
  assert.equal(log.commits[0].subject, 'second commit')
  assert.ok(log.commits[0].author.includes('Tester'), '作者没解析出来')
  assert.ok(log.commits[0].short.length >= 7, '短 hash 不对')
})

check('越界路径与非法参数一律拒绝（不执行 git）', () => {
  const outside = join(tmp, 'outside.txt')
  writeFileSync(outside, 'x')
  assert.equal(gitRpc.ideGitStage({ root: gitRepo, path: outside }).ok, false)
  assert.equal(gitRpc.ideGitDiff({ root: gitRepo, path: outside }).ok, false)
  assert.equal(gitRpc.ideGitCheckout({ root: gitRepo, branch: 'a; rm -rf /' }).ok, false)
  assert.equal(gitRpc.ideGitCheckout({ root: gitRepo, branch: '' }).ok, false)
  assert.equal(gitRpc.ideGitCommit({ root: gitRepo, message: '  ' }).ok, false)
})

check('分支列表：当前分支被标出来', () => {
  const r = gitRpc.ideGitBranches({ root: gitRepo })
  assert.equal(r.ok, true)
  assert.equal(r.current, 'main')
  assert.ok(r.branches.some((b) => b.name === 'main' && b.current), '当前分支没标记')
})

rmSync(tmp, { recursive: true, force: true })
console.log(`\n${failed === 0 ? 'IDE 增强 RPC 验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
