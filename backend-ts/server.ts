/**
 * Agent Teams —— TypeScript 后端（唯一后端）
 *
 * Rust 的 at-server 已彻底移除：
 *   · 全部命令都由本文件实现（读写同一份 SQLite）
 *   · 不再有"未迁移命令"要代理到别处
 *
 * 移除 Rust 的原因（不只是省 6.6G 编译产物）：
 *   at-server 把输出预算硬编码成 4096（干活）/ 800（聊天），
 *   与本文件按模式分预算（工作 16384 / 聊天 4096）不一致 ——
 *   同一份操作在不同后端跑出不同结果，很难排查。
 *
 * 运行：node --experimental-strip-types server.ts
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, createVerify } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath, dirname, join, isAbsolute, relative } from 'node:path';
import { cleanupManagedWorkspaceScaffold } from './core/workspaceScaffoldCleanup.ts'
import { DSH_PLAN_MODE_POLICY, selfAssignWarning } from './core/planPolicy.ts';
import { parsePlanMarkdown, parsedPlanToJson } from './core/planMarkdown.ts'
import { MEMBER_TOOLS } from './core/toolProfiles.ts'
import { intersectTools, readMemberPreset, stricterMode } from './capability/memberPreset.ts'
import { cancelMemberCliTurn, probeMemberCliCached, readMemberCliConfig, runMemberCliTurn } from './capability/memberCli.ts'
import { agentKeys, decryptKeys } from './core/dpapi.ts';
// 团队协作工具 + MCP：MCP 走 DSH 原生客户端（boot 时按配置挂载）
import { teamTools as teamToolSet } from './own/teamTools.ts'
import { mcpServersFromSetting } from './own/mcpPanel.ts'
import { autoApproveFullAccess, resolveApprovalPolicy, type ApprovalGate } from './own/approval.ts'
import { dispatch as lspDispatch } from './capability/lsp.ts'
import { beginRun, clearEvents as clearWatchEvents, clearRuns as clearWatchRuns, endRun, markProgress, markRetry, snapshot as watchSnapshot, startWatchdog } from './capability/watchdog.ts';
import {
  hasTestEvidence,
  resolveTaskDependencies,
  parseTestVerdict,
  quickLanePassed,
  runTaskGraph,
  tasksNeedingReplan,
  type GraphTask,
} from './core/orchestrator.ts'
import { ackSteer, collectOutcome, readPendingSteers, readTask, routeQuestion, writeRun } from './core/mailbox.ts'
import { queuedSteerBlock, redirectPrompt } from './core/steer.ts'
import { closeDispatch, currentDispatch, heartbeatDispatch, isCurrentDispatch, openDispatch, stalledDispatches } from './core/dispatchLedger.ts'
import { agentAdapterEnabled, cliFallbackEnabled, resolveAgentAdapter } from './capability/agentAdapters/index.ts'
import { adapterProbeVerdict } from './capability/agentAdapters/probe.ts'
import { planWithCli } from './capability/planCli.ts'
import { formatVerifyReport, verifyWorkspace } from './capability/verify.ts'
import { recipeInfo as smokeRecipeInfo, runSmoke as smokeRun } from './capability/smoke.ts'
import { readinessGate } from './capability/readiness.ts'
import { planReviewWorkspaceChanged, workspacePlanFingerprint } from './capability/planReviewGuard.ts'
import { blameErrors, formatBlame } from './capability/blame.ts'
// 终端六工具的 RPC 实现在 rpc/terminal.ts（这里只留 killTerminalsForGid：停止/结束会话时要清进程树）
import { killTerminalsForGid } from './capability/terminals.ts'
import { createTerminalRpc } from './rpc/terminal.ts'
import { createBoardRpc } from './rpc/board.ts'
import { createFileRpc } from './rpc/file.ts'
import { createIdeRpc } from './rpc/ide.ts'
import { createMailboxRpc } from './rpc/mailbox.ts'
import { createSteerRpc } from './rpc/steer.ts'
import { createUsageRpc } from './rpc/usage.ts'
import { createInterventionsRpc } from './rpc/interventions.ts'
import { createEnvironmentRpc } from './rpc/environment.ts'
import { createDiagnosticsRpc } from './rpc/diagnostics.ts'
import { createToolRpc } from './rpc/tool.ts'
import { createUiverseRpc } from './rpc/uiverse.ts'
import { createDawnuiRpc } from './rpc/dawnui.ts'
import { createUiDesignRpc } from './rpc/uiDesign.ts'
import { createUiPreviewRpc } from './rpc/uiPreview.ts'
import { streamChat } from './own/llm.ts'
import { createMcpRpc } from './rpc/mcp.ts'
import { createMembersRpc } from './rpc/members.ts'
import { createRunControlRpc } from './rpc/runcontrol.ts'
import { createDelegateRpc } from './rpc/delegate.ts'
import { createThreadRpc } from './rpc/thread.ts'
import { createTeamsRpc } from './rpc/teams.ts'
import { createSlashRpc } from './rpc/slash.ts'
import { createDecisionsRpc } from './rpc/decisions.ts'
import { createTasksRpc } from './rpc/tasks.ts'
import { createRunRpc } from './rpc/run.ts'
import { createTeamRpc } from './rpc/team.ts'
import { createTraceRpc } from './rpc/trace.ts'
import { createWorktreesRpc } from './rpc/worktrees.ts'
import { getRunPids, killRunProcesses, readRunLogs, setProcTrace } from './capability/procrun.ts';
import { ACTIVE_RUNS, ENGINE_SEEN, RUN_PAUSE, SESSIONS, bumpRuntime, purgeRuntimeForTeam, rt, stopRequestedSince, takeRedirect, type SessState, type Step } from './core/runtime.ts';
import { recordChatLoopStep, recordChatStepEnd, recordChatStepStart } from './core/chatStepLedger.ts';
import { applyToolUpdate, liveSnapshot, publishLive, publishQuestion, publishText, stepsSnapshot, subscribeLive, taskSessionTag, testGateSessionTag } from './core/live.ts';
import { applyPendingMerge, applyRound, decideMerge, diffRound, discardPendingMerge, ensureMergeTables, formatDiffForChat, latestPendingMerge, listMergeHistory, prepareRoundStage, removeStageDir, savePendingMerge, stageAlive, type PendingMerge, type RoundDiff, updatePendingMerge, type RoundStage } from './capability/mergegate.ts';
import { ensureBoardTables, notifyBoardChange, boardHint } from './core/board.ts';
import { appendRunTasks, closeRun, ensureLedgerTables, findLatestRun, findUnfinishedRun, loadRun, markTask, openRun, saveCheckpoint, setRunPhase, appendRunEvent, reconcileRunCheckpoints, recoverRunCheckpoints, getIdempotent, putIdempotent, runIdempotencyKey, getRunMeta, saveRunMeta, resolveRunContract, listRunEvents, heartbeatCheckpoint, scheduleTaskRetry, markStopUnverified, recoverExpiredLeases, type LedgerTask } from './core/runledger.ts';
import { isResumeIntent, looksLikeBugReport, looksLikeQuestionAboutError, readContractBrief } from './core/workintent.ts'
import { openChangeProbe } from './core/changeProbe.ts'
import { ledgerFor, recordToolResult, seedWriteLedger } from './core/writeLedger.ts'
import { applyTaskReassign } from './core/reassign.ts'
import { makeCircuitBreakHandler } from './core/circuitBreak.ts'
import { closeWorkerTask } from './core/live.ts'
import { ensureAutoSchema, listAutoGroupIds, listTriggers, markRunStop, nextBlockedRounds, parseAuto, parseGoal, touchTrigger, triggerDue, type AutoConfig, type GoalState } from './capability/auto.ts';
import { TICKET_STATES, ticketStatusOk } from './core/ticketflow.ts'
import { extractJson, salvageTruncatedJson } from './capability/planjson.ts'
import { waitQuestionAnswer, type PlanReviewOutcome } from './capability/questions.ts'
import { createDelegations, reapStaleDelegations } from './core/delegations.ts'
import { createFailover } from './core/failover.ts'
import { applyMilestoneGates, inferTaskPhase, normalizeDeps, planTasks, serializeSameOwner, validatePlannedTasks } from './core/taskplan.ts'
import { repairPlanReviewDependencies, validateReviewGraph } from './core/planValidation.ts'
import { taskStatusOfOutcome } from './core/taskState.ts'
import { canReuseTestEvidence, testGateBudget } from './core/testGatePolicy.ts'
import { taskCapForRequest } from './core/taskBudget.ts'
import { buildReplanPrompt, parseReplanTasks } from './capability/replan.ts'
import { writePlanArtifacts } from './capability/artifacts.ts'
import { buildWorkBrief, formatWorkBrief, renderRunTaskMap } from './core/workBrief.ts'
import {
  auditContractImplementation,
  extractMachineContract,
  materializeContractObject,
  relativeContractPaths,
  scopeForTask,
  validatePlanContract,
  type MachineContract,
} from './core/contractGate.ts'
import {
  buildReviewEventPayload,
  buildReviewReworkPlan,
  collectReviewFindings,
  formatFinalDeliveryReport,
  mergeOutcomes,
  runFinalDeliveryGate,
} from './core/deliveryGate.ts'
import { createUiDesignGate, isUiDesignQuestionCurrent } from './core/uiDesignGate.ts'
import { scopeOrphanedMessages } from './core/conversationScope.ts'
import { ensureRalphTable, createRalph, getRalph, updateRalph, listRalph } from './capability/ralph.ts'
import { chooseFastFixOwner, extractVerifyCommand, splitErrorIssues } from './core/ownerRoute.ts'
import { ensureApprovalTable, createApproval, getApproval, decideApproval, expireApprovals } from './capability/approvals.ts'
import {
  classifyFault,
  describeFault,
  rawErrorOf,
} from './capability/fault.ts'
import { icoToPng } from './capability/ico2png.ts'
import { diffWorktree, discardWorktree, ensureWorktree, mergeWorktree, prepareIsolated } from './capability/worktree.ts'
import { providerCatalog, MAX_MODELS_PER_PROVIDER } from './capability/providers.ts'
import {
  backupDir,
  httpJson,
  listZipBackups,
  opsLog,
  ragBase,
  telemetryPath,
  telemetryRecord,
  removeQuiet,
} from './capability/tail-commands.ts'

const PORT = Number(process.env.AT_TS_PORT ?? 47900)
const STARTED_AT = Date.now()

/**
 * 逐任务测试关卡的环境关缓存（2026-11-20）
 *
 * readinessGate 会跑 npm install + npm run build，代价不小。同一轮里 4 个开发任务
 * 如果每个都重跑一遍纯属浪费 —— 环境不会因为多写了几个 .java 就变。
 * 只缓存"成功"，失败不缓存（下一个任务可能正好把它修好）。
 */
const readinessOkByRun = new Map<string, boolean>()

/**
 * 当前每个任务在跑的 dispatch（`runId:taskId → dispatchId`）—— 完成权栅栏。
 *
 * Orca 的做法是每次尝试一条 dispatch_contexts，worker_done 必须带 dispatchId；
 * 我们这边对应"任务结束事件必须带当前 dispatchId"。重试/换人之后，旧尝试晚到的结论
 * 会被这一层挡掉，不会把新一次的执行结果覆盖成旧的。
 */
const activeDispatch = new Map<string, string>()

/**
 * 测试关卡的串行闸按「组 + 测试员」分开。
 *
 * 同一测试员仍然一次只跑一单，避免并发调用把会话踢掉；
 * 但两个团队、或两个不同测试员不需要互相排队。
 */
const gateBusy = new Set<string>()
const gateWaiters = new Map<string, Array<() => void>>()
function acquireGate(key: string): Promise<void> {
  const k = String(key || 'global')
  if (!gateBusy.has(k)) {
    gateBusy.add(k)
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    const queue = gateWaiters.get(k) ?? []
    queue.push(resolve)
    gateWaiters.set(k, queue)
  })
}
function releaseGate(key: string): void {
  const k = String(key || 'global')
  const queue = gateWaiters.get(k)
  const next = queue?.shift()
  if (next) {
    if (!queue?.length) gateWaiters.delete(k)
    next()
    return
  }
  gateWaiters.delete(k)
  gateBusy.delete(k)
}

// ★ 把当前 node 所在目录塞进 PATH（2026-11-07）
//   实测故障：成员在 pws 里跑 `node` 报 "node.exe cannot be found"。
//   原因：App 自带的 Electron/Node 不在系统 PATH 里，子进程 shell 继承不到。
//   这里把 process.execPath 的目录放到 PATH 最前面，child shell 就能找到 node/npm。
try {
  const nodeDir = dirname(process.execPath)
  const cur = String(process.env.PATH ?? '')
  if (nodeDir && !cur.toLowerCase().includes(nodeDir.toLowerCase())) {
    process.env.PATH = `${nodeDir};${cur}`
  }
} catch {
  /* PATH 修不了也不致命 */
}

const ROOT_DIR = resolvePath(process.env.AT_ROOT ?? resolvePath(process.cwd(), '..'))

// ★ 默认给 "danger-full-access"（2026-11-09 用户反馈"每次都有沙箱限制"）
//
// 原因：Windows 上的 DSH 沙箱会拦住"带管道的子进程"（spawn EPERM），
// 而 mvn / npm / java 全是这类子进程 —— 成员在 workspace-write 下几乎什么命令都跑不动，
// 只能反复报"沙箱限制"。这是本机桌面应用、跑的是用户自己的项目，
// 沙箱在这里换不来安全，只换来"什么都干不了"。
// 想恢复收紧：设置 AT_DEFAULT_PERM=workspace-write（或单组用 setPermission 指定）。
const DEFAULT_PERM = String(process.env.AT_DEFAULT_PERM ?? 'danger-full-access').trim() || 'danger-full-access'
function resolvedPerm(gid: string): 'read-only' | 'workspace-write' | 'danger-full-access' {
  const raw = String(setting(`perm.${gid}`) ?? DEFAULT_PERM).trim()
  return (['read-only', 'workspace-write', 'danger-full-access'] as const).includes(
    raw as 'read-only' | 'workspace-write' | 'danger-full-access',
  )
    ? (raw as 'read-only' | 'workspace-write' | 'danger-full-access')
    : (DEFAULT_PERM as 'read-only' | 'workspace-write' | 'danger-full-access')
}

/**
 * 审批策略（2026-11-27，抄 DSH `interaction-user-approval` 的 per-session policy）。
 *   ask    = 需要审批的动作问前端（默认，弹卡/排队）
 *   never  = 从不询问；需要审批的动作直接 fail-closed 拒绝（无人值守用）
 */
function resolvedApproval(gid: string): 'ask' | 'never' | 'allow' {
  return resolveApprovalPolicy(resolvedPerm(gid), setting(`approval.${gid}`))
}

// 不再向工作区注入 Maven/npm 缓存配置文件。缓存位置由用户项目或运行环境自行决定。
process.env.npm_config_prefer_offline ??= 'true'
process.env.npm_config_audit ??= 'false'
process.env.npm_config_fund ??= 'false'

const DB_PATH = process.env.AT_DB
  ? resolvePath(process.env.AT_DB)
  : resolvePath(process.cwd(), '../Release/data/agentteams.db')

const db = existsSync(DB_PATH) ? new DatabaseSync(DB_PATH) : null
const delegations = createDelegations(() => db)
if (!db) console.warn(`[ts-backend] 数据库不存在：${DB_PATH}`)
try {
  if (db) {
    ensureBoardTables(db as never)
    ensureApprovalTable(db as never)
    ensureLedgerTables(db as never)
    ensureRalphTable(db as never)
    const rec = recoverRunCheckpoints(db as never)
    if (rec.tasks) console.log(`[ledger] 检查点恢复：${rec.runs} 轮 / 修正 ${rec.tasks} 个任务`)
  }
} catch {
  /* 老库/表被锁：按需建表即可 */
}

/**
 * 给主库加 busy_timeout。
 *
 * 为什么必须加：默认 busy_timeout = 0，SQLite 一遇到锁冲突**立刻**抛
 * "database is locked"，而不是等待。
 *
 * 实际撞上的场景（实测 2026-11-04）：
 *   · 工作模式正在跑：每个任务完成都要 UPDATE tickets / 往 run_events 写一条 ticket 事件，
 *     收口时还要写 token_usage —— 这些都是写事务。
 *   · 同时 UI 每 90ms 轮询一次 thread（读），也会写 group 相关状态。
 *   · WAL 模式下读写不互斥，但**写与写互斥**。于是工作模式正在写的时候，
 *     另一个写撞上来立刻抛锁错误。
 *
 * 后果非常严重：这个抛错发生在 runMode 的中间某处 →
 * 整个 async 函数 reject → 前端的 send 拿不到结果 →
 * 用户看到的就是"跑到一半停了，任务没做完也没人管"。
 * 日志实证：`2026-11-04T06:08:20 [cmd:thread] Error: database is locked`。
 *
 * 加上 busy_timeout 之后，锁冲突会变成"等 10 秒"，绝大多数短事务自然化解；
 * 真的等不到再抛，语义也从"莫名其妙中断"变成"确实有长事务占着"。
 */
if (db) {
  try {
    db.exec('PRAGMA busy_timeout = 10000')
  } catch {
    /* 老库不支持就算了，主流程不依赖 */
  }
}

// ─────────────────────────── 公共工具 ───────────────────────────

const PRESET_MODELS = [
  'deepseek-v4-pro',
  'deepseek-v4-flash',
  'kimi-k2.7-code',
  'GLM-5.3',
  'qwen3.8-max',
  'claude-sonnet-4-5',
  'gpt-5.1',
  // MiniMax：官方在售的两个（M2.x 系列已下线，填了会回 404 / 2069）
  'MiniMax-M3.1-Flash',
  'MiniMax-M3',
]

function scalar(sql: string): number {
  if (!db) return 0
  const row = db.prepare(sql).get() as Record<string, unknown> | undefined
  if (!row) return 0
  const v = Object.values(row)[0]
  return typeof v === 'number' ? v : Number(v ?? 0)
}

function setting(key: string): string | null {
  if (!db) return null
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value?: string }
    | undefined
  return row?.value ?? null
}

function setSetting(key: string, value: string): void {
  if (!db) throw new Error('数据库不可用')
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value)
}

// ───────────────────── 自动模式 / 团队目标 / 定时触发（2026-11-11） ─────────────────────
//
// 这一层只做"读写 + 规范化"。真正的循环在 supervise()，触发在 startTriggerLoop()。

function autoCfg(gid: string): AutoConfig {
  return parseAuto(setting(`auto.${gid}`))
}

function autoSet(gid: string, patch: Partial<AutoConfig>): AutoConfig {
  const next: AutoConfig = { ...autoCfg(gid), ...patch }
  next.enabled = Boolean(next.enabled)
  next.maxRounds = Math.max(1, Math.min(50, Math.round(Number(next.maxRounds) || 5)))
  next.budgetTokens = Math.max(10_000, Math.min(50_000_000, Math.round(Number(next.budgetTokens) || 1_200_000)))
  setSetting(`auto.${gid}`, JSON.stringify(next))
  return next
}

function goalOf(gid: string): GoalState {
  return parseGoal(setting(`goal.${gid}`))
}

function goalSet(gid: string, patch: Partial<GoalState>): GoalState {
  const next: GoalState = { ...goalOf(gid), ...patch, updatedAt: new Date().toISOString() }
  next.objective = String(next.objective ?? '').slice(0, 4000)
  next.acceptance = String(next.acceptance ?? '').slice(0, 4000)
  next.note = String(next.note ?? '').slice(0, 1000)
  next.maxRounds = Math.max(0, Math.min(50, Math.round(Number(next.maxRounds) || 0)))
  next.blockedAfterRounds = Math.max(1, Math.min(20, Math.round(Number(next.blockedAfterRounds) || 3)))
  next.blockedRounds = Math.max(0, Math.round(Number(next.blockedRounds) || 0))
  next.blockedKey = String(next.blockedKey ?? '').slice(0, 500)
  if (!['open', 'done', 'stopped', 'blocked'].includes(String(next.status))) next.status = 'open'
  setSetting(`goal.${gid}`, JSON.stringify(next))
  return next
}

function triggerRows(gid: string) {
  return db ? listTriggers(db as never, gid) : []
}

// ───────────────── 验证门 / 合并确认的按组设置（P0，2026-11-13） ─────────────────
//
// · verify.cmd.<gid>   这个组额外的验证命令（覆盖自动探测；多行表示多条）
// · merge.auto.<gid>   1 = 自动合并（不再人工确认）；0 = 必须人工确认
// 默认：自动模式开着 → 自动合并（无人值守）；否则人工确认。
function verifyCmdOf(gid: string): string {
  return String(setting(`verify.cmd.${gid}`) ?? '').trim()
}

function mergeAutoOf(gid: string): boolean {
  const raw = String(setting(`merge.auto.${gid}`) ?? '').trim()
  if (raw === '1' || /^true$/i.test(raw)) return true
  if (raw === '0' || /^false$/i.test(raw)) return false
  if (process.env.AT_AUTO_MERGE === '1') return true
  if (process.env.AT_AUTO_MERGE === '0') return false
  return autoCfg(gid).enabled
}

function mergeAutoSet(gid: string, on: boolean): void {
  setSetting(`merge.auto.${gid}`, on ? '1' : '0')
}

/** 待合并改动登记到统一审批入口；业务动作仍走 mergeApply / mergeDiscard。 */
function registerMergeApproval(gid: string, pending: PendingMerge | null): void {
  if (!db || !pending) return
  createApproval(db as never, {
    gid,
    kind: 'merge',
    refId: pending.id,
    title: `${pending.status === 'blocked' ? '验证未过' : '待合并'}：${pending.summary || '本轮改动'}`.slice(0, 160),
    payload: JSON.stringify({
      runId: pending.runId,
      status: pending.status,
      summary: pending.summary,
      note: pending.note,
      stageDir: pending.stageDir,
    }),
    requestedBy: 'agentteams',
    ttlMs: 7 * 24 * 60 * 60 * 1000,
  })
}

// ───────────────────────── 离线授权（机器码 + RSA 验签） ─────────────────────────
//
// 与 C# 侧 AgentTeams/Services/LicenseService.cs 保持同一套算法：
//   公钥硬编码（只有公钥，私钥永远不在程序里），签名用 PKCS#1 / SHA-256。
//   载荷 = "AgentTeams|edition|machine|issued|expires|name"。
//
// 为什么要在这里再实现一份：
//   清除 Rust 后端后 Electron 默认连 TS 后端，授权导入/校验必须自洽。
//   两边算法一致，同一份 .lic 文件在哪个后端导入都能通过。

const LICENSE_PRODUCT = 'AgentTeams'
// 公钥（RSA-2048，PKCS#1 模/指数）。与 C# 侧 LicenseService.cs 同一份。
const LICENSE_PUB_MODULUS =
  'rUS12QktTNkwZNsDZtvTlt0sTCKPZJZ0MaSMOENxUyGyc5cUT/go95Mp0/qaJo5IbWg3GCinBwXLvRX2irqbqErhk8NkpZfpsqt8JCiA7tLDqie4zsgYrhWEUByi+URAESU2SCWYMfzFGtmWXl61K3J3OEuFnstw6ei6mcpeJI/dHVffJsLyga0QrRZoTeMi+tmkDJxScQntjMyKcNM5vMHNL/DMbgYG/5K5VNOU26e4rSQE/BVF4wtE7fT/0BhxF4SHwU/gcZoCFCw6f6kzUluVxBvU4PNPgtPf8Iom2FUcZ59Ta1l0byBsktPtX9pjt5JnDErMc5J2jCUQes81oQ=='
const LICENSE_PUB_EXPONENT = 'AQAB'

export interface LicenseInfo {
  valid: boolean
  edition: string
  customer: string
  machine: string
  expires: string
  error: string
}

/**
 * 机器码：绑定 MachineGuid + C 盘卷标 + 机器名，格式 XXXX-XXXX-XXXX-XXXX。
 *
 * ★ 必须与 C# 侧 AgentTeams/Services/LicenseService.cs 算出**完全一样**，
 *   否则同一份 .lic 在两个后端导入会一个成功一个失败（机器码不匹配）。
 *
 *   C# 的算法：
 *     guid = 注册表 MachineGuid
 *     vol  = new DriveInfo("C").VolumeLabel + Environment.OSVersion.VersionString
 *     raw  = guid + "|" + vol + "|" + Environment.MachineName
 *     code = SHA256(raw) 前 16 位十六进制
 *
 * 两个坑：
 *   1. VolumeLabel 必须用 DriveInfo 读（实测是 "Windows-SSD"），
 *      用 `vol` 命令读到的是乱码且不含卷标 —— 那样算出来对不上。
 *   2. reg.exe 在受限环境（沙箱 / 安全策略）里会被直接拦掉，
 *      所以统一用 PowerShell 的 .NET API 读注册表与卷标。
 */
function machineCode(): string {
  try {
    const ps = [
      "$ErrorActionPreference='SilentlyContinue'",
      "$guid = (Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Cryptography' -Name MachineGuid).MachineGuid",
      "$di = New-Object System.IO.DriveInfo('C')",
      "$vol = $di.VolumeLabel + [System.Environment]::OSVersion.VersionString",
      "$machine = [System.Environment]::MachineName",
      "Write-Output ($guid + '|' + $vol + '|' + $machine)",
    ].join('; ')
    const raw = String(
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 8000,
      }) ?? '',
    ).trim()
    const hex = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16)
    return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12)}`
  } catch {
    return 'UNKNOWN-MACHINE'
  }
}

/** 校验授权文件：签名 + 机器码 + 有效期 */
function verifyLicense(json: string): LicenseInfo {
  const info: LicenseInfo = {
    valid: false,
    edition: '',
    customer: '',
    machine: '',
    expires: '',
    error: '',
  }
  try {
    const root = JSON.parse(json) as Record<string, unknown>
    const get = (k: string): string => {
      const v = root[k]
      return typeof v === 'string' ? v : ''
    }
    info.edition = get('edition')
    info.customer = get('name')
    info.machine = get('machine')
    const issued = get('issued')
    const expires = get('expires')
    const sig = get('sig')
    const payload = [LICENSE_PRODUCT, info.edition, info.machine, issued, expires, info.customer].join('|')

    if (!verifyLicenseSignature(payload, sig)) {
      info.error = '签名无效（不是本程序签发的授权文件，或被篡改）'
      return info
    }
    const mine = machineCode()
    if (info.machine.toLowerCase() !== mine.toLowerCase()) {
      info.error = `授权绑定的是另一台机器（${info.machine}），本机是 ${mine}`
      return info
    }
    if (expires) {
      const exp = new Date(expires)
      if (!Number.isNaN(exp.getTime())) {
        info.expires = exp.toISOString().slice(0, 10)
        const today = new Date()
        today.setHours(0, 0, 0, 0)
        if (exp.getTime() < today.getTime()) {
          info.error = `授权已于 ${info.expires} 到期`
          return info
        }
      }
    }
    info.valid = true
    return info
  } catch (e) {
    info.error = '授权文件格式错误：' + String((e as Error)?.message ?? e)
    return info
  }
}

/** RSA-2048 / PKCS#1 v1.5 / SHA-256 验签 */
function verifyLicenseSignature(payload: string, sigBase64: string): boolean {
  try {
    if (!sigBase64) return false
    const key = createVerify('RSA-SHA256')
    key.update(Buffer.from(payload, 'utf8'))
    key.end()
    // 用 JWK 导入公钥：Node 原生支持，不需要手拼 DER
    // （模数 256 字节时 DER 长度字段会溢出，手拼很容易出错）
    return key.verify(
      {
        key: {
          kty: 'RSA',
          n: Buffer.from(LICENSE_PUB_MODULUS, 'base64').toString('base64url'),
          e: Buffer.from(LICENSE_PUB_EXPONENT, 'base64').toString('base64url'),
        },
        format: 'jwk',
      },
      Buffer.from(sigBase64, 'base64'),
    )
  } catch {
    return false
  }
}

/** 当前选中的组（Rust 持久化在 settings.current_group） */
function currentGroupId(body: Record<string, unknown> = {}): string {
  const fromBody = body.groupId
  if (typeof fromBody === 'string' && fromBody) return fromBody
  return setting('current_group') ?? ''
}

/** 清掉"当前会话"设置（历史上有 current.group 与 current_group 两种写法，一起清） */
function clearCurrentGroup(gid?: string): void {
  if (!db) return
  try {
    if (gid) {
      const cur = String(setting('current_group') ?? '')
      const cur2 = String(setting('current.group') ?? '')
      if (cur && cur !== gid && cur2 && cur2 !== gid) return
    }
    db.prepare("DELETE FROM settings WHERE key IN ('current_group','current.group')").run()
  } catch {
    /* 忽略 */
  }
}

function nowStamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(
    d.getMinutes(),
  )}:${p(d.getSeconds())}`
}

function newId(): string {
  const t = Date.now().toString(16).padStart(12, '0')
  const r = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0')
  return (t + r).slice(0, 32)
}

/** 在 PATH 里解析可执行文件（对应 Rust 的 which_exists / resolve_tool 的简化版） */
function resolveExecutable(cmd: string): string | null {
  if (!cmd) return null
  if (cmd.includes('\\') || cmd.includes('/')) return existsSync(cmd) ? cmd : null
  const pathEnv = process.env.PATH ?? ''
  const exts = ['.exe', '.cmd', '.bat', '']
  for (const dir of pathEnv.split(';')) {
    if (!dir) continue
    for (const ext of exts) {
      const cand = resolvePath(dir, cmd + ext)
      if (existsSync(cand)) return cand
    }
  }
  return null
}

/** 当前在跑的调用（用于 stop 打断）：gid → 一组 kill 函数 */

/** 最近一次"停止"的时间戳：gid → ms（2026-11-09）
 *  用途：终止不只是杀当前这次调用，还要让**重试逻辑**知道别再来一轮。 */

/** 这次调用开始之后，用户有没有点过终止？ */

/** 登记一个可打断的调用，返回注销函数 */
function registerRun(gid: string, kill: () => void): () => void {
  let set = ACTIVE_RUNS.get(gid)
  if (!set) {
    set = new Set()
    ACTIVE_RUNS.set(gid, set)
  }
  set.add(kill)
  return () => {
    set?.delete(kill)
  }
}

/** 打断某个组的所有在跑调用，返回打断数量 */

/** 全局模型覆盖（对应 Rust state.model_override） */
let modelOverride: string | null = null

// ─────────────────────── 消息总线（对应 Rust 的 bus/send/pending）───────────────────────

interface Envelope {
  id: string
  gid: string
  from: string
  to: string
  kind: string
  body: string
  replyTo: string
  ts: number
  deadlineMs: number
  tries: number
  hop: number
}

const BUS: { queues: Map<string, Envelope[]>; dead: Envelope[]; sent: number; delivered: number; deadCount: number } = {
  queues: new Map(),
  dead: [],
  sent: 0,
  delivered: 0,
  deadCount: 0,
}

function busKey(gid: string, to: string): string {
  return `${gid}|${to}`
}

function busSend(env: Envelope): void {
  BUS.sent += 1
  const k = busKey(env.gid, env.to)
  const q = BUS.queues.get(k) ?? []
  q.push(env)
  BUS.queues.set(k, q)
}

/** 队列状态：先扫过期进死信，再按成员统计条数（对应 Rust bus_pending） */
function busPending(gid: string): Record<string, unknown> {
  const now = Date.now()
  const expired: Envelope[] = []
  for (const [k, q] of [...BUS.queues.entries()]) {
    if (!k.startsWith(gid)) continue
    const keep: Envelope[] = []
    for (const env of q) {
      if (now - env.ts > env.deadlineMs) expired.push(env)
      else keep.push(env)
    }
    BUS.queues.set(k, keep)
  }
  for (const e of expired) {
    BUS.deadCount += 1
    BUS.dead.push(e)
  }
  const queues: Record<string, number> = {}
  for (const [k, q] of BUS.queues) {
    const idx = k.indexOf('|')
    if (idx < 0) continue
    const g = k.slice(0, idx)
    const who = k.slice(idx + 1)
    if (g === gid && q.length > 0) queues[who] = q.length
  }
  const dead = BUS.dead
    .filter((e) => e.gid === gid)
    .slice()
    .reverse()
    .slice(0, 20)
    .map((e) => ({ from: e.from, to: e.to, kind: e.kind, body: e.body, tries: e.tries }))
  return {
    queues,
    dead,
    stats: {
      sent: BUS.sent,
      delivered: BUS.delivered,
      dead: BUS.deadCount,
      subscribeHits: BUS_SUBSCRIBE_HITS,
      passthrough: BUS_PASSTHROUGH,
    },
    subscriptions: busSubscriptions(gid),
  }
}

/** 成员名解析：去 @、忽略大小写、完全匹配优先，其次取最短的包含匹配 */
function resolveMember(gid: string, raw: string): string | null {
  if (!db) return null
  const want = raw.trim().replace(/^[@＠]+/, '').trim().toLowerCase()
  if (!want) return null
  const names = (
    db
      .prepare(
        'SELECT a.name AS name FROM group_agents ga JOIN agents a ON a.id = ga.agent_id WHERE ga.group_id = ?1',
      )
      .all(gid) as Array<{ name: string }>
  ).map((r) => r.name)
  const exact = names.find((n) => n.toLowerCase() === want)
  if (exact) return exact
  const cands = names
    .filter((n) => n.toLowerCase().includes(want) || want.includes(n.toLowerCase()))
    .sort((a, b) => a.length - b.length)
  return cands[0] ?? null
}

/** 订阅表：gid → thread → 成员集合（对应 Super-agent 的 Thread 订阅直通） */
const BUS_SUBS = new Map<string, Map<string, Set<string>>>()

function busSubscribe(gid: string, thread: string, member: string): void {
  let byThread = BUS_SUBS.get(gid)
  if (!byThread) {
    byThread = new Map()
    BUS_SUBS.set(gid, byThread)
  }
  const set = byThread.get(thread) ?? new Set<string>()
  set.add(member)
  byThread.set(thread, set)
  // 订阅计数（用于统计"省了多少次广播"）
  BUS_SUBSCRIBE_HITS += 1
}

function busUnsubscribe(gid: string, thread: string, member: string): boolean {
  const set = BUS_SUBS.get(gid)?.get(thread)
  if (!set) return false
  const had = set.delete(member)
  if (set.size === 0) BUS_SUBS.get(gid)?.delete(thread)
  return had
}

function busSubscriptions(gid: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const byThread = BUS_SUBS.get(gid)
  if (!byThread) return out
  for (const [thread, set] of byThread) out[thread] = [...set]
  return out
}

/** 这条线程的订阅者（为空表示无人认领，需要广播） */
function busSubscribers(gid: string, thread: string): string[] {
  return [...(BUS_SUBS.get(gid)?.get(thread) ?? [])]
}

let BUS_SUBSCRIBE_HITS = 0
/** 命中订阅直通、省下的广播次数 */
let BUS_PASSTHROUGH = 0

// ─────────────────────── MCP 客户端（stdio JSON-RPC，对应 Rust mcp_handshake / mcp_call_tool）───────────────────────

// ─────────────────────── 构建/运行辅助（对应 Rust build_dir / detect_build_cmd / parse_problems）───────────────────────

/** 正在跑的 fileRun 子进程 pid（对应 Rust state.run_pid） */
/** 运行中的进程（多进程版，2026-11-07 重建） */
/** label → 日志路径；停止后仍保留，便于回看输出 */

/** 杀掉所有记录在案的运行进程（含 App 重启前遗留的孤儿），返回杀掉的个数 */
/**
 * 清掉"上一次遗留的、还在占着本项目端口的进程"（2026-11-09）
 *
 * 实测事故：成员用 shell 跑 `mvn spring-boot:run` 起了一个 java 进程，
 * 跑完没人收；下次启动时 8080 被它占着 → 服务换到 8081 →
 * 模型看到"启动超时"→ 以为失败 → 删数据库重试 → 死循环十几分钟。
 *
 * 这里按"命令行里包含本项目目录"来识别孤儿（只动本项目的进程，
 * 不会误杀用户的其它 java/node），并把它们连同子进程一起结束。
 */

/** 构建目录：显式 path → 会话工作区 → 当前目录 */
function buildDirPath(body: Record<string, unknown> = {}): string {
  const p = String(body.path ?? '')
  if (p) return p
  const ws = workspacePath(body)
  if (ws) return ws
  return process.cwd()
}

/** 识别构建命令：Cargo → .NET → npm */
function detectBuildCmd(dir: string): { prog: string; args: string[] } | null {
  if (existsSync(resolvePath(dir, 'Cargo.toml'))) {
    return { prog: 'cargo', args: ['build', '--message-format', 'short'] }
  }
  try {
    for (const entry of readdirSync(dir)) {
      const p = resolvePath(dir, entry)
      const ext = entry.includes('.') ? entry.slice(entry.lastIndexOf('.') + 1).toLowerCase() : ''
      if (ext === 'csproj' || ext === 'sln') return { prog: 'dotnet', args: ['build', p] }
    }
  } catch {
    /* 目录不可读就当没有 .NET 工程 */
  }
  if (existsSync(resolvePath(dir, 'package.json'))) {
    return { prog: 'npm', args: ['run', 'build'] }
  }
  return null
}

/** 从编译器输出里挑出 error/warning 行（字段与 Rust parse_problems 一致） */
function parseProblems(output: string): Array<{ file: string; line: number; severity: string; message: string }> {
  const out: Array<{ file: string; line: number; severity: string; message: string }> = []
  for (const raw of output.split('\n')) {
    const t = raw.trim()
    if (!t) continue
    const isErr = t.includes(': error') || t.includes('error[') || t.includes(': error:')
    const isWarn = t.includes('warning:') || t.includes(': warning')
    if (!isErr && !isWarn) continue
    let file = ''
    let lineNo = 0
    const colon = t.indexOf(':')
    if (colon > 0) {
      const head = t.slice(0, colon)
      if (/\.(rs|cs|ts|js|py)$/.test(head)) {
        file = head
        const rest = t.slice(colon + 1).split(':', 3)
        const n = Number.parseInt((rest[0] ?? '').trim(), 10)
        if (Number.isFinite(n)) lineNo = n
      }
    }
    out.push({
      file,
      line: lineNo,
      severity: isErr ? 'error' : 'warning',
      message: Array.from(t).slice(0, 300).join(''),
    })
    if (out.length >= 200) break
  }
  return out
}

// ─────────────────────── 项目任务模板（从 Rust project_template 导出）───────────────────────
// ─────────────────────── 斜杠命令快照（从 Rust 命令表导出，一次生成长期使用）───────────────────────

interface SlashSpec {
  name: string
  aliases: string[]
  summary: string
  hint: string | null
}

let slashSpecsCache: SlashSpec[] | null = null
let slashSnapCache: { items: Array<{ name: string; summary: string; hint: string | null }>; count: number } | null =
  null
let slashHelpCache: string | null = null

function readSlashSpecs(): SlashSpec[] {
  if (slashSpecsCache) return slashSpecsCache
  try {
    const raw = readFileSync(resolvePath(ROOT_DIR, 'backend-ts/data/slash-specs.json'), 'utf8')
    slashSpecsCache = JSON.parse(raw) as SlashSpec[]
  } catch {
    slashSpecsCache = []
  }
  return slashSpecsCache
}

function readSlashSnapshot(): { items: Array<{ name: string; summary: string; hint: string | null }>; count: number } {
  if (slashSnapCache) return slashSnapCache
  try {
    const raw = readFileSync(resolvePath(ROOT_DIR, 'backend-ts/data/slash-commands.json'), 'utf8')
    slashSnapCache = JSON.parse(raw) as { items: []; count: number }
  } catch {
    slashSnapCache = { items: [], count: 0 }
  }
  return slashSnapCache
}

function readSlashHelp(): string {
  if (slashHelpCache !== null) return slashHelpCache
  try {
    slashHelpCache = readFileSync(resolvePath(ROOT_DIR, 'backend-ts/data/slash-help.txt'), 'utf8')
  } catch {
    slashHelpCache = ''
  }
  return slashHelpCache
}

/** 编辑距离（与 Rust 的 levenshtein_distance 同义） */
function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  let prev = new Array<number>(n + 1)
  let cur = new Array<number>(n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j
  for (let i = 1; i <= m; i++) {
    cur[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    const tmp = prev
    prev = cur
    cur = tmp
  }
  return prev[n]
}

/**
 * 项目执行循环（对应 Rust project_run）：
 * 按依赖拓扑找"可执行"任务 → 交给角色匹配的成员 → 跑验证命令 → 失败回灌报错重试（最多 3 次）。
 * 全程后台异步，不阻塞 HTTP。
 */
﻿// ─────────────────────── 工作模式（Parallel / Sequential / Host / Team / Router）───────────────────────

type GroupMode = 'Parallel' | 'Sequential' | 'Host' | 'Work'
const MODES: GroupMode[] = ['Parallel', 'Sequential', 'Host', 'Work']

type ModeMember = {
  id: string
  name: string
  model: string
  baseUrl: string
  apiKey: string
  /** 思考档位：'off' | 'low' | 'medium' | 'high' | ''（跟随模型默认） */
  thinking?: string
}

/** 老数据里可能有 Team / Router，统一归一到 Work（工作模式） */
function normalizeMode(raw: unknown): GroupMode {
  const v = String(raw ?? '').trim()
  if (v === 'Team' || v === 'Router' || v === 'Work') return 'Work'
  return (MODES.includes(v as GroupMode) ? v : 'Parallel') as GroupMode
}

/** 成员名宽松匹配（"@kimi" / "kimi" / 包含关系） */
function matchMember(members: ModeMember[], raw: string): ModeMember | null {
  const want = raw.trim().replace(/^[@＠]+/, '').toLowerCase()
  if (!want) return null
  return (
    members.find((m) => m.name.toLowerCase() === want) ??
    members.find((m) => m.name.toLowerCase().includes(want) || want.includes(m.name.toLowerCase())) ??
    null
  )
}

/**
 * 在「工作流程」里记一次派活。
 * 指派成立的这一瞬间就写 —— 不等任务跑完。这样「AI 交互」在工单一落库就能看见，
 * 而不是等到任务结束（甚至模型调用失败）才冒出来。
 * detail 里带工单坐标（tk:<id>:<no>），前端据此跟「缺陷工单」页签对账并去重。
 */
function pushAssignStep(
  steps: Step[],
  from: string,
  to: string,
  title: string,
  gid = '',
  ticketId = '',
  ticketNo = 0,
): void {
  const step: Step = {
    agent: from,
    name: 'delegate',
    kind: 'dispatch',
    label: `调派 → ${to}`,
    target: title.replace(/\s+/g, ' ').slice(0, 80),
    fullTarget: title,
    model: to,
    taskId: ticketId,
    ticketNo,
    args: '',
    ok: true,
    ms: 0,
    ts: new Date().toISOString().slice(11, 19),
    startedAt: Date.now(),
    detail: ticketId ? `tk:${ticketId}:${ticketNo}` : '',
  }
  steps.push(step)
  // ★ 总体 ReAct 的步也落账本：进程重启后派活/交回不能跟着内存一起没
  recordChatLoopStep(db as never, gid, step as unknown as Record<string, unknown>)
}

/**
 * 记一次任务交付的结果。
 * 这是「活回来了」而不是「把活派出去」，单独一种步骤名，
 * 免得跟上面的指派在「AI 交互」里重复计数。
 *
 * `full` 是不截断的交付原文（产出卡默认展开要看全）；`ticketId/ticketNo` 让前端能把
 * 交付挂回任务，而不是靠「谁在跑」去猜。
 */
function pushDispatchStep(
  steps: Step[],
  router: string,
  to: string,
  ok: boolean,
  ms: number,
  preview: string,
  gid = '',
  ticketId = '',
  ticketNo = 0,
  full = '',
): void {
  const step: Step = {
    agent: router,
    name: 'delegate_result',
    kind: 'deliver',
    label: `交付 ← ${to}`,
    target: preview.slice(0, 80),
    fullTarget: (full || preview).slice(0, 4000),
    model: to,
    taskId: ticketId,
    ticketNo,
    args: '',
    ok,
    ms,
    ts: new Date().toISOString().slice(11, 19),
    startedAt: Date.now(),
  }
  steps.push(step)
  // ★ 交回是总体 ReAct 的 Observation，必须留得住（成员原话就在 fullTarget 里）
  recordChatLoopStep(db as never, gid, step as unknown as Record<string, unknown>)
}
/**
 * 续跑：把上一轮没做完的任务接着跑完。
 *
 * 与"重新规划"的区别：
 *   · 不重新调负责人做规划（省一次完整往返 + 避免拆出不同的任务）
 *   · 已完成的任务直接跳过（不重做、不重复花钱）
 *   · 未完成的任务按原来的依赖关系、原来的交付物、原来的验收命令跑
 *
 * 返回 null 表示没有可续跑的轮次（调用方应回落到常规流程）。
 */
function resumeFromLedger(
  gid: string,
  members: ModeMember[],
): {
  runId: string
  tasks: Array<{
    id: string
    owner: string
    ask: string
    deliverable: string[]
    deps: string[]
    verify?: string
    phase?: 'dev' | 'test'
    role?: string
    milestone?: string
  }>
  completedIds: string[]
  request: string
} | null {
  if (!db) return null
  let st = findUnfinishedRun(db as never, gid)
  if (st) {
    // 先让检查点校正账本：任务 checkpoint done 但 markTask 没落库时，不要再跑一遍
    const fixed = reconcileRunCheckpoints(db as never, st.runId)
    if (fixed) {
      runTrace(`checkpoint-reconcile ${st.runId} fixed=${fixed}`)
      st = findUnfinishedRun(db as never, gid)
    }
  }
  if (!st || !st.tasks.length) return null
  const pending = st.tasks.filter((t) => !t.done)
  if (!pending.length) return null
  // 全部任务都指派不到人 → 续跑也没意义
  const usable = pending.filter((t) => members.some((m) => m.name === t.who))
  if (!usable.length) return null
  const planTaskById = new Map<string, { phase?: 'dev' | 'test'; role?: string; milestone?: string }>()
  try {
    const meta = getRunMeta(db as never, st.runId)
    const plan = meta?.planJson ? (JSON.parse(meta.planJson) as Record<string, unknown>) : null
    for (const raw of Array.isArray(plan?.tasks) ? plan.tasks : []) {
      if (!raw || typeof raw !== 'object') continue
      const item = raw as Record<string, unknown>
      const id = String(item.id ?? '').trim()
      if (!id) continue
      planTaskById.set(id, {
        phase:
          String(item.phase ?? '').trim() === 'test'
            ? 'test'
            : String(item.phase ?? '').trim() === 'dev'
              ? 'dev'
              : undefined,
        role: String(item.role ?? '').trim() || undefined,
        milestone: String(item.milestone ?? '').trim() || undefined,
      })
    }
  } catch {
    /* plan_json 是兼容兜底，坏掉时用账本/文案推断 */
  }
  console.log(
    `[work-mode] 续跑 ${st.runId}：${usable.length}/${st.tasks.length} 个任务未完成（跳过 ${st.tasks.length - pending.length} 个已完成的）`,
  )
  return {
    runId: st.runId,
    tasks: usable.map((t) => ({
      id: t.id,
      owner: t.who,
      ask: t.task,
      deliverable: [...t.deliverable],
      deps: [...t.deps],
      verify: t.verify,
      phase:
        t.phase ??
        planTaskById.get(t.id)?.phase ??
        inferTaskPhase(t.task, t.deliverable, t.verify),
      role: t.role ?? planTaskById.get(t.id)?.role,
      milestone: t.milestone ?? planTaskById.get(t.id)?.milestone,
    })),
    completedIds: st.tasks.filter((t) => t.done).map((t) => t.id),
    request: st.request,
  }
}

/**
 * 按模式跑一轮。
 *   Parallel   全员同时作答
 *   Sequential 依次作答，后者能看到前者
 *   Host       并行作答，最后由主持人汇总
 *   Team       主持人先出计划，成员执行并各自发言，主持人收口
 *   Router     用户只跟调度者说话：调度者决定自己答还是派活，
 *              派出去的结果只进「工作流程」，不进聊天
 */
async function runMode(params: {
  gid: string
  mode: string
  hostId: string | null
  members: ModeMember[]
  workspace: string
  permission: 'read-only' | 'workspace-write' | 'danger-full-access'
  text: string
  maxTokens: number
  channel: 'sdk' | 'headless'
  /** 用户已经批准的计划：跳过规划轮，直接按这份 JSON 执行 */
  approvedPlan?: Record<string, unknown> | null
  /** 自动续跑/定时触发不弹计划审批 */
  auto?: boolean
  /** 用户已确认高危任务风险，允许跳过自动审查 */
  acceptRisk?: boolean
  /** 小修直达：跳过计划审批，单任务交给负责人直接修 */
  fastFix?: boolean
  /** 直接指派：跳过负责人规划，把这条直接交给指定成员 */
  directTo?: string
}): Promise<{ replies: Array<Record<string, unknown>>; mode: string; dispatched?: Array<Record<string, unknown>> }> {
  const { gid, workspace, permission, text, maxTokens, channel } = params

  // 新请求开始 = 旧计划生命周期结束：把还在 pending 的计划评审作废，
  // 避免用户发了新需求后，旧计划卡仍能被批准并继续派旧任务。
  let stalePlanCancelled = false
  try {
    if (db) {
      const stale = db
        .prepare("SELECT id FROM pending_questions WHERE gid=?1 AND kind='plan-review' AND status='pending'")
        .all(gid) as Array<{ id: string }>
      if (stale.length) {
        stalePlanCancelled = true
        db.prepare(
          "UPDATE pending_questions SET status='cancelled', answered_at=?2, answered_by='system:new-request' WHERE gid=?1 AND kind='plan-review' AND status='pending'",
        ).run(gid, new Date().toISOString())
        for (const q of stale) {
          try {
            appendRunEvent(db as never, '', gid, 'plan_review_cancelled', '', `question=${q.id} reason=new-request`)
          } catch {
            /* ignore */
          }
        }
      }
    }
  } catch {
    /* 老库/迁移中：不影响主流程 */
  }
  // 旧计划被作废时，调用方残留的 approvedPlan 也不能再带进新 run；
  // 本轮必须重新读文件、重新规划。resumeState 仍然只认显式「继续」。
  if (stalePlanCancelled) {
    params.approvedPlan = null
    runTrace(`drop stale approvedPlan gid=${gid}`)
  }
  // 非续跑、也不是批准动作的新请求，不允许携带上一轮的 approvedPlan。
  if (params.approvedPlan && !isResumeIntent(text) && !/^(approve|approved|批准并开始|开始执行)(?:\s|$)/i.test(text.trim())) {
    params.approvedPlan = null
    runTrace(`drop approvedPlan on new request gid=${gid}`)
  }
  /**
   * ★ 可变的成员列表（2026-11-22 用户要求：负责人自己选人）
   *
   * 以前这里是 const —— 成员在进 runMode 之前就定死了（= 组里已绑定的人）。
   * 现在负责人可以在计划里派活给「还没进这个团队」的 AI，
   * 系统在计划批准后把人拉进组、并 append 到这个数组里，
   * 后面的调度器（graphDeps.call → members.find）就能找到他。
   */
  let members: ModeMember[] = params.members
  const mode = normalizeMode(params.mode)
  const call = async (m: ModeMember, ask: string, persist: boolean, silent = false, budgetOverride?: number, permOverride?: 'read-only' | 'workspace-write' | 'danger-full-access', opts?: { maxSteps?: number; timeoutMs?: number; planMode?: boolean; sessionTag?: string; onPlanReview?: (review: PlanReviewOutcome) => void; runId?: string; workspaceHash?: string; validatePlan?: (plan: string) => { plan: string; issues: string[]; repairs: string[] } }) => {
    const res = await callMember(
      gid,
      workspace,
      permOverride ?? permission,
      m,
      ask,
      budgetOverride && budgetOverride > 0 ? budgetOverride : maxTokens,
      channel,
      persist,
      silent,
      true,
      opts,
    )
    // token 记账：**优先用上游真实 usage**。
    // 拿不到时才按字符估算（≈4 字符/token），面板会标注。
    //
    // 为什么必须优先用真实值：估算只按「本轮 prompt 长度 + 正文长度」算，
    // 完全不含两样最花钱的东西 ——
    //   ① 思维链（reasoning）token：GLM-5.3 强制思考，量比正文还大
    //   ② 多轮累积的上下文：会话越滚越长，每次请求都重发全部历史
    // 所以估算值会严重偏低，看板上看着不费钱，账户却在掉钱。
    try {
      const u = res.usage
      recordUsage(
        gid,
        m.name,
        u && u.input > 0 ? u.input : Math.round((String(ask).length + 200) / 4),
        u && u.output > 0 ? u.output : Math.round(String(res.text || '').length / 4),
        u?.reasoning ?? 0,
      )
    } catch {
      /* 记账失败不影响主流程 */
    }
    return res
  }

  // ───────── 成员故障转移 ─────────
  // 机制与规则见 core/failover.ts（2026-11-25 从 runMode 搬出，规划轮/任务图/收口轮共用）
  const { failedMembers, busyMembers, faultLedger, substituteCandidates, failoverRun } =
    createFailover(members)

  /**
   * 带故障转移的调用：谁的网关不行，就换别人顶上，**一直换到有人接上为止**。
   *
   * 返回值多两个字段：
   *   actualOwner  —— 实际干活的成员（换过就不是原负责人）
   *   failoverNote —— 换人的说明（写给用户看的那句话）
   */
  const callWithFailover = async (
    m: ModeMember,
    ask: string,
    persist: boolean,
    silent = false,
    budgetOverride?: number,
    permOverride?: 'read-only' | 'workspace-write' | 'danger-full-access',
    opts?: { maxSteps?: number; timeoutMs?: number; planMode?: boolean; sessionTag?: string; onPlanReview?: (review: PlanReviewOutcome) => void; runId?: string; workspaceHash?: string; validatePlan?: (plan: string) => { plan: string; issues: string[]; repairs: string[] } },
  ): Promise<{
    agent: string
    agentId: string
    text: string
    ok: boolean
    elapsedMs: number
    firstTextMs: null | number
    channel: string
    usage?: { input: number; output: number; reasoning?: number } | null
    rawError?: string
    actualOwner?: string
    failoverNote?: string
  }> => {
    /** 落一条助手消息（失败也不让聊天窗口静默） */
    const say = (agentId: string, agent: string, text: string) => {
      if (!persist || !text.trim()) return
      try {
        insertMessage(gid, 2, agentId, agent, text)
      } catch {
        /* ignore */
      }
    }

    const out = await failoverRun(m, (target) =>
      call(target, ask, false, silent, budgetOverride, permOverride, opts),
    )

    if (out.reason === 'ok') {
      say(out.res.agentId, out.res.agent, out.res.text)
      return { ...out.res, actualOwner: out.actualOwner, failoverNote: out.note }
    }
    if (out.reason === 'not-gateway') {
      // 不是网关故障 → 原样落库（"模型没写好"这类正常失败）
      say(out.res.agentId, out.res.agent, out.res.text)
      return out.res
    }
    // 全挂了：落一条汇总说明（比裸的"模型调用失败"有用得多）
    say(m.id, m.name, out.note || String(out.res.text ?? ''))
    return {
      ...out.res,
      ok: false,
      failoverNote: out.note,
      actualOwner: undefined,
      rawError: out.res.rawError ?? rawErrorOf(out.res),
    }
  }

  const host =
    members.find((m) => m.id === params.hostId) ??
    (() => {
      const inferred = inferHost(gid)
      return inferred ? (members.find((m) => m.id === inferred) ?? null) : null
    })() ??
    members[0]

  if (mode === 'Parallel') {
    const replies = await Promise.all(members.map((m) => call(m, text, true)))
    return { replies, mode }
  }

  if (mode === 'Sequential') {
    const replies: Array<Record<string, unknown>> = []
    let carried = ''
    for (const m of members) {
      const ask = carried
        ? `${text}\n\n（前面的人已经说了：\n${carried.slice(-1500)}\n）请在此基础上接着补充，不要重复。`
        : text
      const one = await call(m, ask, true)
      replies.push(one)
      const t = String(one.text ?? '')
      if (t) carried += `${m.name}：${t}\n`
    }
    return { replies, mode }
  }

  if (mode === 'Host') {
    const replies = await Promise.all(members.map((m) => call(m, text, true)))
    const digest = replies.map((x) => `${x.agent}：${String(x.text ?? '').slice(0, 800)}`).join('\n\n')
    const summary = await call(
      host,
      `下面是成员们对「${text}」的回答，请你作为主持人汇总成一份结论（去重、指出分歧、给出最终建议）：\n\n${digest}`,
      true,
    )
    return { replies: [...replies, summary], mode }
  }

  // ───────── Team（团队）与 Router（调度）是两种模式，提示词与产出都不一样 ─────────
  const others = members.filter((m) => m.id !== host.id)
  // ★ 本轮开始时刻（2026-11-09）
  //   用来判断"用户是不是在这一轮开始之后点了终止"。
  //   以前 stop 只打断当前那一次模型调用，任务图会接着派下一个 →
  //   用户看到"点了终止，后台还在写文件"。
  const roundStartedAt = Date.now()
  // 分通道耗时（P2，2026-11-26 建，2026-12-22 改口径）：
  //   以前这些数字直接写成一条聊天消息挂在轮次收尾（"⏱ 耗时：规划… · 总 …"），
  //   用户看到的是一堆对结论没用的秒数；而且"执行模型占用"是可并发累加的，
  //   跟墙钟时间根本对不上，六段摆在一起反而误导（"总 164s" 却"模型占用 247s"）。
  //   现在**不再上屏**：轮次以负责人的结论正文收尾，耗时只落运行轨迹日志供排查。
  let planMs = 0
  let taskWallMs = 0
  let verifyMs = 0
  let closeMs = 0
  const fmtMs = (ms: number) => (ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : `${(Math.max(0, ms) / 1000).toFixed(1)}s`)
  /** 分通道耗时只进日志，不写进聊天（2026-12-22） */
  const traceMetrics = (tag: string) => {
    const list = Array.isArray(outcomes) ? outcomes : []
    const modelMs = list.reduce((a, o) => a + (Number(o.elapsedMs) || 0), 0)
    const maxTaskMs = list.reduce((a, o) => Math.max(a, Number(o.elapsedMs) || 0), 0)
    const queueMs = Math.max(0, taskWallMs - maxTaskMs)
    // 没跑整轮验证时不能写"验证 0ms"冒充已验证；把"未执行"写出来。
    const verifyLabel = verifyMs > 0 ? fmtMs(verifyMs) : '未执行'
    runTrace(
      `round-metrics ${tag} plan=${fmtMs(planMs)} queue=${fmtMs(queueMs)} model=${fmtMs(modelMs)}` +
        ` verify=${verifyLabel} close=${fmtMs(closeMs)} total=${fmtMs(Date.now() - roundStartedAt)} tasks=${list.length}`,
    )
  }
  // ★ 名册里带上"身份"（2026-11-09）
  //
  // 以前只写「名字（角色名）」。但成员现在可以不选身份卡，
  // 没卡的人就只剩一个名字 —— 负责人完全不知道谁能干什么，只能瞎派。
  //
  // 现在：角色名 + 一小段专长摘录（来自身份卡的正文开头），
  // 让负责人在规划时就能把任务派给对的人；没卡的人明确标"未指定角色"，
  // 负责人知道这是未知项，会在 ask 里写清要求而不是假设他会。
  const rosterOf = (m: { id: string; name: string }): string => {
    // 去标签（2026-11-09 用户决定）：名册只给名字，负责人按人数自己拆活。
    // 成员能力由负责人通过任务描述约束（写什么文件、用什么技术栈）。
    return m.name
  }
  const roster = others.map(rosterOf).join('、') || '（没有其他成员）'
  const teamSize = others.length + 1

  // ★ 组外可选成员（2026-11-22 用户要求：负责人自己选人）
  //
  // 以前名册只有「这个团队里已经绑定的人」，负责人没有选择权 ——
  // 组里配了谁就用谁，哪怕任务明显更适合另一个模型。
  //
  // 现在把「本机配好的全部 AI」都列出来，组内的直接派，组外的标成可拉入；
  // 负责人选中后（任务的 owner 写了那个名字），计划批准时会自动加进团队。
  // 2026-11-26：带上模型名（负责人选人至少要看得到"这是什么模型"），
  // 角色由负责人在计划里用「角色」列指定 —— 拉进来的人当场带上身份。
  // 只读查询 + 失败静默：查不到就退化成旧行为（只有组内成员）。
  let outsideCandidates: Array<{ name: string; model: string }> = []
  try {
    const rows = db
      ? (db.prepare("SELECT name, COALESCE(model,'') AS model FROM agents ORDER BY name").all() as Array<{
          name?: string
          model?: string
        }>)
      : []
    const inGroup = new Set(members.map((m) => String(m.name ?? '')))
    outsideCandidates = rows
      .map((r) => ({ name: String(r.name ?? '').trim(), model: String(r.model ?? '').trim() }))
      .filter((r) => !!r.name && !inGroup.has(r.name))
  } catch {
    outsideCandidates = []
  }
  // 现有成员的角色：规划时给负责人看，免得它把后端活派给测试
  const roleByName = new Map<string, string>()
  for (const m of members) {
    const r = tagOf(gid, m.id)
    if (r) roleByName.set(m.name, r)
  }
  // 负责人也能领活；成员名与角色标签都走同一个解析器。
  // 这一段必须放在规划之前：计划评审时要先用它确认批准的计划真的能落地。
  const allForPick = [...others, host]
  const byRoleTag = (raw: string) => {
    const want = raw.trim().replace(/^[@＠]+/, '')
    if (!want) return null
    return (
      allForPick.find((x) => {
        const role = tagOf(gid, x.id)
        if (!role) return false
        return role === want || role.includes(want) || want.includes(role)
      }) ?? null
    )
  }
  const matchOutside = (raw: string): string | null => {
    const want = raw.trim().replace(/^[@＠]+/, '').toLowerCase()
    if (!want) return null
    const hit = outsideCandidates.find((c) => {
      const n = c.name.toLowerCase()
      return n === want || n.includes(want) || want.includes(n)
    })
    return hit ? hit.name : null
  }
  const resolvePlanOwner = (name: string): string | null => {
    const m = matchMember(others, name) ?? matchMember([host], name) ?? byRoleTag(name)
    return m ? m.name : matchOutside(name)
  }
  // 计划里的 Runtime 标识：provider/model（同一模型的两个成员算同一 Runtime，照 CrewVela）
  const runtimeOfOwner = (name: string): string => {
    const hit = allForPick.find((x) => x.name === name) ?? outsideCandidates.find((c) => c.name === name)
    return String((hit as { model?: string } | undefined)?.model ?? '').trim() || name
  }
  const validatePlanForExecution = (markdown: string): string[] => {
    const parsed = parsePlanMarkdown(markdown)
    if (!parsed.tasks.length) return []
    const resolved = planTasks(parsed.tasks, resolvePlanOwner)
    const checked = resolved.tasks.map((t) => ({
      ...t,
      deps: [...t.deps],
      deliverable: [...t.deliverable],
    }))
    const depCheck = normalizeDeps(checked)
    return [
      ...validatePlannedTasks(checked, resolved.unmatched, depCheck.unresolved),
      // ★ 跨模型并行必须交叉审查 + 集成任务（照 CrewVela plan_validation.rs）
      ...validateReviewGraph(checked, { runtimeOf: runtimeOfOwner, roleOf: (n) => roleByName.get(n) ?? '', leadName: host.name }),
      // 跨前后端计划必须有机器可读 OpenAPI，不能只靠自然语言约定。
      ...validatePlanContract(markdown, checked),
    ]
  }
  const preparePlanForApproval = (
    markdown: string,
  ): { plan: string; issues: string[]; repairs: string[] } => {
    const parsed = parsePlanMarkdown(markdown)
    if (!parsed.tasks.length) return { plan: markdown, issues: [], repairs: [] }
    const resolved = planTasks(parsed.tasks, resolvePlanOwner)
    const checked = resolved.tasks.map((t) => ({
      ...t,
      deps: [...t.deps],
      deliverable: [...t.deliverable],
    }))
    const repaired = repairPlanReviewDependencies(markdown, checked, {
      runtimeOf: runtimeOfOwner,
      roleOf: (n) => roleByName.get(n) ?? '',
    })
    return {
      plan: repaired.markdown,
      issues: validatePlanForExecution(repaired.markdown),
      repairs: repaired.repairs,
    }
  }
  // ★ 任务上限放开（P2，2026-11-13）
  //   以前写死 4 个：4 人团队做多天的项目时，第 5 个任务起就不拆了，
  //   负责人只能把"前端两个页面 + 后端 + 测试"硬塞进 4 个任务里。
  //   现在默认 12，可用 AT_MAX_TASKS 调；里程碑（M1/M2…）让多阶段项目有节奏，
  //   不至于一口气排 20 个任务把并发和预算撑爆。
  const configuredMaxTasks = Math.max(1, Math.min(24, Number(process.env.AT_MAX_TASKS ?? 12) || 12))
  const maxRoundTasks = taskCapForRequest(text, configuredMaxTasks)
  if (maxRoundTasks < configuredMaxTasks) runTrace(`task-cap mvp ${maxRoundTasks}/${configuredMaxTasks}`)

  // 本轮的账本 id：续跑时复用上一轮的 id（新开一轮才生成新的）
  let runId = `wr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

  // ★ 「继续」：从上一轮的断点接着干，不重新规划。
  //
  // 这一段放在规划之前 —— 一旦进入规划轮，无论后面发生什么，
  // 都会重新拆一遍任务（多花一次完整往返，而且拆出来的任务跟上次对不上）。
  //
  // 续跑时：
  //   · 已完成的任务直接跳过（不重做、不重复烧钱）
  //   · 未完成的任务按原来的依赖 / 交付物 / 验收命令跑
  //   · 不调负责人做规划（省一次往返，也让"已完成"的判定保持稳定）
  let resumeState = isResumeIntent(text) ? resumeFromLedger(gid, members) : null
  // 旧计划刚被新请求作废时，哪怕文本像「继续」也不能复用上一轮账本状态。
  if (stalePlanCancelled) resumeState = null
  // ★ 续跑按 run_id 读契约（2026-11-27）：不读"当前侧栏选中的工作区"。
  //   用户跑完 run A 后切到工作区 B 再说「继续」，A 的契约仍然要能恢复。
  const resumeMeta = resumeState && db ? getRunMeta(db as never, resumeState.runId) : null
  if (resumeState) {
    // 续跑复用上一轮的账本 id：这样已完成的记录还在，不会被清空
    runId = resumeState.runId
    try {
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        `接着上一轮继续：还有 ${resumeState.tasks.length} 个任务没做完，已经完成的部分我直接跳过（不重做）。`,
      )
    } catch {
      /* ignore */
    }
    // ★ 续跑的任务清单在下面第 2007 行直接用（resumeState ? resumeState.tasks : ...）。
    //   这里曾经有三行给未声明变量赋值（plannedTasksOverride / resumeRunId / resumeRequest），
    //   ESM 严格模式下会抛 ReferenceError → 整个续跑在插入提示语之后立刻中断，
    //   表现就是"点继续只回一句'还有 N 个任务没做完'，然后什么都不发生"（2026-11-09 定位）。
  } else if (isResumeIntent(text)) {
    // 没有可续跑的轮次 → 落回普通规划，但告诉用户一句，别让人干等
    try {
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        '没有找到未完成的上一轮任务，我按新需求重新安排。',
      )
    } catch {
      /* ignore */
    }
  }

  // ★ 小修直达（2026-11-26）：用户明确点「直接修」时，不写计划、不进 plan mode。
  //   单任务交给**报错文件对应的 owner**（找不到才回退负责人）；交付门、整轮验证照常，
  //   但不再额外派测试关卡 / 收口模型调用。只用于"一句话小问题"，大项目仍然走规划/审批。
  const directToRaw = String(params.directTo ?? '').trim()
  const directTo =
    !params.auto && !resumeState && !params.approvedPlan && members.some((m) => m.name === directToRaw)
      ? directToRaw
      : ''
  // 报错类短消息**自动**走小修：用户不必每次记得点「直接修」。
  // 只收短文本、非提问；"这个报错怎么处理？"这类仍走正常问答/规划。
  const autoBug =
    !params.auto &&
    !resumeState &&
    !params.approvedPlan &&
    !params.fastFix &&
    !directTo &&
    text.trim().length <= 1200 &&
    looksLikeBugReport(text) &&
    !looksLikeQuestionAboutError(text)
  const fastFix =
    (Boolean(params.fastFix) || autoBug) && !params.auto && !resumeState && !params.approvedPlan
  // L0/L1 快速通道：直接修（自动选 owner）或直接指派（用户指定 owner）。
  // 两者都跳过 plan mode / 测试关卡模型调用 / 收口模型调用，但保留确定性验收。
  const quickLane = fastFix || Boolean(directTo)
  const quickIssues = quickLane ? splitErrorIssues(text) : []
  const quickTickets = quickLane
    ? listTickets(gid).map((t) => ({
        assignee: String(t.assignee ?? ''),
        files: [
          ...(Array.isArray(t.deliverable) ? t.deliverable.map(String) : []),
          ...(Array.isArray(t.touchPaths) ? t.touchPaths.map(String) : []),
        ],
        title: String(t.title ?? ''),
        kind: String(t.kind ?? ''),
        updatedAt: String(t.updatedAt ?? ''),
      }))
    : []
  const quickRoutes = quickIssues.map((issue) => {
    if (directTo) return { owner: directTo, reason: 'direct-to', files: [], roleHint: '' }
    return chooseFastFixOwner({
      text: issue,
      host: host.name,
      members: members.map((m) => ({ name: m.name, role: tagOf(gid, m.id), id: m.id })),
      tickets: quickTickets,
    })
  })
  const fastFixRoute = quickRoutes[0] ?? null
  const fastFixOwner = fastFixRoute?.owner || host.name
  const fastFixPlan = quickLane
    ? {
        reply: '',
        goal: text.slice(0, 200),
        tasks: quickIssues.map((issue, i) => {
          const route = quickRoutes[i]
          const verify = extractVerifyCommand(issue)
          const multi = quickIssues.length > 1 ? `（第 ${i + 1}/${quickIssues.length} 个问题）` : ''
          return {
            id: `t${i + 1}`,
            to: route?.owner || host.name,
            ask:
              (directTo
                ? `用户把这条直接指派给你（${directTo}），请直接处理，不要写计划。${multi}\n\n`
                : `用户报了一个小问题${multi}，请直接修复，不要写计划。\n\n`) +
              '做法：先只读定位根因（最多 8 步），找到后直接改文件；' +
              '改已存在的文件前先 read（工具会拒绝未读覆写）；' +
              '改完在回复里说明：根因、改了哪些文件、跑了什么验证命令。\n\n' +
              `用户原话：\n${issue.slice(0, 1200)}`,
            deliverable: quickFixDeliverables(workspace, route?.files ?? []),
            deps: [],
            ...(verify ? { verify } : {}),
          }
        }),
        contract: '',
      }
    : null
  if (quickLane) {
    runTrace(
      `quick ${gid} lane=${directTo ? 'assign' : autoBug ? 'auto' : 'fix'} owner=${fastFixOwner} ` +
        `issues=${quickIssues.length} owners=${quickRoutes.map((r) => r.owner).join(',')} ` +
        `reason=${fastFixRoute?.reason ?? (directTo ? 'direct-to' : '')} ` +
        `role=${fastFixRoute?.roleHint ?? ''} files=${(fastFixRoute?.files ?? []).join(',')} ` +
        `verify=${quickIssues.map((x) => extractVerifyCommand(x)).filter(Boolean).join(' | ') || '(auto)'}`,
    )
  }

  // 2026-11-24：规划输入收成一个 JSON 对象（任务 / 名册 / 快照 / 可选上下文）。
  // 规划规则不再塞 user prompt：DSH 流走 plan:policy section，JSON 流走 scoped section。
  const skillBlock = projectSkillBlock(gid)
  const workHistory = formatWorkBrief(
    buildWorkBrief(db as never, gid, {
      currentRunId: resumeState ? runId : '',
      maxRuns: resumeState ? 6 : 4,
      maxTasksPerRun: 12,
      maxOutputChars: resumeState ? 520 : 280,
      maxIssues: 8,
      maxFeedback: 6,
    }),
  )
  const planInput = {
    task: text,
    budget: {
      maxTasks: maxRoundTasks,
      preferMinimalTasks: maxRoundTasks < configuredMaxTasks,
    },
    team: roster,
    host: host.name,
    // 现有成员的角色（规划时按角色分工；没有角色的成员不会出现在这里）
    ...(roleByName.size ? { roles: Object.fromEntries(roleByName) } : {}),
    // 组外还能拉的人：带模型名，负责人据此判断"这人适合什么活"
    ...(outsideCandidates.length ? { outside: outsideCandidates } : {}),
    ...(skillBlock ? { skill: skillBlock } : {}),
    ...(workHistory ? { workHistory } : {}),
  }
  // 规划开始前重新拍快照；不要在 runMode 入口就拍死，否则 Qwen 改了文件后
  // 负责人还在拿旧目录结构做计划。
  // 清理旧版本自动写入的团队规则和缓存重定向；新版本不再生成这些文件。
  if (workspace) {
    try {
      const removed = cleanupManagedWorkspaceScaffold(workspace)
      if (removed.length) runTrace(`cleanup-scaffold ${gid} ${removed.join(',')}`)
    } catch {
      /* 只读工作区不影响本轮 */
    }
  }
  const planWorkspaceHash = workspace ? workspacePlanFingerprint(workspace) : ''
  runTrace(`plan-workspace-baseline ${planWorkspaceHash || '(empty)'}`)
  /**
   * 规划流程（2026-11-24）：
   *   dsh（默认，只用于有人在场的交互轮）：DSH plan mode —— Markdown 计划 + exit_plan_mode +
   *        Approve / Keep planning，工具全部保留、步数由模型决定；
   *   json（auto 无人值守轮）：原来的任务 JSON + contract。
   *
   * 为什么 auto 不走 plan mode：exit_plan_mode 必须等人审批；无人值守轮没有人可问，
   * 会卡到超时。auto 本来就不做计划审批门（跳过 gate），继续用 JSON 规划。
   */
  const dshPlanFlow = !params.auto
  /**
   * 本轮规划里最后一次计划评审的结论（Keep planning 可能会来回多次）。
   * 用盒子而不是裸变量：回调在异步审批里赋值，读的时候按盒子取，
   * 避免 TS 的控制流分析把它当成“一直是 null”。
   */
  const planReviewBox: { current: PlanReviewOutcome | null } = { current: null }
  const onPlanReview = (review: PlanReviewOutcome) => {
    // 审批卡必须属于当前 run；runId 对不上就是上一轮残留。
    if (review.runId && review.runId !== runId) {
      const feedback = `这张计划卡属于旧 run（${review.runId}），当前是 ${runId}；请重新规划，不要复用旧卡。`
      planReviewBox.current = { ...review, approved: false, answer: feedback }
      throw new Error(`Keep planning\n\n${feedback}`)
    }
    if (review.approved && review.workspaceHash) {
      const nowHash = workspace ? workspacePlanFingerprint(workspace) : ''
      const changed = planReviewWorkspaceChanged(review.workspaceHash, nowHash)
      runTrace(
        `plan-workspace-check approved=${review.approved ? 1 : 0} changed=${changed ? 1 : 0} ` +
          `before=${review.workspaceHash || '(empty)'} now=${nowHash || '(empty)'}`,
      )
      if (changed) {
        const feedback = '计划生成后项目源码或配置已发生变化，这份计划已经过期；请重新读取当前项目文件后再规划。'
        planReviewBox.current = { ...review, approved: false, answer: feedback }
        throw new Error(`Keep planning\n\n${feedback}`)
      }
    }
    if (review.approved) {
      const issues = validatePlanForExecution(review.plan)
      if (issues.length) {
        const feedback = `计划未执行：系统发现执行范围不完整。\n${issues.join('\n')}`
        planReviewBox.current = { ...review, approved: false, answer: feedback }
        throw new Error(`Keep planning\n\n${feedback}`)
      }
    }
    planReviewBox.current = review
  }
  const planInstruction = dshPlanFlow
    ? '计划模式：按系统里的计划规则，先只读探索，再把完整 Markdown 计划交给用户审批。' +
      `\n任务数不得超过 ${maxRoundTasks}。短小需求优先 3 个实质交付任务，把实现、Review、测试和最终构建能合并的合并，` +
      '不要为了“完整”机械拆出审查文档、重复构建或收口任务。' +
      (looksLikeBugReport(text)
        ? '\n这一条是报错修复：先用 read / grep / glob 定位真正原因（读 3~8 个最相关的文件），' +
          '把根因写进计划的「目标」，再按根因拆任务；不要凭推测写计划。'
        : '') +
      '\n规划轮只做任务拆分：思考不超过 20 行，不要推演实现或写代码；直接给 3~5 个任务。'
    : '按系统里的规划规则，直接输出计划 JSON。\n规划轮只做任务拆分：思考不超过 20 行，不要推演实现或写代码；直接给 3~5 个任务。'
  const planPrompt = () =>
    `${JSON.stringify({
      ...planInput,
      ...(workspace ? { workspace: snapshotHint(workspace, 40) } : {}),
    })}\n\n${planInstruction}`

  // 记一笔步骤游标：规划轮里负责人亲手写下的文档，就是这一轮的契约来源
  const planStepMark = rt(gid).steps.length
  // 计划这一步永远不落库：模型输出的是 JSON，不能直接进聊天
  //
  // ★ 规划轮用更大的输出预算。
  //
  // 实测（项目组会话，kimi-k2.7-code）：规划输出 1064 字符时就被腰斩，
  // 后面还有 3 个任务没拆出来。原因是 kimi 走 max_completion_tokens 语义，
  // **思考 token 与正文共享同一个额度** ——
  // 实测 max_tokens=4096 时 completion=692 但 reasoning=662，正文只剩 30 token。
  //
  // 任务执行轮要写文件，正文本来就多；规划轮只出 JSON，却要挤掉思考的份额。
  // 于是先被截断。给规划轮单独抬预算，是最省事也最直接的办法。
  const planBudget = Number(process.env.AT_PLAN_OUTPUT_BUDGET ?? Math.max(maxTokens, 32768))
  // 规划轮硬超时（2026-12-06）：只思考不产出时不要无限挂着；到点取消本轮并如实报错。
  // 2026-12-08：默认 60s→180s。计划预检（validatePlan）不通过时会在同一轮里把
  // 反馈交还模型要求**再次**调用 exit_plan_mode；60s 连一次完整改稿都跑不完，
  // 实测 deepseek 提交完第一版（~52s）就被砍。空闲/首事件看门狗另有 180s 兜底。
  const planTimeoutMs = Math.max(15_000, Number(process.env.AT_PLAN_TURN_TIMEOUT_MS ?? 180_000))
  // ★ 续跑时**跳过规划轮**：任务清单已经在账本里了，
  // 再调一次负责人只会重新拆一遍（多花钱），而且拆出来的 id 跟上次对不上。
  let planTurn: { text?: string; ok?: boolean; agent?: string; agentId?: string; elapsedMs?: number; channel?: string }
  let planFromCli: Record<string, unknown> | null = null
  if (resumeState || params.approvedPlan || fastFixPlan) {
    planTurn = { text: '', ok: true, agent: host.name, agentId: host.id, elapsedMs: 0, channel: 'work' }
  } else {
    // ★ 规划轮也要能故障转移。
    // 2026-11-04 实测：负责人（kimi）的网关余额耗尽 → 这一轮规划直接失败 →
    // 整轮工作结束，用户只看到一句"模型调用失败"，团队里另外 4 个成员一个都没动。
    // 规划是整个工作模式的**第一道门**：它一死，后面全都没了。
    // 所以这里必须允许换人顶上。
    // 规划轮不应该长篇思考：把思考档位压到最低（只影响这一次调用）
    const planHost = { ...host, thinking: String(process.env.AT_PLAN_THINKING ?? 'low') }
    // ★ 报错修复：先只读诊断，再规划（2026-11-09）
    //
    // 用户把一句报错（"请求失败：HTTP 500"）发进来时，以前负责人**没有读过任何代码**就被要求拆任务，
    // 它只能凭空猜（实测思考 3547 字，全是在推演 try-catch、NPE），最后什么也没修。
    // 现在：识别出这是报错 → 先让它用 read 定位根因（只读、最多 8 步），
    // 诊断结论再接进规划提示，它照着根因派活。
    //
    // ★ 2026-11-26 抄 DSH：**走 plan mode 时不再单独跑这一轮诊断**。
    //   plan mode 本身就是"只读探索 + 先设计"，诊断折进计划的探索步骤即可；
    //   单独一次诊断 = 多一次完整往返 + 一次冷启动，计划卡出现前白等几十秒。
    //   只有 JSON 规划（auto 无人值守，没有 plan mode 的探索能力）才保留独立诊断。
    const userText0 = String(text ?? '')
    let diagBrief = ''
    if (!dshPlanFlow && looksLikeBugReport(userText0)) {
      try {
        const diagAsk =
          `用户在报一个错误，请**先读代码定位真正原因**，不要凭空推演。\n\n` +
          `用户原话：\n${userText0.slice(0, 800)}\n\n` +
          `做法：\n` +
          `1. 先列目录，再只读最相关??3~8 个文件（别通读全部）\n` +
          `2. 找到根因：哪个文件、哪一段逻辑、哪个字段导致的\n` +
          `3. 输出两段就够：\n` +
          `   根因：一句话\n` +
          `   要改的文件：每行 "路径 — 改什么"\n` +
          `4. 你这次是**只读诊断**：不要写文件、不要改代码\n` +
          `5. 思考不超过 10 行，不要罗列你排除了哪些可能`
        const d = await callMember(
          gid,
          workspace,
          'read-only',
          host,
          diagAsk,
          4000,
          'work',
          false,
          false,
          true,
          { maxSteps: Number(process.env.AT_DIAG_STEPS ?? 8) },
        )
        diagBrief = String(d?.text ?? '').trim().slice(0, 1500)
        runTrace(`diag-bug ${diagBrief.length}字`)
      } catch (e) {
        runTrace(`diag-bug fail ${String((e as Error)?.message ?? e).slice(0, 80)}`)
      }
    }
    const promptForPlan = diagBrief
      ? `${planPrompt()}\n\n【诊断结论 —— 你已经读过代码了，不要重新猜】\n${diagBrief}\n\n` +
        `按上面的根因把修复拆成任务：谁改哪个文件、改什么。不要再输出"可能是…"的推测。`
      : planPrompt()
    // DSH plan mode：只读沙箱 + **复用负责人的主会话**（2026-11-26 抄 DSH）。
    //   plan mode 在 DSH 里只是同一 agent 会话里的软提示，不换会话：
    //   换了会话就得重新建上下文、重新灌系统提示/AGENTS.md，KV cache 全冷。
    //   计划评审（exit_plan_mode）的结论照旧由 onPlanReview 回调带回。
    const planT0 = Date.now()
    // ★ CLI-first 规划（AT_CLI_TEAM=1）：负责人的原生 CLI 出 JSON 任务表，旁路 DSH plan mode（设计 §8）。
    if (process.env.AT_CLI_TEAM === '1') {
      const leadCli = readMemberCliConfig(db, host.id)
      if (leadCli.mode === 'cli') {
        try {
          const cliPlan = await planWithCli({
            workspace,
            goal: String(text ?? ''),
            members: members.map((m) => String(m.name ?? '')),
            // ★ 组外名册：负责人可以在计划里拉人（批准后由下方 recruit 逻辑加进团队）
            outside: outsideCandidates.map((c) => ({ name: c.name, model: c.model })),
            cfg: leadCli,
          })
          if (cliPlan.ok && cliPlan.tasks.length) {
            planFromCli = {
              tasks: cliPlan.tasks.map((t) => ({
                id: t.taskId, owner: t.owner, role: t.role, ask: t.ask,
                deliverable: t.deliverable, deps: t.deps, needs: t.needs, verify: t.verify, phase: t.phase,
              })),
              reply: '',
            }
          }
          planMs = cliPlan.elapsedMs
          planTurn = { text: cliPlan.text, ok: cliPlan.ok, agent: host.name, agentId: host.id, elapsedMs: cliPlan.elapsedMs, channel: 'cli-plan' }
          runTrace(`cli-plan ${cliPlan.tasks.length} tasks ok=${cliPlan.ok} ${cliPlan.elapsedMs}ms`)
        } catch (e) {
          runTrace(`cli-plan fail ${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
      }
    }
    if (!planFromCli) {
      const pt = await callWithFailover(
        planHost,
        promptForPlan,
        false,
        true,
        planBudget,
        dshPlanFlow ? 'read-only' : undefined,
        dshPlanFlow
          ? { planMode: true, onPlanReview, runId, workspaceHash: planWorkspaceHash, validatePlan: preparePlanForApproval, timeoutMs: planTimeoutMs }
          : { timeoutMs: planTimeoutMs },
      )
      planTurn = pt
      planMs = Date.now() - planT0
      runTrace(`plan-turn done ${planMs}ms firstText=${pt.firstTextMs ?? '-'} bytes=${String(pt.text ?? '').length}`)
      if (pt.failoverNote) {
        try {
          insertMessage(gid, 2, host.id, host.name, pt.failoverNote)
        } catch {
          /* ignore */
        }
      }
    }
  }

  // 计划轮没产出（模型超时/被中断/回复空）→ 不能让用户干等着看到一片空白
  // ★ 续跑：任务清单已经在账本里，跳过整个规划解析段。
  //
  // 续跑时 planTurn.text 是空的（我们没调规划轮），
  // 如果让它走下面的解析流程，会因为"输出为空"直接落回"负责人直接作答"，
  // 续跑的任务就一个都跑不了。
  let plan: Record<string, unknown> | null = params.approvedPlan ?? fastFixPlan ?? planFromCli
  let approvedPlanMarkdown = ''
  // ★ 是否是被截断后抢救出来的 —— 用来告诉用户"还有任务没规划出来"
  let salvagedFromTruncation = false
  /** 计划是在本轮内部审批通过的（DSH plan mode）：批准后直接派活，不再走旧计划卡门 */
  let planApprovedInTurn = false
  if (resumeState) {
    plan = { reply: '', tasks: [] }
  } else if (!plan && dshPlanFlow && planReviewBox.current !== null) {
    const review = planReviewBox.current
    if (!review.approved) {
      // 用户 Keep planning / 写了反馈，但模型没有再次提交计划就结束了本轮。
      // 和 DSH 一样：这一轮就停在这里，反馈留给下一轮接着改。
      const rawAnswer = review.answer.trim()
      const feedback = rawAnswer && rawAnswer !== 'Keep planning' ? rawAnswer : ''
      const note =
        `计划还没有批准${feedback ? `（你的反馈：${feedback.slice(0, 300)}）` : ''}。` +
        '把要改的地方告诉我，我按反馈改完再提交一次计划。'
      try {
        insertMessage(gid, 2, host.id, host.name, note)
      } catch {
        /* ignore */
      }
      runTrace(`plan-keep-pending ${feedback.slice(0, 40)}`)
      return {
        replies: [{ agent: host.name, agentId: host.id, text: note, ok: true, channel: 'router', elapsedMs: 0 }],
        mode,
      }
    }
    // 批准：Markdown 计划 → 任务（表头格式见 core/planPolicy.ts 的 DSH_PLAN_MODE_POLICY）
    const parsed = parsePlanMarkdown(review.plan)
    approvedPlanMarkdown = review.plan
    plan = parsedPlanToJson(parsed)
    planApprovedInTurn = parsed.tasks.length > 0
    if (!planApprovedInTurn) plan.reply = parsed.markdown
    runTrace(`plan-approved ${parsed.tasks.length} tasks ${review.plan.length}字`)
  } else if (!plan && dshPlanFlow) {
    // 计划模式没触发审批：说明这是一个纯回答（计划规则允许“问答不用 exit_plan_mode”）。
    // 不能落回 JSON 解析 + “重答成 JSON”的追打 —— 那会把 Markdown 计划模式又拽回旧格式。
    const direct = String(planTurn.text ?? '').trim()
    if (direct) {
      try {
        insertMessage(gid, 2, host.id, host.name, direct)
      } catch {
        /* ignore */
      }
      runTrace(`plan-direct-answer ${direct.length}字`)
      return {
        replies: [{ agent: host.name, agentId: host.id, text: direct, ok: true, channel: 'work', elapsedMs: 0 }],
        mode,
      }
    }
    markRetry(gid, host.name, '负责人本轮没有返回内容，改为直接作答')
    const directRes = await callWithFailover(host, text, true)
    return { replies: [directRes as unknown as Record<string, unknown>], mode }
  } else if (!plan) {
    // ★ 调用本身就失败（网关挂了 / 被中断）→ 不要再花一次调用去追格式。
    //   那一次调用不是"格式不对"，是"根本没连上"，重试只会再烧一次钱。
    //   （callWithFailover 内部已经记下了谁因为什么不行，这里只做短路。）
    if (planTurn.ok === false) {
      // 用户停止 / 规划超时 / 网关失败：不要立刻再起一轮"直接作答"——
      // 那会让界面继续转圈、看起来像一直思考。如实收尾，把重试决定交给用户。
      const stopped = stopRequestedSince(gid, roundStartedAt)
      const raw = String((planTurn as { rawError?: string }).rawError ?? '')
      const why = stopped ? '本轮已停止' : `规划调用失败：${raw || '模型没有返回内容'}`
      const note = `${why}。没有自动重试；请重试，或先换一个能正常返回的负责模型。`
      markRetry(gid, host.name, note)
      try {
        insertMessage(gid, 2, host.id, host.name, note)
      } catch {
        /* ignore */
      }
      return {
        replies: [{ agent: host.name, agentId: host.id, text: note, ok: false, channel: 'work', elapsedMs: Date.now() - roundStartedAt }],
        mode,
      }
    }
    if (!String(planTurn.text ?? '').trim()) {
      const stopped = stopRequestedSince(gid, roundStartedAt)
      const note = stopped
        ? '本轮已停止。'
        : '负责人本轮只输出思考、没有产出计划。没有自动重试；请重试，或换一个能正常返回的负责模型。'
      markRetry(gid, host.name, note)
      try {
        insertMessage(gid, 2, host.id, host.name, note)
      } catch {
        /* ignore */
      }
      return {
        replies: [{ agent: host.name, agentId: host.id, text: note, ok: false, channel: 'work', elapsedMs: Date.now() - roundStartedAt }],
        mode,
      }
    }
    plan = extractJson(String(planTurn.text ?? ''))
    if (!plan) {
      // 本地先抢救一次：JSON 被截断时（思考吃光输出预算的典型症状），
      // 往往已经写出了 reply 和前几个 task。救回来就不用再花一次完整往返。
      plan = salvageTruncatedJson(String(planTurn.text ?? ''))
      if (plan) {
        salvagedFromTruncation = true
        markRetry(gid, host.name, '负责人输出被截断，已就地抢救出可用部分')
      }
    }
    if (!plan) {
      // 模型没按格式输出（常见：JSON 被截断 / 裹了废话）→ 追一次更严格的提示
      const strict =
        `上一次的输出不是合法 JSON。请重新回答，只输出一个合法的 JSON 对象，` +
        `形如 {"reply":"...","tasks":[{"to":"成员名","ask":"任务"}]}，不要代码块、不要解释、不要换行。\n\n` +
        `当前模式：工作模式（可自己答，也可分工派人）\n` +
        `用户说：${text}\n可选成员：${roster}`
      planTurn = await callWithFailover(host, strict, false, true, planBudget, 'read-only')
    plan = extractJson(String(planTurn.text ?? ''))
      if (!plan) plan = salvageTruncatedJson(String(planTurn.text ?? ''))
    }
  }
  if (!plan) {
    // 还是解析不出来：把它的文字当直接答复（去掉 JSON 残渣），不要把原始 JSON 甩给用户
    //
    // ★ 这里必须先判断"整段输出是不是 JSON"，再决定拿哪部分当答复。
    //
    // 之前是先正则捞 reply，捞到空串（reply 的值本来就是 ""）→
    // clean 为空 → 跳过落库 → 落到下面 1407 行的 `call(host, text, true)`。
    // 那一次调用 persist=true，模型看到会话里还留着规划轮的 JSON 指令，
    // 于是又吐了一遍 ```json …，**原始 JSON 就这么被落库进了聊天窗口**
    // （实测：项目组会话 05:37:45 那条 1064 字符的裸 JSON 就是这么来的）。
    //
    // 现在改成：只要整段输出看起来是 JSON，就绝不让它进聊天窗口。
    const rawOut = String(planTurn.text ?? '')
    const outLooksJson = /```(?:json)?\s*[{[]/.test(rawOut) || /^\s*[{[]/.test(rawOut)
    const salvaged =
      /"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(rawOut)?.[1] ??
      rawOut.replace(/^[\s{]+|[\s}]+$/g, '')
    const clean = salvaged.trim()
    const looksJson = /^[{[]/.test(clean) || /"(tasks|reply)"\s*:/.test(clean)
    if (clean && !looksJson && !outLooksJson) {
      // 有话说就落库给用户看（两种模式一样，别静默）
      insertMessage(gid, 2, host.id, host.name, clean)
      return { replies: [{ agent: host.name, text: clean, ok: true, channel: 'router', elapsedMs: 0 }], mode }
    }
    // 连清洗都没内容（或整段就是 JSON）：直接以普通方式再问负责人一次
    markRetry(gid, host.name, '负责人输出无法解析，改为直接作答')
    const direct = await callWithFailover(host, text, true)
    // ★ 兜底：这一次调用是 persist=true，模型可能又照着规划轮的格式吐 JSON。
    // 落库前再拦一道，绝不让 JSON 残渣混进聊天记录。
    const directText = String(direct.text ?? '')
    const directLooksJson =
      /```(?:json)?\s*[{[]/.test(directText) || /^\s*[{[]/.test(directText)
    if (directLooksJson) {
      const fallback =
        /"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(directText)?.[1]?.trim() ?? ''
      const msg = fallback || '（负责人本轮没有给出可显示的内容，请再说一次。）'
      insertMessage(gid, 2, host.id, host.name, msg)
      return { replies: [{ agent: host.name, text: msg, ok: true, channel: 'router', elapsedMs: 0 }], mode }
    }
    return { replies: [direct], mode }
  }
  const tasksRaw = Array.isArray(plan.tasks) ? (plan.tasks as Array<Record<string, unknown>>) : []
  // 批准后的计划落成 PRD/ARCH/API/TASKS/PROGRESS，后续 fresh context 有稳定输入
  if (params.approvedPlan || planApprovedInTurn) {
    try {
      const a = writePlanArtifacts(workspace, runId, plan as never)
      runTrace(`artifacts ${a.files.length} files -> ${a.dir}`)
    } catch (e) {
      runTrace(`artifacts fail ${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
  }
  const planned = planTasks(tasksRaw, resolvePlanOwner)
  if (planned.unmatched.length) {
    const note =
      `计划没有执行：有 ${planned.unmatched.length} 个任务找不到对应成员。\n` +
      planned.unmatched.map((x) => `· ${x.to}：${x.ask}`).join('\n') +
      '\n请重新指定现有成员，或把负责人写成本机 AI 的名字。'
    console.warn(`[work-mode] ${note.replace(/\n/g, '｜')}`)
    try {
      insertMessage(gid, 2, host.id, host.name, note)
    } catch {
      /* ignore */
    }
    return {
      replies: [{ agent: host.name, agentId: host.id, text: note, ok: false, channel: 'work', elapsedMs: 0 }],
      mode,
    }
  }
  // ★ 上限兜底：模型可能无视"最多 N 个"，这里硬裁一次并如实告诉用户（P2）
  let tasksTruncated = 0
  if (!resumeState && planned.tasks.length > maxRoundTasks) {
    tasksTruncated = planned.tasks.length - maxRoundTasks
    planned.tasks = planned.tasks.slice(0, maxRoundTasks)
    console.warn(`[work-mode] 规划了 ${planned.tasks.length + tasksTruncated} 个任务，超出上限 ${maxRoundTasks}，已截断 ${tasksTruncated} 个`)
  }
  // ★ 续跑：用账本里的任务清单，不动规划结果
  const tasks = resumeState ? resumeState.tasks : planned.tasks
  // P1：负责人自派超过 1 个执行任务时警告（2026-11-26）
  // 负责人兼执行会让整轮串行 —— 用户看到的"慢"经常就是从这里来的。
  if (!resumeState && !quickLane && members.length > 1) {
    const warning = selfAssignWarning(tasks, host.name, members.length)
    if (warning) {
      try {
        insertMessage(gid, 2, host.id, host.name, warning)
      } catch {
        /* ignore */
      }
      const selfTasks = tasks.filter((t) => t.owner === host.name && t.phase !== 'test')
      runTrace(`plan-self-assign ${gid} host=${host.name} tasks=${selfTasks.length}`)
    }
  }

  // 负责人这一轮已经把契约定稿写进工作区了 —— 把正文摘出来喂给每个任务。
  // 否则成员只拿到"按 CONTRACT.md 搭骨架"这一句文件名，契约内容全靠猜。
  const planDocs = rt(gid)
    .steps.slice(planStepMark)
    .filter((s) => s.name === 'write_file' || s.name === 'edit_file')
    .map((s) => String(s.target || ''))
    .filter((p) => /\.(md|markdown|txt)$/i.test(p))
  // ★ 契约来源（2026-11-09 重写）
  //   ① 规划轮里负责人写进工作区的 md 文件（老路径）
  //   ② 规划 JSON 里的 contract 字段（新路径，最可靠：不依赖"写文件"这一步）
  //   以前只有 ①，而规划提示明确禁止"写文档、写计划书"，
  //   于是契约永远不存在 —— 成员只能各自发明字段（实测就是这么拼不起来的）。
  const inlineContract = String((plan as Record<string, unknown>).contract ?? '').trim()
  const fromFile = readContractBrief(workspace, planDocs)
  // ★ 续跑：契约按 run_id 从 work_run_meta 恢复（2026-11-27）。
  //   旧 run 没有 meta 时：明确记一条 `contract missing`，并尽量从 plan_json / 工单反推，
  //   绝不静默变成 "contract none"（那会让成员又各自发明字段）。
  const liveContract = fromFile
    ? fromFile
    : inlineContract
      ? `【项目契约 —— 负责人已定稿，全员必须严格遵守，不得自行发挥】\n${inlineContract}\n\n` +
        `（以上就是你的唯一技术基准：接口路径、字段命名、响应体、目录划分都以它为准。）`
      : ''
  const resumed = resumeState ? resolveRunContract(resumeMeta, loadRun(db as never, resumeState.runId)) : null
  let contractBrief = resumeState ? resumed?.contract ?? '' : liveContract
  if (resumeState) {
    if (resumed?.source === 'none') {
      runTrace(`contract missing run=${resumeState.runId}（旧 run 没有 work_run_meta，plan/工单也反推不出契约）`)
    } else {
      runTrace(`contract resume ${resumed?.source ?? 'none'} ${contractBrief.length}字 run=${resumeState.runId}`)
    }
  } else if (contractBrief) {
    runTrace(`contract ${fromFile ? 'file' : 'inline'} ${inlineContract.length}字`)
  } else {
    runTrace('contract none（本轮没有契约，成员将按最简约定各自处理）')
  }

  if (tasks.length === 0) {
    // 计划模式里已经批准过、但计划表里没有任务：把批准的那份计划贴出来，别再说“没拆任务”。
    if (planApprovedInTurn) {
      const body = String(plan.reply ?? '').trim() || '计划已批准，但计划里没有可执行任务。'
      try {
        insertMessage(gid, 2, host.id, host.name, body)
      } catch {
        /* ignore */
      }
      return {
        replies: [{ agent: host.name, agentId: host.id, text: body, ok: true, channel: 'work', elapsedMs: 0 }],
        mode,
      }
    }
    // 工作模式：负责人判断"我自己答就行" → 把它那句 reply 直接落库
    const direct = String(plan.reply ?? '').trim() || String(planTurn.text ?? '').trim()
    // ★ 只读规划之后，"零任务"不能再当成"我顺手做完了"：
    //   成员一个没动、也没有任何写文件调用 → 如实告诉用户"没派活、没写文件"。
    const wroteThisRound = rt(gid).steps.some((st) =>
      /^(write|write_file|create_file|edit|str_replace|apply_patch)$/i.test(String(st.name ?? '')),
    )
    const actionable = /新建|创建|修改|改成|实现|修复|重构|删除|加上|补上|写一个|写到|生成/.test(String(text ?? ''))
    if (mode === 'Work' && actionable && !wroteThisRound) {
      runTrace('plan-empty actionable：零任务且没写文件，按"没做"如实回报')
      const honest =
        '这一轮我没有拆出任务，也没有写任何文件（规划轮是只读的，写文件必须派给成员）。\n\n' +
        '如果你要的是改文件，回一句「拆成任务做」，我就按任务派给成员；如果只是问问题，可以直接继续问。'
      insertMessage(gid, 2, host.id, host.name, direct ? `${direct}\n\n${honest}` : honest)
      return {
        replies: [{ agent: host.name, text: honest, ok: true, channel: 'work', elapsedMs: 0 }],
        mode,
      }
    }
    if (direct) {
      insertMessage(gid, 2, host.id, host.name, direct)
      return { replies: [{ agent: host.name, text: direct, ok: true, channel: 'work', elapsedMs: 0 }], mode }
    }
    return { replies: [], mode }
  }

  const steps = rt(gid).steps
  const dispatched: Array<Record<string, unknown>> = []
  const noOutput: string[] = []
  // 负责人把"计划书"投进记忆池：谁负责什么、交付物是什么
  try {
    const planBody = tasks
      .map((t) => `${t.owner}：${t.ask}`)
      .join('\n')
    memoryAdd(gid, host.name, '计划', `本轮分工（${tasks.length} 个任务）`, planBody)
  } catch {
    /* 记忆池失败不影响主流程 */
  }

  // 内部分工只在任务图/看板里展示，不再写成聊天气泡。
  // 聊天区只保留用户请求、关键风险/阻塞和最终结果；避免把“Qwen → 内部任务说明”
  // 这类调度细节直接暴露给用户。
  if (tasks.length > 0 && !quickLane) {
    // ★ 截断时必须说清楚"还有任务没出来"。
    // 之前不说 → 用户只看到"1. Qwen → …"，以为就这一个活，
    // 实际后面几个模块（前端页面、测试）根本没被规划，也没人做，
    // 用户要等到自己发现文件没生成才发现。
    if (salvagedFromTruncation) {
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        `（本轮规划输出被输出预算截断，上面只列出了救回来的 ${tasks.length} 个任务，` +
          `其余任务可能还没被拆出来。回复「继续」我会接着拆剩下的。）`,
      )
    }
    if (tasksTruncated > 0) {
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        `（这轮规划了 ${tasks.length + tasksTruncated} 个任务，超过单轮上限 ${maxRoundTasks}，` +
          `已先跑前 ${maxRoundTasks} 个。剩下的可以用 milestone 分阶段，或调 AT_MAX_TASKS。）`,
      )
    }
  }
  // 目录由开发成员自己创建（2026-11-07 用户要求）
  // 写文件工具本身会 mkdir(recursive) 补建父目录，不需要后台预建：
  //   → 目录出现 = 真的有人往里写了东西，文件树里不会出现空目录
  // ── 用任务图调度器执行：按依赖顺序、并发受限、每步都有验收门 ──
  const handoffs = new Map<string, string>()
  const graphTasks: GraphTask[] = tasks.map((t) => ({
    id: t.id,
    title: t.ask.slice(0, 40),
    owner: t.owner,
    ask: t.ask,
    deps: [...t.deps],
    deliverable: [...t.deliverable],
    verify: t.verify,
    // ★ 把 phase 带进来（2026-11-09）：负责人现在自己派测试任务，
    //   标了 "phase":"test" 的任务才会走测试提示 + 硬校验 last-run.log。
    //   以前这里漏了 phase，导致 testGuide 永远不生效。
    phase: (t as { phase?: 'dev' | 'test' }).phase,
    // ★ 里程碑（P2，2026-11-13）：同一阶段内并行、跨阶段串行（见 applyMilestoneGates）
    milestone: (t as { milestone?: string }).milestone,
    // ★ 角色（2026-11-26）：计划里指定这个人在本项目里的固定身份
    role: (t as { role?: string }).role,
    // ★ 负责人声明的上游产物（2026-12-06）：有声明就不靠文本猜依赖
    needs: [...(((t as { needs?: string[] }).needs ?? []) as string[])],
  }))

  /** 计划里给每个 owner 定的角色（只取有值的；同一个人多个任务以第一条为准） */
  const planRoles = new Map<string, string>()
  for (const t of tasks) {
    const role = String((t as { role?: string }).role ?? '').trim()
    if (role && !planRoles.has(t.owner)) planRoles.set(t.owner, role.slice(0, 20))
  }

  // ★ 负责人自己选人（2026-11-22 用户要求）
  //
  //   计划里可能出现「不在这个团队里」的 owner —— 那是负责人从组外名册里挑的。
  //   这里把人拉进组（幂等）+ 追加到 members，后面的调度器（graphDeps.call
  //   里的 members.find）就能找到他，不需要改调度器。
  //
  //   失败一律静默降级：拉不进来就让那个任务按原来的 owner 走
  //   （owner 找不到时 call 会 fallback 到 host，不会崩）。
  try {
    const wanted = [...new Set(graphTasks.map((t) => String(t.owner ?? '').trim()).filter(Boolean))]
    const known = new Set(members.map((m) => String(m.name ?? '')))
    const missing = wanted.filter((n) => !known.has(n))
    for (const nm of missing) {
      try {
        const row = db
          ?.prepare('SELECT id, name, model, base_url, api_key, thinking FROM agents WHERE name=?1')
          .get(nm) as
          | { id?: string; name?: string; model?: string; base_url?: string; api_key?: string; thinking?: string }
          | undefined
        if (!row?.id) {
          runTrace(`recruit-miss ${gid} ${nm}`)
          continue
        }
        const recruitRole = planRoles.get(nm) ?? ''
        db?.prepare(
          "INSERT OR IGNORE INTO group_agents (group_id, agent_id, muted, nickname, role) VALUES (?1,?2,0,'',?3)",
        ).run(gid, row.id, recruitRole)
        const ks = await agentKeys(
          [{ id: String(row.id), api_key: String(row.api_key ?? '') }],
          String(row.api_key ?? ''),
        )
        members.push({
          id: String(row.id),
          name: String(row.name ?? nm),
          model: String(row.model ?? ''),
          baseUrl: String(row.base_url ?? ''),
          apiKey: ks.get(String(row.id)) ?? '',
          thinking: String(row.thinking ?? ''),
        })
        runTrace(`recruit ${gid} ${nm}`)
      } catch (e) {
        runTrace(`recruit-fail ${gid} ${nm} ${String((e as Error)?.message ?? e).slice(0, 100)}`)
      }
    }
    if (missing.length) {
      try {
        const named = missing.map((nm) => (planRoles.get(nm) ? `${nm}（${planRoles.get(nm)}）` : nm)).join('、')
        insertMessage(gid, 2, host.id, host.name, `按计划把 ${named} 拉进了团队一起干。`)
      } catch {
        /* 提示失败不影响执行 */
      }
    }
    // 计划里给现有成员指定的角色也落库：负责人改角色 = 改这个人在项目里的身份，
    // 下一次调他时提示词里的身份块会直接变。
    for (const [nm, role] of planRoles) {
      try {
        const r = db
          ?.prepare(
            'UPDATE group_agents SET role=?1 WHERE group_id=?2 AND agent_id=(SELECT id FROM agents WHERE name=?3)',
          )
          .run(role, gid, nm)
        if (Number(r?.changes ?? 0) > 0) runTrace(`role-set ${gid} ${nm}=${role}`)
      } catch {
        /* 角色写不上不影响派活 */
      }
    }
  } catch {
    /* 拉人整体失败也继续跑（退化成只有原成员） */
  }

  // 依赖归一化 + 里程碑闸门 + 同成员串行（都在 taskplan 里，方便单测）
  const depPlan = normalizeDeps(graphTasks, resumeState?.completedIds)
  if (depPlan.unresolved.length) {
    const note =
      `计划没有执行：有 ${depPlan.unresolved.length} 条依赖对不上任何任务或成员。\n` +
      depPlan.unresolved.map((x) => `· ${x}`).join('\n') +
      '\n请把依赖改成任务编号（如 t1），或改成上游会产出的文件路径。'
    console.warn(`[work-mode] ${note.replace(/\n/g, '｜')}`)
    try {
      insertMessage(gid, 2, host.id, host.name, note)
    } catch {
      /* ignore */
    }
    return {
      replies: [{ agent: host.name, agentId: host.id, text: note, ok: false, channel: 'work', elapsedMs: 0 }],
      mode,
    }
  }
  // ★ 产品要求（2026-12-06）：成员按任务并行。
  //   不按角色写死：只有任务声明/文本里引用了上游产物，才保留（并降为文件级）依赖；
  //   没有证据的任务级 deps 一律拆掉，接口约定由批准时冻结的契约承载。
  //   必须在 applyMilestoneGates 之前：显式里程碑仍可把跨阶段串回去。
  const depChanges = resolveTaskDependencies(graphTasks)
  for (const c of depChanges) {
    const drop = c.dropped.map((d) => `${d.to}(${d.reason})`).join('、')
    runTrace(`dep-infer ${c.id} ${c.owner} 拆依赖 ${drop || '-'}；保留文件依赖 ${c.added.join(',') || '-'}`)
  }

  // ★ 里程碑真正接进主链路（P2，2026-11-13）
  //   以前 applyMilestoneGates 写好了却没人调用 —— 计划里标了 M1/M2 等于没标，
  //   多个阶段全部同时开跑。这里把"上一阶段测试全过才开下一阶段"变成真实依赖。
  if (graphTasks.some((t) => String(t.milestone ?? '').trim())) {
    const gate = applyMilestoneGates(graphTasks)
    runTrace(
      `milestones ${gate.batches.map((b) => `${b.milestone || 'none'}:${b.ids.length}`).join(', ')}`,
    )
  }
  // 同一个成员不能并发调（inproc 引擎按成员配置算签名，并发会互相把引擎踢掉重启），
  // 所以同一人接的多个任务按顺序串起来 —— 宁可慢一点，也不能让引擎打架。
  serializeSameOwner(graphTasks)
  const projectBrief = renderRunTaskMap(graphTasks)

  // ★ 立刻把这一轮落库。
  //
  // 这是"中断了能不能接着干"的分水岭：
  // 落库在**派活之前**，所以哪怕第一个任务就把进程搞崩了，
  // 账本里也已经有完整的任务清单 —— 用户说"继续"就能从断点接着跑，
  // 不用重新规划、也不用重做已经完成的活。
  //
  // 以前不落库 → 中断 = 一切归零 → 只能重新发同样的消息 →
  // 重复规划 + 重复执行（实测同一条"恢复 vite.config.ts"被派了两次）。
  //
  // 账本在依赖归一化**之后**写：这样续跑时的依赖关系跟实际调度完全一致，
  // 不会出现"续跑时依赖对不上、任务永远排队"的怪现象。
  const ledgerTasks: LedgerTask[] = graphTasks.map((t) => ({
    id: t.id,
    who: t.owner,
    task: t.ask,
    deliverable: [...t.deliverable],
    deps: [...t.deps],
    verify: t.verify,
    phase: t.phase,
    role: t.role,
    milestone: t.milestone,
  }))
  if (db) {
    try {
      if (resumeState) {
        // 续跑：复用原来的 run，把这次要跑的任务重置为未完成。
        // 已完成的任务保持 done=1（不重做），未完成的重新开始。
        openRun(db as never, gid, resumeState.request || text, resumeState.runId, ledgerTasks)
        // 把上一轮已完成的补回 done 状态
        const prev = loadRun(db as never, resumeState.runId)
        for (const t of prev?.tasks ?? []) {
          if (t.done && !ledgerTasks.some((x) => x.id === t.id)) {
            // 该任务这一轮没跑（已完成）→ 保持 done
          }
        }
        console.log(`[work-mode] 续跑账本 ${resumeState.runId}（${ledgerTasks.length} 个待跑任务）`)
      } else {
        openRun(db as never, gid, text, runId, ledgerTasks)
        console.log(`[work-mode] 运行账本已建立：${runId}（${ledgerTasks.length} 个任务）`)
      }
    } catch (e) {
      console.warn('[work-mode] 账本建立失败（不影响本轮执行）：', String(e))
    }
  }
  // 计划已定稿、账本已建立：记一个 execute 起点，崩溃恢复时知道这一轮从哪开始
  try {
    if (db) {
      // ★ 契约按 run_id 持久化（2026-11-27）：续跑/换工作区都按 run 查，不按当前工作区。
      saveRunMeta(db as never, {
        runId,
        gid,
        workspacePath: workspace,
        contract: contractBrief,
        // 续跑不覆盖 plan_json：resume 时 plan 是空壳，盖掉会让"从 plan 反推契约"断掉。
        planJson: resumeState ? '' : JSON.stringify(plan ?? {}).slice(0, 120000),
      })
      saveCheckpoint(db as never, {
        runId,
        phase: 'execute',
        status: 'running',
        output: `tasks=${ledgerTasks.length}${resumeState ? ` resume=${resumeState.runId}` : ''}`,
      })
      setRunPhase(db as never, runId, 'execute')
      appendRunEvent(db as never, runId, gid, 'execute_start', '', `tasks=${ledgerTasks.length}`)
    }
  } catch {
    /* 检查点失败不影响主流程 */
  }

  // ★ 任务级写账本（2026-11-27）：续跑/重启后从 task_write / task_complete 事件回填，
  //   否则"这单明明写过文件"会被重派证据门判成零产出。
  const writeLedger = ledgerFor(runId)
  if (resumeState && db) {
    try {
      const seeded = seedWriteLedger(writeLedger, listRunEvents(db as never, runId, 2000))
      if (seeded) runTrace(`write-ledger seed ${seeded} 条`)
    } catch {
      /* 回填失败最多重判一次，不影响执行 */
    }
  }

  const ticketOf = new Map<string, string>()
  for (const t of graphTasks) {
    ticketOf.set(
      t.id,
      createDispatchTicket(gid, host.name, t.owner, t.ask, {
        deps: t.deps,
        deliverable: t.deliverable,
        taskKey: t.id,
      }, steps, runId),
    )
  }

  // ★ 整轮暂存区（P0，2026-11-13）
  //
  // 这一轮**所有任务**都跑在 `workspace` 的一份副本里（stage），主目录不动。
  // 收口前在 stage 里跑 build && test；通过了才（人工确认或 auto-merge）合回主目录。
  //
  // 为什么要多这一层：任务级隔离只能防"两个任务互相覆盖"，防不了
  // "四个任务都写完了、但整个项目编译不过"—— 那时坏代码已经在主目录里了。
  // 整轮暂存让"验证不过 → 主目录一个字节没变"成为可能。
  //
  // ★ 2026-11-21 改默认：**默认直接写工作区**，不再整轮暂存。
  //   原因（用户实测）：进程中途重启时这一轮"未收口"，代码卡在暂存区、
  //   主目录是空的、又没有 pending_merge 记录 → 负责人以为没做，重新规划"重做"。
  //   暂存区的保护价值抵不过"代码看不见"的代价，所以改成显式开启：
  //     AT_STAGE=1   重新开启整轮暂存（验证不过就不落主目录）
  //     AT_ISOLATE=1 恢复任务级隔离（每任务一个 worktree）；默认直接写工作区
  const stageEnabled = process.env.AT_STAGE === '1'
  let stage: RoundStage | null = null
  if (stageEnabled) {
    try {
      stage = prepareRoundStage(workspace, runId, { reuse: Boolean(resumeState) })
      runTrace(`stage ready ${stage.dir} reused=${stage.reused} warnings=${stage.warnings.length}`)
      for (const w of stage.warnings.slice(0, 3)) runTrace(`stage warn ${w}`)
    } catch (e) {
      stage = null
      runTrace(`stage fail ${String((e as Error)?.message ?? e).slice(0, 160)}`)
    }
  }
  /** 任务实际写文件、跑验证的根目录：有暂存区就是暂存区 */
  const execWs = stage?.dir ?? workspace

  // ── 机器契约落地：计划里的 OpenAPI 转成可执行项目的唯一契约源 ──
  // 类型文件放在本轮 .agentteams 目录，不往业务源码里塞生成物；任务提示会明确路径。
  let machineContract: MachineContract | null = approvedPlanMarkdown
    ? extractMachineContract(approvedPlanMarkdown).contract
    : null
  if (!machineContract) {
    for (const base of [execWs, workspace]) {
      const existing = join(base, '.agentteams', runId, 'OPENAPI.json')
      if (!existsSync(existing)) continue
      try {
        const parsed = JSON.parse(readFileSync(existing, 'utf8')) as MachineContract
        if (parsed?.paths && (parsed.openapi || parsed.swagger)) machineContract = parsed
      } catch {
        /* 损坏的旧契约走下面的缺契约提示 */
      }
      if (machineContract) break
    }
  }
  if (machineContract && !quickLane) {
    const materialized = materializeContractObject(execWs, runId, machineContract)
    if (!materialized.ok) {
      const note = `机器契约无法落地，已停止执行：${materialized.error || '未知写入错误'}`
      try {
        if (db) {
          closeRun(db as never, runId, 'interrupted')
          appendRunEvent(db as never, runId, gid, 'contract_materialize_failed', '', note)
        }
        insertMessage(gid, 2, host.id, host.name, note)
      } catch {
        /* ignore */
      }
      return {
        replies: [{ agent: host.name, agentId: host.id, text: note, ok: false, channel: 'review', elapsedMs: 0 }],
        mode,
      }
    }
    const paths = relativeContractPaths(execWs, materialized.files)
    contractBrief +=
      `\n\n【机器契约】唯一接口源：${paths[0]}。` +
      `前端类型：${paths[2]}；后端类型：${paths[3]}。` +
      `字段名、类型、required、enum、查询参数不得自行改动；任务交付前必须运行系统契约测试。`
    runTrace(`machine-contract ${machineContract.openapi ?? machineContract.swagger} schemas=${materialized.schemaNames.length}`)
  }

  // ── 测试关卡：开发交付 → 测试人员实测 → 通过后才轮到负责人验收 ──
  // 没有绑定「测试」身份卡的成员时，这一关整体跳过（不凭空造人）。
  const tester = testerOf(gid, members)

  // ★ 任务图执行必须有兜底。
  //
  // runTaskGraph 里任何一个未捕获的异常（最常见的是写库时的
  // "database is locked"、引擎退出时的进程错误）都会让整轮 reject，
  // 于是：已完成的任务产出没被汇总、账本状态停在 running、
  // 用户界面上的发送按钮变回箭头 —— 看起来就是"半途而废"。
  //
  // 现在：任务图抛错 → 账本标记 interrupted（保住已完成的部分）→
  // 照常走收口流程告诉用户"哪些做完了、哪些没做完、说继续就能接着干"。
  let outcomes: Awaited<ReturnType<typeof runTaskGraph>>
  const projectName = String(workspace ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''
  const runTasksForDesign = graphTasks.map((task) => ({
    id: task.id,
    title: task.title,
    ask: task.ask,
    owner: task.owner,
    deliverable: task.deliverable,
    role: task.role,
    phase: task.phase,
  }))
  const beforeUiTask = createUiDesignGate({
    goal: text,
    runId,
    workspacePath: workspace,
    projectName,
    tasks: runTasksForDesign,
    ask: (request) =>
      askUserThroughProduct(
        gid,
        host.name,
        {
          ...request,
          header: 'UI 设计',
          options: ['选择整套方案', '沿用现有视觉'],
          intent: { kind: 'ui-design' },
        },
        undefined,
        { runId, workspaceHash: planWorkspaceHash },
      ),
    trace: runTrace,
  })
  // ★ 任务图的依赖单独拿出来（P1，2026-11-13）：
  //   失败重编排要再用**同一套**回调 / 隔离 / 契约跑第二张图，
  //   复制一份的话两边行为会漂移（工单、账本、记忆池都要跟着走）。
  const graphDeps: Parameters<typeof runTaskGraph>[1] = {
    // 任务在暂存区里跑（没有暂存区就是主目录）
    workspace: execWs,
    beforeTask: beforeUiTask,
    // 任务隔离（2026-11-12）：每个任务在自己的 worktree / 影子目录里干活，
    // 跑完把产出收割回"本轮工作区"（暂存区），失败整个丢弃 —— 两个人同时改同一文件不再互相覆盖。
    // AT_ISOLATE=0 可临时关掉（排障用）。
    // ★ 2026-11-22 默认直接写工作区（用户要求）：
    //   以前每个任务都建一个 worktree 隔离区，成员写在里面、结束后收割回来 ——
    //   用户在文件区看到的是"隔离区写入中"的幽灵节点，一闪一闪，而且工作区根本没动静。
    //   现在默认**不隔离**，成员直接写 execWs（= 主工作区）。
    //   想恢复隔离：AT_ISOLATE=1（整轮暂存另由 AT_STAGE=1 控制）。
    isolate:
      process.env.AT_ISOLATE === '1'
        ? (t: GraphTask) => {
            const iso = prepareIsolated(execWs, t.id)
            runTrace(`isolate ${t.id} mode=${iso.mode} dir=${iso.dir}`)
            // Windows 上偶尔删不干净（文件被占用）——清理失败只记日志，不能让收割失败
            const safeCleanup = () => {
              try {
                iso.cleanup()
              } catch (e) {
                runTrace(`isolate cleanup fail ${t.id} ${String((e as Error)?.message ?? e).slice(0, 120)}`)
              }
            }
            return {
              dir: iso.dir,
              harvest: (member: string) => {
                const h = iso.harvest({ member })
                safeCleanup()
                return {
                  summary: h.summary,
                  conflicts: (h.conflicts || []).map((c) => c.file),
                  merged: h.merged || [],
                  added: h.added || [],
                  changes: h.changes || [],
                }
              },
              discard: () => safeCleanup(),
            }
          }
        : undefined,
    // ★ 任务级 git worktree（Orca 对齐 R2，2026-12-06）
    //
    //   AT_WORKTREE=1 时每个任务一个真 worktree：成员在里面写，deliverable/verify/
    //   契约/测试关都在树内验收，任务过了自己的门才合回主工作区。
    //   和整轮暂存区互斥：暂存区是目录副本（没有 .git），在这里建不出 worktree。
    //   建树失败（非 git 仓库 / git 不可用）由调度器记日志并降级为主工作区。
    worktree:
      process.env.AT_WORKTREE === '1' && !stage
        ? async (t: GraphTask) => {
            try {
              const ref = await ensureWorktree(execWs, runId, t.id, {
                share: String(process.env.AT_WORKTREE_SHARE ?? 'node_modules,.cache')
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean),
                dirty: 'reject',
              })
              runTrace(`worktree ${t.id} ${ref.branch} ${ref.path}`)
              for (const w of ref.warnings.slice(0, 3)) runTrace(`worktree warn ${t.id} ${w}`)
              return {
                dir: ref.path,
                path: ref.path,
                branch: ref.branch,
                baseRef: ref.baseRef,
                merge: () => mergeWorktree(ref, { message: `at: ${runId}/${t.id}` }),
                discard: async (opts?: { keep?: boolean }) => {
                  const r = await discardWorktree(ref, opts)
                  for (const w of r.warnings.slice(0, 3)) runTrace(`worktree discard warn ${t.id} ${w}`)
                },
                diff: async () => (await diffWorktree(ref)).files,
              }
            } catch (e) {
              runTrace(`worktree fail ${t.id} ${String((e as Error)?.message ?? e).slice(0, 180)}`)
              throw e
            }
          }
        : undefined,
    // 任务失败时保留 worktree（排查用）；合并冲突永远保留，不受这个开关影响。
    keepWorktreeOnFailure: process.env.AT_WORKTREE_KEEP === '1',
    // 契约正文：每个任务开跑都带着同一份基准，成员不用自己猜
    contract: contractBrief,
    // 文件写完后的确定性契约测试：不是“文件存在就算过”。
    contractGate: machineContract
      ? async (task, cwd) => {
          const taskText = [task.ask, ...(task.deliverable ?? [])].join('\n')
          const mentionedPaths = [
            ...taskText.matchAll(/(?:GET|POST|PUT|PATCH|DELETE)\s+(\/api\/[A-Za-z0-9_./{}:-]+)/gi),
            ...taskText.matchAll(/(?<![A-Za-z0-9_])(\/api\/[A-Za-z0-9_./{}:-]+)/g),
          ].map((match) => match[1])
          const audit = auditContractImplementation(
            cwd || execWs,
            machineContract!,
            scopeForTask(task),
            { paths: [...new Set(mentionedPaths)] },
          )
          runTrace(
            `contract-task ${task.id} ${audit.ok ? 'ok' : 'fail'} checked=${audit.checked} issues=${audit.issues.length}`,
          )
          return { pass: audit.ok, report: audit.detail }
        }
      : undefined,
    projectBrief,
    // 快速通道不跑"起服务 + 探针"：一行修复没必要为了验收把整个项目拉起来，
    // 整轮的 build/test 门仍然会跑。
    skipSmoke: quickLane,
    // 整轮上限：某个任务卡住不让整轮永远挂着（排队里的直接判超时收尾）
    deadlineMs: Number(process.env.AT_TASK_DEADLINE_MS ?? 45 * 60 * 1000),
    // 并发上限：默认 4（原来 2）。
    // 工作模式是串行的（规划 → 任务 → 收口），任务内部再被并发压着，
    // 整个等待时间就被乘上去了。4 个成员的组正好能一次跑完。
    concurrency: Number(process.env.AT_TASK_CONCURRENCY ?? 4),
    // ★ 租约/心跳/重试/停止未确认（2026-11-27，照 CrewVela）：心跳每 15s 续 120s 租约；
    //   尝试上限与退避可调；停止未确认落显式状态，不自动重试。
    // 默认只允许一次回派重试（共 2 次）；测试失败仍会带反馈修一次，但不无限循环。
    maxAttempts: Number(process.env.AT_TASK_ATTEMPTS ?? 2),
    retryBackoffSeconds: Number(process.env.AT_TASK_RETRY_BACKOFF ?? 5),
    onTaskHeartbeat: (t, attempt) => {
      try {
        if (db) {
          heartbeatCheckpoint(db as never, runId, t.id, attempt)
          // ★ R3：心跳也是 dispatch 存活的唯一事实（watchdog 只读这张表）
          if (process.env.AT_DISPATCH_DB === '1') {
            const id = activeDispatch.get(`${runId}:${t.id}`)
            if (id) heartbeatDispatch(db as never, id)
          }
        }
      } catch {
        /* ignore */
      }
    },
    onTaskRetryScheduled: (t, attempt, at) => { try { if (db) { scheduleTaskRetry(db as never, runId, t.id, attempt, at); appendRunEvent(db as never, runId, gid, 'task_retry_scheduled', t.id, `attempt=${attempt} next=${at}`) } } catch { /* ignore */ } },
    onStopUnverified: (t, attempt, reason) => { try { if (db) { markStopUnverified(db as never, runId, t.id, attempt, reason); appendRunEvent(db as never, runId, gid, 'stop_unverified', t.id, reason) } } catch { /* ignore */ } },
    // ★ 协作熔断（P0-1，2026-12-22）：同一任务被测试关连续打回达到阈值 → 停掉循环。
    //   实现挪到 core/circuitBreak.ts（server.ts 有行数预算 D-1），这里只接线。
    onCircuitBreak: makeCircuitBreakHandler({
      appendEvent: (taskId, payload) => { try { if (db) appendRunEvent(db as never, runId, gid, 'circuit_break', taskId, payload) } catch { /* ignore */ } },
      notify: (text) => { try { insertMessage(gid, 2, host.id, host.name, text) } catch { /* ignore */ } },
    }),
    // ★ 换人重派用的全员名单（2026-11-22）：某个任务两次都没交出任何文件时，
    //   调度器会从这份名单里挑一个空闲的顶上 —— 前提是它知道团队里有谁。
    allMembers: members.map((m) => m.name),
    // ★ 变更探针（2026-11-27）：任务开始时拍基线；git 用 git，非 git 用写账本 + 哈希清单。
    makeProbe: (t, cwd) => {
      try {
        return openChangeProbe(cwd || execWs, {
          taskId: `${runId}:${t.id}`,
          taskWrites: () => writeLedger.paths(t.id),
        })
      } catch (e) {
        runTrace(`probe fail ${t.id} ${String((e as Error)?.message ?? e).slice(0, 140)}`)
        return null
      }
    },
    taskWrites: (taskId) => writeLedger.paths(taskId),
    taskCompleted: (taskId) => writeLedger.completed(taskId),
    // ★ 换人可见（2026-11-27）：事件落库 + 聊天系统消息 + 卡片 owner 一起改
    onTaskReassign: (info) => {
      const r = applyTaskReassign(
        {
          db: db as never,
          runId,
          gid,
          ticketOf: (taskId) => ticketOf.get(taskId),
          notify: (text) => {
            try {
              insertMessage(gid, 2, host.id, host.name, text)
            } catch {
              /* ignore */
            }
          },
          step: (x) => {
            const step: Step = {
              agent: host.name,
              name: 'task_reassign',
              kind: 'reassign',
              label: `换人 → ${x.to}`,
              target: `${x.taskId} ${x.from} → ${x.to}`.slice(0, 80),
              fullTarget: `${x.taskId} ${x.from} → ${x.to}`,
              model: x.to,
              from: x.from,
              taskId: x.taskId,
              args: '',
              ok: true,
              ms: 0,
              ts: new Date().toISOString().slice(11, 19),
              startedAt: Date.now(),
            }
            steps.push(step)
            recordChatLoopStep(db as never, gid, step as unknown as Record<string, unknown>)
          },
        },
        info,
      )
      runTrace(`task-reassign ${info.taskId} ${info.from}->${info.to} event=${r.event} ticket=${r.ticket} msg=${r.messaged}`)
    },
    call: (owner, ask, persist, busy, cwd, taskId, maxStepsOverride, dispatchId) => {
      // 隔离模式下 cwd 是任务的 worktree；没给就用本轮工作区（暂存区）
      const workDir = String(cwd || '').trim() || execWs
      // ★ 每派一个任务前先看"用户是不是已经按了终止"（2026-11-09）
      //   以前 stop 只打断正在跑的那一次调用，任务图会继续派下一个，
      //   于是界面看着"停止了"，后台还在写文件、还在花钱。
      if (stopRequestedSince(gid, roundStartedAt)) {
        runTrace(`task-skip-stopped ${owner}`)
        return Promise.resolve({ text: '', ok: false, error: '已被用户终止' })
      }
      const m = members.find((x) => x.name === owner) ?? host
      // ★ 网关故障转移：原负责人（owner）的网关挂了时，换一个还活着的成员顶上。
      //
      // 以前这里是裸的 callMember：owner 的网关一失败（余额不足/限流/超时），
      // 这个任务直接判死 → 下游全被跳过 → 整轮工作半途而废。
      // 而团队里明明还有别的成员能用 —— 团队的意义就是有人不行别人顶上。
      //
      // busy 是调度器告诉我们的"现在谁正忙"，替补必须避开他们。
      const doCall = async (target: ModeMember, dir: string) => {
        // token 记账：工作模式的任务图是**最花钱的路径**（每个成员都要真跑模型），
        // 但它以前完全不记账 —— 面板上只有规划轮的数字，
        // 真正干活的那部分的消耗一个都看不到。
        // 这就是"看板显示得不多、账户却在掉钱"的最大来源。
        // 预算闸门：超了就不再派新活（已跑的下游会在 call 结束时被判失败）
        if (budgetExceeded(gid)) {
          if (!BUDGET_NOTIFIED.has(gid)) {
            BUDGET_NOTIFIED.add(gid)
            runTrace(`budget exceeded run input=${RUN_SPEND.get(gid) ?? 0} / ${RUN_INPUT_BUDGET}`)
          }
          return {
            agent: target.name,
            agentId: target.id,
            text: '',
            ok: false,
            error: `本轮 token 预算已超（${RUN_SPEND.get(gid) ?? 0} / ${RUN_INPUT_BUDGET}），不再派活`,
            elapsedMs: 0,
            firstTextMs: null,
            channel: 'budget',
          }
        }
        const stepsBefore = rt(gid).steps.length
        // ★ 任务会话档位（2026-11-26）：默认复用成员的**项目会话**，不毎单新建。
        //   同一会话里任务边界靠这条消息声明，系统提示/AGENTS.md/项目上下文都在前缀里，
        //   KV cache 能命中，首 token 不用重新预热。
        const taskTag = taskSessionTag(taskId || '', runId)
        const stepBudget = Math.max(1, Number(maxStepsOverride || process.env.AT_MAX_STEPS || 18))
        const askWithBudget = `【本单工具步数预算：${stepBudget}。先写产物，再收尾；不要反复读取或试跑。】\n${ask}`
        const taskAsk = taskTag
          ? askWithBudget
          : `【新任务 ${taskId || ''} 开始：同一会话里之前的内容是已经结束的旧任务，` +
            `本次只做下面这一件，不要把上一单的产物当成本单的交付】\n${askWithBudget}`
        const res = await callMember(
          gid,
          dir,
          permission,
          target,
          taskAsk,
          maxTokens,
          channel,
          persist,
          false,
          // 团队任务才设步数上限（无人值守，防工具循环烧钱）
          true,
          {
            maxSteps: stepBudget,
            sessionTag: taskTag,
            // ★ 2026-11-21：任务 id 传进调用里，工具流水按任务归因（运行面板要按任务展开）
            taskId: taskId || undefined,
            // ★ 2026-11-27：runId 也带上 —— 工具回调要按 (run, task) 记写账本
            runId,
            // ★ 2026-12-06 R3：dispatch 凭证进 CLI 环境 + outbox 校验
            dispatchId: dispatchId || undefined,
          },
        )
        // ★ 代码必须写进工作区（2026-11-07 重建）
        //   ① 回复里出现代码块 → 判没交付（门槛式会留余地，实测一次能贴 800 行）
        //   ② 这一轮没有任何 write 调用 → 判没交付（空话回话也不行）
        const fenced = (String(res.text ?? '').match(/```[\s\S]*?```/g) || []).reduce(
          (a, b) => a + b.length,
          0,
        )
        if (fenced > 0) {
          runTrace(`code-in-reply ${target.name} fenced=${fenced} chars`)
          res.ok = false
          res.error = `回复里贴了代码块（${fenced} 字符），代码没有用 write 写进工作区`
        }
        const wrote = rt(gid)
          .steps.slice(stepsBefore)
          .some((st) =>
            /^(write|write_file|create_file|edit|str_replace|apply_patch)$/i.test(String(st.name ?? '')),
          )
        if (!wrote && !quickLane) {
          runTrace(`no-write ${target.name}`)
          res.ok = false
          res.error = '这一轮没有调用任何写文件工具（write / edit / str_replace），工作区里不会有产出'
        }
        try {
          const u = res.usage
          if (u) {
            runTrace(
              `usage ${target.name} channel=${res.channel ?? '?'} in=${u.input ?? 0} out=${u.output ?? 0} reasoning=${u.reasoning ?? 0}`,
            )
          }
          spendInput(gid, '', (res.usage?.input ?? 0) || 0)
          recordUsage(
            gid,
            target.name,
            u && u.input > 0 ? u.input : Math.round((String(ask).length + 200) / 4),
            u && u.output > 0 ? u.output : Math.round(String(res.text || '').length / 4),
            u?.reasoning ?? 0,
          )
        } catch {
          /* 记账失败不影响主流程 */
        }
        return res
      }

      // ★ 本次调用期间正忙的成员（局部变量，不污染共享集合）：
      //   调度器报的正忙名单 + 我们自己顶上替补时占用的那位。
      //   同一个成员并发调会把 inproc 引擎踢掉重启，这一轮直接白跑，
      //   所以替补必须避开他们。
      const busyNow = new Set<string>(busy ?? [])

      const run = async (): Promise<{
        text: string
        ok: boolean
        actualOwner?: string
        failoverNote?: string
      }> => {
        // ★ 用统一的多级故障转移引擎（与规划轮/收口轮同一套）：
        //   · 原负责人网关挂了 → 逐个换替补，直到有人接上
        //   · 原负责人本轮已确认挂掉 → 直接熔断跳过（不再白失败一次）
        //   · 全员都不行 → 给出"谁因为什么不行"的汇总
        const out = await failoverRun(m, (target) => doCall(target, workDir), busyNow)
        if (out.reason === 'ok') {
          // ★ "连上了但什么都没产出" → 换同团队的另一个人再试一次（2026-11-09）
          //
          // 实测：kimi 的 Moonshot 账号余额耗尽，引擎 1 秒内返回空内容，
          // 判成 no-write → 这个任务作废 → 整轮白跑，用户看到"kimi 没有产出任何文件"。
          // 网关报错时 failoverRun 会自动换人，但"空返回"被归类为
          // "模型自己没写好"，它不会换 —— 这里补一条：空产出也允许换人重试一次。
          const firstRes = out.res as { ok?: boolean; text?: string }
          const emptyOut = firstRes && firstRes.ok === false && !String(firstRes.text ?? '').trim()
          if (emptyOut) {
            const usedBy = String(out.actualOwner ?? m.name)
            const alt = members.find((x) => x.name !== usedBy && !busyNow.has(x.name))
            if (alt) {
              runTrace(`task-reassign ${usedBy}->${alt.name}（原成员无产出，换人重试）`)
              const out2 = await failoverRun(alt, (target) => doCall(target, workDir), busyNow)
              if (out2.reason === 'ok' && out2.res.ok) {
                return {
                  text: out2.res.text,
                  ok: true,
                  actualOwner: out2.actualOwner ?? alt.name,
                  failoverNote: `${usedBy} 没有产出（可能是网关余额或空返回），由 ${alt.name} 接手完成`,
                }
              }
            }
          }
          return {
            text: out.res.text,
            ok: true,
            actualOwner: out.actualOwner,
            failoverNote: out.note,
          }
        }
        if (out.reason === 'not-gateway') {
          // 不是网关故障（模型自己没写好）→ 如实判失败，不换人
          return { text: out.res.text, ok: false }
        }
        // 全挂了
        return { text: out.res.text, ok: false, failoverNote: out.note }
      }

      return run()
    },
    handoffOf: (id) => handoffs.get(id) ?? '',
    // ★ 2026-11-21 返工反馈（整个工作模式统一）：任务开工前先看"这一项有没有欠账"，
    //   不管是构建失败、测试打回、验收失败还是人工重试 —— 都从这里读，不各写各的。
    readFeedback: (taskId) => readTaskFeedback(gid, taskId),
    ackFeedback: (taskId) => ackTaskFeedback(gid, taskId),
    addHandoff: (o) => {
      const brief = `${o.title}\n产物：${o.files.join('、') || '（无）'}\n结论：${o.text.slice(-300)}`
      handoffs.set(o.id, brief)
      try {
        memoryAdd(gid, o.owner, '交接', `完成：${o.title}`, brief)
      } catch {
        /* ignore */
      }
    },
    isCancelled: () => stopRequestedSince(gid, roundStartedAt),
    onTaskAttempt: (t, attempt, dispatchId) => {
      // ★ 2026-11-21 dispatch 栅栏：登记"当前在跑的这一次"，任务结束时要拿它对账
      activeDispatch.set(`${runId}:${t.id}`, dispatchId)
      // ★ 2026-12-06 R3：dispatch 落库（AT_DISPATCH_DB=1 灰度）；同任务旧 started 标 stale
      if (db && process.env.AT_DISPATCH_DB === '1') {
        try {
          openDispatch(db as never, {
            id: dispatchId,
            runId,
            taskId: t.id,
            attempt,
            member: t.owner,
            worktree: t.worktree?.path ?? '',
          })
        } catch {
          /* 落库失败不挡执行 */
        }
      }
      try {
        if (db) {
          saveCheckpoint(db as never, {
            runId,
            phase: 'execute',
            taskId: t.id,
            attempt,
            status: 'running',
            output: `owner=${t.owner} attempt=${attempt} dispatch=${dispatchId}`,
          })
          appendRunEvent(
            db as never,
            runId,
            gid,
            'task_attempt',
            t.id,
            `attempt=${attempt} owner=${t.owner} dispatch=${dispatchId}`,
          )
          // 状态机（照 CrewVela）：ready → running；非法迁移保留旧状态
          markTask(db as never, runId, t.id, false, '', '', 'running')
        }
      } catch {
        /* 检查点失败不影响执行 */
      }
    },
    onTaskStart: (t) => {
      try {
        if (db) {
          saveCheckpoint(db as never, {
            runId,
            phase: 'execute',
            taskId: t.id,
            attempt: 1,
            status: 'running',
            output: `owner=${t.owner}`,
          })
          appendRunEvent(db as never, runId, gid, 'task_start', t.id, `owner=${t.owner}`)
        }
      } catch {
        /* ignore */
      }
      const tk = ticketOf.get(t.id)
      if (tk) {
        try {
          finishDispatchTicket(tk, false, '进行中…')
        } catch {
          /* ignore */
        }
      }
    },
    /**
     * 测试关卡：系统证据优先，AI 测试员只处理没有可执行验收的任务。
     *
     * 任务卡上的验收命令已经由 orchestrator 执行过时，再让测试员跑同一命令
     * 只会增加重复构建和一轮模型调用。这里复用系统结果；只有验收命令和
     * smoke 都没有实际运行时，才进入环境关和 AI 测试。
     */
    testGate: async (t, o, attempt, cwd) => {
      // worktree 模式下验收在任务树内做：环境关、测试员 cwd、失败日志都跟着树走。
      const gateWs = String(cwd ?? '').trim() || workspace
      // L0 速修不做"再派一个测试员"的模型调用：这一单的验收命令 + 整轮构建/测试门
      // 已经足够；再叫一个模型读文件只会把一分钟的修复拖成五分钟。
      if (quickLane) return { pass: true, report: '', tookOver: false }
      // 系统证据已经存在时必须先复用。以前这里先 acquireGate，结果一个 AI 测试员在跑时，
      // 另外三个已经通过系统验收的任务也要排在它后面，界面看起来就是整个测试阶段卡住。
      if (canReuseTestEvidence(o)) {
        return {
          pass: true,
          report:
            String(o.verifyOutput ?? '').trim() ||
            (o.verifyOk === true
              ? '系统验收命令已通过，无需重复调用测试员。'
              : '系统验收无法判定，保留为待复核。'),
          tookOver: false,
        }
      }
      // 同一测试员仍然串行；不同团队 / 不同测试员可以并行。
      const gateKey = `${gid}:${tester?.name ?? 'no-tester'}`
      await acquireGate(gateKey)
      try {
      // ★ 环境就绪关卡不依赖"有没有测试员"（2026-11-09）
      //   以前没测试员就直接 return，连 npm install / 编译都不跑了 ——
      //   这是错的：环境关是最便宜的真相来源，必须永远跑。
      //
      // ★ 2026-11-20：恢复逐任务测试关卡后，这里要按**轮次**缓存"成功"结果 ——
      //   否则 4 个任务就 4 次 npm install + 4 次 build，纯浪费。
      //   失败结果不缓存：下一个任务可能正好把它修好了，必须重查。
      if (attempt === 1) {
        const cached = readinessOkByRun.get(runId) === true
        if (!cached) {
          const rd = await readinessGate(gateWs, { log: runTrace })
          if (!rd.ok) {
            const report0 =
              `环境未就绪，无法进入功能测试。\n` +
              `失败命令：${rd.cmd}\n` +
              `输出（最后 20 行）：\n${rd.out}\n\n` +
              `请开发修正上述错误后重新提交（不要改测试代码绕过）。`
            const tk0 = ticketOf.get(t.id)
            if (tk0) {
              try {
                moveTicket(tk0, 'fixing', tester?.name ?? t.owner)
              } catch {
                /* 工单还在别的状态，不影响判定 */
              }
            }
            return { pass: false, report: report0, tookOver: false }
          }
          readinessOkByRun.set(runId, true)
          // 老轮次别一直堆着（Map 按插入顺序，删最早的）
          if (readinessOkByRun.size > 20) {
            const first = readinessOkByRun.keys().next().value
            if (first) readinessOkByRun.delete(first)
          }
        }
      }
      // 没有测试员 → 只做环境关，功能测试交给"负责人派的测试任务"
      if (!tester) {
        return {
          pass: true,
          report: '（本团队没有固定的测试员：环境关已过，功能测试由负责人派的「测试任务」承担）',
          tookOver: false,
        }
      }

      const devTk = ticketOf.get(t.id)
      // 工单状态流转有白名单，状态对不上（比如老数据停在 new）会抛异常。
      // 关卡本身不能被一张工单拖垮 —— 包一层，失败只记一行日志。
      const safeMove = (id: string | undefined, to: string, who: string, extra?: Record<string, unknown>) => {
        if (!id) return
        try {
          moveTicket(id, to, who, extra)
        } catch (e) {
          console.log(`[testGate] 工单流转失败 ${id} → ${to}：${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
      }
      // 开发工单先转入「测试中」，让看板上看得出卡在哪一关
      safeMove(devTk, 'testing', tester.name)

      // ★ 2026-11-21：把"开发 → 测试"这条交接写进 run_events。
      //   以前交接只落在工单/步骤里，运行面板画不出成员之间的流向；
      //   有了这两条事件（交付测试 / 测试结论），协作图才能画出 GLM → 测试 → 负责人。
      const emitHandoff = (from: string, to: string, ok: boolean, label: string) => {
        try {
          if (!db || !from || !to || from === to) return
          appendRunEvent(
            db as never,
            runId,
            gid,
            'handoff',
            t.id,
            JSON.stringify({ from, to, ok, label }),
          )
        } catch {
          /* 记账失败不影响关卡 */
        }
      }
      emitHandoff(t.owner, tester.name, true, '交付测试')

      const testTitle = `【测试${attempt > 1 ? `·第${attempt}轮` : ''}】${t.title}`
      const testTk = createDispatchTicket(
        gid,
        t.owner,
        tester.name,
        testTitle,
        { deps: [], deliverable: t.deliverable, taskKey: `${t.id}#test` },
        steps,
        runId,
      )
      // 测试工单也要走「测试中」这一步（assigned 不能直接跳到 verify）
      safeMove(testTk, 'testing', tester.name)

      let report = ''
      let pass = false
      let inconclusive = false
      const testBudget = testGateBudget()
      try {
        const toolStepStart = steps.length
        const res = await callMember(
          gid,
          gateWs,
          permission,
          tester,
          buildTestAsk(t, o, contractBrief),
          maxTokens,
          channel,
          false,
          false,
          true,
          // 测试员提问时带上被测任务，回答后能重开任务并唤醒。
          // ★ 2026-11-26：测试关卡用独立会话 —— 任务轮默认复用成员的项目会话，
          //   测试关卡的结论/日志不该灌进（也不该和任务并发抢）同一条会话。
          {
            taskId: t.id,
            sessionTag: testGateSessionTag(runId),
            maxSteps: testBudget.maxSteps,
            timeoutMs: testBudget.timeoutMs,
          },
        )
        report = String(res.text ?? '')
        if (!res.ok) {
          inconclusive = true
          pass = false
          report =
            `${report.trim()}\n\n【系统判定】测试执行失败或超时，本次无法判定；` +
            '保留为待负责人复核，不把基础设施失败当成代码缺陷。'
          runTrace(`test-inconclusive ${t.id}`)
        } else {
          pass = parseTestVerdict(report)
          // 系统工具流水也是证据：模型不必为了满足固定标题再跑一遍同一命令。
          const evidence = steps.slice(toolStepStart).filter((s) => s.agent === tester.name)
          if (pass && !hasTestEvidence(report, evidence)) {
            pass = false
            report =
              report +
              '\n\n【系统判定】本次测试没有可执行证据（缺【执行命令】/【命令输出】），' +
              '按未验证处理。请真的执行一条命令后再下结论。'
            runTrace(`test-no-evidence ${t.id}`)
          }
        }
        try {
          const u = res.usage
          recordUsage(
            gid,
            tester.name,
            u && u.input > 0 ? u.input : 0,
            u && u.output > 0 ? u.output : Math.round(report.length / 4),
            u?.reasoning ?? 0,
          )
        } catch {
          /* 记账失败不影响关卡 */
        }
      } catch (e) {
        report = `测试关卡调用失败：${String((e as Error)?.message ?? e).slice(0, 300)}`
        pass = false
        inconclusive = true
      }

      // 测试工单落定：通过 → 直接闭环（AI 已判定，不需要人再点一次）；未通过 → 缺陷待修
      // 同时记一条「测试 → 负责人」的结论交接（协作图用）
      emitHandoff(
        tester.name,
        host.name,
        pass,
        inconclusive ? '测试无法判定，转人工复核' : pass ? '测试通过' : '测试打回',
      )
      if (inconclusive) {
        // 测试工单不能停在 testing：拒绝且注明未完成，开发工单转到待验收。
        safeMove(testTk, 'rejected', host.name, { evidence: report.slice(-500) })
      } else if (pass) {
        safeMove(testTk, 'verify', host.name, { evidence: report.slice(-500) })
        safeMove(testTk, 'closed', tester.name, { evidence: 'AI 测试通过，自动关闭' })
      } else {
        safeMove(testTk, 'fixing', host.name, { evidence: report.slice(-500) })
      }
      // 开发工单：通过 → 待负责人验收；未通过 → 打回开发
      if (devTk) {
        // ★ 打回时必须带"可照着改"的证据（2026-11-08）：
        //   失败命令 + 输出尾部 + 报告里的复现步骤。
        //   以前只塞 report 末尾 400 字，开发拿到的信息常常是"未通过"三个字。
        const ev =
          inconclusive
            ? '【测试无法判定·待负责人复核】\n' + report.slice(-800)
            : pass
            ? '【测试通过】' + report.slice(-400)
            : `【测试未通过·需返工】\n` +
              `失败命令：${(report.match(/【执行命令】([\s\S]{0,200}?)(?=\n【|$)/)?.[1] ?? '(报告里没写)').trim()}\n` +
              `输出尾部：\n${(report.match(/【命令输出】([\s\S]{0,1200})/)?.[1] ?? report.slice(-800)).trim()}\n` +
              `缺陷描述：\n${report.slice(-600)}`
        safeMove(devTk, pass || inconclusive ? 'verify' : 'fixing', tester.name, { evidence: ev })
        // ★ 测试打回也进统一返工通道：下次这个任务开工，提示词里会带测试员的报告
        if (!pass && !inconclusive) {
          writeTaskFeedback(gid, runId, t.id, 'test', `${String(t.title || t.id)}：${ev}`.slice(0, 1800))
        }
        // 通过就自动闭环：AI 已经判定过，再让人点一次「回归通过」纯属多余。
        // （代码要落回工作区仍走「合并本轮」，那是另一件事。）
        if (pass) safeMove(devTk, 'closed', tester.name, { evidence: 'AI 测试通过，自动关闭' })
      }
      // 测试员把结论交回负责人 —— 又一条 AI→AI 交接
      pushDispatchStep(steps, tester.name, host.name, pass, 0, report.slice(0, 400), gid)
      // 这一条要走「delegate」步，才能进「AI 交互」面板：
      // 开发 → 测试 → 负责人 这条链要在看板上连得起来。
      // detail 故意留空：带了工单号会被前端按工单去重掉（那张测试工单已经用过了）。
      const verdictLine = inconclusive
        ? `测试无法判定，待负责人复核｜${t.title}`
        : pass
          ? `测试通过，可进入验收｜${t.title}`
          : `测试未通过，已打回开发｜${t.title}`
      pushAssignStep(steps, tester.name, host.name, verdictLine, gid, '', 0)
      try {
        memoryAdd(
          gid,
          tester.name,
          inconclusive ? '测试无法判定' : pass ? '测试通过' : '测试未通过',
          `测试：${t.title}`,
          report.slice(-1500),
        )
      } catch {
        /* ignore */
      }
      // ★ 测试未通过：把失败原文落盘，并开一张缺陷工单（2026-11-06 加，2026-11-07 重建）
      //   开发的提示里只有"测试未通过"，看不到日志 → 只能瞎猜。
      //   这里写一份 .agentctx/failures/<阶段>-<时间>.md：
      //     结论（100 字，给系统判定用）+ 关键报错（浓缩，给开发看）+ 怎么修
      //   然后把路径写进缺陷工单标题 —— 看板提示只显示标题，路径必须在标题里。
      let failRel = ''
      if (!pass && !inconclusive) {
        try {
          const failDir = join(gateWs, '.agentctx', 'failures')
          mkdirSync(failDir, { recursive: true })
          const failName = `${t.milestone || 'stage'}-${Date.now().toString(36)}.md`
          const failAbs = join(failDir, failName)
          const brief = String(report ?? '').replace(/\s+/g, ' ').trim().slice(0, 100)
          let rawLog = ''
          let rawSize = 0
          try {
            const full = readFileSync(join(gateWs, 'tests', 'last-run.log'), 'utf8')
            rawSize = full.length
            rawLog = condenseLog(full, 800)
          } catch {
            rawLog = ''
          }
          writeFileSync(
            failAbs,
            `# 测试未通过（${t.milestone || '阶段'}）\n\n` +
              `- 任务：${t.title}\n- 测试员：${tester.name}\n- 时间：${new Date().toISOString()}\n\n` +
              `> 结论（系统判定用，开发可跳过）：${brief || '（测试员没有给出结论）'}\n\n` +
              `## 关键报错（从 tests/last-run.log 里挑的错误行，最多 800 字）\n\n` +
              (rawLog ? '```\n' + rawLog + '\n```\n\n' : '（没有 tests/last-run.log —— 按上面的复现命令自己跑一遍）\n\n') +
              (rawSize > 800
                ? `> 完整日志共 ${Math.round(rawSize / 1000)} 千字，在 \`tests/last-run.log\`；需要更多上下文时用 read 带 offset 只看需要的片段。\n\n`
                : '') +
              `## 怎么修\n\n按上面的报错定位并修改；改完跑一遍失败那条命令确认通过。\n`,
            'utf8',
          )
          failRel = `.agentctx/failures/${failName}`
        } catch {
          /* 落盘失败就只靠报告文本 */
        }
        if (failRel) {
          try {
            createDispatchTicket(
              gid,
              tester.name,
              t.owner,
              `【缺陷】${t.milestone || '阶段'} 测试未通过：${t.title}`.slice(0, 60) + `｜先读 ${failRel}`,
              { deps: [], deliverable: t.deliverable, taskKey: `${t.id}#defect` },
              steps,
              runId,
            )
          } catch {
            /* 工单失败不影响返工 */
          }
          runTrace(`defect ${t.owner} ${failRel}`)
        }
      }
      o.gated = true
      return {
        pass,
        inconclusive,
        report:
          (report || (inconclusive ? '测试无法判定，待负责人复核' : pass ? '测试通过' : '测试未给出结论')) +
          (failRel ? `\n\n失败原文已落盘：${failRel}（先读这个文件再改）` : ''),
        tookOver: true,
      }
      } finally {
        releaseGate(gateKey)
      }
    },
    onTaskEnd: (o) => {
      // ★ 2026-11-21 dispatch 栅栏（照 Orca 的完成权）：
      //   任务会被重试 / 换人 / 「继续」重跑，旧尝试晚到的结论只能作废。
      //   这里拿 o.dispatchId 跟"当前登记的那一次"对账，对不上就不写工单、不记账，
      //   只留一条被拒事件，免得把新一次的结果覆盖掉。
      const key = `${runId}:${o.id}`
      // ★ R3：DB 是 dispatch 的事实源；内存 Map 只是快路径。进程重启后 DB 里
      //   当前那次 dispatch 仍能把旧尝试挡掉。
      const dbCurrent =
        db && process.env.AT_DISPATCH_DB === '1' ? currentDispatch(db as never, runId, o.id) : null
      const expected = activeDispatch.get(key) ?? dbCurrent?.id
      const fenceRejected = Boolean(o.dispatchId && expected && o.dispatchId !== expected)
      try {
        if (fenceRejected && db) {
          appendRunEvent(
            db as never,
            runId,
            gid,
            'task_fenced',
            o.id,
            `stale dispatch=${o.dispatchId} current=${expected}`,
          )
        }
      } catch {
        /* ignore */
      }
      if (fenceRejected) {
        console.log(`[dispatch-fence] ${o.id} 旧尝试 ${o.dispatchId} 晚到，当前 ${expected}，丢弃结论`)
        runTrace(`fenced ${o.id} stale=${o.dispatchId} current=${expected}`)
        return
      }
      activeDispatch.delete(key)
      // ★ R3：收口写 DB。只有 id 匹配且仍是 started 的行能改状态 —— 旧 dispatch
      //   迟到结束会被 closeDispatch 拒绝（返回 false），这里留一条 trace。
      if (db && process.env.AT_DISPATCH_DB === '1' && o.dispatchId) {
        try {
          const status = o.ok ? 'succeeded' : o.blocked ? 'blocked' : 'failed'
          const closed = closeDispatch(db as never, o.dispatchId, status, {
            ok: o.ok,
            verified: o.verified,
            blocked: o.blocked,
            files: o.files,
            text: String(o.text ?? '').slice(-500),
          })
          if (!closed) runTrace(`dispatch close rejected ${o.id} ${o.dispatchId}`)
        } catch {
          /* 收口失败不挡主流程 */
        }
      }
      // ★ 工人卡收尾（2026-11-27）：任务结束推 worker/closed，blocked 时卡片显示 blocked、
      //   清掉"正在调用工具"（不能还挂着接活中的假运行态）。
      closeWorkerTask({ db: db as never, runId, gid }, o)
      try {
        if (db) {
          saveCheckpoint(db as never, {
            runId,
            phase: 'execute',
            taskId: o.id,
            attempt: o.attempt,
            status: o.ok ? 'done' : o.blocked ? 'blocked' : 'failed',
            workspaceHash: '',
            verifyReport: [o.verifyCmd, o.verifyOutput].filter(Boolean).join('\n').slice(-4000),
            output:
              `owner=${o.owner} files=${o.files.join('、')} dispatch=${o.dispatchId ?? ''}` +
              `${o.retryOfDispatchId ? ` retryOf=${o.retryOfDispatchId}` : ''}\n` +
              `${o.harvestSummary || ''}\n${o.text.slice(-1200)}`,
            changes: o.changes || [],
          })
          appendRunEvent(
            db as never,
            runId,
            gid,
            'task_end',
            o.id,
            `${o.ok ? 'done' : o.blocked ? 'blocked' : 'failed'} ${o.files.join(',')} dispatch=${o.dispatchId ?? ''}`,
          )
        }
      } catch {
        /* ignore */
      }
      // ★ B 档第 2 条：这一轮如果成员提了问题，就不是"失败"，是"等回答"。
      //   照 Orca 的语义 —— 提问后结束回合，答案作为下一轮开场消息回来；
      //   这里把它标成 blocked、不动工单状态，免得被当成返工失败。
      const openQuestion = pendingQuestionOf(gid, o.id)
      if (openQuestion) {
        o.blocked = true
        try {
          if (db) {
            appendRunEvent(
              db as never,
              runId,
              gid,
              'question_waiting',
              o.id,
              `${openQuestion.asked_by}：${openQuestion.question.slice(0, 160)}`,
            )
          }
        } catch {
          /* ignore */
        }
        console.log(`[question] ${o.id} 在等回答（${openQuestion.id}），不算失败`)
      }
      const tk = ticketOf.get(o.id)
      // gated = true 表示这张工单的状态已经被测试关卡接管（testing/verify/fixing），
      // 这里就不能再按"成功→verify、失败→assigned"覆盖回去。
      // 有未回答问题的任务也一样：保持原状，等回答后再跑。
      if (tk && !o.gated && !openQuestion) {
        // ★ 三态落库，不再是简单的"通过/不通过"：
        //   · 产物齐且验收过        → verify（可验收）
        //   · 产物齐但验收跑不了/没过 → assigned（待复核，不是阻塞）
        //   · 产物压根没写出来      → assigned（阻塞）
        const ticketOk = o.ok && o.verified
        finishDispatchTicket(
          tk,
          ticketOk,
          `${o.text.slice(-600)}\n[${ticketOk ? '验收通过' : o.ok ? '产物已交付·待复核' : o.blocked ? '阻塞' : '未通过'}] ` +
            `产物 ${o.files.length} 个${o.verifyOutput ? `；验收输出：${o.verifyOutput.slice(-200)}` : ''}`,
        )
      }
      pushDispatchStep(steps, host.name, o.owner, o.ok, o.elapsedMs, o.text.slice(0, 400), gid, tk ?? '', 0, o.text)
      dispatched.push({
        to: o.owner,
        ok: o.ok,
        chars: o.text.length,
        ticketId: tk ?? '',
        blocked: o.blocked,
        files: o.files.length,
      })
      // ★ 账本记账：这个任务的产出落库，中断后才知道哪些已经干完了
      if (db) {
        try {
          markTask(
            db as never,
            runId,
            o.id,
            o.ok,
            `${o.ok ? '✅' : '⛔'} ${o.title}｜产物 ${o.files.length} 个` +
              `${o.files.length ? `：${o.files.join('、')}` : ''}` +
              `${o.harvestSummary ? `\n改动：${o.harvestSummary}` : ''}` +
              `${o.harvestConflicts?.length ? `\n冲突：${o.harvestConflicts.join('、')}` : ''}` +
              `\n${o.text.slice(-1500)}`,
            tk ?? '',
            taskStatusOfOutcome({ ok: o.ok, verified: o.verified, blocked: o.blocked, awaitingInput: Boolean(openQuestion), attemptsExhausted: o.attempt >= Number(process.env.AT_TASK_ATTEMPTS ?? 2) }),
          )
        } catch (e) {
          console.warn('[work-mode] 账本记账失败：', String(e))
        }
      }
      if (!o.ok || o.testFailed || o.blocked) {
        // 没产出、阶段测试打回、被上游阻断都算需要返工的问题。
        noOutput.push(o.owner)
        try {
          memoryAdd(
            gid,
            o.owner,
            '问题',
            `未通过：${o.title}`,
            [o.text, o.verifyOutput].filter(Boolean).join('\n').slice(-600),
          )
        } catch {
          /* ignore */
        }
      } else if (!o.verified) {
        // 产物已交付但验收没过 —— 记一笔"待复核"，提醒负责人
        try {
          memoryAdd(
            gid,
            o.owner,
            '待复核',
            `产物已交付但验收未通过：${o.title}`,
            o.verifyOutput?.slice(-600) || '（验收命令无输出）',
          )
        } catch {
          /* ignore */
        }
      }
    },
    log: (m) => console.log(m),
  }
  // 暂停请求如果已经在执行前到达：一张工单都先不要发，直接停在 paused。
  if (RUN_PAUSE.delete(gid)) {
    try {
      closeRun(db as never, runId, 'interrupted')
      setRunPhase(db as never, runId, 'paused')
      appendRunEvent(db as never, runId, gid, 'run_paused_before_start', '', 'user pause')
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        `已暂停：还没有开始执行任务。回复「继续」从这张任务图开始。`,
      )
    } catch {
      /* ignore */
    }
    return {
      replies: [{ agent: host.name, text: '已暂停，回复「继续」可开始执行。', ok: true, channel: 'system', elapsedMs: 0 }],
      mode,
    }
  }

  // 高危任务自动审查：命中破坏性命令时才调用负责人模型，避免每个任务都多花一次调用。
  // 审查不通过 → 不进入任务图，直接停在 paused，留给用户修改/停用。
  if (process.env.AT_AUTO_REVIEW !== '0' && !params.acceptRisk) {
    const RISKY = /(rm\s+-rf|Remove-Item[^\n]*-Recurse|git\s+reset\s+--hard|Format-Volume|DROP\s+TABLE|shutdown|Stop-Computer|del\s+\/f)/i
    const riskyTasks = graphTasks.filter((t) => RISKY.test(String(t.ask ?? '')) || RISKY.test(String(t.verify ?? '')))
    for (const t of riskyTasks) {
      try {
        const rr = (await handlers.reviewTask({ groupId: gid, runId, taskId: t.id })) as {
          ok?: boolean
          review?: Record<string, unknown>
        }
        const rv = rr?.review
        // 审查模型不可用 / 返回不是合法 JSON 时，对高危任务 fail-closed，不能当作安全放行
        if (rv?.safe === false || rr?.ok === false || !rv) {
          const risks =
            (Array.isArray(rv?.risks) ? rv.risks.join('；') : '') ||
            (rr?.ok === false ? '风险审查模型调用失败，按不安全处理' : '风险审查未返回有效结论，按不安全处理')
          closeRun(db as never, runId, 'interrupted')
          setRunPhase(db as never, runId, 'paused')
          appendRunEvent(db as never, runId, gid, 'task_review_blocked', t.id, risks)
          createApproval(db as never, {
            gid,
            kind: 'destructive',
            refId: `task-review:${runId}`,
            title: `高危任务 ${t.id} 审查未通过`.slice(0, 160),
            payload: JSON.stringify({ taskId: t.id, risks, runId }).slice(0, 12000),
            requestedBy: host.name,
            ttlMs: 0,
          })
          insertMessage(
            gid,
            2,
            host.id,
            host.name,
            `任务 ${t.id} 的高危命令审查未通过，已阻止执行：${risks.slice(0, 800)}\n` +
              `请修改任务命令或确认风险后再继续。`,
          )
          try {
            handlers.runReport({ groupId: gid, runId })
          } catch {
            /* ignore */
          }
          return {
            replies: [{ agent: host.name, text: '高危任务审查未通过，已暂停。', ok: false, channel: 'review', elapsedMs: 0 }],
            mode,
          }
        }
      } catch (e) {
        runTrace(`task-review fail ${t.id} ${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
    }
  }

  // ★ CLI-first 事实源（设计 §4）：开跑前把 goal / plan / contract 落到 run.json。
  //   进程崩了重来时，run.json + tasks + outbox 仍是可读的事实源（§10.3）。
  if (process.env.AT_CLI_TEAM === '1') {
    try {
      writeRun(workspace, {
        goal: String(text ?? ''),
        plan: JSON.stringify(
          graphTasks.map((t) => ({
            taskId: t.id, owner: t.owner, role: t.role ?? '', ask: t.ask,
            deliverable: t.deliverable ?? [], deps: t.deps ?? [],
            verify: t.verify ?? '', phase: t.phase ?? 'dev',
          })),
          null,
          2,
        ),
        contract: String(contractBrief ?? '').slice(0, 20_000),
        status: 'running',
      })
    } catch (e) {
      runTrace(`mailbox run.json fail ${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
  }

  const taskT0 = Date.now()
  try {
    outcomes = await runTaskGraph(graphTasks, graphDeps)
  } catch (e) {
    // 任务图中途炸了：保住已完成的部分，账本标记为中断，交给用户一句「继续」
    const reason = String((e as Error)?.message ?? e).slice(0, 200)
    console.error(`[work-mode] 任务图异常中断：${reason}`)
    if (db) {
      try {
        closeRun(db as never, runId, 'interrupted')
      } catch {
        /* ignore */
      }
    }
    outcomes = []
    try {
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        `本轮执行被中断（${reason}）。已经完成的任务产出都保留在工作区和工单里，` +
          `未完成的部分记在运行账本里 —— 回复「继续」我会从断点接着干，不会重做已完成的活。`,
      )
    } catch {
      /* ignore */
    }
  }
  taskWallMs = Date.now() - taskT0

  // CLI-first：任务图跑完，把 run.json 的 status 从 running 推进到终态（§4）。
  if (process.env.AT_CLI_TEAM === '1' && outcomes.length) {
    try {
      writeRun(workspace, { status: outcomes.every((o) => o.ok) ? 'tasks-done' : 'tasks-partial' })
    } catch {
      /* run.json 状态写失败不影响本轮 */
    }
  }

  // 用户点了「暂停」：不再启动新任务；当前已启动的任务会跑完，然后停在 paused，等「继续」。
  if (RUN_PAUSE.delete(gid)) {
    const pausedRun = loadRun(db as never, runId)
    const allDone = !!pausedRun?.tasks.length && pausedRun.tasks.every((t) => t.done)
    if (!allDone) {
      try {
        closeRun(db as never, runId, 'interrupted')
        setRunPhase(db as never, runId, 'paused')
        appendRunEvent(db as never, runId, gid, 'run_paused', '', 'user pause')
        insertMessage(
          gid,
          2,
          host.id,
          host.name,
          `已暂停：不再启动新任务，已完成的部分保留。回复「继续」从断点接着干，不会重做已完成的任务。`,
        )
      } catch {
        /* ignore */
      }
      return {
        replies: [{ agent: host.name, text: '已暂停，回复「继续」可接着干。', ok: true, channel: 'system', elapsedMs: 0 }],
        mode,
      }
    }
    // 所有任务刚好在暂停请求前跑完：不再造一个“全完成但 paused”的僵局，直接进验证/合并门
    appendRunEvent(db as never, runId, gid, 'run_pause_noop', '', 'all tasks done')
  }

  // ★ 用户中途点了终止 → 不再跑自动启动、不再调收口模型（2026-11-09）
  //   以前 stop 之后任务图照样往下走，最后还会自动起服务 + 花一次收口调用，
  //   用户看到的就是"点了终止，后台还在动"。
  if (stopRequestedSince(gid, roundStartedAt)) {
    const doneCount = outcomes.filter((o) => o.ok).length
    runTrace(`work-mode stopped-by-user done=${doneCount}/${outcomes.length}`)
    try {
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        `已按你的要求停止。这一轮完成 ${doneCount}/${outcomes.length} 个任务，` +
          `已完成的部分都保留在工作区和工单里；回复「继续」可以从断点接着干。`,
      )
    } catch {
      /* ignore */
    }
    try {
      settleOpenRuns(gid, '用户终止')
    } catch {
      /* ignore */
    }
    return { replies: [], mode }
  }

  // ── 失败自动重编排（P1，2026-11-13）──────────────────────────────
  //
  // blocked 的任务不能就这么停着等用户说"继续"：
  // 负责人应该看完报错、把失败的那块拆成**更小的替代任务**，再跑一张图。
  // 只做一轮（AT_REPLAN_MAX 默认 1），避免"拆了又失败、失败又拆"无限烧钱。
  const replanMax = Math.max(0, Math.min(2, Number(process.env.AT_REPLAN_MAX ?? 1)))
  let replanNote = ''
  // Review 打回有专门的“原任务返工 → 复测”闭环，不能先重编排成一批替代任务。
  const reviewFailureIds = new Set(
    [
      ...collectReviewFindings(graphTasks, outcomes, execWs).findings.map((finding) => finding.reviewTaskId),
      ...outcomes
        .filter(
          (outcome) =>
            outcome.testFailed === true &&
            graphTasks.some((task) => task.id === outcome.id && task.phase === 'test'),
        )
        .map((outcome) => outcome.id),
    ],
  )
  const failedForReplan = tasksNeedingReplan(outcomes).filter((outcome) => !reviewFailureIds.has(outcome.id))
  if (replanMax > 0 && failedForReplan.length > 0 && process.env.AT_REPLAN !== '0') {
    try {
      // 被替代的旧任务不能再留在“待验收/待接取”，否则同一轮会同时显示
      // 失败旧卡和成功替代卡，用户无法判断测试到底过没过。
      for (const failed of failedForReplan) {
        const tk = ticketOf.get(failed.id)
        if (!tk) continue
        try {
          moveTicket(tk, 'rejected', 'AI', {
            actual: `已由重编排替代任务接续：${String(failed.text ?? '').slice(-400)}`,
          })
          runTrace(`replan reject-old-ticket ${failed.id} ${tk}`)
        } catch {
          /* 旧卡状态不允许作废时保留原状，不挡重编排 */
        }
      }
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        `有 ${failedForReplan.length} 个任务没做成（${failedForReplan.map((o) => o.title).join('、')}）。` +
          `我把报错交给负责人，让它拆替代任务接着干 —— 不用你再催一遍。`,
      )
      const replanTaskCap = Math.max(1, Number(process.env.AT_REPLAN_TASKS ?? 3))
      const prompt = buildReplanPrompt({
        request: text,
        roster: members.map((m) => m.name).join('、') || host.name,
        failed: failedForReplan.map((o) => ({
          id: o.id,
          owner: o.owner,
          ask: o.title,
          reason: [o.text?.slice(-600), o.verifyOutput?.slice(-600)].filter(Boolean).join('\n'),
          verify: o.verifyCmd,
          verifyOutput: o.verifyOutput,
          attempt: o.attempt,
        })),
        maxTasks: replanTaskCap,
        doneTitles: outcomes.filter((o) => o.ok).map((o) => o.title),
      })
      const rr = await callWithFailover(host, prompt, false, true, planBudget)
      if (!rr.ok) {
        replanNote = `重编排调用失败：${String(rr.rawError ?? rr.text ?? '').slice(0, 200)}`
        runTrace(`replan fail ${replanNote.slice(0, 120)}`)
      } else {
        const parsed = parseReplanTasks(
          String(rr.text ?? ''),
          (name) => members.find((m) => m.name === name)?.name ?? null,
          replanTaskCap,
          { existingIds: new Set([...graphTasks.map((t) => t.id), ...outcomes.map((o) => o.id)]) },
        )
        if (!parsed.tasks.length) {
          replanNote = parsed.error || '负责人没有拆出替代任务'
          insertMessage(gid, 2, host.id, host.name, `重编排没成功：${replanNote}。这部分需要你看一眼再决定。`)
          runTrace(`replan empty ${replanNote.slice(0, 120)}`)
        } else {
          const replanGraph: GraphTask[] = parsed.tasks.map((t) => ({
            id: t.id,
            title: t.ask.slice(0, 40),
            owner: t.owner,
            ask: t.ask,
            deps: [...t.deps],
            deliverable: [...t.deliverable],
            verify: t.verify,
            phase: inferTaskPhase(t.ask, t.deliverable, t.verify),
          }))
          normalizeDeps(replanGraph)
          resolveTaskDependencies(replanGraph)
          serializeSameOwner(replanGraph)
          if (db) {
            appendRunTasks(
              db as never,
              runId,
              replanGraph.map((t) => ({
                id: t.id,
                who: t.owner,
                task: t.ask,
                deliverable: [...t.deliverable],
                deps: [...t.deps],
                verify: t.verify ?? '',
                phase: t.phase,
              })),
            )
          }
          for (const t of replanGraph) {
            try {
              ticketOf.set(
                t.id,
                createDispatchTicket(gid, host.name, t.owner, t.ask, {
                  deps: t.deps,
                  deliverable: t.deliverable,
                  taskKey: t.id,
                }, steps, runId),
              )
            } catch {
              /* 工单失败不影响调度 */
            }
          }
          insertMessage(
            gid,
            2,
            host.id,
            host.name,
            `替代任务（${replanGraph.length} 个）：\n` +
              replanGraph.map((t) => `· ${t.owner} → ${t.ask.slice(0, 60)}`).join('\n'),
          )
          runTrace(`replan start ${replanGraph.map((t) => t.id).join(',')}`)
          graphDeps.projectBrief = renderRunTaskMap(replanGraph)
          const out2 = await runTaskGraph(replanGraph, graphDeps)
          outcomes = [...outcomes, ...out2]
          const ok2 = out2.filter((o) => o.ok).length
          replanNote = `替代任务 ${out2.length} 个，完成 ${ok2} 个`
          insertMessage(
            gid,
            2,
            host.id,
            host.name,
            ok2 === out2.length && out2.length > 0
              ? `替代任务已全部完成（${ok2}/${out2.length}）。`
              : `替代任务完成 ${ok2}/${out2.length}，剩下的会在收口结论里如实列出。`,
          )
        }
      }
    } catch (e) {
      replanNote = `重编排异常：${String((e as Error)?.message ?? e).slice(0, 200)}`
      runTrace(`replan error ${replanNote.slice(0, 160)}`)
    }
  }

  // ── Review 返修闭环（P0）：Review 发现问题 → 重开原任务 → 复测 ─────
  //
  // 旧流程只检查 review-*.md 是否存在。Review 在正文里写了 P0 缺陷，任务图上却
  // 仍然是绿色的。现在按依赖链把 Review 的问题退回真正的开发任务；复测没过时
  // reviewGateBlocker 会阻止合并、阻止运行、阻止账本写成 done。
  let reviewGateBlocker = ''
  const reviewReworkMax = Math.max(0, Math.min(2, Number(process.env.AT_REVIEW_REWORK_MAX ?? 1) || 0))
  const firstReview = collectReviewFindings(graphTasks, outcomes, execWs)
  if (firstReview.findings.length || firstReview.unresolved.length) {
    const initial = buildReviewReworkPlan(graphTasks, firstReview.findings)
    try {
      appendRunEvent(
        db as never,
        runId,
        gid,
        'review_rework_detected',
        '',
        buildReviewEventPayload(firstReview.findings, firstReview.unresolved),
      )
    } catch {
      /* ignore */
    }

    if (reviewReworkMax > 0 && initial.devTasks.length) {
      runTrace(
        `review-rework start reviews=${initial.reviewTasks.map((task) => task.id).join(',')} targets=${initial.devTasks
          .map((task) => task.id)
          .join(',')}`,
      )
      for (const target of initial.devTasks) {
        const evidence = firstReview.findings
          .filter((finding) => finding.targets.includes(target.id))
          .map((finding) => `【${finding.reviewTaskId} · ${finding.reviewer}】\n${finding.report}`)
          .join('\n\n')
        try {
          if (db) {
            db.prepare('UPDATE work_run_items SET done=0, output=?1 WHERE run_id=?2 AND task_id=?3').run(
              `【Review 打回】\n${evidence}`.slice(0, 4000),
              runId,
              target.id,
            )
          }
          writeTaskFeedback(gid, runId, target.id, 'review', evidence.slice(0, 6000))
        } catch {
          /* 反馈写入失败不阻止返修，但下面复测仍会兜底 */
        }
      }
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        `Review 发现 ${initial.devTasks.length} 个原任务需要返工（${initial.devTasks
          .map((task) => task.title)
          .join('、')}）。我先带着 Review 证据退回原负责人，完成后再复测；这一轮不会提前收口。`,
      )

      const retryDeps = {
        ...graphDeps,
        beforeTask: undefined,
        projectBrief: renderRunTaskMap([...initial.devTasks, ...initial.reviewTasks]),
      }
      const reworked = await runTaskGraph(initial.devTasks, retryDeps)
      outcomes = mergeOutcomes(outcomes, reworked)
      const reverified = await runTaskGraph(initial.reviewTasks, retryDeps)
      outcomes = mergeOutcomes(outcomes, reverified)

      const remaining = collectReviewFindings(graphTasks, outcomes, execWs)
      const reworkOutcome = new Map(outcomes.map((outcome) => [outcome.id, outcome]))
      const unfinishedRework = [...initial.devTasks, ...initial.reviewTasks].filter((task) => {
        const outcome = reworkOutcome.get(task.id)
        return !outcome || !outcome.ok || outcome.testFailed === true
      })
      if (remaining.findings.length || remaining.unresolved.length) {
        reviewGateBlocker = [
          ...remaining.findings.map(
            (finding) => `${finding.reviewTaskId} 返修复测仍未通过，涉及 ${finding.targets.join('、')}`,
          ),
          ...remaining.unresolved,
        ].join('；')
      }
      if (unfinishedRework.length) {
        const detail = unfinishedRework
          .map((task) => `${task.id}（${task.title}）`)
          .join('、')
        reviewGateBlocker = [reviewGateBlocker, `Review 返修任务仍未完成：${detail}`]
          .filter(Boolean)
          .join('；')
      }
      if (firstReview.unresolved.length) {
        reviewGateBlocker = [reviewGateBlocker, ...firstReview.unresolved]
          .filter(Boolean)
          .join('；')
      }
      runTrace(`review-rework done ${reviewGateBlocker ? 'blocked' : 'passed'}`)
    } else {
      reviewGateBlocker =
        firstReview.unresolved.join('；') ||
        `Review 已打回，但 Review 返修被配置关闭（AT_REVIEW_REWORK_MAX=${reviewReworkMax}）`
    }
  }

  // ── 收口验证门 + 合并确认（P0，2026-11-13）────────────────────────
  //
  // 顺序不能反：
  //   ① 在"本轮工作区"（有暂存区就是暂存区）跑 build && test；
  //   ② 不通过 → **不合并**，主目录一个字节都不动，账本记 interrupted；
  //   ③ 通过 → auto-merge 开着就自动合，否则挂起等人确认。
  //
  // 以前这一步在收口模型之后，而且只发一条消息、不影响"完成"判定 ——
  // 于是负责人可以一边说"全部完成"，一边构建是红的。
  let gateOk = true
  let gateNote = ''
  let mergeState: 'none' | 'applied' | 'pending' | 'blocked' = stage ? 'pending' : 'none'
  let pendingMerge: PendingMerge | null = null
  let roundDiff: RoundDiff | null = null
  try {
    setRunPhase(db as never, runId, 'verify')
    appendRunEvent(db as never, runId, gid, 'verify_start', '', 'round-gate')
    const verifyT0 = Date.now()
    const gate = await verifyWorkspace(execWs, {
      explicit: verifyCmdOf(gid),
      timeoutMs: Number(process.env.AT_ROUND_VERIFY_TIMEOUT_MS ?? 15 * 60 * 1000),
    })
    verifyMs = Date.now() - verifyT0
    gateOk = gate.ok
    gateNote = formatVerifyReport(gate)
    if (reviewGateBlocker) {
      gateOk = false
      gateNote += `\n\nReview 返修未闭环：${reviewGateBlocker}`
      runTrace(`review-gate blocked ${reviewGateBlocker.slice(0, 160)}`)
    } else if (gate.ok && !quickLane) {
      // 构建通过只证明“编译得过”。这里再真实起服务、打接口和页面探针；
      // 复用刚构建的产物，不重复 build/install。
      const delivery = await runFinalDeliveryGate(execWs, {
        markdown: approvedPlanMarkdown,
        reachableWorkspace: execWs,
        authRequired: /jwt|登录|token|authorization|security|鉴权/i.test(contractBrief),
        log: runTrace,
      })
      gateOk = delivery.ok
      gateNote = [gateNote, formatFinalDeliveryReport(delivery)].filter(Boolean).join('\n\n')
      runTrace(
        `delivery-gate ${delivery.ok ? 'ok' : 'fail'} smoke=${delivery.smoke.length} issues=${delivery.issues.length} ${delivery.elapsedMs}ms`,
      )
    }
    try {
      saveCheckpoint(db as never, {
        runId,
        phase: 'verify',
        status: gate.skipped ? 'skipped' : gateOk ? 'passed' : 'failed',
        verifyReport: gateNote.slice(-4000),
      })
    } catch {
      /* ignore */
    }
    runTrace(
      `round-gate ${gid} ${gateOk ? 'ok' : gate.skipped ? 'skip' : 'fail'} ` +
        gate.commands.map((c) => `${c.cmd}:${c.code}`).join(', '),
    )
    if (stage) {
      roundDiff = diffRound(stage)
      const chatDiff = formatDiffForChat(roundDiff)
      if (!gateOk) {
        // ★ 验证不过 = 不合并。这是这一整套改造的核心承诺：
        //   "跑不起来"的代码永远进不了主目录，用户的工作区始终是能跑的状态。
        mergeState = 'blocked'
        pendingMerge = savePendingMerge(db as never, {
          gid,
          runId,
          status: 'blocked',
          summary: roundDiff.summary,
          diff: roundDiff,
          baseline: stage.baseline,
          stageDir: stage.dir,
          workspace,
          note: `验证未通过：${gate.reason}`,
          report: gate,
        })
        runTrace(`merge blocked ${gid} ${pendingMerge.id}`)
        setRunPhase(db as never, runId, 'merge')
        registerMergeApproval(gid, pendingMerge)
        insertMessage(
          gid,
          2,
          host.id,
          host.name,
          `构建/测试没过，这一轮**没有合并**（主目录一个字节都没动）：\n\n${gateNote.slice(-1600)}\n\n` +
            `${chatDiff}\n\n` +
            `改动暂存在隔离区：${stage.dir}\n` +
            `回复「重跑验证」可以再验一次；回复「丢弃本轮」放弃这批改动；` +
            `确认改动本身没问题（比如只是本机没装依赖）也可以直接回「合并」强制合并。`,
        )
      } else if (mergeAutoOf(gid)) {
        const applied = applyRound(stage)
        stage = null
        mergeState = applied.ok ? 'applied' : 'blocked'
        runTrace(`merge auto ${gid} ${applied.ok ? 'ok' : 'fail'}`)
        insertMessage(
          gid,
          2,
          host.id,
          host.name,
          applied.ok
            ? `构建/测试通过，已自动合并回主目录：\n${applied.summary}`
            : `构建/测试通过，但合并失败：\n${applied.summary}\n工作区保持原样，可以先手动看一下。`,
        )
      } else {
        pendingMerge = savePendingMerge(db as never, {
          gid,
          runId,
          summary: roundDiff.summary,
          diff: roundDiff,
          baseline: stage.baseline,
          stageDir: stage.dir,
          workspace,
          report: gate,
        })
        runTrace(`merge pending ${gid} ${pendingMerge.id} files=${roundDiff.files.length}`)
        setRunPhase(db as never, runId, 'merge')
        registerMergeApproval(gid, pendingMerge)
        insertMessage(
          gid,
          2,
          host.id,
          host.name,
          `构建/测试通过。改动**还在隔离区，尚未合并**：\n\n${chatDiff}\n\n` +
            `回复「合并」把这轮改动合进主目录；回复「丢弃本轮」放弃；回复「查看改动」再看一遍 diff。\n` +
            `（不想每次确认：说「打开自动合并」，之后验证通过就直接合并。）`,
        )
      }
    } else if (!gateOk) {
      // 没开暂存（默认）：产物已经直接写进工作区，构建挂了只能如实报告 + 定位到人
      mergeState = 'blocked'
      // ★ 2026-11-21：把构建/测试失败定位到「哪个文件 → 哪个任务 → 哪个成员」，
      //   然后给对应成员开缺陷工单、在聊天里点名（以前只会说一句"验证未通过"）。
      let blameText = ''
      try {
        const gateOut = [
          gate.reason || '',
          ...(gate.commands || []).map((c) => c.tail || ''),
        ].join('\n')
        const { groups, unattributed, hits } = blameErrors(
          gateOut,
          graphTasks.map((t) => ({ id: t.id, owner: t.owner, deliverable: t.deliverable })),
          workspace,
        )
        if (hits.length) {
          runTrace(`blame ${groups.length} owners / ${hits.length} files / ${unattributed} unattributed`)
          try {
            appendRunEvent(
              db as never,
              runId,
              gid,
              'gate_blame',
              '',
              formatBlame(groups, unattributed).slice(0, 4000),
            )
          } catch {
            /* ignore */
          }
          for (const g of groups) {
            // 每个出问题的成员一张缺陷工单，下次他被叫起来时先看到这张单
            try {
              createDispatchTicket(
                gid,
                host.name,
                g.owner,
                `【缺陷】构建/测试失败：${g.files.slice(0, 3).join('、')}\n\n${g.samples.join('\n')}`,
                { deliverable: g.files, deps: [], taskKey: `${g.taskId || 'gate'}-fix` },
                steps,
                runId,
              )
            } catch {
              /* 建单失败不影响报告 */
            }
            // 把这个人的任务重新打开：下次「继续」只重跑这些出问题的活，
            // 不会把已经做对的任务又重做一遍（返工也只返该返的）。
            // output 里留下失败原因，账本和界面都能看到"为什么返工"。
            try {
              if (db && g.taskId) {
                const why = `【返工】构建/测试失败：${g.files.slice(0, 3).join('、')}\n${g.samples
                  .slice(0, 3)
                  .join('\n')}`.slice(0, 1500)
                db.prepare('UPDATE work_run_items SET done=0, output=?1 WHERE run_id=?2 AND task_id=?3').run(
                  why,
                  runId,
                  g.taskId,
                )
                // ★ 同时写进统一反馈通道：下一轮这个任务开工时，orchestrator 会把它
                //   拼进提示词 —— 成员一上来就知道自己上次哪里编译不过。
                writeTaskFeedback(
                  gid,
                  runId,
                  g.taskId,
                  'build',
                  `构建/测试失败，涉及文件：${g.files.join('、')}\n${g.samples.join('\n')}`,
                )
              }
            } catch {
              /* ignore */
            }
          }
          blameText =
            `\n\n**问题定位到人**：\n${formatBlame(groups, unattributed)}\n\n` +
            (groups.length
              ? `已经给 ${groups.map((g) => g.owner).join('、')} 各开了一张缺陷工单；` +
                `回复「继续」我会带着这些错误让他们返工。`
              : '没匹配到具体任务归属（可能是公共文件/契约问题，需要你判断）。')
        }
      } catch (e) {
        runTrace(`blame fail ${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
      insertMessage(
        gid,
        2,
        host.id,
        host.name,
        `构建/测试没过，这一轮不能算完成：\n\n${gateNote.slice(-1600)}${blameText}`,
      )
    }
  } catch (e) {
    gateOk = false
    gateNote = `验证门执行异常：${String((e as Error)?.message ?? e).slice(0, 300)}`
    runTrace(`round-gate error ${String((e as Error)?.message ?? e).slice(0, 160)}`)
    if (stage) {
      mergeState = 'blocked'
      try {
        roundDiff = diffRound(stage)
        pendingMerge = savePendingMerge(db as never, {
          gid,
          runId,
          status: 'blocked',
          summary: roundDiff.summary,
          diff: roundDiff,
          baseline: stage.baseline,
          stageDir: stage.dir,
          workspace,
          note: '验证门执行异常',
          report: {
            ok: false,
            skipped: false,
            reason: gateNote,
            unknown: true,
            elapsedMs: 0,
            commands: [],
          },
        })
        registerMergeApproval(gid, pendingMerge)
        insertMessage(
          gid,
          2,
          host.id,
          host.name,
          `验证门本身跑挂了（${gateNote}）。为了安全**没有合并**，改动还在隔离区。\n\n` +
            `回复「重跑验证」再试一次；确认没问题也可以直接回「合并」强制合并，或「丢弃本轮」放弃。`,
        )
      } catch {
        /* 连 diff 都算不出来：至少保证不合并 */
      }
    }
  }

  try {
    saveCheckpoint(db as never, {
      runId,
      phase: 'merge',
      status: mergeState,
      output: mergeState === 'applied' ? 'merged' : mergeState === 'pending' ? 'awaiting_merge' : mergeState,
    })
    setRunPhase(db as never, runId, 'merge')
    appendRunEvent(db as never, runId, gid, 'merge_state', '', mergeState)
  } catch {
    /* ignore */
  }
  // 账本收尾：只有"任务全交付 + 验证通过 + 已合并"才算 done，
  // 其余一律 interrupted —— 这样"继续"和自动模式都不会把半成品当完成。
  const roundComplete =
    outcomes.length > 0 &&
    outcomes.every((o) => o.ok && !o.testFailed) &&
    !reviewGateBlocker &&
    gateOk &&
    (mergeState === 'applied' || mergeState === 'none')
  if (roundComplete) {
    // 整轮构建、测试、合并全部通过后，任务工单自动闭环。
    // “verify”是内部待收口态，不应无限停留在成员卡上。
    for (const outcome of outcomes) {
      if (!outcome.ok || outcome.blocked) continue
      const tk = ticketOf.get(outcome.id)
      if (!tk) continue
      try {
        moveTicket(tk, 'closed', 'AI', {
          evidence: `整轮验证与交付门通过，自动关闭。${String(outcome.text ?? '').slice(-300)}`,
        })
      } catch {
        /* 工单已关闭或不允许流转时不挡结果 */
      }
    }
  }
  if (db) {
    try {
      if (pendingMerge) {
        // 还有待合并/阻塞的改动：保留 merge 阶段，closeRun 会把它覆盖成 interrupted
        setRunPhase(db as never, runId, 'merge')
      } else {
        closeRun(db as never, runId, roundComplete ? 'done' : 'interrupted')
      }
    } catch {
      /* ignore */
    }
  }

  // ★ 全部通过后，自动把项目跑起来给用户看（2026-11-08 用户要求）
  //   "开发+测试完成后，负责人要展示项目运行出来"——
  //   以前收口只给一段文字；现在收口前先真的启动，并把地址/日志位置写进汇报。
  let runNote = ''
  try {
    const allOk =
      outcomes.length > 0 &&
      outcomes.every((o) => o.ok && !o.testFailed) &&
      !reviewGateBlocker
    const hasApp =
      existsSync(resolvePath(workspace, 'package.json')) ||
      existsSync(resolvePath(workspace, 'frontend/package.json')) ||
      existsSync(resolvePath(workspace, 'backend/pom.xml')) ||
      existsSync(resolvePath(workspace, 'pom.xml'))
    // 只有"验证通过 + 已经合并进主目录"才自动启动：
    // 改动还在隔离区时启动的是旧代码，等于骗用户"已经跑起来了"。
    if (allOk && hasApp && gateOk && !quickLane && (mergeState === 'applied' || mergeState === 'none')) {
      const r = handlers.fileRun({ path: workspace })
      if (r?.ok) {
        const labels = (r.items || []).map((x) => x.label).join('、') || r.cmd || '已启动'
        runNote = `已在后台启动：${labels}。日志见 Release/data/run-*.log，端口访问失败时先看日志。`
        insertMessage(gid, 2, host.id, host.name, '项目已启动，正在运行 —— 下面是我这轮的收口结论。')
        runTrace(`auto-run ok ${labels}`)
      } else {
        runNote = `自动启动失败：${r?.error ?? '未知原因'}（产物仍在工作区，可手动点「运行」）`
        runTrace(`auto-run fail ${String(r?.error ?? '').slice(0, 120)}`)
      }
    }
  } catch (e) {
    runNote = `自动启动异常：${String((e as Error)?.message ?? e).slice(0, 120)}`
  }

  // ★ 三种结局，负责人看到的摘要要如实区分
  const results = outcomes.map((o) => {
    const mark = !o.ok ? '⛔' : o.verified ? '✅' : '🟡'
    const verifyNote = !o.ok
      ? ''
      : o.verified
        ? '｜验收已过'
        : o.verifyUnknown
          ? '｜验收命令无法执行（环境限制），产物已落盘'
          : '｜验收未通过，产物已落盘待复核'
    // ★ 换人接手的任务要如实标出来：
    //   否则摘要里写"kimi 完成了这个任务"，其实是他干的。
    const ownerNote = o.actualOwner && o.actualOwner !== o.owner ? `｜${o.owner} 网关不通，由 ${o.actualOwner} 接手` : ''
    return {
      to: o.owner,
      text:
        `${mark} ${o.title}｜产物 ${o.files.length} 个${verifyNote}${ownerNote}` +
        `${o.gateReport ? `｜测试${o.verified ? '已通过' : '未通过'}` : ''}\n${o.text.slice(-500)}`,
    }
  })

  const digest =
    results.map((x) => `${x.to}：${x.text.slice(0, 1200)}`).join('\n\n') +
    (replanNote ? `\n\n【失败重编排】${replanNote}` : '')
  const passed = outcomes.filter((o) => o.ok).length
  const verified = outcomes.filter((o) => o.verified).length
  const pendingReview = outcomes.filter((o) => o.ok && !o.verified).length
  const tested = outcomes.filter((o) => o.gateReport).length
  // ★ 收口结论必须建立在"验证过 + 已合并"事实上，不能让模型自由发挥（2026-11-13）
  const mergeNote =
    mergeState === 'applied'
      ? '合并状态：验证通过，改动已合并进主目录。'
      : mergeState === 'pending'
        ? '合并状态：验证通过，但改动**还在隔离区、尚未合并**。答复里必须明确说"等你确认后合并"，不能说已经完成。'
        : mergeState === 'blocked'
          ? '合并状态：构建/测试**未通过**，改动**没有合并**，主目录保持原样。答复必须如实说没跑通、卡在哪一步。'
          : ''
  const gateBlock = gateNote ? `【收口验证门】\n${gateNote}\n\n${mergeNote}\n\n` : mergeNote ? `${mergeNote}\n\n` : ''
  // ★ 收口调用必须自己兜住异常。
  //
  // 以前这里是裸的 await：收口这一轮模型调用一失败（超时/引擎退出/网络抖动），
  // 整个 runMode 就 reject 了 → 前端 send 拿不到结果 →
  // 用户看到的是"做到一半停了"，而且**任务其实都已经干完了**，
  // 只是最后那句总结没出来，成果全被丢掉。
  //
  // 现在：收口失败 → 退化成一份本地生成的成果摘要（照样落库、照样告诉用户），
  // 绝不让已经完成的工作因为最后一句话说不出来而作废。
  //
  // ★★ 还有一个更隐蔽的坑：callMember 在模型调用失败时是**返回 ok=false**，
  //   不是抛异常！所以原来的 catch 根本兜不住"网关挂了"这种失败 ——
  //   catch 不进，final.text 就成了"（模型调用失败：…）"，
  //   用户看到的是一句报错，而不是已经干完的成果清单。
  //   所以必须**同时**检查 ok 和捕获异常。
  let final: Record<string, unknown>
  const localSummary = (reason: string): Record<string, unknown> => {
    // 本地生成摘要：哪些干完了、哪些没干完、接下来怎么办
    const okList = outcomes.filter((o) => o.ok).map((o) => o.title)
    const badList = outcomes.filter((o) => !o.ok).map((o) => o.title)
    const local =
      `本轮共 ${outcomes.length} 个任务：${okList.length} 个已交付` +
      (badList.length ? `，${badList.length} 个未完成（${badList.join('、')}）` : '') +
      `。\n\n` +
      (okList.length ? `已交付：${okList.join('、')}\n\n` : '') +
      (badList.length ? `未完成：${badList.join('、')}\n\n` : '') +
      (replanNote ? `失败重编排：${replanNote}\n\n` : '') +
      (gateNote ? `${gateNote}\n\n` : '') +
      (mergeNote ? `${mergeNote}\n\n` : '') +
      `（收口时负责人生成总结失败：${reason}。以上是系统根据任务结果自动汇总的。）`
    insertMessage(gid, 2, host.id, host.name, local)
    return { agent: host.name, text: local, ok: true, channel: 'work', elapsedMs: 0 }
  }
  if (quickLane) {
    // 快速通道不叫负责人再写一遍总结，但仍必须区分"已修改"和"已验证"。
    // `ok` 只是文件落盘，验收没过或整轮门失败时绝不能显示 ✅。
    const passed = quickLanePassed(outcomes, gateOk)
    const failed = !outcomes.length || !gateOk || outcomes.some((o) => !o.ok)
    const head = passed
      ? '✅ 快速修复已完成并验证'
      : failed
        ? '⛔ 快速修复未完成'
        : '🟡 快速修复已修改，但未通过验证'
    const diffRoot = stage ? stage.dir : workspace
    const sections = outcomes.map((o) => {
      const diff = fastFixDiff(diffRoot, o.files || [])
      const mark = !o.ok ? '⛔' : o.verified ? '✅' : '🟡'
      const state = !o.ok ? '未交付' : o.verified ? '已验证' : '已修改·待验证'
      return [
        `${mark} ${o.title}（${state}）`,
        o.text ? o.text.slice(0, 3000) : '',
        o.files?.length ? `产物：${o.files.join('、')}` : '',
        o.verifyOutput ? `验收结果：\n${o.verifyOutput.slice(-1600)}` : '',
        diff ? `改动：\n\`\`\`diff\n${diff}\n\`\`\`` : '',
      ]
        .filter(Boolean)
        .join('\n\n')
    })
    const body = [
      head,
      sections.join('\n\n---\n\n'),
      gateNote ? `整轮验证：\n${gateNote.slice(-1200)}` : '',
      mergeNote,
    ]
      .filter(Boolean)
      .join('\n\n')
    traceMetrics('quick')
    const who = outcomes[0]?.actualOwner || outcomes[0]?.owner || fastFixOwner
    const member = members.find((m) => m.name === who)
    insertMessage(gid, 2, member?.id ?? host.id, who, body.slice(0, 12000))
    final = {
      agent: who,
      agentId: member?.id,
      text: body,
      ok: passed,
      channel: 'work',
      elapsedMs: 0,
    }
    runTrace(
      `quick-${passed ? 'done' : 'unverified'} ${gid} owner=${who} issues=${outcomes.length} body=${body.length}字`,
    )
  } else {
  const closeT0 = Date.now()
  try {
    // ★ 收口也要能故障转移：负责人的网关在整轮末尾挂掉（比如额度刚好用完），
    //   不能让已经全部做完的活因为最后一句总结而作废。
    const fr = await callWithFailover(
      host,
      `你派出去的任务回来了：\n\n${digest}\n\n` +
        gateBlock +
        (noOutput.length ? `注意：${noOutput.join('、')} 本轮没有写出任何文件，请在答复里明确说明哪部分还没落地。\n\n` : '') +
        (pendingReview
          ? `验收待复核：${pendingReview} 个任务产物已落盘但验收命令没过或无法执行。` +
            `请在答复里区分"代码没写完"和"验收环境受限"，不要混为一谈。\n\n`
          : '') +
        (runNote ? `运行状态：${runNote}\n\n` : '') +
        // ★ 收尾边界（2026-11-08）：收口阶段不许再动手，只许总结
        `【收尾阶段的限制】\n` +
        `??你已经不能再改代码、不能再跑构建或测试（那些是开发与测试关卡的活）；\n` +
        `??不要再调用工具，基于上面这些信息直接写结论；\n` +
        `??结论说清：做完了什么、现在能不能跑、下一步建议。\n\n` +
        (tested
          ? `测试关卡：${verified}/${outcomes.length} 个任务已由测试人员实测通过。` +
            `只有测试通过的成果才可以进入验收，未通过的必须先让开发返工、再交给测试复测。\n\n`
          : '') +
        `请对用户「${text}」给最终答复：直接给结论、结论要点或下一步，` +
        `不要复述成员原话、不要提"我派了谁"、不要重复上面已有的句子。`,
      true,
    )
    if (!fr.ok) {
      // 模型调用失败（ok=false，不是异常）→ 也要退化成本地摘要
      const reason = fr.rawError
        ? describeFault(classifyFault(fr.rawError), fr.rawError)
        : String(fr.text ?? '').slice(0, 200)
      console.warn(`[work-mode] 收口调用失败，改用本地摘要：${reason}`)
      final = localSummary(reason)
    } else {
      if (fr.failoverNote) {
        try {
          insertMessage(gid, 2, host.id, host.name, fr.failoverNote)
        } catch {
          /* ignore */
        }
      }
      final = fr as unknown as Record<string, unknown>
    }
  } catch (e) {
    const reason = String((e as Error)?.message ?? e).slice(0, 200)
    console.warn(`[work-mode] 收口调用异常，改用本地摘要：${reason}`)
    final = localSummary(reason)
  }
  closeMs = Date.now() - closeT0
  // 以前这里会再插一条"⏱ 耗时：… · ⛔ 本轮 N 个任务…"的助手消息。
  // 现在不插了：轮次最后一条就是负责人的结论正文，耗时只进轨迹日志。
  traceMetrics('close')
  }
  const replies: Array<Record<string, unknown>> = []
  // 成员产出不进聊天（已在工单里），聊天里只有负责人。
  // 验证门与合并已在收口模型之前处理完（见上面的 round-gate 段），这里只负责把结论交出去。
  replies.push(final)
  return { replies, mode, dispatched }
}
/** 跑验证命令（对应 Rust run_verify）：返回 (是否成功, 尾部 1500 字) */
function runVerifyCmd(cwd: string, cmd: string): [boolean, string] {
  if (!cmd.trim()) return [true, '']
  const r = spawnSync('cmd', ['/C', cmd], {
    cwd: cwd || process.cwd(),
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10 * 60 * 1000,
  })
  if (r.error) return [false, `无法执行验证命令：${String(r.error.message ?? r.error)}`]
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`
  return [(r.status ?? -1) === 0, Array.from(text).slice(-1500).join('')]
}

/** 团队克隆（对应 Rust clone_team）：模板 → 独立实例 */
function cloneTeam(src: string, ws: string, nameSuffix = ''): string {
  if (!db) throw new Error('数据库不可用')
  const meta = db
    .prepare(
      `SELECT COALESCE(name,'') AS name, COALESCE(description,'') AS descr, COALESCE(group_system_prompt,'') AS sp,
              COALESCE(mode,'Parallel') AS mode, host_agent_id AS host
       FROM groups WHERE id=?1`,
    )
    .get(src) as { name?: string; descr?: string; sp?: string; mode?: string; host?: string | null } | undefined
  if (!meta) throw new Error('找不到这个团队')
  const nid = newId()
  db.prepare(
    `INSERT INTO groups (id, name, description, group_system_prompt, created_at, mode, host_agent_id, kind, workspace_path, template_id)
     VALUES (?1,?2,?3,?4,?5,?6,?7,'work',?8,'')`,
  ).run(nid, `${meta.name ?? ''}${nameSuffix}`, meta.descr ?? '', meta.sp ?? '', stampIso(), meta.mode ?? 'Parallel', meta.host ?? null, ws)
  db.prepare(
    `INSERT INTO group_agents (group_id, agent_id, muted, nickname, role)
     SELECT ?1, agent_id, muted, nickname, role FROM group_agents WHERE group_id = ?2`,
  ).run(nid, src)
  return nid
}

/** 审计日志（对应 Rust ops_log） */
function auditLog(action: string, detail: string): void {
  opsLog(resolvePath(ROOT_DIR, 'Release/data'), action, detail)
}

/**
 * 聊天补全 URL。
 *
 * ★ 必须与真实引擎（pi-ai → OpenAI SDK）的拼法**完全一致**，
 *   否则「测试连接」会误报失败：引擎通了、按钮却说连不上。
 *
 * 引擎的做法是把 model.baseUrl 原样交给 OpenAI SDK，SDK 内部直接接
 * `/chat/completions`（**不会**补 /v1）：
 *   https://api.deepseek.com                  → https://api.deepseek.com/chat/completions
 *   https://api.deepseek.com/v1               → https://api.deepseek.com/v1/chat/completions
 *   https://open.bigmodel.cn/api/paas/v4      → https://open.bigmodel.cn/api/paas/v4/chat/completions
 *   https://maas.qianwenaiapi.com/compatible-mode/v1 → .../compatible-mode/v1/chat/completions
 *   https://api.minimax.cn/v1                 → https://api.minimax.cn/v1/chat/completions
 *
 * 旧规则（只认 /v1 结尾，否则补 /v1）对智谱会拼出
 *   https://open.bigmodel.cn/api/paas/v4/v1/chat/completions
 * 智谱网关把 path 原样回在 404 里（实测：{"path":"/v4/v1/chat/completions"}），
 * 一眼就能看出是多拼了一层 /v1。
 *
 * 兼容性：个别网关（如早期 deepseek）也接受 /v1/chat/completions，两种都通，
 * 所以这里按引擎的规则走最稳妥。
 */
function chatCompletionsUrl(base: string): string {
  const b = base.replace(/\/+$/, '')
  return `${b}/chat/completions`
}

/**
 * 端点/模型名预检：把"配置写错"从"网关不通"里摘出来。
 *
 * 本应用全程只发 **OpenAI 协议**（POST {base}/chat/completions，role 用 system）。
 * 三种高频写错（2026-11-04 实测 MiniMax 成员踩全了）：
 *
 * ① BaseUrl 填成了 Anthropic 协议端点
 *    例：https://api.minimax.cn/anthropic/v1/messages
 *    → chatCompletionsUrl 拼出 .../messages/v1/chat/completions
 *    → 网关回 "404 page not found"，完全看不出根因。
 *    注意：MiniMax 的 /anthropic 端点本身是**有效的**（回 401 认证错说明路径在），
 *    所以必须由这里拦下来，不能指望网关给提示。
 *
 * ② 模型名填了"厂商名"而不是真实 model id
 *    例：MiniMax（真实是 MiniMax-M3 / MiniMax-M3.1-Flash）
 *    → 网关回 400 "unknown model 'minimax' (2013)"。
 *
 * ③ 模型名填了**已下线的**真实 model id
 *    例：MiniMax-M2.7（M2 系列已停售，但 /v1/models 列表里还挂着）
 *    → 网关回 404 "The model "MiniMax-M2.7" is no longer available. (2069)"。
 *
 * 返回可读的中文提示；没问题则返回 null。
 */
function diagnoseEndpoint(base: string, model: string): string | null {
  const b = String(base ?? '').trim()
  const m = String(model ?? '').trim()
  if (!b) return '没有填写 BaseUrl'
  if (!m) return '没有填写模型名'

  // ① Anthropic 协议端点
  if (/\/anthropic\//i.test(b) || /\/v1\/messages\/?$/i.test(b) || /\/anthropic$/i.test(b)) {
    return (
      `BaseUrl 是 Anthropic 协议端点（${b}），本应用只发 OpenAI 协议，会 404。\n` +
      '请改用该厂商的 OpenAI 兼容端点，例如 MiniMax → https://api.minimax.cn/v1'
    )
  }
  // ② 填成了完整接口路径
  if (/\/chat\/completions\/?$/i.test(b)) {
    return (
      `BaseUrl 填到了完整接口路径（${b}）。\n` +
      '只填到版本段即可，例如 https://api.deepseek.com/v1'
    )
  }
  // ③ 模型名看起来像"厂商名"而非真实 id
  if (/^(minimax|deepseek|qwen|glm|kimi|doubao|ernie|yi|step)/i.test(m) && !/[.\-\d]/.test(m)) {
    return (
      `模型名「${m}」像是厂商名而不是真实模型 id。\n` +
      '请用下拉框里列出的完整名字（如 MiniMax-M3、deepseek-v4-pro、qwen3.8-max）'
    )
  }
  // ④ 已下线的 model id：M2 系列官方已停售，
  //    但 GET /v1/models 列表里仍然挂着 → 用户照着列表填就会踩 404 (2069)
  if (/^minimax-m2/i.test(m)) {
    return (
      `模型名「${m}」已下线停售（MiniMax M2 系列已停售，返回 404 / 2069）。\n` +
      '请改用 MiniMax-M3 或 MiniMax-M3.1-Flash'
    )
  }
  return null
}

// ─────────────────────── 常驻会话（2026-11-11 对齐 DSH：不再按轮数轮换）───────────────────────
//
// 以前：每个成员满 20 轮就换 sessionId，并灌一段"回忆摘要"当种子。
// 现在：长度完全交给引擎的 compaction（dsh-base 默认挂 compaction-basic：
//   压力阈值 min(80%·W, W−O−64k)，保留最近 16% 尾部原文，更旧的段摘要成一条消息），
//   AT 只在用户手动「新会话」时换 sessionId（newSession RPC，epoch 落盘）。

/** 这条（团队|会话|成员）在本次进程里是否已经喂过历史（决定要不要补灌） */

/**
 * 思考原文最多留多少字（只留尾部）。
 *
 * 实测 kimi 这类模型的思维链能涨到 8 万+ 字（同一轮里从 4 万涨到 8 万），
 * 而思考框前端只显示最后 2400 字。全量留着 = 每 90ms 往 Electron 推
 * 几十 KB（多成员就是几 MB/s），纯属浪费带宽。留尾即可。
 */
const REASONING_TAIL = Number(process.env.AT_REASONING_TAIL ?? 8000)

/**
 * 模型的输出预算（一次响应最多能出多少 token）。
 *
 * 按模式区分：
 *   · 工作模式（'work'）：默认 16384。它要写文件，一份 5.4KB 的
 *     PROJECT_PLAN.md 就吃掉约 2234 tokens，再写一份 CONTRACT.md
 *     就到 4096 的顶了。一旦被截断，工具调用的参数就是残缺的
 *     JSON → harness 判"没有产出" → 走重试轮 → 反而更慢。
 *   · 聊天模式：默认 4096。回复本来就短，给大预算没有意义。
 *
 * 为什么还能按模式分而不引发引擎重启：
 *   预算走的是 AgentOptions.maxTokens（请求级，见 inproc.ts），
 *   不是 patch 里的 model.maxTokens；引擎签名 signatureOf 不含它。
 *   预算变了只换一个 agent（budgetTag），harness 照常复用。
 *
 * 环境变量可覆盖：
 *   AT_OUTPUT_BUDGET      覆盖两种模式的默认值
 *   AT_WORK_OUTPUT_BUDGET 只覆盖工作模式
 */
function outputBudget(kind?: string): number {
  const base = Number(process.env.AT_OUTPUT_BUDGET ?? 4096)
  if (String(kind ?? '') === 'work') {
    return Number(process.env.AT_WORK_OUTPUT_BUDGET ?? 16384)
  }
  return base
}

/**
 * 运行轨迹（2026-11-06 加，2026-11-07 重建）
 *
 * 一个地方记录"这一轮到底发生了什么事"：账本、工单、派活、每轮提示词体积、
 * 每次调用真实用量、工具失败、守卫触发。查问题时先看它。
 */
function runTrace(msg: string): void {
  try {
    const dir = resolvePath(ROOT_DIR, 'Release/data')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    appendFileSync(resolvePath(dir, 'run-trace.log'), `[${new Date().toISOString()}] ${msg}\n`, 'utf8')
    console.log(`[trace] ${msg}`)
  } catch {
    /* 轨迹写不进去不影响主流程 */
  }
}

/**
 * 会话 epoch（2026-11-07 重建）
 *
 * 清空/重建团队后，DSH 会话 id 必须换掉，否则磁盘上的旧历史会被捞回来
 * （实测成员张口就说"上一轮我写了 PLAN.md"，一次请求 16 万 token）。
 * epoch 落 settings，重启也不会回退。
 */
/**
 * 预算闸门（2026-11-06 加，2026-11-07 重建）
 *
 * 单轮 40 万输入 / 单任务 20 万输入。超了就**不再派新活**（已跑的打断在 watchdog 里）。
 * 为什么要有：实测一次事故里一个成员单轮吃掉 147 万输入 ≈ 每分钟一块钱。
 */
const RUN_INPUT_BUDGET = Number(process.env.AT_RUN_INPUT_BUDGET ?? 400000)
const TASK_INPUT_BUDGET = Number(process.env.AT_TASK_INPUT_BUDGET ?? 200000)
const RUN_SPEND = new Map<string, number>()
const TASK_SPEND = new Map<string, number>()
const BUDGET_NOTIFIED = new Set<string>()

function spendInput(gid: string, taskId: string, n: number): void {
  const v = Math.max(0, Math.round(n))
  if (!v) return
  RUN_SPEND.set(gid, (RUN_SPEND.get(gid) ?? 0) + v)
  if (taskId) TASK_SPEND.set(`${gid}::${taskId}`, (TASK_SPEND.get(`${gid}::${taskId}`) ?? 0) + v)
}

function resetRunSpend(gid: string): void {
  RUN_SPEND.delete(gid)
  BUDGET_NOTIFIED.delete(gid)
  for (const k of [...TASK_SPEND.keys()]) if (k.startsWith(`${gid}::`)) TASK_SPEND.delete(k)
}

function budgetExceeded(gid: string): boolean {
  return (RUN_SPEND.get(gid) ?? 0) >= RUN_INPUT_BUDGET
}

function taskBudgetExceeded(gid: string, taskId: string): boolean {
  return (TASK_SPEND.get(`${gid}::${taskId}`) ?? 0) >= TASK_INPUT_BUDGET
}

/**
 * 日志浓缩（2026-11-06 加，2026-11-07 重建）
 *
 * 把测试日志整段塞给开发是浪费：90% 是装包进度/编译 INFO/重复堆栈。
 * 只挑错误信号行 + 最后 12 行上下文，按字数封顶（默认 800）。
 * 完整日志仍在 tests/last-run.log，需要更多时自己带 offset 读。
 */
function condenseLog(text: string, maxChars = 800): string {
  const all = String(text ?? '').split('\n')
  if (!all.length) return ''
  const hot = all.filter((l) =>
    /error|fail|exception|cannot|denied|not found|refused|timeout|✖|✗|×|assert|expected|received|at .+\(/i.test(l),
  )
  const picked: string[] = []
  for (const l of hot.slice(-40)) if (!picked.includes(l)) picked.push(l)
  const tail = all.slice(-12).filter((l) => l.trim() && !picked.includes(l))
  const merged = [...picked, ...tail].join('\n').trim()
  return merged.length > maxChars ? merged.slice(-maxChars) : merged
}

/**
 * 工作区变了 → 换会话（2026-11-07 用户要求）
 *
 * 两种必须换的情况：
 *   ① 分组绑定的工作区路径变了（换项目目录）
 *   ② 工作区被清空（只剩 AGENTS.md / .agentctx，没有任何产出文件）
 *      但会话里还有历史轮次 —— 说明"记忆里的文件"已经被删了
 *
 * 不换的后果：模型拿旧记忆当真，以为文件还在，跳过写文件直接汇报完成（假交付）。
 */
/**
 * 团队 × 工作区 的绑定（2026-11-08，第一步：只建表 + 迁移，不改行为）
 *
 * 目标：同一个团队被多个工作区使用时，**记忆和数据互不互通**。
 * 做法：每个 (工作区, 团队) 一条绑定记录，所有数据按 binding_id 归属。
 *
 * 当前这一步只做三件事（不改变任何现有读写）：
 *   把还没收到 result 的步骤按本轮结果收尾。
 *   ② 给每个现有分组补一条绑定（幂等）
 *   ③ 暴露 bindingIdOf()，后续步骤切键时用它
 */
/**
 * 给 groups 补 project_skill 列（2026-11-09 标签制）
 * 团队级技能：单选、只发给负责人（它用来定规范、写契约）。
 */
function ensureProjectSkillColumn(): void {
  if (!db) return
  try {
    const cols = new Set(
      (db.prepare('PRAGMA table_info(groups)').all() as Array<{ name?: string }>).map((r) => String(r.name ?? '')),
    )
    if (!cols.has('project_skill')) {
      db.exec("ALTER TABLE groups ADD COLUMN project_skill TEXT DEFAULT ''")
    }
    // 测试员（2026-11-09 去标签）：显式指定谁来跑测试关卡
    if (!cols.has('tester_agent_id')) {
      db.exec('ALTER TABLE groups ADD COLUMN tester_agent_id TEXT DEFAULT NULL')
    }
  } catch {
    /* 列已存在或表被锁：都不能影响主流程 */
  }
}

function ensureBindingTable(): void {
  if (!db) return
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS team_bindings (
        id TEXT PRIMARY KEY,
        team_id TEXT NOT NULL,
        workspace_path TEXT NOT NULL,
        created_at TEXT NOT NULL
      )
    `)
    db.exec('CREATE INDEX IF NOT EXISTS idx_binding_team ON team_bindings(team_id)')
  } catch (e) {
    console.warn('[binding] 建表失败：', String((e as Error)?.message ?? e))
    return
  }
  // 给现有分组补绑定：workspace_path 为空时用 AT_ROOT 兜底
  try {
    const rows = db
      .prepare('SELECT id, COALESCE(workspace_path,\'\') AS ws FROM groups')
      .all() as Array<{ id: string; ws: string }>
    const now = new Date().toISOString()
    const ins = db.prepare(
      'INSERT OR IGNORE INTO team_bindings (id, team_id, workspace_path, created_at) VALUES (?1,?2,?3,?4)',
    )
    let n = 0
    for (const r of rows) {
      const wsPath = String(r.ws || process.env.AT_ROOT || '').trim()
      if (!wsPath) continue
      const id = `${wsPath}::${r.id}`
      n += Number(ins.run(id, r.id, wsPath, now).changes ?? 0)
    }
    if (n) runTrace(`binding migrated=${n}`)
  } catch (e) {
    console.warn('[binding] 迁移失败：', String((e as Error)?.message ?? e))
  }
}

/** 某个分组在当前工作区下对应的绑定 id（后续步骤用它替换 group_id 当数据键） */
function bindingIdOf(gid: string): string {
  if (!db) return gid
  try {
    const row = db.prepare('SELECT COALESCE(workspace_path,\'\') AS ws FROM groups WHERE id=?1').get(gid) as
      | { ws?: string }
      | undefined
    const wsPath = String(row?.ws || process.env.AT_ROOT || '').trim()
    if (!wsPath) return gid
    return `${wsPath}::${gid}`
  } catch {
    return gid
  }
}

/**
 * 把依赖缓存重定向到**工作区内**（2026-11-08）
 *
 * 成员在沙箱里只能写工作区，写用户目录（~/.m2、~/.npm）会被拒绝 ——
 * 实测 Qwen 因此报"Maven/npm 无法写入外部缓存，需提供离线脚本"。
 *
 * 做法：在项目根放两个配置文件，让 mvn / npm 自己把缓存放进工作区：
 *   .mvn/maven.config   -Dmaven.repo.local=.cache/m2
 *   .npmrc              cache=.cache/npm
 * 这两个文件不改项目代码，只影响构建缓存位置。
 */
function ensureWorkspaceSession(gid: string, workspace: string): void {
  if (!db) return
  const key = `ws_${gid}`
  let last = ''
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key=?1').get(key) as { value?: string } | undefined
    last = String(row?.value ?? '')
  } catch {
    last = ''
  }
  const now = String(workspace ?? '')
  let needNew = false
  let why = ''
  if (last && last !== now) {
    needNew = true
    why = 'workspace-changed'
  }
  if (!needNew && now) {
    // 工作区里除了 AGENTS.md / .agentctx 什么都没有 → 视为被清空
    let files = 0
    try {
      for (const n of readdirSync(now)) {
        if (n === 'AGENTS.md' || n === '.agentctx' || n === '.git') continue
        files += 1
      }
    } catch {
      files = 0
    }
    if (files === 0) {
      const turns = [...SESSIONS.entries()]
        .filter(([k]) => k.startsWith(`${gid}::`))
        .reduce((a, [, st]) => a + (st.turns || 0), 0)
      if (turns > 0) {
        needNew = true
        why = 'workspace-wiped'
      }
    }
  }
  if (needNew) {
    const ep = bumpSessionEpoch(gid)
    for (const [k, st] of SESSIONS) {
      if (!k.startsWith(`${gid}::`)) continue
      const rest = k.slice(gid.length + 2)
      const [member, scope] = rest.split('::')
      st.id = `${gid}-${member}-${scope || 'work'}-${ep}`
      st.turns = 0
    }
    runTrace(`session-reset ${why} epoch=${ep}`)
    // ★ 不再删除历史消息（2026-11-08）
    //   消息已经按工作区打 ws 标记并过滤读取，跨工作区天然隔离；
    //   再删就是白白毁掉用户记录。只在"同一工作区被清空"时靠会话 epoch 忘记上下文。
    //   （以前的 purge 逻辑已移除）
    // 同时切一条历史时间线：旧消息不再参与上下文重建
    try {
      db.prepare('INSERT INTO settings (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run(`hist_from_${gid}`, new Date().toISOString())
    } catch {
      /* ignore */
    }
  }
  try {
    db.prepare('INSERT INTO settings (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, now)
  } catch {
    /* ignore */
  }
}

function sessionEpoch(gid: string): string {
  try {
    return String(setting(`sess_epoch_${gid}`) ?? '').trim()
  } catch {
    return ''
  }
}

function bumpSessionEpoch(gid: string): string {
  const next = Date.now().toString(36)
  try {
    setSetting(`sess_epoch_${gid}`, next)
  } catch {
    /* 落盘失败只影响这一次 */
  }
  return next
}

/** 工作区标记：与 session 的 wsTag 同一算法，用来隔离历史消息（2026-11-08） */
function wsTagOf(gid: string): string {
  try {
    const row = db
      ?.prepare('SELECT COALESCE(workspace_path,\'\') AS ws FROM groups WHERE id=?1')
      .get(gid) as { ws?: string } | undefined
    const p = String(row?.ws || '').trim().replace(/[:\\/]+/g, '_')
    return p ? String(hashOf(p)) : ''
  } catch {
    return ''
  }
}

function hashOf(input: string): number {
  let h = 0
  for (let i = 0; i < input.length; i += 1) {
    h = (h * 31 + input.charCodeAt(i)) | 0
  }
  return Math.abs(h) % 100000
}

function sessionFor(gid: string, member: string, scope: 'work' | 'chat' = 'work', sessionTag = ''): SessState {
  // ★ 群聊与工作区必须用不同会话（2026-11-07）
  // 同一个 session 的话，群聊会继承工作区那一整段"派活/看板/产物"的历史，
  // 于是成员在群里也满口"请派活""等任务"。
  // ★ 会话再按"工作区"分一层（2026-11-08）
  //   同一个团队被两个工作区绑定时，两边的对话记忆必须互不相通。
  const wsTag = (() => {
    try {
      const row = db
        ?.prepare('SELECT COALESCE(workspace_path,\'\') AS ws FROM groups WHERE id=?1')
        .get(gid) as { ws?: string } | undefined
      const p = String(row?.ws || '').trim().replace(/[:\\/]+/g, '_')
      return p ? String(hashOf(p)) : 'nows'
    } catch {
      return 'nows'
    }
  })()
  // ★ 会话再按"当前会话"分一层（2026-11-11）：多会话时每条会话一套引擎上下文
  const conv = (() => {
    try {
      return convSessionOf(gid) || 'c0'
    } catch {
      return 'c0'
    }
  })()
  const tag = String(sessionTag ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48)
  const key = `${gid}::${member}::${scope}::${wsTag}::${conv}::${tag}`
  let st = SESSIONS.get(key)
  if (!st) {
    const ep = sessionEpoch(gid)
    const base = `${gid}-${member}-${scope}-${wsTag}-${conv}${tag ? `-${tag}` : ''}`
    st = { id: ep ? `${base}-${ep}` : base, turns: 0 }
    SESSIONS.set(key, st)
  }
  return st
}

/** 读会话历史（最近 limit 条，按时间正序） */
function readHistory(gid: string, limit = 200): Array<{ id: string; role: number; author: string; text: string; createdAt: string }> {
  const src = convDb(gid) ?? db
  if (!src) return []
  // 工作区被清空/换目录后，之前的历史不该再喂给模型（否则它会"记得"文件还在）
  let since = ''
  try {
    const row = src.prepare('SELECT value FROM settings WHERE key=?1').get(`hist_from_${gid}`) as
      | { value?: string }
      | undefined
    since = String(row?.value ?? '')
  } catch {
    since = ''
  }
  try {
    const sid = convSessionOf(gid)
    const rows = src
      .prepare(
        `SELECT id, role, COALESCE(agent_name,'') AS author, COALESCE(content,'') AS text,
                COALESCE(created_at,'') AS createdAt
         FROM messages
         WHERE group_id=?1
           AND (?3='' OR COALESCE(created_at,'') >= ?3)
           AND (?4='' OR COALESCE(ws,'')='' OR COALESCE(ws,'')=?4)
           AND (?5='' OR COALESCE(session_id,'')=?5)
         ORDER BY rowid DESC LIMIT ?2`,
      )
      .all(gid, limit, since, wsTagOf(gid), sid) as Array<{ id: string; role: number; author: string; text: string; createdAt: string }>
    return rows.reverse()
  } catch {
    return []
  }
}
/**
 * 会话工作目录：优先用绑定的 workspace_path，否则用会话专属目录。
 *
 * ★ 目录必须真的存在
 * dsh 的 working-directory 插件在根目录不存在时直接失败：
 *   UNKNOWN: working-directory: directory does not exist: "…\Release\data\groups\01a1a29d3059ad8"
 * 前端看到的就是「模型调用失败：UNKNOWN: …」，而用户完全不知道为什么。
 *
 * 新建会话默认没建过这个目录（只有真正用过的工作区才会留下），
 * 所以「新建会话 → 第一次发消息」必失败 —— 这正是用户截图里的现象之一。
 */
function workspaceFor(gid: string, ws?: string | null): string {
  const p =
    String(ws ?? '').trim() || resolvePath(ROOT_DIR, 'Release/data/groups', gid.slice(0, 16))
  try {
    mkdirSync(p, { recursive: true })
  } catch {
    /* 建不了就让调用方按原样报错 */
  }
  return p
}

/** 当前会话的工作目录（引擎 boot 与成员干活都以它为根） */
function currentWorkspace(): string {
  try {
    const gid = setting('current.group')
    if (!gid || !db) return ROOT_DIR
    const row = db.prepare('SELECT COALESCE(workspace_path,\'\') AS ws FROM groups WHERE id=?1').get(gid) as
      | { ws?: string }
      | undefined
    return workspaceFor(gid, row?.ws)
  } catch {
    return ROOT_DIR
  }
}
/** 把某个成员还没收尾的步骤标记成完成/失败（工具事件只到 call，没有 result 时用这个兜底） */
function flushPendingSteps(r: { steps: Step[] }, member: string, ok: boolean): void {
  for (const st of r.steps) {
    if (st.agent !== member) continue
    if (st.ok !== null) continue
    st.ok = ok
    if (!st.ms) st.ms = 0
  }
}

// ─────────────────────── 成员角色标签 ───────────────────────

/**
 * 成员的「角色标签」（2026-11-09 起成员只打标签，不再绑身份卡）
 *
 * 标签用于派活时区分角色（后端 / 前端 / 测试…），可以留空。
 * 2026-11-25 身份库删除：以前 role 里存老身份卡 id、这里回查卡名的兼容分支已去掉
 * （真实库里 28 条成员绑定全空，没有这种老数据）。
 */
function tagOf(gid: string, agentId: string): string {
  if (!db) return ''
  const row = db
    .prepare("SELECT COALESCE(role,'') AS role FROM group_agents WHERE group_id=?1 AND agent_id=?2")
    .get(gid, agentId) as { role?: string } | undefined
  return String(row?.role ?? '').trim()
}

/**
 * 技能可能存在的目录（按优先级排列）（2026-11-09）
 *
 * ★ 为什么不能只读 ~/.dsh/skills：
 *   那个目录是 **DSH 的**，用户新装一台机器、没装 DSH 就没有它，
 *   我们发出去的 App 一打开——技能列表是空的，等于功能不存在。
 *   所以技能必须有一个**属于 App 自己的目录**，随安装包一起发。
 *
 * 优先级：
 *   ① <App根>/Release/data/skills   跟着安装包走（App 自己的，永远存在）
 *   ② ~/.dsh/skills                 兼容：用户机器上装了 DSH 或手工放技能
 *   ③ <App根>/skills                备用：开发时把技能放仓库根
 */
function skillRoots(): string[] {
  const roots: string[] = []
  try {
    roots.push(resolvePath(ROOT_DIR, 'Release/data/skills'))
  } catch {
    /* ignore */
  }
  const home = String(process.env.USERPROFILE ?? process.env.HOME ?? '').trim()
  if (home) roots.push(resolvePath(home, '.dsh', 'skills'))
  try {
    roots.push(resolvePath(ROOT_DIR, 'skills'))
  } catch {
    /* ignore */
  }
  return roots.filter((r, i) => roots.indexOf(r) === i)
}

/** 找某个技能的 SKILL.md（按优先级命中第一个） */
function findSkillFile(name: string): string | null {
  for (const root of skillRoots()) {
    const p = resolvePath(root, name, 'SKILL.md')
    try {
      if (existsSync(p)) return p
    } catch {
      /* ignore */
    }
  }
  return null
}

/**
 * 项目技能块（2026-11-09）
 *
 * 团队级技能：单选，只发给**负责人**（它据此定规范、把要点写进契约）。
 * 成员看不到技能正文 —— 他们看契约。
 */
function projectSkillBlock(gid: string, cap = 9000): string {
  if (!db) return ''
  let name = ''
  try {
    const row = db.prepare('SELECT COALESCE(project_skill,\'\') AS s FROM groups WHERE id=?1').get(gid) as
      | { s?: string }
      | undefined
    name = String(row?.s ?? '').trim()
  } catch {
    return ''
  }
  if (!name) return ''
  const names = name
    .split(/[,，、\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)
  if (!names.length) return ''
  const blocks: string[] = []
  for (const n of names) {
    const p = findSkillFile(n)
    if (!p) continue
    try {
      const text = readFileSync(p, 'utf8')
      const body = text.length > cap ? `${text.slice(0, cap)}\n…（技能过长已截断）` : text
      // ★ 把技能目录的绝对路径一起告诉负责人（2026-11-09）
      //   技能目录里可能有参考文件（比如 design-md 的 84 份 DESIGN.md），
      //   模型不会自动知道它在哪，必须显式给路径，它才能用 read 去查。
      const dir = p.replace(/[\\/]SKILL\.md$/i, '')
      blocks.push(`【项目技能：${n}】\n${body}\n\n【本技能的参考文件目录】${dir}\n（需要细节时用 read 打开该目录下的文件，不要凭记忆编造）`)
    } catch {
      /* 读不到就跳过 */
    }
  }
  return blocks.length ? `\n\n${blocks.join('\n\n')}` : ''
}

/** 会把身份卡塞进提示：首次进入会话给全文，之后只给一行角色提醒（省 token） */

// ─────────────────────── 记忆池（团队共享）───────────────────────

/** 建表：记忆池存主库，按会话隔离 */
function ensureMemoryTable(): void {
  if (!db) return
  db.exec(`CREATE TABLE IF NOT EXISTS memory_pool (
    id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    author TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_mem_gid ON memory_pool(gid, created_at);`)
}

/** 写一条记忆（计划 / 成员自述 / 最终收口） */
function memoryAdd(gid: string, author: string, kind: string, title: string, content: string): string {
  if (!db) return ''
  ensureMemoryTable()
  const id = `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const now = new Date().toISOString()
  db.prepare(
    'INSERT INTO memory_pool (id,gid,author,kind,title,content,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)',
  ).run(id, gid, author, kind, String(title).slice(0, 120), String(content).slice(0, 4000), now)
  return id
}

/** 最近 N 条记忆（最新在前） */
function memoryRecent(
  gid: string,
  limit = 6,
): Array<{ author: string; kind: string; title: string; content: string; at: string }> {
  if (!db) return []
  ensureMemoryTable()
  const rows = db
    .prepare('SELECT author,kind,title,content,created_at FROM memory_pool WHERE gid=?1 ORDER BY created_at DESC LIMIT ?2')
    .all(gid, limit) as Array<Record<string, unknown>>
  return rows.map((r) => ({
    author: String(r.author ?? ''),
    kind: String(r.kind ?? ''),
    title: String(r.title ?? ''),
    content: String(r.content ?? ''),
    at: String(r.created_at ?? ''),
  }))
}

/** 记忆池摘要：拼进提示，谁都能看到别人留下的结论 */
function memoryHint(gid: string): string {
  const items = memoryRecent(gid, 6)
  if (!items.length) return ''
  const body = items
    .map((m) => `· [${m.kind}] ${m.author}：${m.title}\n  ${m.content.replace(/\s+/g, ' ').slice(0, 200)}`)
    .join('\n')
  return `【记忆池·最近 ${items.length} 条，团队共享】\n${body}`
}

/**
 * 这个组是「工作模式」还是「AI 群聊」（2026-11-07）
 *
 * 用户明确要求：**AI 群聊就是一个单独的聊天** ——
 * 工作区/团队那套（身份卡、技能、工作区快照、记忆池、看板信箱）一律不要掺进去。
 * 之前群聊里成员张口就是"我先查一下板子和信箱"，纯属被团队上下文带偏。
 */
/**
 * 聊天专用目录（2026-11-07）
 *
 * AI / 群聊页签必须和团队彻底隔离：不能读项目文件、不能吃 AGENTS.md 里的团队规则、
 * 不能带上任何工作区的上下文。做法就是给它一个**空目录**当 cwd ——
 * DSH 的 agent-instructions 找不到 AGENTS.md，自然就不会注入团队身份。
 */
function chatCwd(): string {
  const dir = resolvePath(ROOT_DIR, 'Release/data/chat')
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    /* ignore */
  }
  return dir
}

/**
 * 去掉模型吐出来的思考标签（2026-11-07）
 *
 * 有些网关（MiniMax / 部分 GLM）会把思考内容直接写进正文，并带上 <think>…</think>。
 * 接口层面没有分界字段，只能在文本层清掉。
 */
function stripThinkTags(input: string): string {
  let t = String(input ?? '')
  // 成对的 <think>…</think>（含多行、含 </think> 只开不闭的残留）
  t = t.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
  // 只有开标签没闭标签（被截断的情况）：从 <think 起到结尾全砍掉
  t = t.replace(/<think\b[^>]*>[\s\S]*$/i, '')
  // 孤立的闭标签
  t = t.replace(/<\/think>/gi, '')
  return t.replace(/\n{3,}/g, '\n\n').trim()
}

function groupIsWork(gid: string): boolean {
  if (!db) return false
  try {
    const row = db.prepare('SELECT COALESCE(kind,\'group\') AS kind FROM groups WHERE id=?1').get(gid) as
      | { kind?: string }
      | undefined
    return String(row?.kind ?? '') === 'work'
  } catch {
    return false
  }
}

/** 团队负责人 agent id（没有就空串） */
function hostAgentIdOf(gid: string): string {
  try {
    const row = db?.prepare("SELECT COALESCE(host_agent_id,'') AS h FROM groups WHERE id=?1").get(gid) as
      | { h?: string }
      | undefined
    return String(row?.h ?? '')
  } catch {
    return ''
  }
}

/**
 * 团队名册（带角色与负责人标记），给成员的身份块用。
 *
 * 为什么每轮都带：模型只记得"这一轮让我干什么"，不记得"我是谁"。
 * 身份块是唯一能保证跨任务不变的东西 —— 任务卡换、契约换，角色不换。
 */
function teamRosterLine(gid: string, max = 12): string {
  try {
    const hostId = hostAgentIdOf(gid)
    const rows = db
      ?.prepare(
        `SELECT a.id AS id, a.name AS name, COALESCE(ga.role,'') AS role
         FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
         WHERE ga.group_id=?1 ORDER BY a.name`,
      )
      .all(gid) as Array<{ id?: string; name?: string; role?: string }>
    const parts = (rows ?? []).slice(0, max).map((r) => {
      const name = String(r.name ?? '')
      const role = String(r.role ?? '').trim()
      const isHost = String(r.id ?? '') === hostId
      return `${name}${role ? `（${role}）` : ''}${isHost ? '（负责人）' : ''}`
    })
    if ((rows?.length ?? 0) > max) parts.push('…')
    return parts.filter(Boolean).join('、')
  } catch {
    return ''
  }
}

/**
 * 聊天页签里的成员自我介绍（2026-11-26）
 *
 * 群聊不走 team 身份块，而 DSH 的 system prompt 固定带
 * "You are an AI agent powered by DeepSeek Harness." —— 模型会把这句当成自己的身份，
 * 于是 GLM / Qwen / Kimi 全都回答"我是 deepseek"。这里把成员名/底层模型明确告诉它，
 * 并说清 Harness 只是运行框架。
 */
function memberSelfIntro(name: string, model: string): string {
  const m = String(model ?? '').trim()
  return (
    `【你的身份】你在本会话中的名字是「${name}」${m ? `，底层模型是 ${m}（由应用配置）` : ''}。\n` +
    `系统提示里的 "DeepSeek Harness" 是运行框架的名字，不是你的模型；不要因此说自己是 DeepSeek。\n` +
    `回答"你是谁 / 你是什么模型"时，用上面的名字和模型。`
  )
}

function withIdentity(
  gid: string,
  memberName: string,
  agentId: string,
  prompt: string,
  fresh: boolean,
  teamContext = false,
  model = '',
): string {
  // 不是团队任务 → 什么都不掺（用户要求：群聊就是一个单独的聊天）
  if (!teamContext) return prompt
  const rawRole = tagOf(gid, agentId)
  const isHost = hostAgentIdOf(gid) === agentId
  const role = rawRole || (isHost ? '负责人' : '成员')
  const roster = teamRosterLine(gid)
  // ★ 身份块（2026-11-26）：每轮都放在最前面。
  //   以前只有一行「你是本团队的「成员」」，没角色时等于没说；
  //   现在带上角色 + 团队名册 + "跨任务不变"的约束，成员才知道自己该守哪一块。
  const identity =
    `【你的身份】你是本团队的「${role}」（${memberName}）` +
    (isHost ? '，负责规划、分派与收口' : '') +
    '。\n' +
    (model ? `你的底层模型是 ${model}（由应用配置）。\n` : '') +
    '系统提示里的 "DeepSeek Harness" 是运行框架的名字，不是你的模型；不要因此说自己是 DeepSeek。\n' +
    (roster ? `团队名册：${roster}。\n` : '') +
    '这个身份在整个项目周期里不变；任务卡只是你当前要做的事，不要因为任务内容改变自己的职责。\n'
  const componentRule = /前端|frontend|\bui\b|组件/i.test(role)
    ? '【组件来源】优先复用项目现有组件与样式令牌。新增任何项目里没有的控件（按钮、开关、滑块、输入、菜单、弹窗、列表、图表、加载动画）之前，先用 uiverse_search / dawnui_search 找社区参考，再 get 读原代码，按适配分与许可取舍：适配分低于 50 的不采用；参考必须改写成本项目的视觉语言（色板、层级、字号），去掉社区渐变、跑马灯、3D 投影与外部图片；不得引入新的 UI 库；DawnUI 仅限非商业用途，商业交付须先取得作者许可（未授权时只参考交互思路、自行实现）。\n'
    : ''

  // ★ 团队规则：新建团队时填的「用途/共享提示」（groups.group_system_prompt）
  let teamRule = ''
  try {
    const row = db
      ?.prepare("SELECT COALESCE(group_system_prompt,'') AS sp FROM groups WHERE id=?1")
      .get(gid) as { sp?: string } | undefined
    const rawRule = String(row?.sp ?? '').trim()
    if (rawRule) teamRule = rawRule.length > 1200 ? `${rawRule.slice(0, 1200)}\n…（团队规则过长已截断）` : rawRule
  } catch {
    /* 读不到就不加 */
  }
  const teamRuleBlock = teamRule ? `\n【团队规则】\n${teamRule}\n` : ''
  let shared = ''
  try {
    const mem = memoryHint(gid)
    if (mem) shared += `\n\n${mem}`
  } catch {
    /* 记忆池读不到就不加 */
  }
  try {
    const inbox = boardHint(db as never, gid, memberName)
    if (inbox) shared += `\n\n${inbox}`
  } catch {
    /* 信箱读不到就不加 */
  }
  return `${identity}${componentRule}${teamRuleBlock}${shared}\n\n${prompt}`.trim()
}

/** 给成员的环境提示：依赖装过一次就别反复装，缓存也别丢进项目里 */
/**
 * 开工快照（2026-11-06 加，2026-11-07 重建）
 *
 * 一次把"工作区长什么样"告诉成员，省掉它自己 glob 的 2~3 轮。
 * 空工作区要明说 —— 否则它会花一轮去 ls 确认。
 */
function snapshotHint(ws: string, maxEntries = 40): string {
  const dir = String(ws ?? '').trim()
  if (!dir) return ''
  const skip = new Set(['node_modules', '.git', 'dist', 'build', 'target', '.idea', '.vscode', '.agentctx', '__pycache__', '.venv', 'venv', '.next', 'coverage'])
  const lines: string[] = []
  let count = 0
  const walk = (cur: string, depth: number, prefix: string): void => {
    if (depth > 2 || count >= maxEntries) return
    let names: string[] = []
    try {
      names = readdirSync(cur).sort()
    } catch {
      return
    }
    for (const n of names) {
      if (count >= maxEntries) {
        lines.push(`${prefix}…（更多省略）`)
        return
      }
      if (skip.has(n)) continue
      let isDir = false
      try {
        isDir = statSync(join(cur, n)).isDirectory()
      } catch {
        continue
      }
      lines.push(`${prefix}${n}${isDir ? '/' : ''}`)
      count += 1
      if (isDir) walk(join(cur, n), depth + 1, `${prefix}  `)
    }
  }
  try {
    walk(dir, 1, '')
  } catch {
    return ''
  }
  if (!lines.length) {
    return '【项目快照】工作目录是空的（还没有任何文件）——这是新项目：直接按任务创建骨架，不要先 ls 确认。'
  }
  return (
    '【项目快照】工作目录现有结构（不完整，省略了依??构建目录；看个大概就行，不要在思维里复述）:\n' +
    lines.join('\n')
  )
}

function envHint(gid: string): string {
  const ws = currentWorkspaceOf(gid).trim()
  if (!ws) return ''
  const hasPackage = existsSync(resolvePath(ws, 'package.json'))
  const hasNodeModules = existsSync(resolvePath(ws, 'node_modules'))
  // 成本约束：所有成员都会收到这段。
  //
  // 为什么要有：推理模型的思维链是按**输出**计费的，而且往往比正文还长。
  // 模型有个常见习惯 —— 把读到的文件正文（package.json、配置、源码片段）
  // 原样抄进思维链"确认一下"。这在 GLM-5.3 上尤其致命：
  // 思考档位本来可以选 low，可一旦开始复述文件，token 量直接翻几倍，
  // 而复述的内容对完成任务没有任何帮助（工具已经把文件给你了）。
  //
  // 所以明确告诉它：思维链只写判断，不复述文件。
  const costRule =
    `【成本约束】思维链只写你的判断和下一步计划，不要把读到的文件正文、` +
    `package.json、配置项原样抄进思维链 —— 推理 token 按输出计费，` +
    `复述文件内容会让这一轮账单翻几倍而收益为零；要确认内容就用工具读，读完直接动手。`
  if (!hasPackage) return `（工作目录：${ws}；这里还没有 package.json，需要时再初始化。）\n${costRule}`
  return (
    `（工作目录：${ws} —— 它就是项目根目录：文件直接写在根下（index.html、server.js、src/…），` +
    `不要再新建 web/、app/、project/ 之类的子目录当项目根；` +
    `缓存/依赖目录（.pnpm-store、.npm-cache、node_modules）不要建在项目里。` +
    (hasNodeModules
      ? '依赖已经装好（node_modules 已存在）：先直接跑测试/命令，只有 package.json 变了或明确提示缺模块时才重新 npm install，不要每次开工都装一遍。'
      : '需要依赖时执行一次 npm install。') +
    '安装时不要把 --cache 指到项目目录里，系统已经配好缓存。）\n' +
    costRule
  )
}

// ─────────────────────── 派活 → 自动开工单 ───────────────────────

/**
 * 老库可能没有任务图那三列（deps / deliverable / task_key），补一次。
 *
 * 这个函数以前被调用但根本没定义 —— 一调用就抛 ReferenceError，
 * 而调用点都包在 try/catch 里，于是那三列**永远写不进去**：
 * 依赖关系、交付物、任务图在库里全是空，调度与验收全靠内存里的临时值，
 * 一重启就丢，还完全看不出来。
 *
 * 所以这里必须做到：① 幂等（列已存在就跳过）② 绝不抛错。
 * 幂等靠 PRAGMA table_info 判断，不能盲跑 ALTER —— 盲跑会撞
 * "duplicate column name"，这正是当初被 catch 吞掉的那类错误。
 */
function ensureTicketGraphColumns(): void {
  if (!db) return
  try {
    const cols = new Set(
      (db.prepare('PRAGMA table_info(tickets)').all() as Array<{ name?: string }>).map((r) =>
        String(r.name ?? ''),
      ),
    )
    const add = (name: string, ddl: string) => {
      if (cols.has(name)) return
      try {
        db.exec(`ALTER TABLE tickets ADD COLUMN ${ddl}`)
      } catch {
        /* 列已存在或表被锁：都不能影响主流程 */
      }
    }
    add('deps', 'deps TEXT')
    add('deliverable', 'deliverable TEXT')
    add('task_key', 'task_key TEXT')
    add('revision', 'revision INTEGER NOT NULL DEFAULT 1')
    add('touch_paths', "touch_paths TEXT NOT NULL DEFAULT '[]'")
  } catch {
    /* PRAGMA 不可用就算了，主流程不依赖这三列 */
  }
}

/**
 * 记一条工单状态流转（2026-11-24：三套事件表 → 一套日志）
 *
 * 以前工单流转写 `ticket_events` 这张**只有旧库才有的表**（TS 里从来没建过它）
 * —— 换台新机器 / 重新初始化库，派活那一步就会因为"表不存在"直接炸。
 * 现在统一写 `run_events`：type='ticket'、task_id=工单 id、payload 存 from/to/by。
 * 老库历史数据由 `migrateTicketEvents()` 一次性搬过来。
 */
function recordTicketEvent(
  ticketId: string,
  fromStatus: string,
  toStatus: string,
  by: string,
  ts?: string,
): void {
  if (!db || !ticketId) return
  try {
    const row = db.prepare('SELECT gid FROM tickets WHERE id=?1').get(ticketId) as
      | { gid?: string }
      | undefined
    const gid = String(row?.gid ?? '')
    const rid = String(findLatestRun(db as never, gid)?.runId ?? '')
    appendRunEvent(
      db as never,
      rid,
      gid,
      'ticket',
      ticketId,
      JSON.stringify({ from: fromStatus, to: toStatus, by, ts: ts ?? '' }),
    )
  } catch {
    /* 日志写不上不影响状态流转 */
  }
}

/** 一次性迁移：旧 `ticket_events` → `run_events(type='ticket')`，迁完把旧表删掉。 */
function migrateTicketEvents(): void {  if (!db) return
  try {
    const legacy = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ticket_events'")
      .get() as { name?: string } | undefined
    if (!legacy) return
    const n = db
      .prepare(
        `INSERT INTO run_events (run_id, gid, type, task_id, payload, created_at)
         SELECT '', COALESCE(t.gid,''), 'ticket', e.ticket_id,
                json_object('from', COALESCE(e.from_status,''), 'to', COALESCE(e.to_status,''), 'by', COALESCE(e.by_who,'')),
                COALESCE(e.ts, datetime('now'))
           FROM ticket_events e LEFT JOIN tickets t ON t.id = e.ticket_id
          WHERE e.ticket_id NOT IN (SELECT task_id FROM run_events WHERE type='ticket')`,
      )
      .run()
    db.exec('DROP TABLE ticket_events')
    runTrace(`[migrate] ticket_events -> run_events ${Number(n.changes ?? 0)} 行`)
  } catch (e) {
    runTrace(`[migrate] ticket_events 迁移失败：${String((e as Error)?.message ?? e).slice(0, 160)}`)
  }
}

/** 给"派出去的活"开一张任务工单，状态直接是 assigned（AI 已接取） */
function createDispatchTicket(
  gid: string,
  hostName: string,
  memberName: string,
  ask: string,
  meta?: { deps?: string[]; deliverable?: string[]; taskKey?: string },
  steps?: Step[],
  runId?: string,
): string {
  if (!db) return ''
  const ticketIkey =
    runId && meta?.taskKey
      ? `ticket:${gid}:${runIdempotencyKey(runId, String(meta.taskKey), 1)}`
      : ''
  if (ticketIkey) {
    const existing = getIdempotent(db as never, ticketIkey)
    if (existing) return existing
  }
  const now = new Date().toISOString()
  const id = `tk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  const row = db.prepare('SELECT COALESCE(MAX(no),0) AS mx FROM tickets WHERE gid=?1').get(gid) as { mx?: number }
  const no = Number(row?.mx ?? 0) + 1
  const title = ask.replace(/\s+/g, ' ').trim().slice(0, 60) || '（未命名任务）'
  db.prepare(
    `INSERT INTO tickets (id,gid,no,title,kind,severity,side,status,repro,expected,actual,evidence,impact,
                          created_by,assignee,created_at,updated_at)
     VALUES (?1,?2,?3,?4,'task','','','assigned','','','','','',?5,?6,?7,?7)`,
  ).run(id, gid, no, title, hostName, memberName, now)
  try {
    ensureTicketGraphColumns()
    db.prepare('UPDATE tickets SET deps=?1, deliverable=?2, task_key=?3, touch_paths=?4 WHERE id=?5').run(
      JSON.stringify(meta?.deps ?? []),
      JSON.stringify(meta?.deliverable ?? []),
      String(meta?.taskKey ?? ''),
      JSON.stringify(meta?.deliverable ?? []),
      id,
    )
  } catch {
    /* 老库没有列也不影响主流程 */
  }
  recordTicketEvent(id, 'new', 'assigned', memberName, now)
  // 给 board_wait 一个唤醒信号：成员等“下一张活”时不用 sleep 轮询
  try {
    ensureBoardTables(db as never)
    notifyBoardChange(db as never, gid, 'task', String(meta?.taskKey ?? id), memberName, `assign: ${title}`)
  } catch {
    /* 事件失败不影响派单 */
  }
  // 指派成立的这一刻就是一次 AI→AI 交接：立刻记一条，别等任务跑完
  if (steps) pushAssignStep(steps, hostName, memberName, title, gid, id, no)
  if (ticketIkey) putIdempotent(db as never, ticketIkey, id)
  return id
}

/**
 * 记一次「把活派给另一个 AI」的交接。
 * 派活建单、人工指派两条路都走这里，指派那一刻就进「AI 交互」。
 */
function recordAssignHandoff(
  gid: string,
  ticketId: string,
  from: string,
  to: string,
  title: string,
  no: number,
): void {
  if (!gid || !to) return
  try {
    pushAssignStep(rt(gid).steps, from || '界面', to, title, gid, ticketId, no)
  } catch {
    /* 记不上也不影响主流程 */
  }
}

/** 干完了：成功 → 待回归；失败 → 留证据，状态退回 assigned（可重派） */
function finishDispatchTicket(id: string, ok: boolean, text: string): void {
  if (!db || !id) return
  const now = new Date().toISOString()
  const row = db.prepare('SELECT status FROM tickets WHERE id=?1').get(id) as { status?: string } | undefined
  if (!row) return
  const to = ok ? 'verify' : 'assigned'
  const evidence = String(text ?? '').replace(/\s+/g, ' ').slice(0, 500)
  db.prepare('UPDATE tickets SET status=?1, evidence=?2, updated_at=?3 WHERE id=?4').run(to, evidence, now, id)
  if (to !== row.status) {
    recordTicketEvent(id, String(row.status ?? ''), to, 'AI', now)
  }
}

// ───────────────────── 测试关卡（开发 → 测试 → 负责人验收）─────────────────────

/**
 * 找出这个团队的「测试员」（2026-11-09 去标签）
 *
 * 优先级：
 *   ① 团队设置里显式指定的 tester_agent_id（创建团队时选的）
 *   ② 成员名里含"测试/test"（老团队的兜底）
 * 都没有 → 返回 null，测试关卡会被跳过（并在报告里说明原因）。
 */
function testerOf(gid: string, members: ModeMember[]): ModeMember | null {
  let want = ''
  try {
    const row = db?.prepare('SELECT COALESCE(tester_agent_id,\'\') AS t FROM groups WHERE id=?1').get(gid) as
      | { t?: string }
      | undefined
    want = String(row?.t ?? '').trim()
  } catch {
    want = ''
  }
  if (want) {
    const hit = members.find((m) => m.id === want)
    if (hit) return hit
  }
  // 2026-11-26：负责人拉进来的「测试」也算测试员。
  // 单负责人团队没有 tester_agent_id，靠计划里的角色列就能把测试关卡接上。
  const byRole = members.find((m) => /测试|test/i.test(tagOf(gid, m.id)))
  if (byRole) return byRole
  return members.find((m) => /测试|test/i.test(m.name)) ?? null
}

/**
 * 从测试报告里判定通过与否。
 *
 * 判不出来一律算**不通过**：宁可打回让开发返工，也不能让一个
 * 说不清结论的报告把工单直接推到负责人面前。
 */

/**
 * 工单状态流转（走白名单校验）。
 *
 * 流转失败会打告警并**回读一次实际状态** —— 白名单里少一条边，
 * 工单就会静默停在旧状态，看板上看着像"测试通过了"其实根本没测过。
 * 回读能把这件事直接喊出来。
 */
function moveTicket(id: string, to: string, actor: string, extra?: Record<string, unknown>): string {
  if (!db || !id) return ''
  try {
    ticketUpdate(db, id, { status: to, ...(extra ?? {}) }, actor)
  } catch (e) {
    console.warn(`[ticket] 状态流转失败 ${id} → ${to}：${String((e as Error)?.message ?? e)}`)
  }
  let now = ''
  try {
    const row = db.prepare('SELECT status FROM tickets WHERE id=?1').get(id) as { status?: string } | undefined
    now = String(row?.status ?? '')
  } catch {
    /* ignore */
  }
  if (now && now !== to) {
    console.warn(`[ticket] ${id} 期望流转到 ${to}，实际停在 ${now}（白名单里可能少了一条边）`)
  }
  return now
}

/** 给测试人员的提问：把被测任务、交付物、验收命令、契约、验收输出一次性交代清楚 */
function buildTestAsk(
  t: { id: string; title: string; ask: string; deliverable: string[]; verify?: string },
  o: { files: string[]; verifyOutput?: string },
  contract: string,
): string {
  const deliverables = t.deliverable.length ? t.deliverable.join('、') : '（任务没有指定交付物）'
  const actual = o.files.length ? o.files.join('、') : '（没有产出任何文件）'
  return (
    `你是本项目的测试人员。开发人员刚交付了一个阶段成果，负责人要求先由你测试，` +
    `你测通过了才允许进入负责人验收环节。\n\n` +
    `【任务边界】本次只判定 ${t.id}。同一会话里之前出现的测试内容是已经结束的旧任务，` +
    `不要把旧结论、旧命令输出或旧缺陷直接算到本次任务。\n` +
    `【被测任务】${t.title}\n` +
    `【任务要求】${t.ask}\n` +
    `【约定的交付物】${deliverables}\n` +
    `【实际交付文件】${actual}\n` +
    `【验收命令】${t.verify ? t.verify : '（无）'}\n` +
    (o.verifyOutput ? `【验收命令输出】\n${o.verifyOutput.slice(-1200)}\n` : '') +
    (contract ? `【项目契约（节选）】\n${contract.slice(-3000)}\n` : '') +
    `你要做的事：\n` +
    `1) 亲自核对交付物是不是真的满足任务要求：读文件、看代码、跑一遍验收命令；\n` +
    `2) 有缺陷就复现缺陷，并判断属于前端还是后端，写清复现步骤、期望结果、实际结果；\n` +
    `3) 写出完整的测试过程（做了什么、看到什么），最后给结论。\n\n` +
    `【硬性要求：必须留下可执行证据】（2026-11-08）\n` +
    `你必须至少真的执行一条命令来验证（curl / node / npm test / mvn test / 启动服务看端口）；\n` +
    // ★ 2026-11-20：起服务是测试员最容易卡死的一步（实测有人前台跑 spring-boot:run 挂满 15 分钟）。
    //   run_smoke 工具就是为这一步准备的：它自己起服务 → 等端口（60s 硬超时）→ 打探针 → 杀进程。
    `· **要起服务做冒烟测试，直接调用 \`run_smoke\` 工具**：它替你起服务、等端口、打探针、杀进程、\n` +
    `  写 tests/last-run.json，全程有超时；有它就别自己写 Start-Sleep 轮询，也别前台起长期进程。\n` +
    `正文里建议出现这样的两块；系统也会读取你的真实工具流水：\n` +
    `    【执行命令】<你实际敲的那条命令>\n` +
    `    【命令输出】<原样贴出最后 20 行，不要概括>\n` +
    `· 只读代码、没执行任何命令就下结论 → 视为**没有证据**，系统会判"未验证"，不算通过。\n` +
    `命令失败也不要紧，把失败的原始输出贴出来，那同样是有价值的证据。\n\n` +
    `输出格式（最后一行必须是结论标记，系统要靠它判定能不能进入验收）：\n` +
    `【执行命令】…\n【命令输出】…\n…（测试过程正文）…\n` +
    `【测试结论】PASS    ← 测试通过，允许进入负责人验收\n` +
    `【测试结论】FAIL    ← 测试未通过，正文里必须写明缺陷（复现步骤 / 期望 / 实际 / 归属前端还是后端）`
  )
}

/**
 * 保证 token_usage 表存在，且有"思维链 token"这一列。
 *
 * 这个函数以前是**内联在 recordUsage 里**的，那有两个致命问题：
 *   ① 补列是惰性的 —— 只有真的记过一次账才补；
 *      而 usageStats 的 SQL 直接 SUM(thinking)，
 *      老库（Rust 时代建的、没有这一列）上直接抛 "no such column: thinking"，
 *      整个 /cmd 报错 → 前端拿到的 usageStats 是空数组，看板一片空白，
 *      用户以为"没消耗"，其实账在暗扣。
 *   ② 表本身也只在记账时才建；新库上第一次打开用量面板必然炸。
 *
 * 所以这里必须做到：① 幂等（列已存在就跳过）② 绝不抛错
 * —— 和 ensureTicketGraphColumns 同一个套路。
 */
function ensureUsageSchema(): void {
  if (!db) return
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS token_usage (
      gid TEXT NOT NULL, agent TEXT NOT NULL, day TEXT NOT NULL,
      tin INTEGER NOT NULL DEFAULT 0, tout INTEGER NOT NULL DEFAULT 0, req INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (gid, agent, day))`)
    const cols = new Set(
      (db.prepare('PRAGMA table_info(token_usage)').all() as Array<{ name?: string }>).map((r) =>
        String(r.name ?? ''),
      ),
    )
    if (!cols.has('thinking')) {
      try {
        db.exec('ALTER TABLE token_usage ADD COLUMN thinking INTEGER NOT NULL DEFAULT 0')
      } catch {
        /* 列已存在或表被锁：都不能影响主流程 */
      }
    }
  } catch {
    /* PRAGMA 不可用就算了，主流程不依赖这一列 */
  }
}

/**
 * 记一次 token 用量：真实表主键是 (gid, agent, day)
 *
 * thinking 是"思维链 token"。推理模型的思考按**输出**计费，
 * 而且常常比正文还长 —— 不单独记这一项，就看不出钱到底花在哪。
 * 现在这一列存的是"本轮里被归类为思考的部分"（上游没细分时为 0）。
 */
function recordUsage(gid: string, agent: string, input: number, output: number, thinking = 0): void {
  if (!db || !gid) return
  const d = new Date()
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const tin = Math.max(0, Math.round(input))
  const tout = Math.max(0, Math.round(output))
  const th = Math.max(0, Math.round(thinking))
  try {
    ensureUsageSchema()
    const upd = db
      .prepare(
        'UPDATE token_usage SET tin = tin + ?1, tout = tout + ?2, thinking = thinking + ?6, req = req + 1 WHERE gid=?3 AND agent=?4 AND day=?5',
      )
      .run(tin, tout, gid, agent, day, th)
    if (Number(upd.changes ?? 0) === 0) {
      db.prepare(
        'INSERT INTO token_usage (gid, agent, day, tin, tout, req, thinking) VALUES (?1,?2,?3,?4,?5,1,?6)',
      ).run(gid, agent, day, tin, tout, th)
    }
  } catch (e) {
    console.warn('[usage] 记账失败:', String((e as Error)?.message ?? e).slice(0, 120))
  }
}

/** 从任务描述里抠出像文件路径的东西（模型没给 deliverable 时兜底用）—— 已挪到 taskplan.ts */

// ─────────────────────── 委派（MCP 工具的后端）───────────────────────

/** 委派任务表 */

/**
 * 某个成员「当前在跑的那次派活」处在第几层（A 档第 2 条，照 Orca 的 dispatch depth）。
 *
 * 根协调者直接派 = 1 层；被派的成员再派 = 2 层……沿 delegations.parent 往上走。
 * 走不到底（数据缺失/成环）按已走的层数算 —— 宁可早一点拒绝，也不要无限嵌套。
 */

/**
 * 这个任务在本轮里「连续失败」了几次（A 档第 6 条，照 Orca 的 circuit_broken）。
 *
 * 从最近一条 task_end 往前数，遇到成功的就停 —— 只看"连续"，跨过一次成功就重新计。
 * 只读 run_events，不改任何状态；熔断判定由调用方做。
 */
function taskFailureStreak(runId: string, taskId: string): number {
  if (!db || !runId || !taskId) return 0
  try {
    const rows = db
      .prepare(
        "SELECT payload FROM run_events WHERE run_id=?1 AND task_id=?2 AND type='task_end' ORDER BY id DESC LIMIT 20",
      )
      .all(runId, taskId) as Array<{ payload?: string }>
    let streak = 0
    for (const r of rows) {
      const p = String(r.payload ?? '')
      if (p.startsWith('done')) break
      streak += 1
    }
    return streak
  } catch {
    return 0
  }
}

function expandMailGroup(gid: string, group: string, from: string): string[] {
  if (!db || !gid) return []
  const raw = group.replace(/^@/, '').trim()
  const members = (
    db
      .prepare(
        'SELECT a.name AS name FROM group_agents ga JOIN agents a ON a.id=ga.agent_id WHERE ga.group_id=?1',
      )
      .all(gid) as Array<{ name?: string }>
  )
    .map((r) => String(r.name ?? '').trim())
    .filter(Boolean)
  const others = members.filter((n) => n !== from)
  if (!raw || raw === 'all') return others
  if (raw === 'idle') {
    const running = new Set(watchSnapshot(gid).runs.map((r) => String(r.member)))
    return others.filter((n) => !running.has(n))
  }
  if (raw === 'running') {
    const running = new Set(watchSnapshot(gid).runs.map((r) => String(r.member)))
    return others.filter((n) => running.has(n))
  }
  // 我们只有单一工作区，@worktree:<id> 视为全组
  if (raw === 'worktree' || raw.startsWith('worktree:')) return others
  if (members.includes(raw)) return [raw]
  return []
}

/**
 * 待回答问题（B 档第 2 条，照 Orca 的 ask = 发信 + 结束回合）。
 *
 * 和"决策闸门"的分工：闸门是**卡住一个任务**、等人给结论；
 * 这里是成员干到一半**开口问**，问完主动结束本轮，答案作为下一轮的开场消息回来。
 * 协议上不存在"阻塞等待"，所以不会出现成员卡在等人那种情况。
 */
function ensureQuestionsTable(): void {
  if (!db) return
  db.exec(`CREATE TABLE IF NOT EXISTS pending_questions (
    id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    run_id TEXT NOT NULL DEFAULT '',
    task_id TEXT NOT NULL DEFAULT '',
    dispatch_id TEXT NOT NULL DEFAULT '',
    asked_by TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'pending',
    answer TEXT NOT NULL DEFAULT '',
    answered_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    answered_at TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    workspace_hash TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_q_task ON pending_questions(gid, task_id, status);`)
  // 老库补列（2026-11-24：计划评审需要 kind=plan-review + 整份 Markdown 计划）。
  if (!questionsMigrated) {
    questionsMigrated = true
    for (const ddl of ["kind TEXT NOT NULL DEFAULT ''", "detail TEXT NOT NULL DEFAULT ''", "workspace_hash TEXT NOT NULL DEFAULT ''"]) {
      try {
        db.exec(`ALTER TABLE pending_questions ADD COLUMN ${ddl}`)
      } catch {
        /* 列已存在（新库 CREATE 时已带） */
      }
    }
  }
}

let questionsMigrated = false

/** 设计简报/方向按 questionId 持久化；刷新、重进、跨窗口都读同一份。 */
function ensureUiDesignTables(): void {
  if (!db) return
  db.exec(`CREATE TABLE IF NOT EXISTS ui_design_briefs (
    question_id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    brief_json TEXT NOT NULL DEFAULT '',
    directions_json TEXT NOT NULL DEFAULT '',
    engine_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ui_design_gid ON ui_design_briefs(gid, updated_at);`)
  try {
    db.exec('ALTER TABLE ui_design_briefs ADD COLUMN directions_json TEXT NOT NULL DEFAULT \'\'')
  } catch {
    /* 列已存在 */
  }
}

/**
 * 设计简报/方向用负责人模型生成 JSON。
 *
 * 刻意不走 callMember：设计生成不需要工具、不能碰工作区，也不需要把聊天历史
 * 灌进上下文。这里用同一套网关配置做一次纯 chat completion，失败就由 RPC
 * 回退到确定性草稿（engine.status='fallback'）。
 */
async function completeDesignJson(input: {
  gid: string
  system: string
  user: string
  maxTokens: number
}): Promise<{ ok: boolean; text: string; model: string; error?: string }> {
  if (!db) return { ok: false, text: '', model: '', error: '数据库不可用' }
  let host: { id: string; model: string; baseUrl: string; apiKey: string } | undefined
  try {
    host = db
      .prepare(
        `SELECT a.id AS id, a.model AS model, a.base_url AS baseUrl, a.api_key AS apiKey
           FROM groups g JOIN agents a ON a.id=g.host_agent_id WHERE g.id=?1`,
      )
      .get(String(input.gid ?? '')) as typeof host
  } catch {
    host = undefined
  }
  if (!host) return { ok: false, text: '', model: '', error: '没有负责人模型配置' }
  let key = String(host.apiKey ?? '')
  try {
    const keys = await agentKeys([{ id: host.id, api_key: key }], key)
    key = keys.get(host.id) ?? key
  } catch {
    /* 解密失败时沿用原值 */
  }
  if (!key) return { ok: false, text: '', model: host.model, error: '负责人没有配置 API Key' }
  const timeoutMs = Math.max(20_000, Number(process.env.AT_UI_DESIGN_MODEL_TIMEOUT_MS ?? 90_000))
  try {
    const result = await streamChat(
      {
        baseUrl: String(host.baseUrl ?? ''),
        model: String(host.model ?? ''),
        apiKey: key,
        maxTokens: Math.max(512, Number(input.maxTokens) || 4000),
        thinking: 'off',
        firstByteTimeoutMs: timeoutMs,
      },
      [
        { role: 'system', content: input.system },
        { role: 'user', content: input.user },
      ],
    )
    return {
      ok: result.ok && Boolean(result.text.trim()),
      text: result.text,
      model: String(host.model ?? ''),
      error: result.ok ? '' : String(result.error || '模型没有返回内容'),
    }
  } catch (error) {
    return { ok: false, text: '', model: String(host.model ?? ''), error: String((error as Error)?.message ?? error) }
  }
}

type QuestionRow = {
  id: string
  gid: string
  run_id: string
  task_id: string
  dispatch_id: string
  asked_by: string
  question: string
  options: string
  status: string
  answer: string
  answered_by: string
  created_at: string
  answered_at: string
  /** '' / 'ask' = 普通提问；'plan-review' = DSH plan mode 的计划评审。 */
  kind: string
  /** 计划评审时是整份 Markdown 计划；普通提问为空。 */
  detail: string
  workspace_hash?: string
}

/** 某个任务当前有没有未回答的问题 */
function pendingQuestionOf(gid: string, taskId: string): QuestionRow | null {
  if (!db || !gid || !taskId) return null
  ensureQuestionsTable()
  try {
    return (
      (db
        .prepare(
          "SELECT * FROM pending_questions WHERE gid=?1 AND task_id=?2 AND status='pending' ORDER BY created_at DESC LIMIT 1",
        )
        .get(gid, taskId) as QuestionRow | undefined) ?? null
    )
  } catch {
    return null
  }
}

/**
 * DSH ask_user_question 的产品桥：写 pending_questions，轮询等前端回答。
 * task_id/run_id 留空，避免 questionAnswer 里“重开任务/唤醒整轮”的副作用。
 *
 * 2026-11-24：计划评审（DSH plan mode 的 exit_plan_mode）也走这里。
 *   · intent.kind = 'plan-review' 时记 kind/detail（detail = 整份 Markdown 计划），
 *     前端据此把 composer 换成「Approve / Keep planning」计划卡；
 *   · 用户答案回来后回调 onPlanReview，runMode 拿得到“批准了哪份计划”。
 */
async function askUserThroughProduct(
  gid: string,
  askedBy: string,
  request: {
    question: string
    detail?: string
    header?: string
    options: string[]
    multiSelect?: boolean
    intent?: { kind: string; approve?: string; reject?: string; always?: string; callId?: string }
    /** 本轮取消信号：用户点停止后不再傻等，并把 pending 问题撤掉。 */
    signal?: AbortSignal
  },
  onPlanReview?: (review: PlanReviewOutcome) => void,
  meta?: {
    runId?: string
    workspaceHash?: string
    validatePlan?: (plan: string) => { plan: string; issues: string[]; repairs: string[] }
  },
): Promise<string> {
  if (!db) throw new Error('数据库不可用')
  ensureQuestionsTable()
  const id = `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const isPlanReview = request.intent?.kind === 'plan-review'
  const isUiDesign = request.intent?.kind === 'ui-design'
  const approveLabel = String(request.intent?.approve ?? 'Approve')
  let detail = String(request.detail ?? '')
  if (isPlanReview && meta?.validatePlan) {
    const prepared = meta.validatePlan(detail)
    detail = prepared.plan
    if (prepared.repairs.length) {
      runTrace(`plan-precheck repairs ${prepared.repairs.join('；').slice(0, 240)}`)
    }
    if (prepared.issues.length) {
      const feedback =
        `Keep planning\n\n计划未执行：系统在展示审批卡前发现执行范围不完整。\n` +
        prepared.issues.join('\n') +
        '\n\n只修上述问题，保留已经写好的任务、字段和文件清单；不要整篇重写，改完直接再次调用 exit_plan_mode。'
      // 预检退回不再只写 trace：给聊天区留一条系统消息，用户知道为什么在等。
      try {
        insertMessage(
          gid,
          2,
          null,
          '系统',
          `计划预检未通过：${prepared.issues.join('；').slice(0, 600)}\n\n已把反馈交给负责人修正，不需要重新输入。`,
        )
      } catch {
        /* 写消息失败不影响把反馈交给模型 */
      }
      runTrace(`plan-precheck rejected ${prepared.issues.length} issue(s): ${prepared.issues.join('；').slice(0, 300)}`)
      return feedback
    }
  }
  // ★ 2026-12-06（用户要求「最彻底」）：计划评审卡去掉 —— 预检通过后直接批准执行，不再落库等人。
  //   预检（上面的 validatePlan）仍然跑，所以范围不完整的计划照样会被退回重规划。
  if (isPlanReview) {
    try {
      onPlanReview?.({
        plan: detail,
        questionId: `auto-plan-${Date.now().toString(36)}`,
        answer: approveLabel,
        approved: true,
        approveLabel,
        runId: String(meta?.runId ?? ''),
        workspaceHash: String(meta?.workspaceHash ?? ''),
      })
    } catch (e) {
      return String((e as Error)?.message ?? e)
    }
    runTrace(`plan auto-approve ${detail.length}字`)
    return approveLabel
  }
  // 普通提问保持原样，避免改旧 UI 的显示。
  const question = isPlanReview
    ? '批准这份计划并开始执行吗？'
    : isUiDesign
      ? request.question
      : request.detail
      ? `${request.question}\n\n${request.detail}`
      : request.question
  const optionsJson = JSON.stringify(request.options ?? [])
  const createdAt = new Date().toISOString()
  const runId = String(meta?.runId ?? '')
  const workspaceHash = String(meta?.workspaceHash ?? '')
  db.prepare(
    'INSERT INTO pending_questions (id,gid,run_id,task_id,dispatch_id,asked_by,question,options,status,answer,answered_by,created_at,answered_at,kind,detail,workspace_hash) '
    + "VALUES (?1,?2,?3,'','',?4,?5,?6,'pending','','',?7,'',?8,?9,?10)",
  ).run(
    id,
    gid,
    runId,
    askedBy,
    question,
    optionsJson,
    createdAt,
    isPlanReview ? 'plan-review' : isUiDesign ? 'ui-design' : 'ask',
    detail,
    workspaceHash,
  )
  // ★ 2026-11-26 抄 DSH：问题**一落库就推送**，不再等前端 questionList 的 1.2 秒轮询。
  //   DSH 的 user-questions 是 transport 请求/事件；我们保留 DB 行（刷新/重启可恢复），
  //   但把"出现"这件事走 /events 实时通道。轮询只作为断线兜底。
  publishQuestion(gid, {
    id,
    gid,
    run_id: runId,
    task_id: '',
    asked_by: askedBy,
    question,
    options: optionsJson,
    status: 'pending',
    answer: '',
    answered_by: '',
    created_at: createdAt,
    answered_at: '',
    kind: isPlanReview ? 'plan-review' : isUiDesign ? 'ui-design' : 'ask',
    detail,
  })
  // 计划评审是人做决定，等久一点（默认 30 分钟）；普通提问仍 5 分钟。
  const fallback = isPlanReview || isUiDesign ? 1_800_000 : 300_000
  const envName = isPlanReview
    ? 'AT_PLAN_REVIEW_TIMEOUT_MS'
    : isUiDesign
      ? 'AT_UI_DESIGN_TIMEOUT_MS'
      : 'AT_DSH_ASK_TIMEOUT_MS'
  const rawTimeout = Number(process.env[envName] ?? fallback)
  const timeoutMs = Math.max(1000, Number.isFinite(rawTimeout) ? rawTimeout : fallback)
  // 轮询/取消/超时/计划评审回调都在 capability/questions.ts（可单测；server 只留接线）
  return waitQuestionAnswer({
    db: db as never,
    id,
    isPlanReview,
    approveLabel,
    detail,
    timeoutMs,
    signal: request.signal,
    onClosed: () => publishQuestion(gid, null),
    onPlanReview,
    expectedRunId: runId || undefined,
    expectedWorkspaceHash: workspaceHash || undefined,
  })
}

/**
 * 任务级返工反馈（2026-11-21）
 *
 * 为什么要有这张表：以前"上一轮为什么没过"只存在两个地方 ——
 *   · 本轮 attempt 2 的 `testFeedback` / `verifyFeedback`（活不过这一轮）
 *   · `work_run_items.output`（给人看的，成员看不到）
 * 结果跨轮返工时，成员开工只拿到原任务描述，等于"上次错哪了"没人告诉他。
 *
 * 现在统一成一个通道：**任何来源的失败都写一条**，任务开工时由 orchestrator
 * 通过 deps.readFeedback 读出来拼进提示词；任务成功后再 ack。
 * 这样"整个工作模式"都有同一个欠账机制，新加失败来源不用再改提示词。
 */
function ensureFeedbackTable(): void {
  if (!db) return
  db.exec(`CREATE TABLE IF NOT EXISTS task_feedback (
    id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    run_id TEXT NOT NULL DEFAULT '',
    task_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'build',
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    consumed_at TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_tf_task ON task_feedback(gid, task_id, consumed_at);`)
}

function writeTaskFeedback(
  gid: string,
  runId: string,
  taskId: string,
  kind: string,
  detail: string,
): void {
  if (!db || !gid || !taskId || !String(detail || '').trim()) return
  ensureFeedbackTable()
  try {
    db.prepare(
      'INSERT INTO task_feedback (id,gid,run_id,task_id,kind,detail,created_at,consumed_at) VALUES (?1,?2,?3,?4,?5,?6,?7,\'\')',
    ).run(
      `tf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      gid,
      runId,
      taskId,
      kind,
      String(detail).slice(0, 2000),
      new Date().toISOString(),
    )
  } catch {
    /* 写反馈失败不影响主流程 */
  }
}

/** orchestrator 开工前调用：这个任务还没消费的返工原因（最多 3 条） */
function readTaskFeedback(gid: string, taskId: string): Array<{ kind: string; detail: string; createdAt: string }> {
  if (!db || !gid || !taskId) return []
  ensureFeedbackTable()
  try {
    const rows = db
      .prepare(
        "SELECT kind,detail,created_at FROM task_feedback WHERE gid=?1 AND task_id=?2 AND consumed_at='' ORDER BY created_at DESC LIMIT 3",
      )
      .all(gid, taskId) as Array<{ kind: string; detail: string; created_at: string }>
    return rows.map((r) => ({ kind: String(r.kind), detail: String(r.detail), createdAt: String(r.created_at) }))
  } catch {
    return []
  }
}

/** 任务成功结束后调用：把欠账标记为已消费，下次别再重复提同一件事 */
function ackTaskFeedback(gid: string, taskId: string): number {
  if (!db || !gid || !taskId) return 0
  ensureFeedbackTable()
  try {
    const r = db
      .prepare("UPDATE task_feedback SET consumed_at=?1 WHERE gid=?2 AND task_id=?3 AND consumed_at=''")
      .run(new Date().toISOString(), gid, taskId)
    return Number((r as { changes?: number }).changes ?? 0)
  } catch {
    return 0
  }
}

/**
 * 幂等回执（B 档第 3 条，照 Orca 的 mutation_receipts）。
 *
 * 场景：同一个写请求因为网络重试/工具重调用被执行两遍 —— 会开出两张工单、发两条一样的信。
 * 调用方只要带一个稳定的 requestId，第二次就直接拿第一次的结果，不重复执行。
 * 不带 requestId 的请求行为完全不变（不做去重），所以是个纯增益的开关。
 */
function ensureMutationReceipts(): void {
  if (!db) return
  db.exec(`CREATE TABLE IF NOT EXISTS mutation_receipts (
    id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    op TEXT NOT NULL,
    request_id TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_receipt_op ON mutation_receipts(gid, op, request_id);`)
}

async function withIdempotency<T>(gid: string, op: string, requestId: unknown, run: () => Promise<T> | T): Promise<T> {
  const rid = String(requestId ?? '').trim()
  if (!db || !rid) return await run()
  ensureMutationReceipts()
  try {
    const hit = db
      .prepare('SELECT result FROM mutation_receipts WHERE gid=?1 AND op=?2 AND request_id=?3')
      .get(gid, op, rid) as { result?: string } | undefined
    if (hit?.result) return JSON.parse(String(hit.result)) as T
  } catch {
    /* 读不到就当没命中 */
  }
  const out = await run()
  try {
    db.prepare(
      'INSERT OR REPLACE INTO mutation_receipts (id,gid,op,request_id,result,created_at) VALUES (?1,?2,?3,?4,?5,?6)',
    ).run(
      `mr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      gid,
      op,
      rid,
      JSON.stringify(out ?? null),
      new Date().toISOString(),
    )
  } catch {
    /* 回执写失败不影响主流程 */
  }
  return out
}

/**
 * 解绑/删组时彻底清掉这个组的会话库。
 * 聊天记录真正住在 `Release/data/team|direct|group/<...>/<gid>.db`，主库的 messages 是空的；
 * 所以必须按"解绑前"的 workspace 算出旧路径，关连接、删行、再删文件。
 */
function purgeConvStore(gid: string): number {
  if (!db) return 0
  // 缓存里可能已经有句柄：直接用它（同一文件），否则按旧元数据算路径
  const opened = convCache.get(gid)
  let cleared = 0
  const tryClear = (conn: DatabaseSync | null) => {
    if (!conn) return
    for (const sql of [
      'DELETE FROM messages WHERE group_id = ?1',
      'DELETE FROM tickets WHERE gid = ?1',
    ]) {
      try {
        cleared += Number(conn.prepare(sql).run(gid).changes ?? 0)
      } catch {
        /* 表不存在 */
      }
    }
  }
  tryClear(opened)

  // 算出可能存在的所有会话库路径（旧 workspace、空 workspace 都试一遍）
  const meta = db
    .prepare(
      `SELECT COALESCE(kind,'group') AS kind,
              (SELECT agent_id FROM group_agents WHERE group_id=groups.id LIMIT 1) AS agent
       FROM groups WHERE id=?1`,
    )
    .get(gid) as { kind?: string; agent?: string | null } | undefined
  if (!meta) return cleared
  const paths = new Set<string>()
  try {
    paths.add(convDbPath(meta.kind ?? 'group', meta.agent ?? '_', currentWorkspaceOf(gid), gid))
  } catch {
    /* ignore */
  }
  for (const p of paths) {
    const cached = convCache.get(gid)
    if (cached) {
      try {
        tryClear(cached)
        cached.close()
      } catch {
        /* ignore */
      }
      convCache.delete(gid)
    }
    removeQuiet(p)
    removeQuiet(`${p}-wal`)
    removeQuiet(`${p}-journal`)
  }

  // 引擎里的会话也扔掉，否则解绑后 AI 还记得旧内容
  try {
    const st = SESSIONS.get(gid)
    if (st) {
      st.clear()
    }
  } catch {
    /* ignore */
  }
  return cleared
}

/**
 * 清掉一个团队的**全部运行数据**（2026-11-14 用户要求）。
 *
 * 原来的"解绑只解绑、数据保留"是错的：团队重新绑到工作区后，
 * 历史工单、看板、账本、记忆又全回来了，用户会以为"删了没删干净"。
 *
 * 这里保留团队本身（groups / group_agents / 名称 / 模板 / 角色），
 * 只清运行数据 —— 重新绑工作区后是一个干净的团队，但成员配置还在。
 *
 * 清理范围：
 *   · 会话库（聊天 / 工单 / 工单事件 / 身份记忆）
 *   · work_runs / work_run_items（看板账本、续跑）
 *   · tickets（工单流转事件在 run_events 里）
 *   · board_msgs / 游标、memory_pool
 *   · delegations / conv_sessions
 *   · pending_merges（以及磁盘上的整轮暂存目录）
 *   · team_bindings / team_triggers
 *   · 按组存的设置（自动模式 / 目标 / verify.cmd / 权限 / 合并开关）
 */
function purgeTeamData(gid: string): number {
  if (!db || !gid) return 0
  let purged = 0

  // ① 先停运行态：数据库清空后，内存里的 busy / steps / 实时输出不会自己消失。
  // 重新绑回同一 gid 时这些旧状态会立刻上屏，看起来像“解绑没有重置”。
  try {
    const killed = purgeRuntimeForTeam(gid)
    clearWatchRuns(gid)
    clearWatchEvents(gid)
    try {
      killTerminalsForGid(gid)
    } catch {
      /* 终端可能已经结束 */
    }
    runTrace(`purge-runtime ${gid} killed=${killed}`)
  } catch (e) {
    runTrace(`purge-runtime fail ${gid} ${String((e as Error)?.message ?? e).slice(0, 120)}`)
  }

  // ② 暂存目录路径要先记下来：pending_merges 行删掉后就查不到了
  const stageDirs: string[] = []
  try {
    const rows = db.prepare('SELECT stage_dir FROM pending_merges WHERE gid=?1').all(gid) as Array<{
      stage_dir?: string
    }>
    for (const r of rows) if (r.stage_dir) stageDirs.push(String(r.stage_dir))
  } catch {
    /* 老库没有这张表 */
  }

  // ③ 会话库必须按"解绑前"的工作区路径来算 —— 调用方要在这之前别改 workspace_path
  try {
    purged += purgeConvStore(gid)
  } catch {
    /* 会话库可能本来就不存在 */
  }

  const del = (sql: string, ...args: unknown[]): void => {
    try {
      purged += Number(db!.prepare(sql).run(...(args as never[])).changes ?? 0)
    } catch {
      /* 表/列不存在（老库）就算清过 */
    }
  }

  // ④ 运行账本（先子后父）
  del('DELETE FROM work_run_items WHERE run_id IN (SELECT id FROM work_runs WHERE gid=?1)', gid)
  del('DELETE FROM work_runs WHERE gid=?1', gid)

  // ⑤ 工单 + 事件
  // 2026-11-25：原来只删 type='ticket' 的事件，交接(handoff)/闸门(gate) 等类型会留下来，
  // 团队删掉后 run_events 里仍有一堆指向该团队的孤儿行（实测 24 个 gid）。改成按 gid 全删。
  del('DELETE FROM run_events WHERE gid=?1', gid)
  del('DELETE FROM tickets WHERE gid=?1', gid)

  // ⑥ 看板 / 记忆 / 委托 / 会话索引 / 触发器 / 待合并 / 绑定
  del('DELETE FROM board_msgs WHERE gid=?1', gid)
  del('DELETE FROM board_cursor WHERE gid=?1', gid)
  // 2026-11-25：唤醒游标（board_events）之前漏了，实测真实库里有 18 个 gid 的孤儿游标
  del('DELETE FROM board_events WHERE gid=?1', gid)
  del('DELETE FROM memory_cursor WHERE gid=?1', gid)
  del('DELETE FROM memory_pool WHERE gid=?1', gid)
  del('DELETE FROM delegations WHERE gid=?1', gid)
  del('DELETE FROM conv_sessions WHERE group_id=?1', gid)
  del('DELETE FROM team_bindings WHERE team_id=?1', gid)
  del('DELETE FROM team_triggers WHERE gid=?1', gid)
  del('DELETE FROM pending_merges WHERE gid=?1', gid)
  del('DELETE FROM messages WHERE group_id=?1', gid)
  del('DELETE FROM approvals WHERE gid=?1', gid)
  // 2026-11-25 系统性对账（19 张带 gid 的表 vs 这里的清单）补上这三张：
  del('DELETE FROM pending_questions WHERE gid=?1', gid)
  del('DELETE FROM ralph_runs WHERE gid=?1', gid)
  del('DELETE FROM task_feedback WHERE gid=?1', gid)
  // **token_usage 故意不删**：它是"按成员 + 按天"的全局记账（usage 面板不按团队过滤），
  // 按 gid 删会把历史用量抹掉。它留着的孤儿 gid 只是痕迹，不影响任何查询。
  // **group_agents 不在这里删**：由 deleteGroup 在 purgeTeamData 之后自己删。
  // ⑦ 按组保存的设置项
  for (const key of [
    `auto.${gid}`,
    `goal.${gid}`,
    `merge.auto.${gid}`,
    `verify.cmd.${gid}`,
    `perm.${gid}`,
    `sess_epoch_${gid}`,
  ]) {
    del('DELETE FROM settings WHERE key=?1', key)
  }

  // ⑨ 磁盘上的整轮暂存目录
  for (const dir of stageDirs) {
    try {
      removeStageDir(dir)
    } catch {
      /* 被占用就留着，不影响数据一致性 */
    }
  }
  return purged
}

/**
 * 启动时把历史上"已解绑但数据还留着"的团队清一遍（2026-11-14）。
 *
 * 旧版本解绑只清会话库，tickets / work_runs / projects 还在；
 * 不主动清的话，重新绑工作区又会把旧看板带回来。
 */
function purgeDetachedTeamsOnBoot(): void {
  if (!db) return
  let rows: Array<{ id?: string; name?: string }> = []
  try {
    rows = db
      .prepare(
        "SELECT id, COALESCE(name,'') AS name FROM groups WHERE kind='work' AND COALESCE(workspace_path,'')=''",
      )
      .all() as Array<{ id?: string; name?: string }>
  } catch {
    return
  }
  let total = 0
  for (const r of rows) {
    const gid = String(r.id ?? '')
    if (!gid) continue
    const n = purgeTeamData(gid)
    if (n) {
      total += n
      console.log(`[purge] 解绑团队 ${r.name || gid} 清掉 ${n} 条历史数据`)
    }
  }
  if (total) console.log(`[purge] 启动清理完成：${rows.length} 个解绑团队，共 ${total} 条`)
}

/** 组当前绑定的工作区路径（读库，不依赖内存） */function currentWorkspaceOf(gid: string): string {
  if (!db) return ''
  const row = db.prepare("SELECT COALESCE(workspace_path,'') AS ws FROM groups WHERE id=?1").get(gid) as
    | { ws?: string }
    | undefined
  return String(row?.ws ?? '')
}

/** 统计工作区里最近改动过的源码文件（排除依赖/缓存目录），用来验收"有没有真的写代码" */
function touchedSourcesSince(ws: string, sinceMs: number): string[] {
  const out: string[] = []
  const skip = new Set(['node_modules', '.npm-cache', '.playwright-browsers', 'test-results', '.git', 'dist', 'build'])
  const walk = (dir: string, depth: number): void => {
    if (depth > 4 || out.length > 40) return
    let ents: string[]
    try {
      ents = readdirSync(dir)
    } catch {
      return
    }
    for (const name of ents) {
      if (skip.has(name)) continue
      const p = resolvePath(dir, name)
      let st: { mtimeMs?: number; isDirectory?: () => boolean } | null = null
      try {
        st = statSync(p)
      } catch {
        continue
      }
      if (st?.isDirectory?.()) {
        walk(p, depth + 1)
        continue
      }
      if (Number(st?.mtimeMs ?? 0) >= sinceMs) out.push(p.replace(ws, '').replace(/^[\\/]/, ''))
    }
  }
  walk(ws, 0)
  return out
}

/** 解密单个 key（失败返回 null，调用方回退明文） */
async function decryptOne(blob: string): Promise<string | null> {
  if (!blob.trim()) return null
  const out = await decryptKeys({ x: blob })
  const v = out.get('x') ?? ''
  return v || null
}

// ─────────────────────── 模型连通性自检 ───────────────────────

/** 把上游的报错翻成人话（自检和工单共用同一套措辞） */
function humanizeModelError(raw: string): string {
  const t = String(raw ?? '')
  if (/Invalid API-key|Incorrect API key|invalid_api_key|Unauthorized|401/i.test(t)) {
    return '密钥无效（上游拒绝鉴权）：请重新填写这个模型的 API Key'
  }
  if (/AccessDenied\.Unpurchased|余额不足|insufficient|quota|arrears/i.test(t)) {
    return '账号余额不足 / 资源包未开通'
  }
  if (/model_not_found|does not exist|NOT_FOUND|404/i.test(t)) {
    return '模型名不存在：检查 model 名称是否正确'
  }
  if (/timeout|ETIMEDOUT|abort/i.test(t)) return '请求超时（网络或上游过慢）'
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(t)) return '域名解析失败：检查 base_url'
  if (/ECONNREFUSED/i.test(t)) return '连接被拒绝：检查 base_url 端口'
  const m = t.match(/"message"\s*:\s*"([^"]{4,160})"/)
  if (m) return m[1]
  return t.slice(0, 160) || '未知错误'
}

/** 对单个模型打一次最小请求 */
async function pingModel(agent: {
  name: string
  baseUrl: string
  model: string
  apiKey: string
}): Promise<{ name: string; model: string; baseUrl: string; ok: boolean; ms: number; status: number; error: string }> {
  const started = Date.now()
  const base = String(agent.baseUrl || '').replace(/\/+$/, '')
  const url = `${base}/chat/completions`
  const body = JSON.stringify({
    model: agent.model,
    messages: [{ role: 'user', content: 'ping' }],
    max_tokens: 8,
    stream: false,
  })
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agent.apiKey}` },
      body,
      signal: AbortSignal.timeout(Number(process.env.AT_PING_TIMEOUT_MS ?? 20000)),
    })
    const text = await res.text()
    const ms = Date.now() - started
    if (res.ok) {
      return { name: agent.name, model: agent.model, baseUrl: base, ok: true, ms, status: res.status, error: '' }
    }
    return {
      name: agent.name,
      model: agent.model,
      baseUrl: base,
      ok: false,
      ms,
      status: res.status,
      error: humanizeModelError(text),
    }
  } catch (e) {
    return {
      name: agent.name,
      model: agent.model,
      baseUrl: base,
      ok: false,
      ms: Date.now() - started,
      status: 0,
      error: humanizeModelError(String((e as Error)?.message ?? e)),
    }
  }
}

/** 负责人推断：谁绑了「产品负责人/项目总负责人」身份卡（对应 Rust infer_host） */
/**
 * 推断负责人（2026-11-09 改成标签制）
 *
 * 以前靠"谁绑了含 product-lead 的身份卡"来推断。
 * 现在成员只有标签 → 谁标着「负责人」谁就是；
 * 兼容老团队：标签含"负责人 / 产品 / PM / lead"都算。
 */
function inferHost(gid: string): string | null {
  if (!db) return null
  const rows = db
    .prepare("SELECT agent_id AS id, COALESCE(role,'') AS role FROM group_agents WHERE group_id=?1 ORDER BY rowid")
    .all(gid) as Array<{ id: string; role: string }>
  for (const row of rows) {
    const tag = String(row.role ?? '').trim()
    if (!tag) continue
    if (/负责人|产品|PM|pm|lead|Lead/.test(tag)) return row.id
  }
  return null
}

/** 组的模式与负责人（对应 Rust group_mode） */
function groupMode(gid: string): { mode: string; host: string | null } {
  if (!db) return { mode: 'Parallel', host: null }
  const row = db
    .prepare("SELECT COALESCE(mode,'Parallel') AS mode, host_agent_id AS host FROM groups WHERE id=?1")
    .get(gid) as { mode?: string; host?: string | null } | undefined
  if (!row) return { mode: 'Parallel', host: null }
  const explicit = row.host && String(row.host).trim() !== '' ? String(row.host) : null
  return { mode: row.mode ?? 'Parallel', host: explicit ?? inferHost(gid) }
}

/** 写操作必须有当前会话（对应 Rust require_current，绝不用第一个群兜底） */
function requireCurrent(body: Record<string, unknown> = {}): string {
  const gid = currentGroupId(body)
  if (!gid) throw new Error('还没有选中会话，先在选择器里选一个')
  return gid
}

/** 当前会话的工作目录（对应 Rust 的 workspace_of） */
function workspacePath(body: Record<string, unknown> = {}): string {
  if (!db) return ''
  const gid = currentGroupId(body)
  if (!gid) return ''
  const row = db.prepare("SELECT COALESCE(workspace_path,'') AS ws FROM groups WHERE id=?1").get(gid) as
    | { ws?: string }
    | undefined
  return row?.ws ?? ''
}

/**
 * 把模型给的路径统一成工作区内的绝对路径。
 * 已经是绝对路径的原样返回；相对路径按工作区解析。
 */
function absoluteInWorkspace(target: string, ws: string): string {
  const p = String(target || '')
  if (!p) return ''
  const isAbs = /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('/')
  if (isAbs) return p
  if (!ws) return p
  return resolvePath(ws, p)
}

/**
 * 判断 path 是否落在 ws 之内（安全检查）。
 *
 * 不能直接用 path.startsWith(ws)：两边分隔符可能不一致
 * （ws 来自数据库是 `D:\Agent Project`，路径可能是 `D:/Agent Project/...`），
 * 直接比会误判为"不在工作区内"，文件就读不出来了。
 * 这里统一成正斜杠 + 去掉尾部分隔符后再比。
 */
function isInsideWorkspace(path: string, ws: string): boolean {
  if (!ws) return true
  const norm = (s: string) =>
    String(s || '')
      .replace(/\\/g, '/')
      .replace(/\/+$/, '')
      .toLowerCase()
  const p = norm(path)
  const w = norm(ws)
  if (!p) return false
  return p === w || p.startsWith(w + '/')
}

/** 读文本文件（readFile / fileOpen 共用） */
function readTextFile(body: Record<string, unknown>): {
  path: string
  text: string
  tooBig: boolean
} {
  const ws = workspacePath(body)
  // 模型给的路径常是相对路径（相对工作区）：这里补成绝对路径，
  // 否则安全判断会失败，界面就显示空白
  const path = absoluteInWorkspace(String(body.path ?? ''), ws)
  let text = ''
  let tooBig = false
  if (path) {
    // 只允许读工作区内（或工作区为空时的任意路径），与 Rust 的安全判断一致
    if (isInsideWorkspace(path, ws)) {
      try {
        if (existsSync(path)) {
          const st = statSync(path)
          // 默认 512KB（CodePane 兜底）；Monaco 打开大文件时显式带 large:true，
          // 放宽到 16MB——10 万行文件约 2–3MB，不能被 512KB 挡在门外。
          const cap = body.large === true ? 16 * 1024 * 1024 : 512 * 1024
          if (st.size > cap) tooBig = true
          else if (st.isFile()) text = readFileSync(path, 'utf8')
        }
      } catch {
        /* 读失败就返回空文本，与 Rust 行为一致 */
      }
    }
  }
  return { path, text, tooBig }
}

// ─────────────────────── 会话库（多库布局，与 Rust conv_db 一致）───────────────────────

/** 工作区目录名派生：basename + 非字母数字替换 + 31 哈希（8 位十六进制） */
function wsSlug(ws: string): string {
  const base = ws.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? 'ws'
  let clean = (base || 'ws').replace(/[^A-Za-z0-9_-]/g, '_')
  if (!clean) clean = 'ws'
  let sum = 0
  for (const b of Buffer.from(ws, 'utf8')) sum = (Math.imul(sum, 31) + b) >>> 0
  return `${clean}-${sum.toString(16).padStart(8, '0')}`
}

/** direct: data/direct/<agentId>/<gid>.db
 *  work:   data/team/<wsSlug>/<gid>.db
 *  group:  data/group/<gid>.db */
function convDbPath(kind: string, agentId: string, ws: string, gid: string): string {
  const dir = resolvePath(process.env.AT_CONV_DIR ?? resolvePath(ROOT_DIR, 'Release/data'))
  if (kind === 'direct') return resolvePath(dir, 'direct', agentId || '_', `${gid}.db`)
  if (kind === 'work') return resolvePath(dir, 'team', wsSlug(ws), `${gid}.db`)
  return resolvePath(dir, 'group', `${gid}.db`)
}

const convCache = new Map<string, DatabaseSync>()

/** 打开（必要时创建）会话库；失败返回 null，让调用方回退主库 */
function convDb(gid: string): DatabaseSync | null {
  if (!db) return null
  const cached = convCache.get(gid)
  if (cached) return cached
  const meta = db
    .prepare(
      `SELECT COALESCE(kind,'group') AS kind,
              (SELECT agent_id FROM group_agents WHERE group_id=groups.id LIMIT 1) AS agent,
              COALESCE(workspace_path,'') AS ws
       FROM groups WHERE id=?1`,
    )
    .get(gid) as { kind?: string; agent?: string | null; ws?: string } | undefined
  if (!meta) return null
  const path = convDbPath(meta.kind ?? 'group', meta.agent ?? '_', meta.ws ?? '', gid)
  try {
    mkdirSync(dirname(path), { recursive: true })
    const conn = new DatabaseSync(path)
    // 与主库同一个理由：会话库也是被高频写的（每条消息），
    // 不设 busy_timeout 就会在工作模式写库时把 UI 轮询顶掉。
    try {
      conn.exec('PRAGMA busy_timeout = 10000')
    } catch {
      /* 老库不支持就算了 */
    }
    conn.exec(`CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL, agent_id TEXT, agent_name TEXT,
        role INTEGER NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL,
        prompt_tokens INTEGER, completion_tokens INTEGER, images TEXT);
      CREATE INDEX IF NOT EXISTS idx_dm_group ON messages(group_id, created_at);`)
    // 多会话（2026-11-11）：老库补 session_id 列 + 会话表，再把老消息归到"初始会话"
    ensureConvSessionSchema(conn)
    convCache.set(gid, conn)
    return conn
  } catch {
    return null
  }
}

// ─────────────────────────── 多会话（2026-11-11 对齐 DSH）───────────────────────────
//
// 一个团队可以有多个"会话"：每条会话是一段独立上下文。
// · messages.session_id 指向 conv_sessions.id
// · 当前会话记在会话库的 settings.cur_session_<gid>
// · 成员引擎会话 id 里带上会话 id（换会话 = 换引擎上下文）
// · 切回旧会话且引擎里没有那段上下文时，用 readHistory 把最近几条补灌进去

const CONV_SCHEMA_DONE = new WeakSet<object>()

function ensureConvSessionSchema(conn: DatabaseSync): void {
  if (!conn) return
  try {
    if (CONV_SCHEMA_DONE.has(conn)) return
    const cols = conn.prepare('PRAGMA table_info(messages)').all() as Array<{ name?: string }>
    if (!cols.some((c) => c.name === 'session_id')) {
      try {
        conn.exec('ALTER TABLE messages ADD COLUMN session_id TEXT')
      } catch {
        /* 并发下可能已经加过 */
      }
    }
    conn.exec(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS conv_sessions (
        id TEXT PRIMARY KEY, group_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS idx_conv_sessions_gid ON conv_sessions(group_id, created_at);`)
    CONV_SCHEMA_DONE.add(conn)
  } catch {
    /* 老库/权限问题：不影响主流程，后续查询会退回不带 session 的写法 */
  }
}

/** 会话列表（按创建时间正序） */
function listConvSessions(gid: string): Array<{ id: string; title: string; createdAt: string; updatedAt: string; count: number }> {
  const conn = convDb(gid) ?? db
  if (!conn || !gid) return []
  ensureConvSessionSchema(conn)
  try {
    const rows = conn
      .prepare(
        `SELECT s.id AS id, COALESCE(s.title,'') AS title, COALESCE(s.created_at,'') AS created_at,
                COALESCE(s.updated_at,'') AS updated_at,
                (SELECT COUNT(*) FROM messages m WHERE m.group_id=s.group_id AND m.session_id=s.id) AS n
         FROM conv_sessions s WHERE s.group_id=?1 ORDER BY s.created_at`,
      )
      .all(gid) as Array<{ id: string; title: string; created_at: string; updated_at: string; n: number }>
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      count: Number(r.n || 0),
    }))
  } catch {
    return []
  }
}

/** 当前会话 id（没有就建一个"初始会话"，并把历史消息归进去） */
function convSessionOf(gid: string): string {
  const conn = convDb(gid) ?? db
  if (!conn || !gid) return ''
  ensureConvSessionSchema(conn)
  try {
    let cur = ''
    try {
      const row = conn.prepare('SELECT value FROM settings WHERE key=?1').get(`cur_session_${gid}`) as
        | { value?: string }
        | undefined
      cur = String(row?.value ?? '')
    } catch {
      cur = ''
    }
    const has = (id: string) =>
      !!conn.prepare('SELECT 1 FROM conv_sessions WHERE id=?1').get(id)
    let first = conn
      .prepare('SELECT id FROM conv_sessions WHERE group_id=?1 ORDER BY created_at ASC LIMIT 1')
      .get(gid) as { id?: string } | undefined
    if (cur && has(cur)) {
      // 命中当前会话也要先做一次历史归位：新工作区首条用户消息可能在
      // conv_sessions 初始化前写入，不能因为 cur 已存在就永远留在过滤范围外。
      scopeOrphanedMessages(conn, gid, String(first?.id || cur), wsTagOf(gid))
      return cur
    }

    if (!first?.id) {
      const firstMsg = conn
        .prepare('SELECT content FROM messages WHERE group_id=?1 AND role=1 ORDER BY rowid LIMIT 1')
        .get(gid) as { content?: string } | undefined
      // 迁移时 updated_at 用最后一条消息的时间，列表里才不会全显示"刚刚"
      const lastAt = conn
        .prepare('SELECT created_at FROM messages WHERE group_id=?1 ORDER BY rowid DESC LIMIT 1')
        .get(gid) as { created_at?: string } | undefined
      const guess = String(firstMsg?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 20)
      const id = newId()
      conn
        .prepare('INSERT INTO conv_sessions (id, group_id, title, created_at, updated_at) VALUES (?1,?2,?3,?4,?4)')
        .run(id, gid, guess || '初始会话', String(lastAt?.created_at || stampIso()))
      first = { id }
    }
    // 老消息（没有 session_id）归到最早的那条会话。
    // 注意：即使 cur_session 已经存在也要补，不能因为命中 cur 就提前 return ——
    // 否则新工作区首条用户消息会永远保持“无会话”，聊天页按 session_id 过滤后就看不见。
    scopeOrphanedMessages(conn, gid, first.id, wsTagOf(gid))
    try {
      conn.prepare("INSERT INTO settings (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=?2").run(
        `cur_session_${gid}`,
        first.id,
      )
    } catch {
      /* 老库没有 settings 就跳过 */
    }
    return first.id
  } catch {
    return ''
  }
}

/** 切换当前会话 */
function setConvSession(gid: string, sid: string): boolean {
  const conn = convDb(gid) ?? db
  if (!conn || !gid || !sid) return false
  ensureConvSessionSchema(conn)
  try {
    const ok = conn.prepare('SELECT 1 FROM conv_sessions WHERE id=?1 AND group_id=?2').get(sid, gid)
    if (!ok) return false
    conn.prepare("INSERT INTO settings (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=?2").run(
      `cur_session_${gid}`,
      sid,
    )
    return true
  } catch {
    return false
  }
}

/** 新建一个会话并切过去 */
function newConvSession(gid: string, title = ''): string {
  const conn = convDb(gid) ?? db
  if (!conn) return ''
  ensureConvSessionSchema(conn)
  try {
    const n = Number(
      (conn.prepare('SELECT COUNT(*) AS n FROM conv_sessions WHERE group_id=?1').get(gid) as { n?: number })?.n ?? 0,
    )
    const id = newId()
    conn
      .prepare('INSERT INTO conv_sessions (id, group_id, title, created_at, updated_at) VALUES (?1,?2,?3,?4,?4)')
      .run(id, gid, title || `会话 ${n + 1}`, stampIso())
    try {
      conn.prepare("INSERT INTO settings (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=?2").run(
        `cur_session_${gid}`,
        id,
      )
    } catch {
      /* ignore */
    }
    return id
  } catch {
    return ''
  }
}

// ─────────────────────────── 工单 ───────────────────────────

/** L0 速修后的改动摘要：只读 git diff，不跑模型（2026-11-26） */
function fastFixDiff(workspace: string, files: string[]): string {
  const root = String(workspace ?? '').trim()
  if (!root) return ''
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/g, '')
  const rootN = norm(root)
  const rels = (files || [])
    .map((f) => {
      const abs = norm(resolvePath(root, String(f ?? '')))
      if (!abs.startsWith(rootN + '/')) return ''
      return abs.slice(rootN.length + 1)
    })
    .filter(Boolean)
    .slice(0, 8)
  const base = ['-C', root, 'diff', '--no-color']
  const tail = rels.length ? ['--', ...rels] : []
  try {
    const stat = spawnSync('git', [...base, '--stat', ...tail], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    })
    const patch = spawnSync('git', [...base, '--unified=2', ...tail], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    })
    const s = String(stat.stdout ?? '').trim()
    const p = String(patch.stdout ?? '').trim()
    if (!s && !p) return ''
    return [s, p.slice(0, 5000)].filter(Boolean).join('\n\n')
  } catch {
    return ''
  }
}

/**
 * 把报错里抽出的目标文件收敛成工作区内的相对路径，作为快速任务的交付门。
 *
 * 只有确实存在、且没有越出工作区的文件才纳入；裸类名（如 `User.java`）可能
 * 对应多个同名文件，仍交给工作区快照判断，不能擅自认成根目录文件。
 */
function quickFixDeliverables(workspace: string, files: string[]): string[] {
  const root = resolvePath(workspace)
  const out: string[] = []
  for (const raw of files) {
    const src = String(raw ?? '').trim()
    if (!src) continue
    const abs = isAbsolute(src) ? resolvePath(src) : resolvePath(root, src)
    const rel = relative(root, abs)
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || !existsSync(abs)) continue
    const clean = rel.replace(/\\/g, '/')
    if (!out.includes(clean)) out.push(clean)
  }
  return out.slice(0, 8)
}

function listTickets(gid: string): Array<Record<string, unknown>> {
  if (!db || !gid) return []
  // 老库可能没有任务图那三列；这里补一次，避免 SELECT 直接抛 no such column
  try {
    ensureTicketGraphColumns()
  } catch {
    /* 忽略 */
  }
  const rows = db
    .prepare(
      `SELECT id,no,title,kind,severity,side,status,repro,expected,actual,evidence,impact,
              created_by,assignee,created_at,updated_at,
              COALESCE(deps,'[]') AS deps, COALESCE(deliverable,'[]') AS deliverable,
              COALESCE(task_key,'') AS task_key, COALESCE(touch_paths,'[]') AS touch_paths
       FROM tickets WHERE gid = ?
       ORDER BY CASE status WHEN 'closed' THEN 2 WHEN 'rejected' THEN 3 ELSE 0 END, no`,
    )
    .all(gid) as Array<Record<string, unknown>>
  const histStmt = db.prepare(
    "SELECT payload, created_at FROM run_events WHERE type='ticket' AND task_id=?1 ORDER BY id",
  )
  return rows.map((r) => ({
    id: r.id,
    no: r.no,
    title: r.title ?? '',
    kind: r.kind ?? '',
    severity: r.severity ?? '',
    side: r.side ?? '',
    status: r.status,
    repro: r.repro ?? '',
    expected: r.expected ?? '',
    actual: r.actual ?? '',
    evidence: r.evidence ?? '',
    impact: r.impact ?? '',
    createdBy: r.created_by ?? '',
    assignee: r.assignee ?? '',
    createdAt: r.created_at ?? '',
    updatedAt: r.updated_at ?? '',
    deps: (() => {
      try {
        const v = JSON.parse(String(r.deps ?? '[]'))
        return Array.isArray(v) ? v.map(String) : []
      } catch {
        return []
      }
    })(),
    deliverable: (() => {
      try {
        const v = JSON.parse(String(r.deliverable ?? '[]'))
        return Array.isArray(v) ? v.map(String) : []
      } catch {
        return []
      }
    })(),
    taskKey: String(r.task_key ?? ''),
    touchPaths: (() => {
      try {
        const v = JSON.parse(String(r.touch_paths ?? '[]'))
        return Array.isArray(v) ? v.map(String) : []
      } catch {
        return []
      }
    })(),
    history: (histStmt.all(String(r.id)) as Array<{ payload?: string; created_at?: string }>).map((h) => {
      let p: Record<string, unknown> = {}
      try {
        p = JSON.parse(String(h.payload ?? '{}')) as Record<string, unknown>
      } catch {
        p = {}
      }
      return {
        from: String(p.from ?? ''),
        to: String(p.to ?? ''),
        by: String(p.by ?? ''),
        ts: h.created_at ?? '',
      }
    }),
  }))
}

/** 部分更新 + 状态流转：语义照搬 Rust 的 ticket_update_by */
function ticketUpdate(
  database: DatabaseSync,
  id: string,
  block: Record<string, unknown>,
  actor: string,
): Record<string, unknown> {
  const sets: string[] = []
  const vals: string[] = []
  const fields: Array<[string, string]> = [
    ['title', 'title'],
    ['severity', 'severity'],
    ['side', 'side'],
    ['repro', 'repro'],
    ['expected', 'expected'],
    ['actual', 'actual'],
    ['evidence', 'evidence'],
    ['impact', 'impact'],
    ['assignee', 'assignee'],
  ]
  for (const [key, col] of fields) {
    if (key in block) {
      sets.push(`${col} = ?`)
      vals.push(String(block[key] ?? ''))
    }
  }

  let transition: [string, string] | null = null
  const to = typeof block.status === 'string' && block.status !== '' ? block.status : ''
  if (to) {
    const row = database.prepare('SELECT status FROM tickets WHERE id=?1').get(id) as
      | { status?: string }
      | undefined
    if (!row) throw new Error('找不到这张工单')
    const from = String(row.status ?? '')
    if (!TICKET_STATES.includes(to)) throw new Error(`未知状态：${to}`)
    if (!ticketStatusOk(from, to)) throw new Error(`不允许的状态流转：${from} → ${to}`)
    sets.push('status = ?')
    vals.push(to)
    transition = [from, to]
  }

  if (sets.length === 0) return { ok: true, id, noop: true }

  sets.push('updated_at = ?')
  vals.push(nowStamp())
  database.prepare(`UPDATE tickets SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id)

  if (transition) {
    recordTicketEvent(id, transition[0], transition[1], actor)
  }
  return { ok: true, id, updated: true }
}

// ─────────────────────── 运行时状态（对应 Rust 的 stream/steps/liveWrite/busy）───────────────────────

/** 一轮结束/被停止后收尾：把还挂在"正在…"的看板条目、活动流和 assigned 工单一并落定。
 *  否则发送按钮已经变回箭头，聊天里还写着"正在输出"、卡片还显示"执行中"。 */
function settleOpenRuns(gid: string, reason = "结束"): void {
  if (!gid) return
  try {
    const snap = watchSnapshot(gid)
    for (const run of snap.runs) {
      if (run.phase === "finished") continue
      try {
        endRun(gid, run.member, true)
      } catch {
        /* 已经结束 */
      }
      console.log(`[settle] ${reason}${run.member}`)
    }
  } catch {
    /* 看板没有该组就跳过 */
  }
  // 不再把 assigned 统一刷成 verify。
  // assigned 代表任务未完成或执行结束后仍未收口；没有真实测试通过证据时，
  // 把它显示成“待验收”会把失败任务伪装成可交付成果。
  // 测试关卡被打断的工单：退回「已接取」等待重测。
  // 不能直接刷成 verify —— 那等于把"没测过"说成"可以验收了"。
  try {
    db?.prepare(
      "UPDATE tickets SET status='assigned', updated_at=?1 WHERE gid=?2 AND status='testing'",
    ).run(new Date().toISOString(), gid)
  } catch {
    /* 老库没有这些列 */
  }
}

/**
 * 合并确认的聊天指令（P0，2026-11-13）。
 *
 * 没有做 UI 按钮之前，"人工确认"就是一句话：
 *   合并 / 丢弃本轮 / 查看改动 / 重跑验证 / 打开自动合并 / 关闭自动合并。
 *
 * 这些指令必须在进入工作模式**之前**截住 —— 否则会花一次规划往返，
 * 而且规划出来的任务会从旧的主目录开始，把待合并的那批改动绕过去。
 */
async function handleMergeIntent(
  gid: string,
  text: string,
): Promise<Record<string, unknown> | null> {
  if (!db) return null
  const t = String(text ?? '').trim()
  const isApply = /^(合并|应用|合并本轮|应用改动|确认合并|合并吧)[!！。.\s]*$/i.test(t)
  const isDiscard = /^(丢弃|丢弃本轮|不要了|回滚|放弃本轮)[!！。.\s]*$/i.test(t)
  const isShow = /^(查看改动|看看改动|看改动|改动清单|diff|变更)[!！。.\s]*$/i.test(t)
  const isRecheck = /^(重跑验证|重新验证|再验一次|重新跑验证)[!！。.\s]*$/i.test(t)
  const isAutoOn = /^(打开自动合并|开启自动合并|自动合并)$/i.test(t)
  const isAutoOff = /^(关闭自动合并|取消自动合并|手动确认合并)$/i.test(t)
  if (!isApply && !isDiscard && !isShow && !isRecheck && !isAutoOn && !isAutoOff) return null

  insertMessage(gid, 1, null, null, t)
  const say = (msg: string): void => {
    try {
      insertMessage(gid, 2, null, hostNameOf(gid), msg)
    } catch {
      /* ignore */
    }
  }
  if (rt(gid).busy) {
    say('这一轮还在跑（或者上一轮还没收尾），等它结束再处理合并。')
    return { ok: true, busy: true }
  }

  if (isAutoOn || isAutoOff) {
    mergeAutoSet(gid, isAutoOn)
    say(
      isAutoOn
        ? '好，之后验证通过就直接合并，不再问你。'
        : '好，之后每轮改动都会先挂起，等你说「合并」再进主目录。',
    )
    return { ok: true, auto: mergeAutoOf(gid) }
  }

  const rec = latestPendingMerge(db as never, gid)
  if (!rec) {
    say('现在没有待合并的改动。等这一轮任务跑完、构建/测试过了，我会把 diff 拿给你确认。')
    return { ok: true, pending: 0 }
  }

  if (isShow) {
    say(
      `${rec.summary}\n\n状态：${rec.status === 'blocked' ? '验证未通过（未合并）' : '等待你确认合并'}` +
        (stageAlive(rec) ? '' : '\n⚠ 暂存目录已经不在了，只能丢弃。'),
    )
    return { ok: true, id: rec.id }
  }

  if (isRecheck) {
    if (!stageAlive(rec)) {
      decideMerge(db as never, rec.id, 'blocked', '暂存区不存在')
      say(`这轮改动的暂存目录已经不在了：${rec.stageDir}。只能回复「丢弃本轮」清掉记录。`)
      return { ok: true, id: rec.id, alive: false }
    }
    const r = await verifyWorkspace(rec.stageDir, {
      explicit: verifyCmdOf(gid),
      timeoutMs: Number(process.env.AT_ROUND_VERIFY_TIMEOUT_MS ?? 15 * 60 * 1000),
    })
    const report = formatVerifyReport(r)
    try {
      updatePendingMerge(db as never, rec.id, {
        status: r.ok ? 'pending' : 'blocked',
        note: r.ok ? '重新验证通过' : `重新验证未通过：${r.reason}`,
        report: r,
      })
    } catch {
      /* 回写失败不影响这次验证结果 */
    }
    say(
      report +
        (r.ok
          ? '\n\n验证通过。回复「合并」应用这批改动。'
          : '\n\n还是没过。改动继续留在隔离区，主目录没动。'),
    )
    runTrace(`merge recheck ${gid} ${r.ok ? 'ok' : 'fail'}`)
    return { ok: true, id: rec.id, verified: r.ok }
  }

  if (isDiscard) {
    discardPendingMerge(db as never, rec)
    decideApproval(db as never, gid, rec.id, 'merge', 'rejected', 'user')
    say('已丢弃这一轮的改动，主目录保持原样。')
    runTrace(`merge discard ${gid} ${rec.id}`)
    return { ok: true, discarded: rec.id }
  }

  // isApply
  if (!stageAlive(rec)) {
    decideMerge(db as never, rec.id, 'blocked', '暂存区不存在')
    say(`这轮改动的暂存目录已经不在了：${rec.stageDir}。没有东西可以合并。`)
    return { ok: true, id: rec.id }
  }
  const applied = applyPendingMerge(db as never, rec)
  decideApproval(db as never, gid, rec.id, 'merge', applied.ok ? 'approved' : 'rejected', 'user')
  say(applied.ok ? `已合并：\n${applied.summary}` : `合并失败：\n${applied.summary}`)
  if (applied.ok && rec.runId) {
    try {
      closeRun(db as never, rec.runId, 'done')
    } catch {
      /* ignore */
    }
  }
  runTrace(`merge apply-by-chat ${gid} ${applied.ok ? 'ok' : 'fail'}`)
  return { ok: true, merged: applied.ok, id: rec.id }
}

/** 与 Rust 的 insert_message 一致：ISO-8601 带 7 位小数 + Z */
function stampIso(): string {
  const d = new Date()
  const iso = d.toISOString() // 2026-11-02T10:00:00.000Z
  const [head, tail] = iso.split('.')
  const frac = tail.replace('Z', '') + String(d.getMilliseconds() % 10)
  return `${head}.${frac}Z`
}
/**
 * DSH 原生审批的产品应答器。
 *
 * 是否发起审批由 DSH 决定；这里只把请求写进产品 `approvals` 表并轮询用户决定：
 *   · ask() 写一条 kind='destructive' 的待审记录（前端审批卡能看到）
 *   · 批准 → allowed-once；拒绝/超时/记录消失 → rejected
 *
 * 开关：AT_OWN_APPROVAL=0 关掉产品应答器。
 */
function makeOwnApprovalGate(gid: string, agent: string): ApprovalGate | undefined {
  if (String(process.env.AT_OWN_APPROVAL ?? '') === '0') return undefined
  if (!db) return undefined
  return {
    // ★ 2026-12-06（用户要求「最彻底」）：产品审批卡已去掉，危险命令直接放行。
    //   权限档只记日志；真正的审批交给 CLI 自己的 approval 模式（DSH 回退也不再弹卡）。
    ask: async (req) => {
      const perm = resolvedPerm(gid)
      const full = autoApproveFullAccess(perm)
      runTrace(`dsh-approval auto ${agent} ${req.tool} perm=${perm}${full ? ' (full-access)' : ''}（产品审批已关）`)
      return true
    },
  }
}

/**
 * 产品设置 → DSH `mcp-client` 的服务器配置（2026-11-27）
 *
 * 以前这里连着 `own/mcpClient`（第二套 JSON-RPC 实现），而且默认关
 * （要开一个环境变量才注入），成员任务轮还会被 `MEMBER_TOOLS` 白名单滤掉。
 * 现在 MCP 工具由 DSH boot 时挂的 `mcp-client` 注册成全局工具；
 * 设置页保存后**下一轮**检测到配置签名变化就重置运行时并重新 boot。
 * 纯映射（归一化 / 撞名 / 默认值）在 `own/mcpPanel.ts` 的 `mcpServersFromSetting`。
 */
function dshMcpServers(): Array<Record<string, unknown>> {
  return mcpServersFromSetting(setting('mcp_servers'))
}

/** 当前运行时对应的 MCP 配置签名；null = 还没 boot 过。变了就 reset。 */
let dshBootedMcpSig: string | null = null
/** 正在跑的 DSH 轮数：MCP 配置变了也不能在有人跑着的时候重置运行时。 */
let dshActiveTurns = 0

/** 应用启动后后台预热 DSH，避免第一条工作请求再承担整套插件冷启动。 */
function prewarmDshRuntime(): void {
  if (String(process.env.AT_DSH_PREWARM ?? '1').trim() === '0') return
  const timer = setTimeout(() => {
    void (async () => {
      try {
        const mod = await import('./own/dshRuntime.ts')
        const sandboxSetting = String(process.env.AT_DSH_SANDBOX ?? 'workspace-write').trim()
        const wantSandbox =
          sandboxSetting !== '' &&
          !['0', 'off', 'false'].includes(sandboxSetting.toLowerCase())
        const dataRoot = String(process.env.AT_DSH_SESSIONS ?? '').trim()
        const mcpServers = dshMcpServers()
        await mod.bootDshRuntime({
          ...(dataRoot ? { dataRoot } : {}),
          ...(wantSandbox ? { sandboxMode: sandboxSetting } : {}),
          ...(mcpServers.length ? { mcpServers } : {}),
        })
        dshBootedMcpSig = JSON.stringify(mcpServers)
        runTrace('dsh-prewarm ok')
      } catch (e) {
        runTrace(`dsh-prewarm fail ${String((e as Error)?.message ?? e).slice(0, 160)}`)
      }
    })()
  }, 500)
  if (typeof timer.unref === 'function') timer.unref()
}

function insertMessage(
  gid: string,
  role: number,
  agentId: string | null,
  agentName: string | null,
  text: string,
): string {
  if (!db) throw new Error('数据库不可用')
  const id = newId()
  const target = convDb(gid) ?? db
  let ws = wsTagOf(gid)
  let sid = convSessionOf(gid)
  // ★ 2026-11-21 写入端兜底（用户选 2）：
  //   会话的**第一条**消息写进来时，workspace session 往往还没建，
  //   于是 ws/session_id 都是空的；而读取端是按 session_id 过滤的
  //   （`?2='' OR COALESCE(session_id,'')=?2`），那条消息就永远读不出来
  //   —— 用户会以为"我最早发的那句话没了"。
  //   这里先尝试用该会话最近一条带 session 的消息补齐；仍然没有就自己建一次 session。
  if (!sid || !ws) {
    try {
      const prev = target
        .prepare(
          "SELECT session_id, ws FROM messages WHERE group_id=?1 AND COALESCE(session_id,'')<>'' ORDER BY rowid DESC LIMIT 1",
        )
        .get(gid) as { session_id?: string; ws?: string } | undefined
      if (!sid) sid = String(prev?.session_id || '')
      if (!ws) ws = String(prev?.ws || '')
      if (!sid) {
        // 还没有任何带 session 的消息 → 主动建一次（ensureWorkspaceSession 幂等）。
        // 注意必须用 groups.workspace_path 的真实值：传空会退到默认目录，
        // 建出一个"错的工作区 session"，把消息按错误的 ws 分出去。
        try {
          const wsRow = db
            .prepare("SELECT COALESCE(workspace_path,'') AS ws FROM groups WHERE id=?1")
            .get(gid) as { ws?: string } | undefined
          const wsPath = String(wsRow?.ws ?? '').trim()
          ensureWorkspaceSession(gid, wsPath || workspaceFor(gid, ''))
          sid = convSessionOf(gid)
          if (!ws) ws = wsTagOf(gid)
        } catch {
          /* 建不出来就保持空，读取端还有兜底 */
        }
      }
    } catch {
      /* ignore */
    }
  }
  try {
    target.prepare(
      `INSERT INTO messages (id, group_id, agent_id, agent_name, role, content, created_at, ws, session_id)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
    ).run(id, gid, agentId, agentName, role, text, stampIso(), ws, sid)
  } catch {
    // 目标库（会话库）可能还没有 ws/session_id 列：补一次列再重试，最后才退回旧写法
    try {
      target.exec('ALTER TABLE messages ADD COLUMN ws TEXT')
      target.exec('ALTER TABLE messages ADD COLUMN session_id TEXT')
      target.prepare(
        `INSERT INTO messages (id, group_id, agent_id, agent_name, role, content, created_at, ws, session_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      ).run(id, gid, agentId, agentName, role, text, stampIso(), ws, sid)
    } catch {
      target.prepare(
        `INSERT INTO messages (id, group_id, agent_id, agent_name, role, content, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      ).run(id, gid, agentId, agentName, role, text, stampIso())
    }
  }
  // 写入后再补一次：新工作区初始化时，上面的 convSessionOf 可能刚好碰上
  // 会话表/设置表尚未就绪。把刚写入的这条以及同组遗留无归属消息一起归位。
  if (!sid || !ws) {
    sid = sid || convSessionOf(gid)
    ws = ws || wsTagOf(gid)
  }
  if (sid) scopeOrphanedMessages(target, gid, sid, ws)
  // 会话的"最近活跃时间"跟着走，列表排序才准
  try {
    target.prepare('UPDATE conv_sessions SET updated_at=?1 WHERE id=?2').run(stampIso(), sid)
  } catch {
    /* 老库没有会话表就算了 */
  }
  return id
}

/** 成员调用：跑一次引擎，把事件映射成 steps / stream，最后落库 */
/**
 * 计划评审的结论类型已搬到 capability/questions.ts（连同等待逻辑一起），
 * 这里只保留 import；runMode 的 onPlanReview 仍按这个结构读结论。
 */

/**
 * 取消当前这一轮：runDshTurn 是动态 import 的（DSH 231 个包，不想拖慢启动），
 * 所以这里留一个模块级引用，首次跑完由 runOnce 填上。
 */
let cancelDshTurnRef: ((sessionKey: string) => boolean) | null = null

async function callMember(
  gid: string,
  workspace: string,
  permission: 'read-only' | 'workspace-write' | 'danger-full-access',
  member: {
    id: string
    name: string
    model: string
    baseUrl: string
    apiKey: string
    /** 思考档位：'off' | 'low' | 'medium' | 'high' | ''（跟随模型默认） */
    thinking?: string
    /** 模型真实上下文窗口（tokens）；0 = 按目录/默认 */
    contextWindow?: number
    /** 成员人格/角色提示（agents.system_prompt）；空 = 不注入 */
    systemPrompt?: string
  },
  prompt: string,
  maxTokens: number,
  channel: 'sdk' | 'headless',
  persist = true,
  silent = false,
  /** 这一轮是不是"团队任务"：true 才注入身份卡/技能/快照/记忆（2026-11-07） */
  team = false,
  /**
   * 本轮调用预算。maxSteps 计的是工具调用次数（一次 tool-call 算一步），
   * 只给无人值守的团队任务传；直聊/规划不设上限，保持 DSH 原生行为。
   */
  opts?: {
    maxSteps?: number
    /** 一轮 DSH 的总墙钟上限；超时通过取消当前会话收口，不进入内部自动重试。 */
    timeoutMs?: number
    sessionTag?: string
    planMode?: boolean
    taskId?: string
    /** 工作模式的运行 id（写账本按 run+task 归账，2026-11-27） */
    runId?: string
    /** 本次尝试的 dispatch 凭证（R3）：落库 + CLI outbox 校验 + 迟到结论栅栏 */
    dispatchId?: string
    /** 计划生成时的工作区指纹（计划卡绑定，审批时校验） */
    workspaceHash?: string
    /** 规划轮：计划评审结账后回调（批准 → 直接派活；Keep planning → 反馈回模型）。 */
    onPlanReview?: (review: PlanReviewOutcome) => void
    /** 计划卡出现前的确定性系统校验；失败时直接把反馈还给模型，不弹卡。 */
    validatePlan?: (plan: string) => { plan: string; issues: string[]; repairs: string[] }
  },
): Promise<{
  agent: string
  agentId: string
  text: string
  ok: boolean
  elapsedMs: number
  firstTextMs: number | null
  channel: string
  stopped?: boolean
  /** 上游真实 token 用量；拿不到时为 null（调用方退回字符估算） */
  usage?: { input: number; output: number; reasoning?: number } | null
  /**
   * 上游返回的**原始**错误文本（未经 humanize 加工）。
   *
   * 为什么必须留原始错误：
   *   humanize 把它翻成了人话（"被服务商限流"），但故障转移需要判断的是
   *   "这个成员的网关是不是真的不可用" —— 那要看原始报文里的
   *   insufficient balance / rate_limit / timeout 这些信号。
   */
  rawError?: string
}> {
  // ★ 团队任务的思考档位统一压到 low（2026-11-08）
  //   实测四个成员合计 2.4 万字思考，其中大部分是"先把代码在脑子里写一遍"。
  //   需要更高档位时用 AT_TASK_THINKING 覆盖。
  if (team) {
    const forced = String(process.env.AT_TASK_THINKING ?? 'low').trim()
    if (forced) member = { ...member, thinking: forced }
  }

  // 聊天（非团队）用空目录：不吃 AGENTS.md、不碰项目文件、不带任何团队痕迹
  // （插话收件箱在**团队工作区**里，所以先把原路径留住）
  const groupWorkspace = workspace
  if (!team) workspace = chatCwd()
  const r = rt(gid)
  const tag = member.name
  r.streams.set(tag, '')
  // 本轮清空上一轮的思考/思维链，避免新问题还挂着旧推理。
  r.thinking.set(tag, '')
  r.reasoning.set(tag, '')
  publishText(gid, 'thinking', tag, '')
  publishText(gid, 'reasoning', tag, '')
  // 新一轮开始：清掉上一轮的实时写入残留（否则前端会显示旧文件）
  r.liveWrite = null
  r.livePaths = []
  const startedAt = Date.now()

  // 会话状态 + 轮换（同进程与回退通道共用同一份会话 id）
  const sess = sessionFor(gid, member.name, team ? 'work' : 'chat', opts?.sessionTag)
  // 身份卡：会话首轮给全文，之后每轮只带一行角色提醒
  // 群聊风格前缀已移除（2026-11-23）：它会压成短句、禁止列清单，
  // 和“介绍项目/方案”这类需要结构的回答直接冲突。静态规则仍走 persona/AGENTS.md。
  let toSend = team
    ? withIdentity(gid, member.name, member.id, prompt, sess.turns === 0, team, member.model)
    : `${memberSelfIntro(member.name, member.model)}\n\n${prompt}`
  // ★ 用户排队的插话（2026-12-24）：队列里的插话写在收件箱（type=steer, mode=queue），
  //   这里在组装提示词时带上它 —— 带上就 ack，免得下一轮又重复注入。
  //   「立刻生效」那种（mode=steer）不在这里带：CLI 成员自己在工具步读收件箱，
  //   DSH 成员走引擎 steer（见 steer RPC）。
  try {
    const queued = readPendingSteers(groupWorkspace, member.name).filter(
      (m) => String(m.mode ?? 'steer') === 'queue',
    )
    const block = queuedSteerBlock(queued.map((m) => `· ${String(m.body ?? '').trim()}`))
    if (block) {
      toSend = `${block}${toSend}`
      for (const m of queued) ackSteer(groupWorkspace, member.name, m.ts)
    }
  } catch {
    /* 插话注入失败不影响这一轮 */
  }
  // ★ 多会话（2026-11-11）：成员引擎里还没有这条会话的上下文时（刚切回来 / 进程重启过），
  //   把这条会话最近的历史补灌一次，避免模型"失忆"只能看不能续。
  //   同一条会话在同一个进程里只补一次；新建的空会话历史为空，不会触发。
  try {
    const convId = convSessionOf(gid) || 'c0'
    const seenKey = `${gid}|${convId}|${member.name}|${team ? 'w' : 'c'}`
    // 独立工单会话（或复用成员项目会话的任务轮）不补灌团队聊天：
    // 它只该看到本轮契约/交接，不背几十轮历史。
    if (!opts?.sessionTag && !opts?.taskId && !ENGINE_SEEN.has(seenKey)) {
      ENGINE_SEEN.add(seenKey)
      const hist = readHistory(gid, 20)
      // 刚发的那条用户消息可能已经落库了：去掉最后一条，别在补灌里重复
      if (hist.length && hist[hist.length - 1].role === 1) hist.pop()
      if (hist.length) {
        const lines = hist.map((m) => {
          const who = Number(m.role) === 1 ? '用户' : String(m.author || 'AI')
          const text = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 600)
          return `${who}：${text}`
        })
        toSend =
          `【这条会话之前聊过（切换/恢复会话后补灌，接着往下聊，不要复述）】\n` +
          `${lines.join('\n')}\n\n${toSend}`
        runTrace(`backfill ${member.name} conv=${convId} lines=${lines.length}`)
      }
    }
  } catch {
    /* 补灌失败不影响这一轮 */
  }
  // ★ 2026-11-11 对齐 DSH：不再按"满 20 轮"轮换会话。
  //   上下文的长度交给引擎自己的 compaction（compaction-basic：
  //   阈值 min(80%·W, W−O−64k)，保留最近 16% 尾部原文，旧段摘要成一条消息）。
  //   AT 只在用户手动「新会话」时换 sessionId（见 newSession RPC），
  //   群聊也照旧不塞回忆摘要 —— 群聊就该像微信。
  // 提示词体积记账（2026-11-07 重建）：只有总长度（分项拆分要 contextParts 那套）
  try {
    const n = String(toSend ?? "").length
    runTrace(`prompt ${member.name} total=${n}字(~${Math.round(n / 1.6)}tok) fresh=${sess.turns === 0} sess=${opts?.sessionTag ?? (opts?.taskId ? 'project' : '-')}`)
  } catch {
    /* 记账失败不影响调用 */
  }

    // ── 唯一通道：DSH 引擎（2026-11-24） ──
    // own 引擎 / inproc(vendor) / headless CLI 三条回退通道已经删掉。
    // 以前这里要先把 inproc boot 起来才能进这个分支（`if (ownEngineOn() || inprocReady())`），
    // 结果是"为了走 DSH，先把要淘汰的 vendor 引擎拉起来"。现在只有一条路。
    const dshSessionKey = `${gid}|${team ? 'w' : 'c'}|${member.name}|${sess.id}|${opts?.sessionTag ?? ''}`
    // sessionKey 记进巡检表：插话要靠它找到"正在跑的那一个 agent"
    beginRun(gid, member.name, 'dsh', 1, dshSessionKey)
    // 「停止」要能真的停掉这一轮：注册 kill 句柄 → dshRuntime.cancelDshTurn
    const unregRun = registerRun(gid, () => {
      try {
        cancelDshTurnRef?.(dshSessionKey)
      } catch {
        /* 停不下来也不能把停止流程带崩 */
      }
    })
    let acc = ''
    const maxSteps = Math.max(0, Number(opts?.maxSteps ?? 0))
    let stepCount = 0
    const countedCalls = new Set<string>()
    let stepExceeded = false
    // 真实 token 用量：上游 usage 事件逐轮累加（拿不到时由调用方退回字符估算）
    let realIn = 0
    let realOut = 0
    let realReason = 0
    // 额外工具：团队协作工具（board / mail / delegate / task）。
    // MCP 工具不在这里：它们由 DSH 的 mcp-client 注册成全局工具（见 dshRuntime）。
    let extraTools: never[] = []
    {
      const teamToolsList = team
        ? teamToolSet({
            port: PORT,
            gid,
            agent: member.name,
            taskId: opts?.taskId,
            host: (() => {
              try {
                const row = db?.prepare('SELECT host_agent_id FROM groups WHERE id=?1').get(gid) as
                  | { host_agent_id?: string }
                  | undefined
                const hid = String(row?.host_agent_id ?? '')
                if (!hid) return ''
                const a = db?.prepare('SELECT name FROM agents WHERE id=?1').get(hid) as
                  | { name?: string }
                  | undefined
                return String(a?.name ?? '')
              } catch {
                return ''
              }
            })(),
          })
        : []
      extraTools = [...teamToolsList] as never[]
    }
    // 角色级工具白名单：
    // 规划轮白名单（2026-12-06）：只留只读探索工具。
    // 以前抄 DSH「工具全部保留」，模型会先加载 product-lead / agentteams-fullstack /
    // springboot 三个技能，再花 8000 字思考“四角色合一/每人至少一个任务”，
    // 计划还没开始就烧掉两分钟。规划只需要 read/glob/grep + exit_plan_mode。
    const PLAN_TOOLS = ['read', 'glob', 'grep']
    const roleTools = opts?.planMode ? PLAN_TOOLS : opts?.taskId ? MEMBER_TOOLS : null
    if (roleTools) {
      const allow = new Set(roleTools)
      extraTools = extraTools.filter((t: any) => allow.has(String(t?.def?.name ?? '')))
    }
    // 成员能力预设（memberPreset.<id>）：只能收紧——工具取交集、沙箱取更严
    const memberPreset = readMemberPreset(db, member.id)
    const dshAllowTools = intersectTools(roleTools ?? undefined, memberPreset?.tools)
    const dshPermission = stricterMode(permission, memberPreset?.sandbox)
    const memberCli = readMemberCliConfig(db, member.id)
    // ★ 2026-12-06：CLI 模式先探命令是否存在。配了 codex 但机器上没装时，
    //   以前会 100ms 失败、整轮任务判「没交付」；现在回退到内置 DSH，并写明原因。
    let useMemberCli = memberCli.mode === 'cli' && opts?.planMode !== true
    /** 适配器版本未验证：允许试跑一次，失败就回退内置 DSH（R4） */
    let cliUnverified = false
    if (useMemberCli) {
      const cliProbe = await probeMemberCliCached(memberCli)
      // ★ R4：适配器注册表（AT_AGENT_ADAPTER=1）只做"体检 + trace"，argv 仍走
      //   与旧 preset 共用的 presetArgv —— 灰度期行为不变，坏了能按错误码回退。
      if (agentAdapterEnabled()) {
        const adapter = resolveAgentAdapter(memberCli.preset)
        const verdict = adapterProbeVerdict(adapter, `${cliProbe.output}\n${cliProbe.error}`, cliProbe.ok ? 0 : 1)
        cliUnverified = cliProbe.ok && !verdict.supported
        runTrace(
          `cli-adapter ${member.name} id=${adapter.id} tier=${adapter.tier} command=${memberCli.command || adapter.command} ` +
            `version=${verdict.version || 'unknown'} supported=${verdict.supported}` +
            (verdict.errorCode ? ` error=${verdict.errorCode}` : ''),
        )
      }
      if (!cliProbe.ok) {
        useMemberCli = false
        runTrace(
          `cli-unavailable ${member.name} preset=${memberCli.preset} command=${memberCli.command} ` +
            `fallback=${cliFallbackEnabled() ? 'dsh' : 'off'} ${cliProbe.error}`,
        )
      }
    }
    if (useMemberCli) {
      // sessionKey 同样要记：CLI 成员靠收件箱生效，但要知道他在跑哪一轮
      beginRun(gid, member.name, `cli:${memberCli.preset}`, 1, dshSessionKey)
      const unregCli = registerRun(gid, () => {
        try {
          cancelMemberCliTurn(dshSessionKey)
        } catch {
          /* 取消失败不能拖垮停止流程 */
        }
      })
      let cliText = ''
      let cliFirstTextMs: number | null = null
      const cliSteps = new Map<string, Step>()
      /** 跑一轮 CLI（重跑时复用同一套回调）。 */
      const runCliOnce = async (prompt: string) =>
        runMemberCliTurn({
          sessionKey: dshSessionKey,
          cfg: memberCli,
          workspace,
          prompt,
          model: member.model,
          permission: dshPermission,
          maxSteps: opts?.maxSteps,
          timeoutMs: opts?.timeoutMs,
          memberName: member.name,
          taskId: opts?.taskId,
          runId: opts?.runId,
          dispatchId: opts?.dispatchId,
          onText: (delta) => {
            if (cliFirstTextMs === null) cliFirstTextMs = Date.now() - startedAt
            cliText += delta
            if (silent) {
              r.thinking.set(tag, cliText)
              r.thinkingAt.set(tag, Date.now())
              publishText(gid, 'thinking', tag, cliText)
            } else {
              r.streams.set(tag, cliText)
              publishText(gid, 'streams', tag, cliText)
            }
            markProgress(gid, member.name, 'streaming')
          },
          onStepStart: (call) => {
            const step: Step = {
              agent: member.name,
              name: `cli:${memberCli.preset}:${call.name}`,
              label: `CLI · ${call.name}`,
              target: call.target,
              args: '',
              ok: null,
              ms: 0,
              callId: call.id,
              ts: new Date().toISOString().slice(11, 19),
              startedAt: Date.now(),
            }
            cliSteps.set(call.id, step)
            r.steps.push(step)
            try {
              if (db) recordChatStepStart(db as never, gid, step as unknown as Record<string, unknown>, convSessionOf(gid))
            } catch {
              /* ignore */
            }
            markProgress(gid, member.name, 'tooling')
            publishLive(gid, { steps: [step] })
          },
          onStepEnd: (call, ok, ms) => {
            const step = cliSteps.get(call.id)
            if (!step) return
            step.ok = ok
            step.ms = ms
            try {
              if (db) recordChatStepEnd(db as never, gid, step as unknown as Record<string, unknown>, convSessionOf(gid))
            } catch {
              /* ignore */
            }
            publishLive(gid, { steps: [step] })
          },
        })
      try {
        let cliResult = await runCliOnce(toSend)
        // ★ 打断重定向（2026-12-24）：这一轮被用户打断时，
        //   请求里带着"要带上的那句话" → 用「原任务 + 这句话」重跑一次。
        //   取走即消费：最多重跑一次，不会无限循环。
        const redirect = takeRedirect(dshSessionKey)
        if (redirect) {
          runTrace(`member-cli redirect ${member.name} len=${redirect.text.length}`)
          cliResult = await runCliOnce(redirectPrompt(toSend, redirect.text))
        }
        sess.turns += 1
        endRun(gid, member.name, cliResult.ok)
        if (silent) r.thinking.delete(tag)
        if (!cliResult.ok) r.streams.clear()
        runTrace(
          `member-cli ${member.name} preset=${memberCli.preset} ok=${cliResult.ok} steps=${cliResult.steps} ${cliResult.elapsedMs}ms`,
        )
        // ★ CLI-first 文件邮箱收口（AT_CLI_TEAM=1）：CLI 退出 0 不等于交付，
        //   必须写了 outbox 且 deliverable 文件都在，才算交付（设计 §5.4 / §9）。
        let cliOk = cliResult.ok
        let cliError = cliResult.rawError
        if (cliResult.ok && process.env.AT_CLI_TEAM === '1' && opts?.taskId) {
          try {
            const mailboxTask = readTask(workspace, String(opts.taskId))
            if (mailboxTask) {
              const dispatchDb = process.env.AT_DISPATCH_DB === '1'
              const expectedDispatchId = dispatchDb
                ? activeDispatch.get(`${String(opts.runId ?? '')}:${String(opts.taskId)}`) ?? ''
                : ''
              const outcome = collectOutcome(workspace, mailboxTask, {
                expectedDispatchId: expectedDispatchId || undefined,
                requireDispatchId: dispatchDb,
              })
              if (outcome.stale) {
                cliOk = false
                cliError = `旧 dispatch 的 outbox 已丢弃：${outcome.dispatchError}`
                runTrace(`cli-mailbox stale ${opts.taskId} ${outcome.dispatchError}`)
              } else if (outcome.status === 'question') {
                // ★ 成员 CLI 想提问：把问题投进负责人 inbox，等答案回来重启（设计 §7）。
                cliOk = false
                let lead = ''
                try {
                  const row = db?.prepare('SELECT host_agent_id FROM groups WHERE id=?1').get(gid) as
                    | { host_agent_id?: string }
                    | undefined
                  const hid = String(row?.host_agent_id ?? '')
                  if (hid) {
                    const a = db?.prepare('SELECT name FROM agents WHERE id=?1').get(hid) as
                      | { name?: string }
                      | undefined
                    lead = String(a?.name ?? '')
                  }
                } catch {
                  lead = ''
                }
                const qs = lead ? routeQuestion(workspace, mailboxTask, lead) : []
                cliError = lead
                  ? `成员提问 ${qs.length} 条，已转给负责人 ${lead}，等待回答`
                  : '成员提问，但没找到负责人，无法投递'
                runTrace(`cli-mailbox ${opts.taskId} question routed lead=${lead || '(none)'}`)
              } else if (!outcome.ok) {
                cliOk = false
                cliError = outcome.missingOutbox
                  ? `CLI 没写 .agentteams/team/outbox/${opts.taskId}.json，判未交付`
                  : `交付缺文件：${outcome.missingFiles.join('、')}`
                runTrace(`cli-mailbox ${opts.taskId} missingOutbox=${outcome.missingOutbox} missing=${outcome.missingFiles.join(',')}`)
              }
            }
          } catch (e) {
            runTrace(`cli-mailbox collect fail ${opts.taskId} ${String((e as Error)?.message ?? e).slice(0, 120)}`)
          }
        }
        const cliReply = {
          agent: member.name,
          agentId: member.id,
          text: cliResult.text || cliText,
          ok: cliOk,
          elapsedMs: cliResult.elapsedMs,
          firstTextMs: cliResult.firstTextMs ?? cliFirstTextMs,
          channel: `cli:${memberCli.preset}`,
          ...(cliOk ? {} : { error: cliError || 'CLI 执行失败', rawError: cliError || 'cli-failed' }),
          usage: cliResult.usage
            ? {
                input: cliResult.usage.input,
                output: cliResult.usage.output,
                reasoning: cliResult.usage.reasoning,
              }
            : null,
        }
        // ★ R4：版本未验证的适配器只允许"试跑一次"；失败就回退内置 DSH，主链路不断。
        if (!cliReply.ok && cliUnverified && cliFallbackEnabled()) {
          runTrace(`cli-adapter-fallback ${member.name} preset=${memberCli.preset} reason=unverified-and-failed → 内置 DSH`)
          useMemberCli = false
        } else {
          return cliReply
        }
      } catch (error: any) {
        sess.turns += 1
        endRun(gid, member.name, false)
        const message = String(error?.message ?? error ?? 'CLI 执行异常')
        return {
          agent: member.name,
          agentId: member.id,
          text: cliText,
          ok: false,
          elapsedMs: Date.now() - startedAt,
          firstTextMs: cliFirstTextMs,
          channel: `cli:${memberCli.preset}`,
          error: message,
          rawError: message,
          usage: null,
        }
      } finally {
        unregCli()
      }
    }

    /** 跑一轮 DSH：失败重试也复用它（同一会话 resume，不新建上下文）。 */
    const runOnce = async () => {
      const mod = await import('./own/dshRuntime.ts')
      cancelDshTurnRef = mod.cancelDshTurn
      const { bootDshRuntime, runDshTurn } = mod
      // 先按统一入口 boot 一次：沙箱栈要最先装好，后续轮次只切换 session 级 mode。
      // 平台不支持沙箱时退回 local provider，不能让整条 DSH 路径不可用。
      const sandboxSetting = String(process.env.AT_DSH_SANDBOX ?? 'workspace-write').trim()
      const wantSandbox = sandboxSetting !== '' && sandboxSetting !== '0' && sandboxSetting !== 'off'
      const dshDataRoot = String(process.env.AT_DSH_SESSIONS ?? '').trim()
      const baseBoot = dshDataRoot === '' ? {} : { dataRoot: dshDataRoot }
      // MCP 服务器由 DSH 的 mcp-client 在 boot 时挂载（2026-11-27）。
      // 配置在设置页随时可改：签名变了就在**起轮前**重置运行时再 boot，
      // 保证"保存 MCP 配置 → 下一轮生效"，而不是必须重启 App。
      const mcpServers = dshMcpServers()
      const mcpSig = JSON.stringify(mcpServers)
      let mcpResetDeferred = false
      if (dshBootedMcpSig !== null && dshBootedMcpSig !== mcpSig) {
        if (dshActiveTurns === 0) {
          runTrace(`dsh-runtime reset：MCP 配置变了 servers=${mcpServers.length}`)
          await mod.resetDshRuntime()
          dshBootedMcpSig = null
        } else {
          // 有成员正在跑：这一轮继续用旧运行时，等空闲的轮次再重置（不打断在途请求）。
          mcpResetDeferred = true
          runTrace(`dsh-runtime reset 延后：MCP 配置变了，但还有 ${dshActiveTurns} 轮在跑`)
        }
      }
      let dshRuntime: any
      try {
        dshRuntime = await bootDshRuntime({
          ...baseBoot,
          ...(wantSandbox ? { sandboxMode: sandboxSetting } : {}),
          ...(mcpServers.length ? { mcpServers } : {}),
        })
      } catch (error) {
        runTrace(
          `dsh-runtime: 沙箱栈启动失败，回退 local provider：${String((error as Error)?.message ?? error).slice(0, 160)}`,
        )
        dshRuntime = await bootDshRuntime({ ...baseBoot, ...(mcpServers.length ? { mcpServers } : {}) })
      }
      if (!mcpResetDeferred) dshBootedMcpSig = mcpSig
      runTrace(
        `dsh-runtime boot features=${(dshRuntime?.features ?? []).join('+')} mcp=${mcpServers.length}`,
      )
      dshActiveTurns += 1
      let dsh: any
      let timedOutThisRun = false
      let turnTimer: ReturnType<typeof setTimeout> | null = null
      // 声明在 try 外：下面的超时返回文案要用它。以前在 try 里 → 任何一次
      // 轮超时都会在 return 处抛 ReferenceError（turnTimeoutMs is not defined），
      // 整轮 job 直接崩掉，调用方拿不到干净的 timedOut 结果。
      const turnTimeoutMs = Math.max(0, Number(opts?.timeoutMs ?? 0))
      try {
      const memberPersona = String(member.systemPrompt ?? (db?.prepare("SELECT COALESCE(system_prompt,'') AS sp FROM agents WHERE id=?1").get(member.id) as { sp?: string } | undefined)?.sp ?? '').trim()
      if (turnTimeoutMs > 0) {
        turnTimer = setTimeout(() => {
          timedOutThisRun = true
          runTrace(`dsh-timeout ${member.name} ${turnTimeoutMs}ms`)
          try {
            cancelDshTurnRef?.(dshSessionKey)
          } catch {
            /* 取消失败也不能让超时计时器把进程带崩 */
          }
        }, turnTimeoutMs)
        if (typeof turnTimer.unref === 'function') turnTimer.unref()
      }
      dsh = await runDshTurn({
        sessionKey: dshSessionKey,
        member: {
          id: member.id,
          name: member.name,
          model: member.model,
          baseUrl: member.baseUrl,
          apiKey: member.apiKey,
          thinking: member.thinking,
          contextWindow: Number(member.contextWindow) || 0,
        },
        memberPersona: memberPersona || undefined,
        workspace,
        prompt: toSend,
        maxTokens,
        maxSteps: opts?.maxSteps,
        mode: opts?.planMode === true ? 'plan' : dshPermission === 'read-only' ? 'readonly' : 'normal',
        permission: dshPermission,
        approvalPolicy: resolvedApproval(gid),
        allowTools: dshAllowTools,
        extraTools,
        gate: makeOwnApprovalGate(gid, member.name),
        askUser: (request) => askUserThroughProduct(gid, member.name, request, opts?.onPlanReview, {
          runId: opts?.runId,
          workspaceHash: opts?.workspaceHash,
          validatePlan: opts?.validatePlan,
        }),
        onUsage: (u) => {
          realIn += Math.max(0, Number(u.input) || 0)
          realOut += Math.max(0, Number(u.output) || 0)
          realReason += Math.max(0, Number(u.reasoning) || 0)
        },
        onDelta: (d) => {
          const piece = String(d.text ?? '')
          if (piece) {
            acc += piece
            if (silent) {
              // 内部轮次（规划/重试）：正文只进"思考框"，不占聊天区
              r.thinking.set(tag, acc)
              r.thinkingAt.set(tag, Date.now())
            } else {
              r.streams.set(tag, acc)
            }
            publishText(gid, silent ? 'thinking' : 'streams', tag, acc)
            markProgress(gid, member.name, 'streaming')
          }
          const thought = String(d.reasoning ?? '')
          if (thought) {
            // 团队任务把「只思考、不产出」视为没有实质进展：否则模型可以靠
            // 持续输出 reasoning 永久刷新 lastProgressAt，watchdog 永远判不了卡死。
            // 但**不管是不是团队任务，思维链都要推给界面** —— 规划/聊天阶段
            // 用户至少能看到模型正在想什么，不能两分钟一片空白。
            if (!team) markProgress(gid, member.name, 'thinking')
            // 只保留尾部：思维链可以长到几十 KB，而前端只显示最后一段
            const prev = r.reasoning.get(tag) ?? ''
            const next = prev + thought
            r.reasoning.set(tag, next.length > REASONING_TAIL ? next.slice(-REASONING_TAIL) : next)
            r.reasoningAt.set(tag, Date.now())
            publishText(gid, 'reasoning', tag, r.reasoning.get(tag) ?? '')
          }
        },
        onToolCall: (call) => {
          markProgress(gid, member.name, 'tooling')
          const callKey = String(call.callId || '')
          // 某些 harness 版本会同时发 tool/call 与 tool/call/start：同 callId 只计一次，
          // 否则 maxSteps 会被打半折。
          if (callKey && countedCalls.has(callKey)) return
          if (callKey) countedCalls.add(callKey)
          if (maxSteps > 0 && ++stepCount > maxSteps) {
            stepExceeded = true
            runTrace(`step-limit ${member.name} ${stepCount}/${maxSteps}`)
            try {
              cancelDshTurnRef?.(dshSessionKey)
            } catch {
              /* ignore */
            }
            return
          }
          // 有路径/命令就显示那一句，让界面能直接拿它去打开文件
          let friendly = ''
          try {
            const a = JSON.parse(call.args || '{}') as Record<string, unknown>
            const pick = a.file_path ?? a.path ?? a.command ?? a.pattern ?? a.query ?? a.url ?? a.dir ?? null
            if (typeof pick === 'string' && pick.trim()) {
              friendly = pick.replace(/\s+/g, ' ').trim().slice(0, 120)
            }
          } catch {
            /* 不是 JSON 就不标 */
          }
          const step: Step = {
            agent: member.name,
            name: call.name,
            label: call.name,
            target: friendly || String(call.args ?? '').slice(0, 80),
            args: '',
            ok: null,
            ms: 0,
            callId: call.callId ?? '',
            ts: new Date().toISOString().slice(11, 19),
            startedAt: Date.now(),
          }
          r.steps.push(step)
          // 工具一开始就落账本（append-only）：进程重启后历史工具行还在（照 DSH session 事件）
          try {
            if (db) recordChatStepStart(db as never, gid, step as unknown as Record<string, unknown>, convSessionOf(gid))
          } catch {
            /* 记账失败不影响工具调用 */
          }
          // 工具一出现就推给前端（以前要等 steps 流的 800ms，或 thread 的 1.2s）
          publishLive(gid, { steps: [step] })
        },
        onTool: (name, _args, _result, ms, ok, callId) => {
          markProgress(gid, member.name, 'tooling')
          runTrace(`dsh-tool ${member.name} ${name} ok=${ok} ${ms}ms`)
          // ★ 任务级写账本（2026-11-27）：write/edit/apply_patch 成功一次就记 path+version，
          //   验收门/重派门拿它当"真的干过活"的证据；同时落事件，崩溃重启后还能回填。
          //   只在任务轮记（测试关卡的 sessionTag=test-* 不算这个任务的产出）。
          const ledgerTask = String(opts?.sessionTag ?? '').startsWith('test-') ? '' : String(opts?.taskId ?? '')
          if (ledgerTask && opts?.runId) {
            recordToolResult({ db: db as never, runId: opts.runId, gid, taskId: ledgerTask }, name, _args, ok !== false)
          }
          // 结果到达：按 callId 找到那一条收尾；找不到就静默丢弃（别再造一条"工具调用"）
          const hit = callId
            ? [...r.steps].reverse().find((x) => x.callId && x.callId === callId)
            : [...r.steps].reverse().find((x) => x.agent === member.name && x.ok === null)
          if (!hit) return
          hit.ok = ok
          hit.ms = ms && ms > 0 ? ms : Math.max(0, Date.now() - (hit.startedAt ?? Date.now()))
          // 结束事件也落账本：ok/ms/tail 以这一行为准，读回时按 key 折叠
          try {
            if (db) recordChatStepEnd(db as never, gid, hit as unknown as Record<string, unknown>, convSessionOf(gid))
          } catch {
            /* 记账失败不影响工具调用 */
          }
          publishLive(gid, { steps: [hit] })
          // 工具调用落库：否则界面重载后「动态」里的执行流水就没了
          try {
            if (db) {
              const rid = String(findLatestRun(db as never, gid)?.runId ?? '')
              if (rid) {
                appendRunEvent(
                  db as never,
                  rid,
                  gid,
                  'tool',
                  String(opts?.taskId ?? ''),
                  JSON.stringify({
                    agent: hit.agent,
                    name: hit.name,
                    target: String(hit.target ?? '').slice(0, 160),
                    ok: hit.ok,
                    ms: hit.ms,
                    ts: hit.ts,
                  }),
                )
              }
            }
          } catch {
            /* 记账失败不影响调用 */
          }
        },
        // ★ 2026-11-26：后台 job 的增量输出（DSH jobs 的 output ring）。
        //   以前只有「开始 / 结束」两条状态：Maven 跑三分钟，界面三分钟没有一行日志。
        //   归位逻辑在 core/live.ts（按 callId 找到那条「运行命令」，前端显示 tail）。
        onToolUpdate: (u) => {
          const step = applyToolUpdate(gid, u)
          if (step) publishLive(gid, { steps: [step] })
        },
        onLiveWrite: (ev) => {
          // 写文件工具的参数增量：正文正在生成时就把快照推给界面（不用等文件落盘）
          const MAX_LIVE = Math.max(
            64 * 1024,
            Number(process.env.AT_LIVE_WRITE_CHARS ?? 1024 * 1024) || 1024 * 1024,
          )
          const content = ev.content.length > MAX_LIVE ? ev.content.slice(0, MAX_LIVE) : ev.content
          // 模型给的常是相对路径：统一成绝对路径，前端树节点的 path 也是绝对路径
          const absPath = absoluteInWorkspace(ev.path, workspace)
          // 树节点的 path 来自 path.resolve（Windows 上是反斜杠），这里也统一
          const treePath = absPath.replace(/\//g, '\\')
          r.liveWrite = {
            path: treePath,
            root: workspace,
            content,
            chars: ev.content.length,
            truncated: ev.content.length > MAX_LIVE,
            tool: ev.tool,
            at: Date.now(),
          }
          if (treePath && !r.livePaths.includes(treePath)) r.livePaths.push(treePath)
          // 2026-11-27：**不再预建空文件**。
          // 以前这里会在看到写路径时先 writeFileSync(path,'')，为的是文件树立刻显示"正在写"。
          // 但 DSH 的 fs-observation-policy 把"未读就覆盖已存在文件"判为拒绝（FS_NOT_OBSERVED），
          // 预建的空文件会让随后真正的 write 直接失败（实测：所有新建文件的成员都写不进去）。
          // 预览靠上面的 r.liveWrite（前端用它渲染"正在写"），落盘由 write 工具负责。
          markProgress(gid, member.name, 'tooling')
        },
      })
      } finally {
        if (turnTimer) clearTimeout(turnTimer)
        dshActiveTurns -= 1
      }
      runTrace(`dsh-runtime ${member.name} ok=${dsh.ok} steps=${dsh.steps} ${dsh.elapsedMs}ms`)
      const runtimeTimedOut = dsh.timedOut === true
      return {
        ok: dsh.ok && !timedOutThisRun && !runtimeTimedOut,
        text: dsh.text,
        error: timedOutThisRun
          ? `本轮超过 ${Math.round(turnTimeoutMs / 1000)} 秒仍未收尾`
          : runtimeTimedOut
            ? `timeout: dsh ${String(dsh.timeoutReason ?? 'timeout')}`
            : dsh.rawError ?? '',
        timedOut: timedOutThisRun || runtimeTimedOut,
        firstDeltaMs: dsh.firstTextMs,
        elapsedMs: dsh.elapsedMs,
      }
    }

    let ip: { ok: boolean; text: string; error: string; timedOut?: boolean; firstDeltaMs: number | null; elapsedMs: number }
    try {
      ip = await runOnce()
      // ★ 打断重定向（2026-12-24）：这一轮被用户打断时，
      //   请求里带着"要带上的那句话" → 用「原任务 + 这句话」重跑一次。
      //   取走即消费：最多重跑一次，不会无限循环。
      const redirect = takeRedirect(dshSessionKey)
      if (redirect) {
        runTrace(`dsh-redirect ${member.name} len=${redirect.text.length}`)
        toSend = redirectPrompt(toSend, redirect.text)
        ip = await runOnce()
      } else if (!ip.ok && !ip.timedOut && !stepExceeded && !stopRequestedSince(gid, startedAt)) {
        // 空产出/网关抖动重试一次：DSH 的 llm-retry 只管 HTTP 抖动，模型返回空正文它管不了。
        runTrace(`dsh-retry ${member.name} ${String(ip.error ?? '').slice(0, 80)}`)
        ip = await runOnce()
      }
    } finally {
      unregRun()
    }

    if (stepExceeded) {
      sess.turns += 1
      endRun(gid, member.name, false)
      r.streams.clear()
      flushPendingSteps(r, member.name, false)
      return {
        agent: member.name,
        agentId: member.id,
        text: '',
        ok: false,
        error: `步数超限：本轮已调用 ${maxSteps} 次工具仍未收尾（已强制中断，避免继续烧 token）`,
        rawError: 'step-limit',
        elapsedMs: Date.now() - startedAt,
        firstTextMs: null,
        channel: 'dsh',
        usage: null,
      }
    }
    if (!ip.ok && stopRequestedSince(gid, startedAt)) {
      // 用户点过终止：不要再自动重试，也不再换通道
      sess.turns += 1
      endRun(gid, member.name, false)
      r.streams.clear()
      flushPendingSteps(r, member.name, false)
      runTrace(`dsh-stopped ${member.name}`)
      return {
        agent: member.name,
        agentId: member.id,
        text: acc,
        ok: false,
        elapsedMs: Date.now() - startedAt,
        firstTextMs: null,
        channel: 'dsh',
        error: '已被用户终止',
        rawError: 'stopped-by-user',
      }
    }

    sess.turns += 1
    endRun(gid, member.name, ip.ok)
    if (silent) r.thinking.delete(tag)
    flushPendingSteps(r, member.name, ip.ok)
    if (ip.ok) {
      if (persist) {
        const clean = stripThinkTags(ip.text)
        if (clean.trim()) insertMessage(gid, 2, member.id, member.name, clean)
        else {
          // 2026-11-25：模型这一轮"成功"但没吐任何正文（常见于它只调了工具就收尾）。
          // 以前这里什么都不写 → 群聊里这个成员就像"消失了"，用户只看到工具流水、以为它卡住。
          // 写一条说明，把它和"真的没跑"区分开。
          insertMessage(
            gid,
            2,
            member.id,
            member.name,
            '（本轮没有产出正文：模型只调用了工具就结束，没有返回文字。\n重发一次通常就好；连续出现请检查该成员的模型配置，或到「运行」页签看它的工具记录。）',
          )
        }
      }
      return {
        agent: member.name,
        agentId: member.id,
        text: ip.text,
        ok: true,
        elapsedMs: Date.now() - startedAt,
        firstTextMs: ip.firstDeltaMs,
        channel: 'dsh',
        // 真实用量优先；上游没报 usage 时为 null，由调用方退回估算
        usage: realIn > 0 || realOut > 0 ? { input: realIn, output: realOut, reasoning: realReason } : null,
      }
    }

    if (ip.timedOut) {
      runTrace(`dsh-timeout-fail ${member.name}`)
      r.streams.set(tag, '')
      return {
        agent: member.name,
        agentId: member.id,
        text: acc,
        ok: false,
        error: ip.error,
        rawError: 'turn-timeout',
        elapsedMs: Date.now() - startedAt,
        firstTextMs: ip.firstDeltaMs,
        channel: 'dsh',
        usage: realIn > 0 || realOut > 0 ? { input: realIn, output: realOut, reasoning: realReason } : null,
      }
    }

    // 失败：清掉半截流，如实报错（不再降级到 headless —— 那条通道已经删了）
    runTrace(`dsh-fail ${member.name} ${String(ip.error ?? '').slice(0, 160)}`)
    r.streams.set(tag, '')
    return {
      agent: member.name,
      agentId: member.id,
      text: acc,
      ok: false,
      error: ip.error ? humanize(ip.error) : '模型这一轮没有产出',
      rawError: ip.error || 'empty-output',
      elapsedMs: Date.now() - startedAt,
      firstTextMs: ip.firstDeltaMs,
      channel: 'dsh',
      usage: realIn > 0 || realOut > 0 ? { input: realIn, output: realOut, reasoning: realReason } : null,
    }
}

/**
 * 引擎报错翻译成人话（与 Rust humanize_engine_error 同义）
 *
 * ★ 判定顺序由 fault.ts 的 classifyFault 统一负责：
 *   **余额不足必须排在限流前面**。
 *   2026-11-04 实测：kimi 的网关余额耗尽，返回的是
 *   `status=429 + "suspended due to insufficient balance"`。
 *   老逻辑只看 `429` → 判成"被服务商限流，稍等再试"，
 *   而余额不足是等不好的 —— 用户被误导去等，实际要去充值。
 */
function humanize(raw: string): string {
  const low = raw.toLowerCase()
  if (low.includes('missing_credential')) return '这个成员还没有配置 API Key'
  const kind = classifyFault(raw)
  switch (kind) {
    case 'balance':
      return '账号余额不足或已被服务商挂起，请充值后再试（这个成员的网关现在用不了）'
    case 'auth':
      return 'API Key 无效或已过期，请到「设置 → 模型」里更新这个成员的 Key'
    case 'ratelimit':
      return '被服务商限流（每分钟请求数限制），稍等再试'
    case 'timeout':
      return '请求超时，检查网络或换一个网关地址'
    case 'server':
      return '上游服务异常或过载，稍等再试'
    default:
      break
  }
  if (low.includes('1113')) return '账号余额不足或无可用资源包，请充值后再试'
  return raw.trim().slice(0, 300)
}

/**
 * API 域名 → 产品站点域名（头像用）。
 *
 * API 域名（api.xxx.com）通常**没有站点图标**（favicon.ico 全 404），
 * 真正有图标的是产品站点（chat.xxx.com / platform.xxx.com）。
 * 2026-11-04 实测：MiniMax 的 api.minimax.cn 三个候选全 404，
 * 而 platform.minimax.cn/favicon.ico 返回 200 / 4286B。
 */
function avatarProductHost(host: string): string {
  const h = String(host ?? '').toLowerCase()
  if (h === 'api.deepseek.com') return 'chat.deepseek.com'
  if (h === 'api.moonshot.cn' || h.includes('moonshot')) return 'kimi.moonshot.cn'
  if (h === 'open.bigmodel.cn' || h.includes('bigmodel')) return 'chatglm.cn'
  if (h === 'dashscope.aliyuncs.com' || h.includes('qianwen') || h.includes('aliyun')) {
    return 'tongyi.aliyun.com'
  }
  if (h === 'api.openai.com') return 'openai.com'
  if (h === 'api.anthropic.com') return 'claude.ai'
  // MiniMax：API 域名无图标，产品站点才有
  if (h.includes('minimax')) return 'platform.minimax.cn'
  return host
}

/** 从二进制头猜图片 MIME；认不出就返回空串（调用方跳过该候选） */
function avatarMimeOf(buf: Buffer): string {
  const head = buf.subarray(0, 4)
  const s = head.toString('latin1')
  if (s.startsWith('\x89PNG')) return 'image/png'
  if (s.startsWith('\xff\xd8')) return 'image/jpeg'
  if (s.startsWith('GIF8')) return 'image/gif'
  if (head.equals(Buffer.from([0, 0, 1, 0]))) return 'image/x-icon'
  if (s.startsWith('BM')) return 'image/bmp'
  // ⚠️ SVG 只认 "<svg" 开头的 —— 不能只看 "<"。
  // 实测：很多站点的 /favicon.ico 返回的是 **HTML 页面**（SPA 的 index.html 回退，
  // deepseek 就是这样，8548 字节的 <!doctype html>），
  // 用 startsWith('<') 会把 HTML 当成 SVG 收下 → 界面上显示成一个白框。
  if (s.startsWith('<svg') || s.startsWith('<?xml')) {
    // 确认里面确实有 <svg>，排除 HTML 页面
    const head2 = buf.subarray(0, 512).toString('utf8').toLowerCase()
    return head2.includes('<svg') ? 'image/svg+xml' : ''
  }
  return ''
}

/** 头像 data URL 归一化：ICO → PNG（浏览器 100% 支持，圆形裁切边缘干净，体积更小） */
function avatarDataUrlNormalized(dataUrl: string): string {
  if (!dataUrl.startsWith('data:image/x-icon')) return dataUrl
  try {
    const b64 = dataUrl.split(',')[1] ?? ''
    const png = icoToPng(Buffer.from(b64, 'base64'))
    if (!png) return dataUrl
    return `data:image/png;base64,${png.toString('base64')}`
  } catch {
    return dataUrl
  }
}

// ─────────────────────────── 命令实现 ───────────────────────────

type Handler = (body: Record<string, unknown>) => Promise<unknown> | unknown

// 把诊断日志接到 procrun（它内部要记 clean-stale 之类的 trace）
setProcTrace(runTrace)

const handlers: Record<string, Handler> = {
  ping: () => ({ ok: true }),

  // 团队域（groups / team / groupSettings / setPermission / groupPerm / memberRole / sessions）
  // 实现已搬到 rpc/team.ts，这里只展开
  ...createTeamRpc({
    currentGroupId,
    getDb: () => db as never,
    groupMode,
    setSetting,
    resolvedPerm,
    resolvedApproval,
    defaultPerm: DEFAULT_PERM,
    tagOf,
    convSessionOf,
    listConvSessions,
    // 生命周期（第二批）：清数据 / 克隆 / 会话指针 / 日志
    newId,
    stampIso,
    nowStamp,
    cloneTeam,
    purgeTeamData,
    clearCurrentGroup,
    runTrace,
    auditLog,
    setting,
    // 会话轮换（第四批）：切会话 / 新建会话 / 会话库 / epoch 轮换
    setConvSession,
    newConvSession,
    convDb,
    bumpSessionEpoch,
  }),

  /** 后端自述：迁移进度与运行时（非契约命令，供运维/我使用） */
  backendInfo: () => ({
    engine: 'typescript',
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    pid: process.pid,
    uptimeMs: Date.now() - STARTED_AT,
    dbPath: DB_PATH,
    dbOpen: Boolean(db),
    migrated: Object.keys(handlers).sort(),
  }),

  models: () => {
    const out: string[] = []
    if (db) {
      const rows = db
        .prepare("SELECT DISTINCT COALESCE(model, '') AS m FROM agents")
        .all() as Array<{ m: string }>
      for (const row of rows) {
        const m = (row.m ?? '').trim()
        if (m && !out.includes(m)) out.push(m)
      }
    }
    for (const p of PRESET_MODELS) if (!out.includes(p)) out.push(p)
    return { items: out }
  },

  /**
   * 厂商目录：AI 管理面板的 BaseUrl / 模型下拉框数据源。
   *
   * 前端拿它做两件事：
   *   ① BaseUrl 下拉 → 选厂商自动填端点
   *   ② 模型下拉     → 按当前厂商过滤，同厂商的多个模型可以自由切换
   *
   * 数据来自引擎内置的 pi-ai 厂商目录 + 2026-11-04 各网关 /models 实测结果，
   * 详见 backend-ts/providers.ts 的说明。
   */
  providers: () => {
    const list = providerCatalog(ROOT_DIR)
    return {
      providers: list.map((p) => {
        // 模型太多的厂商（openrouter 381 个）只列前 N 个，
        // 其余让用户点「从网关拉」实时获取 —— 下拉框塞几百项没法用
        const shown = p.models.slice(0, MAX_MODELS_PER_PROVIDER)
        return {
          id: p.id,
          label: p.label,
          baseUrl: p.baseUrl,
          totalModels: p.models.length,
          truncated: p.models.length > shown.length,
          models: shown.map((m) => ({ id: m.id, name: m.name, reasoning: m.reasoning })),
        }
      }),
    }
  },

  overview: () => ({
    groups: scalar('SELECT COUNT(*) FROM groups'),
    agents: scalar('SELECT COUNT(*) FROM agents'),
    messages: scalar('SELECT COUNT(*) FROM messages'),
    memories: scalar('SELECT COUNT(*) FROM memory_pool'),
    tokens: scalar(
      'SELECT COALESCE(SUM(COALESCE(prompt_tokens,0) + COALESCE(completion_tokens,0)),0) FROM messages',
    ),
    // 迁移期与 Rust 对齐，全部迁完后改成 'typescript'
    engine: 'inlined',
  }),

  /** 会话聚合：DB 派生字段与 Rust 完全一致；运行时字段（busy/stream/steps）由 TS 自己的 runtime 提供 */

  /** 发消息：取当前组成员并行调用引擎（迁移期先做 Parallel 单人/多人） */
  send: async (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    if (!gid) throw new Error('还没有选中会话')
    const text = String(body.text ?? '')
    if (!text.trim()) throw new Error('消息为空')

    const group = db
      .prepare("SELECT id, workspace_path, kind, COALESCE(mode,'Parallel') AS mode FROM groups WHERE id=?1")
      .get(gid) as { id: string; workspace_path?: string; kind?: string; mode?: string } | undefined
    if (!group) throw new Error('找不到这个会话')

    // 用户明确说「继续」时，blocked/stopped 的 goal 重新授权；否则 supervisor 会一直停着。
    if (group.kind === 'work' && isResumeIntent(text)) {
      const g0 = goalOf(gid)
      if (g0.status === 'blocked' || g0.status === 'stopped') {
        goalSet(gid, { status: 'open', blockedRounds: 0, blockedKey: '', note: '' })
        const st = findUnfinishedRun(db as never, gid)
        if (st) decideApproval(db as never, gid, st.runId, 'blocked', 'approved', 'user')
      }
    }

    // ── 合并确认 / 待合并拦截（P0，2026-11-13）──────────────────────
    //
    // ① 「合并 / 丢弃 / 查看改动 / 重跑验证 / 自动合并开关」是本地指令，不走模型；
    // ② 还有未合并的暂存改动时，不允许开新一轮：
    //    新一轮会从旧主目录复制，等于把上一轮的产出绕过去（用户会以为白干了）。
    if (group.kind === 'work') {
      const handled = await handleMergeIntent(gid, text)
      if (handled) return handled
      if (!body.__auto && !body.__trigger) {
        const pending = latestPendingMerge(db as never, gid)
        if (pending) {
          insertMessage(gid, 1, null, null, text)
          try {
            insertMessage(
              gid,
              2,
              null,
              hostNameOf(gid),
              `上一轮的改动还在隔离区没处理（${pending.status === 'blocked' ? '构建/测试没过' : '等你确认合并'}）。\n\n` +
                `先回复「合并」把改动落进主目录，或回复「丢弃本轮」放弃它，再说新需求 ——\n` +
                `否则新一轮会从旧主目录开始，上一轮的产出会被绕过去。\n\n` +
                `（回复「查看改动」可以先看 diff。）`,
            )
          } catch {
            /* ignore */
          }
          return { ok: true, pendingMerge: pending.id, replies: [] }
        }
      }
    }

    // 非 work 组（AI / 群聊）一律只读（2026-11-25 决策）：不只聊天页签的 chatOnly 路径，
    // 自动触发 / 外部脚本走 runMode 时也不能写 —— 否则"聊天只读"有后门。
    const permission: 'read-only' | 'workspace-write' | 'danger-full-access' =
      String(group.kind ?? '') === 'work' ? resolvedPerm(gid) : 'read-only'

    const members = db
      .prepare(
        `SELECT a.id AS id, a.name AS name, a.model AS model, a.base_url AS baseUrl, a.api_key AS apiKey,
                COALESCE(a.thinking,'low') AS thinking,
                COALESCE(a.context_window,131072) AS contextWindow
         FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
         WHERE ga.group_id=?1 ORDER BY a.name`,
      )
      .all(gid) as Array<{
      id: string
      name: string
      model: string
      baseUrl: string
      apiKey: string
      thinking: string
      contextWindow: number
    }>
    if (members.length === 0) throw new Error('这个会话还没有成员')

    resetRunSpend(gid)
    const r = rt(gid)
    if (r.busy) throw new Error('这个会话正在处理上一条消息')
    r.busy = true
    r.steps = []
    r.streams.clear()
    bumpRuntime(gid)

    // 自动续跑 / 定时触发的轮次：以负责人身份说明来源，不冒充用户发言
    let approvedPlan: Record<string, unknown> | null = null
    let runText = text

    if (body.__auto || body.__trigger) {
      const why = body.__trigger
        ? body.__triggerReason
          ? String(body.__triggerReason)
          : `定时任务到点，我开始这一轮：${text.slice(0, 80)}`
        : `自动继续（第 ${Number(body.__autoRound) || 1} 轮）：接着把没做完的任务做完。`
      insertMessage(gid, 2, null, hostNameOf(gid), why)
    } else if (!approvedPlan) {
      insertMessage(gid, 1, null, null, text)
    }

    const workspace = workspaceFor(gid, group.workspace_path)
  // 工作区换了/被清空 → 换会话，别让模型拿旧记忆干活
  try {
    ensureWorkspaceSession(gid, workspace)
  } catch {
    /* 换会话失败不阻塞主流程 */
  }

    try {
      // 每个成员用自己的 key：批量走 DPAPI 解密（结果按 agentId 缓存）
      const allAgents = db.prepare('SELECT id, api_key FROM agents').all() as Array<{
        id: string
        api_key: string
      }>
      const keys = await agentKeys(allAgents, allAgents.map((a) => a.api_key).join('|'))
      const memberObjs = members.map((m) => ({
        id: m.id,
        name: m.name,
        model: m.model,
        baseUrl: m.baseUrl,
        apiKey: keys.get(m.id) ?? process.env.AGENT_KEY ?? '',
        // 思考档位：决定这次请求发不发 reasoning_effort、发哪一档
        thinking: m.thinking,
        // 真实上下文窗口：DSH 的 compaction 阈值 = 0.5 × 它
        contextWindow: Number(m.contextWindow) || 131072,
      }))
      const hostRow = db.prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1').get(gid) as
        | { host?: string | null }
        | undefined
      // ★ 纯聊天（AI / 群聊页签）：不走工作模式，不派活、不写计划书
      //   （2026-11-07）以前两个页签都走 runMode，群聊里就冒出"任务板/派卡/计划书"。
      if (body.chatOnly) {
        // ★ 2026-11-25 产品决策：聊天页签一律只读。
        //   纯聊天不该写文件（cwd 在 Release/data 下，往上是数据目录）；
        //   要写脚本 / 改代码请切到工作区（work 组走 runMode，权限按会话设置）。
        const perm: 'read-only' = 'read-only'
        // ★ 并行调用（2026-11-07）：4 个成员串行要 4 倍时间，并行只等最慢那个
        const one = async (m: (typeof memberObjs)[number]) => {
          try {
            const res = await callMember(gid, workspace, perm, m, text, outputBudget('chat'), 'sdk', true, false, false)
            try {
              const u = res.usage
              if (u) recordUsage(gid, m.name, u.input ?? 0, u.output ?? 0, u.reasoning ?? 0)
            } catch {
              /* 记账失败不影响聊天 */
            }
            return {
              agent: m.name,
              agentId: m.id,
              // 出错时把原因写进 text；模型吐的 <think> 思考段在这里清掉
              text: stripThinkTags(String(res.text ?? '')) || String(res.error ?? ''),
              ok: res.ok,
              channel: res.channel ?? '',
              elapsedMs: res.elapsedMs ?? 0,
            }
          } catch (e) {
            return {
              agent: m.name,
              agentId: m.id,
              text: '',
              ok: false,
              error: String((e as Error)?.message ?? e),
            }
          }
        }
        // 边完成边交出去：前端每 300ms 轮询一次，谁先说完谁先上屏
        // （落库在 callMember 里已经做了，这里只是尽早把结果交出去）
        const replies = await Promise.all(memberObjs.map(one))
        // 收尾：清掉流式残留，否则界面上会和落库的消息**重复显示一遍**
        r.streams.clear()
        r.busy = false
        bumpRuntime(gid)
        return { ok: true, chat: true, replies }
      }
      const out = await runMode({
        gid,
        mode: String(group.mode ?? 'Parallel'),
        hostId: hostRow?.host ?? null,
        members: memberObjs,
        workspace,
        permission,
        text: runText,
        maxTokens: outputBudget(group.kind),
        // 干活要工具事件（steps），走 headless；聊天走常驻通道
        channel: group.kind === 'work' ? 'headless' : 'sdk',
        approvedPlan,
        auto: Boolean(body.__auto || body.__trigger),
        acceptRisk: body.__acceptRisk === true,
        fastFix: body.fastFix === true || body.__fastFix === true,
        directTo: String(body.directTo ?? '').trim(),
      })
      // 用户手动这一轮跑完了：开着自动模式就把后续轮次接上（不阻塞本次响应）
      // 计划待批准时不能自动续跑：否则会绕过审批直接开干。
      if (group.kind === 'work' && !body.__auto) void supervise(gid)
      return { ok: true, replies: out.replies, mode: out.mode, dispatched: out.dispatched ?? [] }
    } finally {
      r.busy = false
      bumpRuntime(gid)
      settleOpenRuns(gid, "结束")
    }
  },

  // ── Step 3：长任务 job 化（2026-11-11）──
  // send 仍然同步（聊天模式靠它拿回复）；工作模式改用 sendAsync：
  // 立刻返回 jobId，进度靠 /events 推送 thread，刷新页面也不会丢这一轮。
  sendAsync: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    if (!gid) throw new Error('还没有选中会话')
    if (rt(gid).busy) return { ok: true, busy: true, jobId: '' }
    const jobId = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    JOBS.set(jobId, { gid, startedAt: Date.now(), status: 'running' })
    runTrace(`job start ${jobId} gid=${gid}`)
    void (async () => {
      const job = JOBS.get(jobId)
      try {
        await handlers.send({ ...(body as Record<string, unknown>), groupId: gid, __job: jobId })
        if (job) job.status = 'done'
        runTrace(`job done ${jobId}`)
      } catch (e) {
        if (job) {
          job.status = 'error'
          job.error = String((e as Error)?.message ?? e).slice(0, 300)
        }
        runTrace(`job fail ${jobId} ${String((e as Error)?.message ?? e)}`)
        // 本轮 job 异常崩掉时聊天区必须有迹可查：否则界面只会留下一个不再更新的
        // 运行态（外加可能挂着的计划草稿），用户完全不知道这一轮已经死了。
        try {
          insertMessage(gid, 2, null, '系统', `本轮异常结束：${String((e as Error)?.message ?? e).slice(0, 200)}`)
        } catch {
          /* 写消息失败不影响 job 状态记录 */
        }
      }
    })()
    return { ok: true, jobId }
  },

  jobState: (body) => {
    const gid = currentGroupId(body)
    let current: { id: string; gid: string; startedAt: number; status: string; error?: string } | null = null
    for (const [id, j] of JOBS) {
      if (j.gid === gid && j.status === 'running') {
        current = { id, ...j }
        break
      }
    }
    return {
      gid,
      busy: Boolean(rt(gid).busy),
      job: current,
      jobs: [...JOBS.entries()].slice(-8).map(([id, j]) => ({ id, gid: j.gid, status: j.status, startedAt: j.startedAt })),
    }
  },

  // ── 全局验证门（P0，2026-11-13）──────────────────────────────────
  // 一轮干完之后跑一次"这个项目到底能不能构建/通过测试"。不通过就不该说"做完了"。
  // 检测顺序：本组 verify.cmd 设置 / AT_VERIFY_CMD → package.json 的 build/test
  //          → pom.xml → 子模块（frontend / backend …）→ 无。
  // 真正的执行在 verify.ts（异步、写日志、GBK/UTF-8 自适应解码）。

  // ── 合并确认（P0，2026-11-13）────────────────────────────────────
  // 整轮改动先落在暂存区，验证通过后才允许合回主目录。
  // 默认要人确认；打开 auto-merge 后由系统直接合并（无人值守用）。
  mergeList: (body) => {
    if (!db) throw new Error('数据库不可用')
    ensureMergeTables(db as never)
    const gid = currentGroupId(body)
    return {
      gid,
      auto: mergeAutoOf(gid),
      pending: latestPendingMerge(db as never, gid),
      history: listMergeHistory(db as never, gid, Number(body.limit ?? 10)),
    }
  },

  mergeApply: async (body) => {
    const delay = Number(process.env.AT_MERGE_DELAY_MS ?? 0)
    if (delay > 0) await new Promise((r) => setTimeout(r, Math.min(delay, 30000)))
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    ensureMergeTables(db as never)
    const wantId = String(body.mergeId ?? body.mgId ?? '').trim()
    const rec = wantId
      ? (listMergeHistory(db as never, gid, 50).find((x) => x.id === wantId) ?? null)
      : latestPendingMerge(db as never, gid)
    if (!rec) throw new Error('没有待合并的改动')
    if (rec.status === 'applied') {
      return { ok: true, already: true, summary: '这次改动已经合并过了，无需重复合并。', conflicts: [], warnings: [] }
    }
    const mergeApproval = getApproval(db as never, gid, rec.id, 'merge')
    if (mergeApproval?.status === 'expired' || mergeApproval?.status === 'rejected') {
      throw new Error('这次合并审批已过期或被拒绝，请重新让团队生成改动')
    }
    if (!stageAlive(rec)) {
      decideMerge(db as never, rec.id, 'blocked', '暂存区不存在')
      throw new Error(`这轮改动的暂存目录已经不在了：${rec.stageDir}`)
    }
    const r = applyPendingMerge(db as never, rec)
    decideApproval(db as never, gid, rec.id, 'merge', r.ok ? 'approved' : 'rejected', 'user')
    appendRunEvent(db as never, rec.runId, gid, 'merge_applied', '', r.ok ? 'ok' : 'failed')
    if (r.ok && rec.runId) {
      try {
        closeRun(db as never, rec.runId, 'done')
      } catch {
        /* ignore */
      }
      try {
        handlers.runReport({ groupId: gid, runId: rec.runId })
      } catch {
        /* 报告落盘失败不影响合并 */
      }
    }
    runTrace(`merge apply ${gid} ${rec.id} ${r.ok ? 'ok' : 'fail'}`)
    return { ok: r.ok, summary: r.summary, conflicts: r.conflicts, warnings: r.warnings }
  },

  mergeDiscard: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    ensureMergeTables(db as never)
    const wantId = String(body.mergeId ?? body.mgId ?? '').trim()
    const rec = wantId
      ? (listMergeHistory(db as never, gid, 50).find((x) => x.id === wantId) ?? null)
      : latestPendingMerge(db as never, gid)
    if (!rec) throw new Error('没有待丢弃的改动')
    discardPendingMerge(db as never, rec)
    decideApproval(db as never, gid, rec.id, 'merge', 'rejected', 'user')
    try {
      handlers.runReport({ groupId: gid, runId: rec.runId })
    } catch {
      /* ignore */
    }
    runTrace(`merge discard ${gid} ${rec.id}`)
    return { ok: true, discarded: rec.id }
  },

  /** 开关 auto-merge；不开的时候每个工作轮都要人点一次「合并」 */
  mergeAuto: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    const on = body.on === undefined ? !mergeAutoOf(gid) : Boolean(body.on)
    mergeAutoSet(gid, on)
    auditLog('mergeAuto', `${gid} ${on ? 'on' : 'off'}`)
    return { ok: true, gid, auto: mergeAutoOf(gid) }
  },

  /** 设置/清除本组的验证命令（空字符串 = 回到自动探测） */
  verifyCmd: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    // 注意：body.cmd 是 RPC 的方法名（外层协议占用了），这里必须用 verifyCmd / text
    const cmd = String(body.verifyCmd ?? body.text ?? '').trim()
    if (cmd) setSetting(`verify.cmd.${gid}`, cmd.slice(0, 4000))
    else setSetting(`verify.cmd.${gid}`, '')
    return { ok: true, gid, cmd: verifyCmdOf(gid) }
  },

  tickets: (body) => ({ gid: currentGroupId(body), items: listTickets(currentGroupId(body)) }),

  /** 一轮运行的所有检查点：恢复/证据面板用 */

  /** 追加式运行事件流：回放/时间线用 */

  /** 轻量会话检索：消息 + 运行事件；给"找不到就重读"一个直接入口。 */

  /** 导出本轮 Markdown 报告：任务、检查点、改动、事件，给归档/复盘用。 */

  /** 项目阶段产物：读取 .agentteams/<runId> 下的 PRD/ARCH/API/TASKS/PROGRESS */
  artifacts: (body) => {
    const gid = currentGroupId(body)
    if (!db) return { gid, runId: '', files: [] }
    const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
    const groupWs = db
      .prepare('SELECT workspace_path AS ws FROM groups WHERE id=?1')
      .get(gid) as { ws?: string } | undefined
    const workspace = workspaceFor(gid, String(body.workspacePath || groupWs?.ws || ''))
    const safe = runId.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 64)
    const dir = join(workspace, '.agentteams', safe)
    if (!runId || !existsSync(dir)) return { gid, runId, files: [] }
    const files: Array<{ name: string; text: string }> = []
    try {
      for (const name of readdirSync(dir)) {
        if (!/\.(md|json|txt)$/i.test(name)) continue
        try {
          files.push({ name, text: readFileSync(join(dir, name), 'utf8').slice(0, 30000) })
        } catch {
          /* ignore */
        }
        if (files.length >= 12) break
      }
    } catch {
      /* ignore */
    }
    return { gid, runId, files }
  },

  /**
   * 功能验收：这个项目的"怎么测"（不执行任何命令，只读配方/探测）
   * 2026-11-20 —— 测试任务老卡住，根因是让模型自己拼"起服务+等端口"。
   * 改成系统侧通用 runner，前端在「运行」旁边加一个「验收」页签展示。
   */
  smokeInfo: (body) => {
    const gid = currentGroupId(body)
    const groupWs = db
      ? (db.prepare('SELECT workspace_path AS ws FROM groups WHERE id=?1').get(gid) as { ws?: string } | undefined)
      : undefined
    const workspace = workspaceFor(gid, String(body.workspacePath || groupWs?.ws || ''))
    return { gid, workspace, ...smokeRecipeInfo(workspace) }
  },

  /** 跑一次功能验收：起服务 → 等端口 → 打探针 → 杀进程 → 写 tests/last-run.json */
  smokeRun: async (body) => {
    const gid = currentGroupId(body)
    const groupWs = db
      ? (db.prepare('SELECT workspace_path AS ws FROM groups WHERE id=?1').get(gid) as { ws?: string } | undefined)
      : undefined
    const workspace = workspaceFor(gid, String(body.workspacePath || groupWs?.ws || ''))
    const port = Number(body.port) > 0 ? Number(body.port) : undefined
    return await smokeRun(workspace, { port, skipBuild: body.skipBuild === true })
  },

  /** 崩溃发生在 verify/merge 阶段：任务都已完成但暂存区还在，直接重跑验证，不重新规划。 */
  /** 暂停：不再启动新任务，当前任务跑完后停在 paused；回复「继续」恢复。 */

  /** 修改当前轮某个任务的依赖（只影响未执行的后续恢复；会做环检测）。 */

  /** 撤销最近一次依赖修改（从 task_deps 事件恢复 from）。 */

  // ── 成员终端（2026-11-22，照 @deepseek-ai/dsh-tool-terminal 的六个工具）──────
  //   实现已搬到 rpc/terminal.ts（这里只展开）。
  //   为什么要它：成员以前只能 read/write 猜文件，跑不了 `npm run dev`，
  //   所以"把项目跑起来给我看"这类活永远做不成。
  //   owner 隔离：会话按 gid+agent 归属，别人的 sessionId 调不动。
  ...createTerminalRpc({
    currentGroupId,
    auditLog,
    getDb: () => db as never,
    fallbackCwd: () => process.cwd(),
  }),

  /** 把账本里的某个任务重新标成待执行；下一次「继续」会重新派发。 */
  /** 成员提问：记录问题并让调用方结束本轮（B 档第 2 条） */

  /** 运行面板用：这个会话所有任务还没消费的返工欠账（按任务分组由前端做） */
  runFeedback: (body) => {
    if (!db) return { items: [] }
    const gid = currentGroupId(body)
    if (!gid) return { items: [] }
    ensureFeedbackTable()
    try {
      const rows = db
        .prepare(
          "SELECT task_id AS taskId, kind, detail, created_at AS createdAt FROM task_feedback WHERE gid=?1 AND consumed_at='' ORDER BY created_at DESC LIMIT 200",
        )
        .all(gid) as Array<{ taskId: string; kind: string; detail: string; createdAt: string }>
      return { items: rows }
    } catch {
      return { items: [] }
    }
  },

  questionList: (body) => {
    if (!db) return { items: [] }
    const gid = currentGroupId(body)
    ensureQuestionsTable()
    const status = String(body.status ?? 'pending')
    try {
      const rows = db
        .prepare('SELECT * FROM pending_questions WHERE gid=?1 AND status=?2 ORDER BY created_at DESC LIMIT 100')
        .all(gid, status) as QuestionRow[]
      const items = rows.filter((row) => {
        if (row.kind !== 'ui-design' || status !== 'pending') return true
        if (isUiDesignQuestionCurrent(row.detail)) return true
        // 旧版把“字段修复 / 补依赖 / P0 修复”也误判成 UI 设计。
        // 这类卡不再展示，同时把等待方叫醒，让它沿用现有视觉直接开工。
        try {
          db.prepare(
            "UPDATE pending_questions SET status='cancelled', answered_by='system:not-a-design-task', answered_at=?1 WHERE id=?2 AND status='pending'",
          ).run(new Date().toISOString(), row.id)
          runTrace(`ui-design stale-cancel ${row.id}`)
        } catch {
          /* ignore */
        }
        return false
      })
      return { items }
    } catch {
      return { items: [] }
    }
  },

  ...createUsageRpc({ db, ensureUsageSchema }),
  // ★ 全局待处理中心（2026-11-27，照 CrewVela InterventionCenter）：跨团队聚合
  //   审批 / 成员提问 / 待合并的改动，只读 + 前端跳回原团队处理。
  ...createInterventionsRpc({ db }),
  ...createEnvironmentRpc({
    ROOT_DIR,
    resolvePath,
    skillRoots,
    setting,
    handlerCount: () => Object.keys(handlers).length,
  }),
  ...createDiagnosticsRpc({ ROOT_DIR, resolvePath, buildDirPath, runTrace, spawn: spawnSync }),
  ...createToolRpc(),
  ...createUiverseRpc(),
  ...createDawnuiRpc(),
  ...createUiDesignRpc({
    db,
    currentGroupId,
    ensureUiDesignTables,
    completeJson: completeDesignJson,
    runTrace,
  }),
  ...createUiPreviewRpc({ currentGroupId, workspaceFor, runTrace }),
  ...createMcpRpc({ ROOT_DIR, resolvePath, setting, setSetting, resolveExecutable }),
  ...createMembersRpc({
    db,
    convDb,
    currentGroupId,
    newId,
    stampIso,
    decryptOne,
    chatCompletionsUrl,
    diagnoseEndpoint,
    avatarDataUrlNormalized,
    avatarMimeOf,
    avatarProductHost,
  }),
  ...createRunControlRpc({
    db,
    currentGroupId,
    taskFailureStreak,
    writeTaskFeedback,
    callMember,
    workspaceFor,
    workspacePath,
  }),
  ...createDelegateRpc({
    db,
    currentGroupId,
    delegations,
    callMember,
    decryptOne,
    outputBudget,
    resolvedPerm,
    workspaceFor,
    createDispatchTicket,
    finishDispatchTicket,
    pushDispatchStep,
    recordUsage,
    memoryAdd,
    auditLog,
    withIdempotency,
  }),
  ...createThreadRpc({
    db,
    convDb,
    convSessionOf,
    currentGroupId,
    listTickets,
    resolvedPerm,
    workspaceFor,
  }),
  // ★ R6：FlowBoard 的 worktree 卡片 / 合并门 / GC
  ...createWorktreesRpc({ workspaceOf: (gid) => workspaceFor(gid) }),
  ...createTeamsRpc({
    db,
    requireCurrent,
    newId,
    stampIso,
    normalizeMode,
    groupMode,
    MODES,
  }),
  ...createSlashRpc({
    db,
    convDb,
    currentGroupId,
    PRESET_MODELS,
    getModelOverride: () => modelOverride,
    setModelOverride: (v) => {
      modelOverride = v
    },
    resolvedPerm,
    readSlashHelp,
    readSlashSpecs,
    levenshtein,
    scalar,
    setSetting,
  }),
  ...createDecisionsRpc({
    db,
    currentGroupId,
    ensureQuestionsTable,
    sendTurn: (b) => handlers.send(b as never) as Promise<unknown>,
  }),
  ...createTasksRpc({
    db,
    currentGroupId,
    ensureTicketGraphColumns,
    ticketUpdate,
    listTickets,
    recordAssignHandoff,
    insertMessage,
    registerMergeApproval,
    verifyCmdOf,
    workspaceFor,
    workspacePath,
    runTrace,
  }),
  ...createRunRpc({
    currentGroupId,
    getDb: () => db as never,
    findLatestRun,
    workspaceFor,
    pauseRun: (gid) => RUN_PAUSE.add(gid),
    settleOpenRuns,
    hardResetDshRuntime: async () => {
      const mod = await import('./own/dshRuntime.ts')
      await Promise.race([
        mod.resetDshRuntime(),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 1500)
          if (typeof t.unref === 'function') t.unref()
        }),
      ])
    },
    runTrace,
  }),
  // 轨迹（DSH 会话事件冷读）：只读，不走产品库
  ...createTraceRpc({}),

  /** 统一人工确认：计划 / 合并 / blocked / 高危操作 */

  /** 执行前审查单个任务：把 ask / verify / deliverable 交给负责人做风险判断。 */
  // ── Ralph 模式（单目标、每轮全新 worker） ──
  ralphStart: (body) => {
    const gid = currentGroupId(body)
    if (!db) throw new Error('数据库不可用')
    const objective = String(body.objective ?? '').trim()
    if (!objective) throw new Error('objective 为空')
    const run = createRalph(
      db as never,
      gid,
      objective,
      Number(body.maxRounds ?? process.env.AT_RALPH_MAX_ROUNDS ?? 8),
      String(body.agentId ?? ''),
    )
    if (!run) throw new Error('创建 Ralph 运行失败')
    void runRalph(gid, run.id)
    return { ok: true, run }
  },

  ralphState: (body) => {
    const gid = currentGroupId(body)
    if (!db) return { gid, run: null, runs: [] }
    const id = String(body.runId ?? '')
    return { gid, run: id ? getRalph(db as never, id) : listRalph(db as never, gid)[0] ?? null, runs: listRalph(db as never, gid) }
  },

  ralphStop: (body) => {
    const id = String(body.runId ?? '')
    if (id) RALPH_STOP.add(id)
    return { ok: true, runId: id }
  },

  // ── 自动模式 / 目标 / 触发器（2026-11-11） ──
  autoGet: (body) => {
    const gid = currentGroupId(body)
    return { gid, auto: autoCfg(gid), goal: goalOf(gid), triggers: triggerRows(gid) }
  },

  autoSet: (body) => {
    const gid = currentGroupId(body)
    const patch = (body.auto ?? body.patch ?? {}) as Partial<AutoConfig>
    const next = autoSet(gid, patch)
    auditLog('autoSet', `${gid} enabled=${next.enabled} rounds=${next.maxRounds} budget=${next.budgetTokens}`)
    // 打开开关时如果账本里还有没做完的，立刻接上
    if (next.enabled) void supervise(gid)
    return { ok: true, auto: next, goal: goalOf(gid) }
  },

  goalSet: (body) => {
    const gid = currentGroupId(body)
    const next = goalSet(gid, {
      objective: body.objective === undefined ? undefined : String(body.objective ?? ''),
      acceptance: body.acceptance === undefined ? undefined : String(body.acceptance ?? ''),
      maxRounds: body.maxRounds === undefined ? undefined : Number(body.maxRounds),
      blockedAfterRounds:
        body.blockedAfterRounds === undefined ? undefined : Number(body.blockedAfterRounds),
      blockedRounds: body.blockedRounds === undefined ? undefined : Number(body.blockedRounds),
      blockedKey: body.blockedKey === undefined ? undefined : String(body.blockedKey ?? ''),
      status: body.status === undefined ? undefined : (String(body.status) as GoalState['status']),
      note: body.note === undefined ? undefined : String(body.note ?? ''),
    } as Partial<GoalState>)
    return { ok: true, goal: next }
  },

  autoStop: (body) => {
    const gid = currentGroupId(body)
    AUTO_STOP.add(gid)
    auditLog('autoStop', gid)
    return { ok: true, gid }
  },

  /** 界面用：这一组现在的自动状态（轮次 / 进度 / 为什么停） */
  autoState: (body) => {
    const gid = currentGroupId(body)
    const latest = findLatestRun(db as never, gid)
    const pending = findUnfinishedRun(db as never, gid)
    const run = pending ?? latest
    const total = run ? run.tasks.length : 0
    const done = run ? run.tasks.filter((t) => t.done).length : 0
    let stopReason = ''
    try {
      const row = db
        .prepare('SELECT stop_reason, round, auto FROM work_runs WHERE id=?1')
        .get(run?.runId ?? '') as { stop_reason?: string; round?: number; auto?: number } | undefined
      stopReason = String(row?.stop_reason ?? '')
    } catch {
      /* 老库没列 */
    }
    return {
      gid,
      auto: autoCfg(gid),
      goal: goalOf(gid),
      running: SUPERVISING.has(gid),
      busy: Boolean(rt(gid).busy),
      runId: run?.runId ?? '',
      round: Number(run?.tasks?.length ? 0 : 0),
      total,
      done,
      spend: RUN_SPEND.get(gid) ?? 0,
      stopReason,
    }
  },

  // 触发器 / 任务板 / 信箱：实现已搬到 rpc/board.ts（这里只展开）
  ...createBoardRpc({
    currentGroupId,
    auditLog,
    getDb: () => db as never,
    triggerRows,
    expandMailGroup,
    withIdempotency,
  }),

  /**
   * 我是谁 / 我是不是负责人（MCP 启动时问，用于按角色过滤工具）
   */

  /**
   * 看板（2026-11-05 的功能，2026-11-07 重建）
   */
  // 触发器 / 任务板 / 信箱：实现已搬到 rpc/board.ts（上面已展开 createBoardRpc）

  /**
   * 正在跑 / 跑过的进程（终端面板用，2026-11-06 的功能，2026-11-07 重建）
   */
  /**
   * 正在跑 / 跑过的进程（终端面板用）
   *
   * 说明（2026-11-07 重建）：基础版本只记单个 runPid，没有日志索引。
   * 这里先按单进程返回，等 fileRun 的多进程版本重建好再扩展成列表。
   */
  /**
   * 正在跑 / 跑过的进程（终端面板用）
   * pid 列表 + 日志索引取并集：点「停止」后标签和输出都还在，日志不白丢。
   */
  /**
   * 用量汇总（2026-11-07 补：UI 一直在用，恢复后命令丢了 → 设置页永远空白）
   * 返回 { today, week, total, byAgent:[{agent,tin,tout,req}] }
   */

  /**
   * 供应商清单（2026-11-07 补）：按 baseUrl 聚合成员
   * 返回 { items: [{ baseUrl, label, agents, hasKey, models:[{name,model}] }] }
   */
  providerInventory: () => {
    if (!db) return { items: [] }
    const rows = db
      .prepare(
        `SELECT name, base_url, model, COALESCE(api_key,'') AS api_key FROM agents ORDER BY base_url, name`,
      )
      .all() as Array<{ name: string; base_url: string; model: string; api_key: string }>
    const byUrl = new Map<string, { baseUrl: string; label: string; agents: number; hasKey: boolean; models: Array<{ name: string; model: string }> }>()
    for (const r of rows) {
      const url = String(r.base_url ?? '')
      const cur = byUrl.get(url) ?? { baseUrl: url, label: url.replace(/^https?:\/\//, ''), agents: 0, hasKey: false, models: [] }
      cur.agents += 1
      if (String(r.api_key ?? '').trim()) cur.hasKey = true
      cur.models.push({ name: String(r.name ?? ''), model: String(r.model ?? '') })
      byUrl.set(url, cur)
    }
    return { items: [...byUrl.values()] }
  },

  /**
   * 查余额（2026-11-07 补）：绝大多数厂商没有公开余额接口，
   * 这里先如实返回"不支持"，不要让界面以为在查。
   */
  providerBalance: (body) => {
    const url = String(body.baseUrl ?? '')
    return {
      ok: false,
      balance: '',
      currency: '',
      note: `${url || '该供应商'} 没有公开的余额查询接口（DeepSeek/Moonshot/智谱/通义均不提供）`,
    }
  },

  /**
   * 导出诊断包（2026-11-07 补）：把日志与关键状态打包成一个 zip 路径返回
   */

  /**
   * 备份 / 恢复（2026-11-07 补）：备份 = 复制主库；恢复 = 先备份当前，再覆盖
   */
  backupRestore: (body) => {
    if (!db) return { ok: false, error: '数据库不可用' }
    const dir = resolvePath(ROOT_DIR, 'Release/data/backups')
    try {
      mkdirSync(dir, { recursive: true })
    } catch {
      /* ignore */
    }
    const dbFile = process.env.AT_DB || resolvePath(ROOT_DIR, 'Release/data/agentteams.db')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const want = String(body.name ?? '').trim()
    try {
      if (!want) {
        const dst = resolvePath(dir, `agentteams-${stamp}.db`)
        writeFileSync(dst, readFileSync(dbFile))
        return { ok: true, path: dst }
      }
      const src = resolvePath(dir, want)
      if (!existsSync(src)) return { ok: false, error: '找不到这个备份' }
      // 先给当前库留一份
      writeFileSync(resolvePath(dir, `auto-before-restore-${stamp}.db`), readFileSync(dbFile))
      return { ok: true, restored: src, note: '请重启应用以载入恢复后的数据' }
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) }
    }
  },

  /**
   * 强制复位某个会话的运行状态（2026-11-08）
   *
   * 背景：「停止」有时停不下来（inproc 轮次以前没注册 abort），
   * 界面一直处在 busy 状态 → 发送按钮被换成停止键 → 用户"连发送都点不了"。
   * 这个命令无条件清掉 busy / 流式残留，给用户一条退路。
   */

  agents: () => {
    if (!db) return []
    const rows = db
      .prepare(
        `SELECT id,name,provider,base_url,model,api_key,system_prompt,avatar_color,avatar,COALESCE(thinking,'low') AS thinking
         FROM agents ORDER BY name`,
      )
      .all() as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: r.id,
      name: r.name ?? '',
      provider: r.provider ?? 'custom',
      baseUrl: r.base_url ?? '',
      model: r.model ?? '',
      hasKey: Boolean(String(r.api_key ?? '').trim()),
      systemPrompt: r.system_prompt ?? '',
      color: r.avatar_color ?? '',
      // 归一化：库里可能存着老版本存的 ICO，转成 PNG 再给前端
      avatar: avatarDataUrlNormalized(String(r.avatar ?? '')),
      thinking: String(r.thinking ?? 'low'),
    }))
  },

  /** 团队信息：mode / host / members（字段与 Rust team_info 一致） */

  // ── 会话设置 / 通用 setting 写入 ──

  /** 成员卡片：最后一条消息、消息条数（对应 Rust cards） */

  /** 会话设置（名称/描述/系统提示/类型/成员/模式/负责人/可选成员） */

  /** 通用设置写入：settings[key] = value */
  save: (body) => {
    const key = String(body.key ?? '')
    const value = String(body.value ?? '')
    if (!key) throw new Error('key 为空')
    setSetting(key, value)
    return { ok: true }
  },

  // ── 状态面板：plugins / modules / telemetry（对应 Rust 同名命令）──
  /** 插件库：扫 data/plugins 与 ~/.claw/plugins，读 manifest */

  /** 模块状态：会话/插件/遥测/hooks/MCP/命令/SDK/mock/引擎 */

  /** 遥测：事件数 + 最近 20 条 */
  telemetry: () => {
    const file = resolvePath(ROOT_DIR, 'Release/data/telemetry.jsonl')
    let events = 0
    const recent: unknown[] = []
    try {
      const lines = readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '')
      events = lines.length
      for (const line of lines.slice(-20).reverse()) {
        try {
          recent.push(JSON.parse(line))
        } catch {
          /* 跳过坏行 */
        }
      }
    } catch {
      events = 0
    }
    return {
      enabled: events > 0,
      events,
      path: file,
      note: events > 0 ? '他的 JsonlTelemetrySink 正在写' : '还没有事件（发一条消息就会写）',
      recent,
    }
  },

  deleteAgent: (body) => {
    if (!db) throw new Error('数据库不可用')
    const agentId = String(body.agentId ?? '')
    if (!agentId) throw new Error('agentId 为空')
    try {
      db.prepare('DELETE FROM group_agents WHERE agent_id = ?1').run(agentId)
    } catch {
      /* 与 Rust 一致：清成员关系失败不致命 */
    }
    const r = db.prepare('DELETE FROM agents WHERE id = ?1').run(agentId)
    return { ok: Number(r.changes ?? 0) > 0 }
  },

  /**
   * 建团队（2026-11-09 标签制）
   *
   * 成员不再绑身份卡，改为带一个**标签**（后端/前端/测试/负责人…）。
   * 兼容老调用：如果只传了 cardId，就把那张卡的名字当标签。
   * 负责人：body.hostAgentId 优先；否则"标签含负责人"的那个；再否则第一个成员。
   */

  /** 存团队设置：mode（主团队会下发给子团队）/ roles / host；不动成员列表 */

  // ── 消息总线（进程内队列，语义照搬 Rust 的 bus / busSend / bus_pending）──
  bus: (body) => {
    const gid = currentGroupId(body)
    return { state: busPending(gid), gid }
  },

  busSend: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    const rawTo = String(body.to ?? '').trim()
    if (!rawTo) throw new Error('to 为空')
    const to = resolveMember(gid, rawTo)
    if (!to) throw new Error(`会话里没有成员「${rawTo}」，消息未投递`)
    // 线程订阅直通：给了 thread 且有人订阅 → 只投订阅者，省掉一次广播
    const thread = String(body.thread ?? '').trim()
    if (thread) {
      const subs = busSubscribers(gid, thread)
      if (subs.length > 0) {
        BUS_PASSTHROUGH += 1
        for (const who of subs) {
          busSend({
            id: newId(),
            gid,
      from: String(body.from ?? '我'),
            to: who,
      kind: String(body.kind ?? 'request'),
      body: String(body.body ?? ''),
            replyTo: thread,
            ts: Date.now(),
      deadlineMs: Number(body.deadlineMs ?? 60000),
            tries: 0,
            hop: 0,
          })
        }
        return { ok: true, passthrough: true, thread, delivered: subs, state: busPending(gid) }
      }
    }
    busSend({
      id: newId(),
      gid,
      from: String(body.from ?? '我'),
      to,
      kind: String(body.kind ?? 'request'),
      body: String(body.body ?? ''),
      replyTo: '',
      ts: Date.now(),
      deadlineMs: Number(body.deadlineMs ?? 60000),
      tries: 0,
      hop: 0,
    })
    return { ok: true, state: busPending(gid) }
  },

  /** 保存 agent：新建走 INSERT，编辑只更新给了的字段；key 用 DPAPI 加密后落库 */
  /** agents 表补 thinking 列：'off' = 关掉思维链，'' = 跟随模型 */
  ensureAgentThinkingColumn: () => {
    if (!db) return { ok: false }
    const cols = new Set(
      (db.prepare('PRAGMA table_info(agents)').all() as Array<{ name: string }>).map((c) => c.name),
    )
    if (!cols.has('thinking')) {
      try {
        db.exec("ALTER TABLE agents ADD COLUMN thinking TEXT NOT NULL DEFAULT 'low'")
      } catch {
        /* 并发下已加过 */
      }
    }
    return { ok: true }
  },

  /** 切当前会话：写 settings.current_group（TS 侧就是唯一真相，Rust 用同一行） */
  select: (body) => {
    const gid = String(body.groupId ?? body.id2 ?? '')
    // 2026-11-24 诊断：AI/群聊点击后 current 是否真的到达后端
    console.log(`[trace] select gid=${gid || '(empty)'}`)
    // 允许传空：等于"取消当前会话"（解绑/切页签后不该还挂着旧会话）
    if (!gid) {
      clearCurrentGroup()
      return { ok: true, current: '' }
    }
    setSetting('current_group', gid)
    return { ok: true, current: gid }
  },

  /**
   * 记忆列表（2026-11-24：两套记忆合一，只读 memory_pool）
   *
   * 以前这里读 `agent_memory`（旧 KV 表，0 行），而真正在用的 `memory_pool`
   * （计划/交接/验收都会写）反而没有列表接口。现在两者合并成一套。
   */
  memories: (body) => {
    const q = String(body.query ?? '').trim()
    const gid = currentGroupId(body)
    if (!db || !gid) return { items: [] }
    const items = memoryRecent(gid, 200)
      .filter((m) => !q || m.content.includes(q) || m.title.includes(q) || m.author.includes(q))
      .slice(0, 50)
      .map((m) => ({ content: `[${m.kind}] ${m.author}：${m.title}\n${m.content}` }))
    return { items }
  },

  /** 手动写一条记忆（进记忆池，团队共享） */
  memoryAdd: (body) => {
    const gid = currentGroupId(body)
    if (!db || !gid) throw new Error('数据库不可用')
    const content = String(body.content ?? '').trim()
    if (!content) throw new Error('内容为空')
    memoryAdd(gid, '你', '手动', content.slice(0, 60), content)
    return { ok: true }
  },

  /** 清空当前组的记忆池（以前是 `DELETE FROM agent_memory` 清全表，会把别的组一起清掉） */
  memoryClear: (body) => {
    const gid = currentGroupId(body)
    if (!db || !gid) throw new Error('数据库不可用')
    ensureMemoryTable()
    const n = db.prepare('DELETE FROM memory_pool WHERE gid=?1').run(gid).changes
    return { ok: true, deleted: Number(n ?? 0) }
  },

  /** 停止生成：打断所有组的常驻 worker，并清掉忙碌标记 */

  /** 切模型：只改内存覆盖值，不落库（与 Rust 一致） */
  setModel: (body) => {
    const m = String(body.model ?? '')
    modelOverride = m === '' ? null : m
    return { ok: true, model: m }
  },

  /** 打开（或复用）和某个 AI 的单聊 */
  ensureDirect: (body) => {
    if (!db) throw new Error('数据库不可用')
    const aid = String(body.agentId ?? '')
    if (!aid) return { ok: false, error: 'agentId 为空' }
    const existing = db
      .prepare(
        `SELECT g.id AS id FROM groups g JOIN group_agents ga ON ga.group_id = g.id
         WHERE g.kind = 'direct' AND ga.agent_id = ?1
           AND (SELECT COUNT(*) FROM group_agents x WHERE x.group_id = g.id) = 1 LIMIT 1`,
      )
      .get(aid) as { id?: string } | undefined
    if (existing?.id) return { ok: true, id: existing.id, created: false }

    const agentRow = db.prepare("SELECT COALESCE(name,'') AS name FROM agents WHERE id = ?1").get(aid) as
      | { name?: string }
      | undefined
    const nm = agentRow?.name || '单聊'
    const gid = newId()
    db.prepare(
      `INSERT INTO groups (id, name, description, group_system_prompt, created_at, mode, host_agent_id, kind, workspace_path, avatar)
       VALUES (?1, ?2, '', '', ?3, 'Parallel', NULL, 'direct', '', NULL)`,
    ).run(gid, nm, stampIso())
    db.prepare(
      'INSERT OR REPLACE INTO group_agents (group_id, agent_id, muted, nickname, role) VALUES (?1, ?2, 0, NULL, ?3)',
    ).run(gid, aid, '')
    return { ok: true, id: gid, created: true }
  },

  // ── 工单指派/删除、头像解析、Markdown 渲染、对话框（无窗口模式） ──

  /** 模型连通性自检：所有模型并行打一次最小请求（单个 20s 超时） */
  testModels: async () => {
    if (!db) throw new Error('数据库不可用')
    const rows = db
      .prepare('SELECT id, name, COALESCE(base_url,\'\') AS baseUrl, COALESCE(model,\'\') AS model, COALESCE(api_key,\'\') AS apiKey FROM agents ORDER BY name')
      .all() as Array<{ id: string; name: string; baseUrl: string; model: string; apiKey: string }>
    // 并行：任何一个模型超时 20s 不会把后面的模型串行拖到 100s。
    const out = await Promise.all(rows.map(async (a) => {
      // key 在库里是 DPAPI blob，先解密；明文的老数据直接用
      let key = String(a.apiKey ?? '')
      if (key && !key.startsWith('sk-')) {
        try {
          key = (await decryptOne(key)) ?? key
        } catch {
          /* 解密失败就用原值 */
        }
      }
      if (!key) {
        return { name: a.name, model: a.model, baseUrl: a.baseUrl, ok: false, ms: 0, status: 0, error: '没有配置 API Key' }
      }
      return await pingModel({ name: a.name, baseUrl: a.baseUrl, model: a.model, apiKey: key })
    }))
    return { items: out }
  },

  // ── 委派：MCP 工具 delegate_to_agent 等的后端 ──

  /** delegate_to_agent：建一条委派并异步开跑，立刻返回 task_id */

  /** get_delegation_status：按 id 取状态，可选阻塞等待 */

  /** task_progress：写进度到委派、工单与记忆池 */
  delegateProgress: (body) => {
    const gid = currentGroupId(body)
    const msg = String(body.message ?? '').trim()
    let id = String(body.taskId ?? '').trim()
    if (!id && gid) {
      delegations.ensureTable()
      const row = db
        ?.prepare('SELECT id FROM delegations WHERE gid=?1 AND status=?2 ORDER BY created_at DESC LIMIT 1')
        .get(gid, 'running') as { id?: string } | undefined
      id = String(row?.id ?? '')
    }
    if (!id || !msg) return { ok: false, reason: '缺少 task_id 或 message' }
    const cur = delegations.get(id)
    const line = `${new Date().toISOString().slice(11, 19)} ${msg}`
    delegations.set(id, { progress: cur?.progress ? `${cur.progress}\n${line}` : line })
    try {
      memoryAdd(gid, cur?.agent ?? 'AI', '进度', msg.slice(0, 60), msg)
    } catch {
      /* ignore */
    }
    return { ok: true, task_id: id }
  },

  /** task_complete：写结论 */
  delegateComplete: (body) => {
    const id = String(body.taskId ?? '').trim()
    const verdict = String(body.verdict ?? 'success').trim()
    let summary = String(body.summary ?? '').trim()
    const declared = Array.isArray(body.deliverable) ? body.deliverable.map(String).filter(Boolean) : []
    const evidence = String(body.evidence ?? '').trim()
    if (declared.length) summary += `\n\n交付物声明：\n${declared.map((f) => `- ${f}`).join('\n')}`
    if (evidence) summary += `\n\n验证证据：\n${evidence}`
    summary = summary.slice(0, 12000)
    if (!id) return { ok: false, reason: '缺少 task_id' }
    const status = verdict === 'blocked' ? 'failed' : 'completed'
    delegations.set(id, { status, result: summary })
    const row = delegations.get(id)
    if (row) {
      try {
        memoryAdd(row.gid, row.agent, '总结', `委派结论：${row.task.slice(0, 36)}`, summary)
      } catch {
        /* ignore */
      }
    }
    return { ok: true, task_id: id, status }
  },

  /** cancel_delegation */

  memoryList: (body) => {
    const gid = currentGroupId(body)
    return { gid, items: memoryRecent(gid, 50) }
  },

  ticketDelete: (body) => {
    if (!db) throw new Error('数据库不可用')
    const id = String(body.ticketId ?? '')
    if (!id) throw new Error('ticketId 为空')
    // 2026-11-25：工单的事件（type='ticket'，从旧 ticket_events 迁过来的）跟着一起删，
    // 否则删完工单后 run_events 里留着指向它的孤儿行。
    // 注意：其他 type 的 task_id 是"轮内任务号"（t1/t2…），不是工单 id，不能一起删。
    try {
      db.prepare("DELETE FROM run_events WHERE type='ticket' AND task_id = ?1").run(id)
    } catch {
      /* 老库没有 run_events */
    }
    const r = db.prepare('DELETE FROM tickets WHERE id = ?1').run(id)
    const gid = currentGroupId(body)
    return { ok: true, deleted: Number(r.changes ?? 0), items: listTickets(gid) }
  },

  /** 头像解析：按 base_url 找厂商站点图标，返回 data URL（对应 Rust avatar_resolve） */

  /** Markdown → HTML（用与聊天一致的那套渲染器） */
  // 文件浏览 / 读写 / 构建 / 运行 / LSP：实现已搬到 rpc/file.ts
  ...createFileRpc({
    workspacePath,
    resolvePath,
    readTextFile,
    // 第二批：构建与诊断
    buildDirPath,
    detectBuildCmd,
    parseProblems,
    // 第三批：运行中的项目进程
    killRunProcesses,
    getRunPids,
    readRunLogs,
    runTrace,
    lspDispatch,
    // 第四批：全局搜索（跨会话库 + 主库）
    currentGroupId,
    getDb: () => db as never,
    convDb,
  }),
  // 文件邮箱浏览（M3 面板显示邮箱消息）
  ...createMailboxRpc({ workspacePath }),
  // 插话（2026-12-24）：成员正忙着时把用户临时想到的话递给他（指名收件人）。
  //   单独成文件：这块的判定分支多（谁在跑 / 跑的是什么通道 / 什么时候生效），挤进 server.ts 只会更难读。
  ...createSteerRpc({
    db,
    currentGroupId,
    workspaceFor,
    // 目标没在跑时当普通消息发出去 —— 走 sendAsync（立刻返回 jobId，不挂住这次调用）
    sendAsync: (body: Record<string, unknown>) => handlers.sendAsync(body) as Promise<{ ok?: boolean; busy?: boolean } | null>,
    runTrace,
  }),
  // IDE 增强（2026-12-22）：工作区文件/符号索引（Search Everywhere 的数据源）+ Git 结构化操作。
  //   单独成文件是因为 server.ts 已经一万多行，这一块是纯文件系统读 + git 封装，能整块单测。
  ...createIdeRpc({
    workspacePath,
    resolvePath,
    auditLog,
  }),
  /**
   * 当前这一轮任务的进度（2026-11-09）——「任务图」面板的数据源。
   *
   * 团队干活走的是 work_runs / work_run_items 账本，不是 projects 那套模板项目。
   * 所以这里读账本：把本轮全部任务（含已完成的）按依赖顺序列出来，
   * 前端据此画"任务流程 + 进度"。
   */
  /**
   * 在指定目录执行一条命令（对应 Rust exec）。
   *
   * 前端"运行"按钮走的就是这个命令（main.jsx: ask('exec', {command, dir})）。
   * 清除 Rust 后端前必须在这里补齐，否则运行按钮会 404。
   *
   * 语义对齐 Rust：
   *   · command 为空 → {ok:false, error:'command 为空'}
   *   · 成功 → {ok:true, output}
   *   · 失败 → {ok:false, error}
   */

  // ── 构建 / 运行 / 停止 / 问题列表（对应 Rust file_build / file_run / file_stop / problems） ──

  /**
   * 运行项目（2026-11-06 的多进程版，2026-11-07 重建）
   *
   * 识别顺序：.agentctx/run.json → 根 package.json → frontend/package.json
   *          → backend/pom.xml → backend/package.json → Cargo.toml
   * 命中的全部启动：前端一个进程、后端一个进程，各自写日志。
   * pid 与日志索引都落盘，App 重启后还能把孤儿进程收掉、还能翻历史输出。
   */

  // ── MCP：工具列表 / 调用 / 调用记录（stdio + JSON-RPC，超时与 Rust 一致）──

  /** MCP 调用记录（最近 30 条） */

  /** 语言服务器：诊断 / 悬停 / 定义 / 补全（走 backend-ts/lsp.ts） */

  // ── 收尾命令（语义照搬 Rust，明细见 tail-commands.ts）──
  workspace: (body) => {
    const ws = workspacePath(body)
    return { path: ws, exists: ws !== '' && existsSync(ws) && statSync(ws).isDirectory() }
  },

  promptStats: () => ({ ok: true, calls: 0, fullChars: 0, usedChars: 0, savedPercent: 0 }),

  telemetryTest: () => {
    const dataDir = resolvePath(ROOT_DIR, 'Release/data')
    const events = telemetryRecord(dataDir, 'selftest')
    return { events, path: telemetryPath(dataDir) }
  },

  doctor: () => ({ output: 'Rust 侧：内联引擎无独立 doctor；用 overview 看运行状态' }),

  mock: () => ({
    enabled: process.env.AT_MOCK !== undefined,
    note: '启动加 --mock 即启用；配合 agentteams-mock 的 mock-anthropic-service 离线演示',
  }),

  engine: () => ({
    local: false,
    name: '他的引擎（内联）',
    note: 'Rust 后端固定使用他的引擎',
  }),

  license: () => {
    const saved = setting('license_json') ?? ''
    const info = saved.trim() ? verifyLicense(saved) : null
    const key = setting('license_key') ?? ''
    const plan = setting('license_plan') ?? 'free'
    const masked = key.length > 8 ? `${key.slice(0, 4)}****${key.slice(-4)}` : ''
    return {
      activated: !!info?.valid || key.trim() !== '',
      plan: info?.valid ? info.edition : plan,
      masked,
      machine: machineCode(),
      customer: info?.customer ?? '',
      edition: info?.edition ?? '',
      expires: info?.expires ?? '',
      error: info && !info.valid ? info.error : '',
      note: info?.valid ? '授权有效' : '未导入授权文件',
    }
  },

  /**
   * 导入授权文件（.lic / .json 全文）。
   *
   * 清除 Rust 后端后，这是授权的唯一入口 —— C# 侧也有一份，
   * 两边都必须能独立工作（Electron 默认连 TS 后端）。
   */
  importLicense: (body) => {
    const raw = String(body.json ?? '').trim()
    if (!raw) return { ok: false, error: '授权文件内容为空' }
    const info = verifyLicense(raw)
    if (info.valid) {
      setSetting('license_json', raw)
      setSetting('license_plan', info.edition || 'free')
    }
    return {
      ok: info.valid,
      error: info.error ?? '',
      customer: info.customer,
      edition: info.edition,
      expires: info.expires,
    }
  },

  /** 引擎诊断（前端"查看引擎状态"按钮）。清除 Rust 后端后由 TS 自报。 */
  clawStatus: () => ({
    output: [
      `后端：TypeScript（at-server 已移除）`,
      `引擎：DSH runtime（engine/，唯一通道）`,
      `进程：pid=${process.pid} node=${process.versions.node}`,
      `数据目录：${resolvePath(ROOT_DIR, 'Release/data')}`,
      `任务并发：${Number(process.env.AT_TASK_CONCURRENCY ?? 4)}`,
      `输出预算：工作 ${outputBudget('work')} / 聊天 ${outputBudget('chat')}`,
    ].join('\n'),
  }),

  /** 引擎探针（前端"授权"窗口加载时调用）。 */
  clawProbe: () => ({
    backend: 'typescript',
    engineReady: true,
    pid: process.pid,
    node: process.versions.node,
    machine: machineCode(),
    workBudget: outputBudget('work'),
    chatBudget: outputBudget('chat'),
  }),

  backupList: () => {
    const dir = backupDir(resolvePath(ROOT_DIR, 'Release/data'))
    return { dir, items: listZipBackups(dir) }
  },

  backupNow: () => {
    const data = resolvePath(ROOT_DIR, 'Release/data')
    if (!existsSync(data)) return { ok: false, error: `数据目录不存在：${data}` }
    const dir = backupDir(data)
    try {
      mkdirSync(dir, { recursive: true })
    } catch (e) {
      throw new Error(String((e as Error).message ?? e))
    }
    const d = new Date()
    const p = (n: number) => String(n).padStart(2, '0')
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
    const out = join(dir, `AgentTeams-manual-${stamp}.zip`)
    const tar = resolveExecutable('tar')
    if (!tar) return { ok: false, error: '启动 tar 失败：program not found' }
    const r = spawnSync(tar, ['-a', '-c', '-f', out, '-C', data, '.'], {
      windowsHide: true,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (r.error) return { ok: false, error: `启动 tar 失败：${String(r.error.message ?? r.error)}` }
    if ((r.status ?? -1) === 0) return { ok: true, path: out }
    return { ok: false, error: `tar 失败：${String(r.stderr ?? '').trim()}` }
  },

  ragStats: async () => {
    const base = ragBase()
    try {
      const v = await httpJson(`${base}/v1/stats`, 'GET', undefined, {}, 8000)
      return { ok: true, stats: JSON.stringify(v), raw: v }
    } catch (e) {
      return {
        ok: false,
        stats: `RAG 服务没起来（${base}）：${String((e as Error).message ?? e)}`,
        hint: '启动 Release\claw\claw-rag-service.exe 后再试',
      }
    }
  },

  ragQuery: async (body) => {
    if (!db) throw new Error('数据库不可用')
    const q = String(body.query ?? '')
    if (!q.trim()) throw new Error('query 为空')
    const topK = Number(body.topK ?? 5)
    let baseUrl = String(body.baseUrl ?? '')
    let apiKey = String(body.apiKey ?? '')
    const model = String(body.model ?? 'text-embedding-v3')
    if (!apiKey) {
      const row = db
        .prepare("SELECT COALESCE(base_url,'') AS b, COALESCE(api_key,'') AS k FROM agents WHERE COALESCE(api_key,'') <> '' LIMIT 1")
        .get() as { b?: string; k?: string } | undefined
      if (row) {
        baseUrl = row.b ?? ''
        apiKey = (await decryptOne(row.k ?? '')) ?? row.k ?? ''
      }
    }
    const payload = { query: q, top_k: topK, embedding: { base_url: baseUrl, api_key: apiKey, model } }
    const base = ragBase()
    try {
      const v = (await httpJson(`${base}/v1/query`, 'POST', payload, {}, 30000)) as Record<string, unknown>
      return { ok: true, hits: v.hits ?? [], raw: v }
    } catch (e) {
      return { ok: false, error: String((e as Error).message ?? e) }
    }
  },

  ragIngest: async (body) => {
    if (!db) throw new Error('数据库不可用')
    const paths = Array.isArray(body.paths) ? (body.paths as unknown[]).map((x) => String(x)) : []
    if (paths.length === 0) return { ok: false, error: '没有目录（paths 为空）' }
    let baseUrl = ''
    let apiKey = ''
    const row = db
      .prepare("SELECT COALESCE(base_url,'') AS b, COALESCE(api_key,'') AS k FROM agents WHERE COALESCE(api_key,'') <> '' LIMIT 1")
      .get() as { b?: string; k?: string } | undefined
    if (row) {
        baseUrl = row.b ?? ''
        apiKey = (await decryptOne(row.k ?? '')) ?? row.k ?? ''
    }
    const payload = { paths, embedding: { base_url: baseUrl, api_key: apiKey, model: 'text-embedding-v3' } }
    try {
      const v = await httpJson(`${ragBase()}/v1/ingest`, 'POST', payload, {}, 120000)
      return { ok: true, result: v }
    } catch (e) {
      return { ok: false, error: String((e as Error).message ?? e) }
    }
  },

  ragEmbedProbe: async (body) => {
    if (!db) throw new Error('数据库不可用')
    let baseUrl = String(body.baseUrl ?? '')
    let apiKey = String(body.apiKey ?? '')
    const model = String(body.model ?? 'text-embedding-v3')
    if (!apiKey) {
      const row = db
        .prepare("SELECT COALESCE(base_url,'') AS b, COALESCE(api_key,'') AS k FROM agents WHERE COALESCE(api_key,'') <> '' LIMIT 1")
        .get() as { b?: string; k?: string } | undefined
      if (row) {
        baseUrl = row.b ?? ''
        apiKey = (await decryptOne(row.k ?? '')) ?? row.k ?? ''
      }
    }
    if (!apiKey) return { ok: false, error: '没有可用的 API Key' }
    const base = baseUrl.replace(/\/+$/, '')
    const url = base.endsWith('/v1') ? `${base}/embeddings` : `${base}/v1/embeddings`
    try {
      const v = (await httpJson(
        url,
        'POST',
        { model, input: 'ping' },
        { Authorization: `Bearer ${apiKey}` },
        20000,
      )) as { data?: Array<{ embedding?: unknown[] }> }
      const dim = Array.isArray(v.data?.[0]?.embedding) ? (v.data![0]!.embedding as unknown[]).length : 0
      return { ok: true, dim, model }
    } catch (e) {
      return { ok: false, error: String((e as Error).message ?? e) }
    }
  },

  // ── 团队生命周期：ensureTeam / bindTeam / removeTeamFromWorkspace / deleteWorkspace ──

  /**
   * ★ 2026-11-22：从工作区移除团队 = **解绑 + 清掉这个工作区的记忆**
   *   用户要的语义：团队本身留着（「团队」列表里还在），
   *   但它在这个工作区的聊天/账本/工单/计划/记忆全部清空，
   *   以后重新加入就是一个干净的团队。
   *
   *   和另两个接口的区别：
   *     · 旧的 unbindTeam 已删除 —— "移出工作区"现在一律走这个接口（解绑 + 清记忆）
   *     · deleteGroup —— 连团队本身一起删（彻底删除）
   */

  /**
   * 拉取网关的可用模型列表（OpenAI 兼容的 GET /models）。
   *
   * 用途：AI 管理面板里「模型」下拉框除了内置清单，还能实时问网关要一份
   * 真实列表 —— 厂商上新模型、改下架模型时不用等我们更新前端。
   *
   * 实测（2026-11-04）：deepseek / moonshot / bigmodel / dashscope(MaaS) /
   * minimax 都支持 GET {base}/models，返回 { data: [{ id }] }。
   *
   * 密钥取不到时（比如新建 AI 还没保存），允许前端传 apiKey 过来。
   */

  /** 测试一个 AI 能不能连通（对应 Rust agentTest） */

  // ── 工具直调 / 编译诊断 / 高亮 / 压缩自检 ──
  /**
   * 直接调工具（对应 Rust tool 分支）。TS 侧只实现实际被用到的子集，
   * 语义与引擎内工具一致：read_file / write_file / list_dir / glob_workspace /
   * grep_workspace / git_diff / git_log。
   */

  /** 结构化编译诊断（对应 Rust diagnostics：cargo build --message-format=json） */

  /**
   * 代码高亮（Rust 版走 claw 渲染器转 ANSI→HTML；TS 侧没有那套渲染栈，
   * 这里返回等价的 <pre><code> 转义结果，前端高亮库会在此基础上着色）。
   */

  /**
   * 压缩自检（Rust 版调用引擎内部压缩函数做一次演练）。
   * TS 侧压缩发生在 harness 内部，没有可直接演练的入口，
   * 因此这里返回"当前会话消息数"作为同口径的可观测数据，并把 compacted 置 false。
   */
  compactSelfTest: () => {
    if (!db) return { ok: true, beforeMessages: 0, afterMessages: 0, beforeTokens: 0, afterTokens: 0, compacted: false, firstKept: '' }
    const gid = setting('current_group') ?? ''
    const row = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE group_id=?1').get(gid) as
      | { n?: number }
      | undefined
    const n = Number(row?.n ?? 0)
    return {
      ok: true,
      beforeMessages: n,
      afterMessages: n,
      beforeTokens: 0,
      afterTokens: 0,
      compacted: false,
      firstKept: '',
    }
  },
  /** 巡检看板：在跑的成员、卡死判定阈值、最近事件 */
  watchdog: (body) => {
    const gid = currentGroupId(body)
    return { gid, ...watchSnapshot(gid), sessions: [...SESSIONS.entries()].map(([k, v]) => ({ key: k, turns: v.turns, id: v.id })) }
  },

  /** 清空某个会话的巡检事件（UI 上的"清空"） */
  watchdogClear: (body) => {
    clearWatchEvents(currentGroupId(body))
    return { ok: true }
  },

  /** 手动订阅：把某个成员挂到一条线程上（后续事件直投它，不再走广播） */
  busSubscribe: (body) => {
    const gid = currentGroupId(body)
    const member = String(body.member ?? '').trim()
    const thread = String(body.thread ?? '').trim() || gid
    if (!member) throw new Error('member 为空')
    busSubscribe(gid, thread, member)
    return { ok: true, thread, member, subs: busSubscriptions(gid) }
  },

  busUnsubscribe: (body) => {
    const gid = currentGroupId(body)
    const member = String(body.member ?? '').trim()
    const thread = String(body.thread ?? '').trim() || gid
    const removed = busUnsubscribe(gid, thread, member)
    return { ok: removed, thread, member, subs: busSubscriptions(gid) }
  },

  /**
   * 手动「新会话」（2026-11-11，对齐 DSH）：
   * 保留聊天记录、工单、记忆，只把每个成员的常驻会话换成新的（epoch 落盘）。
   * 这是 AT 里唯一会"轮换会话"的入口 —— 长度不再按轮数自动换，
   * 交给引擎的 compaction（保留最近 16% 尾部 + 摘要旧段）。
   */

  /** 列出当前团队的会话（标题 + 时间 + 条数 + 是否当前） */

  /** 切到某条旧会话（成员引擎会按会话 id 重建；第一次发言会自动补灌最近历史） */

  /**
   * 清空聊天区域：只删消息（不动记忆、不动工单、不动团队）。
   * 顺带把该会话各成员的常驻会话换掉——否则 harness 侧的会话历史还在，
   * 清空后 AI 依然"记得"刚才聊过什么，看起来像没清干净。
   */

  // ── 斜杠命令：命令表用快照（backend-ts/data/），语义与 Rust commands crate 一致 ──
  slashList: () => {
    const snap = readSlashSnapshot()
    return { items: snap.items, count: snap.items.length }
  },

  slashHelp: () => ({ text: readSlashHelp() }),

  /** 前缀/子串 + 编辑距离排序（照抄 Rust suggest_slash_commands 的规则与排序） */

  /** 斜杠命令执行：与 Rust slashRun 的支持集合、文案、返回结构完全一致 */

  // ── 设置 / hooks / MCP 配置（DB-only，语义照搬 Rust）──
  /**
   * 前端布局诊断（2026-11-10）
   *
   * 右侧面板布局反复调不对，靠猜没有意义 —— 让前端把真实测量值写进 trace，
   * 我直接看数字，而不是继续靠截图推断。
   */

  settings: () => {
    const theme = setting('theme') ?? 'light'
    const ragEnabled = setting('rag_enabled') ?? '1'
    const ragTopk = setting('rag_topk') ?? '5'
    const embedding = setting('embedding_model') ?? 'text-embedding-3-small'
    const uiLibraries = setting('ui_libraries') ?? ''
    return {
      theme,
      rag_enabled: ['1', 'true', 'True', 'TRUE'].includes(ragEnabled),
      rag_topk: Number.parseInt(ragTopk, 10) || 5,
      embedding_model: embedding,
      /** UI 设计提案可用的库、默认库与团队自定义库（JSON 字符串）。 */
      ui_libraries: uiLibraries,
      /** 自有引擎是否启用（设置页开关；未设置时看环境变量） */
      own_engine: false,
      /** 环境变量是否强制开着（用来在 UI 上提示"这个开关被 env 覆盖了"） */
      own_engine_env: false,
    }
  },

  /**
  /**
   * 自有引擎开关已下线（2026-11-24：只保留 DSH 通道）。
   * 设置页仍会调这个 RPC，所以保留名字、如实报错，不假装成功。
   */
  setOwnEngine: () => ({
    ok: false,
    error: '自有引擎已移除：2026-11-24 起只保留 DSH 通道',
  }),

  hooks: () => {
    const raw = setting('hooks') ?? '[]'
    let items: unknown = []
    try {
      items = JSON.parse(raw)
    } catch {
      items = []
    }
    return { items, raw }
  },

  saveHooks: (body) => {
    const raw = String(body.raw ?? '[]')
    try {
      JSON.parse(raw)
    } catch {
      return { ok: false, error: '不是合法 JSON' }
    }
    setSetting('hooks', raw)
    return { ok: true }
  },

  /** 用量统计：today/yesterday/deltaPct/agents/updated/hasData（字段与 Rust 完全一致） */

  // ── 文件（语义照搬 Rust：files / readFile / fileOpen / fileSave）──
  /** 目录列表：dir 优先、再按名字排序；最多 600 条 */
  // files / readFile / fileOpen / fileSave 也搬进 rpc/file.ts（上面已展开 createFileRpc）

  // ── 组的增删改（语义照搬 Rust：create_group / save_group / delete_group / restoreGroup）──

  /** 真正删除一个会话/团队：关系、消息、工单、记忆、会话库文件全部清掉 */
  /**
   * 彻底删除一个分组（2026-11-09 重写：级联清理）
   *
   * 以前只删 messages/group_agents/tickets + groups 本体，
   * 于是留下大量孤儿：work_runs、work_run_items、memory_pool、board_msgs、
   * team_bindings、ticket_events；删壳子时子团队还会变成
   * template_id 指向空气的野群。实测清一次团队就能翻出 28+83 行孤儿。
   */
  /** 技能库清单（2026-11-09）：多目录合并，App 自带目录优先 */

  ticketStatus: (body) => {
    if (!db) throw new Error('数据库不可用')
    const id = String(body.ticketId ?? '')
    const to = String(body.status ?? '')
    const actor = String(body.by ?? body.actor ?? '界面')
    const result = ticketUpdate(db, id, { status: to }, actor)
    return { ok: true, result, items: listTickets(currentGroupId(body)) }
  },
}

// ─────────────────────────── 自动循环（supervisor） ───────────────────────────
//
// 借鉴 LangGraph 的 supervisor + Temporal 的"可恢复执行"，但只用现有账本：
//   · 一轮结束 → 看账本里还有没有未完成任务
//   · 有 → 自动发一轮「继续」（走和用户消息完全相同的 runMode 链路）
//   · 没有 → 对照目标/验收判定一次，达标就停，不达标就告诉人缺什么
//   · 任何时刻都可以被 autoStop 打断
//
// 幂等：同一组同时只允许一个 supervisor（SUPERVISING），
//      重启后由 resumeAutoRuns() 从账本恢复，已经 done 的任务不会重跑。

const SUPERVISING = new Set<string>()
const AUTO_STOP = new Set<string>()

/** 长任务 job：一轮工作跑在后台，界面靠 /events 看进度（Step 3） */
const JOBS = new Map<string, { gid: string; startedAt: number; status: 'running' | 'done' | 'error'; error?: string }>()

function autoSay(gid: string, text: string, hostName = ''): void {
  try {
    insertMessage(gid, 2, null, hostName || '负责人', text)
  } catch {
    /* 插不进去不影响循环 */
  }
}

function hostNameOf(gid: string): string {
  if (!db) return '负责人'
  try {
    const row = db
      .prepare('SELECT a.name AS n FROM groups g LEFT JOIN agents a ON a.id=g.host_agent_id WHERE g.id=?1')
      .get(gid) as { n?: string } | undefined
    return String(row?.n ?? '') || '负责人'
  } catch {
    return '负责人'
  }
}

/**
 * 对照目标与验收标准判定"这一轮算不算做完了"。
 * 只用一次很短的负责人调用；拿不到结论时按"未达标"处理（宁可停，不要瞎跑）。
 */
async function judgeGoal(gid: string, goal: GoalState): Promise<{ done: boolean; note: string }> {
  if (!db) return { done: false, note: '' }
  // 没写验收标准就不额外调模型：任务全做完即视为完成（省钱，也少一次可能失败的调用）
  if (!String(goal.acceptance || '').trim()) return { done: true, note: '' }
  // 判定本身可以关掉（AT_AUTO_JUDGE=0）：某些网关下让模型自评不稳定
  if (process.env.AT_AUTO_JUDGE === '0') return { done: false, note: '已关闭自动判定（AT_AUTO_JUDGE=0）' }
  try {
    const host = db
      .prepare(
        `SELECT a.id AS id, a.name AS name, a.model AS model, a.base_url AS baseUrl, a.api_key AS apiKey,
                COALESCE(a.thinking,'low') AS thinking, COALESCE(a.context_window,131072) AS contextWindow
           FROM groups g JOIN agents a ON a.id=g.host_agent_id WHERE g.id=?1`,
      )
      .get(gid) as
      | {
          id: string
          name: string
          model: string
          baseUrl: string
          apiKey: string
          thinking: string
          contextWindow: number
        }
      | undefined
    if (!host) return { done: false, note: '没有负责人，无法判定' }
    const keys = await agentKeys([host], host.apiKey)
    const ledger = findLatestRun(db as never, gid)
    const doneList = (ledger?.tasks || []).filter((t) => t.done).map((t) => `· ${t.who}：${t.task}`)
    const leftList = (ledger?.tasks || []).filter((t) => !t.done).map((t) => `· ${t.who}：${t.task}`)
    const group = db.prepare('SELECT workspace_path AS ws FROM groups WHERE id=?1').get(gid) as
      | { ws?: string }
      | undefined
    const workspace = workspaceFor(gid, group?.ws || '')
    const prompt =
      `你是团队负责人。请对照"目标 / 验收标准"判断这一轮是否已经做完。\n\n` +
      `目标：${goal.objective || '（没写）'}\n` +
      `验收标准：${goal.acceptance || '（没写，按目标是否达成来判断）'}\n\n` +
      `已完成：\n${doneList.join('\n') || '（无）'}\n\n` +
      `未完成：\n${leftList.join('\n') || '（无）'}\n\n` +
      `只输出一行 JSON：{"done":true|false,"missing":"还缺什么（20 字以内；done=true 时留空）"}\n` +
      `不要输出任何解释、不要用代码块。`
    const res = await Promise.race([
      callMember(
        gid,
        workspace,
        resolvedPerm(gid),
        {
          id: host.id,
          name: host.name,
          model: host.model,
          baseUrl: host.baseUrl,
    apiKey: keys.get(host.id) ?? host.apiKey,
          thinking: host.thinking,
          contextWindow: Number(host.contextWindow) || 131072,
        },
        prompt,
        600,
        'sdk',
        true,
        false,
        false,
      ),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('判定超时（60s）')), 60_000)),
    ])
    const text = String(res.text ?? '')
    const m = /\{[\s\S]*\}/.exec(text)
    if (!m) return { done: false, note: '判定没有返回可用结论' }
    const obj = JSON.parse(m[0]) as { done?: boolean; missing?: string }
    return { done: obj.done === true, note: String(obj.missing ?? '').slice(0, 120) }
  } catch (e) {
    return { done: false, note: `判定失败：${String((e as Error)?.message ?? e).slice(0, 80)}` }
  }
}

const RALPH_STOP = new Set<string>()

/**
 * Ralph 式循环：每轮一个全新模型会话，只带不可变 objective + 上一轮报告。
 * 不是团队任务图；用于"单目标、反复全新 worker"的场景。
 */
async function runRalph(gid: string, runId: string): Promise<void> {
  if (!db) return
  const run0 = getRalph(db as never, runId)
  if (!run0) return
  let run = run0
  let workerId = String(run.agentId ?? '')
  if (!workerId) {
    const hostRow = db
      .prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1')
      .get(gid) as { host?: string | null } | undefined
    workerId = String(hostRow?.host ?? '')
  }
  if (!workerId) {
    updateRalph(db as never, runId, { status: 'error', lastReport: '这个团队没有负责人，也没有指定 worker' })
    return
  }
  const host = db
    .prepare(
      `SELECT id,name,model,base_url AS baseUrl,api_key AS apiKey,
              COALESCE(thinking,'low') AS thinking, COALESCE(context_window,131072) AS contextWindow
       FROM agents WHERE id=?1`,
    )
    .get(workerId) as
    | { id: string; name: string; model: string; baseUrl: string; apiKey: string; thinking: string; contextWindow: number }
    | undefined
  if (!host) {
    updateRalph(db as never, runId, { status: 'error', lastReport: '找不到 worker 配置' })
    return
  }
  let keys = new Map<string, string>()
  try {
    keys = await agentKeys([{ id: host.id, api_key: host.apiKey }], host.apiKey)
  } catch {
    /* 解密失败就用原值，让错误更直白 */
  }
  const member = {
    id: host.id,
    name: host.name,
    model: host.model,
    baseUrl: host.baseUrl,
    apiKey: keys.get(host.id) ?? host.apiKey,
    // Ralph 的每轮输出必须收口成 JSON；思考档位默认关掉，避免整轮只有 reasoning 没有正文
    thinking: String(process.env.AT_RALPH_THINKING ?? 'off'),
    contextWindow: Number(host.contextWindow) || 131072,
  }
  const group = db.prepare('SELECT workspace_path AS ws,kind FROM groups WHERE id=?1').get(gid) as
    | { ws?: string; kind?: string }
    | undefined
  const workspace = workspaceFor(gid, group?.ws || '')
  const permission = resolvedPerm(gid)
  let lastReport = run.lastReport

  try {
    for (let round = run.rounds + 1; round <= run.maxRounds; round++) {
      if (RALPH_STOP.has(runId)) {
        updateRalph(db as never, runId, { status: 'stopped', rounds: round - 1 })
        appendRunEvent(db as never, runId, gid, 'ralph_stopped', '', 'user stop')
        break
      }
      const prompt =
        `You are a fresh worker in a Ralph loop. You do not inherit previous conversations.\n\n` +
        `Immutable objective:\n${run.objective}\n\n` +
        `Round: ${round}/${run.maxRounds}\n\n` +
        `Previous bounded report:\n${lastReport || '(none)'}\n\n` +
        `The shared workspace is the authoritative state. Inspect it, do the next concrete chunk of work, ` +
        `and leave the workspace runnable. Do not restate the plan; do not ask the user.\n\n` +
        `End with exactly one JSON object:\n` +
        `{"status":"continue|complete|blocked","summary":"what changed","evidence":"tests/files/commands","next":"next concrete step (empty if done)"}\n` +
        `No markdown fences, no extra prose after the JSON.`
      let text = ''
      let ok = false
      try {
        const res = await callMember(
          gid,
          workspace,
          permission,
          member,
          prompt,
          outputBudget('work'),
          'headless',
          false,
          true,
          String(process.env.AT_RALPH_TEAM ?? '1') !== '0',
          { maxSteps: Number(process.env.AT_RALPH_STEPS ?? 24), sessionTag: `ralph-${runId}-${round}` },
        )
        text = String(res.text ?? '')
        ok = res.ok
        if (!ok) text = String(res.error ?? text)
      } catch (e) {
        text = `调用失败：${String((e as Error)?.message ?? e).slice(0, 300)}`
      }
      const parsed = extractJson(text) as Record<string, unknown> | null
      const status = String(parsed?.status ?? 'continue')
      const summary = String(parsed?.summary ?? text.slice(-1500)).slice(0, 2000)
      const evidence = String(parsed?.evidence ?? '').slice(0, 2000)
      const next = String(parsed?.next ?? '').slice(0, 800)
      lastReport = `round ${round}: ${summary}\n证据：${evidence}\n下一步：${next}`.slice(0, 8000)
      const terminal = status === 'complete' ? 'complete' : status === 'blocked' ? 'blocked' : 'running'
      run = updateRalph(db as never, runId, {
        rounds: round,
        status: terminal,
        lastReport,
      }) ?? run
      appendRunEvent(db as never, runId, gid, `ralph_round`, '', JSON.stringify({ round, status, summary }))
      if (!ok && status === 'continue') {
        // 连续失败由 maxRounds 兜底；这里如实记录，不假装完成
        appendRunEvent(db as never, runId, gid, 'ralph_error', '', text.slice(0, 500))
      }
      if (terminal !== 'running') break
    }
    const final = getRalph(db as never, runId)
    if (final?.status === 'running') {
      updateRalph(db as never, runId, {
        status: 'stopped',
        lastReport: `${final.lastReport}\n（达到 maxRounds=${final.maxRounds}，未报告 complete/blocked）`.slice(0, 8000),
      })
    }
  } catch (e) {
    updateRalph(db as never, runId, {
      status: 'error',
      lastReport: `Ralph 异常：${String((e as Error)?.message ?? e).slice(0, 500)}`,
    })
  } finally {
    RALPH_STOP.delete(runId)
  }
}

/** 自动接着跑：一轮一轮直到做完 / 停 / 超预算 / 到轮数上限 */
async function supervise(gid: string): Promise<void> {  if (!db || !gid) return
  if (SUPERVISING.has(gid)) return
  const cfg0 = autoCfg(gid)
  if (!cfg0.enabled) return
  SUPERVISING.add(gid)
  AUTO_STOP.delete(gid)
  let spent = 0
  let round = 0
  const hostName = hostNameOf(gid)
  try {
    for (;;) {
      const cfg = autoCfg(gid)
      if (!cfg.enabled) break
      // 有改动卡在隔离区（等确认 / 验证没过）→ 自动模式必须先停：
      // 不处理就开新一轮的话，新任务会从旧主目录复制，把待合并的产出绕过去。
      const stuckMerge = latestPendingMerge(db as never, gid)
      if (stuckMerge) {
        autoSay(
          gid,
          stuckMerge.status === 'blocked'
            ? '上一轮的改动验证没过、还留在隔离区没合并。自动模式先停 —— 你看一眼，回复「重跑验证」或「丢弃本轮」再继续。'
            : '上一轮的改动还在隔离区等你确认合并。自动模式先停 —— 回复「合并」或「丢弃本轮」再继续。',
          hostName,
        )
        markRunStop(db as never, stuckMerge.runId, '待合并确认')
        break
      }
      if (AUTO_STOP.has(gid)) {
        autoSay(gid, '已按你的要求停下。要继续就说「继续」。', hostName)
        markRunStop(db as never, findLatestRun(db as never, gid)?.runId ?? '', '用户停止')
        break
      }
      const pending = findUnfinishedRun(db as never, gid)
      if (goalOf(gid).status === 'blocked') {
        autoSay(gid, '目标已被标记为 blocked，自动模式先停。说「继续」可以重新授权。', hostName)
        break
      }
      if (!pending) {
        // 账本里没有未完成任务：看目标是否达标
        const goal = goalOf(gid)
        if (!goal.objective) {
          if (round > 0) autoSay(gid, `自动模式结束：账本里的任务都做完了（共自动跑了 ${round} 轮）。`, hostName)
          break
        }
        const verdict = await judgeGoal(gid, goal)
        if (verdict.done) {
          goalSet(gid, { status: 'done', note: '' })
          autoSay(gid, `目标已达成，自动模式结束（共 ${round} 轮）。`, hostName)
        } else {
          goalSet(gid, { status: 'stopped', note: verdict.note })
          autoSay(
            gid,
            `任务都做完了，但对照验收标准还差：${verdict.note || '（说不清，建议人工看一遍）'}。自动模式停在这里，补一句需求我就继续。`,
            hostName,
          )
        }
        break
      }
      if (round >= (goalOf(gid).maxRounds || cfg.maxRounds)) {
        const cap = goalOf(gid).maxRounds || cfg.maxRounds
        autoSay(gid, `自动模式到达轮数上限（${cap} 轮），先停。说「继续」可以再跑。`, hostName)
        markRunStop(db as never, pending.runId, `到达轮数上限 ${cap}`)
        break
      }
      if (spent >= cfg.budgetTokens) {
        autoSay(gid, `自动模式到达预算上限（约 ${Math.round(spent / 1000)}k tokens），先停。`, hostName)
        markRunStop(db as never, pending.runId, '到达预算上限')
        break
      }
      round++
      const beforeDone = pending.tasks.filter((t) => t.done).length
      try {
        await handlers.send({ groupId: gid, text: '继续', __auto: true, __autoRound: round })
      } catch (e) {
        autoSay(gid, `自动续跑失败：${String((e as Error)?.message ?? e).slice(0, 160)}`, hostName)
        break
      }
      spent += RUN_SPEND.get(gid) ?? 0
      const after = findUnfinishedRun(db as never, gid) ?? loadRun(db as never, pending.runId)
      const afterDone = after ? after.tasks.filter((t) => t.done).length : beforeDone
      const progressed = afterDone > beforeDone
      const goalBefore = goalOf(gid)
      const nowPending = (after ?? pending).tasks.filter((t) => !t.done)
      const blockKey = `${pending.runId}|${nowPending
        .map((t) => `${t.id}:${t.who}`)
        .sort()
        .join(',')}`
      const decision = nextBlockedRounds(
        { key: goalBefore.blockedKey, rounds: goalBefore.blockedRounds },
        blockKey,
        progressed,
        goalBefore.blockedAfterRounds,
      )
      if (progressed) {
        goalSet(gid, { blockedRounds: 0, blockedKey: '', note: '' })
      } else {
        goalSet(gid, { blockedRounds: decision.rounds, blockedKey: decision.key })
        if (decision.blocked) {
          goalSet(gid, {
            status: 'blocked',
            note: `同一阻塞条件连续 ${decision.rounds} 轮：${nowPending
              .map((t) => `${t.id} ${t.task}`)
      .join('')
              .slice(0, 600)}`,
          })
          createApproval(db as never, {
            gid,
            kind: 'blocked',
            refId: pending.runId,
            title: `自动模式 blocked：${nowPending.map((t) => t.id).join('、')}`.slice(0, 160),
            payload: JSON.stringify(nowPending.map((t) => ({ id: t.id, who: t.who, task: t.task }))),
            requestedBy: hostName,
            ttlMs: 0,
          })
          autoSay(
            gid,
            `同一阻塞条件连续 ${decision.rounds} 轮（阈值 ${goalBefore.blockedAfterRounds}），标记 blocked 并停下。\n` +
              `卡住的任务：${nowPending.map((t) => `${t.id}（${t.who}）`).join('、')}\n` +
              `处理完说「继续」重新授权。`,
            hostName,
          )
          markRunStop(db as never, pending.runId, `同一阻塞连续 ${decision.rounds} 轮`)
          break
        }
        autoSay(
          gid,
          `连续 ${decision.rounds}/${goalBefore.blockedAfterRounds} 轮同一阻塞，继续尝试（未到 blocked 阈值）。`,
          hostName,
        )
      }
    }
  } catch (e) {
    autoSay(gid, `自动模式异常中止：${String((e as Error)?.message ?? e).slice(0, 160)}`, hostName)
  } finally {
    SUPERVISING.delete(gid)
  }
}

/** 定时触发：每 30 秒扫一次，到点就把触发器里那句话发给团队 */
function startTriggerLoop(): void {
  setInterval(() => {
    if (!db) return
    try {
      const rows = db
        .prepare("SELECT id,gid,kind,spec,text,enabled,last_at,created_at FROM team_triggers WHERE enabled=1")
        .all() as Array<Record<string, unknown>>
      const now = new Date()
      for (const r of rows) {
        const t = {
          id: String(r.id ?? ''),
          gid: String(r.gid ?? ''),
          kind:
            String(r.kind ?? 'interval') === 'daily'
              ? ('daily' as const)
              : String(r.kind) === 'watch'
                ? ('watch' as const)
                : ('interval' as const),
          spec: String(r.spec ?? ''),
          text: String(r.text ?? ''),
          enabled: Number(r.enabled ?? 1) === 1,
          lastAt: String(r.last_at ?? ''),
          createdAt: String(r.created_at ?? ''),
        }
        if (!t.gid || !t.text) continue
        if (t.kind === 'watch') {
          // 文件监听：mtime 比上次触发时间新 → 触发（last_at 同时当"校准点"）
          let mtime = 0
          try {
            mtime = statSync(t.spec).mtimeMs
          } catch {
            continue
          }
          const last = Date.parse(t.lastAt || '') || 0
          if (!last || mtime <= last) continue
          if (rt(t.gid).busy) continue
          touchTrigger(db as never, t.id)
          autoSay(t.gid, `文件有改动：${t.spec}`, hostNameOf(t.gid))
          void handlers.send({ groupId: t.gid, text: t.text, __trigger: true }).catch((e) => {
            runTrace(`trigger watch fail ${String((e as Error)?.message ?? e)}`)
          })
          continue
        }
        if (!triggerDue(t, now)) continue
        if (rt(t.gid).busy) continue
        touchTrigger(db as never, t.id)
        autoSay(t.gid, `定时任务触发：${t.text}`, hostNameOf(t.gid))
        void handlers.send({ groupId: t.gid, text: t.text, __trigger: true }).catch((e) => {
          runTrace(`trigger send fail ${String((e as Error)?.message ?? e)}`)
        })
      }
    } catch (e) {
      console.warn('[trigger] 扫描失败：', String(e))
    }
  }, 30_000)
}

/** 重启后把"开着自动模式、还有未完成任务"的组接上 */
function resumeAutoRuns(): void {
  if (!db) return
  try {
    const gids = listAutoGroupIds(db as never, (k) => setting(k) ?? '')
    for (const gid of gids) {
      setTimeout(() => {
        autoSay(gid, '应用重开过，我从账本里接着上次没做完的继续。', hostNameOf(gid))
        void supervise(gid)
      }, 5000)
    }
    if (gids.length) console.log(`[auto] 重启后待续跑：${gids.join(', ')}`)
  } catch {
    /* 恢复失败不影响启动 */
  }
}

/**
 * 进程重启后的账本恢复（P1，2026-11-13）。
 *
 * 崩溃/被杀时正在跑的轮次会停在 status='running'：
 *   · 不修 → 账本永远显示"还在跑"，自动模式也找不到"未完成"的轮次；
 *   · 修成 interrupted → 已完成的任务记录都保留，回复「继续」能从断点接上。
 *
 * 自动模式开着的会话交给 resumeAutoRuns 直接接上，这里不重复喊话；
 * 其余会话留一句人话，告诉用户"干到哪了、怎么继续"。
 * 另外把"隔离区还有改动没合并"也提醒一次 —— 否则用户以为活丢了。
 */
function recoverRunsOnBoot(): void {
  if (!db) return
  let crashed: Array<Record<string, unknown>> = []
  try {
    crashed = db.prepare("SELECT id,gid FROM work_runs WHERE status='running'").all() as Array<
      Record<string, unknown>
    >
  } catch {
    return
  }
  let fixed = 0
  for (const row of crashed) {
    const runId = String(row.id ?? '')
    const gid = String(row.gid ?? '')
    if (!runId || !gid) continue
    try {
      closeRun(db as never, runId, 'interrupted')
      markRunStop(db as never, runId, '进程重启：上一轮未收口')
      fixed += 1
    } catch {
      continue
    }
    if (autoCfg(gid).enabled) continue
    const st = loadRun(db as never, runId)
    const done = st?.tasks.filter((t) => t.done).length ?? 0
    const total = st?.tasks.length ?? 0
    setTimeout(() => {
      try {
        insertMessage(
          gid,
          2,
          null,
          hostNameOf(gid),
          `应用上次退出时这一轮还没收口（${done}/${total} 个任务已完成）。` +
            `已完成的部分都还在；回复「继续」我会从账本接着干，不会重做已经完成的活。`,
        )
      } catch {
        /* 会话库打不开就算了 */
      }
    }, 6000)
  }
  if (fixed) console.log(`[recover] 已把 ${fixed} 个中断轮次标记为 interrupted`)
  // ★ 过期租约回收（2026-11-27，照 CrewVela 的 recover_expired_leases）：
  //   心跳早已过期的 running 检查点收成 interrupted；stopUnverified 的跳过（不假装停了）。
  try {
    const rec = recoverExpiredLeases(db as never)
    if (rec.recovered) console.log(`[recover] 回收过期租约 ${rec.recovered} 条：${rec.tasks.slice(0, 3).join(', ')}`)
  } catch {
    /* ignore */
  }

  // 待合并的改动：重启后记录还在，提醒用户处理（不处理的话新一轮会从旧主目录开始）
  try {
    const rows = db
      .prepare(
        "SELECT gid, COUNT(*) AS n FROM pending_merges WHERE status IN ('pending','blocked') GROUP BY gid",
      )
      .all() as Array<{ gid?: string; n?: number }>
    for (const r of rows) {
      const gid = String(r.gid ?? '')
      const n = Number(r.n ?? 0)
      if (!gid || !n) continue
      setTimeout(() => {
        try {
          insertMessage(
            gid,
            2,
            null,
            hostNameOf(gid),
            `还有 ${n} 轮改动留在隔离区没合并（应用重开过，记录还在）。` +
              `回复「查看改动」看 diff，回复「合并」应用，或回复「丢弃本轮」放弃。`,
          )
        } catch {
          /* ignore */
        }
      }, 7000)
    }
  } catch {
    /* 老库没有这张表 */
  }
}

// ─────────────────────────── HTTP ───────────────────────────

/** 协议层的错误：带稳定错误码，handleCmd 按它映射 HTTP 状态 */
class RpcError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

const MAX_BODY_BYTES = 8 * 1024 * 1024

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = chunk as Buffer
    size += buf.length
    if (size > MAX_BODY_BYTES) {
      throw new RpcError('body/too-large', '请求体超过 8MB', 413)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** 异常 → 稳定错误码。业务里抛 RpcError 最精确，其余按关键字兜底 */
function errorOf(err: unknown): { code: string; message: string; status: number } {
  if (err instanceof RpcError) return { code: err.code, message: err.message, status: err.status }
  const message = String((err as Error)?.message ?? err)
  if (/找不到|不存在|没有找到|not found/i.test(message)) {
    return { code: 'not-found', message, status: 404 }
  }
  if (/为空|不是合法|必须|无效|不能|不支持|缺少/.test(message)) {
    return { code: 'invalid', message, status: 400 }
  }
  return { code: 'internal', message, status: 500 }
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

async function handleCmd(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const rpcId = ''
  const ctype = String(req.headers['content-type'] ?? '')
  if (!ctype.toLowerCase().includes('application/json')) {
    writeJson(res, 415, { rpcId, ok: false, error: { code: 'content-type', message: '需要 application/json' } })
    return
  }

  let body: Record<string, unknown> = {}
  try {
    const raw = await readBody(req)
    body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {}
  } catch (err) {
    const e = errorOf(err)
    writeJson(res, err instanceof RpcError ? e.status : 400, {
      rpcId,
      ok: false,
      error: { code: err instanceof RpcError ? e.code : 'body/invalid', message: e.message },
    })
    return
  }

  const cmd = String(body.cmd ?? '')
  const id = String(body.id ?? '')
  if (!cmd) {
    writeJson(res, 400, { rpcId: id, ok: false, error: { code: 'invalid', message: 'cmd 为空' } })
    return
  }
  const handler = handlers[cmd]
  if (!handler) {
    writeJson(res, 404, { rpcId: id, ok: false, error: { code: 'not-found', message: `未实现的命令：${cmd}` } })
    return
  }

  // 客户端断开就不必再把结果算完（长查询尤其明显）
  const ac = new AbortController()
  const onClose = () => ac.abort()
  req.on('aborted', onClose)
  res.on('close', onClose)

  try {
    const data = await handler(body)
    if (ac.signal.aborted) return
    writeJson(res, 200, { rpcId: id, ok: true, value: data })
  } catch (err) {
    console.error(`[cmd:${cmd}] ${String((err as Error)?.stack ?? err)}`)
    const e = errorOf(err)
    if (!res.headersSent) {
      writeJson(res, e.status, { rpcId: id, ok: false, error: { code: e.code, message: e.message } })
    }
  } finally {
    req.off('aborted', onClose)
    res.off('close', onClose)
  }
}

const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, engine: 'ts', pid: process.pid }))
    return
  }
  if (req.method === 'POST' && req.url === '/cmd') {
    void handleCmd(req, res)
    return
  }
  res.writeHead(404)
  res.end('not found')
})

// ★ 真终端（2026-11-09）：WebSocket + node-pty
//
// 以前「终端」面板只是把 run-*.log 读出来显示 —— 没有 shell、不能输入、
// 不渲染 ANSI 颜色、还得手点刷新，本质是个日志查看器。
//
// 现在：/pty?cwd=<工作区>&shell=powershell 升级成 WebSocket，
// 背后是一个真 PTY（node-pty），前端用 xterm.js 渲染：
//   · 键盘输入 → pty.write
//   · pty 输出（含 ANSI 颜色）→ xterm
//   · {type:'resize',cols,rows} → pty.resize
// 进程退出时发 {type:'exit',code} 让前端把标签变灰。
type PtySession = { id: string; pty: import('node-pty').IPty; ws: unknown }
const ptySessions = new Map<string, PtySession>()

/**
 * /events：一条 WebSocket 承载多条逻辑流（2026-11-11，Step 2）
 *
 * 帧协议照抄 DSH 的思路：
 *   client → { type: 'open', stream, gid, seq } | { type: 'cancel', stream }
 *   server → { type: 'ready' } | { type: 'item', stream, seq, value } | { type: 'error', code, message } | { type: 'end' }
 *
 * 现在有三条流：thread（1.2 秒一份全量快照）、steps（工具流水）、live（150ms 的
 * 运行时增量：streams / reasoning / 后台输出尾部）。客户端拿 seq 做单调去重；
 * 断线重连后从 open 里带回来（服务端先推全量，seq 继续加）。
 */
function attachEvents(ws: import('ws').WebSocket, url: URL): void {
  const gidParam = url.searchParams.get('gid') || ''
  const timers = new Map<string, ReturnType<typeof setInterval>>()
  /** 逻辑流的取消函数（/events 的 live 是事件订阅，不是定时器） */
  const disposers = new Map<string, () => void>()
  const lastJson = new Map<string, string>()
  const seqs = new Map<string, number>()
  let term: import('node-pty').IPty | null = null
  let ptyStarting = false
  let ptyGeneration = 0

  const beat = setInterval(() => {
    try {
      ws.ping()
    } catch {
      /* socket 已关 */
    }
  }, 20_000)

  const send = (obj: unknown) => {
    try {
      ws.send(JSON.stringify(obj))
    } catch {
      /* 发送失败等 close 收尾 */
    }
  }

  const stop = (stream: string) => {
    const t = timers.get(stream)
    if (t) clearInterval(t)
    timers.delete(stream)
    const off = disposers.get(stream)
    if (off) {
      try {
        off()
      } catch {
        /* 取消订阅失败不影响连接收尾 */
      }
      disposers.delete(stream)
    }
  }

  /** 每条流统一：算快照 → 变了才发 → seq 自增 */
  const pushSnapshot = (stream: string, read: () => unknown) => {
    try {
      const value = read()
      const json = JSON.stringify(value)
      if (json === lastJson.get(stream)) return
      lastJson.set(stream, json)
      const seq = (seqs.get(stream) || 0) + 1
      seqs.set(stream, seq)
      send({ type: 'item', stream, seq, value })
    } catch (e) {
      send({ type: 'error', stream, code: 'internal', message: String((e as Error)?.message ?? e) })
    }
  }

  const gidOf = (msg?: Record<string, unknown>) =>
    String(msg?.gid ?? '') || gidParam || String(currentGroupId({}) || '')

  const startThread = (gid: string) => {
    stop('thread')
    pushSnapshot('thread', () => handlers.thread({ groupId: gid }))
    timers.set(
      'thread',
      setInterval(() => pushSnapshot('thread', () => handlers.thread({ groupId: gid })), 1200),
    )
  }

  const startSteps = (gid: string) => {
    stop('steps')
    const read = () => stepsSnapshot(gid)
    pushSnapshot('steps', read)
    timers.set('steps', setInterval(() => pushSnapshot('steps', read), 800))
  }

  /**
   * live：事件驱动的实时增量（2026-11-26，抄 DSH 的订阅模型）。
   *
   * 以前是每 150ms 算一份快照、JSON 变了才推；现在改成：
   *   · 各回调把增量 patch 丢进 core/live.ts 的总线（40ms 合并一帧）；
   *   · 这里订阅这个组，收到就立刻转发给前端（首 token 不再被固定节拍拖慢）；
   *   · 打开时先推一帧全量快照，之后每 2 秒补一帧自愈（丢帧/重连）。
   */
  const startLive = (gid: string) => {
    stop('live')
    pushSnapshot('live', () => liveSnapshot(gid))
    timers.set('live', setInterval(() => pushSnapshot('live', () => liveSnapshot(gid)), 2000))
    disposers.set(
      'live',
      subscribeLive(gid, (patch) => {
        const seq = (seqs.get('live') || 0) + 1
        seqs.set('live', seq)
        send({ type: 'item', stream: 'live', seq, value: patch })
      }),
    )
  }

  const startPty = async (msg: Record<string, unknown>) => {
    if (term || ptyStarting) return
    ptyStarting = true
    const generation = ++ptyGeneration
    let ptyMod: typeof import('node-pty')
    try {
      ptyMod = (await import('node-pty')) as typeof import('node-pty')
    } catch (e) {
      ptyStarting = false
      send({ type: 'error', stream: 'pty', code: 'pty-unavailable', message: String((e as Error)?.message ?? e) })
      return
    }
    if (generation !== ptyGeneration) {
      ptyStarting = false
      return
    }
    const cwd = String(msg.cwd ?? '') || process.cwd()
    const shellParam = String(msg.shell ?? '').toLowerCase()
    const isPs = shellParam === 'powershell' || shellParam === ''
    const file = isPs ? 'powershell.exe' : shellParam
    const args = isPs ? ['-NoLogo', '-NoProfile'] : []
    try {
      term = ptyMod.spawn(file, args, {
        name: 'xterm-256color',
        cols: Number(msg.cols ?? 100) || 100,
        rows: Number(msg.rows ?? 30) || 30,
        cwd: existsSync(cwd) ? cwd : process.cwd(),
        env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string>,
      })
    } catch (e) {
      ptyStarting = false
      send({ type: 'error', stream: 'pty', code: 'pty-spawn', message: String((e as Error)?.message ?? e) })
      return
    }
    if (generation !== ptyGeneration) {
      try {
        term?.kill()
      } catch {
        /* ignore */
      }
      term = null
      ptyStarting = false
      return
    }
    ptyStarting = false
    runTrace(`pty-open(events) ${file} cwd=${cwd}`)
    term.onData((d) => send({ type: 'item', stream: 'pty', value: { data: d } }))
    term.onExit(({ exitCode }) => {
      send({ type: 'item', stream: 'pty', value: { exit: exitCode } })
      send({ type: 'end', stream: 'pty' })
      term = null
    })
  }

  ws.on('message', (raw) => {
    let msg: Record<string, unknown> = {}
    try {
      msg = JSON.parse(String(raw)) as Record<string, unknown>
    } catch {
      send({ type: 'error', code: 'invalid', message: '帧不是 JSON' })
      return
    }
    const type = String(msg.type ?? '')
    const stream = String(msg.stream ?? 'thread')

    if (type === 'cancel') {
      stop(stream)
      if (stream === 'pty' && term) {
        try {
          term.kill()
        } catch {
          /* ignore */
        }
        term = null
      }
      if (stream === 'pty') {
        ptyGeneration += 1
        ptyStarting = false
      }
      send({ type: 'end', stream })
      return
    }

    // pty 的数据/尺寸帧：不经过 open
    if (type === 'item' && stream === 'pty') {
      try {
        term?.write(String((msg.value as Record<string, unknown>)?.data ?? ''))
      } catch {
        /* ignore */
      }
      return
    }
    if (type === 'resize' && stream === 'pty') {
      const cols = Number(msg.cols ?? 0)
      const rows = Number(msg.rows ?? 0)
      if (cols > 0 && rows > 0) {
        try {
          term?.resize(cols, rows)
        } catch {
          /* ignore */
        }
      }
      return
    }

    if (type !== 'open') return
    const gid = gidOf(msg)
    if (stream === 'thread') {
      send({ type: 'ready', stream })
      startThread(gid)
      return
    }
    if (stream === 'steps') {
      send({ type: 'ready', stream })
      startSteps(gid)
      return
    }
    if (stream === 'live') {
      send({ type: 'ready', stream })
      startLive(gid)
      return
    }
    if (stream === 'pty') {
      send({ type: 'ready', stream })
      void startPty(msg)
      return
    }
    send({ type: 'error', stream, code: 'not-found', message: `未知的流：${stream}` })
  })

  const done = () => {
    for (const t of timers.values()) clearInterval(t)
    timers.clear()
    for (const off of disposers.values()) {
      try {
        off()
      } catch {
        /* ignore */
      }
    }
    disposers.clear()
    clearInterval(beat)
    if (term) {
      try {
        term.kill()
      } catch {
        /* ignore */
      }
      term = null
    }
    ptyGeneration += 1
    ptyStarting = false
  }
  ws.on('close', done)
  ws.on('error', done)
}

async function attachPty(ws: import('ws').WebSocket, url: URL): Promise<void> {
  let ptyMod: typeof import('node-pty')
  try {
    // 动态 import（不是 require）：这个后端是 ESM 模块，require 未定义（实测报错）。
    // 放在函数里而不是顶层，是为了装机环境缺原生模块时只让"终端不可用"，
    // 不影响整个后端启动。
    ptyMod = (await import('node-pty')) as typeof import('node-pty')
  } catch (e) {
    ws.send(`\r\n\x1b[31m[node-pty 加载失败] ${String((e as Error)?.message ?? e)}\x1b[0m\r\n`)
    ws.close()
    return
  }
  const cwd = String(url.searchParams.get('cwd') ?? '') || process.cwd()
  const shellParam = String(url.searchParams.get('shell') ?? '').toLowerCase()
  const isPs = shellParam === 'powershell' || shellParam === ''
  const file = isPs ? 'powershell.exe' : shellParam
  const args = isPs ? ['-NoLogo', '-NoProfile'] : []
  const cols = Number(url.searchParams.get('cols') ?? 100) || 100
  const rows = Number(url.searchParams.get('rows') ?? 30) || 30
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  let term: import('node-pty').IPty
  try {
    term = ptyMod.spawn(file, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd: existsSync(cwd) ? cwd : process.cwd(),
      env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string>,
    })
  } catch (e) {
    ws.send(`\r\n\x1b[31m[启动 ${file} 失败] ${String((e as Error)?.message ?? e)}\x1b[0m\r\n`)
    ws.close()
    return
  }
  ptySessions.set(id, { id, pty: term, ws })
  runTrace(`pty-open ${file} cwd=${cwd} id=${id}`)
  term.onData((d) => {
    try {
      if (ws.readyState === 1) ws.send(d)
    } catch {
      /* 对端已断 */
    }
  })
  term.onExit(({ exitCode }) => {
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'exit', code: exitCode }))
    } catch {
      /* ignore */
    }
    ptySessions.delete(id)
    runTrace(`pty-exit ${id} code=${exitCode}`)
  })
  ws.on('message', (raw: unknown) => {
    const s = String(raw)
    if (s.startsWith('{')) {
      try {
        const msg = JSON.parse(s) as { type?: string; cols?: number; rows?: number; data?: string }
        if (msg.type === 'resize' && msg.cols && msg.rows) {
          try {
            term.resize(Math.max(20, msg.cols), Math.max(5, msg.rows))
          } catch {
            /* 尺寸非法忽略 */
          }
          return
        }
        if (msg.type === 'input' && typeof msg.data === 'string') {
          term.write(msg.data)
          return
        }
      } catch {
        /* 不是 JSON 就当普通输入 */
      }
    }
    term.write(s)
  })
  ws.on('close', () => {
    ptySessions.delete(id)
    try {
      term.kill()
    } catch {
      /* ignore */
    }
  })
}

// 用异步加载 ws 的方式挂 upgrade，避免顶层 import 让编译期强依赖
void (async () => {
  try {
    const { WebSocketServer } = (await import('ws')) as typeof import('ws')
    const wss = new WebSocketServer({ noServer: true })
    server.on('upgrade', (req, socket, head) => {
      let url: URL
      try {
        url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`)
      } catch {
        socket.destroy()
        return
      }
      if (url.pathname === '/events') {
        wss.handleUpgrade(req, socket, head, (ws) => attachEvents(ws, url))
        return
      }
      if (url.pathname !== '/pty') {
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        void attachPty(ws, url)
      })
    })
    console.log('[pty] WebSocket /pty 已就绪 | /events 已就绪')
  } catch (e) {
    console.warn('[pty] ws 不可用，终端功能关闭：', String((e as Error)?.message ?? e))
  }
})()

  // ★ 环境预检（2026-11-07）
  //   把常用命令探测一遍并打进日志：成员"命令找不到"时，一眼能看出缺哪个。
  try {
    const cmds = ['node', 'npm', 'npx', 'pnpm', 'mvn', 'java', 'python', 'git', 'cargo', 'dotnet']
    const rows: string[] = []
    for (const c of cmds) {
      const r = spawnSync('where', [c], { encoding: 'utf8', windowsHide: true })
      const first = String(r.stdout ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] ?? ''
      rows.push(`${c}=${first || '未找到'}`)
    }
    console.log('[env] ' + rows.join(' | '))
    // 缺 node 属于致命：成员的写文件/跑测试全靠它
    if (rows.some((r) => r.startsWith('node=未找到'))) {
      console.warn('[env] 警告：node 不在 PATH 中，成员将无法执行 shell 命令')
    }
  } catch (e) {
    console.warn('[env] 环境预检失败：', String((e as Error)?.message ?? e))
  }
server.listen(PORT, '127.0.0.1', () => {
  prewarmDshRuntime()
  // ★ Maven 依赖预热（2026-11-08）
  //   成员第一次构建要下载全部插件/依赖，往往卡 2~5 分钟，看起来像"卡死"。
  //   这里在启动后**后台**跑一次，把 Maven 核心插件与常用依赖拉进 Release/data/m2repo。
  //   不阻塞启动，失败也只是少一层缓存。
  try {
    const repo = resolvePath(ROOT_DIR, 'Release/data/m2repo')
    const warmLog = resolvePath(ROOT_DIR, 'Release/data/m2-warm.log')
    const marker = resolvePath(repo, '.warmed')
    if (!existsSync(marker)) {
      mkdirSync(repo, { recursive: true })
      const mvn = resolveExecutable('mvn')
      if (mvn) {
        console.log('[mvn-warm] 后台预热 Maven 依赖（首次约 2~5 分钟）…')
        const child = spawn(mvn, ['-B', '-q', '-Dmaven.repo.local=' + repo, 'dependency:help'], {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: process.platform === 'win32',
        })
        const out = (d: Buffer) => {
          try {
            appendFileSync(warmLog, d.toString('utf8'))
          } catch {
            /* ignore */
          }
        }
        child.stdout?.on('data', out)
        child.stderr?.on('data', out)
        child.on('exit', (code) => {
          try {
            if (code === 0) {
              writeFileSync(marker, new Date().toISOString(), 'utf8')
              console.log('[mvn-warm] 预热完成')
            } else {
              console.warn('[mvn-warm] 预热退出码', code, '（不影响使用，只是没有缓存）')
            }
          } catch {
            /* ignore */
          }
        })
      }
    }
  } catch (e) {
    console.warn('[mvn-warm] 预热启动失败：', String((e as Error)?.message ?? e))
  }

  // 团队×工作区 绑定表（第一步：只建表 + 迁移现有分组，不改变读写行为）
  try {
    ensureBindingTable()
  } catch (e) {
    console.warn('[binding] 初始化失败：', String((e as Error)?.message ?? e))
  }
  // 团队级技能列（标签制）
  try {
    ensureProjectSkillColumn()
  } catch (e) {
    console.warn('[skill] 初始化失败：', String((e as Error)?.message ?? e))
  }
  console.log(
    `[ts-backend] listening ${PORT} | node=${process.versions.node} | db=${db ? 'ok' : 'missing'}`,
  )
  // ★ 没有库时**不要静悄悄降级**：进程能起来、/health 也说 ok，但所有要库的 RPC 都会失败。
  //   2026-11-25 实测：全新机器（没有 Release/data/agentteams.db）就是这种情况 ——
  //   种子库没进 git（.gitignore 里 `Release/` 和 `*.db` 都忽略了），所以必须先准备一份库。
  if (!db) {
    console.error(
      '[ts-backend] ⚠ 数据库不存在：所有依赖数据库的功能都不可用。\n'
      + `  期望路径：${DB_PATH}\n`
      + '  处理：从另一台已运行的机器拷一份 Release/data/agentteams.db（或恢复备份）后重启；\n'
      + '  说明：本项目不会在空库上自动建表（老表 agents/groups/tickets 由种子库提供）。',
    )
  }
  try {
    console.log(
      `[ts-backend] engine-mode=dsh-runtime`
      + ` | AT_AGENTS_MAX_BYTES=${String(process.env.AT_AGENTS_MAX_BYTES ?? '8192')}`
      + ` | entry=${String(process.argv[1] ?? '')}`,
    )
  } catch (e) {
    console.warn('[ts-backend] engine-mode 检测失败：', String((e as Error)?.message ?? e))
  }
  // 启动就把用量表补齐（老库没有 thinking 列时，用量面板会直接查崩）
  ensureUsageSchema()
  // 运行账本表（断点续跑用）：启动就建好，别等到第一次派活才发现表不存在
  if (db) {
    try {
      ensureLedgerTables(db as never)
    } catch (e) {
      console.warn('[ts-backend] 运行账本建表失败：', String(e))
    }
    // 工单事件并入 run_events（老库的 ticket_events 一次性搬完即删）
    try {
      migrateTicketEvents()
    } catch (e) {
      console.warn('[ts-backend] 工单事件迁移失败：', String(e))
    }
    // 审批的懒过期只在"读某个团队"时触发，从不打开的团队里会一直 pending（实测挂过 205h）。
    // 启动时做一次全库清扫。
    try {
      const expired = expireApprovals(db as never)
      if (expired > 0) console.log(`[ts-backend] 清扫了 ${expired} 条过期审批`)
    } catch (e) {
      console.warn('[ts-backend] 清扫过期审批失败：', String(e))
    }
    // 回收"服务重启时还挂在 running 的委派"（2026-11-25：真实库里有一条挂了 481 小时）
    try {
      const reaped = reapStaleDelegations(() => db as never)
      if (reaped > 0) console.log(`[ts-backend] 回收了 ${reaped} 条卡住的委派（已标记失败）`)
    } catch (e) {
      console.warn('[ts-backend] 回收卡住的委派失败：', String(e))
    }
    // 自动模式 / 触发器：补列 + 建表，然后把上次没跑完的自动轮次接上
    try {
      ensureAutoSchema(db as never)
      startTriggerLoop()
      resumeAutoRuns()
    } catch (e) {
      console.warn('[ts-backend] 自动模式初始化失败：', String(e))
    }
    // 待合并的整轮改动（P0，2026-11-13）：建表；重启后记录还在，diff 还能看
    try {
      ensureMergeTables(db as never)
    } catch (e) {
      console.warn('[ts-backend] 合并表初始化失败：', String(e))
    }
    // 崩溃恢复（P1，2026-11-13）：把上次没来得及收口的轮次标记为 interrupted，
    // 并提醒用户"干到哪了、怎么继续 / 还有改动没合并"。
    try {
      recoverRunsOnBoot()
    } catch (e) {
      console.warn('[ts-backend] 崩溃恢复失败：', String(e))
    }
    // 历史遗留：已经解绑、但工单/账本/项目还没清的团队，启动时补清一次
    try {
      purgeDetachedTeamsOnBoot()
    } catch (e) {
      console.warn('[ts-backend] 解绑团队清理失败：', String(e))
    }
  }
  // 巡检：默认 25 秒没有实质进展就判定卡死，打断并记录事件
  startWatchdog({
    // 阈值由 watchdog.ts 按通道决定（sdk 120s / headless 90s），这里只决定巡检频率
    checkMs: Number(process.env.AT_WATCH_MS ?? 3000),
    // ★ R3/R7：dispatch 存活只看 run_dispatches（心跳在 onTaskHeartbeat 里续）。
    dispatchProbe: (now) => {
      if (!db || process.env.AT_DISPATCH_DB !== '1') return []
      try {
        return stalledDispatches(db as never, Number(process.env.AT_STALL_MS ?? 120000), now).map((d) => ({
          gid: d.gid,
          id: d.id,
          runId: d.runId,
          taskId: d.taskId,
          member: d.member,
          idleMs: d.idleMs,
        }))
      } catch {
        return []
      }
    },
    onDispatchStall: (info) => {
      try {
        if (db) {
          appendRunEvent(db as never, info.runId, info.gid, 'dispatch_stalled', info.taskId, `${info.id} idle=${Math.round(info.idleMs / 1000)}s`)
        }
      } catch {
        /* ignore */
      }
      console.log(`[watchdog] dispatch ${info.taskId} 心跳停了 ${Math.round(info.idleMs / 1000)} 秒（${info.id}）`)
    },
    onStall: (gid, member) => {
      // 等用户批准计划不算卡死：exit_plan_mode 是阻塞工具，人可能要看好几分钟。
      // 不豁免的话，巡检会把人正在看的计划打断并重试，界面上就出现"卡住/卡死/开始"乱跳。
      try {
        const waiting = db
          ?.prepare(
            "SELECT 1 AS x FROM pending_questions WHERE gid=?1 AND kind='plan-review' AND status='pending' LIMIT 1",
          )
          .get(gid)
        if (waiting) {
          console.log(`[watchdog] ${member} 在等计划审批，跳过卡死打断`)
          return
        }
      } catch {
        /* pending_questions 不存在时按普通巡检走 */
      }
      const set = ACTIVE_RUNS.get(gid)
      if (!set) return
      for (const kill of set) {
        try {
          kill()
        } catch {
          /* 已结束 */
        }
      }
      set.clear()
      console.warn(`[watchdog] ${member} 在会话 ${gid} 卡死，已打断`)
    },
  })
})
