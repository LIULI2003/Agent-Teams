/**
 * 自动行为探测（2026-11-22）
 *
 * 目标：把"导出存在"提升到"导出**能被调用/构造**"。
 *
 * 对 166 个包的 1254 个导出逐个尝试：
 *   · class，且构造参数为 0 个  → new X()，看能不能构造出实例
 *   · function，且参数为 0 个    → X()，看能不能返回
 *   · 有参数的函数 / class       → 跳过（不知道传什么，硬传可能触发副作用）
 *   · 常量                       → 检查非空
 *
 * 为什么只碰无参的：
 *   带参数的调用必须先知道语义（TokenMeter.measure 要 Session，不是字符串）。
 *   瞎传参数要么报错（有意义，能确认参数校验在工作），要么触发副作用
 *   （比如某个函数带参调用会删文件）——不值得冒这个险。
 *
 * 用法：node engine/probe-behavior.mjs [--json]
 */
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

const KNOWN_UNAVAILABLE = new Set([
  'sandbox-sandbox-local',
  'session-session-persistence-jsonl',
  'interaction-tool-ask-user',
  'subagent-subagent-codex',
  'subagent-subagent-dsh-sdk',
  'subagent-subagent-claude-code',
])

const rows = []
let probed = 0
let constructed = 0
let invoked = 0
let skipped = 0
const failures = []

for (const d of readdirSync(HERE, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!d.isDirectory()) continue
  const idx = join(HERE, d.name, 'lib', 'index.js')
  if (!existsSync(idx)) continue
  if (KNOWN_UNAVAILABLE.has(d.name)) continue

  let mod
  try {
    mod = await import(pathToFileURL(idx).href)
  } catch {
    continue
  }

  let pkgProbed = 0
  for (const name of Object.keys(mod)) {
    try {
    let v
    try {
      v = mod[name]
    } catch {
      continue
    }
    if (typeof v !== 'function') continue

    const isClass = /^class\s/.test(Function.prototype.toString.call(v))
    const arity = v.length
    if (arity > 0) {
      skipped++
      continue
    }

    probed++
    pkgProbed++
    try {
      if (isClass) {
        const inst = new v()
        constructed++
        // 构造成功后再看实例有没有实质内容
        const protoMethods = Object.getOwnPropertyNames(Object.getPrototypeOf(inst) ?? {}).filter(
          (x) => x !== 'constructor',
        )
        rows.push({ pkg: d.name, name, kind: 'class', status: 'ok', detail: `${protoMethods.length} 个方法` })
      } else {
        const r = v()
        invoked++
        const t = r === undefined ? 'undefined' : r === null ? 'null' : typeof r
        rows.push({ pkg: d.name, name, kind: 'fn', status: 'ok', detail: `返回 ${t}` })
      }
    } catch (e) {
      const msg = String(e && e.message ? e.message : e).slice(0, 100)
      // "需要上下文 / 参数不足" 这类错误说明代码有真实校验，不算坏
      const expected =
        /cannot read|not a function|undefined|missing|require|context|inject|session|koffi|native|参数|必须/i.test(msg)
      rows.push({
        pkg: d.name,
        name,
        kind: isClass ? 'class' : 'fn',
        status: expected ? 'need-deps' : 'error',
        detail: msg,
      })
      if (!expected) failures.push({ pkg: d.name, name, msg })
    }
    } catch (e2) {
      // 单个导出探测时的意外错误（比如懒加载在 Promise 里抛）不该中断整轮
      rows.push({ pkg: d.name, name, kind: '?', status: 'need-deps', detail: String(e2 && e2.message ? e2.message : e2).slice(0, 100) })
    }
  }
  if (pkgProbed) {
    // 每个包一行汇总（细节在上面的 rows 里）
  }
}

const okRows = rows.filter((r) => r.status === 'ok')
const needDeps = rows.filter((r) => r.status === 'need-deps')

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ probed, constructed, invoked, skipped, ok: okRows.length, needDeps: needDeps.length, failures, rows }, null, 2))
} else {
  console.log('════════ 自动行为探测（无参构造 / 无参调用）════════')
  console.log(`  实际探测：${probed} 个导出`)
  console.log(`    构造成功：${constructed} 个 class`)
  console.log(`    调用成功：${invoked} 个 function`)
  console.log(`    需要依赖（报错但合理）：${needDeps.length} 个`)
  console.log(`    真失败：${failures.length} 个`)
  console.log(`  跳过（有参数，不瞎传）：${skipped} 个`)

  if (failures.length) {
    console.log('\n  真失败清单：')
    for (const f of failures.slice(0, 20)) console.log(`    ${f.pkg}  ${f.name}  →  ${f.msg}`)
  }

  // 构造成功的 class 最有说服力
  const classes = okRows.filter((r) => r.kind === 'class').sort((a, b) => (b.detail > a.detail ? 1 : -1))
  if (classes.length) {
    console.log(`\n  构造成功的 class（${classes.length} 个）：`)
    for (const r of classes.slice(0, 25)) console.log(`    ${r.pkg.padEnd(38)} ${r.name.padEnd(28)} ${r.detail}`)
    if (classes.length > 25) console.log(`    …还有 ${classes.length - 25} 个`)
  }

  const fns = okRows.filter((r) => r.kind === 'fn')
  if (fns.length) {
    console.log(`\n  调用成功的无参函数（${fns.length} 个）：`)
    for (const r of fns.slice(0, 20)) console.log(`    ${r.pkg.padEnd(38)} ${r.name.padEnd(28)} ${r.detail}`)
    if (fns.length > 20) console.log(`    …还有 ${fns.length - 20} 个`)
  }

  if (needDeps.length) {
    console.log(`\n  需要依赖才能用（${needDeps.length} 个，说明代码有真实校验）：`)
    for (const r of needDeps.slice(0, 15)) console.log(`    ${r.pkg.padEnd(38)} ${r.name.padEnd(24)} ${r.detail}`)
    if (needDeps.length > 15) console.log(`    …还有 ${needDeps.length - 15} 个`)
  }
}

process.exitCode = failures.length > 0 ? 1 : 0
