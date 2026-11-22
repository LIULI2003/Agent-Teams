/**
 * engine/ 的构建脚本（把我们从 DSH 抄进来的 TS 源码编译成可运行的 ESM）。
 *
 * 为什么需要它：
 *   Node 的 --experimental-strip-types 只做「擦除类型」，不支持 TypeScript 的
 *   参数属性（`constructor(private ctx: Context)`）等需要真正转换的语法，
 *   cordis 里就有这种写法 → 直接跑源码会报 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX。
 *
 * 所以 engine/ 的模块先编译到各自的 lib/，运行时不依赖 Node 的实验特性，
 * 也不依赖 vendor/。
 *
 * 用法：node engine/build.mjs
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

// esbuild 来自前端的依赖树（已装好，不额外引入构建链）
const ESBUILD_CANDIDATES = [
  join(ROOT, 'ui-react', 'node_modules', 'esbuild', 'lib', 'main.js'),
  join(ROOT, 'ui-react', 'node_modules', '.pnpm', 'esbuild@0.21.5', 'node_modules', 'esbuild', 'lib', 'main.js'),
]

async function loadEsbuild() {
  for (const p of ESBUILD_CANDIDATES) {
    try {
      const mod = await import(pathToFileURL(p).href)
      return mod.build ?? mod.default?.build
    } catch {
      /* 试下一个 */
    }
  }
  throw new Error('找不到 esbuild（期望在 ui-react/node_modules 里）')
}

/** 要编译的模块：src/*.ts → lib/*.js（按依赖顺序，先底层的） */
const MODULES = ['cosmokit', 'cordis', 'schemastery', 'util-values', 'timeout', 'scope']

const build = await loadEsbuild()

/**
 * 编译产物里的相对 import 要从 .ts 改成 .js。
 *
 * 源码里写 `from './context.ts'`（TS 的习惯，Node strip-types 也认），
 * 但编译出来的 lib/*.js 必须指向 lib/*.js —— esbuild 逐文件编译不会自动改。
 * 顺带把跨模块引用（../../cosmokit/src/index.ts）也指向对方的 lib。
 */
function fixCompiledImports(outDir) {
  let n = 0
  for (const f of readdirSync(outDir).filter((x) => x.endsWith('.js'))) {
    const p = join(outDir, f)
    const t = readFileSync(p, 'utf8')
    // 两步简单替换（不要写复杂正则，引号容易丢）：
    //   ① 跨模块引用 src/ → lib/
    //   ② 所有相对 import 的 .ts 后缀 → .js
    const after = t
      .replace(/\.\.\/([a-z]+)\/src\//g, '../$1/lib/')
      .replace(/(from\s+["'][^"']*)\.ts(["'])/g, '$1.js$2')
    if (after !== t) {
      writeFileSync(p, after)
      n++
    }
  }
  return n
}

for (const name of MODULES) {
  const srcDir = join(HERE, name, 'src')
  const outDir = join(HERE, name, 'lib')
  let entries
  try {
    entries = readdirSync(srcDir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
      .map((f) => join(srcDir, f))
  } catch {
    console.log(`[engine] ${name}: 没有 src/，跳过`)
    continue
  }
  if (!entries.length) continue
  await build({
    entryPoints: entries,
    outdir: outDir,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    bundle: false,
    sourcemap: false,
    logLevel: 'silent',
    // ★ 关键：把 TS 编译成真 JS（参数属性等写法会被转换掉）
    loader: { '.ts': 'ts' },
  })
  const fixed = fixCompiledImports(outDir)
  console.log(`[engine] ${name}: ${entries.length} 个文件 → ${outDir.replace(ROOT, '.')}（修 import ${fixed} 个）`)
}

console.log('[engine] 构建完成')
