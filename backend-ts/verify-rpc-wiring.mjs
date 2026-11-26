/**
 * RPC 模块接线检查
 *
 * 用法：node backend-ts/verify-rpc-wiring.mjs
 *
 * 背景：2026-11-25 这一系列改动把 `handlers` 里的 RPC 按域拆成了 `rpc/*.ts` 的工厂函数
 * （`createXxxRpc(deps)`），再在 `server.ts` 里 `...createXxxRpc({...})` 展开。
 *
 * 这种拆分有个静默失效模式：**工厂写了、导出了，但忘了在 server.ts 里展开** ——
 * 语法没错、import 也通，只是那几个 RPC 凭空消失（前端调的时候才 404）。
 * 反过来也一样：server.ts 里展开了一个名字，但 rpc/ 里已经改名/删掉。
 *
 * 这个用例把两边对账，两边都必须闭合。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = import.meta.dirname
const RPC_DIR = join(ROOT, 'rpc')
const serverSrc = readFileSync(join(ROOT, 'server.ts'), 'utf8')

// 1) rpc/ 里导出的工厂
const exported = new Map() // factoryName -> file
for (const f of readdirSync(RPC_DIR).filter((x) => x.endsWith('.ts'))) {
  const src = readFileSync(join(RPC_DIR, f), 'utf8')
  for (const m of src.matchAll(/export\s+function\s+(create\w*Rpc)\s*\(/g)) exported.set(m[1], f)
}
check('rpc/ 里至少有 10 个工厂', exported.size >= 10, `${exported.size} 个`)

// 2) server.ts 里 import 了哪些工厂
const imported = new Set()
for (const m of serverSrc.matchAll(/import\s*\{\s*(create\w*Rpc)\s*\}\s*from\s*'\.\/rpc\/[\w-]+\.ts'/g)) {
  imported.add(m[1])
}

// 3) server.ts 里实际展开（...createXxxRpc(）了哪些
const spread = new Set()
for (const m of serverSrc.matchAll(/\.\.\.(create\w*Rpc)\s*\(/g)) spread.add(m[1])

const missingImport = [...exported.keys()].filter((n) => !imported.has(n))
check('rpc/ 的工厂都被 server.ts import 了', missingImport.length === 0, missingImport.join(', '))

const missingSpread = [...exported.keys()].filter((n) => !spread.has(n))
check('rpc/ 的工厂都被 server.ts 展开了', missingSpread.length === 0, missingSpread.join(', '))

const dangling = [...spread].filter((n) => !exported.has(n))
check('server.ts 没有展开不存在的工厂', dangling.length === 0, dangling.join(', '))

// 4) 反向：每个 rpc/*.ts 文件至少有一个被 import 的工厂
const usedFiles = new Set([...imported].map((n) => exported.get(n)).filter(Boolean))
const orphanFiles = readdirSync(RPC_DIR)
  .filter((f) => f.endsWith('.ts') && !usedFiles.has(f))
check('没有"写了但没接线"的 rpc 文件', orphanFiles.length === 0, orphanFiles.join(', '))

// 5) 每个工厂都返回一个对象（粗略：函数体里有 return {）
for (const [name, file] of exported) {
  const src = readFileSync(join(RPC_DIR, file), 'utf8')
  const bodyStart = src.indexOf(`export function ${name}`)
  const seg = src.slice(bodyStart)
  check(`${basename(file)} 的 ${name} 有返回对象`, /return\s*\{/.test(seg), '')
}

console.log(`\n对账结果：工厂 ${exported.size} 个，import ${imported.size} 个，展开 ${spread.size} 处`)
console.log(`${failures === 0 ? 'RPC 接线校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
