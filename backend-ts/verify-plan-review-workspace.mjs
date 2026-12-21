/**
 * 计划审批工作区指纹验收。
 *
 * 钉住用户看到的核心回归：
 *   · 后台数据库、日志、缓存、Agent Teams 脚手架变化，不能让计划卡失效；
 *   · 真正的源码/配置变化，必须让旧计划失效；
 *   · 两个工作区的指纹互不影响；
 *   · 旧版本没有前缀的 hash 只能放行，不能在升级后误伤待审批计划。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  PLAN_WORKSPACE_HASH_PREFIX,
  planReviewWorkspaceChanged,
  workspacePlanFingerprint,
} from './capability/planReviewGuard.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const root = mkdtempSync(join(tmpdir(), 'at-plan-review-'))
const wsA = join(root, 'team-a')
const wsB = join(root, 'team-b')
mkdirSync(join(wsA, 'src'), { recursive: true })
mkdirSync(join(wsA, 'docs'), { recursive: true })
mkdirSync(join(wsA, 'backend', 'data'), { recursive: true })
mkdirSync(join(wsA, '.agentteams'), { recursive: true })
mkdirSync(join(wsA, '.agentctx'), { recursive: true })
mkdirSync(join(wsA, '.cache', 'npm'), { recursive: true })
mkdirSync(join(wsA, 'tests'), { recursive: true })
mkdirSync(wsB, { recursive: true })
writeFileSync(join(wsA, 'src', 'App.vue'), '<template><main>one</main></template>\n')
writeFileSync(join(wsA, 'docs', 'report.md'), '# report one\n')
writeFileSync(join(wsA, 'yarn.lock'), 'react@1.0.0:\n  version "1.0.0"\n')
writeFileSync(join(wsA, 'AGENTS.md'), '# generated agents\n')
writeFileSync(join(wsA, '.read-manifest'), '- src/App.vue\n')
writeFileSync(join(wsA, '.agentteams', 'state.json'), '{"rev":1}\n')
writeFileSync(join(wsA, '.agentctx', 'deepseek.md'), 'role one\n')
writeFileSync(join(wsA, '.cache', 'npm', 'debug.log'), 'one\n')
writeFileSync(join(wsA, 'backend', 'data', 'balance.mv.db'), 'db-one\n')
writeFileSync(join(wsA, 'tests', 'last-run.log'), 'test-one\n')
writeFileSync(join(wsA, 'tests', 'last-run.json'), '{"ok":true,"noise":1}\n')
writeFileSync(join(wsB, 'App.vue'), '<template><main>other</main></template>\n')

try {
  const base = workspacePlanFingerprint(wsA)
  const other = workspacePlanFingerprint(wsB)
  check('指纹带版本前缀', base.startsWith(PLAN_WORKSPACE_HASH_PREFIX), base)
  check('不同工作区指纹不同', base !== other, `${base} / ${other}`)

  writeFileSync(join(wsA, '.agentteams', 'state.json'), '{"rev":2}\n')
  writeFileSync(join(wsA, '.agentctx', 'deepseek.md'), 'role two\n')
  writeFileSync(join(wsA, '.cache', 'npm', 'debug.log'), 'two\n')
  writeFileSync(join(wsA, 'backend', 'data', 'balance.mv.db'), 'db-two\n')
  writeFileSync(join(wsA, 'tests', 'last-run.log'), 'test-two\n')
  writeFileSync(join(wsA, 'tests', 'last-run.json'), '{"ok":true,"noise":2}\n')
  writeFileSync(join(wsA, 'AGENTS.md'), '# generated agents changed\n')
  writeFileSync(join(wsA, '.read-manifest'), '- src/App.vue\n- docs/report.md\n')
  const runtimeOnly = workspacePlanFingerprint(wsA)
  check('运行产物和脚手架变化不使计划失效', runtimeOnly === base, `${base} -> ${runtimeOnly}`)

  writeFileSync(join(wsB, 'App.vue'), '<template><main>other changed</main></template>\n')
  const afterOtherTeam = workspacePlanFingerprint(wsA)
  check('另一个工作区变化不影响本团队', afterOtherTeam === base, `${base} -> ${afterOtherTeam}`)
  check('另一个工作区自己的变化能被检测', workspacePlanFingerprint(wsB) !== other)

  writeFileSync(join(wsA, 'src', 'App.vue'), '<template><main>changed</main></template>\n')
  const sourceChanged = workspacePlanFingerprint(wsA)
  check('源码变化使计划失效', planReviewWorkspaceChanged(base, sourceChanged), `${base} -> ${sourceChanged}`)

  writeFileSync(join(wsA, 'src', 'App.vue'), '<template><main>one</main></template>\n')
  writeFileSync(join(wsA, 'docs', 'report.md'), '# report two\n')
  const docsChanged = workspacePlanFingerprint(wsA)
  check('项目文档变化也能检测', planReviewWorkspaceChanged(base, docsChanged), `${base} -> ${docsChanged}`)
  writeFileSync(join(wsA, 'docs', 'report.md'), '# report one\n')
  writeFileSync(join(wsA, 'yarn.lock'), 'react@1.0.1:\n  version "1.0.1"\n')
  const lockChanged = workspacePlanFingerprint(wsA)
  check('依赖锁文件变化也会检测', planReviewWorkspaceChanged(base, lockChanged), `${base} -> ${lockChanged}`)
  check('旧版本裸 hash 不做跨算法比较', !planReviewWorkspaceChanged('b69b333765e3fe9a', base))
  check('缺少任一侧 fingerprint 时保守放行', !planReviewWorkspaceChanged('', base) && !planReviewWorkspaceChanged(base, ''))
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '计划审批工作区指纹验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
