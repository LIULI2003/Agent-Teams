/**
 * 一层一层往前推（2026-11-22）
 *
 * 用法：node engine/pull-layers.mjs 3 4 5      # 抄第 3、4、5 层（0 基）
 *
 * 每层都做完整闭环，任何一步失败就停下（不要带着错误往前抄）：
 *   1. copy-batch   —— 抄源码 + 改 import
 *   2. fix-imports  —— 把之前被跳过的 import 补改（依赖后抄上来的情况）
 *   3. 删空类型导入  —— `import type {} from '@deepseek-ai/...'` 是纯编译期增强
 *   4. build        —— 编译到 lib/
 *   5. verify       —— 逐个 await import，确认真的能加载
 *
 * 为什么每层都验证：抄写工程里最危险的不是"抄不到"，是"抄错了但编译能过"。
 * 第 3 轮的子路径丢失就是这样 —— 46 个包全部 import 成功，只有真的用到
 * `SUBPROCESS_CONTROL_ENV` 那个符号时才炸。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function run(label, args) {
  process.stdout.write(`\n── ${label} ──\n`)
  try {
    const out = execFileSync(process.execPath, args, { encoding: 'utf8', cwd: HERE, timeout: 600_000 })
    return out
  } catch (e) {
    const out = String(e.stdout ?? '') + String(e.stderr ?? '')
    process.stdout.write(out.slice(-4000))
    throw new Error(`${label} 失败`)
  }
}

/** 删掉指向 '@deepseek-ai/*' 的空类型导入（纯编译期增强，运行时零影响） */
function dropEmptyTypeImports() {
  let n = 0
  for (const d of readdirSync(HERE, { withFileTypes: true })) {
    if (!d.isDirectory()) continue
    // ★ engine/node_modules 也有 src/ 吗？没有，但要先判断再 walk，
    //   否则 ENOENT（scandir engine/node_modules/src）
    const srcRoot = join(HERE, d.name, 'src')
    if (!existsSync(srcRoot)) continue
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) {
          if (e.name === 'lib' || e.name === 'node_modules') continue
          walk(p)
          continue
        }
        if (!/\.(ts|tsx)$/.test(e.name)) continue
        const t = readFileSync(p, 'utf8')
        const after = t.replace(/import type \{\} from '@deepseek-ai\/[^']+'\r?\n/g, '')
        if (after !== t) {
          writeFileSync(p, after)
          n++
        }
      }
    }
    walk(srcRoot)
  }
  return n
}

/** 逐个 import engine/*\/lib/index.js */
async function verify() {
  let ok = 0
  const fails = []
  for (const d of readdirSync(HERE, { withFileTypes: true })) {
    if (!d.isDirectory()) continue
    const idx = join(HERE, d.name, 'lib', 'index.js')
    if (!existsSync(idx)) continue
    try {
      await import(pathToFileURL(idx).href)
      ok++
    } catch (e) {
      fails.push(`${d.name}: ${String(e && e.message ? e.message : e).slice(0, 160)}`)
    }
  }
  return { ok, fails }
}

const layers = process.argv.slice(2).map(Number).filter((n) => Number.isFinite(n))
if (!layers.length) {
  console.error('用法: node engine/pull-layers.mjs <层号...>')
  process.exit(1)
}

for (const li of layers) {
  console.log(`\n════════════ 第 ${li + 1} 层 ════════════`)
  const copyOut = run('copy-batch', [join(HERE, 'copy-batch.mjs'), String(li)])
  process.stdout.write(copyOut.slice(copyOut.indexOf('── ') >= 0 ? copyOut.lastIndexOf('── 第') : 0))

  run('fix-imports', [join(HERE, 'fix-imports.mjs')])
  const dropped = dropEmptyTypeImports()
  if (dropped) console.log(`  删空类型导入: ${dropped} 个文件`)

  const buildOut = run('build', [join(HERE, 'build.mjs')])
  const tail = buildOut.split('\n').filter((l) => l.includes('失败') || l.includes('构建完成'))
  for (const l of tail) console.log(`  ${l.trim()}`)
  if (buildOut.includes('失败')) throw new Error(`第 ${li + 1} 层构建失败`)

  const { ok, fails } = await verify()
  console.log(`  import 验证: 成功 ${ok} / 失败 ${fails.length}`)
  for (const f of fails) console.log(`    ✗ ${f}`)
  if (fails.length) throw new Error(`第 ${li + 1} 层 import 验证失败`)
}

console.log(`\n════════ 全部完成 ════════`)
