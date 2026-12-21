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
const { CANDIDATES, createEditorRegistry, detectEditors, resolveExe } = require('./editors.js')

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
const registry = () => createEditorRegistry({ env: fakeEnv, storeFile })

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
  const list = detectEditors(fakeEnv)
  assert.deepEqual(list.map((e) => e.id), ['vscode'])
  assert.ok(sameFile(list[0].exe, fakeExe))
  assert.ok(fs.existsSync(list[0].exe), '探测结果里的 exe 必须真实存在')
})

check('没装的编辑器探测不到，未知 id 也不认', () => {
  assert.equal(resolveExe('cursor', fakeEnv), '')
  assert.equal(resolveExe('不存在的编辑器', fakeEnv), '')
  assert.ok(!detectEditors(fakeEnv).some((e) => e.id === 'cursor'))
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

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${failed === 0 ? '外部编辑器白名单验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
