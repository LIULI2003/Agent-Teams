/**
 * 用例自身卫生检查
 *
 * 用法：node backend-ts/verify-test-hygiene.mjs
 *
 * 审计当时说"19 个 verify 脚本，17 个各自重写一遍假 OpenAI SSE 网关"。
 * 2026-11-25 已全部收编到 `verify-lib/mock-llm.mjs`（现在 16 个用共享网关、38 个不需要），
 * 这个用例守住三条，防止回潮：
 *
 *   1. **不许手写假网关**：自己 `createServer` 又拼 `text/event-stream` 的，判失败
 *      （它一定会和模拟网关的协议漂移）；
 *   2. **失败必须能被 runner 看见**：每个带 `check()` 的用例都必须设 `process.exitCode`
 *      或直接抛错 —— 否则"测试永远是绿的"，比没有测试更糟；
 *   3. **不许出现空的 `--skip` 自弃权**：文件里不能留 `process.exit(0)` 当"临时跳过"用。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')
const files = []
for (const d of ['backend-ts', 'ui-react']) {
  const dir = path.join(ROOT, d)
  if (!fs.existsSync(dir)) continue
  for (const f of fs.readdirSync(dir)) if (/^verify-.*\.mjs$/.test(f)) files.push(path.join(dir, f))
}
check('扫到了用例文件', files.length > 40, `${files.length} 个`)

const handRolled = []
const unfalsifiable = []
const selfSkip = []

for (const f of files) {
  const base = path.basename(f)
  if (base === 'verify-all.mjs') continue // runner 自己，不算用例
  const t = fs.readFileSync(f, 'utf8')
  const rel = path.relative(ROOT, f)
  const usesSharedGateway = /mock-llm/.test(t)
  const handRollsGateway = /createServer\s*\(/.test(t) && /(text\/event-stream|\[DONE\])/.test(t)
  if (handRollsGateway && !usesSharedGateway) handRolled.push(rel)

  if (/const check\s*=/.test(t)) {
    const setsExit = /process\.exitCode\s*=/.test(t)
    const throws = /throw new Error\(|assert\./.test(t)
    if (!setsExit && !throws) unfalsifiable.push(rel)
  }

  // "临时跳过"：整个文件只有一个 process.exit(0) 且没有 check()
  if (/process\.exit\(0\)/.test(t) && !/const check\s*=/.test(t)) selfSkip.push(rel)
}

check('没有用例自己手写假网关', handRolled.length === 0, handRolled.join(', '))
check('每个用例的失败都能被 runner 看到（设 exitCode 或抛错）', unfalsifiable.length === 0, unfalsifiable.join(', '))
check('没有用 process.exit(0) 自我跳过的用例', selfSkip.length === 0, selfSkip.join(', '))

const shared = files.filter((f) => /mock-llm/.test(fs.readFileSync(f, 'utf8'))).length
console.log(`\n${files.length} 个用例中，${shared} 个使用共享假网关 verify-lib/mock-llm.mjs`)
console.log(`${failures === 0 ? '用例卫生检查通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
