/**
 * 把测试里对 `src/*.ts` 的引用改成 `lib/*.js`（2026-11-22）
 *
 * 为什么：724 个测试文件的 helper 链 import 的是 TypeScript 源码
 * （`../../../cordis/src/index.ts`），而 `cordis/src/events.ts` 用了参数属性
 * `constructor(private ctx: Context)` —— vitest 在当前环境（Windows + 路径含空格 +
 * Node 24）没把它转换掉，直接报 `SyntaxError: Invalid or unexpected token`。
 *
 * 改成指向编译产物 `lib/*.js` 之后，vitest 不需要再转换 TS，测试就能跑。
 * 代价：测的是编译后的代码而不是源码（但 `lib` 就是从 `src` 编译来的，
 *       `build.mjs` 每次都重新生成，两边等价）。
 *
 * ★ 只改 `.spec.ts` / `.test.ts` / `.e2e.ts` 和 tests/ 下的 helper，
 *   不改 `src/` 本身（那是产品代码，要保持 TS 源码）。
 *
 * 用法：node engine/fix-test-src-to-lib.mjs [--dry]
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const dry = process.argv.includes('--dry')

let files = 0
let rewrites = 0
const unresolved = new Set()

for (const d of readdirSync(HERE, { withFileTypes: true }).filter((e) => e.isDirectory())) {
  const testsDir = join(HERE, d.name, 'tests')
  if (!existsSync(testsDir)) continue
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
      // ../../../<pkg>/src/index.ts   →  ../../../<pkg>/lib/index.js
      // ../../<pkg>/src/index.ts      →  ../../<pkg>/lib/index.js
      // ./x/src/index.ts              →  ./x/lib/index.js（少见）
      const after = t.replace(/(from\s+)(["'])((?:\.\.\/)+|\.\/)([a-z][a-z0-9-]*)\/src\/([^"']+?)\.ts(["'])/g, (m, pre, q1, up, pkg, rest, q2) => {
        const target = join(HERE, pkg, 'lib', `${rest}.js`)
        if (!existsSync(target)) {
          unresolved.add(`${up}${pkg}/src/${rest}.ts`)
          return m
        }
        changed++
        return `${pre}${q1}${up}${pkg}/lib/${rest}.js${q2}`
      })
      // ★ 同包内的相对引用：`../src/index.ts`（tests/ 的上一级就是包根）
      //   这类没有包名前缀，上面的正则匹配不到，单独处理。
      const after2 = after.replace(/(from\s+)(["'])((?:\.\.\/)+)src\/([^"']+?)\.ts(["'])/g, (m, pre, q1, up, rest, q2) => {
        const target = join(dirname(f), up, 'lib', `${rest}.js`)
        if (!existsSync(target)) {
          unresolved.add(`${up}src/${rest}.ts`)
          return m
        }
        changed++
        return `${pre}${q1}${up}lib/${rest}.js${q2}`
      })
      if (changed) {
        if (!dry) writeFileSync(f, after2)
        files++
        rewrites += changed
      }
    }
  }
  walk(testsDir)
}

console.log(`════════ ${dry ? '（dry-run）' : ''}测试 import: src/*.ts → lib/*.js ════════`)
console.log(`  改了 ${files} 个文件 / ${rewrites} 处`)
if (unresolved.size) {
  console.log(`\n  目标不存在（保持原样）${unresolved.size} 种：`)
  for (const u of [...unresolved].slice(0, 12)) console.log(`      ${u}`)
}
