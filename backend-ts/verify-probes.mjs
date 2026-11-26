/**
 * probe 脚本健康检查（第二十一道防线）
 *
 * 用法：node backend-ts/verify-probes.mjs
 *
 * `backend-ts/probe/*.ts` 是排查用的独立脚本（不走服务、手动 `node probe/xxx.ts` 跑）。
 * 它们从没被任何测试覆盖过，所以最容易烂：
 *   · 语法/类型写在旧 API 上（改了导出后 probe 指过去就报错）；
 *   · 引用已删除的模块；
 *   · 全是 TODO 或注释掉的尸体。
 *
 * 这里做三件不跑网络、不跑业务的事：
 *   1. 每个 probe 都能被 TypeScript 解析（语法没坏）；
 *   2. 文件内相对 import 的路径都存在；
 *   3. 没有"整个文件都是注释"的空壳；
 *   4. 每份都能在 `docs/` 或本文件顶部找到一句用途（probe 的意义就是"下次排查时知道它能查什么"）。

 * 不检查类型正确性（要完整 tsc 和类型依赖，成本高、收益低）。
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from '../engine/node_modules/typescript/lib/typescript.js'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')
const DIR = path.join(ROOT, 'backend-ts/probe')
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))
check('probe 目录里有脚本', files.length > 0, `${files.length} 个`)

const syntaxBad = []
const importBad = []
const emptyish = []
const noDoc = []

for (const f of files) {
  const p = path.join(DIR, f)
  const src = fs.readFileSync(p, 'utf8')

  // 1) 语法
  const sf = ts.createSourceFile(f, src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS)
  const diags = sf.parseDiagnostics ?? []
  if (diags.length) syntaxBad.push(`${f}: ${String(diags[0]?.messageText).slice(0, 60)}`)

  // 2) 相对 import 是否存在
  for (const m of src.matchAll(/from\s+["'](\.[^"']+)["']/g)) {
    const target = path.resolve(path.dirname(p), m[1])
    const ok = fs.existsSync(target) || fs.existsSync(`${target}.ts`) || fs.existsSync(path.join(target, 'index.ts'))
    if (!ok) importBad.push(`${f} → ${m[1]}`)
  }

  // 3) 不是空壳（去掉注释和空白后还有代码）
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  if (code.length < 5) emptyish.push(f)

  // 4) 有说明性头部注释：文件开头 3 个非空行里出现 `/**` 或 `//`
  //    （2026-11-25 修：原来只扫前 15 行里有没有**闭合**的文档块，
  //     长一点的头部注释（>15 行）会被误判成"没有说明"）
  const firstLines = src
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3)
  const hasHeader = firstLines.some((l) => l.startsWith('/**') || l.startsWith('//') || l.startsWith('/*'))
  if (!hasHeader) noDoc.push(f)
}

check('每个 probe 语法都能解析', syntaxBad.length === 0, `\n    ${syntaxBad.join('\n    ')}`)
check('相对 import 的路径都存在', importBad.length === 0, `\n    ${importBad.join('\n    ')}`)
check('没有"整个文件都是注释"的空壳', emptyish.length === 0, emptyish.join(', '))
check('每份都有头部说明（排查时知道它能查什么）', noDoc.length === 0, noDoc.join(', '))

const totalLines = files.reduce((n, f) => n + fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').length - 1, 0)
console.log(`\nprobe ${files.length} 个 / ${totalLines} 行`)
console.log(`${failures === 0 ? 'probe 健康检查通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
