/**
 * 把剩下的层一次抄完（2026-11-22）
 *
 * 为什么不用 pull-layers 逐层：剩余 4 层里有些包的依赖指向**更靠后的层**
 * （拓扑序是按"同层不互相依赖"排的，但如果依赖的包在清单外，就会被补进更后面的层），
 * 逐层 throw 会让整个流程停在一半。这里改成：
 *
 *   抄所有层 → 循环（fix-imports → 看还有没有能抄的未映射包 → 抄）→ build → verify
 *
 * 用法：node engine/finish-copy.mjs
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const PKGS = join(ROOT, 'vendor', 'deepseek-harness', 'packages')

function node(script, args = []) {
  try {
    return execFileSync(process.execPath, [join(HERE, script), ...args], { encoding: 'utf8', cwd: HERE, timeout: 900_000 })
  } catch (e) {
    return String(e.stdout ?? '') + String(e.stderr ?? '')
  }
}

/** 已知因为缺不可搬运的原生依赖而加载不了的包 */
const KNOWN_UNAVAILABLE = new Set(['sandbox-sandbox-local'])

function dropEmptyTypeImports() {
  let n = 0
  for (const d of readdirSync(HERE, { withFileTypes: true })) {
    if (!d.isDirectory()) continue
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
      if (KNOWN_UNAVAILABLE.has(d.name)) continue
      fails.push(`${d.name}: ${String(e && e.message ? e.message : e).slice(0, 150)}`)
    }
  }
  return { ok, fails }
}

// ── 1. 抄所有层（忽略单层失败）────────────────────────────────────────
const graph = JSON.parse(node('dsh-depgraph.mjs', ['--json']))
const layerCount = graph.layers.length
console.log(`════════ 抄 ${layerCount} 层 ════════`)
for (let li = 0; li < layerCount; li++) {
  const out = node('copy-batch.mjs', [String(li)])
  const fresh = /新抄: (\d+)/.exec(out)
  if (fresh && Number(fresh[1]) > 0) console.log(`  第 ${li + 1} 层: 新抄 ${fresh[1]} 个包`)
}

// ── 2. 循环补齐：fix-imports 报的未映射，如果在 GROUPS 覆盖范围内就抄它 ──
for (let round = 1; round <= 6; round++) {
  const fixOut = node('fix-imports.mjs')
  const unmapped = [...fixOut.matchAll(/^\s{6}(@deepseek-ai\/[^\s（(]+)/gm)].map((m) => m[1])
  dropEmptyTypeImports()
  if (!unmapped.length) {
    console.log(`  第 ${round} 轮：全部映射完成`)
    break
  }
  // 尝试从 vendor 找到这些包并抄进来
  let copied = 0
  for (const full of unmapped) {
    const pkgName = full.replace(/\/.*$/, '')
    const hit = findPkgDir(pkgName)
    if (!hit) continue
    const [top, sub] = hit
    const dstName = `${top}-${sub}`
    if (existsSync(join(HERE, dstName, 'src'))) continue
    // 走 copy-batch 的映射：把包临时加进 GROUPS 不现实，直接手工拷
    const srcDir = join(PKGS, top, sub, 'src')
    if (!existsSync(srcDir)) continue
    const { cpSync, mkdirSync } = await import('node:fs')
    mkdirSync(join(HERE, dstName), { recursive: true })
    cpSync(srcDir, join(HERE, dstName, 'src'), { recursive: true, filter: (s) => !s.replace(/\\/g, '/').includes('/src/client') })
    const pj = join(PKGS, top, sub, 'package.json')
    if (existsSync(pj)) cpSync(pj, join(HERE, dstName, 'package.json'))
    console.log(`  补抄 ${top}/${sub}（${pkgName}）`)
    copied++
  }
  if (!copied) {
    console.log(`  第 ${round} 轮：还有 ${unmapped.length} 个未映射，但 vendor 里找不到对应包`)
    console.log(`      ${unmapped.join(', ')}`)
    break
  }
}

/** 在 vendor/packages 下按 package.json 的 name 找包目录 */
function findPkgDir(pkgName) {
  for (const top of readdirSync(PKGS, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const topDir = join(PKGS, top.name)
    for (const sub of readdirSync(topDir, { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const pj = join(topDir, sub.name, 'package.json')
      if (!existsSync(pj)) continue
      try {
        if (JSON.parse(readFileSync(pj, 'utf8')).name === pkgName) return [top.name, sub.name]
      } catch {
        /* ignore */
      }
    }
  }
  return null
}

// ── 3. 构建 + 验证 ────────────────────────────────────────────────────
console.log('\n════════ 构建 ════════')
const buildOut = node('build.mjs')
for (const l of buildOut.split('\n').filter((x) => x.includes('失败') || x.includes('构建完成'))) console.log(`  ${l.trim()}`)

const { ok, fails } = await verify()
console.log(`\n════════ import 验证 ════════`)
console.log(`  成功 ${ok} / 失败 ${fails.length}`)
for (const f of fails) console.log(`    ✗ ${f}`)
