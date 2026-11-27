/**
 * 死导出检查（后端 + 前端）
 *
 * 用法：node backend-ts/verify-dead-exports.mjs
 *
 * 前几轮靠一次性脚本手工扫过两次（清出 34 个零调用导出、9 个孤儿函数），
 * 但**扫完就没了** —— 新代码还会慢慢长出没人用的导出。这个用例把它固定下来。
 *
 * 判三层：
 *   ① 任何地方（含所在文件）都没引用 → **真死**，判失败；
 *   ② 只在所在文件里用 → 导出是多余的（能改成非导出），**只统计不失败**；
 *   ③ 只有测试在用 → 是"测试缝"，登记在 SEAMS 里放行；登记了却没人用的也算失败。
 */
import fs from 'node:fs'
import path from 'node:path'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = path.resolve(import.meta.dirname, '..')

/** 只给测试用的导出（有意留的缝）。新增前先问：能不能通过公共 API 测？ */
const SEAMS = new Set([
  'dedupeEvents', // ui-react/src/flowEvents.js —— 交接去重，纯函数，单测直接钉
  'mergeLiveSteps', // ui-react/src/lib/liveStreams.js —— 步骤按 callId 合并，applyLive 内部复用 + 单测直接钉
  'dshSessionIdOf', // own/dshRuntime.ts —— 会话键 → DSH 会话 id 的哈希，纯函数
  'stopWatchdog', // capability/watchdog.ts —— 巡检的生命周期收尾
  'BUILD_DIRS', // core/ignoreDirs.ts —— 构建产物目录清单，用例断言 SKIP_DIRS 包含它
  'buildAgentsBlock', // core/agentctx.ts —— AGENTS.md 名册块，纯函数，身份/角色用例直接钉
  'extractErrorFiles', // core/ownerRoute.ts —— 堆栈文件抽取，纯函数，owner 路由用例直接钉
  'roleForFile', // core/ownerRoute.ts —— 文件 → 角色提示，纯函数，路由用例直接钉
  'isVerificationAsk', // core/taskplan.ts —— 验收步骤识别，纯函数，阶段用例直接钉
  'closeTrajectoryArchive', // core/trajectory.ts —— 轨迹冷读 Context 的收尾，用例要换数据根/避免挂住进程
  'openTrajectoryArchive', // core/trajectory.ts —— 打开只读归档 Context，审批/轨迹用例要直接读 session 事件
  'normalizeTrajectory', // core/trajectory.ts —— 事件流 → 轮次/步骤的纯函数，用例直接钉 approval 等归一化
  'safeMcpServerName', // own/mcpPanel.ts —— serverName 归一化（DSH 要求 [A-Za-z0-9_-]{1,32}），纯函数用例直接钉
  'TOOL_TIMEOUT_EXEMPT', // capability/toolTimeout.ts —— 豁免清单，用例断言"等人工具不受超时约束"
  'otelConfig', // capability/otelTrace.ts —— 环境开关解析，用例钉"没 endpoint 就关闭/自动补 /v1/traces"
  'PERMISSION_PRESETS', // capability/permissionPresets.ts —— 档位表，用例断言四个档位齐全/映射
  'TrajectoryView', // ui-react/src/components/trajectory-tab.jsx —— 轨迹面板静态渲染，verify-trajectory-panel 直接钉
  'TrajectoryStepDetails', // ui-react/src/components/trajectory-tab.jsx —— 单步详情渲染，同上
  'TrajectorySessionList', // ui-react/src/components/trajectory-tab.jsx —— 会话列表渲染，同上
  'InterventionList', // ui-react/src/components/intervention-center.jsx —— 待处理列表静态渲染，verify-intervention-center 直接钉
])

function collect(dir, exts, skipDirs = []) {
  const out = []
  const walk = (d) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) {
        if (!['node_modules', 'dist', 'probe', ...skipDirs].includes(e.name)) walk(p)
      } else if (exts.some((x) => e.name.endsWith(x))) out.push(p)
    }
  }
  walk(dir)
  return out
}

const isTest = (f) => path.basename(f).startsWith('verify-') || f.includes(`${path.sep}verify-lib${path.sep}`)

const BACKEND = collect(path.join(ROOT, 'backend-ts'), ['.ts', '.mjs'])
const UI = collect(path.join(ROOT, 'ui-react/src'), ['.js', '.jsx'])
// 测试散在两个目录的顶层，统一作为"测试语料"
const TEST_FILES = [
  ...collect(path.join(ROOT, 'backend-ts'), ['.mjs']).filter(isTest),
  ...collect(path.join(ROOT, 'ui-react'), ['.mjs']).filter(isTest),
]
const testText = TEST_FILES.map((f) => fs.readFileSync(f, 'utf8')).join('\n')

function scan(files, label) {
  const prod = files.filter((f) => !isTest(f))
  const prodText = prod.map((f) => [f, fs.readFileSync(f, 'utf8')])

  const exports = []
  for (const [f, t] of prodText) {
    for (const m of t.matchAll(/^export (?:async )?function\s+([A-Za-z_$][\w$]*)/gm)) exports.push({ file: f, name: m[1] })
    for (const m of t.matchAll(/^export const\s+([A-Za-z_$][\w$]*)/gm)) exports.push({ file: f, name: m[1] })
  }

  const dead = []
  const inFileOnly = []
  const seams = []
  for (const { file, name } of exports) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`\\b${esc}\\b`, 'g')
    const ownText = prodText.find(([f]) => f === file)?.[1] ?? ''
    // 自身文件里除了定义那一处之外的引用
    const ownRefs = Math.max(0, (ownText.match(re) || []).length - 1)
    let otherRefs = 0
    for (const [f, t] of prodText) {
      if (f === file) continue
      otherRefs += (t.match(re) || []).length
    }
    const testRefs = (testText.match(re) || []).length

    if (otherRefs === 0 && testRefs === 0 && ownRefs === 0) dead.push(`${path.relative(ROOT, file)}: ${name}`)
    else if (otherRefs === 0 && testRefs > 0) {
      if (SEAMS.has(name)) seams.push(name)
      else dead.push(`${path.relative(ROOT, file)}: ${name}（只有测试用，且没登记为测试缝）`)
    } else if (otherRefs === 0 && testRefs === 0 && ownRefs > 0) inFileOnly.push(name)
  }
  check(`${label}：没有死导出（扫描 ${exports.length} 个导出）`, dead.length === 0, `\n    ${dead.slice(0, 6).join('\n    ')}`)
  if (inFileOnly.length) console.log(`  ${label}：${inFileOnly.length} 个导出只在自身文件里用（可改成非导出）：${inFileOnly.slice(0, 8).join(', ')}${inFileOnly.length > 8 ? ' …' : ''}`)
  return seams
}

const backendSeams = scan(BACKEND, '后端')
const uiSeams = scan(UI, '前端')

const usedSeams = new Set([...backendSeams, ...uiSeams])
const stale = [...SEAMS].filter((s) => !usedSeams.has(s))
check('测试缝名单没有过期项', stale.length === 0, `删掉或恢复使用：${stale.join(', ')}`)

console.log(`\n测试缝：${[...SEAMS].join(', ')}`)
console.log(`${failures === 0 ? '死导出校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
