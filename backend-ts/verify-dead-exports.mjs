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
  'toChatMessages', // own/dshLlmAdapter.ts —— DSH 消息 → 网关消息，reasoning_content 回传单测直接钉
  'buildBody', // own/llm.ts —— 网关请求体，thinking/reasoning_content 单测直接钉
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
  'readinessCommands', // capability/readiness.ts —— 环境关命令探测，用例直接钉顺序/目录
  'isFrontendGraphTask', // core/uiDesignGate.ts —— 前端任务识别，设计触发条件用例直接钉
  'shouldOfferUiDesign', // core/uiDesignGate.ts —— 普通修复 vs 明确设计意图，纯函数用例直接钉
  'buildUiDesignQuestionPayload', // core/uiDesignGate.ts —— 设计问题载荷，SSR 用例直接钉
  'designBriefFromAnswer', // core/uiDesignGate.ts —— 设计选择 → 执行约束，纯函数用例直接钉
  'PLAN_WORKSPACE_HASH_PREFIX', // capability/planReviewGuard.ts —— 指纹版本前缀，计划卡用例直接钉
  'otelConfig', // capability/otelTrace.ts —— 环境开关解析，用例钉"没 endpoint 就关闭/自动补 /v1/traces"
  'PERMISSION_PRESETS', // capability/permissionPresets.ts —— 档位表，用例断言四个档位齐全/映射
  'TrajectoryView', // ui-react/src/components/trajectory-tab.jsx —— 轨迹面板静态渲染，verify-trajectory-panel 直接钉
  'TrajectoryStepDetails', // ui-react/src/components/trajectory-tab.jsx —— 单步详情渲染，同上
  'TrajectorySessionList', // ui-react/src/components/trajectory-tab.jsx —— 会话列表渲染，同上
  'InterventionList', // ui-react/src/components/intervention-center.jsx —— 待处理列表静态渲染，verify-intervention-center 直接钉
  'draftStorageKey', // ui-react/src/lib/uiDesignState.js —— 草稿键稳定，验证刷新恢复/app 共享同一存储位置
  'validateDesignBriefPayload', // core/uiDesignBrief.ts —— 模型简报 schema 校验，契约字段/来源用例直接钉
  'normalizeDirectionsPayload', // ui-react/src/lib/uiDesignApi.js —— 方向载荷归一化，SSR 用例直接钉
  'UI_DESIGN_KITS', // ui-react/src/lib/uiDesignKits.js —— 旧画布 fixture 的完整 Kit 清单，用例直接钉
  'UI_LIBRARY_CATALOG', // ui-react/src/lib/uiLibraries.js —— UI 库清单，设置页/组件抽屉的数据源，用例直接钉
  'briefIsValid', // ui-react/src/lib/uiDesignState.js —— 简报校验快捷入口，用例直接钉
  'proposalStorageKey', // ui-react/src/lib/uiDesignState.js —— 提案恢复键稳定，用例直接钉
  'normalizeUiLibrarySettings', // ui-react/src/lib/uiLibraries.js —— 设置归一化，用例直接钉
  'makeDesignProposals', // ui-react/src/lib/uiLibraries.js —— 旧画布 fixture/fallback，用例直接钉
  'memberCliArgs', // capability/memberCli.ts —— 命令行参数拼装，用例直接钉
  'ensureAgentsMd', // core/agentctx.ts —— AGENTS.md 托管块，用例直接钉
  'approvedPlanNeedsTurnStop', // own/dshRuntime.ts —— 计划批准后的停轮判定，用例直接钉
  'buildCollaborationEdges', // ui-react/src/lib/collaborationGraph.js —— 协作关系图数据，用例直接钉
  'collaborationKindLabel', // ui-react/src/lib/collaborationGraph.js —— 关系类型文案，用例直接钉
  'buildPathTree', // ui-react/src/lib/fileWorkspace.js —— 文件树构建，用例直接钉
  'getUiuxProMaxCatalog', // ui-react/src/lib/uiuxProMaxAdapter.js —— 官方快照目录，用例核对数量
  'isTextMateWired', // ui-react/src/monaco/textmate.js —— TextMate 接线探测，主题用例直接钉
  'extractSymbols', // rpc/ide.ts —— 符号抽取纯函数，用例直接钉行号与容器归属
  'textMateLanguageIds', // ui-react/src/monaco/textmate-langs.js —— 语法覆盖清单，用例直接钉
  'createWaterVialPhysics', // ui-react/src/vendor/vial-core.js —— 试管液面物理，用例直接钉夹取/收敛/沉降
  // —— CLI-first 文件邮箱（M1 接线中）：以下当前只被 verify-cli-team-mailbox.mjs 引用，
  //    编排器/服务端接线落地后会陆续改成生产引用，届时从 SEAMS 移除。
  'ensureMailbox', // core/mailbox.ts —— 邮箱目录建齐，收口路径内部复用
  'readRun', // core/mailbox.ts —— run.json 读取（测试直接读计划落盘）
  'writeOutbox', // core/mailbox.ts —— 收口写入（测试里替假 CLI 写）
  'buildPlanPrompt', // capability/planCli.ts —— CLI 规划提示拼装，用例直接钉
  'parsePlanJson', // capability/planCli.ts —— CLI 输出 → 任务表，纯函数用例直接钉
  // —— Orca 对齐 P0/R1（任务级 git worktree）：R2 接进调度、R6 接进 FlowBoard，
  //    ensure/diff/merge/discard/list 都是生产引用。
  // —— Orca 对齐 R3（dispatch 账本）：server 只用开跑/心跳/收口/当前值，
  //    get/list 是给 R6 的看门狗与残留 dispatch 面板留的读缝。
  'getDispatch', // core/dispatchLedger.ts —— 单条 dispatch 详情（用例/R6 UI）
  'listDispatches', // core/dispatchLedger.ts —— 本轮 dispatch 清单（R6 watchdog/UI）
  'ensureDispatchTable', // core/dispatchLedger.ts —— 建表幂等，用例直接钉"老库不用手工迁移"
  // —— Orca 对齐 R4（Agent Adapter 注册表）：server 用注册表/体检/回退开关，
  //    下面几个纯函数只在合同快照用例里直接钉。
  'adapterForConfig', // capability/agentAdapters/index.ts —— 成员配置 → 适配器
  'parseCliVersion', // capability/agentAdapters/probe.ts —— 版本解析
  'compareVersion', // capability/agentAdapters/probe.ts —— 版本比较
  'versionSupported', // capability/agentAdapters/probe.ts —— 版本范围判定
  'normalizeCliError', // capability/agentAdapters/probe.ts —— 退出码/错误文本归一化
  // —— 成员交互视图（2026-12-07）：三个来源各自取行，用例直接钉，
  //    mergeInteractionRows 内部也复用它们。
  'rowsFromFlows', // ui-react/src/lib/teamInteractions.js —— 工单/派活/@提及 → 交互行
  'rowsFromEvents', // ui-react/src/lib/teamInteractions.js —— run_events 里的真实交接 → 交互行
  'rowsFromMailbox', // ui-react/src/lib/teamInteractions.js —— 文件邮箱留言 → 交互行
  // —— AI 输出内容新方案（2026-12-08）：buildRound / isMultiAgentRound 被 chatSnapshot 引用，
  //    下面四个是同一层的纯函数入口，用例直接钉（并发口径 / 单张产出卡 / 区间反推 / 工单坐标）。
  'buildDeliverable', // ui-react/src/lib/output-model.js —— 单条交付步骤 → 产出卡模型
  'concurrencyStrip', // ui-react/src/lib/output-model.js —— 墙钟/占用/空闲/峰值并发
  'stepInterval', // ui-react/src/lib/output-model.js —— 步骤时间区间（含无 startedAt 的反推）
  'parseTicketRef', // ui-react/src/lib/output-model.js —— detail 里的 tk:<id>:<no> 坐标
  // —— 2026-12-18 DawnUI 接入期间补的前端纯函数：都是"只能从用例里钉"的计算入口。
  'latestCompletedParagraphFirstLine', // ui-react/src/lib/chatSnapshot.js —— 取最后一段已完成思考的首行
  'LOAD_LIMIT', // ui-react/src/lib/workbench.js —— 高负载告警阈值，用例直接钉
  'rejectCount', // core/circuitBreak.ts —— 熔断累计次数读取，verify-circuit-break 直接钉
  'CIRCUIT_BREAK_THRESHOLD', // core/circuitBreak.ts —— 熔断默认阈值（4），用例断言默认值
  'parseReviewClaims', // core/deliveryGate.ts —— Review 报告 → 结构化争点（纯函数），verify-review-claims 直接钉
  'readBoardState', // core/mailbox.ts —— 共享黑板读取（带版本号），verify-board-version 直接钉
  'writeBoardState', // core/mailbox.ts —— 共享黑板 CAS 写入，verify-board-version 直接钉
  'appendBoardEntry', // core/mailbox.ts —— 黑板追加条目（CAS 包装），详见 verify-board-version
  'readSteerAcks', // core/mailbox.ts —— 插话确认账读取（用例直接钉 ack 协议，verify-steer-inbox）
  // —— 2026-12-25 文件图标主题：这两样只有验收脚本用（钉「编辑器那 33 种语言每一种都有图标」）。
  'LANG_ICON', // ui-react/src/lib/file-icon-theme.js —— 语言 → 图标，verify-file-workspace 逐个对
  'hasArtwork', // ui-react/src/lib/file-icon-artwork.js —— 某个 type 有没有资产可画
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
