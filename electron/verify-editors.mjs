/**
 * 外部编辑器白名单验收（2026-12-19）
 *
 * 用法：node electron/verify-editors.mjs
 *
 * 只钉安全性与探测逻辑：id 不重复、路径都是绝对路径且不含 shell 元字符、
 * 探测只看真实存在的文件、打开前先校验 id / 编辑器 / 目标路径、
 * 用户挑的 .exe 存在主进程侧（渲染进程只拿得到 id = custom）。
 *
 * 真正 spawn 外部编辑器的那条成功路径不在这里跑（会拉起一个真实进程）——
 * 所有 open 用例都喂不存在的目标路径，断言「拒绝且不 spawn」。
 *
 * 探测用例全部喂假的 env（LOCALAPPDATA / ProgramFiles 指到临时目录），
 * 所以结果与这台机器上到底装了什么无关。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { CANDIDATES, createEditorRegistry, detectEditors, resolveExe, scanOpenidea, looksLikeOpenidea, editorArgs } = require('./editors.js')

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'at-editors-'))
const fakeCodeDir = path.join(tmp, 'local', 'Programs', 'Microsoft VS Code')
fs.mkdirSync(fakeCodeDir, { recursive: true })
const fakeExe = path.join(fakeCodeDir, 'Code.exe')
fs.writeFileSync(fakeExe, 'not a real exe')
const notExe = path.join(tmp, 'notes.txt')
fs.writeFileSync(notExe, 'hello')
const storeFile = path.join(tmp, 'userdata', 'editors.json')
const fakeEnv = {
  LOCALAPPDATA: path.join(tmp, 'local'),
  ProgramFiles: path.join(tmp, 'pf'),
  'ProgramFiles(x86)': path.join(tmp, 'pf86'),
}
const sameFile = (a, b) => path.normalize(String(a)).toLowerCase() === path.normalize(String(b)).toLowerCase()
// 探测扫描的根目录显式传 [] —— 否则会扫本机真实盘符，结果依赖这台机器装了什么
const registry = () => createEditorRegistry({ env: fakeEnv, storeFile, scanRoots: [] })

// 假的 OpenIDEA 安装目录：<tmp>/应用/OpenIDEA/openidea.exe
const fakeOpenideaDir = path.join(tmp, '应用', 'OpenIDEA')
fs.mkdirSync(fakeOpenideaDir, { recursive: true })
const fakeOpenideaExe = path.join(fakeOpenideaDir, 'openidea.exe')
fs.writeFileSync(fakeOpenideaExe, 'not a real exe')

check('白名单 id 不重复、label 不为空、每个都有候选路径', () => {
  const ids = CANDIDATES.map((c) => c.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const c of CANDIDATES) {
    assert.ok(c.id && c.label, `缺 id/label：${JSON.stringify(c)}`)
    assert.ok(Array.isArray(c.paths) && c.paths.length > 0, `${c.id} 没有候选路径`)
  }
})

check('候选路径都是绝对路径，且不含 shell 元字符（不拼命令行）', () => {
  for (const c of CANDIDATES) {
    for (const p of c.paths) {
      assert.match(p, /^(%[A-Za-z_][A-Za-z0-9_]*(\([A-Za-z0-9_]*\))?%[\\/]|[A-Za-z]:[\\/])/, `${c.id} 的路径不是绝对路径：${p}`)
      assert.ok(!/[;&|`><\n\r]/.test(p), `${c.id} 的路径含 shell 元字符：${p}`)
    }
  }
})

check('探测只看真实存在的文件（假 env 里只有 VS Code → 只探出它）', () => {
  assert.ok(sameFile(resolveExe('vscode', fakeEnv), fakeExe), `resolveExe 命中了 ${resolveExe('vscode', fakeEnv)}`)
  const list = detectEditors(fakeEnv, [])
  assert.deepEqual(list.map((e) => e.id), ['vscode'])
  assert.ok(sameFile(list[0].exe, fakeExe))
  assert.ok(fs.existsSync(list[0].exe), '探测结果里的 exe 必须真实存在')
})

check('没装的编辑器探测不到，未知 id 也不认', () => {
  assert.equal(resolveExe('cursor', fakeEnv), '')
  assert.equal(resolveExe('不存在的编辑器', fakeEnv), '')
  assert.ok(!detectEditors(fakeEnv, []).some((e) => e.id === 'cursor'))
})

check('没挑过自定义编辑器时，下拉里只有白名单探到的那些', () => {
  assert.deepEqual(registry().list(), [{ id: 'vscode', label: 'VS Code' }])
})

check('自定义编辑器只收真实存在的绝对路径可执行文件', () => {
  assert.equal(registry().setCustom('').ok, false)
  assert.equal(registry().setCustom('relative/Code.exe').ok, false)
  assert.equal(registry().setCustom(path.join(tmp, 'nope.exe')).ok, false)
  assert.equal(registry().setCustom(tmp).ok, false, '目录不能当编辑器')
  if (process.platform === 'win32') assert.equal(registry().setCustom(notExe).ok, false, 'Windows 上只收 .exe')
})

check('挑过的编辑器记在主进程侧，渲染进程只拿到 id = custom', () => {
  const r = registry().setCustom(fakeExe)
  assert.equal(r.ok, true)
  assert.equal(r.id, 'custom')
  assert.equal(r.label, 'Code')
  const list = registry().list()
  assert.deepEqual(list.map((e) => e.id), ['vscode', 'custom'])
  for (const item of list) assert.ok(!('exe' in item), '下拉里不能带可执行文件路径')
})

check('挑过的编辑器换一次进程还在（存在 userData 的 json 里）', () => {
  assert.ok(fs.existsSync(storeFile))
  assert.ok(registry().list().some((e) => e.id === 'custom'))
})

check('打开前先校验：未知 id / 没装的编辑器 / 空路径 / 路径不存在 一律拒绝', () => {
  const reg = registry()
  assert.equal(reg.open('rm -rf', tmp).ok, false)
  assert.equal(reg.open('cursor', tmp).ok, false)
  assert.equal(reg.open('vscode', '').ok, false)
  assert.equal(reg.open('vscode', path.join(tmp, 'nope.txt')).ok, false)
  assert.equal(reg.open('custom', path.join(tmp, 'nope.txt')).ok, false)
})

check('拒绝时给的是人话原因，不泄露本机路径', () => {
  const r = registry().open('cursor', tmp)
  assert.equal(typeof r.error, 'string')
  assert.ok(r.error.length > 0)
  assert.ok(!r.error.includes(tmp), '错误文案里不该带上本机路径')
})

check('默认 env 探测不抛错（这台机器上装没装都不影响）', () => {
  const list = detectEditors()
  assert.ok(Array.isArray(list))
  for (const item of list) assert.ok(fs.existsSync(item.exe))
})

// ── OpenIDEA（2026-12-22） ───────────────────────────────────────────────

check('OpenIDEA 在白名单里，且候选路径都是绝对路径', () => {
  const hit = CANDIDATES.find((c) => c.id === 'openidea')
  assert.ok(hit, '白名单里没有 openidea')
  assert.equal(hit.label, 'OpenIDEA')
  assert.ok(hit.paths.length > 0)
  for (const p of hit.paths) {
    assert.match(p, /^(%[A-Za-z_][A-Za-z0-9_]*(\([A-Za-z0-9_]*\))?%[\\/]|[A-Za-z]:[\\/])/, `路径不是绝对路径：${p}`)
    assert.ok(!/[;&|`><\n\r]/.test(p), `路径含 shell 元字符：${p}`)
  }
})

check('OpenIDEA 扫描能找到非标准安装目录（盘根 + 应用目录）', () => {
  assert.ok(sameFile(scanOpenidea([tmp]), fakeOpenideaExe), `扫描没找到 ${fakeOpenideaExe}`)
  assert.equal(scanOpenidea([path.join(tmp, 'nothing-here')]), '', '不该在空目录里找到东西')
})

check('扫不到 OpenIDEA 时下拉里就没有它，扫得到就有（只出现一条）', () => {
  const without = createEditorRegistry({ env: fakeEnv, storeFile, scanRoots: [] })
  assert.ok(!without.list().some((e) => e.id === 'openidea'), '没装就不该出现 openidea')
  const with_ = createEditorRegistry({ env: fakeEnv, storeFile, scanRoots: [tmp] })
  const hits = with_.list().filter((e) => e.id === 'openidea')
  assert.equal(hits.length, 1, 'openidea 条目应该只有一条')
  assert.equal(hits[0].label, 'OpenIDEA')
})

check('用户挑的就是 OpenIDEA 时，它进白名单条目而不是匿名的 custom', () => {
  const r = registry().setCustom(fakeOpenideaExe)
  assert.equal(r.ok, true)
  assert.equal(r.id, 'openidea', '挑 OpenIDEA 应该返回 id = openidea')
  assert.equal(r.label, 'OpenIDEA')
  const list = registry().list()
  assert.equal(list.filter((e) => e.id === 'openidea').length, 1, '不能出现两条 openidea')
  assert.ok(!list.some((e) => e.id === 'custom'), '挑了 OpenIDEA 就不该再有 custom')
})

check('按文件名认出 OpenIDEA（其它 exe 不算）', () => {
  assert.equal(looksLikeOpenidea('D:\\应用\\OpenIDEA\\openidea.exe'), true)
  assert.equal(looksLikeOpenidea('C:\\x\\OpenIDEA.EXE'), true)
  assert.equal(looksLikeOpenidea('C:\\x\\Code.exe'), false)
  assert.equal(looksLikeOpenidea(''), false)
})

// ── 行号定位（2026-12-22）────────────────────────────────────────────────
// 「在外部编辑器里打开当前文件」要能把光标带过去。
// OpenIDEA 的 CLI 是 `openidea [--line n] [--column n] path` —— 选项排在路径前面。

check('OpenIDEA 打开时带 --line/--column，且排在路径前面', () => {
  const args = editorArgs('openidea', 'D:\\x\\a.ts', { line: 12, column: 3 })
  assert.deepEqual(args, ['--line', '12', '--column', '3', 'D:\\x\\a.ts'])
  assert.ok(args.indexOf('D:\\x\\a.ts') === args.length - 1, '路径必须在最后')
})

check('没给行号就只给路径；行号非法（<1 / 非数字）也当没给', () => {
  assert.deepEqual(editorArgs('openidea', 'D:\\x\\a.ts'), ['D:\\x\\a.ts'])
  assert.deepEqual(editorArgs('openidea', 'D:\\x\\a.ts', { line: 0 }), ['D:\\x\\a.ts'])
  assert.deepEqual(editorArgs('openidea', 'D:\\x\\a.ts', { line: 'abc' }), ['D:\\x\\a.ts'])
  assert.deepEqual(editorArgs('openidea', 'D:\\x\\a.ts', { line: 5, column: 0 }), ['--line', '5', 'D:\\x\\a.ts'])
})

check('别的编辑器不带行号参数（命令行格式各不相同，乱加会把路径解析坏）', () => {
  assert.deepEqual(editorArgs('vscode', 'D:\\x\\a.ts', { line: 12, column: 3 }), ['D:\\x\\a.ts'])
  assert.deepEqual(editorArgs('idea', 'D:\\x\\a.ts', { line: 12 }), ['D:\\x\\a.ts'])
})

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${failed === 0 ? '外部编辑器白名单验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
