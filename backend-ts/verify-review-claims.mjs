/**
 * 评审争点结构化验收（P0-3，2026-12-22）
 *
 * 钉住 deliveryGate.ts 的 parseReviewClaims：
 *   1. 行首带 P0/P1/P2 的行 → 抽成争点（severity + claim）；
 *   2. 带 P0-1 这类编号后缀也能抽；
 *   3. 普通文本（没有 P0/P1/P2 标记）→ 不抽（空数组，不编造）；
 *   4. 证据带后面的非空行，但遇到下一个争点就停；
 *   5. collectReviewFindings 产出的 finding.claims 是非空（有 P0 标记时）。
 *
 * 用法：node backend-ts/verify-review-claims.mjs
 */
import { parseReviewClaims, collectReviewFindings } from './core/deliveryGate.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

// 1) 基本抽取：P0 / P1 / P2
{
  const report = [
    '审查报告：',
    'P0: 登录接口没有做鉴权，任何人可调用',
    'P1：错误码没有按契约返回',
    'P2 - 注释过时',
  ].join('\n')
  const claims = parseReviewClaims(report)
  check('抽出 3 条争点', claims.length === 3, String(claims.length))
  check('第一条 severity=P0', claims[0].severity === 'P0', JSON.stringify(claims[0]))
  check('第一条 claim 内容正确', claims[0].claim.includes('登录接口没有做鉴权'), claims[0].claim)
  check('P1 带全角冒号也能抽', claims[1].severity === 'P1' && claims[1].claim.includes('错误码'), JSON.stringify(claims[1]))
  check('P2 带破折号也能抽', claims[2].severity === 'P2' && claims[2].claim.includes('注释过时'), JSON.stringify(claims[2]))
}

// 2) P0-1 编号后缀
{
  const claims = parseReviewClaims('- P0-1: 并发写同一个文件会互相覆盖')
  check('P0-1 编号后缀能抽', claims.length === 1 && claims[0].severity === 'P0' && claims[0].claim.includes('并发写'), JSON.stringify(claims))
}

// 3) 普通文本不抽
{
  const claims = parseReviewClaims('这段代码整体不错，建议后续优化一下命名。\n没有任何级别的标记。')
  check('普通文本不抽争点', claims.length === 0, JSON.stringify(claims))
}

// 4) 证据：带后续非空行，遇到下一个争点停
{
  const report = [
    'P1: 导出接口超时',
    '  证据：GET /export 在 10s 后返回 504',
    '  复现：点击导出按钮',
    'P0: 数据被写坏',
    '  证据：表里出现 null 行',
  ].join('\n')
  const claims = parseReviewClaims(report)
  check('抽出 2 条', claims.length === 2, String(claims.length))
  check('第一条 evidence 含 504 但不含下一条', claims[0].evidence.includes('504') && !claims[0].evidence.includes('数据被写坏'), claims[0].evidence)
  check('第二条 evidence 含证据行', claims[1].evidence.includes('null 行'), claims[1].evidence)
}

// 5) collectReviewFindings 会把 claims 填进去
{
  const tasks = [
    { id: 'dev', title: '开发', owner: 'GLM', ask: 'x', deps: [], deliverable: ['a.ts'] },
    { id: 'rev', title: 'Review', owner: 'Qwen', role: 'review', ask: 'x', deps: ['dev'], deliverable: [] },
  ]
  const outcomes = [
    { id: 'dev', title: '开发', owner: 'GLM', ok: true, verified: true, verifyUnknown: false, blocked: false, attempt: 1, elapsedMs: 1, files: ['a.ts'], text: 'ok' },
    { id: 'rev', title: 'Review', owner: 'Qwen', ok: true, verified: true, verifyUnknown: false, blocked: false, attempt: 1, elapsedMs: 1, files: [], text: 'P0: 缺少鉴权\n', testFailed: true },
  ]
  const { findings } = collectReviewFindings(tasks, outcomes, '')
  check('findings 里有 1 条', findings.length === 1, JSON.stringify(findings.length))
  check('finding.claims 非空且含 P0', Array.isArray(findings[0].claims) && findings[0].claims.some((c) => c.severity === 'P0'), JSON.stringify(findings[0].claims))
}

console.log(failures ? `\n${failures} 项失败` : '\n评审争点结构化验收通过')
process.exitCode = failures ? 1 : 0
