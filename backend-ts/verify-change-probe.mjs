/**
 * 变更探针单测（`core/changeProbe.ts`，2026-11-27）
 *
 * 用法：node backend-ts/verify-change-probe.mjs
 *
 * 这条用例钉的是"验收门到底怎么判断任务改没改文件"，对应回归清单里的三个结构：
 *   · java-deep（非 git）：backend/src/main/java/com/x/Foo.java —— 第 7 层，旧快照深度 4 看不到
 *   · node-monorepo（git）：apps/web/src/... —— 任意深度、未跟踪文件、已有脏文件都要分得清
 *   · plain（非 git）：a/b/c/d/e/f.txt —— 内容哈希清单能检测，深度不受 4 限制
 *
 * 另外钉住三件容易被改坏的事：
 *   ① 写账本优先（非 git + 工具写过文件 → 不扫盘）；
 *   ② 探针自己写的 `.agentteams/state/manifest-*.json` 不能算"任务改了文件"；
 *   ③ 同一 taskId 的 manifest 基线会落盘复用（续跑同一任务不必重拍）。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openChangeProbe } from './core/changeProbe.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}
const tmpRoot = mkdtempSync(join(tmpdir(), 'at-probe-'))
const mk = (root, rel, body = 'x') => {
  const abs = join(root, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, body)
}
const rm = (root) => rmSync(root, { recursive: true, force: true })
const sortedJson = (a) => JSON.stringify([...a].sort())
const git = (cwd, args) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })

// ── 1) plain（非 git）：a/b/c/d/e/f.txt，深度 5 层 ──────────────────
{
  const ws = join(tmpRoot, 'plain')
  mk(ws, 'a/b/c/d/e/f.txt', 'v1')
  mk(ws, 'node_modules/pkg/index.js', 'nm')
  const probe = openChangeProbe(ws)
  check('plain 没有 .git → manifest 策略', probe.kind === 'manifest', String(probe.kind))
  check('刚拍完基线没有变化', (await probe.changedFiles()).length === 0, sortedJson(await probe.changedFiles()))

  // 清单落盘（每个工作区一份 manifest-<hash>.json）
  const stateDir = join(ws, '.agentteams', 'state')
  const manifestFiles = (() => {
    try {
      return readdirSync(stateDir)
    } catch {
      return []
    }
  })()
  check('写了 .agentteams/state/manifest-<hash>.json', manifestFiles.some((f) => /^manifest-[0-9a-f]{12}\.json$/.test(f)), manifestFiles.join(','))

  mk(ws, 'a/b/c/d/e/f.txt', 'v2')
  const changed = await probe.changedFiles()
  check('plain 深层文件（a/b/c/d/e/f.txt）能检测到', changed.includes('a/b/c/d/e/f.txt'), sortedJson(changed))
  check('探针自己的 manifest 不算改动', !changed.some((p) => p.startsWith('.agentteams/')), sortedJson(changed))

  // 写完清单后再开一个探针：没有改动时必须仍然报"无变化"（否则每轮都虚报产出）
  const probe2 = openChangeProbe(ws)
  check('重复拍基线不自触发（manifest 文件被跳过）', (await probe2.changedFiles()).length === 0, sortedJson(await probe2.changedFiles()))

  mk(ws, 'node_modules/pkg/new.js', 'nm2')
  const afterNm = await probe2.changedFiles()
  check('跳过 node_modules', !afterNm.some((p) => p.startsWith('node_modules/')), sortedJson(afterNm))
  rm(ws)
}

// ── 2) java-deep（非 git）：第 7 层 java 文件 ───────────────────────
{
  const ws = join(tmpRoot, 'java-deep')
  const rel = 'backend/src/main/java/com/x/Foo.java'
  mk(ws, rel, 'class Foo {}')
  const probe = openChangeProbe(ws)
  check('java-deep 用 manifest', probe.kind === 'manifest')
  mk(ws, rel, 'class Foo { int x; }')
  const changed = await probe.changedFiles()
  check('java 深路径能检测到（旧快照深度 4 会漏）', changed.includes(rel), sortedJson(changed))
  rm(ws)
}

// ── 3) scan.ignoreGlobs（极端大仓的收敛开关）────────────────────────
{
  const ws = join(tmpRoot, 'ignore-globs')
  mk(ws, 'src/app.js', 'a')
  mk(ws, '.agentteams/config.json', JSON.stringify({ scan: { ignoreGlobs: ['generated/**', '*.log'] } }))
  const probe = openChangeProbe(ws)
  mk(ws, 'generated/out.txt', 'g')
  mk(ws, 'logs/debug.log', 'l')
  mk(ws, 'src/app.js', 'b')
  const changed = await probe.changedFiles()
  check('ignoreGlobs 命中 generated/**', !changed.some((p) => p.startsWith('generated/')), sortedJson(changed))
  check('ignoreGlobs 的 *.log 按任意层文件名匹配', !changed.some((p) => p.endsWith('.log')), sortedJson(changed))
  check('未忽略的文件仍然检测到', changed.includes('src/app.js'), sortedJson(changed))
  rm(ws)
}

// ── 4) 写账本优先（非 git + 工具写过文件 → 不扫盘）──────────────────
{
  const ws = join(tmpRoot, 'ledger')
  mk(ws, 'src/a.js', 'a')
  let writes = []
  const probe = openChangeProbe(ws, { taskWrites: () => writes })
  check('还没有写账本时是 manifest', probe.kind === 'manifest', String(probe.kind))
  writes = ['custom/deep/file.txt', 'src/a.js']
  check('有写账本后策略切到 ledger', probe.kind === 'ledger', String(probe.kind))
  const changed = await probe.changedFiles()
  check('写账本直接返回记录，不依赖扫盘', sortedJson(changed) === sortedJson(writes), sortedJson(changed))
  rm(ws)
}

// ── 5) 同一 taskId 复用落盘基线（续跑同一任务不重拍）────────────────
{
  const ws = join(tmpRoot, 'resume-baseline')
  mk(ws, 'src/a.js', 'v1')
  const before = openChangeProbe(ws, { taskId: 'run1:t1' })
  mk(ws, 'src/a.js', 'v2')
  const resumed = openChangeProbe(ws, { taskId: 'run1:t1' })
  const changed = await resumed.changedFiles()
  check('同 taskId 复用基线：仍能看见段前改动', changed.includes('src/a.js'), sortedJson(changed))
  check('基线文件确实写了 taskId', (() => {
    try {
      const dir = join(ws, '.agentteams', 'state')
      const f = readdirSync(dir).find((x) => x.endsWith('.json'))
      return f ? JSON.parse(readFileSync(join(dir, f), 'utf8')).taskId === 'run1:t1' : false
    } catch {
      return false
    }
  })())
  rm(ws)
}

// ── 6) git（node-monorepo）：任意深度 + 未跟踪 + 已有脏文件 ─────────
{
  const ws = join(tmpRoot, 'node-monorepo')
  mk(ws, 'apps/web/src/deep/page.ts', 'export const a = 1')
  mk(ws, 'apps/api/src/index.ts', 'export const b = 2')
  git(ws, ['init', '-q'])
  git(ws, ['add', '-A'])
  git(ws, ['commit', '-qm', 'init'])
  // 任务开始前就已经脏的文件：不能算成本次任务的产出
  mk(ws, 'apps/api/src/index.ts', 'export const b = 3 // pre-existing dirt')

  const probe = openChangeProbe(ws)
  check('有 .git → git 策略', probe.kind === 'git', String(probe.kind))
  check('基线排除已有脏文件', (await probe.changedFiles()).length === 0, sortedJson(await probe.changedFiles()))

  mk(ws, 'apps/web/src/deep/page.ts', 'export const a = 2')
  mk(ws, 'apps/web/src/deep/new.ts', 'export const c = 3')
  const changed = await probe.changedFiles()
  check('git 探针能列出任意深度的改动', changed.includes('apps/web/src/deep/page.ts'), sortedJson(changed))
  check('git 探针能列出未跟踪的新文件', changed.includes('apps/web/src/deep/new.ts'), sortedJson(changed))
  check('git 探针不虚报任务开始前就脏的文件', !changed.includes('apps/api/src/index.ts'), sortedJson(changed))

  // .agentteams 是系统状态目录，不参与"任务改了文件"
  mk(ws, '.agentteams/state/manifest-x.json', '{}')
  const changed2 = await probe.changedFiles()
  check('git 探针过滤 .agentteams/', !changed2.some((p) => p.startsWith('.agentteams/')), sortedJson(changed2))
  rm(ws)
}

rm(tmpRoot)
console.log(`\n${failures === 0 ? '变更探针校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
