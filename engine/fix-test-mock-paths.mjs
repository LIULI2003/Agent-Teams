/**
 * 修 vi.mock 的路径：src/*.ts → lib/*.js（2026-11-23）
 *
 * 背景：DSH 的测试里有这种写法
 *   import { detectImage } from '../lib/image.js'      ← 引编译产物
 *   vi.mock('../src/sharp.ts', () => ({ ... }))        ← mock 源码路径
 *
 * 因为 lib/image.js 内部 import 的是 lib/sharp.js，而 vi.mock 挂的是
 * src/sharp.ts —— 两边的模块标识不同，mock 不生效，报
 *   "There was an error when mocking a module. If you are using vi.mock factory,
 *    make sure there are no top level variables inside, since this call is hoisted..."
 *
 * 修法：把 vi.mock / vi.doMock / vi.importActual 里的 src/*.ts 也改成 lib/*.js，
 * 和各测试实际 import 的目标保持一致。
 *
 * 用法：node engine/fix-test-mock-paths.mjs [--dry]
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const dry = process.argv.includes('--dry')

let files = 0
let rewrites = 0
const unresolved = new Set()

const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, e.name)
    if (e.isDirectory()) {
      walk(f)
      continue
    }
    if (!/\.(ts|tsx)$/.test(e.name)) continue
    const t = readFileSync(f, 'utf8')
    let changed = 0
    // vi.mock('...') / vi.doMock('...') / vi.importActual('...') / vi.importMock('...')
    const after = t.replace(
      /(vi\.(?:mock|doMock|importActual|importMock)\s*\(\s*)(["'])((?:\.\.\/)+|\.\/)([a-z][a-z0-9-]*)\/src\/([^"']+?)\.tsx?(["'])/g,
      (m, pre, q1, up, pkg, rest, q2) => {
        const target = join(HERE, pkg, 'lib', `${rest}.js`)
        if (!existsSync(target)) {
          unresolved.add(`${up}${pkg}/src/${rest}.ts`)
          return m
        }
        changed++
        return `${pre}${q1}${up}${pkg}/lib/${rest}.js${q2}`
      },
    )
    // 同包：vi.mock('../src/x.ts') → '../lib/x.js'
    const after2 = after.replace(
      /(vi\.(?:mock|doMock|importActual|importMock)\s*\(\s*)(["'])((?:\.\.\/)+)src\/([^"']+?)\.tsx?(["'])/g,
      (m, pre, q1, up, rest, q2) => {
        const target = join(dirname(f), up, 'lib', `${rest}.js`)
        if (!existsSync(target)) {
          unresolved.add(`${up}src/${rest}.ts`)
          return m
        }
        changed++
        return `${pre}${q1}${up}lib/${rest}.js${q2}`
      },
    )
    if (changed) {
      if (!dry) writeFileSync(f, after2)
      files++
      rewrites += changed
    }
  }
}
walk(HERE)

console.log(`════════ ${dry ? '（dry-run）' : ''}vi.mock 路径修正 ════════`)
console.log(`  改了 ${files} 个文件 / ${rewrites} 处`)
if (unresolved.size) {
  console.log(`\n  目标不存在（保持原样）${unresolved.size} 种：`)
  for (const u of [...unresolved].slice(0, 10)) console.log(`      ${u}`)
}
