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
 * 用法：node engine/build.mjs [包名...]      （不带参数 = 全部）
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

// esbuild 来自前端的依赖树（已装好，不额外引入构建链）
const ESBUILD_CANDIDATES = [
  join(ROOT, 'ui-react', 'node_modules', 'esbuild', 'lib', 'main.js'),
  join(ROOT, 'ui-react', 'node_modules', '.pnpm', 'esbuild@0.21.5', 'node_modules', 'esbuild', 'lib', 'main.js'),
  // CI / 干净克隆：没有 ui-react 依赖时，esbuild 单独装在 engine/node_modules（见 .github/workflows/ci.yml）
  join(ROOT, 'engine', 'node_modules', 'esbuild', 'lib', 'main.js'),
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

/**
 * 要编译的模块：**自动发现** engine/*\/src 下有代码的目录。
 *
 * 2026-11-22 从"手写 6 个"改成自动发现 —— 批量抄了 23 个包之后，
 * 手写列表必然漏。编译顺序不重要：esbuild 逐文件编译，不做依赖解析。
 */
function discoverModules() {
  const explicit = process.argv.slice(2).filter((a) => !a.startsWith('-'))
  if (explicit.length) return explicit
  return readdirSync(HERE, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(HERE, e.name, 'src')))
    .map((e) => e.name)
    .sort()
}

/**
 * 递归收集 src 下的 .ts（保持子目录结构）。
 *
 * 跳过 src/client/：那是 DSH 的 browser 插件（前端），我们把它们删了，
 * 编译器找不到会报错。
 */
function collectSources(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'client' || e.name === 'node_modules') continue
      collectSources(p, out)
      continue
    }
    if (!e.name.endsWith('.ts') || e.name.endsWith('.d.ts')) continue
    out.push(p)
  }
  return out
}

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
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        walk(p)
        continue
      }
      if (!e.name.endsWith('.js')) continue
      const t = readFileSync(p, 'utf8')
      // 两步简单替换（不要写复杂正则，引号容易丢）：
      //   ① 跨模块引用 src/ → lib/（包名可以带连字符和数字，如 util-time）
      //   ② 所有相对 import 的 .ts 后缀 → .js
      const after = t
        .replace(/(\.\.\/)+([a-z][a-z0-9-]*)\/src\//g, '$&__SRC__')
        .replace(/__SRC__/g, '')
        .replace(/(\.\.\/)+([a-z][a-z0-9-]*)\/src\//g, (m) => m.replace('/src/', '/lib/'))
        // 带 from 的相对 import：./x.ts → ./x.js
        .replace(/(from\s+["'][^"']*)\.ts(["'])/g, '$1.js$2')
        // ★ 裸 import（只有副作用，没有 from）：core-tools 的 `import "./events.ts"`
        //   之前的正则漏了这种，编译后仍指向 .ts → 运行时 ERR_MODULE_NOT_FOUND
        .replace(/(import\s+["'][^"']*)\.ts(["'])/g, '$1.js$2')
      if (after !== t) {
        writeFileSync(p, after)
        n++
      }
    }
  }
  walk(outDir)
  return n
}

const modules = discoverModules()
let okCount = 0
let skipCount = 0

for (const name of modules) {
  const srcDir = join(HERE, name, 'src')
  const outDir = join(HERE, name, 'lib')
  if (!existsSync(srcDir)) {
    skipCount++
    continue
  }
  const entries = collectSources(srcDir)
  if (!entries.length) {
    skipCount++
    continue
  }
  try {
    await build({
      entryPoints: entries,
      outdir: outDir,
      // ★ 关键：outbase 让输出保持 src/ 下的子目录结构
      outbase: srcDir,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      // ★ 不 bundle：每个 .ts 编译成同名 .js，运行时依赖交给 Node 解析
      bundle: false,
      sourcemap: false,
      logLevel: 'silent',
      // ★ 关键：把 TS 编译成真 JS（参数属性等写法会被转换掉）
      loader: { '.ts': 'ts' },
    })
    const fixed = fixCompiledImports(outDir)
    console.log(`[engine] ${name}: ${entries.length} 个文件（修 import ${fixed} 个）`)
    okCount++
  } catch (e) {
    console.error(`[engine] ${name} 失败: ${String(e).slice(0, 200)}`)
    process.exitCode = 1
  }
}

console.log(`[engine] 构建完成：成功 ${okCount}，跳过 ${skipCount}`)
