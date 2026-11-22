/**
 * engine/ 的「抄代码」工具。
 *
 * 干什么：把 DSH 的某个包源码抄进 engine/<name>/src/，并把它的
 *         `@deepseek-ai/*` 依赖改写成我们自己的相对路径。
 *
 * 为什么要工具化：抄模块是重复动作（复制 + 改 import + 统计），
 * 手改容易漏、容易把引号写坏。写一次，以后每抄一个模块跑一条命令。
 *
 * 用法：
 *   node engine/copy.mjs <源包路径> <engine 下的名字>
 *   例：node engine/copy.mjs packages/util/values util-values
 *
 * 之后跑 `node engine/build.mjs` 编译。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const VENDOR = join(ROOT, 'vendor', 'deepseek-harness')

/**
 * 已抄进 engine/ 的模块名（按 package name 的短名映射）。
 * 加新模块时在这里登记，抄写时就会把依赖改到对应目录。
 */
const KNOWN = {
  '@deepseek-ai/cosmokit': 'cosmokit',
  '@deepseek-ai/cordis': 'cordis',
  '@deepseek-ai/schemastery': 'schemastery',
  '@deepseek-ai/dsh-util-values': 'util-values',
  '@deepseek-ai/dsh-scope': 'scope',
  '@deepseek-ai/dsh-timeout': 'timeout',
}

const [, , srcArg, nameArg] = process.argv
if (!srcArg || !nameArg) {
  console.error('用法: node engine/copy.mjs <源包路径(相对 vendor/deepseek-harness)> <engine 下的名字>')
  process.exit(1)
}

const srcPkg = existsSync(join(VENDOR, srcArg)) ? join(VENDOR, srcArg) : resolve(srcArg)
const srcDir = join(srcPkg, 'src')
if (!existsSync(srcDir)) {
  console.error(`源包里没有 src/: ${srcDir}`)
  process.exit(1)
}

const dstDir = join(HERE, nameArg, 'src')
mkdirSync(dstDir, { recursive: true })
cpSync(srcDir, dstDir, { recursive: true })

/** 把 @deepseek-ai/xxx 改成本仓库的相对路径；没登记的记下来提醒补 */
let rewritten = 0
const unmapped = new Set()

function fixFile(p) {
  const t = readFileSync(p, 'utf8')
  const after = t.replace(/(from\s+["'])@deepseek-ai\/([^"'/]+)(\/[^"']*)?(["'])/g, (m, pre, pkg, sub, post) => {
    const short = pkg === 'dsh-util-values' || pkg === 'dsh-scope' || pkg === 'dsh-timeout' ? pkg.replace(/^dsh-/, '') : pkg
    const mapped = KNOWN[`@deepseek-ai/${pkg}`] ?? KNOWN[`@deepseek-ai/dsh-${pkg}`] ?? KNOWN[`@deepseek-ai/${pkg.replace(/^dsh-/, '')}`]
    if (!mapped) {
      unmapped.add(`@deepseek-ai/${pkg}${sub ?? ''}`)
      return m
    }
    // 同层模块：engine/<name>/src/*.ts → engine/<mapped>/src/index.ts
    const rel = `../../${mapped}/src/index.ts`
    rewritten++
    return `${pre}${rel}${post}`
  })
  if (after !== t) writeFileSync(p, after)
  return after
}

function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (e.name.endsWith('.ts')) fixFile(p)
  }
}

walk(dstDir)

const files = readdirSync(dstDir, { recursive: true }).filter((f) => String(f).endsWith('.ts')).length
console.log(`[copy] ${srcArg} → engine/${nameArg}/src  （${files} 个 .ts）`)
console.log(`[copy] 改写 import ${rewritten} 处`)
if (unmapped.size) {
  console.log('[copy] ⚠ 这些依赖还没抄进 engine/，需要先抄它们或临时指向 vendor：')
  for (const u of unmapped) console.log(`         ${u}`)
  process.exitCode = 2
} else {
  console.log('[copy] 全部依赖都已在我们自己的 engine/ 里')
}
