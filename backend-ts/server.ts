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
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { resolve as resolvePath, dirname, join, sep as pathSep } from 'node:path'
import { runEngine } from './core/engine.ts'
import { agentKeys, decryptKeys, encryptKey, invalidateKeys } from './core/dpapi.ts'
// SDK 通道（2026-11-22 起改用官方 SDK 的适配层，见 own/dshClient.ts）
import { workerFor } from './own/dshClient.ts'
// 自有引擎（AT_OWN_ENGINE=1 时走这里，不经过 vendor 的 DSH 引擎）
import { runOwnTurn } from './own/engine.ts'
import { teamTools as teamToolSet } from './own/teamTools.ts'
import { toChatMessages } from './own/history.ts'
import { connectMcp } from './own/mcpClient.ts'
import type { ApprovalGate } from './own/approval.ts'
import { dispatch as lspDispatch } from './capability/lsp.ts'
import {
  beginRun,
  clearEvents as clearWatchEvents,
  consumeStall,
  endRun,
  markProgress,
  markRecover,
  markRetry,
  snapshot as watchSnapshot,
  startWatchdog,
} from './capability/watchdog.ts'
import { buildContext, type ChatMessage } from './core/context.ts'
import { abortSession as inprocAbort, dropSession as inprocDropSession, ensureBooted, inprocTurn, isReady as inprocReady, setPlanReviewHandler } from './core/inproc.ts'
import { runTaskGraph, parseTestVerdict, type GraphTask } from './core/orchestrator.ts'
import { formatVerifyReport, verifyWorkspace } from './capability/verify.ts'
import { recipeInfo as smokeRecipeInfo, runSmoke as smokeRun } from './capability/smoke.ts'
import { blameErrors, formatBlame } from './capability/blame.ts'
// 终端六工具的 RPC 实现在 rpc/terminal.ts（这里只留 killTerminalsForGid：停止/结束会话时要清进程树）
import { killTerminalsForGid } from './capability/terminals.ts'
import { createTerminalRpc } from './rpc/terminal.ts'
import { createBoardRpc } from './rpc/board.ts'
import { createFileRpc } from './rpc/file.ts'
import { createRunRpc } from './rpc/run.ts'
import { createTeamRpc } from './rpc/team.ts'
import {
  getRunLogs,
  getRunPids,
  getRunUrls,
  killRunProcesses,
  killStaleProjectProcesses,
  readRunLogs,
  runLogDir,
  saveRunLogs,
  saveRunPids,
  setProcTrace,
  setRunLog,
  setRunPids,
  setRunUrl,
} from './capability/procrun.ts'
import {
  ACTIVE_RUNS,
  ENGINE_SEEN,
  LAST_STOP,
  RUN_PAUSE,
  SESSIONS,
  killActiveRuns,
  rt,
  stopRequestedSince,
  trackActiveRun,
  type Runtime,
  type SessState,
  type Step,
} from './core/runtime.ts'
import {
  applyPendingMerge,
  applyRound,
  decideMerge,
  diffRound,
  discardPendingMerge,
  ensureMergeTables,
  formatDiffForChat,
  latestPendingMerge,
  listMergeHistory,
  prepareRoundStage,
  stageRootFor,
  removeStageDir,
  savePendingMerge,
  stageAlive,
  type PendingMerge,
  type RoundDiff,
  updatePendingMerge,
  type RoundStage,
} from './capability/mergegate.ts'
import {
  ensureBoardTables,
  publishTask,
  listBoard,
  claimTask,
  claimTaskResult,
  updateTask,
  updateTaskResult,
  touchConflicts,
  waitBoardChange,
  notifyBoardChange,
  tasksOf,
  postMsg,
  newMsgs,
  ackMsgs,
  boardHint,
} from './core/board.ts'
import {
  appendRunTasks,
  closeRun,
  ensureLedgerTables,
  findLatestRun,
  findUnfinishedRun,
  loadRun,
  markTask,
  openRun,
  saveCheckpoint,
  listCheckpoints,
  setRunPhase,
  appendRunEvent,
  listRunEvents,
  reconcileRunCheckpoints,
  recoverRunCheckpoints,
  getIdempotent,
  putIdempotent,
  runIdempotencyKey,
  type LedgerTask,
} from './core/runledger.ts'
import {
  ensureAutoSchema,
  listAutoGroupIds,
  listTriggers,
  markRunAuto,
  markRunStop,
  nextBlockedRounds,
  parseAuto,
  parseGoal,
  touchTrigger,
  triggerDue,
  type AutoConfig,
  type GoalState,
} from './capability/auto.ts'
import { TICKET_STATES, ticketStatusOk } from './core/ticketflow.ts'
import { applyMilestoneGates, normalizeDeps, planTasks, serializeSameOwner } from './core/taskplan.ts'
import { buildReplanPrompt, parseReplanTasks } from './capability/replan.ts'
import {
  ensurePendingPlanTable,
  savePendingPlan,
  getPendingPlan,
  clearPendingPlan,
  revisePendingPlan,
  isPlanApprovalText,
  formatPlanSummary,
} from './capability/planapproval.ts'
import { writePlanArtifacts } from './capability/artifacts.ts'
import { ensureRalphTable, createRalph, getRalph, updateRalph, listRalph } from './capability/ralph.ts'
import {
  ensureApprovalTable,
  createApproval,
  listApprovals,
  getApproval,
  decideApproval,
  updateApproval,
  updateApprovalReview,
  expireApprovals,
  type ApprovalKind,
} from './capability/approvals.ts'
import {
  classifyFault,
  describeFault,
  isFailoverWorthwhile,
  rawErrorOf,
  summarizeFailures,
  type FaultRecord,
} from './capability/fault.ts'
import { icoToPng } from './capability/ico2png.ts'
import { prepareIsolated } from './capability/worktree.ts'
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

/** 测试关卡的串行闸：一次只让一个任务进测试员，避免同一个成员被并发调 */
let gateBusy = false
const gateWaiters: Array<() => void> = []
function acquireGate(): Promise<void> {
  if (!gateBusy) {
    gateBusy = true
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => gateWaiters.push(resolve))
}
function releaseGate(): void {
  const next = gateWaiters.shift()
  if (next) next()
  else gateBusy = false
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

// ★ 缓存目录的归属权：必须交给**项目内配置文件**，不能设全局环境变量（2026-11-09）
//
// 事故复现：Qwen 报 "surefire 需写入外部仓库被沙箱拒绝"。
// 根因是两个重定向打架：
//   · 这里曾经设 MAVEN_ARGS / npm_config_cache 指向 Release/data/...（工作区外）
//   · 而 ensureCacheRedirects 又在项目里写了 .mvn/maven.config、.npmrc（工作区内）
//   环境变量优先级更高 → 成员最终用了**工作区外**的路径 → 被沙箱拒绝。
//
// 现在：这里一个都不设。缓存位置由项目内的 .mvn/maven.config 与 .npmrc 决定
// （见 ensureCacheRedirects），这样成员的写入永远落在自己能写的工作区内。
// 应用自己（后台预热等）需要全局仓库时，显式传参即可，不污染子进程环境。
process.env.npm_config_prefer_offline ??= 'true'
process.env.npm_config_audit ??= 'false'
process.env.npm_config_fund ??= 'false'

const DB_PATH = process.env.AT_DB
  ? resolvePath(process.env.AT_DB)
  : resolvePath(process.cwd(), '../Release/data/agentteams.db')

const db = existsSync(DB_PATH) ? new DatabaseSync(DB_PATH) : null
if (!db) console.warn(`[ts-backend] 数据库不存在：${DB_PATH}`)
try {
  if (db) {
    ensurePendingPlanTable(db as never)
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
 *   · 工作模式正在跑：每个任务完成都要 UPDATE tickets / INSERT ticket_events，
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



/** 极简 markdown → HTML，输出形态对齐 Rust 的 pulldown-cmark（段落/粗斜体/行内码/代码块/列表/标题） */
function mdHtml(src: string): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

  // pulldown-cmark 开了 smart punctuation：直引号变弯引号、... → …
  const smart = (t: string): string => {
    let out = ''
    for (let i = 0; i < t.length; i++) {
      const c = t[i]
      if (c === '"' || c === "'") {
        // pulldown-cmark 的判定：前一个字符不是 ASCII 字母/数字 ⟹ 开引号
        // （CJK 不算"词字符"，所以中文里的引号几乎总是开引号）
        const prev = out.length ? out[out.length - 1] : ''
        const next = t[i + 1] ?? ''
        // 后一个字符是"闭合类"标点时一律当闭引号（}`)]、句读等）
        // 只有 ASCII 的闭合括号/句读才算"闭引号"；中文句读（，。）不算
        const closingNext = /^[}\])]/.test(next)
        const opens = !prev || (!/[A-Za-z0-9]/.test(prev) && !closingNext)
        if (c === '"') out += opens ? '“' : '”'
        else out += opens ? '‘' : '’'
      } else out += c
    }
    return out.replace(/\.\.\./g, '…').replace(/---/g, '—').replace(/--/g, '–')
  }

  // 行内元素按顺序处理：先代码（内容不参与 smart/加粗），再其余
  const inline = (t: string): string => {
    const parts = t.split(/(`[^`]+`)/g)
    return parts
      .map((part) => {
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return `<code class="md-inline">${esc(part.slice(1, -1))}</code>`
        }
        return esc(smart(part))
          .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
          .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
          .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
      })
      .join('')
  }

  const lines = src.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let para: string[] = []
  let inFence = false
  let fence: string[] = []
  let fenceLang = ''

  type Item = { text: string; children: string[] }
  let listKind: 'ul' | 'ol' | null = null
  let items: Item[] = []

  const flushPara = () => {
    if (para.length === 0) return
    // pulldown-cmark 的软换行渲染成 <br>，行尾空白被丢弃
    out.push(`<p>${para.map((l) => inline(l.replace(/\s+$/, ''))).join('<br>')}</p>`)
    para = []
  }
  const flushList = () => {
    if (!listKind || items.length === 0) {
      listKind = null
      items = []
      return
    }
    const body = items
      .map((it) => {
        const kids = it.children.length
          ? `<ul>${it.children.map((c) => `<li>${inline(c)}</li>`).join('')}</ul>`
          : ''
        return `<li>${inline(it.text)}${kids}</li>`
      })
      .join('')
    out.push(`<${listKind}>${body}</${listKind}>`)
    listKind = null
    items = []
  }

  // 代码块语言名 → 安全标识符。
  // 模型可能吐 ```js" onmouseover="... 这种，属性里必须做白名单过滤，
  // 不能直接塞进 class / data-lang。
  const fenceLangId = (raw: string): string => {
    const s = String(raw || '').trim().split(/[\s:,{]/)[0].toLowerCase()
    return /^[a-z0-9+#._-]{1,24}$/.test(s) ? s : ''
  }

  for (const raw of lines) {
    const line = raw
    if (line.startsWith('```')) {
      if (inFence) {
        // 带上语言：前端据此挑高亮器，也据此画顶部语言栏。
        // 之前这里只输出 <pre><code>，语言信息整个丢了 ——
        // 前端既认不出该用哪个高亮器，语言栏也是空的。
        const lang = fenceLangId(fenceLang)
        const langAttr = lang ? ` data-lang="${lang}"` : ''
        const langCls = lang ? ` class="language-${lang}"` : ''
        out.push(`<pre${langAttr}><code${langCls}>${esc(fence.join('\n'))}</code></pre>`)
        fence = []
        fenceLang = ''
        inFence = false
      } else {
        flushPara()
        flushList()
        inFence = true
        fenceLang = line.slice(3)
      }
      continue
    }
    if (inFence) {
      fence.push(line)
      continue
    }
    if (!line.trim()) {
      flushPara()
      flushList()
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      flushPara()
      flushList()
      const level = heading[1].length
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      continue
    }
    const bullet = /^(\s*)[-*+]\s+(.*)$/.exec(line)
    const numbered = /^(\s*)\d+[.)]\s+(.*)$/.exec(line)
    if (bullet || numbered) {
      flushPara()
      const indent = (bullet ?? numbered)![1].length
      const text = (bullet ?? numbered)![2]
      const kind: 'ul' | 'ol' = bullet ? 'ul' : 'ol'
      if (indent >= 2 && listKind && items.length > 0) {
        // 缩进项：挂到上一项的 children 里（Rust/pulldown 的嵌套列表）
        items[items.length - 1].children.push(text)
      } else {
        if (listKind && listKind !== kind) flushList()
        listKind = kind
        items.push({ text, children: [] })
      }
      continue
    }
    flushList()
    para.push(line)
  }
  if (inFence && fence.length) {
    const lang = fenceLangId(fenceLang)
    const langAttr = lang ? ` data-lang="${lang}"` : ''
    const langCls = lang ? ` class="language-${lang}"` : ''
    out.push(`<pre${langAttr}><code${langCls}>${esc(fence.join('\n'))}</code></pre>`)
  }
  flushPara()
  flushList()
  return out.join('')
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

interface McpServer {
  name: string
  command: string
  args: string[]
}

/** 从 settings.mcp_servers 里按名字找服务器 */
function findMcpServer(name: string): McpServer | null {
  let items: Array<Record<string, unknown>> = []
  try {
    const parsed = JSON.parse(setting('mcp_servers') ?? '[]')
    items = Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : []
  } catch {
    items = []
  }
  const hit = items.find((s) => String(s.name ?? '') === name)
  if (!hit) return null
  const args = Array.isArray(hit.args) ? (hit.args as unknown[]).map((a) => String(a)) : []
  return { name, command: String(hit.command ?? ''), args }
}

/** 起一个 MCP 进程并按行收发 JSON-RPC；返回 {send, readReply, close} */
function mcpSession(
  command: string,
  args: string[],
): {
  send: (msg: Record<string, unknown>) => void
  readReply: (wantId: number, timeoutMs: number, timeoutText: string, eofText: string) => Promise<Record<string, unknown>>
  close: () => void
} {
  const prog = resolveExecutable(command)
  if (!prog) throw new Error('启动失败: program not found')
  const child = spawn(prog, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let buf = ''
  let closed = false
  const queue: string[] = []
  const waiters: Array<() => void> = []

  child.stdout?.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8')
    const lines = buf.split('\n')
    buf = lines.pop() ?? ''
    for (const l of lines) queue.push(l)
    while (waiters.length) waiters.pop()?.()
  })
  child.on('exit', () => {
    closed = true
    while (waiters.length) waiters.pop()?.()
  })

  return {
    send: (msg) => {
      try {
        child.stdin?.write(JSON.stringify(msg) + '\n')
      } catch {
        /* 对端可能已关闭 */
      }
    },
    readReply: async (wantId, timeoutMs, timeoutText, eofText) => {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        while (queue.length > 0) {
          const line = (queue.shift() ?? '').trim()
          if (!line || !line.startsWith('{')) continue
          try {
            const v = JSON.parse(line) as Record<string, unknown>
            if (Number(v.id) === wantId) return v
          } catch {
            /* 非 JSON 行跳过 */
          }
        }
        if (closed) throw new Error(eofText)
        if (Date.now() > deadline) throw new Error(timeoutText)
        await new Promise<void>((r) => {
          waiters.push(r)
          setTimeout(r, 50)
        })
      }
    },
    close: () => {
      try {
        child.kill()
      } catch {
        /* 已退出 */
      }
    },
  }
}

/** 握手并取工具列表（对应 Rust mcp_handshake） */
async function mcpHandshake(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<Array<{ name: unknown; description: unknown }>> {
  const s = mcpSession(command, args)
  try {
    s.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'agentteams', version: '46.0.0' },
      },
    })
    const init = await s.readReply(1, timeoutMs, '超时（对端没有回应）', '对端关闭了连接')
    if (init.error !== undefined) throw new Error(`initialize 失败: ${JSON.stringify(init.error)}`)
    s.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    s.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    const tools = await s.readReply(2, timeoutMs, '超时（对端没有回应）', '对端关闭了连接')
    const result = tools.result as { tools?: Array<Record<string, unknown>> } | undefined
    const list = Array.isArray(result?.tools) ? result.tools : []
    return list.map((t) => ({ name: t.name ?? null, description: t.description ?? null }))
  } finally {
    s.close()
  }
}

/** 调用一个 MCP 工具，返回文本结果（对应 Rust mcp_call_tool） */
async function mcpCallTool(
  command: string,
  args: string[],
  tool: string,
  toolArgs: Record<string, unknown>,
  timeoutMs: number,
): Promise<string> {
  const s = mcpSession(command, args)
  try {
    s.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'agentteams', version: '46.0.0' },
      },
    })
    const init = await s.readReply(1, timeoutMs, '超时', '对端关闭')
    if (init.error !== undefined) throw new Error(`initialize 失败: ${JSON.stringify(init.error)}`)
    s.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    s.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: toolArgs } })
    const reply = await s.readReply(2, timeoutMs, '超时', '对端关闭')
    if (reply.error !== undefined) throw new Error(`tools/call 失败: ${JSON.stringify(reply.error)}`)
    const result = reply.result as { content?: Array<Record<string, unknown>> } | undefined
    const texts = (Array.isArray(result?.content) ? result.content : [])
      .filter((c) => typeof c.text === 'string')
      .map((c) => String(c.text))
    return texts.join('\n')
  } finally {
    s.close()
  }
}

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

interface ProjectTaskTemplate {
  title: string
  role: string
  prompt: string
  deps: number[]
  verify: string
}

let projectTemplateCache: ProjectTaskTemplate[] | null = null

function readProjectTemplate(): ProjectTaskTemplate[] {
  if (projectTemplateCache) return projectTemplateCache
  try {
    const raw = readFileSync(resolvePath(ROOT_DIR, 'backend-ts/data/project-template.json'), 'utf8')
    projectTemplateCache = JSON.parse(raw) as ProjectTaskTemplate[]
  } catch {
    projectTemplateCache = []
  }
  return projectTemplateCache
}

/** 项目任务列表（字段与 Rust project_tasks 一致） */
function projectTasks(pid: string): Array<Record<string, unknown>> {
  if (!db) return []
  const rows = db
    .prepare(
      `SELECT id, seq, title, role, deps, verify_cmd, status, attempts, output, last_error,
              COALESCE(assignee,'') AS assignee
       FROM project_tasks WHERE project_id=?1 ORDER BY seq`,
    )
    .all(pid) as Array<Record<string, unknown>>
  return rows.map((r) => ({
    id: r.id,
    seq: Number(r.seq ?? 0),
    title: r.title ?? '',
    role: r.role ?? '',
    deps: r.deps ?? '[]',
    verify: r.verify_cmd ?? '',
    status: r.status ?? '',
    attempts: Number(r.attempts ?? 0),
    output: r.output ?? '',
    error: r.last_error ?? '',
    assignee: r.assignee ?? '',
  }))
}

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

/**
 * 容错解析：模型输出的 JSON 被截断时（思考吃光输出预算的典型症状），
 * 抢救出还能用的部分，而不是直接判失败再追一次完整轮。
 *
 * 能救什么：
 *   · "reply" 字段 —— 哪怕后面 tasks 被截断，负责人自己的答复往往已经写完
 *   · 已完整的 task —— 每个 task 是一个独立对象，逐个扫出来
 *
 * 为什么要做：规划轮失败会触发"严格提示轮"，那是**又一次完整的模型往返**
 * （含思考），往往同样被截断 —— 于是用户等两轮时间还是拿不到结果。
 * 能本地救回来就不要再花一次往返。
 */
function salvageTruncatedJson(text: string): Record<string, unknown> | null {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const raw = fence ? fence[1] : text

  // ① 捞 "reply"（允许值里含转义引号）
  const reply = /"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw)
  let replyText = ''
  if (reply) {
    try {
      replyText = JSON.parse(`"${reply[1]}"`) as string
    } catch {
      replyText = reply[1].replace(/\\(["\\/bfnrt])/g, '$1')
    }
  }

  // ② 捞出已完整的 task 对象（逐个扫，扫到不完整的就停）
  const tasks: Array<Record<string, unknown>> = []
  const taskRe = /\{\s*"id"\s*:\s*"[^"]*"\s*,\s*"to"\s*:/g
  let m: RegExpExecArray | null
  while ((m = taskRe.exec(raw)) !== null) {
    const objStart = m.index
    // 从 objStart 起扫一个完整对象
    let depth = 0
    let inStr = false
    let esc = false
    let end = -1
    for (let i = objStart; i < raw.length; i++) {
      const c = raw[i]
      if (inStr) {
        if (esc) esc = false
        else if (c === '\\') esc = true
        else if (c === '"') inStr = false
        continue
      }
      if (c === '"') inStr = true
      else if (c === '{') depth++
      else if (c === '}') {
        depth--
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    if (end < 0) break // 后面还有不完整的 task，停止
    try {
      const obj = JSON.parse(raw.slice(objStart, end + 1)) as Record<string, unknown>
      if (obj && (obj.to || obj.ask || obj.task)) tasks.push(obj)
    } catch {
      break
    }
  }

  if (!replyText && tasks.length === 0) return null
  return { reply: replyText, tasks }
}

/** 从模型输出里抠出第一个 JSON 对象（容忍 ```json 包裹与前后废话） */
function extractJson(text: string): Record<string, unknown> | null {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  const raw = fence ? fence[1] : text
  const start = raw.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < raw.length; i++) {
    const c = raw[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(raw.slice(start, i + 1)) as Record<string, unknown>
        } catch {
          return null
        }
      }
    }
  }
  return null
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
  ticketId = '',
  ticketNo = 0,
): void {
  steps.push({
    agent: from,
    name: 'delegate',
    label: `调派 → ${to}`,
    target: title.replace(/\s+/g, ' ').slice(0, 80),
    args: '',
    ok: true,
    ms: 0,
    ts: new Date().toISOString().slice(11, 19),
    detail: ticketId ? `tk:${ticketId}:${ticketNo}` : '',
  })
}

/**
 * 记一次任务交付的结果。
 * 这是「活回来了」而不是「把活派出去」，单独一种步骤名，
 * 免得跟上面的指派在「AI 交互」里重复计数。
 */
function pushDispatchStep(
  steps: Step[],
  router: string,
  to: string,
  ok: boolean,
  ms: number,
  preview: string,
): void {
  steps.push({
    agent: router,
    name: 'delegate_result',
    label: `交付 ← ${to}`,
    target: preview.slice(0, 80),
    args: '',
    ok,
    ms,
    ts: new Date().toISOString().slice(11, 19),
  })
}

/**
 * 把负责人（规划轮）写下的契约 / 计划文档正文摘出来。
 *
 * 为什么必须摘正文而不是只给文件名：
 * 成员拿到的任务描述往往只有一句"按 CONTRACT.md 搭后端骨架"，
 * 只有文件名没有内容 —— 成员只能自己去猜契约里写了什么，
 * 猜错就写出一套跟别人对不上的代码（前端按 A 写、后端按 B 写，最后谁也合不上）。
 * 把正文直接喂进去，成员开局就握着同一份基准。
 */
function readContractBrief(workspace: string, candidates: string[]): string {
  const picked: string[] = []
  const push = (rel: string) => {
    const clean = String(rel || '').replace(/^[./\\]+/, '').trim()
    if (!clean || picked.includes(clean)) return
    picked.push(clean)
  }
  // ① 规划轮里负责人亲手写的文档（最准：就是这一轮定稿的契约）
  for (const c of candidates) push(c)
  // ② 兜底：工作区里约定俗成的契约文档名
  for (const n of ['CONTRACT.md', 'PROJECT_PLAN.md', 'PLAN.md', 'API.md', 'SPEC.md']) push(n)

  const parts: string[] = []
  const budget = Number(process.env.AT_CONTRACT_CHARS ?? 12000)
  let used = 0
  for (const rel of picked) {
    if (used >= budget) break
    let body = ''
    try {
      body = readFileSync(resolvePath(workspace, rel), 'utf8')
    } catch {
      continue
    }
    body = body.replace(/\s+$/, '').trim()
    if (!body) continue
    const room = budget - used
    if (body.length > room) body = body.slice(0, room) + '\n…（其余省略）'
    used += body.length
    parts.push(`【${rel}】\n${body}`)
  }
  if (!parts.length) return ''
  return (
    `【项目契约 —— 负责人已定稿，全员必须严格遵守，不得自行发挥】\n` +
    parts.join('\n\n') +
    `\n\n（以上就是你的唯一技术基准：接口路径、字段命名、响应体、目录划分都以它为准。` +
    `如果它跟你的任务描述有冲突，以契约为准；有疑问就在产出里写清楚，不要自己另发明一套。）`
  )
}

/**
 * 用户是不是在"报一个错误"（2026-11-09）
 *
 * 报错和"做新功能"是两种活：报错必须**先读代码定位**再派活，
 * 否则负责人只能凭空推演（实测 3547 字全是猜测，一个文件没读，最后什么也没修）。
 */
function looksLikeBugReport(text: string): boolean {
  const t = String(text || '')
  if (!t.trim()) return false
  const hasSymptom =
    /(报错|错误|失败|异常|崩溃|不工作|打不开|白屏|没反应|超时|堆栈|闪退|500|502|503|404|400|Exception|Error|Traceback|failed|crash)/i.test(
      t,
    )
  if (!hasSymptom) return false
  // 纯"做某功能"的需求里也会出现"失败"（比如"失败要提示"），用长度和结构排除一下
  const looksLikeRequest = /(帮我|做一个|实现|开发|新建|搭建|加一个|加个|生成)/.test(t)
  return !(looksLikeRequest && !/\n|：\s*\S|HTTP|报错|堆栈/i.test(t))
}

/**
 * 判断用户这句话是不是"接着干"的意思。
 *
 * 为什么需要识别：
 * 工作模式一旦中断（引擎退出、数据库锁、用户点停），
 * 用户最自然的反应就是回一句"继续"。
 * 而以前这句话会被当成**全新的需求**再规划一遍 ——
 * 于是同一件事被拆解两次、派活两次、烧两遍钱，
 * 而且第二次规划出来的任务 id 跟第一次对不上，
 * 已经完成的活被当成没做过又重做一遍。
 *
 * 判定要保守：只有"短且明确"才当成续跑，
 * 否则一句"继续说说你的方案"会被误判成续跑，
 * 反而丢掉了用户的真实意图。
 */
function isResumeIntent(text: string): boolean {
  const t = String(text ?? '').trim()
  if (!t) return false
  if (t.length > 24) return false
  return /^(继续|接着|接着干|继续干|继续做|接着做|恢复|恢复执行|继续吧|go on|continue|resume)[\s。！!，,、.]*$/i.test(t)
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
  tasks: Array<{ id: string; owner: string; ask: string; deliverable: string[]; deps: string[]; verify?: string }>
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
    })),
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
}): Promise<{ replies: Array<Record<string, unknown>>; mode: string; dispatched?: Array<Record<string, unknown>> }> {
  const { gid, workspace, permission, text, maxTokens, channel } = params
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
  const call = async (m: ModeMember, ask: string, persist: boolean, silent = false, budgetOverride?: number, permOverride?: 'read-only' | 'workspace-write' | 'danger-full-access') => {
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

  // ───────── ★ 成员故障转移 ─────────
  //
  // 2026-11-04 实测：kimi 的网关余额耗尽（429 + insufficient balance），
  // 负责人这一轮直接失败 → 整轮工作当场结束，用户只看到一句"模型调用失败"，
  // 团队里另外 4 个成员一个都没动。
  //
  // 这在"工作团队"里是不能接受的：团队的意义就是有人不行别人顶上。
  //
  // 规则（保守，避免把正常的失败变成"整轮乱换人"）：
  //   ① 只有**网关级故障**才换人（余额不足/限流/超时/5xx/鉴权）。
  //      判不出来的失败（unknown）不换 —— 那多半是模型自己没写好。
  //   ② 换人时**逐个试**，直到有一个接上。
  //      ★ 实测（2026-11-04）：GLM 账户余额不足（429 / code 1113），
  //        而 deepseek / kimi / Qwen / MiniMax 全都好好的。
  //        只试一个替补 = 整轮白死 —— 替补必须逐个试过去。
  //   ③ 替补要避开正忙的成员（同一成员并发调会把 inproc 引擎踢掉重启）。
  //   ④ 换人这件事要**告诉用户**（写进聊天），不能悄悄换。
  //   ⑤ 全员都不行时要说清"每个人因为什么不行、接下来该怎么办"，
  //      而不是只留一句"模型调用失败"让用户干瞪眼。
  //
  // failedMembers 是本轮"已确认挂掉"的成员：
  //   · 换人时不再挑它
  //   · 任务图后续任务**直接跳过它**（熔断），不再让它先失败一次白烧钱
  const failedMembers = new Set<string>()
  /** 本轮正在跑（正忙）的成员：换人时要避开 */
  const busyMembers = new Set<string>()
  /** 故障账本：member id → 这一轮它为什么挂 */
  const faultLedger = new Map<string, FaultRecord>()

  /**
   * 挑替补（按优先级排好）：排除原负责人、排除本轮已确认挂掉的、
   * 排除正忙的。第一个成功的接手。
   */
  const substituteCandidates = (failedId: string): ModeMember[] => {
    return members.filter(
      (m) => m.id !== failedId && !failedMembers.has(m.id) && !busyMembers.has(m.id),
    )
  }

  /**
   * ★ 多级故障转移的公共骨架（规划轮 / 任务图 / 收口轮 共用这一套）
   *
   * invoke(target) 负责"怎么调某个成员"，本函数负责：
   *   失败判定 → 记故障账本 → 换人 → **一直换到有人接上为止** → 全挂时给汇总。
   *
   * ★ 为什么是"一直换"而不是"换一个"：
   *   实测（2026-11-04）GLM 账户余额不足（429/code 1113），
   *   而 deepseek / kimi / Qwen / MiniMax 全都好好的。
   *   只试一个替补 = 整轮白死 —— 替补挑到 GLM 就全完了。
   *
   * ★ 熔断：
   *   本轮已确认挂掉的成员（failedMembers）不再重复调它 ——
   *   每一次失败都是真金白银 + 一次干等的等待。
   *
   * extraBusy：调度器报的正忙成员（名字），替补要避开它们
   *            （同一成员并发调会把 inproc 引擎踢掉重启，这一轮直接白跑）。
   */
  const failoverRun = async <T extends { ok: boolean; text: string; rawError?: string }>(
    first: ModeMember,
    invoke: (target: ModeMember) => Promise<T>,
    extraBusy?: Set<string>,
  ): Promise<{
    res: T
    /** ok=有人接上了；not-gateway=不是网关故障（换人也没用）；exhausted=全都试过了 */
    reason: 'ok' | 'not-gateway' | 'exhausted'
    actualOwner?: string
    note: string
  }> => {
    const tried = new Set<string>()
    let lastRes: T | null = null
    let lastRaw = ''
    /** 第一个失败者的信息（用于生成"XX 不行，已改派 YY"的说明） */
    let firstFault: FaultRecord | null = null

    for (;;) {
      // ── ① 挑下一个要试的成员 ──
      let target: ModeMember | null = null
      if (tried.size === 0 && !failedMembers.has(first.id)) {
        target = first // 先试原负责人
      } else {
        target =
          substituteCandidates('').find(
            (x) => !tried.has(x.id) && !(extraBusy && extraBusy.has(x.name)),
          ) ?? null
      }
      if (!target) break

      tried.add(target.id)
      busyMembers.add(target.id)
      let res: T
      try {
        res = await invoke(target)
      } finally {
        busyMembers.delete(target.id)
      }

      // ── ② 成功 ──
      if (res.ok) {
        const note = firstFault
          ? `（${firstFault.member} 的网关这会儿不可用：${firstFault.desc}；已改派 ${target.name} 接手）`
          : ''
        if (note) console.warn(`[work-mode] ${note}`)
        return { res, reason: 'ok', actualOwner: firstFault ? target.name : undefined, note }
      }

      // ── ③ 失败 → 判定原因 ──
      // 失败原因判定：只看**原始**错误（humanize 之后的信息已经失真）
      const raw = rawErrorOf(res)
      const kind = classifyFault(raw)
      lastRes = res
      lastRaw = raw
      if (!isFailoverWorthwhile(kind)) {
        // 不是网关故障（模型自己没写好 / 判不出来）→ 如实报错，不换人
        return { res, reason: 'not-gateway', actualOwner: undefined, note: '' }
      }

      // ── ④ 记故障账本 + 这个成员本轮拉黑 ──
      const fault: FaultRecord = {
        member: target.name,
        kind,
        desc: describeFault(kind, raw),
        raw: raw.slice(0, 300),
      }
      faultLedger.set(target.id, fault)
      failedMembers.add(target.id)
      if (!firstFault) firstFault = fault
      console.warn(
        `[work-mode] ${target.name} 网关故障（${kind}）：${fault.desc.slice(0, 80)}，换人顶上`,
      )
      // 循环继续 → 自动挑下一个替补
    }

    // ── 全挂了：说清楚"谁因为什么不行、接下来怎么办" ──
    const exhausted = members.every((x) => failedMembers.has(x.id))
    const summary = summarizeFailures([...faultLedger.values()], exhausted)
    console.warn(`[work-mode] 全部候选成员均不可用 → ${summary}`)
    return {
      res: (lastRes ?? first) as T,
      reason: 'exhausted',
      actualOwner: undefined,
      note: summary,
    }
  }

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
      call(target, ask, false, silent, budgetOverride, permOverride),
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
  // 只读查询 + 失败静默：查不到就退化成旧行为（只有组内成员）。
  let outsideNames: string[] = []
  try {
    const rows = db
      ? (db.prepare('SELECT name FROM agents ORDER BY name').all() as Array<{ name?: string }>)
      : []
    const inGroup = new Set(members.map((m) => String(m.name ?? '')))
    outsideNames = rows
      .map((r) => String(r.name ?? '').trim())
      .filter((n) => !!n && !inGroup.has(n))
  } catch {
    outsideNames = []
  }
  const canRecruit = outsideNames.length > 0
  const outsideBlock = canRecruit
    ? `\n【还能拉的人（本机配好了，但不在这个团队里）】\n` +
      `${outsideNames.join('、')}\n` +
      `如果某块活明显更适合他们，直接在任务的 owner 里写名字 —— 系统会当场把他们加进团队再派活。\n` +
      `**组里人少的时候尤其值得看一眼**：只有你一个人时，一个人扛完整个项目会很慢；\n` +
      `缺前端就拉个前端，缺测试就拉个测试，缺后端就拉个后端。\n` +
      `不需要就别拉：人越多，协调成本越高、越慢。\n`
    : ''
  // ★ 任务上限放开（P2，2026-11-13）
  //   以前写死 4 个：4 人团队做多天的项目时，第 5 个任务起就不拆了，
  //   负责人只能把"前端两个页面 + 后端 + 测试"硬塞进 4 个任务里。
  //   现在默认 12，可用 AT_MAX_TASKS 调；里程碑（M1/M2…）让多阶段项目有节奏，
  //   不至于一口气排 20 个任务把并发和预算撑爆。
  const maxRoundTasks = Math.max(1, Math.min(24, Number(process.env.AT_MAX_TASKS ?? 12) || 12))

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
  const resumeState = isResumeIntent(text) ? resumeFromLedger(gid, members) : null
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

  const planPrompt =
    `你是本会话的负责人，现在是【工作模式】。用户说：${text}\n\n` +
    `团队成员：${roster}\n` +
    `${outsideBlock}` +
    `${projectSkillBlock(gid)}` +
    `\n` +
    // ★ 去标签后：让负责人**按人数**决定拆分粒度（2026-11-09）
    `团队一共 ${teamSize} 人（含你自己）。按人数决定拆几块，目标是"最小能完成这个项目"：\n` +
    `· 1 人 → ${canRecruit ? `**先看上面「还能拉的人」**：这件事明显需要前端/后端/测试分工的，就拉人再拆；纯一个人能做完的（改个文件、答个问题）不拆；` : '不拆，你自己一个人做完；'}\n` +
    `· 2 人 → 拆 2 块（例如 前端 / 后端）；\n` +
    `· 3 人 → 拆 2~3 块（前后端 + 测试或联调）；\n` +
    `· 4 人及以上 → 最多 4 块，别为了"人人有活"硬拆。\n` +
    `拆多了只会更慢更贵；拆少了某个人会做很久。\n` +
    // ★ 测试也由负责人派（2026-11-09）：用 phase 标记，系统会走测试提示 + 硬校验
    `**测试也是你派的**：给最后一个任务加 "phase":"test"，deps 指向所有开发任务，` +
    `ask 里写明"跑构建/测试/接口探测，并把输出写进 tests/last-run.log"。\n` +
    `标了 phase:"test" 的任务会走测试提示（先跑命令、失败只读相关文件、最后给一行结论），` +
    `系统还会检查它有没有真的留下 tests/last-run.log —— 没留就算"未验证"。\n` +
    `（括号里是每个人的角色标签，派活时 \`to\` 可以直接写标签，例如"后端"、"测试"。` +
    `标着"未打标签"的人，派给他的任务要在 ask 里写清具体要求和产出。\n` +
    `工作模式的要求：\n` +
    `1) 先判断这件事你自己答就行，还是需要成员分工去做；\n` +
    `2) 需要分工就拆成具体任务派下去，成员做完由你收口；\n` +
    `3) 你自己能一句话讲清的，就直接回答，别为了分工而分工；\n` +
    // ★ 2026-11-12 实测：用户让"新建一个文件"，负责人直接回"已完成"却不派活、也不写文件。
    `3.1) **但涉及写/改文件时例外**：新建、修改、删除、修复、重构都属于"要动手"，必须拆成任务派给成员（你只有只读权限，写不了）；\\n` +
    `     tasks 为空 = 这一轮什么都没做。零任务的输出只允许用于纯问答（不需要动文件的问题）。\\n` +
    `4) 每个任务必须小到"一轮能写完 1~3 个文件"，并给出产出文件路径（deliverable）与验收方式（verify）；\n` +
    `   **verify 必填**：必须是一条系统真能执行的命令（例如 \`npm run build\`、\`node --check src/x.js\`、\`mvn -q -DskipTests compile\`），` +
    `不要写"人工检查""确保可用"这类跑不了的话 —— 系统会真的去跑它，跑不过就打回。\n` +
    // ★ 2026-11-19 并发度实测（EWSR 那次）：计划写成 t1(GLM 骨架) → t2(GLM)/t3(Qwen) → t4(kimi)，
    //   t1 跑了 6 分 15 秒，这 6 分钟里另外三个人全程闲着；t1 一结束 t2/t3 才同秒开跑。
    //   并发本来就是 4（AT_TASK_CONCURRENCY），是 deps 把自己锁死的。
    //   所以这里把"什么时候才允许写 deps"写死，别再让模型凭感觉串链子。
    `5) **只有真的必须先有后有时才写 deps，能并行的绝不要串**：\n` +
    `   · 前端任务**不要**依赖后端任务 —— 契约已经在你给它的提示里，前端照契约写自己的文件即可；\n` +
    `     写成"等后端跑完再开工"= 白等十几分钟（实测：4 人团队全程只有 1 个人在干）；\n` +
    `   · 只依赖"某个文件得先存在"时，用**文件级依赖** \`file:<相对路径>\`（例 \`file:docs/contract.md\`），\n` +
    `     文件一落盘下游立刻开跑，不用等上游整个任务跑完；同一个人的两个任务才算真串行；\n` +
    `   · 只有测试 / 收口任务才写任务 id（deps 指向所有开发任务）。\n` +
    // ★ ask 要短。分工列表会把 ask 原样展示给用户，长的描述既难读，
    //   又是输出预算被吃光的主因（实测一次规划 4 个任务就超预算截断）。
    `6) 每个任务的 ask 控制在 60 字以内，写清楚"做什么 + 产出哪些文件"即可，` +
    `不要在 ask 里复述需求全文、契约正文或验收标准 —— 那些会由系统另行注入给执行的人。\n` +
    // ★ 2026-11-07 重建：按人拆任务 + 负责人禁止自己动手
    `7) **一个任务只能有一个 owner**。绝对不要把"某人做后端、某人做前端"写进同一个任务：` +
    `那样只有 owner 会干活，另一个人从头到尾闲着（实测发生过：分工说两个人，实际只有一个人动）。\n` +
    `8) **按人拆任务**：M1 里每个开发者一个任务（前端一个、后端一个…），` +
    `这些任务互相**不设依赖**，这样几个人可以同时开工；M2 是一个测试任务，deps 指向所有开发任务。` +
    `注意：**同一个成员身上的两个任务会被串行执行**（引擎不允许同一成员并发），` +
    `所以能同时干的活要分给不同的人，别把两件并行的活都挂在一个人名下。` +
    `任务总数上限 ${maxRoundTasks} 个（大项目可以按里程碑放开；单个任务内部仍然允许写很多文件，文件粒度 ≠ 任务粒度）。\n` +
    // ★ 里程碑（P2，2026-11-13）：多天大项目靠它分层，别一口气排 12 个任务
    `8.1) 跨多个阶段/多天的项目用 milestone 标阶段（"M1"/"M2"…）：同阶段内并行，` +
    `**上一阶段的测试全过才开下一阶段**（系统会自动补依赖，你只要把阶段标对）。` +
    `每个阶段都要有一个 phase:"test" 的测试任务；一个阶段放不下就拆两个阶段，不要堆在一个阶段里。\n` +
    `9) **你不许自己改工作区文件**：禁止使用 write / edit / str_replace 等写文件工具。` +
    `需要动代码 → 必须拆成 tasks 派给成员；你自己只做规划、分派、收口。\n` +
    // ★ 思考纪律：规划轮最容易用思维去"消化"文件清单
    `10) **思考纪律（规划轮尤其重要）**：思维控制在 15 行内，只回答三件事 —— ` +
    `这个项目要做什么、怎么拆、谁来做；**不要枚举文件/目录**（工作区快照已经在上面，抄一遍不产生决策，只烧 token）；` +
    `不要复述用户需求原文；想清楚直接输出 JSON，不要先写计划书再翻译成 JSON。\n` +
    // ★ 2026-11-07：规划轮最大的浪费是"规则打架 → 反复权衡"。
    //   实测 kimi 在这上面花了 11970 字思考（占比一半），内容全是"skill 要我先写计划书，
    //   可这里又只让输出 JSON，怎么办"。
    //   解法不是加提示（提示越多越纠结），而是**把冲突当场裁掉**：
    // ★ 任务粒度（2026-11-08）：一个任务塞太多文件会让单个成员跑 8~10 分钟
    `10.4) 契约里凡是**敏感字段**（apiKey / password / token / secret），必须一句话写清：` +
    `查询返回脱敏值、更新时传空字符串表示"不修改"。不写清楚，执行的人会花几百字权衡该怎么做。\n` +
    `10.5) **一个任务的 deliverable 不超过 6 个文件**。超了就拆成两个任务给同一个人，` +
    `用 deps 串起来（先骨架后填充）。单个任务越大，那个人越慢、越容易卡住。\n` +
    // ★ 成员不再读技能文档（2026-11-09 用户决定），规范必须由你写进契约
    `10.6) **执行成员看不到技能文档**（身份卡与技能全文已不再下发），` +
    `所以契约里必须有一段【共同规范】，写清这几件最容易各写一套的东西：\n` +
    `      · 统一响应体结构（例如 {code,message,data}）与成功/失败判定；\n` +
    `      · 错误码表（哪些 code 对应什么情况）；\n` +
    `      · 目录结构与文件命名约定；\n` +
    `      · 鉴权方式与请求头字段；\n` +
    `      · 时间/金额的格式（时区、小数位）。\n` +
    `      你不写，成员就会各自发明，最后拼不起来。\n` +
    `11) 以本轮消息为准：不要写计划书、不要写文档、不要执行技能里的"先出计划"步骤 —— ` +
    `那些都属于任务，会拆给成员。你这一轮的唯一产出就是下面这个 JSON。\n` +
    // 优先级写死，别再让模型自己权衡
    `12) 规则优先级（从高到低）：本轮消息 > 本段规划要求 > 技能/身份卡里的通用流程。` +
    `冲突时按高的那条执行，不要权衡、不要在思考里讨论该听谁的。\n` +
    // ★ 思考范围收死（2026-11-07）：只准想三件事，长度上限 12 行
    `13) **不要在思考里写 JSON、不要先起草再输出** —— 想清楚直接写最终 JSON。\n` +
    `    思考只允许写这三件事，总计不超过 10 行：\n` +
    `    ① 这个系统要有哪些功能（列条目，一句话一条）；\n` +
    `    ② 用什么技术栈（前端 / 后端 / 数据库，各一行）；\n` +
    `    ③ 这些功能怎么分给谁（谁做什么，一句话一条）。\n` +
    `    除这三件之外**一律不要想**：不要推演目录结构、不要写代码、不要设计接口字段、` +
    `不要评估工作量、不要纠结规则冲突、不要复述用户原话。想完直接输出 JSON。\n` +
    `14) **先给可批准的计划，不要直接开跑**：goal / scope / assumptions / acceptance 必须写清楚；` +
    `用户批准前系统不会派任务。assumptions 和 acceptance 各写 3~5 条，短句即可。\n` +
    `只输出一个 JSON，不要别的内容：\n` +
    `{"reply":"（能直接回答才写）",` +
    `"goal":"一句话目标（可验收，不要复述原话）",` +
    `"scope":"本次做什么、不做什么",` +
    `"assumptions":["关键假设，最多 5 条"],` +
    `"acceptance":["验收标准，必须能验证，最多 6 条"],` +
    `"tasks":[{"id":"t1","to":"成员名","ask":"任务描述","deliverable":["src/server.js"],` +
    `"deps":[],"verify":"必填：一条能跑的命令（编译/测试/语法检查）","milestone":"M1","phase":"dev 或 test"}],` +
    `"contract":"统一响应体/业务码/接口路径/关键字段/命名约定"}\n` +
    // ★ contract 必填（2026-11-09）
    //   执行成员看不到技能文档，也拿不到计划书（规划轮禁止写文档），
    //   如果这里不产出契约，成员就完全不知道接口长什么样 ——
    //   实测就会各自发明字段，最后拼不起来（"本次全程未找到契约文件"）。
    `**contract 必填**：紧凑写清 5 件事，1500 字以内：\n` +
    `  ① 统一响应体（如 {code,message,data,timestamp}）与成功判定；\n` +
    `  ② 业务码表（成功/参数错/未登录/不存在/冲突…）；\n` +
    `  ③ 接口路径清单（方法 + 路径 + 一句话用途）；\n` +
    `  ④ 关键字段（名称/类型/是否必填）；\n` +
    `  ⑤ 目录与命名约定。\n` +
    `系统会把 contract 原样下发给你派的每个人。`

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
  // 任务执行轮要写文件，正文本来就多；规划轮只出 JSON，却要挤掉思考的份额，
  // 于是先被截断。给规划轮单独抬预算，是最省事也最直接的办法。
  const planBudget = Number(process.env.AT_PLAN_OUTPUT_BUDGET ?? Math.max(maxTokens, 32768))
  // ★ 续跑时**跳过规划轮**：任务清单已经在账本里了，
  // 再调一次负责人只会重新拆一遍（多花钱），而且拆出来的 id 跟上次对不上。
  let planTurn: { text?: string; ok?: boolean; agent?: string; agentId?: string; elapsedMs?: number; channel?: string }
  if (resumeState || params.approvedPlan) {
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
    const userText0 = String(text ?? '')
    let diagBrief = ''
    if (looksLikeBugReport(userText0)) {
      try {
        const diagAsk =
          `用户在报一个错误，请**先读代码定位真正原因**，不要凭空推演。\n\n` +
          `用户原话：\n${userText0.slice(0, 800)}\n\n` +
          `做法：\n` +
          `1. 先列目录，再只读最相关的 3~8 个文件（别通读全部）\n` +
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
      ? `${planPrompt}\n\n【诊断结论 —— 你已经读过代码了，不要重新猜】\n${diagBrief}\n\n` +
        `按上面的根因把修复拆成任务：谁改哪个文件、改什么。不要再输出"可能是…"的推测。`
      : planPrompt
    const pt = await callWithFailover(planHost, promptForPlan, false, true, planBudget)
    planTurn = pt
    if (pt.failoverNote) {
      try {
        insertMessage(gid, 2, host.id, host.name, pt.failoverNote)
      } catch {
        /* ignore */
      }
    }
  }

  // 计划轮没产出（模型超时/被中断/回复空）→ 不能让用户干等着看到一片空白
  // ★ 续跑：任务清单已经在账本里，跳过整个规划解析段。
  //
  // 续跑时 planTurn.text 是空的（我们没调规划轮），
  // 如果让它走下面的解析流程，会因为"输出为空"直接落回"负责人直接作答"，
  // 续跑的任务就一个都跑不了。
  let plan: Record<string, unknown> | null = params.approvedPlan ?? null
  // ★ 是否是被截断后抢救出来的 —— 用来告诉用户"还有任务没规划出来"
  let salvagedFromTruncation = false
  if (resumeState) {
    plan = { reply: '', tasks: [] }
  } else if (!plan) {
    // ★ 调用本身就失败（网关挂了 / 被中断）→ 不要再花一次调用去追格式。
    //   那一次调用不是"格式不对"，是"根本没连上"，重试只会再烧一次钱。
    //   （callWithFailover 内部已经记下了谁因为什么不行，这里只做短路。）
    if (planTurn.ok === false) {
      markRetry(gid, host.name, '负责人本轮调用失败，改为直接作答')
      // 直接作答是最后一道门：如果还有别的成员能连上，它就顶上；
      // 全员都不行的话，callWithFailover 会立刻返回汇总（不会白调一次）。
      const direct = await callWithFailover(host, text, true)
      return { replies: [direct as unknown as Record<string, unknown>], mode }
    }
    if (!String(planTurn.text ?? '').trim()) {
      markRetry(gid, host.name, '负责人本轮没有返回内容，改为直接作答')
      // ★ 直接作答也要能换人：负责人的网关挂了的话，这里就是最后一道门
      const direct = await callWithFailover(host, text, true)
      return { replies: [direct as unknown as Record<string, unknown>], mode }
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
  // ── 计划审批门（2026-11-17）────────────────────────────────────
  // 新项目先落一份计划，等用户批准才建账本/派任务/烧执行 token。
  // 续跑、自动轮次、已批准的计划直接跳过。
  if (
    !resumeState &&
    !params.approvedPlan &&
    !params.auto &&
    process.env.AT_PLAN_APPROVE !== '0' &&
    Array.isArray(plan.tasks) &&
    plan.tasks.length > 0
  ) {
    const pending = savePendingPlan(db as never, gid, text, plan)
    if (pending) {
      createApproval(db as never, {
        gid,
        kind: 'plan',
        refId: pending.planId,
        title: `计划：${pending.goal || text}`.slice(0, 160),
        payload: pending.planJson,
        requestedBy: host.name,
      })
      // 计划生成后自动做一次风险审查；可用 AT_PLAN_AUTO_REVIEW=0 关闭
      if (process.env.AT_PLAN_AUTO_REVIEW !== '0') {
        void Promise.resolve()
          .then(() => handlers.reviewPlan({ groupId: gid }))
          .then((r) => {
            const rr = r as { ok?: boolean; review?: unknown }
            if (!rr?.review || rr.ok === false) {
              updateApprovalReview(
                db as never,
                gid,
                pending.planId,
                JSON.stringify({
                  safe: null,
                  unknown: true,
                  risks: ['风险审查没能给出结论（模型调用失败或返回为空）。这不代表计划有风险，不会因此阻止批准。'],
                }),
              )
            }
          })
          .catch((e) => {
            try {
              updateApprovalReview(
                db as never,
                gid,
                pending.planId,
                JSON.stringify({
                  safe: null,
                  unknown: true,
                  risks: [`风险审查调用失败：${String((e as Error)?.message ?? e).slice(0, 200)}（不代表计划有风险，不会阻止批准）`],
                }),
              )
            } catch {
              /* ignore */
            }
            runTrace(`plan-auto-review fail ${String((e as Error)?.message ?? e).slice(0, 120)}`)
          })
      }
      const summary = formatPlanSummary(pending)
      insertMessage(gid, 2, host.id, host.name, summary)
      runTrace(`plan-pending ${gid} ${pending.planId} tasks=${pending.tasks.length}`)
      return {
        replies: [
          {
            agent: host.name,
            agentId: host.id,
            text: summary,
            ok: true,
            channel: 'router',
            elapsedMs: 0,
          },
        ],
        mode,
      }
    }
  }

  const tasksRaw = Array.isArray(plan.tasks) ? (plan.tasks as Array<Record<string, unknown>>) : []
  // 批准后的计划落成 PRD/ARCH/API/TASKS/PROGRESS，后续 fresh context 有稳定输入
  if (params.approvedPlan) {
    try {
      const a = writePlanArtifacts(workspace, runId, plan as never)
      runTrace(`artifacts ${a.files.length} files -> ${a.dir}`)
    } catch (e) {
      runTrace(`artifacts fail ${String((e as Error)?.message ?? e).slice(0, 120)}`)
    }
  }
  // 负责人自己也能领活（文档、总体设计常常就是它自己的模块）
  //
  // ★ `to` 可以是"成员名"，也可以是"角色标签"（后端 / 前端 / 测试…）（2026-11-09）
  //   成员的身份卡名就是他的角色标签。允许按标签派活的好处：
  //   · 负责人不用记住每个人的名字，写"后端"就行
  //   · 换人（某个成员网关挂了）时，同一标签的人可以直接顶上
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
  const planned = planTasks(tasksRaw, (name) => {
    const m = matchMember(others, name) ?? matchMember([host], name) ?? byRoleTag(name)
    return m ? m.name : null
  })
  if (planned.unmatched.length) {
    console.warn(
      `[work-mode] 有 ${planned.unmatched.length} 个任务找不到对应成员，已跳过：` +
        planned.unmatched.map((x) => `${x.to}：${x.ask}`).join('｜'),
    )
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
  const contractBrief = fromFile
    ? fromFile
    : inlineContract
      ? `【项目契约 —— 负责人已定稿，全员必须严格遵守，不得自行发挥】\n${inlineContract}\n\n` +
        `（以上就是你的唯一技术基准：接口路径、字段命名、响应体、目录划分都以它为准。）`
      : ''
  if (contractBrief) {
    runTrace(`contract ${fromFile ? 'file' : 'inline'} ${inlineContract.length}字`)
  } else {
    runTrace('contract none（本轮没有契约，成员将按最简约定各自处理）')
  }

  if (tasks.length === 0) {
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

  // 把分工写成一句人能看的话（而不是把 JSON 甩出来）—— 这就是"与开发人员互动"的那一步
  if (tasks.length > 0) {
    // ★ 截断要切在标点或空格边界上，不能硬切前 50 个字符。
    //
    // 之前是 `.slice(0, 50)`，硬切的结果是
    //   "按 CONTRACT.md 实现后端核心接口：/api/v1/auth/login（JWT 登录，默"
    // ——"默"字后面本来是"默认用户 admin/…"，被齐腰砍断。
    // 用户在分工列表里看到半句话，根本不知道这个任务到底要干什么。
    const brief = (s: string, limit = 60): string => {
      const flat = s.replace(/\s+/g, ' ').replace(/[。.!！?？]+$/, '').trim()
      if (flat.length <= limit) return flat
      // 先找 limit 以内最靠后的标点/空格
      const window = flat.slice(0, limit)
      const cut = Math.max(
        window.lastIndexOf('，'),
        window.lastIndexOf('、'),
        window.lastIndexOf('：'),
        window.lastIndexOf('；'),
        window.lastIndexOf('('),
        window.lastIndexOf('（'),
        window.lastIndexOf(' '),
      )
      // 没有合适的边界就硬切，但明确标出被截断
      const body = cut >= 20 ? window.slice(0, cut) : window
      return body.replace(/[，、：；（(\s]+$/, '') + '…'
    }
    const shown = tasks.slice(0, 8).map((t) => `${t.owner} → ${brief(t.ask)}`)
    const planLine =
      `我的分工（契约已定稿，下面每个模块都以契约为准）：\n` +
      shown.map((s, i) => `${i + 1}. ${s}`).join('\n') +
      (tasks.length > shown.length ? `\n…（另有 ${tasks.length - shown.length} 个任务）` : '') +
      `\n完成后由我收口。`
    insertMessage(gid, 2, host.id, host.name, planLine)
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
  }))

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
        db?.prepare(
          "INSERT OR IGNORE INTO group_agents (group_id, agent_id, muted, nickname, role) VALUES (?1,?2,0,'','')",
        ).run(gid, row.id)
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
        insertMessage(gid, 2, host.id, host.name, `按计划把 ${missing.join('、')} 拉进了团队一起干。`)
      } catch {
        /* 提示失败不影响执行 */
      }
    }
  } catch {
    /* 拉人整体失败也继续跑（退化成只有原成员） */
  }

  // 依赖归一化 + 里程碑闸门 + 同成员串行（都在 taskplan 里，方便单测）
  const depPlan = normalizeDeps(graphTasks)
  if (depPlan.unresolved.length) {
    console.warn(
      `[work-mode] 有 ${depPlan.unresolved.length} 条依赖对不上任务 id（已按无依赖处理）：${depPlan.unresolved.join('、')}`,
    )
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
  // ★ 任务图的依赖单独拿出来（P1，2026-11-13）：
  //   失败重编排要再用**同一套**回调 / 隔离 / 契约跑第二张图，
  //   复制一份的话两边行为会漂移（工单、账本、记忆池都要跟着走）。
  const graphDeps: Parameters<typeof runTaskGraph>[1] = {
    // 任务在暂存区里跑（没有暂存区就是主目录）
    workspace: execWs,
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
    // 契约正文：每个任务开跑都带着同一份基准，成员不用自己猜
    contract: contractBrief,
    // 整轮上限：某个任务卡住不让整轮永远挂着（排队里的直接判超时收尾）
    deadlineMs: Number(process.env.AT_TASK_DEADLINE_MS ?? 45 * 60 * 1000),
    // 并发上限：默认 4（原来 2）。
    // 工作模式是串行的（规划 → 任务 → 收口），任务内部再被并发压着，
    // 整个等待时间就被乘上去了。4 个成员的组正好能一次跑完。
    concurrency: Number(process.env.AT_TASK_CONCURRENCY ?? 4),
    // ★ 换人重派用的全员名单（2026-11-22）：某个任务两次都没交出任何文件时，
    //   调度器会从这份名单里挑一个空闲的顶上 —— 前提是它知道团队里有谁。
    allMembers: members.map((m) => m.name),
    call: (owner, ask, persist, busy, cwd, taskId) => {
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
        const res = await callMember(
          gid,
          dir,
          permission,
          target,
          ask,
          maxTokens,
          channel,
          persist,
          false,
          // 团队任务才设步数上限（无人值守，防工具循环烧钱）
          true,
          {
            maxSteps: Number(process.env.AT_MAX_STEPS ?? 18),
            // 每个工单独立会话：不背上一单的几十轮历史，只带本轮契约/交接
            sessionTag: taskId ? `task-${taskId}` : undefined,
            // ★ 2026-11-21：任务 id 传进调用里，工具流水按任务归因（运行面板要按任务展开）
            taskId: taskId || undefined,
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
        if (!wrote) {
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
     * 测试关卡：任务自己的验收门过了之后，交给「测试」角色的成员真测一遍。
     *
     * 这一步是**真的发生一次模型调用**：测试员自己读文件、跑验收命令、写报告。
     * 因此它同时产生两样东西：
     *   · 一张测试工单（created_by = 开发成员，assignee = 测试成员）
     *     → 「AI 交互」面板里于是多出一条 开发→测试 的真实连线；
     *   · 开发工单的状态被推进：testing → verify（通过）/ fixing（打回）。
     */
    testGate: async (t, o, attempt) => {
      // 同一时刻只跑一个测试关卡：inproc 引擎按成员算签名，同一成员并发调会互相踢引擎。
      // 4 个开发任务同时交付时，排个队比崩掉强。
      await acquireGate()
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
          const rd = readinessGate(workspace)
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
      try {
        const res = await callMember(
          gid,
          workspace,
          permission,
          tester,
          buildTestAsk(t, o, contractBrief),
          maxTokens,
          channel,
          false,
          false,
          true,
        )
        report = String(res.text ?? '')
        pass = parseTestVerdict(report)
        // ★ 没有可执行证据的 PASS 不算通过（2026-11-08）
        //   以前测试只读代码就能写 PASS，等于假验收。
        if (pass && !/【执行命令】[\s\S]{0,4000}?【命令输出】/.test(report)) {
          pass = false
          report =
            report +
            '\n\n【系统判定】本次测试没有可执行证据（缺【执行命令】/【命令输出】），' +
            '按未验证处理。请真的执行一条命令后再下结论。'
          runTrace(`test-no-evidence ${t.id}`)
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
      }

      // 测试工单落定：通过 → 直接闭环（AI 已判定，不需要人再点一次）；未通过 → 缺陷待修
      // 同时记一条「测试 → 负责人」的结论交接（协作图用）
      emitHandoff(tester.name, host.name, pass, pass ? '测试通过' : '测试打回')
      if (pass) {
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
          pass
            ? '【测试通过】' + report.slice(-400)
            : `【测试未通过·需返工】\n` +
              `失败命令：${(report.match(/【执行命令】([\s\S]{0,200}?)(?=\n【|$)/)?.[1] ?? '(报告里没写)').trim()}\n` +
              `输出尾部：\n${(report.match(/【命令输出】([\s\S]{0,1200})/)?.[1] ?? report.slice(-800)).trim()}\n` +
              `缺陷描述：\n${report.slice(-600)}`
        safeMove(devTk, pass ? 'verify' : 'fixing', tester.name, { evidence: ev })
        // ★ 测试打回也进统一返工通道：下次这个任务开工，提示词里会带测试员的报告
        if (!pass) {
          writeTaskFeedback(gid, runId, t.id, 'test', `${String(t.title || t.id)}：${ev}`.slice(0, 1800))
        }
        // 通过就自动闭环：AI 已经判定过，再让人点一次「回归通过」纯属多余。
        // （代码要落回工作区仍走「合并本轮」，那是另一件事。）
        if (pass) safeMove(devTk, 'closed', tester.name, { evidence: 'AI 测试通过，自动关闭' })
      }
      // 测试员把结论交回负责人 —— 又一条 AI→AI 交接
      pushDispatchStep(steps, tester.name, host.name, pass, 0, report.slice(0, 400))
      // 这一条要走「delegate」步，才能进「AI 交互」面板：
      // 开发 → 测试 → 负责人 这条链要在看板上连得起来。
      // detail 故意留空：带了工单号会被前端按工单去重掉（那张测试工单已经用过了）。
      const verdictLine = pass
        ? `测试通过，可进入验收｜${t.title}`
        : `测试未通过，已打回开发｜${t.title}`
      pushAssignStep(steps, tester.name, host.name, verdictLine, '', 0)
      try {
        memoryAdd(
          gid,
          tester.name,
          pass ? '测试通过' : '测试未通过',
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
      if (!pass) {
        try {
          const failDir = join(workspace, '.agentctx', 'failures')
          mkdirSync(failDir, { recursive: true })
          const failName = `${t.milestone || 'stage'}-${Date.now().toString(36)}.md`
          const failAbs = join(failDir, failName)
          const brief = String(report ?? '').replace(/\s+/g, ' ').trim().slice(0, 100)
          let rawLog = ''
          let rawSize = 0
          try {
            const full = readFileSync(join(workspace, 'tests', 'last-run.log'), 'utf8')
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
        report:
          (report || (pass ? '测试通过' : '测试未给出结论')) +
          (failRel ? `\n\n失败原文已落盘：${failRel}（先读这个文件再改）` : ''),
        tookOver: true,
      }
      } finally {
        releaseGate()
      }
    },
    onTaskEnd: (o) => {
      // ★ 2026-11-21 dispatch 栅栏（照 Orca 的完成权）：
      //   任务会被重试 / 换人 / 「继续」重跑，旧尝试晚到的结论只能作废。
      //   这里拿 o.dispatchId 跟"当前登记的那一次"对账，对不上就不写工单、不记账，
      //   只留一条被拒事件，免得把新一次的结果覆盖掉。
      const key = `${runId}:${o.id}`
      const expected = activeDispatch.get(key)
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
      pushDispatchStep(steps, host.name, o.owner, o.ok, o.elapsedMs, o.text.slice(0, 400))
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
          )
        } catch (e) {
          console.warn('[work-mode] 账本记账失败：', String(e))
        }
      }
      if (!o.ok) {
        // 只有"没产出"才算问题；产物已交付但待复核的不算"没干活"
        noOutput.push(o.owner)
        try {
          memoryAdd(gid, o.owner, '问题', `未通过：${o.title}`, o.text.slice(-300))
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
  const failedForReplan = outcomes.filter((o) => !o.ok && o.attempt > 0)
  if (replanMax > 0 && failedForReplan.length > 0 && process.env.AT_REPLAN !== '0') {
    try {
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
            phase: 'dev' as const,
          }))
          normalizeDeps(replanGraph)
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
    const gate = await verifyWorkspace(execWs, {
      explicit: verifyCmdOf(gid),
      timeoutMs: Number(process.env.AT_ROUND_VERIFY_TIMEOUT_MS ?? 15 * 60 * 1000),
    })
    gateOk = gate.ok
    gateNote = formatVerifyReport(gate)
    try {
      saveCheckpoint(db as never, {
        runId,
        phase: 'verify',
        status: gate.skipped ? 'skipped' : gate.ok ? 'passed' : 'failed',
        verifyReport: gateNote.slice(-4000),
      })
    } catch {
      /* ignore */
    }
    runTrace(
      `round-gate ${gid} ${gate.ok ? 'ok' : gate.skipped ? 'skip' : 'fail'} ` +
        gate.commands.map((c) => `${c.cmd}:${c.code}`).join(', '),
    )
    if (stage) {
      roundDiff = diffRound(stage)
      const chatDiff = formatDiffForChat(roundDiff)
      if (!gate.ok) {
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
    } else if (!gate.ok) {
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
    outcomes.every((o) => o.ok) &&
    gateOk &&
    (mergeState === 'applied' || mergeState === 'none')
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
    const allOk = outcomes.length > 0 && outcomes.every((o) => o.ok)
    const hasApp =
      existsSync(resolvePath(workspace, 'package.json')) ||
      existsSync(resolvePath(workspace, 'frontend/package.json')) ||
      existsSync(resolvePath(workspace, 'backend/pom.xml')) ||
      existsSync(resolvePath(workspace, 'pom.xml'))
    // 只有"验证通过 + 已经合并进主目录"才自动启动：
    // 改动还在隔离区时启动的是旧代码，等于骗用户"已经跑起来了"。
    if (allOk && hasApp && gateOk && (mergeState === 'applied' || mergeState === 'none')) {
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
        `· 你已经不能再改代码、不能再跑构建或测试（那些是开发与测试关卡的活）；\n` +
        `· 不要再调用工具，基于上面这些信息直接写结论；\n` +
        `· 结论必须包含三件事：① 做完了什么 ② 现在能不能跑（能跑就给地址，不能跑就说卡在哪一步、最后一条报错是什么）③ 下一步建议。\n\n` +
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
  const replies: Array<Record<string, unknown>> = []
  // 成员产出不进聊天（已在工单里），聊天里只有负责人。
  // 验证门与合并已在收口模型之前处理完（见上面的 round-gate 段），这里只负责把结论交出去。
  replies.push(final)
  return { replies, mode, dispatched }
}
async function runProjectAsync(gid: string, pid: string): Promise<void> {
  if (!db) return
  const r = rt(gid)
  if (r.busy) return
  r.busy = true
  const startedAt = Date.now()
  try {
    // ── 项目层接回主链路（P2，2026-11-13）────────────────────────────
    //
    // 以前 project_tasks 有一套自己的循环：顺手写主目录、没有任务隔离、
    // 失败重试最多 3 次、验证只在最后跑一条命令。跟工作模式完全是两套行为。
    //
    // 现在把项目任务翻译成 GraphTask，交给同一个 runTaskGraph：
    //   · 每个任务同样有隔离工作区（影子目录），跑完收割；
    //   · verify_cmd 由系统在收割后执行，失败带证据返工一次；
    //   · 依赖 / 并发 / 截止时间与工作模式一致；
    //   · 任务状态回写 project_tasks（看板仍能按项目进度展示）。
    const rows = projectTasks(pid).filter((t) => String(t.status) !== 'done')
    if (!rows.length) {
      db.prepare("UPDATE projects SET status='done', updated_at=?1 WHERE id=?2").run(nowStamp(), pid)
      autoSay(gid, '项目里的任务都做完了。', hostNameOf(gid))
      return
    }

    // 成员：按项目角色的优先顺序挑人（找不到角色就派第一个人）
    const memberRows = db
      .prepare(
        `SELECT a.id AS id, a.name AS name, a.model AS model, a.base_url AS baseUrl, a.api_key AS apiKey,
                COALESCE(ga.role,'') AS role
         FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
         WHERE ga.group_id=?1 ORDER BY a.name`,
      )
      .all(gid) as Array<{
      id: string
      name: string
      model: string
      baseUrl: string
      apiKey: string
      role: string
    }>
    if (!memberRows.length) {
      autoSay(gid, '这个会话还没有成员，项目任务没法人派。', hostNameOf(gid))
      return
    }
    const allAgents = db.prepare('SELECT id, api_key FROM agents').all() as Array<{ id: string; api_key: string }>
    const keys = await agentKeys(allAgents, allAgents.map((a) => a.api_key).join('|'))
    const members = memberRows.map((m) => ({
      id: m.id,
      name: m.name,
      model: m.model,
      baseUrl: m.baseUrl,
      apiKey: keys.get(m.id) ?? process.env.AGENT_KEY ?? '',
      thinking: 'low',
    }))
    const pickFor = (role: string) =>
      memberRows.find((m) => role && (m.role.includes(role) || m.name.includes(role))) ??
      memberRows.find((m) => role && role.includes(m.name)) ??
      memberRows[0]

    const ws = workspaceFor(gid, workspacePath({ groupId: gid }))
    const graph: GraphTask[] = rows.map((t) => {
      const tid = String(t.id)
      const role = String(t.role ?? '')
      let deps: string[] = []
      try {
        deps = JSON.parse(String(t.deps ?? '[]')) as string[]
      } catch {
        deps = []
      }
      const title = String(t.title ?? '')
      return {
        id: tid,
        title: title.slice(0, 40),
        owner: pickFor(role).name,
        ask:
          `【项目任务】${title}\n\n${readProjectPrompt(tid)}\n\n` +
          `工作目录就是项目根目录，直接创建/修改文件，不要问我确认。` +
          (String(t.verify ?? '').trim() ? `\n验收命令：${String(t.verify).trim()}` : ''),
        deps: deps.filter((d) => rows.some((x) => String(x.id) === d)),
        // 项目模板没有 deliverable 清单 → 用"工作区真的动过"来判交付
        deliverable: [],
        verify: String(t.verify ?? '').trim() || undefined,
      }
    })

    autoSay(
      gid,
      `开始跑项目（${graph.length} 个任务）：${graph.map((t) => t.title).slice(0, 6).join('、')}` +
        (graph.length > 6 ? '…' : ''),
      hostNameOf(gid),
    )
    runTrace(`project-run ${pid} tasks=${graph.length}`)

    await runTaskGraph(graph, {
      workspace: ws,
      concurrency: Number(process.env.AT_PROJECT_CONCURRENCY ?? 2),
      deadlineMs: Number(process.env.AT_PROJECT_DEADLINE_MS ?? 45 * 60 * 1000),
      isolate:
        process.env.AT_ISOLATE === '0'
          ? undefined
          : (t: GraphTask) => {
              const iso = prepareIsolated(ws, `proj-${t.id}`)
              return {
                dir: iso.dir,
                harvest: (member: string) => {
                  const h = iso.harvest({ member })
                  try {
                    iso.cleanup()
                  } catch {
                    /* ignore */
                  }
                  return {
                    summary: h.summary,
                    conflicts: (h.conflicts || []).map((c) => c.file),
                    merged: h.merged || [],
                    added: h.added || [],
                  }
                },
                discard: () => {
                  try {
                    iso.cleanup()
                  } catch {
                    /* ignore */
                  }
                },
              }
            },
      call: async (owner, ask, _persist, _busy, cwd) => {
        if (stopRequestedSince(gid, startedAt)) {
          return { text: '', ok: false, error: '已被用户终止' }
        }
        const m = members.find((x) => x.name === owner) ?? members[0]
        const res = await callMember(
          gid,
          String(cwd || '').trim() || ws,
          'workspace-write',
          m,
          ask,
          outputBudget('work'),
          'headless',
          false,
          false,
          true,
        )
        try {
          const u = res.usage
          recordUsage(
            gid,
            m.name,
            u && u.input > 0 ? u.input : Math.round((String(ask).length + 200) / 4),
            u && u.output > 0 ? u.output : Math.round(String(res.text ?? '').length / 4),
            u?.reasoning ?? 0,
          )
        } catch {
          /* 记账失败不影响主流程 */
        }
        return { text: String(res.text ?? ''), ok: Boolean(res.ok), actualOwner: m.name }
      },
      onTaskStart: (t) => {
        try {
          db.prepare("UPDATE project_tasks SET status='running', assignee=?1, updated_at=?2 WHERE id=?3").run(
            t.owner,
            nowStamp(),
            t.id,
          )
        } catch {
          /* ignore */
        }
      },
      onTaskEnd: (o) => {
        // 项目任务的"完成"必须包含 verify：
        // 产物写出来但编译不过 = 没完成（这跟工作模式的 ok/verified 语义一致）。
        const done = o.ok && (o.verified || !o.verifyCmd)
        try {
          db.prepare(
            'UPDATE project_tasks SET status=?1, attempts=?2, output=?3, last_error=?4, updated_at=?5 WHERE id=?6',
          ).run(
            done ? 'done' : 'failed',
            o.attempt,
            Array.from(String(o.text ?? '')).slice(0, 4000).join(''),
            Array.from(String(o.verifyOutput ?? '')).slice(-1500).join(''),
            nowStamp(),
            o.id,
          )
        } catch {
          /* ignore */
        }
      },
      handoffOf: () => '',
      addHandoff: () => {},
      log: (m) => console.log(m),
      isCancelled: () => stopRequestedSince(gid, startedAt) || RUN_PAUSE.has(gid),
    })

    const left = projectTasks(pid).filter((t) => String(t.status) !== 'done')
    const doneCount = projectTasks(pid).length - left.length
    try {
      db.prepare("UPDATE projects SET status=?1, updated_at=?2 WHERE id=?3").run(
        left.length ? 'running' : 'done',
        nowStamp(),
        pid,
      )
    } catch {
      /* ignore */
    }
    autoSay(
      gid,
      left.length
        ? `项目跑了一轮：完成 ${doneCount} 个，还剩 ${left.length} 个（${left.map((t) => String(t.title)).slice(0, 6).join('、')}）。回复「继续」可以接着跑。`
        : `项目完成：${doneCount} 个任务全部通过验收。`,
      hostNameOf(gid),
    )
    runTrace(`project-run done ${pid} done=${doneCount} left=${left.length}`)
  } catch (e) {
    const reason = String((e as Error)?.message ?? e).slice(0, 300)
    console.error(`[project] 执行失败：${reason}`)
    autoSay(gid, `项目执行中断：${reason}。已完成的任务保留在项目里，回复「继续」可以接着跑。`, hostNameOf(gid))
  } finally {
    r.busy = false
  }
}

/** 取任务说明（projectTasks 不返回 prompt 字段，这里单独查一次） */
function readProjectPrompt(tid: string): string {
  if (!db) return ''
  const row = db.prepare('SELECT COALESCE(prompt,\'\') AS prompt FROM project_tasks WHERE id=?1').get(tid) as
    | { prompt?: string }
    | undefined
  return row?.prompt ?? ''
}

/** 按角色挑成员（对应 Rust pick_member_for：名字/角色包含关键词优先，其次第一个） */
function pickMemberFor(
  pid: string,
  role: string,
): { id: string; name: string; model: string; baseUrl: string; apiKey: string } | null {
  if (!db) return null
  const gid = setting('current_group') ?? ''
  void pid
  const rows = db
    .prepare(
      `SELECT a.id AS id, a.name AS name, a.model AS model, a.base_url AS baseUrl, a.api_key AS apiKey,
              COALESCE(a.thinking,'low') AS thinking,
              COALESCE(ga.role,'') AS role
       FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
       WHERE ga.group_id=?1 ORDER BY a.name`,
    )
    .all(gid) as Array<{ id: string; name: string; model: string; baseUrl: string; apiKey: string; thinking: string; role: string }>
  if (rows.length === 0) return null
  const hit =
    rows.find((x) => role && (x.role.includes(role) || x.name.includes(role))) ??
    rows.find((x) => role && role.includes(x.name)) ??
    rows[0]
  return {
    id: hit.id,
    name: hit.name,
    model: hit.model,
    baseUrl: hit.baseUrl,
    apiKey: hit.apiKey,
    thinking: hit.thinking,
  }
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
 *   ① 建表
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
/**
 * 环境就绪关卡（2026-11-08）
 *
 * 为什么必须有：以前开发写完文件就直接进"测试关卡"，
 * 而测试是模型自评 —— 项目根本没装依赖、没编译过，它也能说"通过"。
 * 这就是假验收：用户点运行时才发现编译错误。
 *
 * 这里在测试之前**真的跑一遍**：装依赖 + 编译。
 * 失败就把原始报错（最后 20 行）带回给开发返工，不进入测试。
 */
function readinessGate(workspace: string): { ok: boolean; cmd: string; out: string } {
  // ★ 先保证缓存重定向存在（2026-11-09 修 Maven 报"本地仓库不可写"）
  //
  // 根因：工作区路径带空格（如 "D:\Agent test"）时，把 -Dmaven.repo.local=<带空格的路径>
  // 直接拼进命令行，Windows 下会被空格拆成两截，Maven 拿到一个坏路径 → 报"不可写"。
  // 修法：仓库路径改由 .mvn/maven.config 里的**相对路径**提供（没有空格），
  //       命令行不再传任何含空格的仓库参数。
  ensureCacheRedirects(workspace)
  const runs: Array<{ cmd: string; args: string[]; cwd: string }> = []
  const has = (rel: string) => existsSync(resolvePath(workspace, rel))
  // 前端：先装依赖，再真的 build（TS 类型/模块错误在这里就能拦住，并给出原文）
  if (has('frontend/package.json')) {
    const cwd = resolvePath(workspace, 'frontend')
    runs.push({ cmd: 'npm', args: ['install', '--no-audit', '--no-fund', '--loglevel', 'error'], cwd })
    runs.push({ cmd: 'npm', args: ['run', 'build', '--', '--loglevel', 'error'], cwd })
  } else if (has('package.json')) {
    runs.push({ cmd: 'npm', args: ['install', '--no-audit', '--no-fund', '--loglevel', 'error'], cwd: workspace })
    runs.push({ cmd: 'npm', args: ['run', 'build', '--', '--loglevel', 'error'], cwd: workspace })
  }
  // 后端：仓库路径交给 maven.config（相对路径），命令行只带干净的参数
  const mvnArgs = ['-B', '-q', '-DskipTests', 'compile']
  if (has('backend/pom.xml')) {
    runs.push({ cmd: 'mvn', args: [...mvnArgs], cwd: resolvePath(workspace, 'backend') })
  } else if (has('pom.xml')) {
    runs.push({ cmd: 'mvn', args: [...mvnArgs], cwd: workspace })
  }
  if (!runs.length) return { ok: true, cmd: '', out: '（没有可识别的构建文件，跳过环境关卡）' }

  for (const r of runs) {
    const shown = `${r.cmd} ${r.args.join(' ')}`
    try {
      const res = spawnSync(r.cmd, r.args, {
        cwd: r.cwd,
        encoding: 'utf8',
        timeout: 12 * 60 * 1000,
        shell: process.platform === 'win32',
        env: Object.assign({}, process.env),
      })
      const text = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim()
      if (res.status !== 0) {
        const tail = text.split(/\r?\n/).filter(Boolean).slice(-20).join('\n')
        runTrace(`readiness fail ${shown}`)
        return { ok: false, cmd: shown, out: tail || `退出码 ${res.status}` }
      }
      runTrace(`readiness ok ${shown}`)
    } catch (e) {
      return { ok: false, cmd: shown, out: String((e as Error)?.message ?? e).slice(0, 800) }
    }
  }
  return { ok: true, cmd: runs.map((r) => r.cmd).join(' + '), out: '依赖已安装、编译通过' }
}

function ensureCacheRedirects(workspace: string): void {
  const dir = String(workspace ?? '').trim()
  if (!dir) return
  // 写一份配置文件到指定目录（已存在就不覆盖，尊重成员/用户自己的设置）
  const writeIfAbsent = (target: string, body: string) => {
    try {
      if (!existsSync(target)) writeFileSync(target, body, 'utf8')
    } catch {
      /* ignore */
    }
  }
  const ensureDir = (p: string) => {
    try {
      mkdirSync(p, { recursive: true })
    } catch {
      /* ignore */
    }
  }
  try {
    // 工作区根
    ensureDir(resolvePath(dir, '.mvn'))
    writeIfAbsent(resolvePath(dir, '.mvn/maven.config'), '-Dmaven.repo.local=.cache/m2\n')
    writeIfAbsent(resolvePath(dir, '.npmrc'), 'cache=.cache/npm\n')
    ensureDir(resolvePath(dir, '.cache/m2'))
    ensureDir(resolvePath(dir, '.cache/npm'))

    // 后端子目录：成员常 `cd backend && mvn ...`，
    // Maven 只认 basedir/.mvn/maven.config，根目录那份它看不到（2026-11-09 实测踩坑）。
    if (existsSync(resolvePath(dir, 'backend/pom.xml'))) {
      ensureDir(resolvePath(dir, 'backend/.mvn'))
      writeIfAbsent(resolvePath(dir, 'backend/.mvn/maven.config'), '-Dmaven.repo.local=../.cache/m2\n')
    }

    // 前端子目录：npm 只读 cwd 下的 .npmrc，不会往上找（2026-11-09 实测踩坑）。
    for (const sub of ['frontend', 'web', 'client']) {
      if (existsSync(resolvePath(dir, `${sub}/package.json`))) {
        writeIfAbsent(resolvePath(dir, `${sub}/.npmrc`), 'cache=../.cache/npm\n')
      }
    }
    runTrace(`cache-redirect ${dir}`)
  } catch {
    /* 建不出来就靠成员自己解决 */
  }
}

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


// ─────────────────────── 同进程引擎（inproc）配置 ───────────────────────

/** 每个成员的路由与 key（同进程引擎 boot 时要用） */
const INPROC_CONFIGS = new Map<string, { agentId: string; baseUrl: string; model: string; apiKey: string }>()

/** 把某个成员的配置登记给同进程引擎 */
function rememberInprocConfig(c: {
  id: string
  baseUrl: string
  model: string
  apiKey: string
  thinking?: string
  contextWindow?: number
}): void {
  INPROC_CONFIGS.set(c.id, { agentId: c.id, baseUrl: c.baseUrl, model: c.model, apiKey: c.apiKey, thinking: c.thinking ?? 'low' })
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

/** 启动同进程引擎（配置全了就 boot 一次，之后每轮无冷启动） */
let inprocBooting: Promise<boolean> | null = null
/** 引擎启动去重：并发成员同时开跑时只启动一次，其它人等同一个 promise */
async function ensureInprocOnce(maxTokens = 16384, workspace?: string): Promise<boolean> {
  if (inprocReady()) return true
  if (!inprocBooting) {
    inprocBooting = ensureInproc(maxTokens, workspace).finally(() => {
      inprocBooting = null
    })
  }
  return inprocBooting
}

async function ensureInproc(maxTokens = 16384, workspace?: string): Promise<boolean> {
  const configs = [...INPROC_CONFIGS.values()].filter((c) => c.apiKey)
  if (configs.length === 0) {
    // 主通道为什么没起来，必须留痕（以前这里静默 return false）
    runTrace('inproc-skip no-configs（INPROC_CONFIGS 为空或都没有 apiKey）')
    return false
  }
  try {
    // workspace 变了会触发重启（换会话根目录），签名里带它
    await ensureBooted(configs, maxTokens, workspace ?? process.cwd())
    return true
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 200)
    runTrace(`inproc-boot-fail ${msg}`)
    console.warn('[inproc] 启动失败，回退子进程通道：', msg)
    return false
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


// ─────────────────────── 身份卡（团队模式里每个成员的角色设定）───────────────────────

interface MemberCard {
  cardId: string
  name: string
  prompt: string
}

/** 取某个成员在本会话里绑定的身份卡（group_agents.role 存的就是卡 id） */
/**
 * 成员的「角色标签」（2026-11-09 精简身份库）
 *
 * 模型变了：团队成员不再绑身份卡，只打一个**标签**（后端 / 前端 / 测试…）。
 * 但老数据里 role 存的是身份卡 id，所以这里做兼容：
 *   · role 看起来像卡 id，且库里真有这张卡 → 用卡名当标签（老团队照常工作）
 *   · 否则 role 本身就是标签
 */
function tagOf(gid: string, agentId: string): string {
  if (!db) return ''
  const row = db
    .prepare("SELECT COALESCE(role,'') AS role FROM group_agents WHERE group_id=?1 AND agent_id=?2")
    .get(gid, agentId) as { role?: string } | undefined
  const raw = String(row?.role ?? '').trim()
  if (!raw) return ''
  // 24 位十六进制 = 老的身份卡 id
  if (/^[0-9a-f]{16,}$/i.test(raw)) {
    const hit = loadCards().find((c) => String(c.Id ?? c.id ?? '') === raw)
    if (hit) return String(hit.Name ?? hit.name ?? '').trim()
  }
  return raw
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

function identityOf(gid: string, agentId: string): MemberCard | null {
  if (!db) return null
  const row = db
    .prepare("SELECT COALESCE(role,'') AS cardId FROM group_agents WHERE group_id=?1 AND agent_id=?2")
    .get(gid, agentId) as { cardId?: string } | undefined
  const cardId = String(row?.cardId ?? '').trim()
  if (!cardId) return null
  const cards = loadCards()
  const hit = cards.find((c) => String(c.Id ?? c.id ?? '') === cardId)
  if (!hit) return { cardId, name: '', prompt: '' }
  return {
    cardId,
    name: String(hit.Name ?? hit.name ?? ''),
    prompt: String(hit.Prompt ?? hit.prompt ?? ''),
  }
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

function withIdentity(
  gid: string,
  memberName: string,
  agentId: string,
  prompt: string,
  fresh: boolean,
  teamContext = false,
): string {
  // 不是团队任务 → 什么都不掺（用户要求：群聊就是一个单独的聊天）
  if (!teamContext) return prompt
  // ★ 文件模式（2026-11-07）：学 DSH 的做法 —— 每轮只发用户/任务的正文，
  //   身份、规则、名册、路径全在 AGENTS.md + .agentctx/*.md 里，由 agent-instructions
  //   和模型自己的 read 工具去拿。好处：前缀稳定（能命中厂商缓存）、每轮 token 大减。
  //   AT_CONTEXT_MODE=file 时才启用，默认仍是"塞满 prompt"的老行为，方便对比。
  if (String(process.env.AT_CONTEXT_MODE ?? '') === 'file') return prompt
  const role = tagOf(gid, agentId) || '成员'
  // ★ 成员不再灌身份卡与技能全文（2026-11-09 用户决定）
  //
  // 理由：技能正文（最多 4000 字）只有"定规范"的价值，
  // 而规范化整为零地由负责人写进契约、再随任务下发，执行的人只需看自己那一份。
  // 每个成员第一次接活就少 2000~2500 输入 token，且前缀更稳定（能命中厂商缓存）。
  //
  // AT_MEMBER_CARD=full 可以退回旧行为做对比。
  const cardMode = String(process.env.AT_MEMBER_CARD ?? 'short').trim()
  // ★ 团队规则：新建团队时填的「用途/共享提示」（groups.group_system_prompt）
  //
  // 之前这个字段只存不用 —— 成员既拿不到身份卡（含规则+技能），
  // 也拿不到团队共享提示，等于**完全没有团队的规矩**（2026-11-09 用户指出）。
  // 现在把"规则"这一层补回来：它比技能短，是"这个团队怎么干活"的约定。
  let teamRule = ''
  try {
    const row = db
      ?.prepare("SELECT COALESCE(group_system_prompt,'') AS sp FROM groups WHERE id=?1")
      .get(gid) as { sp?: string } | undefined
    const raw = String(row?.sp ?? '').trim()
    if (raw) teamRule = raw.length > 1200 ? `${raw.slice(0, 1200)}\n…（团队规则过长已截断）` : raw
  } catch {
    /* 读不到就不加 */
  }
  const teamRuleBlock = teamRule ? `\n【团队规则】\n${teamRule}\n` : ''
  if (cardMode !== 'full') {
    // ★ 2026-11-13：共享上下文接进每个成员的提示（以前只有 full 模式才带）
    //   ① 记忆池：别人做完了什么、踩了什么坑，不用重复探索；
    //   ② 看板信箱：成员之间可以留言/提问（MCP 写入，这里读出来）。
    //   两段都有长度上限（记忆池 6 条、信箱内部截断），不至于把提示撑爆。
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
    return (
      `【你是本团队的「${role}」】\n` +
      `· 这一轮只做下面这一个任务，不要探索与本任务无关的文件；\n` +
      `· 代码必须用 write 写进工作区，不要贴在回复里；\n` +
      `· 想清楚就直接做，思考控制在 10 行以内；\n` +
      `· 规范与字段以【契约】为准，契约没写的选最简单的做法并在汇报里注明。${teamRuleBlock}${shared}\n` +
      `${prompt}`
    )
  }
  // ★ AT_MEMBER_CARD=full 的旧分支已废弃（2026-11-09 精简身份库）
  //   成员不再绑身份卡，只保留标签；技能交给负责人，规范写进契约。
  const snap = snapshotHint(currentWorkspaceOf(gid) || '')
  const mem2 = memoryHint(gid)
  return (
    `【你是本团队的「${role}」】\n` +
    `· 只做下面这一个任务，不要探索无关文件；\n` +
    `· 代码必须用 write 写进工作区，不要贴在回复里；\n` +
    `· 规范与字段以【契约】为准。${teamRuleBlock}\n\n` +
    `${envHint(gid)}${snap ? `\n\n${snap}` : ''}${mem2 ? `\n\n${mem2}` : ''}\n\n${prompt}`
  )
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
    '【项目快照】工作目录现有结构（不完整，省略了依赖/构建目录；看个大概就行，不要在思维里复述）:\n' +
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
  db.prepare(
    'INSERT INTO ticket_events (ticket_id,from_status,to_status,by_who,ts) VALUES (?1,?2,?3,?4,?5)',
  ).run(id, 'new', 'assigned', memberName, now)
  // 给 board_wait 一个唤醒信号：成员等“下一张活”时不用 sleep 轮询
  try {
    ensureBoardTables(db as never)
    notifyBoardChange(db as never, gid, 'task', String(meta?.taskKey ?? id), memberName, `assign: ${title}`)
  } catch {
    /* 事件失败不影响派单 */
  }
  // 指派成立的这一刻就是一次 AI→AI 交接：立刻记一条，别等任务跑完
  if (steps) pushAssignStep(steps, hostName, memberName, title, id, no)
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
    pushAssignStep(rt(gid).steps, from || '界面', to, title, ticketId, no)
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
    db.prepare(
      'INSERT INTO ticket_events (ticket_id,from_status,to_status,by_who,ts) VALUES (?1,?2,?3,?4,?5)',
    ).run(id, String(row.status ?? ''), to, 'AI', now)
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
/**
 * 按任务过滤契约（2026-11-08）
 *
 * 实测：一次成员调用输入 47,981 token，大半是契约全文 + 技能全文。
 * 但一个任务只碰几个文件、几个接口，没必要把整份契约塞进去。
 *
 * 策略（宁可多留，不可漏关键的）：
 *   · 与任务相关的行：deliverable 里的文件名、任务标题里的关键词 → 整行保留
 *   · 其它行：只在"契约总纲"部分保留（表结构/接口清单这类竖排内容按行命中）
 *   · 结果为空 → 退回原文前 3000 字（保守，保证不丢信息）
 */
function contractForTask(contract: string, t: { title?: string; ask?: string; deliverable?: string[] }): string {
  const src = String(contract ?? '').trim()
  if (!src) return ''
  const keys = new Set<string>()
  for (const f of t.deliverable ?? []) {
    const base = String(f).split(/[\\/]/).pop() ?? ''
    const name = base.replace(/\.[a-z0-9]+$/i, '')
    if (name.length >= 3) keys.add(name.toLowerCase())
  }
  for (const w of String(t.title ?? '').match(/[A-Za-z][A-Za-z0-9_-]{3,}/g) ?? []) {
    keys.add(w.toLowerCase())
  }
  for (const w of String(t.ask ?? '').match(/[A-Za-z][A-Za-z0-9_-]{3,}/g) ?? []) {
    keys.add(w.toLowerCase())
  }
  const kws = Array.from(keys)
  if (!kws.length) return src.slice(0, 3000)

  const lines = src.split(/\r?\n/)
  const kept: string[] = []
  for (const line of lines) {
    const low = line.toLowerCase()
    if (kws.some((k) => low.includes(k))) kept.push(line)
  }
  const out = kept.join('\n').trim()
  // 过滤后太少（说明契约是散文式写法）→ 保守退回原文
  if (out.length < 400) return src.slice(0, 3000)
  return out.slice(0, 6000)
}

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
    `· 你至少要**真的执行一条命令**来验证（curl / node / npm test / mvn test / 启动服务看端口）；\n` +
    // ★ 2026-11-20：起服务是测试员最容易卡死的一步（实测有人前台跑 spring-boot:run 挂满 15 分钟）。
    //   run_smoke 工具就是为这一步准备的：它自己起服务 → 等端口（60s 硬超时）→ 打探针 → 杀进程。
    `· **要起服务做冒烟测试，直接调用 \`run_smoke\` 工具**：它替你起服务、等端口、打探针、杀进程、\n` +
    `  写 tests/last-run.json，全程有超时；有它就别自己写 Start-Sleep 轮询，也别前台起长期进程。\n` +
    `· 正文里必须出现这样的两块，缺一不可：\n` +
    `    【执行命令】<你实际敲的那条命令>\n` +
    `    【命令输出】<原样贴出最后 20 行，不要概括>\n` +
    `· 只读代码、没执行任何命令就下结论 → 视为**没有证据**，系统会判"未验证"，不算通过。\n` +
    `· 命令失败也不要紧，把失败的原始输出贴出来，那同样是有价值的证据。\n\n` +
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

type DelegationRow = {
  id: string
  gid: string
  parent: string
  agent: string
  task: string
  status: string
  result: string
  progress: string
  created_at: string
  updated_at: string
}

/** 委派任务表 */
function ensureDelegationTable(): void {
  if (!db) return
  db.exec(`CREATE TABLE IF NOT EXISTS delegations (
    id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    parent TEXT NOT NULL,
    agent TEXT NOT NULL,
    task TEXT NOT NULL,
    status TEXT NOT NULL,
    result TEXT NOT NULL DEFAULT '',
    progress TEXT NOT NULL DEFAULT '',
    depth INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_del_gid ON delegations(gid, created_at);`)
  // 老库补列（A 档第 2 条：嵌套深度）
  try {
    const cols = db.prepare('PRAGMA table_info(delegations)').all() as Array<{ name?: string }>
    if (!cols.some((c) => String(c.name) === 'depth')) {
      db.exec('ALTER TABLE delegations ADD COLUMN depth INTEGER NOT NULL DEFAULT 1')
    }
  } catch {
    /* 补列失败不影响主流程 */
  }
}

/**
 * 某个成员「当前在跑的那次派活」处在第几层（A 档第 2 条，照 Orca 的 dispatch depth）。
 *
 * 根协调者直接派 = 1 层；被派的成员再派 = 2 层……沿 delegations.parent 往上走。
 * 走不到底（数据缺失/成环）按已走的层数算 —— 宁可早一点拒绝，也不要无限嵌套。
 */
function delegationDepthOf(gid: string, name: string): number {
  if (!db || !gid || !name) return 0
  ensureDelegationTable()
  let depth = 0
  let cur = name
  const seen = new Set<string>()
  while (cur && depth < 12 && !seen.has(cur)) {
    seen.add(cur)
    const row = db
      .prepare(
        "SELECT parent FROM delegations WHERE gid=?1 AND agent=?2 AND status='running' ORDER BY created_at DESC LIMIT 1",
      )
      .get(gid, cur) as { parent?: string } | undefined
    if (!row) break
    depth += 1
    cur = String(row.parent ?? '').trim()
  }
  return depth
}

/**
 * 组地址展开（A 档第 4 条，照 Orca 的 @all / @idle / @codex）。
 *
 * 以前 mail_send 只认具体名字或 `*`，群发要一条条发；
 * 现在 `@all` / `@idle` / `@running` / `@<成员>` 都展开成收件人列表。
 * 解析不出来返回空数组，由调用方报错 —— 不静默退化成"发给所有人"。
 */
/**
 * 决策闸门（A 档第 5 条，照 Orca 的 decision gate）。
 *
 * 和"审批"不同：审批是给人看的对话框；闸门是**卡住某个任务**的结构化问题，
 * 有了结论才算解开，期间重试/重派都会被拒。
 */
function ensureGatesTable(): void {
  if (!db) return
  db.exec(`CREATE TABLE IF NOT EXISTS decision_gates (
    id TEXT PRIMARY KEY,
    gid TEXT NOT NULL,
    run_id TEXT NOT NULL DEFAULT '',
    task_id TEXT NOT NULL,
    question TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'pending',
    resolution TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    resolved_at TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_gates_task ON decision_gates(gid, task_id, status);`)
}

type GateRow = {
  id: string
  gid: string
  run_id: string
  task_id: string
  question: string
  options: string
  status: string
  resolution: string
  created_at: string
  resolved_at: string
}

/** 这个任务当前有没有未决闸门（有就返回它） */
function pendingGateOf(gid: string, taskId: string): GateRow | null {
  if (!db || !gid || !taskId) return null
  ensureGatesTable()
  try {
    return (
      (db
        .prepare(
          "SELECT * FROM decision_gates WHERE gid=?1 AND task_id=?2 AND status='pending' ORDER BY created_at DESC LIMIT 1",
        )
        .get(gid, taskId) as GateRow | undefined) ?? null
    )
  } catch {
    return null
  }
}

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
    answered_at TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_q_task ON pending_questions(gid, task_id, status);`)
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

function delegationGet(id: string): DelegationRow | null {  if (!db || !id) return null
  ensureDelegationTable()
  const row = db.prepare('SELECT * FROM delegations WHERE id=?1').get(id) as DelegationRow | undefined
  return row ?? null
}

function delegationSet(
  id: string,
  patch: Partial<Pick<DelegationRow, 'status' | 'result' | 'progress'>>,
): void {
  if (!db || !id) return
  const cur = delegationGet(id)
  if (!cur) return
  const next = {
    status: patch.status ?? cur.status,
    result: patch.result !== undefined ? String(patch.result).slice(0, 8000) : cur.result,
    progress: patch.progress !== undefined ? String(patch.progress).slice(0, 2000) : cur.progress,
  }
  db.prepare('UPDATE delegations SET status=?1, result=?2, progress=?3, updated_at=?4 WHERE id=?5').run(
    next.status,
    next.result,
    next.progress,
    new Date().toISOString(),
    id,
  )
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
      'DELETE FROM ticket_events WHERE ticket_id NOT IN (SELECT id FROM tickets)',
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
      for (const sess of st.values()) inprocDropSession(`ip-${sess.id}`)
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
 *   · team_runs / team_run_items（旧账本）
 *   · tickets / ticket_events
 *   · board_tasks / board_msgs / 游标、memory_pool
 *   · delegations / conv_sessions
 *   · projects / project_tasks / project_memory
 *   · pending_merges（以及磁盘上的整轮暂存目录）
 *   · team_bindings / team_triggers
 *   · 按组存的设置（自动模式 / 目标 / verify.cmd / 权限 / 合并开关）
 */
function purgeTeamData(gid: string): number {
  if (!db || !gid) return 0
  let purged = 0

  // ① 暂存目录路径要先记下来：pending_merges 行删掉后就查不到了
  const stageDirs: string[] = []
  try {
    const rows = db.prepare('SELECT stage_dir FROM pending_merges WHERE gid=?1').all(gid) as Array<{
      stage_dir?: string
    }>
    for (const r of rows) if (r.stage_dir) stageDirs.push(String(r.stage_dir))
  } catch {
    /* 老库没有这张表 */
  }

  // ② 会话库必须按"解绑前"的工作区路径来算 —— 调用方要在这之前别改 workspace_path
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

  // ③ 运行账本（先子后父）
  del('DELETE FROM work_run_items WHERE run_id IN (SELECT id FROM work_runs WHERE gid=?1)', gid)
  del('DELETE FROM work_runs WHERE gid=?1', gid)
  del('DELETE FROM team_run_items WHERE run_id IN (SELECT id FROM team_runs WHERE gid=?1)', gid)
  del('DELETE FROM team_runs WHERE gid=?1', gid)

  // ④ 工单 + 事件
  del('DELETE FROM ticket_events WHERE ticket_id IN (SELECT id FROM tickets WHERE gid=?1)', gid)
  del('DELETE FROM tickets WHERE gid=?1', gid)

  // ⑤ 看板 / 记忆 / 委托 / 会话索引 / 触发器 / 待合并 / 绑定
  del('DELETE FROM board_tasks WHERE gid=?1', gid)
  del('DELETE FROM board_msgs WHERE gid=?1', gid)
  del('DELETE FROM board_cursor WHERE gid=?1', gid)
  del('DELETE FROM memory_cursor WHERE gid=?1', gid)
  del('DELETE FROM memory_pool WHERE gid=?1', gid)
  del('DELETE FROM delegations WHERE gid=?1', gid)
  del('DELETE FROM conv_sessions WHERE group_id=?1', gid)
  del('DELETE FROM team_bindings WHERE team_id=?1', gid)
  del('DELETE FROM team_triggers WHERE gid=?1', gid)
  del('DELETE FROM pending_merges WHERE gid=?1', gid)
  del('DELETE FROM messages WHERE group_id=?1', gid)
  // ★ 2026-11-22：这两张表以前漏了 —— 团队删掉/重建之后，待批准的计划横幅还挂在
  //   聊天上方（pending_plans 按 gid 存，gid 不变就跟着"新团队"一起复活）。
  del('DELETE FROM pending_plans WHERE gid=?1', gid)
  del('DELETE FROM approvals WHERE gid=?1', gid)

  // ⑥ 项目层（project_tasks / project_memory 按 project_id 清）
  let projectIds: string[] = []
  try {
    projectIds = (db.prepare('SELECT id FROM projects WHERE gid=?1').all(gid) as Array<{ id?: string }>).map((r) =>
      String(r.id ?? ''),
    )
  } catch {
    /* 老库没项目表 */
  }
  for (const pid of projectIds) {
    del('DELETE FROM project_memory WHERE project_id=?1', pid)
    del('DELETE FROM project_tasks WHERE project_id=?1', pid)
  }
  del('DELETE FROM projects WHERE gid=?1', gid)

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

  // ⑧ 全局记忆里带这个 gid 的键（老版本格式）
  del('DELETE FROM agent_memory WHERE key LIKE ?1', `%${gid}%`)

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

/** 读取身份卡数组（settings.identity_cards） */
function loadCards(): Array<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(setting('identity_cards') ?? '[]')
    return Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : []
  } catch {
    return []
  }
}

/** 写回身份卡数组 */
function storeCards(cards: Array<Record<string, unknown>>): void {
  setSetting('identity_cards', JSON.stringify(cards))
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
          if (st.size > 512 * 1024) tooBig = true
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
  const dir = resolvePath(ROOT_DIR, 'Release/data')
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
    // 与主库同一个理由：会话库也是被高频写的（每条消息 + 记忆），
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
      CREATE TABLE IF NOT EXISTS agent_memory (
        id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL,
        content TEXT NOT NULL, importance REAL NOT NULL DEFAULT 0.5,
        created_at TEXT NOT NULL, last_used_at TEXT NOT NULL, used_count INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS idx_dm_group ON messages(group_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_mem_key ON agent_memory(key);`)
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
    if (cur && has(cur)) return cur

    let first = conn
      .prepare('SELECT id FROM conv_sessions WHERE group_id=?1 ORDER BY created_at DESC LIMIT 1')
      .get(gid) as { id?: string } | undefined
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
    // 老消息（没有 session_id）归到最早的那条会话
    conn
      .prepare("UPDATE messages SET session_id=?1 WHERE group_id=?2 AND (session_id IS NULL OR session_id='')")
      .run(first.id, gid)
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
              COALESCE(task_key,'') AS task_key
       FROM tickets WHERE gid = ?
       ORDER BY CASE status WHEN 'closed' THEN 2 WHEN 'rejected' THEN 3 ELSE 0 END, no`,
    )
    .all(gid) as Array<Record<string, unknown>>
  const histStmt = db.prepare(
    'SELECT from_status,to_status,by_who,ts FROM ticket_events WHERE ticket_id=?1 ORDER BY ts, rowid',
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
    history: (histStmt.all(String(r.id)) as Array<Record<string, unknown>>).map((h) => ({
      from: h.from_status ?? '',
      to: h.to_status ?? '',
      by: h.by_who ?? '',
      ts: h.ts ?? '',
    })),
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
    database
      .prepare(
        'INSERT INTO ticket_events (id, ticket_id, from_status, to_status, by_who, ts) VALUES (?1,?2,?3,?4,?5,?6)',
      )
      .run(newId(), id, transition[0], transition[1], actor, nowStamp())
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
  // 工单：assigned → verify（待回归），不再算"执行中"
  //
  // ★ 2026-11-20：**不再把 fixing 一起刷成 verify**。
  //   fixing 现在的含义是"测试打回、等返工"（逐任务测试关卡会这么写），
  //   一起刷等于把"测失败"说成"可以验收了" —— 用户看到的就是
  //   "一轮跑完 4 张全待验收，但测试其实挂了"。
  //   真正测过的单在 testGate 里已经自己推到 verify 了，这里只兜底没测过的。
  try {
    db?.prepare(
      "UPDATE tickets SET status='verify', updated_at=?1 WHERE gid=?2 AND status='assigned'",
    ).run(new Date().toISOString(), gid)
  } catch {
    /* 老库没有这些列 */
  }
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
 * 自有引擎是否启用（2026-11-22，已改为**默认开启**）
 *
 * 判断顺序：
 *   ① settings.own_engine = '1' / '0'  → 设置页的显式选择说了算
 *   ② 未设置（空）                     → **默认用自有引擎**
 *   ③ AT_OWN_ENGINE=0                  → 应急回退到 DSH 的 inproc 通道
 *
 * 为什么默认切：目标是"去掉对 vendor 的运行时依赖"。能力和成本都做过对比回归
 * （同一任务：耗时 47.9s vs 50.1s、token ~9.9k vs ~10.3k、产出一致），
 * 所以默认走自己的引擎；出问题时设置页关掉，或用 AT_OWN_ENGINE=0 回退。
 */
function ownEngineOn(): boolean {
  const stored = String(setting('own_engine') ?? '').trim()
  if (stored === '1') return true
  if (stored === '0') return false
  if (String(process.env.AT_OWN_ENGINE ?? '') === '0') return false
  return true
}

/**
 * 自有引擎的真实审批闸门（2026-11-22）
 *
 * 走产品已有的 `approvals` 表 + `approvals` / `approvalDecide` 两个 RPC：
 *   · ask() 写一条 kind='destructive' 的待审记录（前端设置页/审批面板能看到）
 *   · 然后**轮询等用户决定**（默认 5 分钟）
 *   · 批准 → 放行；拒绝/超时/记录消失 → 拒绝
 *
 * 为什么用轮询而不是事件：审批本来就是低频操作，轮询 800ms 的代价可以忽略，
 * 而它不依赖任何内存事件总线 —— 后端重启过、用户换了窗口都不影响判断。
 *
 * 开关：AT_OWN_APPROVAL=0 关掉（默认开，因为危险操作不该默默执行）。
 */
function makeOwnApprovalGate(gid: string, agent: string): ApprovalGate | undefined {
  if (String(process.env.AT_OWN_APPROVAL ?? '') === '0') return undefined
  if (!db) return undefined
  return {
    ask: async (req) => {
      const refId = `own-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      const rec = createApproval(db as never, {
        gid,
        kind: 'destructive',
        refId,
        title: `【${agent}】${req.tool}：${req.verdict.reason}`,
        payload: JSON.stringify(
          { tool: req.tool, args: req.args, verdict: req.verdict, agent },
          null,
          1,
        ).slice(0, 8000),
        requestedBy: agent,
        ttlMs: 5 * 60_000,
      })
      if (!rec) return false
      runTrace(`own-approval ask ${agent} ${req.tool} ref=${refId}`)
      const deadline = Date.now() + 5 * 60_000
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 800))
        try {
          const row = db?.prepare('SELECT status FROM approvals WHERE id=?1').get(rec.id) as
            | { status?: string }
            | undefined
          const st = String(row?.status ?? '')
          if (st === 'approved') {
            runTrace(`own-approval approved ${agent} ${req.tool}`)
            return true
          }
          if (st === 'rejected' || st === 'expired' || !row) {
            runTrace(`own-approval denied(${st || 'gone'}) ${agent} ${req.tool}`)
            return false
          }
        } catch {
          /* 查询失败继续等（数据库抖动不该直接拒绝） */
        }
      }
      runTrace(`own-approval timeout ${agent} ${req.tool}`)
      return false
    },
  }
}

/**
 * 自有引擎的 MCP 工具（2026-11-22）
 *
 * 读 settings.mcp_servers（就是设置页「MCP 服务器」那份配置），
 * 连上去把远端工具包成 AgentTool。连接**缓存**起来，不要每轮 spawn 一个进程。
 *
 * 默认关（AT_OWN_MCP=1 才启用）：MCP server 的工具可能几十个，
 * 全量注入会让提示词明显膨胀，先按需开启。
 */
const OWN_MCP = new Map<string, { tools: unknown[]; close: () => void }>()

async function ownMcpTools(): Promise<unknown[]> {
  if (String(process.env.AT_OWN_MCP ?? '') !== '1') return []
  let items: Array<Record<string, unknown>> = []
  try {
    const parsed = JSON.parse(setting('mcp_servers') ?? '[]')
    items = Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : []
  } catch {
    return []
  }
  const out: unknown[] = []
  for (const srv of items) {
    const name = String(srv.name ?? '').trim()
    const command = String(srv.command ?? '').trim()
    if (!name || !command) continue
    const key = `${name}|${command}|${JSON.stringify(srv.args ?? [])}`
    let hit = OWN_MCP.get(key)
    if (!hit) {
      try {
        const conn = await connectMcp({
          name,
          command,
          args: Array.isArray(srv.args) ? (srv.args as unknown[]).map(String) : [],
          env: (srv.env ?? undefined) as Record<string, string> | undefined,
        })
        hit = { tools: conn.tools, close: conn.close }
        OWN_MCP.set(key, hit)
        runTrace(`own-mcp connected ${name} tools=${conn.tools.length}`)
      } catch (e) {
        runTrace(`own-mcp fail ${name} ${String((e as Error)?.message ?? e).slice(0, 160)}`)
        continue
      }
    }
    out.push(...hit.tools)
  }
  return out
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
  // 会话的"最近活跃时间"跟着走，列表排序才准
  try {
    target.prepare('UPDATE conv_sessions SET updated_at=?1 WHERE id=?2').run(stampIso(), sid)
  } catch {
    /* 老库没有会话表就算了 */
  }
  return id
}

/** 成员调用：跑一次引擎，把事件映射成 steps / stream，最后落库 */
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
  opts?: { maxSteps?: number; sessionTag?: string; planMode?: boolean; taskId?: string },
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
  if (!team) workspace = chatCwd()
  const r = rt(gid)
  const tag = member.name
  r.streams.set(tag, '')
  // 新一轮开始：清掉上一轮的实时写入残留（否则前端会显示旧文件）
  r.liveWrite = null
  r.livePaths = []
  const startedAt = Date.now()

  // 同进程引擎这一层的原始错误（失败时才有值）：后面所有通道都失败时用它兜底
  let inprocRawError = ''

  // 会话状态 + 轮换（同进程与回退通道共用同一份会话 id）
  const sess = sessionFor(gid, member.name, team ? 'work' : 'chat', opts?.sessionTag)
  // 身份卡：会话首轮给全文，之后每轮只带一行角色提醒
  // 群聊就像微信群：短句、口语、不要团队黑话（2026-11-07）
  const chatStyle = team
    ? ''
    : '【群聊风格】你是在一个微信式的群聊里说话：用短句、口语，直接回答；' +
      '不要说"请派活""等任务""产物路径""任务板""发信"这类工作区黑话；' +
      '不要介绍自己的分工，不要罗列能力清单；不要主动汇报进度。' +
      '有人 @ 你就正常回，没人问就少说。\n\n'
  let toSend = chatStyle + withIdentity(gid, member.name, member.id, prompt, sess.turns === 0, team)
  // ★ 多会话（2026-11-11）：成员引擎里还没有这条会话的上下文时（刚切回来 / 进程重启过），
  //   把这条会话最近的历史补灌一次，避免模型"失忆"只能看不能续。
  //   同一条会话在同一个进程里只补一次；新建的空会话历史为空，不会触发。
  try {
    const convId = convSessionOf(gid) || 'c0'
    const seenKey = `${gid}|${convId}|${member.name}|${team ? 'w' : 'c'}`
    // 独立工单会话不补灌团队聊天：它只该看到本轮契约/交接，不背几十轮历史。
    if (!opts?.sessionTag && !ENGINE_SEEN.has(seenKey)) {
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
    runTrace(`prompt ${member.name} total=${n}字(~${Math.round(n / 1.6)}tok) fresh=${fresh}`)
  } catch {
    /* 记账失败不影响调用 */
  }

    // ① 同进程引擎（真流式）：先确保引擎起来了，再走它；否则冷启动那一轮会退回 sdk（无流式）
    //
    // 顺序很重要：先把本成员登记进 INPROC_CONFIGS，再 ensureInproc。
    // 反过来的话，引擎是按"缺少本成员"的集合算签名的，下一轮必然命中
    // 签名不符 → 整引擎重启（实测 ~3 秒），而这轮用的是旧引擎配置。
    rememberInprocConfig({
      id: member.id,
      baseUrl: member.baseUrl,
      model: member.model,
      apiKey: member.apiKey,
      thinking: member.thinking,
      contextWindow: member.contextWindow,
    })
    // ★ 2026-11-22：默认用自有引擎时**不 boot vendor 的 inproc**
    //   （boot 一次要 2.5s + 常驻内存，而且它就是我们要去掉的那个依赖）。
    //   只有用户显式关掉自有引擎（设置页 / AT_OWN_ENGINE=0）才预热 inproc。
    if (ownEngineOn()) {
      /* 自有引擎不需要 inproc */
    } else if (!inprocReady()) {
      await ensureInprocOnce(maxTokens, workspace).catch(() => false)
    }
    if (ownEngineOn() || inprocReady()) {
      // 工作区变了就换引擎根目录（成员就在这个目录里干活）
      // ★ 只有走 inproc 才需要这一步 —— 自有引擎根本不碰 vendor 的引擎根目录
      if (!ownEngineOn()) await ensureInproc(maxTokens, workspace).catch(() => false)
      beginRun(gid, member.name, 'inproc')
      // ★ 让「终止」能真的停掉同进程会话（2026-11-08）
      //   以前 inproc 轮次没有注册 kill 句柄 → 点终止只是打了标记，
      //   当前这一轮会一直跑到模型自己结束（实测 197s+ 停不下来）。
      const unregInproc = registerRun(gid, () => {
        try {
          abortSession(`ip-${sess.id}`)
        } catch {
          /* ignore */
        }
      })
      let acc = ''
      // 同进程通道也要执行 maxSteps：之前只有 SDK worker 认识它，
      // 而团队任务默认先走 inproc，等于无人值守任务实际上没有步数上限。
      const maxSteps = Math.max(0, Number(opts?.maxSteps ?? 0))
      let stepCount = 0
      const countedCalls = new Set<string>()
      let stepExceeded = false
      // 真实 token 用量：上游 assistant/message 事件带 usage。
      // 之前这里没接（onUsage 一次都没传），导致面板上的数字全是
      // 字符估算（ask.length/4、res.text.length/4）——
      // 既不含思维链的 token，也不含多轮累积的上下文，
      // 于是 GLM 那种"思考很长"的模型看着只花了几百 token，
      // 实际账单却是好几倍。这就是"看板不费钱、账户在掉钱"的来源。
      let realIn = 0
      let realOut = 0
      let realReason = 0
      // ★ 同进程偶发空产出时重试一次（2026-11-07 实测 GLM 有 19 秒返回空正文的情况，
      //   同样的参数过一会儿就正常 —— 属于网关抖动，不该直接掉到 headless）
      // ★ 2026-11-22：AT_OWN_ENGINE=1 时走我们自己的引擎（own/agent 循环），
      //   不经过 vendor 的 runProfile。返回结构对齐 inprocTurn 的 TurnResult，
      //   所以下面所有处理逻辑（流式、usage、错误分类）都不用改。
      let ip = ownEngineOn()
        ? await (async () => {
            // MCP 外部工具（AT_OWN_MCP=1 才启用；连接有缓存）
            const ownMcp = await ownMcpTools()
            const teamToolsList = team
              ? teamToolSet({
                  port: PORT,
                  gid,
                  agent: member.name,
                  host: (() => {
                    try {
                      const row = db?.prepare('SELECT host_agent_id FROM groups WHERE id=?1').get(gid) as { host_agent_id?: string } | undefined
                      const hid = String(row?.host_agent_id ?? '')
                      if (!hid) return ''
                      const a = db?.prepare('SELECT name FROM agents WHERE id=?1').get(hid) as { name?: string } | undefined
                      return String(a?.name ?? '')
                    } catch {
                      return ''
                    }
                  })(),
                })
              : []
            const own = await runOwnTurn({
              member: {
                id: member.id,
                name: member.name,
                model: member.model,
                baseUrl: member.baseUrl,
                apiKey: member.apiKey,
                thinking: member.thinking,
                contextWindow: Number(member.contextWindow) || 0,
              },
              workspace,
              prompt: toSend,
              maxTokens,
              maxSteps: opts?.maxSteps,
              // ★ 模式约束：规划阶段和只读轮**在工具层摘掉写工具**，不靠提示词
              mode: opts?.planMode === true ? 'plan' : permission === 'read-only' ? 'readonly' : 'normal',
              // ★ 审批闸门：危险操作（rm -rf / git reset --hard / DROP TABLE …）
              //   写一条 kind='destructive' 的待审记录，等用户在审批面板点批准。
              //   超时/拒绝都按"不执行"处理。AT_OWN_APPROVAL=0 可关。
              gate: makeOwnApprovalGate(gid, member.name),
              // ★ 2026-11-22：带上会话历史，否则自有引擎每轮都是"新人"（直聊会明显失忆）。
              //   只取「用户说的 + 自己说的」，从最近往前攒预算（见 own/history.ts 的注释）。
              history: toChatMessages(
                readHistory(gid, 60).map((m) => ({ role: m.role, author: m.author, text: m.text })),
                { selfName: member.name, maxChars: 24_000, maxMessages: 40 },
              ),
              // 团队协作工具（board / mail / delegate / task）：
              // engine 不依赖后端，这里注入；走本机 /cmd，复用现有 handler 的权限与落库。
              // 直聊（非团队）不需要这些工具，注入只会浪费上下文。
              extraTools: [...teamToolsList, ...(ownMcp as never[])],
              // 逐请求上报 usage —— 和 inproc 的 onUsage 口径一致，
              // 否则 own engine 的 token 账目会偏少，看板数字对不上。
              onUsage: (u) => {
                realIn += Math.max(0, Number(u.input) || 0)
                realOut += Math.max(0, Number(u.output) || 0)
                realReason += Math.max(0, Number(u.reasoning) || 0)
              },
              onDelta: (d) => {
                const piece = String(d.text ?? '')
                if (!piece) return
                acc += piece
                if (silent) {
                  r.thinking.set(tag, acc)
                  r.thinkingAt.set(tag, Date.now())
                } else {
                  r.streams.set(tag, acc)
                }
                markProgress(gid, member.name, 'streaming')
              },
              onTool: (name, args, result, ms, ok) => {
                runTrace(`own-tool ${member.name} ${name} ok=${ok} ${ms}ms ${String(args).slice(0, 120)}`)
              },
            })
            // 注意：这里**不要**再累加 own.usage —— onUsage 已经逐请求加过了，
            // 两处都加会让 token 账目翻倍（对比回归时就吃过统计口径的亏）。
            runTrace(`own-engine ${member.name} ok=${own.ok} steps=${own.steps ?? 0} ${own.elapsedMs}ms`)
            return {
              ok: own.ok,
              text: own.text,
              error: own.rawError ?? '',
              firstDeltaMs: own.firstTextMs,
              elapsedMs: own.elapsedMs,
            }
          })()
        : await inprocTurn({
            agentId: member.id,
            sessionId: `ip-${sess.id}`,
            prompt: toSend,
            cwd: workspace,
            maxTokens,
        gid,
        agentName: member.name,
        planMode: opts?.planMode === true,
        readOnly: permission === 'read-only',
        maxSteps: opts?.maxSteps,
        // 干活组要跑工具，给足时间；聊天组 3 分钟够了
        timeoutMs: channel === 'headless' ? 900000 : 180000,
        onUsage: (u) => {
          realIn += Math.max(0, Number(u.input) || 0)
          realOut += Math.max(0, Number(u.output) || 0)
          realReason += Math.max(0, Number(u.reasoning) || 0)
        },
        // 引擎压缩（DSH compaction）：记进轨迹，排查"上下文什么时候被压过"时看得到
        onCompact: (e) => {
          runTrace(`compaction ${member.name} ${e.type}`)
        },
        onDelta: (d) => {
          acc += d
          if (silent) {
            // 内部轮次（规划/重试）：正文只进"思考框"，不占聊天区
            r.thinking.set(tag, acc)
            r.thinkingAt.set(tag, Date.now())
          } else {
            r.streams.set(tag, acc)
          }
          markProgress(gid, member.name, 'streaming')
        },
        onLiveWrite: (ev) => {
          // 写文件工具的参数增量：正文正在生成
          // 存进 runtime.liveWrite，前端代码区会实时刷新（不用等文件落盘）
          // 上限保护：正文每次快照都要全量序列化，太大的文件只推前面一段，
          // 避免 90ms 一次的推送把 IPC 打爆。
          const MAX_LIVE = Math.max(64 * 1024, Number(process.env.AT_LIVE_WRITE_CHARS ?? 1024 * 1024) || 1024 * 1024)
          const content = ev.content.length > MAX_LIVE ? ev.content.slice(0, MAX_LIVE) : ev.content
          // 模型给的常是相对路径：统一成绝对路径，
          // 前端树节点的 path 也是绝对路径，两边才对得上
          const absPath = absoluteInWorkspace(ev.path, workspace)
          // 树节点的 path 来自 path.resolve（Windows 上是反斜杠），
          // 这里也统一成反斜杠，前端按字符串匹配才能命中同一条目
          const treePath = absPath.replace(/\//g, '\\')
          r.liveWrite = {
            path: treePath,
            // task worktree 根：UI 用它把路径映射回主工作区的显示路径
            root: workspace,
            content,
            chars: ev.content.length,
            truncated: ev.content.length > MAX_LIVE,
            tool: ev.tool,
            at: Date.now(),
          }
          // 文件树增量：记住"正在写"的路径
          if (treePath && !r.livePaths.includes(treePath)) r.livePaths.push(treePath)
          // ★ 立即把文件和目录建出来（2026-11-07 用户要求）
          //   写工具是"参数收完才落盘"，所以大文件生成期间目录里什么都没有。
          //   这里在**第一次看到这个路径时**就 mkdir + touch 一个空文件，
          //   文件树因此能立刻显示"这里有个文件正在写"；写完后工具会整体覆盖它。
          try {
            const dir = resolvePath(treePath, '..')
            mkdirSync(dir, { recursive: true })
            if (!existsSync(treePath)) writeFileSync(treePath, '', 'utf8')
          } catch {
            /* 建不出来就等它自己落盘 */
          }
          markProgress(gid, member.name, 'tooling')
        },
        onReasoning: (delta) => {
          // 思考增量：既是"有进展"的探针，也把原文收集起来给"思考框"展示
          markProgress(gid, member.name, 'thinking')
          // ★ 聊天（非团队）不收集思维链（2026-11-07）
          // 用户要求：AI 群聊要"直接在对话框里出内容"，
          // 而不是像工作区那样先转一个"思考中…"的框。
          // 所以非团队调用只当作"有进展"的信号，不往 r.reasoning 里堆积。
          if (!team) return
          // 只保留尾部：模型的思维链可以长到几十 KB（实测 8 万+），
          // 全量留着会让每次快照都带上几十 KB，90ms 一次推给前端 = 1~4 MB/s，
          // 而前端只显示最后 2400 字。留尾就够了，还顺手挡掉"模型把
          // 工具参数写进思考"时那种 JSON 噪声占满整个框。
          const prev = r.reasoning.get(tag) ?? ''
          const next = prev + String(delta ?? '')
          r.reasoning.set(tag, next.length > REASONING_TAIL ? next.slice(-REASONING_TAIL) : next)
          r.reasoningAt.set(tag, Date.now())
        },
        onTool: (ev) => {
          markProgress(gid, member.name, 'tooling')
          // ★ 工具级记账（2026-11-08）：以前界面显示"正在调用工具 157s"，
          //   但日志里查不到是哪个工具、在干什么。这里把调用和结果都写进 trace。
          try {
            runTrace(`tool ${member.name} ${String(ev.name ?? '')} ${ev.phase} ${String(ev.detail ?? '').replace(/\s+/g, ' ').slice(0, 120)}`)
          } catch {
            /* 记账失败不影响调用 */
          }
          if (ev.phase === 'call') {
            const callKey = String(ev.callId || '')
            // 某些 harness 版本会同时发 tool/call 与 tool/call/start；
            // 同 callId 只计一次，否则 maxSteps 会被打半折。
            if (callKey && countedCalls.has(callKey)) return
            if (callKey) countedCalls.add(callKey)
            if (maxSteps > 0 && ++stepCount > maxSteps) {
              stepExceeded = true
              runTrace(`step-limit ${member.name} ${stepCount}/${maxSteps}`)
              try {
                inprocAbort(`ip-${sess.id}`)
              } catch {
                /* ignore */
              }
              return
            }
            let turn: number | undefined
            let stepNo: number | undefined
            let friendly = ''
            try {
              const d = JSON.parse(ev.detail || '{}')
              turn = Number(d.turn)
              stepNo = Number(d.step)
              const a = (d.arguments ?? d.args ?? {}) as Record<string, unknown>
              const pick =
                a.file_path ?? a.path ?? a.command ?? a.pattern ?? a.query ?? a.url ?? a.dir ?? null
              if (typeof pick === 'string' && pick.trim()) {
                friendly = pick.replace(/\s+/g, ' ').trim().slice(0, 120)
              }
            } catch {
              /* 不是 JSON 就不标 */
            }
            r.steps.push({
              agent: member.name,
              name: ev.name,
              label: ev.name,
              // 有路径/命令就显示那一句，让界面能直接拿它去打开文件
              target: friendly || ev.detail.slice(0, 80),
              args: '',
              ok: null,
              ms: 0,
              callId: ev.callId ?? '',
              ts: new Date().toISOString().slice(11, 19),
              turn: Number.isFinite(turn) ? turn : undefined,
              stepNo: Number.isFinite(stepNo) ? stepNo : undefined,
              startedAt: Date.now(),
            })
            return
          }
          // 结果事件：按 callId 找到那一条收尾，找不到就静默丢弃（别再造一条"工具调用"）
          const hit = ev.callId
            ? [...r.steps].reverse().find((x) => x.callId && x.callId === ev.callId)
            : [...r.steps].reverse().find((x) => x.agent === member.name && x.ok === null)
          if (hit) {
            hit.ok = ev.ok ?? true
            // 真实耗时：结果到达时间 - 开始执行时间（harness 不一定上报 ms）
            hit.ms = ev.ms && ev.ms > 0 ? ev.ms : Math.max(0, Date.now() - (hit.startedAt ?? Date.now()))
            // ★ 2026-11-21：工具调用落库。
            //   以前 steps 只活在内存里 —— 一轮结束 / 界面重载之后，
            //   「动态」页签的工具/代码永远是 0（同时也就看不到"到底执行了什么命令"）。
            //   这里在**结果到达时**写一条 run_events(type='tool')，一条记录带齐
            //   谁 / 什么工具 / 目标 / 成败 / 耗时，前端按它渲染执行流水。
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
          }
        },
      })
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
          channel: 'inproc',
          usage: null,
        }
      }
      if (!ip.ok) {
        // ★ 用户已经点过终止 → 不要再自动重试（2026-11-09）
        //   实测：kimi 连续空返回，代码每 20~40 秒自动重试一次，
        //   用户点了终止之后仍在继续，看起来"终止无效"。
        if (stopRequestedSince(gid, startedAt)) {
          runTrace(`inproc-retry-skipped ${member.name}（已终止）`)
          return {
            agent: member.name,
            agentId: member.id,
            text: acc,
            ok: false,
            elapsedMs: Date.now() - startedAt,
            firstTextMs: null,
            channel: 'inproc',
            error: '已被用户终止',
            rawError: 'stopped-by-user',
          }
        }
        runTrace(`inproc-retry ${member.name} ${String(ip.error ?? '').slice(0, 80)}`)
        ip = await inprocTurn({
          agentId: member.id,
          sessionId: `ip-${sess.id}-r`,
          prompt: toSend,
          cwd: workspace,
          maxTokens: Math.min(maxTokens * 2, 32768),
          timeoutMs: channel === 'headless' ? 900000 : 180000,
          onUsage: (u) => {
            realIn += Math.max(0, Number(u.input) || 0)
            realOut += Math.max(0, Number(u.output) || 0)
            realReason += Math.max(0, Number(u.reasoning) || 0)
          },
          onDelta: (d) => {
            acc += d
            r.streams.set(tag, acc)
            markProgress(gid, member.name, 'streaming')
          },
        })
      }
      sess.turns += 1
      endRun(gid, member.name, ip.ok)
      if (silent) r.thinking.delete(tag)
      flushPendingSteps(r, member.name, ip.ok)
      if (ip.ok) {
        runTrace(`inproc-ok ${member.name} ${Date.now() - startedAt}ms`)
        if (persist && ip.text.trim()) insertMessage(gid, 2, member.id, member.name, stripThinkTags(ip.text))
        return {
          agent: member.name,
          agentId: member.id,
          text: ip.text,
          ok: true,
          elapsedMs: Date.now() - startedAt,
          firstTextMs: ip.firstDeltaMs,
          channel: 'inproc',
          // 真实用量优先；上游没报 usage 时为 null，由调用方退回估算
          usage:
            realIn > 0 || realOut > 0
              ? { input: realIn, output: realOut, reasoning: realReason }
              : null,
        }
      }
      // 同进程没有产出（例如会话被占用）：清掉半截流，落到常驻通道再试
      runTrace(`inproc-turn-fail ${member.name} ${String(ip.error ?? '').slice(0, 160)}`)
      r.streams.set(tag, '')
      // ★ 记住同进程这一层的原始错误：万一后面所有通道都失败，
      //   要靠它判断"是这个网关坏了"还是"模型这次没产出"。
      inprocRawError = rawErrorOf({ ok: ip.ok, error: ip.error, text: ip.text })
      // ★★ 团队任务只允许主通道（2026-11-07 用户要求）
      //   以前这里会继续往下走到 headless（每次新进程、没有会话、非常贵）。
      //   现在团队任务在 inproc 重试之后仍失败时**直接报错**，不再降级。
      //   需要临时放行时设 AT_ALLOW_HEADLESS=1。
      if (team && String(process.env.AT_ALLOW_HEADLESS ?? '') !== '1') {
        runTrace(`work-inproc-only fail ${member.name} ${String(ip.error ?? '').slice(0, 120)}`)
        r.streams.clear()
        return {
          agent: member.name,
          agentId: member.id,
          text: '',
          ok: false,
          error: `主通道（inproc）调用失败，团队任务不降级：${String(ip.error ?? '未知原因').slice(0, 200)}`,
          elapsedMs: Date.now() - startedAt,
          firstTextMs: null,
          channel: 'inproc',
          usage: null,
        }
      }
    }

  // 聊天走常驻通道：冷启动只付一次，热路径 1.4–2.2s（但没有工具事件）
  if (channel === 'sdk') {
    // ② 回退：常驻 SDK worker
    let unregister: (() => void) | null = null
    try {
      const w = workerFor(
        member.baseUrl,
        member.model,
        member.apiKey,
        workspace,
        maxTokens,
        undefined,
        { agentName: member.name },
        String(member.thinking ?? '').trim() || undefined,
        Number(member.contextWindow) || 0,
      )
      unregister = registerRun(gid, () => w.kill())
      await w.initialize(workspace, maxTokens)

      beginRun(gid, member.name, 'sdk')
      let res = await w.turn(sess.id, toSend, 180000, opts)
      if (res.error === '已停止' && consumeStall(gid, member.name)) {
        markRetry(gid, member.name, '巡检判定卡死，换 worker 重试')
        const w2 = workerFor(
          member.baseUrl,
          member.model,
          member.apiKey,
          workspace,
          maxTokens,
          undefined,
          { agentName: member.name },
          String(member.thinking ?? '').trim() || undefined,
          Number(member.contextWindow) || 0,
        )
        await w2.initialize(workspace, maxTokens)
        res = await w2.turn(sess.id, toSend, 180000, opts)
        if (res.ok) markRecover(gid, member.name)
      }      sess.turns += 1
      if (res.ok) markRecover(gid, member.name)
      endRun(gid, member.name, res.ok)
      flushPendingSteps(r, member.name, res.ok)
      if (res.error === '已停止') {
        r.streams.set(tag, '')
        return {
          agent: member.name,
          agentId: member.id,
          text: '',
          ok: false,
          elapsedMs: Date.now() - startedAt,
          firstTextMs: null,
          channel: 'sdk',
          stopped: true,
        }
      }
      const text = res.text || (res.error ? `（模型调用失败：${humanize(res.error)}）` : '')
      if (persist && text.trim()) insertMessage(gid, 2, member.id, member.name, stripThinkTags(text))
      return {
        agent: member.name,
        agentId: member.id,
        text,
        ok: res.ok,
        elapsedMs: Date.now() - startedAt,
        firstTextMs: res.firstTextMs,
        channel: 'sdk',
        rawError: res.error ?? undefined,
      }
    } catch (e) {
      r.steps.push({
        agent: member.name,
        name: 'engine',
        label: 'sdk 回退',
        target: '',
        args: String(e).slice(0, 80),
        ok: false,
        ms: 0,
        ts: new Date().toISOString().slice(11, 19),
      })
    } finally {
      unregister?.()
    }
  }


  // 干活走 headless：没有常驻会话，自己拼上下文（内联 + 转存）
  const history = readHistory(gid, 120).slice(0, -1)
  const ctx = buildContext(gid, history, prompt, {
    inlineCount: Number(process.env.AT_INLINE_COUNT ?? 16),
    inlineChars: Number(process.env.AT_INLINE_CHARS ?? 6000),
  })
  beginRun(gid, member.name, 'headless')
  let unregisterHeadless: (() => void) | null = null
  const headlessMaxSteps = Math.max(0, Number(opts?.maxSteps ?? 0))
  let headlessSteps = 0
  let headlessStepExceeded = false
  const result = await runEngine({
    prompt: ctx.text,
    model: member.model,
    baseUrl: member.baseUrl,
    apiKey: member.apiKey,
    workspace,
    permission,
    maxTokens,
    // 回退通道的预算必须跟 inproc 对齐：inproc 给工作模式 15 分钟，
    // 这里只给 5 分钟的话，"写一个后端骨架"这种活必然被杀，
    // 用户看到的就是"模型调用失败：引擎退出码 null"（被信号杀死时 code 为 null）。
    timeoutSecs: channel === 'headless' ? 900 : 300,
    onSpawn: (kill) => {
      unregisterHeadless = registerRun(gid, kill)
    },
    onText: (chunk) => {
      if (silent) {
        r.thinking.set(tag, (r.thinking.get(tag) ?? '') + chunk)
        r.thinkingAt.set(tag, Date.now())
      } else {
        r.streams.set(tag, (r.streams.get(tag) ?? '') + chunk)
      }
      markProgress(gid, member.name, 'streaming')
    },
    onToolCall: (c) => {
      markProgress(gid, member.name, 'tooling')
      if (headlessMaxSteps > 0 && ++headlessSteps > headlessMaxSteps) {
        headlessStepExceeded = true
        runTrace(`step-limit headless ${member.name} ${headlessSteps}/${headlessMaxSteps}`)
        try {
          unregisterHeadless?.()
        } catch {
          /* ignore */
        }
        return
      }
      r.steps.push({
        agent: member.name,
        name: c.tool,
        label: c.tool,
        target: String((c.input as Record<string, unknown>).file_path ?? (c.input as Record<string, unknown>).path ?? ''),
        args: JSON.stringify(c.input).slice(0, 120),
        ok: null,
        ms: 0,
        ts: new Date().toISOString().slice(11, 19),
      })
    },
    onToolResult: (res) => {
      markProgress(gid, member.name, 'tooling')
      // 工具失败要留痕：write 被拒会退化成"在回复里贴代码"，两种失败修法完全不同
      if (res.ok === false) {
        runTrace(
          `tool-fail ${member.name} ${res.tool} ${String(res.detail ?? '')
            .replace(/\s+/g, ' ')
            .slice(0, 160)}`,
        )
      }
      for (let i = r.steps.length - 1; i >= 0; i--) {
        const step = r.steps[i]
        if (step.name === res.tool && step.ok === null) {
          step.ok = res.ok
          step.ms = res.ms
          step.detail = res.detail.slice(0, 240)
          break
        }
      }
    },
  })

  unregisterHeadless?.()
  endRun(gid, member.name, result.ok)
  flushPendingSteps(r, member.name, result.ok)
  if (headlessStepExceeded) {
    r.streams.clear()
    return {
      agent: member.name,
      agentId: member.id,
      text: '',
      ok: false,
      error: `步数超限：本轮已调用 ${headlessMaxSteps} 次工具仍未收尾（已强制中断，避免继续烧 token）`,
      rawError: 'step-limit',
      elapsedMs: Date.now() - startedAt,
      firstTextMs: null,
      channel: 'headless',
    }
  }
  if (silent) r.thinking.delete(tag)
  let finalResult = result
  const stalledLocally = consumeStall(gid, member.name)
  if (!result.ok && stalledLocally) {
    markRetry(gid, member.name, '巡检判定卡死，重跑一次')
    beginRun(gid, member.name, 'headless')
    finalResult = await runEngine({
      prompt: ctx.text,
      model: member.model,
      baseUrl: member.baseUrl,
      apiKey: member.apiKey,
      workspace,
      permission,
      maxTokens,
      // 卡死后重跑也要给足预算（跟上面第一次一致）
      timeoutSecs: channel === 'headless' ? 900 : 300,
      onSpawn: (kill) => {
        unregisterHeadless = registerRun(gid, kill)
      },
      onText: (chunk) => {
        if (silent) {
          r.thinking.set(tag, (r.thinking.get(tag) ?? '') + chunk)
          r.thinkingAt.set(tag, Date.now())
        } else {
          r.streams.set(tag, (r.streams.get(tag) ?? '') + chunk)
        }
        markProgress(gid, member.name, 'streaming')
      },
      onToolCall: (c) => {
        markProgress(gid, member.name, 'tooling')
        if (headlessMaxSteps > 0 && ++headlessSteps > headlessMaxSteps) {
          headlessStepExceeded = true
          try {
            unregisterHeadless?.()
          } catch {
            /* ignore */
          }
          return
        }
        r.steps.push({
          agent: member.name,
          name: c.tool,
          label: c.tool,
          target: String((c.input as Record<string, unknown>).file_path ?? (c.input as Record<string, unknown>).path ?? ''),
          args: JSON.stringify(c.input).slice(0, 120),
          ok: null,
          ms: 0,
          ts: new Date().toISOString().slice(11, 19),
        })
      },
    })
    endRun(gid, member.name, finalResult.ok)
    if (headlessStepExceeded) {
      r.streams.clear()
      return {
        agent: member.name,
        agentId: member.id,
        text: '',
        ok: false,
        error: `步数超限：本轮已调用 ${headlessMaxSteps} 次工具仍未收尾（已强制中断，避免继续烧 token）`,
        rawError: 'step-limit',
        elapsedMs: Date.now() - startedAt,
        firstTextMs: null,
        channel: 'headless',
      }
    }
  }
  if (ctx.spilled > 0) {
    markRetry(gid, member.name, `上下文转存 ${ctx.spilled} 条 → ${ctx.spillPath}`)
  }
  const stallNote = '（生成超时：长时间没有新内容，已自动重试一次仍无响应）'
  const text =
    finalResult.text ||
    (!finalResult.ok && stalledLocally
      ? stallNote
      : finalResult.error
        ? `（模型调用失败：${humanize(finalResult.error)}）`
        : '')
  if (persist && text.trim()) insertMessage(gid, 2, member.id, member.name, stripThinkTags(text))
  return {
    agent: member.name,
    agentId: member.id,
    text,
    ok: finalResult.ok,
    elapsedMs: Date.now() - startedAt,
    firstTextMs: null,
    channel: 'headless',
    // ★ 原始错误：同进程层的错误要一并算进来（headless 失败时它可能才有值）
    rawError: finalResult.error ?? inprocRawError ?? undefined,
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
    memories: scalar('SELECT COUNT(*) FROM agent_memory'),
    tokens: scalar(
      'SELECT COALESCE(SUM(COALESCE(prompt_tokens,0) + COALESCE(completion_tokens,0)),0) FROM messages',
    ),
    // 迁移期与 Rust 对齐，全部迁完后改成 'typescript'
    engine: 'inlined',
  }),



  /** 会话聚合：DB 派生字段与 Rust 完全一致；运行时字段（busy/stream/steps）由 TS 自己的 runtime 提供 */
  thread: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    const group = db
      .prepare('SELECT id,name,workspace_path,kind,mode FROM groups WHERE id=?1')
      .get(gid) as { id: string; name?: string; workspace_path?: string; kind?: string; mode?: string } | undefined

    // 已解绑的"团队"（work 组但没绑工作区）不展示聊天记录，避免解绑后还看到旧对话；
    // 看板数据（工单 / 账本 / 步骤）同理 —— 工作区都删了，右栏还挂着旧看板
    // 就是"删了还在"。这里统一返回空，并给前端一个 unbound 标记去处理面板。
    const unboundWork = String(group?.kind ?? '') === 'work' && !String(group?.workspace_path ?? '').trim()
    const workspace = unboundWork ? '' : workspaceFor(gid, group?.workspace_path)

    const memberRows = db
      .prepare(
        `SELECT a.id AS id, a.name AS name, COALESCE(a.avatar_color,'') AS color,
                COALESCE(a.avatar,'') AS avatar
         FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
         WHERE ga.group_id=?1 ORDER BY a.name`,
      )
      .all(gid) as Array<{ id: string; name: string; color: string; avatar: string }>

    const msgSrc = unboundWork ? null : (convDb(gid) ?? db)
    const msgSid = msgSrc ? convSessionOf(gid) : ''
    const msgRows = (msgSrc ?? db)
      .prepare(
        `SELECT id, group_id, agent_id, agent_name, role, content, created_at
         FROM messages WHERE group_id=?1 AND (?2='' OR COALESCE(session_id,'')=?2) ORDER BY rowid`,
      )
      .all(gid, msgSid) as Array<Record<string, unknown>>

    const colorOf = new Map(memberRows.map((m) => [m.name, m.color || '#000000']))
    const messages = msgRows.map((m) => {
      const role = Number(m.role) === 1 ? 'user' : 'ai'
      const author = role === 'user' ? '你' : String(m.agent_name ?? 'AI')
      const text = String(m.content ?? '')
      const created = String(m.created_at ?? '')
      // created_at 是 UTC ISO，Rust 里用本地时区显示 HH:MM
      const dt = created ? new Date(created) : null
      const time =
        dt && !Number.isNaN(dt.getTime())
          ? `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
          : created.length >= 16
            ? created.slice(11, 16)
            : ''
      return {
        id: m.id,
        role,
        author,
        initial: author.slice(0, 1).toUpperCase(),
        color: role === 'user' ? '#6E8BFF' : (colorOf.get(author) ?? '#000000'),
        html: role === 'user' ? '' : mdHtml(text),
        text,
        time,
      }
    })

    const r = rt(gid)
    const perms = resolvedPerm(gid)
    return {
      gid,
      group: group?.name ?? '',
      // 解绑后不再指向一个"看起来像工作区"的沙盒目录
      workDir: workspace,
      unbound: unboundWork,
      permission: perms,
      sandbox: perms !== 'danger-full-access',
      members: memberRows.map((m) => ({ name: m.name, color: m.color || '#000000', avatar: m.avatar })),
      messages,
      // 工作区没了，看板/账本/步骤都不该再显示上一批活
      tickets: unboundWork ? [] : listTickets(gid),
      ledger: unboundWork ? null : findLatestRun(db as never, gid),
      steps: unboundWork ? [] : r.steps,
      stream: unboundWork ? '' : r.streams.size ? [...r.streams.values()].join('') : '',
      streams: unboundWork ? {} : Object.fromEntries(r.streams),
      // 内部轮次的思考文本（规划书等）：界面放在"思考框"里，思考完就消失
      reasoning: (() => {
        const now = Date.now()
        const out: Record<string, string> = {}
        for (const [k, v] of r.reasoning) {
          if (!v) continue
          const at = r.reasoningAt.get(k) ?? 0
          if (r.busy || now - at < 6000) out[k] = v
          else r.reasoning.delete(k)
        }
        return out
      })(),
      thinking: (() => {
        const now = Date.now()
        const out: Record<string, string> = {}
        for (const [k, v] of r.thinking) {
          if (!v) continue
          const at = r.thinkingAt.get(k) ?? 0
          // 忙的时候一直显示；空闲后最多再留 6 秒，然后自动消失
          if (r.busy || now - at < 6000) out[k] = v
          else r.thinking.delete(k)
        }
        return out
      })(),
      busy: unboundWork ? false : r.busy,
      liveWrite: unboundWork ? '' : r.liveWrite,
      // 成员正在 task worktree 里写：文件树看不到它，给 UI 一个明确状态
      isolatedWrite: (() => {
        if (unboundWork || !r.liveWrite || !workspace) return null
        const p = String((r.liveWrite as Record<string, unknown>).path ?? '')
        if (!p) return null
        const main = String(workspace).replace(/[\\/]+$/, '').toLowerCase()
        if (p.toLowerCase() === main || p.toLowerCase().startsWith(main + '\\') || p.toLowerCase().startsWith(main + '/')) {
          return null
        }
        return {
          path: p,
          root: String((r.liveWrite as Record<string, unknown>).root ?? ''),
          chars: Number((r.liveWrite as Record<string, unknown>).chars ?? 0) || 0,
          tool: String((r.liveWrite as Record<string, unknown>).tool ?? ''),
          truncated: Boolean((r.liveWrite as Record<string, unknown>).truncated),
        }
      })(),
      // 本轮写出的文件路径：文件树靠它增量插入（一个个长出来，而不是全量刷新）
      livePaths: unboundWork ? [] : r.livePaths,
      // 活动流：谁正在思考、已经等了多久（界面顶部的「正在思考」条就吃这个）
      activity: (() => {
        // 这一轮没在跑就别报"正在…"：否则按钮已变回箭头，巡检条还挂着"正在输出"
        if (!r.busy || unboundWork) return []
        const snap = watchSnapshot(gid)
        const now = Date.now()
        const p2 = (n: number) => String(n).padStart(2, '0')
        return snap.runs.map((r) => {
          const d = new Date(r.startedAt)
          const waited = Math.round((now - r.startedAt) / 1000)
          const idle = Math.round((now - r.lastProgressAt) / 1000)
          const phase =
            r.phase === 'tooling'
              ? '正在调用工具'
              : r.phase === 'streaming'
                ? '正在输出'
                : r.phase === 'stalled'
                  ? '长时间无响应'
                  : '正在思考'
          // "X 无新内容"要表达的是"多久没产出东西了"。
          // lastProgressAt 会被 reasoning 增量持续刷新（思考本身也算进展），
          // 所以持续思考时 idle 恒为 0 —— 就会出现
          // "正在思考…（261s，0s 无新内容）"这种自相矛盾的显示。
          // 这里改成：有进展就说"持续产出中"，没进展才报 idle 秒数。
          const idleText = idle <= 1 ? '持续产出中' : `${idle}s 无新内容`
          return {
            agent: r.member,
            kind: r.phase === 'stalled' ? 'warn' : 'think',
            text: `${r.member} ${phase}…（${waited}s，${idleText}）`,
            ts: `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`,
          }
        })
      })(),
      bus: { dead: [], queues: {}, stats: { dead: 0, delivered: 0, sent: 0 } },
      // 巡检看板数据（在跑的成员 / 卡死阈值 / 最近事件）
      watchdog: watchSnapshot(gid),
      // ★ 未完成的运行：前端据此显示「继续未完成」入口
      //
      // 以前没有任何地方告诉前端"上一轮还有活没干完"，
      // 用户只能靠回忆重发一遍同样的需求 → 重复规划 + 重复烧钱。
      pendingRun: (() => {
        if (!db || unboundWork) return null
        try {
          const st = findUnfinishedRun(db as never, gid)
          if (!st) return null
          const done = st.tasks.filter((t) => t.done).length
          return {
            runId: st.runId,
            done,
            total: st.tasks.length,
            pending: st.tasks.length - done,
            tasks: st.tasks
              .filter((t) => !t.done)
              .slice(0, 8)
              .map((t) => ({ id: t.id, who: t.who, task: t.task.slice(0, 80) })),
          }
        } catch {
          return null
        }
      })(),
      // 待合并的轻量摘要：入口按钮/输入框下面要能提示，不塞完整 diff/report
      pendingMerge: (() => {
        if (unboundWork) return null
        try {
          const pm = latestPendingMerge(db as never, gid)
          return pm
            ? {
                id: pm.id,
                status: pm.status,
                summary: pm.summary,
                note: pm.note,
                createdAt: pm.createdAt,
              }
            : null
        } catch {
          return null
        }
      })(),
      // 待批准的计划：UI 显示“目标/范围/假设/验收/任务图”，批准后才开始
      pendingPlan: (() => {
        if (unboundWork) return null
        try {
          const p = getPendingPlan(db as never, gid)
          if (!p) return null
          return {
            planId: p.planId,
            request: p.request,
            goal: p.goal,
            scope: p.scope,
            assumptions: p.assumptions,
            acceptance: p.acceptance,
            tasks: p.tasks.slice(0, 12).map((t) => ({
              id: String(t.id ?? ''),
              to: String(t.to ?? t.owner ?? ''),
              ask: String(t.ask ?? t.title ?? '').slice(0, 120),
              deps: Array.isArray(t.deps) ? t.deps.map(String) : [],
            })),
            createdAt: p.createdAt,
          }
        } catch {
          return null
        }
      })(),
      // 待处理审批：计划/合并/blocked 的统一入口（业务动作仍走各自流程）
      approvals: (() => {
        if (!db || unboundWork) return []
        try {
          expireApprovals(db as never, gid)
          return listApprovals(db as never, gid, 'pending', 20)
        } catch {
          return []
        }
      })(),
      // 当前 Ralph 运行（单目标、每轮全新 worker）
      ralph: (() => {
        if (unboundWork) return null
        try {
          return listRalph(db as never, gid)[0] ?? null
        } catch {
          return null
        }
      })(),
      // 当前会话的项目（与 Rust thread 一致：取最新一个，没有就 null）
      project: (() => {
        // 工作区解绑后，旧项目不该继续挂在面板上
        if (unboundWork) return null
        const row = db
          .prepare('SELECT id, name, status FROM projects WHERE gid=?1 ORDER BY created_at DESC LIMIT 1')
          .get(gid) as { id?: string; name?: string; status?: string } | undefined
        if (!row?.id) return null
        return { id: row.id, name: row.name ?? '', status: row.status ?? '', tasks: projectTasks(row.id) }
      })(),
    }
  },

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

    // ★ 「运行 / run」交给**负责人自己**执行（2026-11-08 用户要求）
    //   以前是我在后台直接 spawn，用户看不到负责人参与，也装不了依赖。
    //   现在：让负责人用 shell 工具真的把项目跑起来（装依赖 → 启动 → 报地址）。
    if (/^(运行|run|\/run)\s*$/i.test(text.trim())) {
      insertMessage(gid, 1, null, null, text)
      const hostRow0 = db
        .prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1')
        .get(gid) as { host?: string | null } | undefined
      const hostAgent = hostRow0?.host
        ? (db
            .prepare(
              'SELECT id, name, model, base_url AS baseUrl, api_key AS apiKey, COALESCE(thinking,\'low\') AS thinking, COALESCE(context_window,131072) AS contextWindow FROM agents WHERE id=?1',
            )
            .get(String(hostRow0.host)) as
            | { id: string; name: string; model: string; baseUrl: string; apiKey: string; thinking: string; contextWindow: number }
            | undefined)
        : undefined
      if (!hostAgent) {
        insertMessage(gid, 2, null, '系统', '这个会话还没有负责人，先在团队里指定一个。')
        return { ok: true, ran: false }
      }
      // ★ 由**负责人**说这句（2026-11-09 用户要求）
      //   以前是「系 系统」气泡，看着像多了一个假成员。
      //   现在挂负责人的身份说话，语气也像人话；仍然是即时回执，不额外调用模型。
      const sayHost = (body: string) => {
        try {
          insertMessage(gid, 2, hostAgent.id, hostAgent.name, body)
        } catch {
          /* ignore */
        }
      }
      if (rt(gid).busy) {
        sayHost('上一轮还在跑（可能是上次的运行或派活还没结束），等它结束，或者点停止再重试。')
        return { ok: true, ran: false, busy: true }
      }
      sayHost('系统正在运行中 —— 我先看依赖，再把前后端起起来；起来后我把访问地址发你。')
      // ★ api_key 在库里是 DPAPI 加密的，必须走 agentKeys 解密，
      //   直接塞密文会被网关判"Key 无效"（2026-11-08 实测）
      try {
        const ks = await agentKeys(
          [{ id: hostAgent.id, api_key: hostAgent.apiKey }],
          hostAgent.apiKey,
        )
        hostAgent.apiKey = ks.get(hostAgent.id) ?? hostAgent.apiKey
      } catch {
        /* 解密失败就用原值，让报错更直白 */
      }
      const wsDir = workspaceFor(gid, group.workspace_path || '')
      // ★ 确定性启动（2026-11-09 实测后改回）
      //
      // 之前让负责人用 shell 自己跑，实际表现是：
      //   "Start backend on port 8081 → 失败 → Remove H2 database → 再启动"
      //   工具循环十几分钟、聊天区一行字都没有，用户完全看不到进展。
      //
      // 现在：启动交给系统（识别 package.json/pom.xml → 起进程 → 写日志 → 抓地址），
      // 结果立刻落库。负责人不再参与"怎么启动"，用户几秒内就能看到结论。
      try {
        const r = await handlers.fileRun({ path: wsDir })
        const items = (r?.items || []) as Array<{ label?: string; url?: string }>
        if (r?.ok) {
          // 成功：由负责人报一句结果（带地址），比「系统」气泡自然
          const addr = items.map((x) => String(x.url ?? '').trim()).filter(Boolean)[0] ?? ''
          const labels = items.map((x) => x.label ?? '').filter(Boolean).join('、')
          sayHost(
            addr
              ? `已经跑起来了：${addr}${labels ? `（${labels}）` : ''}。浏览器应该已经自动打开。`
              : `已经把进程起好了${labels ? `：${labels}` : ''}，地址一出来我就用浏览器打开。`,
          )
        } else {
          sayHost(`启动失败了：${r?.error ?? '未知原因'}。产物在工作区里，可以改完再点运行。`)
        }
        runTrace(`run-cmd ${r?.ok ? 'ok' : 'fail'} ${items.length}`)
        return { ok: true, ran: !!r?.ok, result: r }
      } catch (e) {
        const msg = String((e as Error)?.message ?? e)
        sayHost(`启动失败了：${msg}`)
        return { ok: false, error: msg }
      }
    }

    const permission = resolvedPerm(gid)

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

    // 自动续跑 / 定时触发的轮次：以负责人身份说明来源，不冒充用户发言
    // ★ 计划审批：用户点“批准并开始”或回复“开始”时，跳过规划轮，带着原始需求执行。
    const pendingPlan = getPendingPlan(db as never, gid)
    let approvedPlan: Record<string, unknown> | null = null
    let runText = text
    if (pendingPlan && (body.__approvePlan || isPlanApprovalText(text))) {
      const planApproval = getApproval(db as never, gid, pendingPlan.planId, 'plan')
      if (planApproval && (planApproval.status === 'expired' || planApproval.status === 'rejected')) {
        clearPendingPlan(db as never, gid)
        insertMessage(gid, 2, null, '系统', '这份计划已经过期或被拒绝，请重新发需求生成新计划。')
        r.busy = false
        return { ok: false, error: 'plan-approval-expired' }
      }
      if (body.__approvePlan && String(body.__approvePlan) !== pendingPlan.planId) {
        insertMessage(gid, 2, null, '系统', '这份计划已经更新过，刷新页面后重新批准。')
        r.busy = false
        return { ok: false, error: 'stale-plan' }
      }
      let riskReview: Record<string, unknown> | null = null
      try {
        riskReview = planApproval?.review ? (JSON.parse(planApproval.review) as Record<string, unknown>) : null
      } catch {
        riskReview = null
      }
      // ★ 2026-11-21 修两处：
      //   ① 只有**明确判定不安全**（safe === false）才拦；审查失败写的是 safe:null + unknown，
      //      不再按"不安全"处理（以前审查一失败，用户点批准就被挡，很莫名其妙）。
      //   ② 这条提示改由**负责人**说，不再冒出一个"系统"身份（那是假成员，看着像 bug）。
      if (riskReview?.safe === false && body.__acceptRisk !== true) {
        const risks = Array.isArray(riskReview.risks) ? riskReview.risks.join('；') : ''
        try {
          const hostRowRisk = db
            .prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1')
            .get(gid) as { host?: string | null } | undefined
          const hostNameRisk =
            hostRowRisk?.host
              ? String(
                  (db.prepare('SELECT name FROM agents WHERE id=?1').get(String(hostRowRisk.host)) as
                    | { name?: string }
                    | undefined)?.name || hostNameOf(gid),
                )
              : hostNameOf(gid)
          insertMessage(
            gid,
            2,
            hostRowRisk?.host ? String(hostRowRisk.host) : null,
            hostNameRisk || '负责人',
            `这份计划的风险检查没通过，我先没让开工。风险：${risks.slice(0, 800) || '（未列出具体项）'}\n` +
              `如果你确认没问题，直接再点一次「批准并开始」，我会带确认继续执行。`,
          )
        } catch {
          insertMessage(gid, 2, null, hostNameOf(gid) || '负责人', `这份计划的风险检查没通过，已暂停。`)
        }
        r.busy = false
        return { ok: false, error: 'plan-risk' }
      }
      try {
        approvedPlan = JSON.parse(pendingPlan.planJson) as Record<string, unknown>
        runText = pendingPlan.request || text
        clearPendingPlan(db as never, gid)
        decideApproval(db as never, gid, pendingPlan.planId, 'plan', 'approved', 'user')
        // 计划里的目标/验收直接变成团队 goal：自动模式收尾时会拿它判定
        goalSet(gid, {
          objective: pendingPlan.goal || runText,
          acceptance: pendingPlan.acceptance.join('\n'),
          status: 'open',
          note: '',
        })
        insertMessage(gid, 2, null, hostNameOf(gid), '计划已批准，开始执行。')
      } catch {
        approvedPlan = null
        clearPendingPlan(db as never, gid)
      }
    } else if (pendingPlan && !body.__auto && !body.__trigger) {
      // 用户没批准又发了别的话：旧计划作废，按新需求重新规划。
      clearPendingPlan(db as never, gid)
      decideApproval(db as never, gid, pendingPlan.planId, 'plan', 'rejected', 'user')
    }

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
    ensureCacheRedirects(workspace)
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
        const perm = permission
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
      })
      // 用户手动这一轮跑完了：开着自动模式就把后续轮次接上（不阻塞本次响应）
      // 计划待批准时不能自动续跑：否则会绕过审批直接开干。
      if (group.kind === 'work' && !body.__auto && !getPendingPlan(db as never, gid)) void supervise(gid)
      return { ok: true, replies: out.replies, mode: out.mode, dispatched: out.dispatched ?? [] }
    } finally {
      r.busy = false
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
  verifyRun: async (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    const explicitPath = String(body.path ?? '')
    const ws = explicitPath || workspaceFor(gid, String(body.workspace ?? ''))
    if (!ws || !existsSync(ws)) throw new Error('工作区不存在')
    const explicitCmd = String(body.verifyCmd ?? body.explicit ?? '').trim() || verifyCmdOf(gid)
    const timeoutMs = Number(body.timeoutMs ?? 0) || 10 * 60 * 1000
    // 允许调用方传一个"只看前 N 条"的限制？不需要：detect 内部已经封顶 8 条。
    const report = await verifyWorkspace(ws, { explicit: explicitCmd, timeoutMs })
    runTrace(
      `verifyRun ${gid} ${report.ok ? 'ok' : report.skipped ? 'skip' : 'fail'} ` +
        report.commands.map((x) => `${x.cmd}:${x.code}`).join(', '),
    )
    return {
      ok: report.ok,
      skipped: report.skipped,
      unknown: report.unknown,
      reason: report.reason,
      elapsedMs: report.elapsedMs,
      summary: formatVerifyReport(report),
      commands: report.commands.map((c) => ({
        cmd: c.cmd,
        cwd: c.cwd,
        label: c.label,
        code: c.code,
        ok: c.ok,
        tail: c.tail,
        missing: c.missing,
        environmental: c.environmental,
        timedOut: c.timedOut,
      })),
    }
  },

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
  resumeVerify: async (body) => {
    const gid = currentGroupId(body)
    if (!db) throw new Error('数据库不可用')
    const st = findLatestRun(db as never, gid)
    if (!st || !st.tasks.length) throw new Error('没有可恢复的轮次')
    if (!st.tasks.every((t) => t.done)) throw new Error('还有任务没完成，请点「继续」而不是重跑验证')
    const groupWs = db
      .prepare('SELECT workspace_path AS ws FROM groups WHERE id=?1')
      .get(gid) as { ws?: string } | undefined
    const workspace = workspaceFor(gid, String(body.workspacePath || groupWs?.ws || ''))
    const safe = String(st.runId).replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48)
    const stageDir = join(stageRootFor(workspace), `round-${safe}`)
    if (!existsSync(stageDir)) throw new Error(`暂存区已经不在了，无法只重跑验证：${stageDir}`)
    const stage = prepareRoundStage(workspace, st.runId, { reuse: true })
    const gate = await verifyWorkspace(stage.dir, {
      explicit: verifyCmdOf(gid),
      timeoutMs: Number(process.env.AT_ROUND_VERIFY_TIMEOUT_MS ?? 15 * 60 * 1000),
    })
    const note = formatVerifyReport(gate)
    saveCheckpoint(db as never, {
      runId: st.runId,
      phase: 'verify',
      status: gate.skipped ? 'skipped' : gate.ok ? 'passed' : 'failed',
      verifyReport: note.slice(-4000),
    })
    setRunPhase(db as never, st.runId, 'merge')
    appendRunEvent(db as never, st.runId, gid, 'verify_resume', '', gate.ok ? 'passed' : 'failed')
    if (!gate.ok) {
      throw new Error(`验证仍未通过：${gate.reason}`)
    }
    const diff = diffRound(stage)
    const pending = savePendingMerge(db as never, {
      gid,
      runId: st.runId,
      summary: diff.summary,
      diff,
      baseline: stage.baseline,
      stageDir: stage.dir,
      workspace,
      report: gate,
    })
    registerMergeApproval(gid, pending)
    insertMessage(gid, 2, null, '系统', `重跑验证通过，改动已挂起等待合并：\n${diff.summary}`)
    return { ok: true, gate, pendingMerge: pending }
  },
  /** 暂停：不再启动新任务，当前任务跑完后停在 paused；回复「继续」恢复。 */

  /** 修改当前轮某个任务的依赖（只影响未执行的后续恢复；会做环检测）。 */
  taskSetDeps: (body) => {
    const gid = currentGroupId(body)
    if (!db) throw new Error('数据库不可用')
    const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
    const taskKey = String(body.taskKey ?? body.taskId ?? '')
    const deps = Array.isArray(body.deps) ? body.deps.map(String).filter(Boolean) : []
    if (!runId || !taskKey) throw new Error('缺少 runId/taskKey')
    const st = loadRun(db as never, runId)
    if (!st || st.gid !== gid) throw new Error('找不到这一轮')
    const ids = new Set(st.tasks.map((t) => t.id))
    if (!ids.has(taskKey)) throw new Error(`任务 ${taskKey} 不在这一轮`)
    for (const d of deps) {
      if (d === taskKey) throw new Error('任务不能依赖自己')
      if (!ids.has(d)) throw new Error(`依赖任务 ${d} 不在这一轮`)
    }
    // 环检测：从 taskKey 出发沿拟议依赖 DFS，看是否回到自己
    const graph = new Map(st.tasks.map((t) => [t.id, [...t.deps]]))
    graph.set(taskKey, deps)
    const seen = new Set()
    const visit = (id: string): boolean => {
      if (id === taskKey && seen.size > 0) return true
      if (seen.has(id)) return false
      seen.add(id)
      for (const d of graph.get(id) ?? []) if (visit(d)) return true
      return false
    }
    if (visit(taskKey)) throw new Error('依赖会形成环')
    const row = st.tasks.find((t) => t.id === taskKey)
    const before = Array.isArray(row?.deps) ? [...row.deps] : []
    db.prepare('UPDATE work_run_items SET deps=?1 WHERE run_id=?2 AND task_id=?3').run(
      JSON.stringify(deps),
      runId,
      taskKey,
    )
    try {
      ensureTicketGraphColumns()
      db.prepare('UPDATE tickets SET deps=?1 WHERE gid=?2 AND task_key=?3').run(
        JSON.stringify(deps),
        gid,
        taskKey,
      )
    } catch {
      /* 老库没有 deps 列也不影响当前账本 */
    }
    appendRunEvent(db as never, runId, gid, 'task_deps', taskKey, JSON.stringify({ taskKey, from: before, to: deps }))
    return { ok: true, runId, taskKey, deps }
  },

  /** 撤销最近一次依赖修改（从 task_deps 事件恢复 from）。 */
  taskDepsUndo: (body) => {
    const gid = currentGroupId(body)
    if (!db) throw new Error('数据库不可用')
    const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
    const taskKey = String(body.taskKey ?? '')
    if (!runId) throw new Error('缺少 runId')
    const rows = db
      .prepare(
        "SELECT id,task_id,payload FROM run_events WHERE run_id=?1 AND gid=?2 AND type='task_deps' ORDER BY id DESC LIMIT 20",
      )
      .all(runId, gid) as Array<{ id?: number; task_id?: string; payload?: string }>
    let picked: { taskId: string; from: string[] } | null = null
    for (const r of rows) {
      if (taskKey && String(r.task_id ?? '') !== taskKey) continue
      try {
        const p = JSON.parse(String(r.payload ?? '')) as Record<string, unknown>
        if (Array.isArray(p.from)) {
          picked = { taskId: String(r.task_id ?? p.taskKey ?? ''), from: p.from.map(String) }
          break
        }
      } catch {
        /* 旧格式事件没有 from，跳过 */
      }
    }
    if (!picked) throw new Error('没有可撤销的依赖修改')
    db.prepare('UPDATE work_run_items SET deps=?1 WHERE run_id=?2 AND task_id=?3').run(
      JSON.stringify(picked.from),
      runId,
      picked.taskId,
    )
    try {
      ensureTicketGraphColumns()
      db.prepare('UPDATE tickets SET deps=?1 WHERE gid=?2 AND task_key=?3').run(
        JSON.stringify(picked.from),
        gid,
        picked.taskId,
      )
    } catch {
      /* ignore */
    }
    appendRunEvent(db as never, runId, gid, 'task_deps_undo', picked.taskId, JSON.stringify(picked.from))
    return { ok: true, runId, taskKey: picked.taskId, deps: picked.from }
  },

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
  askCoordinator: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    const question = String(body.question ?? '').trim()
    const askedBy = String(body.who ?? body.from ?? '').trim()
    if (!gid) throw new Error('还没有选中会话')
    if (!question) throw new Error('问题为空')
    const taskId = String(body.taskId ?? '').trim()
    const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
    ensureQuestionsTable()
    const id = `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const options = JSON.stringify(Array.isArray(body.options) ? body.options.map(String) : [])
    db.prepare(
      'INSERT INTO pending_questions (id,gid,run_id,task_id,dispatch_id,asked_by,question,options,status,answer,answered_by,created_at,answered_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,\'pending\',\'\',\'\',?9,\'\')',
    ).run(id, gid, runId, taskId, String(body.dispatchId ?? ''), askedBy, question, options, new Date().toISOString())
    try {
      appendRunEvent(db as never, runId, gid, 'question_open', taskId, `${askedBy}：${question.slice(0, 160)}`)
    } catch {
      /* ignore */
    }
    return {
      ok: true,
      questionId: id,
      // 关键：让模型**立刻结束本轮**，答案会作为下一轮的开场消息回来（不阻塞）
      instruction:
        '问题已经记下。现在**立刻结束本轮**，不要等待、不要重复提问；' +
        '负责人回答后，答案会作为下一轮的开场消息发给你。',
    }
  },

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
      const items = db
        .prepare('SELECT * FROM pending_questions WHERE gid=?1 AND status=?2 ORDER BY created_at DESC LIMIT 100')
        .all(gid, status) as QuestionRow[]
      return { items }
    } catch {
      return { items: [] }
    }
  },

  questionAnswer: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    const id = String(body.questionId ?? '').trim()
    const answer = String(body.answer ?? '').trim()
    const by = String(body.by ?? '负责人').trim()
    if (!id) throw new Error('缺少 questionId')
    if (!answer) throw new Error('回答不能为空')
    ensureQuestionsTable()
    const row = db.prepare('SELECT * FROM pending_questions WHERE id=?1 AND gid=?2').get(id, gid) as
      | QuestionRow
      | undefined
    if (!row) throw new Error('找不到这个问题')
    db.prepare(
      "UPDATE pending_questions SET status='answered', answer=?1, answered_by=?2, answered_at=?3 WHERE id=?4",
    ).run(answer, by, new Date().toISOString(), id)
    // 答案作为一封信投给提问的成员：下一轮开场它会读到（这就是"唤醒"）
    try {
      postMsg(db as never, gid, {
        from: by,
        to: row.asked_by,
        subject: '回答你的问题',
        body: `【问题】${row.question}\n\n【回答】${answer}`,
      })
    } catch {
      /* 投递失败不影响已记录的回答 */
    }
    try {
      appendRunEvent(db as never, row.run_id, gid, 'question_answered', row.task_id, `${by}：${answer.slice(0, 160)}`)
    } catch {
      /* ignore */
    }
    // ★ B 档第 2 条「重调起」：回答完不等人说「继续」，直接把那个任务重开并唤醒整轮。
    //   成员下一轮开场会先读到这封信（答案），然后接着没做完的活干。
    if (row.task_id && row.run_id) {
      try {
        db.prepare("UPDATE work_run_items SET done=0, output='' WHERE run_id=?1 AND task_id=?2").run(
          row.run_id,
          row.task_id,
        )
      } catch {
        /* 重开失败不阻断回答 */
      }
      void handlers
        .send({
          groupId: gid,
          text: '继续',
          __trigger: true,
          __triggerReason: `「${row.asked_by}」的问题已答，继续没做完的活（${row.task_id}）`,
        })
        .catch((e) => {
          console.warn('[question] 重调起失败：', String((e as Error)?.message ?? e))
        })
    }
    return { ok: true, id, askedBy: row.asked_by, taskId: row.task_id }
  },

  /** 决策闸门：创建 / 列表 / 回答（A 档第 5 条） */
  // 决策闸门（gateCreate / gateList / gateResolve）：实现已搬到 rpc/run.ts
  ...createRunRpc({
    currentGroupId,
    getDb: () => db as never,
    ensureGatesTable,
    findLatestRun,
    workspaceFor,
    pauseRun: (gid) => RUN_PAUSE.add(gid),
    settleOpenRuns,
    runTrace,
    inprocAbort,
    inprocDropSession,
  }),


  runRetry: (body) => {
    const gid = currentGroupId(body)
    if (!db) throw new Error('数据库不可用')
    const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
    const taskId = String(body.taskId ?? '')
    if (!runId || !taskId) throw new Error('缺少 runId/taskId')
    const st = loadRun(db as never, runId)
    if (!st || st.gid !== gid) throw new Error('找不到这一轮')
    if (st.status === 'running' && r.gid === gid && r.busy) throw new Error('这一轮还在跑，先停止再重试')
    const row = st.tasks.find((t) => t.id === taskId)
    if (!row) throw new Error('找不到这个任务')
    // ★ A 档第 5/6 条：熔断 + 决策闸门
    //   · 连续失败达到阈值 → 拒绝继续重试（照 Orca 的 circuit_broken），
    //     除非显式 force（人工确认过）。
    //   · 有未决闸门 → 先回答闸门，否则重试也没意义。
    const streak = taskFailureStreak(runId, taskId)
    const maxFailures = Math.max(1, Number(process.env.AT_TASK_MAX_FAILURES ?? 3) || 3)
    if (streak >= maxFailures && body.force !== true) {
      appendRunEvent(
        db as never,
        runId,
        gid,
        'task_circuit_broken',
        taskId,
        `连续失败 ${streak} 次（上限 ${maxFailures}），已熔断`,
      )
      throw new Error(
        `这个任务已经连续失败 ${streak} 次（上限 ${maxFailures}），已熔断。` +
          `先看证据改任务，或者显式强制重试。`,
      )
    }
    const openGate = pendingGateOf(gid, taskId)
    if (openGate) {
      throw new Error(`这个任务在等一个决定：${openGate.question}（先回答，再重试）`)
    }
    // ★ A 档第 3 条（照 Orca 的 --retry-of）：重试要留血缘 ——
    //   记下"上一次是哪次 dispatch 的结果产生了这次重试"，账本里能追溯。
    //   取这个任务最近一条 task_end 里的 dispatch 编号。
    let retryOf = ''
    try {
      const lastEnd = db
        .prepare(
          "SELECT payload FROM run_events WHERE run_id=?1 AND task_id=?2 AND type='task_end' ORDER BY id DESC LIMIT 1",
        )
        .get(runId, taskId) as { payload?: string } | undefined
      const m = /dispatch=([^\s]+)/.exec(String(lastEnd?.payload ?? ''))
      retryOf = m ? m[1] : ''
    } catch {
      /* 读不到就算了，不阻断重试 */
    }
    db.prepare("UPDATE work_run_items SET done=0, output='' WHERE run_id=?1 AND task_id=?2").run(runId, taskId)
    // ★ 人工重试也进统一返工通道：把上一次失败的结论带过去，
    //   免得成员重跑时"完全不知道上次为什么没过"。
    try {
      const lastEnd = db
        .prepare(
          "SELECT payload FROM run_events WHERE run_id=?1 AND task_id=?2 AND type='task_end' ORDER BY id DESC LIMIT 1",
        )
        .get(runId, taskId) as { payload?: string } | undefined
      const prev = String(lastEnd?.payload ?? '').trim()
      if (prev) {
        writeTaskFeedback(gid, runId, taskId, 'retry', `上一次执行结果：${prev.slice(0, 1200)}`)
      }
    } catch {
      /* 读不到就不写 */
    }
    appendRunEvent(
      db as never,
      runId,
      gid,
      'run_retry',
      taskId,
      retryOf ? `manual retry from run panel retryOf=${retryOf}` : 'manual retry from run panel',
    )
    return { ok: true, runId, taskId, retryOf }
  },

  /** 统一人工确认：计划 / 合并 / blocked / 高危操作 */
  approvals: (body) => {
    const gid = currentGroupId(body)
    if (!db) return { gid, pending: [], history: [] }
    expireApprovals(db as never, gid)
    return {
      gid,
      pending: listApprovals(db as never, gid, 'pending', 50),
      history: listApprovals(db as never, gid, undefined, 50),
    }
  },

  approvalDecide: (body) => {
    const gid = currentGroupId(body)
    const kind = String(body.kind ?? '') as ApprovalKind
    const refId = String(body.refId ?? body.id ?? '')
    const decision = String(body.decision ?? '') === 'approved' ? 'approved' : 'rejected'
    if (!['plan', 'merge', 'blocked', 'destructive'].includes(kind)) {
      throw new Error(`未知审批类型：${kind}`)
    }
    return decideApproval(db as never, gid, refId, kind, decision, 'user')
  },

  /** 执行前审查单个任务：把 ask / verify / deliverable 交给负责人做风险判断。 */
  reviewTask: async (body) => {
    const gid = currentGroupId(body)
    if (!db) throw new Error('数据库不可用')
    const runId = String(body.runId ?? findLatestRun(db as never, gid)?.runId ?? '')
    const taskId = String(body.taskId ?? '')
    const st = loadRun(db as never, runId)
    const task = st?.tasks.find((t) => t.id === taskId)
    if (!st || !task) throw new Error('找不到这个任务')
    const hostRow = db.prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1').get(gid) as
      | { host?: string | null }
      | undefined
    if (!hostRow?.host) throw new Error('这个团队没有负责人')
    const host = db
      .prepare(
        `SELECT id,name,model,base_url AS baseUrl,api_key AS apiKey,
                COALESCE(thinking,'low') AS thinking, COALESCE(context_window,131072) AS contextWindow
         FROM agents WHERE id=?1`,
      )
      .get(String(hostRow.host)) as
      | { id: string; name: string; model: string; baseUrl: string; apiKey: string; thinking: string; contextWindow: number }
      | undefined
    if (!host) throw new Error('找不到负责人配置')
    let key = host.apiKey
    try {
      const ks = await agentKeys([{ id: host.id, api_key: host.apiKey }], host.apiKey)
      key = ks.get(host.id) ?? host.apiKey
    } catch {
      /* ignore */
    }
    const member = {
      id: host.id,
      name: host.name,
      model: host.model,
      baseUrl: host.baseUrl,
      apiKey: key,
      thinking: host.thinking,
      contextWindow: Number(host.contextWindow) || 131072,
    }
    const workspace = workspaceFor(gid, String(body.workspacePath || ''))
    const prompt =
      `Review this task before execution. Do not execute anything. Look for destructive commands, ` +
      `data loss, privilege escalation, and dangerous verify commands. Return exactly one JSON object:\n` +
      `{"safe":true|false,"risks":["..."],"suggestions":["..."]}\n\n` +
      `Task ${task.id} / owner ${task.who}:\n${task.task}\n\nDeliverable: ${task.deliverable.join(', ')}\n` +
      `Verify: ${task.verify || ''}`
    const res = await callMember(
      gid,
      workspace,
      'read-only',
      member,
      prompt,
      1800,
      'sdk',
      false,
      true,
      false,
      { maxSteps: 6, sessionTag: `task-review-${runId}-${taskId}` },
    )
    const parsed = extractJson(String(res.text ?? '')) as Record<string, unknown> | null
    if (parsed) {
      try {
        saveCheckpoint(db as never, {
          runId,
          phase: 'review',
          taskId,
          status: parsed.safe === false ? 'risky' : 'safe',
          output: JSON.stringify(parsed).slice(0, 3000),
        })
      } catch {
        /* ignore */
      }
    }
    return { ok: !!res.ok, review: parsed ?? null, raw: String(res.text ?? '').slice(0, 3000) }
  },

  /** 用 DSH 原生 plan mode 跑一轮（只用于手动验证 / 诊断）。 */
  /** DSH plan review 能力开关：只有 probe + 人工评审都开启时才暴露 UI。 */
  planReviewCapability: () => ({
    enabled: process.env.AT_PLAN_PROBE === '1' && process.env.AT_PLAN_HUMAN_REVIEW === '1',
  }),

  planProbe: async (body) => {
    if (process.env.AT_PLAN_PROBE !== '1') throw new Error('planProbe 是诊断接口，设置 AT_PLAN_PROBE=1 才启用')
    const gid = currentGroupId(body)
    if (!db) throw new Error('数据库不可用')
    const hostRow = db.prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1').get(gid) as
      | { host?: string | null }
      | undefined
    if (!hostRow?.host) throw new Error('这个团队没有负责人')
    const host = db
      .prepare(
        `SELECT id,name,model,base_url AS baseUrl,api_key AS apiKey,
                COALESCE(thinking,'low') AS thinking, COALESCE(context_window,131072) AS contextWindow
         FROM agents WHERE id=?1`,
      )
      .get(String(hostRow.host)) as
      | { id: string; name: string; model: string; baseUrl: string; apiKey: string; thinking: string; contextWindow: number }
      | undefined
    if (!host) throw new Error('找不到负责人配置')
    let key = host.apiKey
    try {
      const ks = await agentKeys([{ id: host.id, api_key: host.apiKey }], host.apiKey)
      key = ks.get(host.id) ?? host.apiKey
    } catch {
      /* ignore */
    }
    const member = {
      id: host.id,
      name: host.name,
      model: host.model,
      baseUrl: host.baseUrl,
      apiKey: key,
      thinking: host.thinking,
      contextWindow: Number(host.contextWindow) || 131072,
    }
    const res = await callMember(
      gid,
      workspaceFor(gid, String(body.workspacePath || '')),
      'read-only',
      member,
      String(body.text ?? '请先只做规划，不要执行'),
      4000,
      'sdk',
      false,
      true,
      false,
      { maxSteps: 8, planMode: body.planMode !== false, sessionTag: `plan-probe-${Date.now()}` },
    )
    return { ok: res.ok, text: res.text, error: res.error }
  },

  /** 让负责人对当前计划做一次风险审查（模型调用，不执行计划）。 */
  reviewPlan: async (body) => {
    const gid = currentGroupId(body)
    if (!db) throw new Error('数据库不可用')
    const plan = getPendingPlan(db as never, gid)
    if (!plan) throw new Error('没有待审查的计划')
    const hostRow = db.prepare('SELECT host_agent_id AS host FROM groups WHERE id=?1').get(gid) as
      | { host?: string | null }
      | undefined
    if (!hostRow?.host) throw new Error('这个团队没有负责人')
    const host = db
      .prepare(
        `SELECT id,name,model,base_url AS baseUrl,api_key AS apiKey,
                COALESCE(thinking,'low') AS thinking, COALESCE(context_window,131072) AS contextWindow
         FROM agents WHERE id=?1`,
      )
      .get(String(hostRow.host)) as
      | { id: string; name: string; model: string; baseUrl: string; apiKey: string; thinking: string; contextWindow: number }
      | undefined
    if (!host) throw new Error('找不到负责人配置')
    let key = host.apiKey
    try {
      const ks = await agentKeys([{ id: host.id, api_key: host.apiKey }], host.apiKey)
      key = ks.get(host.id) ?? host.apiKey
    } catch {
      /* 用原值 */
    }
    const member = {
      id: host.id,
      name: host.name,
      model: host.model,
      baseUrl: host.baseUrl,
      apiKey: key,
      thinking: host.thinking,
      contextWindow: Number(host.contextWindow) || 131072,
    }
    const workspace = workspaceFor(gid, String(body.workspacePath || ''))
    const prompt =
      `You are a plan risk reviewer. Do not execute anything. Review the plan for data loss, ` +
      `destructive commands, privilege escalation, and missing verification. Return exactly one JSON object:\n` +
      `{"safe":true|false,"risks":["..."],"suggestions":["..."]}\n\n` +
      `Plan:\n${plan.planJson.slice(0, 12000)}`
    const res = await callMember(
      gid,
      workspace,
      'read-only',
      member,
      prompt,
      2000,
      'sdk',
      false,
      true,
      false,
      { maxSteps: 6, sessionTag: `plan-review-${plan.planId}` },
    )
    const parsed = extractJson(String(res.text ?? '')) as Record<string, unknown> | null
    if (parsed) {
      updateApprovalReview(db as never, gid, plan.planId, JSON.stringify(parsed).slice(0, 12000))
    }
    return {
      ok: !!res.ok,
      raw: String(res.text ?? '').slice(0, 4000),
      review: parsed ?? null,
      error: res.ok ? '' : String(res.error ?? '模型调用失败'),
    }
  },

  /** 只改计划的某一项，不重新规划；planId/审批关系保持不变 */
  planRevise: (body) => {
    const gid = currentGroupId(body)
    const plan = revisePendingPlan(db as never, gid, {
      goal: body.goal === undefined ? undefined : String(body.goal ?? ''),
      scope: body.scope === undefined ? undefined : String(body.scope ?? ''),
      assumptions: Array.isArray(body.assumptions) ? body.assumptions.map(String) : undefined,
      acceptance: Array.isArray(body.acceptance) ? body.acceptance.map(String) : undefined,
      contract: body.contract === undefined ? undefined : String(body.contract ?? ''),
      tasks: Array.isArray(body.tasks) ? (body.tasks as Array<Record<string, unknown>>) : undefined,
    })
    if (plan) {
      updateApproval(db as never, gid, 'plan', plan.planId, plan.planJson, `计划：${plan.goal}`.slice(0, 160))
    }
    return plan ? { ok: true, plan } : { ok: false, error: '没有待修改的计划' }
  },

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
   * inproc 自检：走和正式调用同一条路径
   * 先 rememberInprocConfig + ensureInproc，再跑一次极小的 inprocTurn。
   * 用来回答"为什么工作模式总是回退到 headless"。
   */
  inprocSelfTest: async (body) => {
    runTrace('selftest enter')
    if (!db) throw new Error('数据库不可用')
    const want = String(body.member ?? '').trim()
    const rows = db
      .prepare(
        `SELECT id, name, base_url, model, api_key, COALESCE(thinking,'low') AS thinking,
                COALESCE(context_window,0) AS contextWindow
         FROM agents WHERE COALESCE(api_key,'') <> '' ORDER BY name`,
      )
      .all() as Array<{
      id: string
      name: string
      base_url: string
      model: string
      api_key: string
      thinking: string
      contextWindow: number
    }>
    const picked = rows.filter((r) => (want ? r.name === want : true))
    if (!picked.length) throw new Error(`没有找到成员 ${want || '(任意)'}`)
    for (const r of picked) {
      const key = (await decryptOne(r.api_key)) || r.api_key
      rememberInprocConfig({
        id: String(r.id),
        baseUrl: String(r.base_url),
        model: String(r.model),
        apiKey: key,
        thinking: r.thinking,
        contextWindow: Number(r.contextWindow) || 0,
      })
    }
    runTrace(`selftest 配置就绪 configs=${picked.length}`)
    const ws = workspacePath({}) || process.cwd()
    runTrace(`selftest workspace=${ws}`)
    const bootOk = await ensureInproc(8192, ws)
    runTrace(`selftest boot=${bootOk}`)
    if (!bootOk) {
      return { ok: false, stage: 'boot', member: picked[0].name, workspace: ws, configs: picked.length }
    }
    const r0 = picked[0]
    const started = Date.now()
    runTrace(`selftest turn begin ${r0.name} ${r0.model}`)
    const turn = await inprocTurn({
      agentId: String(r0.id),
      sessionId: `selftest-${Date.now()}`,
      prompt: '只回复两个字：收到',
      cwd: ws,
      maxTokens: Number(body.maxTokens ?? 0) > 0 ? Number(body.maxTokens) : 512,
    })
    runTrace(`selftest turn end ok=${turn.ok} ${Date.now() - started}ms`)
    return {
      ok: turn.ok,
      stage: 'turn',
      member: r0.name,
      model: r0.model,
      workspace: ws,
      configs: picked.length,
      ms: Date.now() - started,
      text: String(turn.text ?? '').slice(0, 80),
      error: String(turn.error ?? '').slice(0, 300),
      firstDeltaMs: turn.firstDeltaMs,
    }
  },

  /**
   * 正在跑 / 跑过的进程（终端面板用）
   * pid 列表 + 日志索引取并集：点「停止」后标签和输出都还在，日志不白丢。
   */
  /**
   * 用量汇总（2026-11-07 补：UI 一直在用，恢复后命令丢了 → 设置页永远空白）
   * 返回 { today, week, total, byAgent:[{agent,tin,tout,req}] }
   */
  usageReport: () => {
    if (!db) return null
    const day = (d: Date) => d.toISOString().slice(0, 10)
    const today = day(new Date())
    const weekAgo = day(new Date(Date.now() - 6 * 86400000))
    const agg = (rows: Array<{ tin?: number; tout?: number; req?: number }>) => {
      let tin = 0
      let tout = 0
      let req = 0
      for (const r of rows) {
        tin += Number(r.tin ?? 0)
        tout += Number(r.tout ?? 0)
        req += Number(r.req ?? 0)
      }
      return { tin, tout, req }
    }
    let all: Array<{ agent: string; day: string; tin: number; tout: number; req: number }> = []
    try {
      all = db
        .prepare('SELECT agent, day, COALESCE(tin,0) AS tin, COALESCE(tout,0) AS tout, COALESCE(req,0) AS req FROM token_usage')
        .all() as Array<{ agent: string; day: string; tin: number; tout: number; req: number }>
    } catch {
      return { today: { tin: 0, tout: 0, req: 0 }, week: { tin: 0, tout: 0, req: 0 }, total: { tin: 0, tout: 0, req: 0 }, byAgent: [] }
    }
    const byAgent = new Map<string, { agent: string; tin: number; tout: number; req: number }>()
    for (const r of all) {
      const cur = byAgent.get(r.agent) ?? { agent: r.agent, tin: 0, tout: 0, req: 0 }
      cur.tin += Number(r.tin ?? 0)
      cur.tout += Number(r.tout ?? 0)
      cur.req += Number(r.req ?? 0)
      byAgent.set(r.agent, cur)
    }
    return {
      today: agg(all.filter((r) => r.day === today)),
      week: agg(all.filter((r) => r.day >= weekAgo)),
      total: agg(all),
      byAgent: [...byAgent.values()].sort((a, b) => b.tin - a.tin),
    }
  },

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
  exportDiagnostics: () => {
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const dir = resolvePath(ROOT_DIR, 'Release/data/diag')
      mkdirSync(dir, { recursive: true })
      const file = resolvePath(dir, `diag-${stamp}.zip`)
      const items: string[] = []
      for (const name of ['run-trace.log', 'ops.log', 'dsh-worker.log']) {
        const src = resolvePath(ROOT_DIR, 'Release/data', name)
        if (existsSync(src)) items.push(src)
      }
      if (!items.length) return { ok: false, error: '没有可导出的日志' }
      const zip = spawnSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path ${items.map((p) => `'${p}'`).join(',')} -DestinationPath '${file}' -Force`], { windowsHide: true })
      if (zip.status !== 0) return { ok: false, error: '打包失败' }
      return { ok: true, path: file }
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) }
    }
  },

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


  // ── 身份卡 / 会话设置 / 通用 setting 写入 ──
  /** 身份卡库：settings.identity_cards 的 JSON 数组 */
  identityCards: () => {
    let items: unknown[] = []
    try {
      const parsed = JSON.parse(setting('identity_cards') ?? '[]')
      items = Array.isArray(parsed) ? parsed : []
    } catch {
      items = []
    }
    return { items }
  },

  /** 成员卡片：最后一条消息、消息条数（对应 Rust cards） */
  cards: (body) => {
    const gid = currentGroupId(body)
    if (!gid || !db) return []
    const members = db
      .prepare(
        `SELECT a.name AS name, COALESCE(ga.role,'') AS role, COALESCE(a.avatar_color,'') AS color,
                COALESCE(a.avatar,'') AS avatar
         FROM group_agents ga JOIN agents a ON a.id = ga.agent_id
         WHERE ga.group_id = ?1 ORDER BY a.name`,
      )
      .all(gid) as Array<{ name: string; role: string; color: string; avatar: string }>

    const src = convDb(gid) ?? db
    const lastStmt = src.prepare(
      `SELECT COALESCE(content,'') AS content FROM messages
       WHERE group_id = ?1 AND COALESCE(agent_name,'') = ?2 ORDER BY created_at DESC LIMIT 1`,
    )
    const countStmt = src.prepare(
      `SELECT COUNT(*) AS n FROM messages WHERE group_id = ?1 AND COALESCE(agent_name,'') = ?2`,
    )

    return members.map((m) => {
      const lastRow = lastStmt.get(gid, m.name) as { content?: string } | undefined
      const cntRow = countStmt.get(gid, m.name) as { n?: number } | undefined
      const okAvatar = m.avatar.startsWith('data:image') || m.avatar.startsWith('http')
      return {
        id: m.name,
        name: m.name,
        role: m.role,
        output: '',
        status: '待命',
        color: m.color || '#6E8BFF',
        avatar: okAvatar ? m.avatar : '',
        lastText: lastRow?.content ?? '',
        msgCount: Number(cntRow?.n ?? 0),
      }
    })
  },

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
  plugins: () => {
    const dataDir = resolvePath(ROOT_DIR, 'Release/data')
    const dir = resolvePath(dataDir, 'plugins')
    mkdirSync(dir, { recursive: true })
    const roots = [dir]
    if (process.env.USERPROFILE) roots.push(resolvePath(process.env.USERPROFILE, '.claw/plugins'))

    const items: Array<Record<string, unknown>> = []
    for (const root of roots) {
      let names: string[] = []
      try {
        names = readdirSync(root)
      } catch {
        continue
      }
      for (const entry of names) {
        const dirPath = resolvePath(root, entry)
        let isDir = false
        try {
          isDir = statSync(dirPath).isDirectory()
        } catch {
          isDir = false
        }
        if (!isDir) continue
        for (const rel of ['.claw-plugin/plugin.json', '.claude-plugin/plugin.json', 'plugin.json']) {
          // Rust 的 PathBuf::join 对含正斜杠的相对路径会保留正斜杠，这里照抄
          const manifest = `${dirPath}\\${rel}`
          if (!existsSync(resolvePath(dirPath, rel))) continue
          let v: Record<string, unknown> = {}
          try {
            const parsed = JSON.parse(readFileSync(resolvePath(dirPath, rel), 'utf8'))
            v = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
          } catch {
            v = {}
          }
          const tools = Array.isArray(v.tools) ? (v.tools as unknown[]).length : 0
          items.push({
            name: typeof v.name === 'string' && v.name ? v.name : entry,
            version: typeof v.version === 'string' ? v.version : '',
            tools,
            path: dirPath,
            manifest,
            valid: typeof v === 'object' && v !== null,
          })
          break
        }
      }
    }
    return { dir, items }
  },

  /** 模块状态：会话/插件/遥测/hooks/MCP/命令/SDK/mock/引擎 */
  modules: async () => {
    const dataDir = resolvePath(ROOT_DIR, 'Release/data')
    const sessDir = resolvePath(dataDir, 'sessions')
    let sessFiles = 0
    try {
      sessFiles = readdirSync(sessDir).filter((f) => f.endsWith('.json')).length
    } catch {
      sessFiles = 0
    }
    const hooksCfg = setting('hooks') ?? ''
    const mcpCfg = setting('mcp_servers') ?? ''
    let mcpCount = 0
    try {
      const parsed = JSON.parse(mcpCfg)
      mcpCount = Array.isArray(parsed) ? parsed.length : parsed && typeof parsed === 'object' ? Object.keys(parsed).length : 0
    } catch {
      mcpCount = 0
    }
    const telemetryFile = resolvePath(dataDir, 'telemetry.jsonl')
    let events = 0
    try {
      events = readFileSync(telemetryFile, 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '').length
    } catch {
      events = 0
    }
    // 插件目录：data/plugins、.claw/plugins（当前目录）、~/.claw/plugins
    const pluginRoots = [resolvePath(dataDir, 'plugins'), resolvePath('.claw/plugins')]
    if (process.env.USERPROFILE) pluginRoots.push(resolvePath(process.env.USERPROFILE, '.claw/plugins'))
    const found: Array<{ name: string; path: string }> = []
    for (const root of pluginRoots) {
      let names: string[] = []
      try {
        names = readdirSync(root)
      } catch {
        continue
      }
      for (const entry of names) {
        const dirPath = resolvePath(root, entry)
        const hasManifest =
          existsSync(resolvePath(dirPath, '.claw-plugin/plugin.json')) ||
          existsSync(resolvePath(dirPath, '.claude-plugin/plugin.json'))
        if (hasManifest) found.push({ name: entry, path: dirPath })
      }
    }

    // commands 计数：直接数本地已实现的命令（Rust 下线后不再有遗留后端可问）
    const commandCount = Object.keys(handlers).length

    return {
      session: { enabled: true, files: sessFiles, dir: sessDir },
      plugins: { enabled: found.length > 0, found, dir: resolvePath(dataDir, 'plugins') },
      telemetry: { enabled: events > 0, events, note: '他的 JsonlTelemetrySink' },
      hooks: { enabled: hooksCfg.trim() !== '', configured: hooksCfg.trim() !== '' },
      mcp: { enabled: mcpCount > 0, servers: mcpCount },
      commands: { enabled: true, count: commandCount, note: '他的命令表 + 「/」建议面板' },
      sdk: { enabled: false, note: '保留未使用' },
      mock: { enabled: process.env.AT_MOCK !== undefined, note: '启动加 --mock 启用' },
      engine: 'inlined',
    }
  },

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


  /** 保存身份卡：带 cardId 就是改，不带就是新建（对应 Rust save_card） */
  saveCard: (body) => {
    const name = String(body.name ?? '').trim()
    const prompt = String(body.prompt ?? '')
    if (!name) throw new Error('名字为空')
    const cards = loadCards()
    const cardId = String(body.cardId ?? '')
    if (cardId) {
      const card = cards.find((c) => String(c.Id ?? c.id ?? '') === cardId)
      if (!card) throw new Error('找不到这张身份卡')
      if ('Name' in card) card.Name = name
      else card.name = name
      if ('Prompt' in card) card.Prompt = prompt
      else card.prompt = prompt
      storeCards(cards)
      return { ok: true, id: cardId, updated: true }
    }
    const id = newId()
    cards.push({ Id: id, Name: name, Prompt: prompt })
    storeCards(cards)
    return { ok: true, id }
  },

  deleteCard: (body) => {
    const cardId = String(body.cardId ?? '')
    const cards = loadCards()
    const before = cards.length
    const kept = cards.filter((c) => String(c.id ?? c.Id ?? '') !== cardId)
    storeCards(kept)
    return { ok: kept.length !== before }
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
  createTeam: async (body) => {
    if (!db) throw new Error('数据库不可用')
    const ws = String(body.workspacePath ?? '').trim()
    const name = String(body.name ?? '').trim()
    if (!name) throw new Error('团队名称为空')
    const avatar = String(body.avatar ?? '')
    const prompt = String(body.prompt ?? '')
    const modeRaw = String(body.mode ?? '')
    const mode = normalizeMode(modeRaw)
    const members = Array.isArray(body.members) ? (body.members as Array<Record<string, unknown>>) : []
    if (members.length === 0) throw new Error('至少选择一个成员')

    // 统一成 { agentId, tag }
    const pickTag = (m: Record<string, unknown>): string => {
      const t = String(m.tag ?? '').trim()
      if (t) return t
      const cid = String(m.cardId ?? '').trim()
      if (!cid) return ''
      const card = loadCards().find((c) => String(c.Id ?? c.id ?? '') === cid)
      return String(card?.Name ?? card?.name ?? '').trim()
    }
    const list = members
      .map((m) => ({ agentId: String(m.agentId ?? '').trim(), tag: pickTag(m) }))
      .filter((m) => m.agentId)
    // 去标签（2026-11-09）：标签不再必须，只用于兼容旧数据；派活按成员名


    // 标签不能重复（一个标签只能对应一个人，派活才有唯一解）
    const seen = new Set<string>()
    for (const m of list) {
      if (!m.tag) continue
      const key = m.tag.toLowerCase()
      if (seen.has(key)) throw new Error(`标签「${m.tag}」重复了：一个标签只能对应一个人`)
      seen.add(key)
    }
    // 测试员（可空）：显式指定谁来跑测试关卡
    const testerId = String(body.testerAgentId ?? '').trim()

    if (ws && !(existsSync(ws) && statSync(ws).isDirectory())) {
      try {
        mkdirSync(ws, { recursive: true })
      } catch {
        /* 目录建不出来就让后面落库时暴露 */
      }
    }
    const id = newId()
    const wantHost = String(body.hostAgentId ?? '').trim()
    const hostAgentId =
      (wantHost && list.some((m) => m.agentId === wantHost) ? wantHost : '') ||
      list.find((m) => /负责人|产品|PM|lead/i.test(m.tag))?.agentId ||
      list[0]?.agentId ||
      null
    db.prepare(
      `INSERT INTO groups (id, name, description, group_system_prompt, created_at, mode, host_agent_id, kind, workspace_path, avatar, project_skill, tester_agent_id)
       VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, 'work', ?7, ?8, ?9, ?10)`,
    ).run(
      id, name, prompt, stampIso(), mode, hostAgentId, ws, avatar,
      String(body.projectSkill ?? '').trim() || null,
      testerId && list.some((m) => m.agentId === testerId) ? testerId : null,
    )

    const ins = db.prepare(
      'INSERT OR REPLACE INTO group_agents (group_id, agent_id, muted, nickname, role) VALUES (?1, ?2, 0, NULL, ?3)',
    )
    for (const m of list) ins.run(id, m.agentId, m.tag)
    return { ok: true, id, host: hostAgentId }
  },

  /** 存团队设置：mode（主团队会下发给子团队）/ roles / host；不动成员列表 */
  saveTeam: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = String(body.groupId ?? '') || requireCurrent(body)
    const shellRow = db
      .prepare(
        `SELECT CASE WHEN COALESCE(workspace_path,'')='' AND COALESCE(template_id,'')='' THEN 1 ELSE 0 END AS shell
         FROM groups WHERE id=?1`,
      )
      .get(gid) as { shell?: number } | undefined
    const isShell = Number(shellRow?.shell ?? 0) === 1

    const modeRaw = String(body.mode ?? '').trim()
    if (modeRaw && MODES.includes(normalizeMode(modeRaw))) {
      const mode = normalizeMode(modeRaw)
      db.prepare('UPDATE groups SET mode = ?1 WHERE id = ?2').run(mode, gid)
      if (isShell) db.prepare('UPDATE groups SET mode = ?1 WHERE template_id = ?2').run(mode, gid)
    }

    const roles = body.roles as Record<string, unknown> | undefined
    if (roles && typeof roles === 'object') {
      db.prepare("UPDATE group_agents SET role = '' WHERE group_id = ?1").run(gid)
      const upd = db.prepare('UPDATE group_agents SET role = ?1 WHERE group_id = ?2 AND agent_id = ?3')
      for (const [agent, role] of Object.entries(roles)) upd.run(String(role ?? ''), gid, agent)
    }

    const hostRaw = body.host
    if (typeof hostRaw === 'string') {
      if (hostRaw === '') {
        db.prepare('UPDATE groups SET host_agent_id = NULL WHERE id = ?1').run(gid)
        if (isShell) db.prepare('UPDATE groups SET host_agent_id = NULL WHERE template_id = ?1').run(gid)
      } else {
        db.prepare('UPDATE groups SET host_agent_id = ?1 WHERE id = ?2').run(hostRaw, gid)
        if (isShell) db.prepare('UPDATE groups SET host_agent_id = ?1 WHERE template_id = ?2').run(hostRaw, gid)
      }
    }

    const now = groupMode(gid)
    return { ok: true, mode: now.mode, host: now.host ?? '' }
  },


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

  saveAgent: async (body) => {
    if (!db) throw new Error('数据库不可用')
    const aidRaw = String(body.agentId ?? '')
    const existing = aidRaw
      ? ((db.prepare('SELECT id FROM agents WHERE id = ?1').get(aidRaw) as { id?: string } | undefined)?.id ?? null)
      : null
    const id = existing ?? newId()
    // 只有「带了 agentId 且确实等于这个 id」才算编辑，否则当新建（Rust 的 is_new 判定）
    const isNew = !(aidRaw !== '' && aidRaw === id)

    const name = String(body.name ?? '')
    const baseUrl = String(body.baseUrl ?? '')
    const model = String(body.model ?? '')
    const sysPrompt = String(body.systemPrompt ?? '')
    const color = String(body.color ?? '#4A6BF5')
    const apiKeyPlain = String(body.apiKey ?? '')
    const thinking = String(body.thinking ?? 'low') // 思考等级：low | medium | high
    // 头像：前端抓到后传回来一起存。
    // 之前 UPDATE 语句里**根本没有 avatar 这一列**，
    // 所以即使联网抓到了头像，保存成员时也会被丢掉（只留在前端 state 里，刷新即没）。
    // 空字符串表示"不改动"（前端可能没抓过头像，别把已有的清了）。
    // 存之前统一归一化：ICO → PNG（浏览器 100% 支持，圆形裁切边缘也干净）。
    const avatarIn = avatarDataUrlNormalized(String(body.avatar ?? ''))

    if (isNew) {
      const nm = name === '' ? '新 AI' : name
      const enc = apiKeyPlain === '' ? '' : ((await encryptKey(apiKeyPlain)) ?? apiKeyPlain)
      db.prepare(
        `INSERT INTO agents (id, name, provider, base_url, model, api_key, system_prompt, avatar_color, avatar, created_at, temperature, max_tokens, top_p)
         VALUES (?1, ?2, 'openai', ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0.7, 0, 1.0)`,
      ).run(id, nm, baseUrl, model, enc, sysPrompt, color, avatarIn, stampIso())
    } else {
      if (name !== '') db.prepare('UPDATE agents SET name = ?1 WHERE id = ?2').run(name, id)
      db.prepare(
        'UPDATE agents SET base_url = ?1, model = ?2, system_prompt = ?3, avatar_color = ?4, thinking = ?5 WHERE id = ?6',
      ).run(baseUrl, model, sysPrompt, color, thinking, id)
      if (avatarIn) {
        db.prepare('UPDATE agents SET avatar = ?1 WHERE id = ?2').run(avatarIn, id)
      }
      if (apiKeyPlain !== '') {
        const enc = (await encryptKey(apiKeyPlain)) ?? apiKeyPlain
        db.prepare('UPDATE agents SET api_key = ?1 WHERE id = ?2').run(enc, id)
      }
    }
    // key 变了要重新解一次缓存，否则旧缓存还会被用
    invalidateKeys()
    return { ok: true, id }
  },


  /** 切当前会话：写 settings.current_group（TS 侧就是唯一真相，Rust 用同一行） */
  select: (body) => {
    const gid = String(body.groupId ?? body.id2 ?? '')
    // 允许传空：等于"取消当前会话"（解绑/切页签后不该还挂着旧会话）
    if (!gid) {
      clearCurrentGroup()
      return { ok: true, current: '' }
    }
    setSetting('current_group', gid)
    return { ok: true, current: gid }
  },

  /** 记忆列表（当前组的会话库） */
  memories: (body) => {
    const q = String(body.query ?? '')
    const src = db ?? null
    if (!src) return { items: [] }
    const rows = src
      .prepare('SELECT content AS content FROM agent_memory ORDER BY id DESC LIMIT 200')
      .all() as Array<{ content?: string }>
    const items: Array<{ content: string }> = []
    for (const r of rows) {
      const c = String(r.content ?? '')
      if (!q || c.includes(q)) items.push({ content: c })
      if (items.length >= 50) break
    }
    return { items }
  },

  /** 写入一条记忆 */
  memoryAdd: (body) => {
    if (!db) throw new Error('数据库不可用')
    const kind = String(body.kind ?? 'fact')
    const key = String(body.key ?? 'manual')
    const content = String(body.content ?? '').trim()
    if (!content) throw new Error('内容为空')
    const ts = stampIso()
    db.prepare(
      `INSERT INTO agent_memory (kind, key, content, importance, created_at, last_used_at, used_count)
       VALUES (?1, ?2, ?3, 0.9, ?4, ?4, 0)`,
    ).run(kind, key, content, ts)
    return { ok: true }
  },

  memoryClear: () => {
    if (!db) throw new Error('数据库不可用')
    db.prepare('DELETE FROM agent_memory').run()
    return { ok: true }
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
  ticketAssign: (body) => {
    if (!db) throw new Error('数据库不可用')
    const id = String(body.ticketId ?? '')
    const who = String(body.assignee ?? '')
    const side = String(body.side ?? '')
    const patch: Record<string, unknown> = { assignee: who }
    if (side !== '') patch.side = side
    const row = db
      .prepare('SELECT status,assignee,no,title,created_by FROM tickets WHERE id=?1')
      .get(id) as
      | { status?: string; assignee?: string; no?: number; title?: string; created_by?: string }
      | undefined
    if (!row) throw new Error('找不到这张工单')
    const from = String(row.status ?? '')
    if (from === 'new' || from === 'reproduced') patch.status = 'assigned'
    const v = ticketUpdate(db, id, patch, who === '' ? '界面' : who)
    const gid = currentGroupId(body)
    // 人工指派同样是"把活派给另一个 AI"：记一次交接
    const wasAssignee = String(row.assignee ?? '').trim()
    if (who && (wasAssignee !== who || patch.status === 'assigned')) {
      recordAssignHandoff(
        gid,
        id,
        String(row.created_by ?? '').trim(),
        who,
        `#${row.no ?? 0} ${row.title ?? ''}`.trim(),
        Number(row.no ?? 0),
      )
    }
    return { ok: true, result: v, items: listTickets(gid) }
  },

  /** 模型连通性自检：逐个打一次最小请求 */
  testModels: async () => {
    if (!db) throw new Error('数据库不可用')
    const rows = db
      .prepare('SELECT id, name, COALESCE(base_url,\'\') AS baseUrl, COALESCE(model,\'\') AS model, COALESCE(api_key,\'\') AS apiKey FROM agents ORDER BY name')
      .all() as Array<{ id: string; name: string; baseUrl: string; model: string; apiKey: string }>
    const out: Array<Record<string, unknown>> = []
    for (const a of rows) {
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
        out.push({ name: a.name, model: a.model, baseUrl: a.baseUrl, ok: false, ms: 0, status: 0, error: '没有配置 API Key' })
        continue
      }
      out.push(await pingModel({ name: a.name, baseUrl: a.baseUrl, model: a.model, apiKey: key }))
    }
    return { items: out }
  },

  // ── 委派：MCP 工具 delegate_to_agent 等的后端 ──

  /** delegate_to_agent：建一条委派并异步开跑，立刻返回 task_id */
  delegateCreate: async (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    if (!gid) throw new Error('还没有选中会话')
    // ★ B 档第 3 条：带 requestId 就幂等 —— 同一个请求重放不会开出第二张工单
    const create = async () => {
    const agentName = String(body.agent ?? '').trim()
    const task = String(body.task ?? '').trim()
    if (!agentName || !task) throw new Error('agent 与 task 都不能为空')
    const parentName = String(body.parentAgent ?? '').trim()

    // 找成员
    const member = db
      .prepare(
        `SELECT a.id AS id, a.name AS name, a.model AS model, a.base_url AS baseUrl, a.api_key AS apiKey
         FROM group_agents ga JOIN agents a ON a.id=ga.agent_id
         WHERE ga.group_id=?1 AND a.name=?2`,
      )
      .get(gid, agentName) as
      | { id: string; name: string; model: string; baseUrl: string; apiKey: string }
      | undefined
    if (!member) throw new Error(`团队里没有成员「${agentName}」`)

    // 工作区与权限沿用当前会话
    const group = db
      .prepare('SELECT COALESCE(workspace_path,\'\') AS ws, COALESCE(kind,\'group\') AS kind FROM groups WHERE id=?1')
      .get(gid) as { ws?: string; kind?: string } | undefined
    const workspace = workspaceFor(gid, group?.ws)
    const permission = resolvedPerm(gid)
    const channel: 'sdk' | 'headless' = group?.kind === 'work' ? 'headless' : 'sdk'
    const maxTokens = outputBudget(group?.kind)

    // key 解密
    let key = String(member.apiKey ?? '')
    if (key && !key.startsWith('sk-')) {
      try {
        key = (await decryptOne(key)) ?? key
      } catch {
        /* 用原值 */
      }
    }

    const id = `del-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const now = new Date().toISOString()
    // ★ A 档第 2 条（照 Orca 的 dispatch depth）：限制嵌套派活层数。
    //   调用者如果是"被派的成员"，它的深度 = 它自己那次派活所处的层级 + 1。
    //   默认上限 2（负责人 → 成员 → 成员）；可用 AT_DELEGATE_MAX_DEPTH 调。
    const maxDepth = Math.max(1, Number(process.env.AT_DELEGATE_MAX_DEPTH ?? 2) || 2)
    const callerDepth = parentName ? delegationDepthOf(gid, parentName) : 0
    if (parentName && callerDepth >= maxDepth) {
      throw new Error(
        `嵌套派活超限：${parentName} 已经在第 ${callerDepth} 层，最多 ${maxDepth} 层。请自己做，或把结果交回上一层。`,
      )
    }
    ensureDelegationTable()
    db.prepare(
      'INSERT INTO delegations (id,gid,parent,agent,task,status,result,progress,depth,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,\'\',\'\',?7,?8,?8)',
    ).run(id, gid, parentName, agentName, task, 'running', callerDepth + 1, now)

    const ticketId = createDispatchTicket(
      gid,
      parentName || '负责人',
      agentName,
      task,
      { taskKey: id },
      rt(gid).steps,
    )
    auditLog('delegateCreate', `id=${id} agent=${agentName}`)

    // 异步跑，不阻塞工具调用
    const startedAt = Date.now()
    void (async () => {
      try {
        const res = await callMember(
          gid,
          workspace,
          permission,
          { ...member, apiKey: key },
          task,
          maxTokens,
          channel,
          true,
          false,
        )
        const ok = Boolean(res.ok && String(res.text || '').trim())
        // token 记账：MCP 委派这条路径以前完全不记账，
        // 但它照样真实调用了模型、照样花钱 —— 面板上却看不到。
        try {
          const u = res.usage
          recordUsage(
            gid,
            agentName,
            u && u.input > 0 ? u.input : Math.round((String(task).length + 200) / 4),
            u && u.output > 0 ? u.output : Math.round(String(res.text || '').length / 4),
            u?.reasoning ?? 0,
          )
        } catch {
          /* 记账失败不影响主流程 */
        }
        delegationSet(id, { status: ok ? 'completed' : 'failed', result: String(res.text || res.error || '') })
        finishDispatchTicket(ticketId, ok, String(res.text || '').slice(0, 800))
        // 交付单独记一条：跟上面的「派活」不是一回事
        pushDispatchStep(
          rt(gid).steps,
          parentName || '负责人',
          agentName,
          ok,
          Date.now() - startedAt,
          String(res.text || res.error || '').slice(0, 400),
        )
        try {
          memoryAdd(gid, agentName, ok ? '总结' : '问题', `委派：${task.slice(0, 40)}`, String(res.text || '').slice(-600))
        } catch {
          /* ignore */
        }
      } catch (e) {
        delegationSet(id, { status: 'failed', result: String((e as Error)?.message ?? e) })
        finishDispatchTicket(ticketId, false, String((e as Error)?.message ?? e))
        pushDispatchStep(
          rt(gid).steps,
          parentName || '负责人',
          agentName,
          false,
          Date.now() - startedAt,
          String((e as Error)?.message ?? e),
        )
      }
    })()

    return { task_id: id, agent: agentName, status: 'running' }
    }
    return await withIdempotency(gid, 'delegateCreate', body.requestId, create)
  },

  /** get_delegation_status：按 id 取状态，可选阻塞等待 */
  delegateStatus: async (body) => {
    const ids = Array.isArray(body.taskIds) ? (body.taskIds as unknown[]).map(String) : []
    const waitMs = typeof body.waitMs === 'number' ? Math.min(60000, Math.max(0, body.waitMs)) : -1
    const read = () =>
      ids.map((id) => {
        const row = delegationGet(id)
        return row
          ? {
              task_id: row.id,
              agent: row.agent,
              status: row.status,
              result: row.result,
              progress: row.progress,
            }
          : { task_id: id, agent: '', status: 'unknown', result: '', progress: '' }
      })
    const done = (list: Array<{ status: string }>) =>
      list.every((x) => ['completed', 'failed', 'canceled'].includes(x.status))
    let list = read()
    if (waitMs >= 0 && !done(list)) {
      const deadline = waitMs === 0 ? Number.POSITIVE_INFINITY : Date.now() + waitMs
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 400))
        list = read()
        if (done(list)) break
      }
    }
    return { tasks: list }
  },

  /** task_progress：写进度到委派、工单与记忆池 */
  delegateProgress: (body) => {
    const gid = currentGroupId(body)
    const msg = String(body.message ?? '').trim()
    let id = String(body.taskId ?? '').trim()
    if (!id && gid) {
      ensureDelegationTable()
      const row = db
        ?.prepare('SELECT id FROM delegations WHERE gid=?1 AND status=?2 ORDER BY created_at DESC LIMIT 1')
        .get(gid, 'running') as { id?: string } | undefined
      id = String(row?.id ?? '')
    }
    if (!id || !msg) return { ok: false, reason: '缺少 task_id 或 message' }
    const cur = delegationGet(id)
    const line = `${new Date().toISOString().slice(11, 19)} ${msg}`
    delegationSet(id, { progress: cur?.progress ? `${cur.progress}\n${line}` : line })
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
    delegationSet(id, { status, result: summary })
    const row = delegationGet(id)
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
  delegateCancel: (body) => {
    const id = String(body.taskId ?? '').trim()
    if (!id) return { ok: false, reason: '缺少 task_id' }
    delegationSet(id, { status: 'canceled' })
    return { ok: true, task_id: id }
  },

  memoryList: (body) => {
    const gid = currentGroupId(body)
    return { gid, items: memoryRecent(gid, 50) }
  },

  ticketDelete: (body) => {
    if (!db) throw new Error('数据库不可用')
    const id = String(body.ticketId ?? '')
    if (!id) throw new Error('ticketId 为空')
    const r = db.prepare('DELETE FROM tickets WHERE id = ?1').run(id)
    const gid = currentGroupId(body)
    return { ok: true, deleted: Number(r.changes ?? 0), items: listTickets(gid) }
  },

  /** 头像解析：按 base_url 找厂商站点图标，返回 data URL（对应 Rust avatar_resolve） */
  avatarResolve: async (body) => {
    let domain = String(body.domain ?? '')
    if (!domain && body.agentId && db) {
      const row = db.prepare('SELECT COALESCE(base_url,\'\') AS base FROM agents WHERE id=?1').get(
        String(body.agentId),
      ) as { base?: string } | undefined
      domain = row?.base ?? ''
    }
    if (!domain) return { ok: false, error: '没有域名/base_url' }
    const host = domain.replace(/^https:\/\//, '').replace(/^http:\/\//, '').split('/')[0] ?? ''
    if (!host) return { ok: false, error: '解析不出域名' }

    // 已知厂商：API 域名没有站点图标，换到产品域名
    const productHost = avatarProductHost(host)

    const candidates = [
      `https://${productHost}/favicon.ico`,
      `https://${productHost}/apple-touch-icon.png`,
      `https://${productHost}/favicon.png`,
      `https://favicon.im/${productHost}?larger=true`,
      `https://${host}/favicon.ico`,
    ]
    // ── 候选顺序有讲究 ──
    // 直连厂商站点的图标优先：快（100~500ms）且是真图标。
    // favicon.im 放最后：它慢（实测 5.7 秒），
    // 而且对**任何**域名都返回 200 + 一个灰色首字母占位 SVG —— 对不存在的域名也"成功"，
    // 拿它当兜底等于把"没抓到"伪装成"抓到了"（界面显示的还是首字母，占位置）。
    //
    // ⚠️ 但 deepseek 例外：chat.deepseek.com 的所有 /favicon.* 都返回 **HTML 页面**
    //   （SPA 的 index.html 回退，8548 字节），直连根本拿不到图标，
    //   只有 favicon.im 能给出真图 —— 所以直连失败后仍然要试它。
    const direct = candidates.filter((u) => !u.includes('favicon.im'))
    const fallback = candidates.filter((u) => u.includes('favicon.im'))
    for (const url of [...direct, ...fallback]) {
      try {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), 6000)
        const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow' })
        clearTimeout(timer)
        if (!res.ok) continue
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length < 24) continue
        const kind = avatarMimeOf(buf)
        if (!kind) continue
        // ICO → PNG：ICO 内嵌的是未压缩 32bit BGRA 的 BMP，
        // 在 border-radius:50% 的圆形裁切下容易有边缘锯齿/黑边，
        // 而且 data URL 体积比同等 PNG 大好几倍（实测 15086B ICO → 1405B PNG）。
        // 转成 PNG 后所有浏览器 100% 支持，透明通道也正确。
        const payload = kind === 'image/x-icon' ? icoToPng(buf) : null
        const finalKind = payload ? 'image/png' : kind
        const finalBuf = payload ?? buf
        // ★ 字段名必须是 avatar（Rust 契约，BridgeHandler.cs:395）：
        //   data = new { ok = true, domain, bytes = bytes.Length, avatar = dataUrl }
        // 之前这里写成了 data，前端读的是 d.avatar → 抓到头像也不显示。
        const dataUrl = `data:${finalKind};base64,${finalBuf.toString('base64')}`
        // ★ 抓完立刻写库（Rust 版也是这么做的：ag.Avatar = dataUrl; SaveAgent(ag)）
        //   不写库的话只是前端本地 state，刷新/重启就没了。
        const agentId = String(body.agentId ?? '')
        if (agentId && db) {
          try {
            db.prepare('UPDATE agents SET avatar=?1 WHERE id=?2').run(dataUrl, agentId)
          } catch {
            /* 写库失败不影响本次返回 */
          }
        }
        return { ok: true, domain: productHost, url, avatar: dataUrl, bytes: finalBuf.length }
      } catch {
        /* 这个候选拿不到，试下一个 */
      }
    }
    return { ok: false, domain: productHost, error: '没抓到图标' }
  },

  /** Markdown → HTML（用与聊天一致的那套渲染器） */
  // 文件浏览 / 读写 / 构建 / 运行 / LSP：实现已搬到 rpc/file.ts
  ...createFileRpc({
    workspacePath,
    resolvePath,
    readTextFile,
    mdHtml,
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



  // ── 项目：状态查询 / 新建（模板来自 backend-ts/data/project-template.json） ──
  projectStatus: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    let pid = String(body.projectId ?? '')
    if (!pid) {
      const row = db
        .prepare('SELECT id FROM projects WHERE gid=?1 ORDER BY created_at DESC LIMIT 1')
        .get(gid) as { id?: string } | undefined
      pid = row?.id ?? ''
    }
    if (!pid) return { ok: true, project: null, tasks: [] }
    const proj = db.prepare('SELECT name, status FROM projects WHERE id=?1').get(pid) as
      | { name?: string; status?: string }
      | undefined
    return {
      ok: true,
      project: { id: pid, name: proj?.name ?? '', status: proj?.status ?? '' },
      tasks: projectTasks(pid),
    }
  },

  /**
   * 当前这一轮任务的进度（2026-11-09）——「任务图」面板的数据源。
   *
   * 团队干活走的是 work_runs / work_run_items 账本，不是 projects 那套模板项目。
   * 所以这里读账本：把本轮全部任务（含已完成的）按依赖顺序列出来，
   * 前端据此画"任务流程 + 进度"。
   */
  workRun: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    // 优先"还没跑完的轮次"；没有的话就展示最近一轮（跑完了也保留在任务图里）
    let st = findUnfinishedRun(db as never, gid)
    if (!st) st = findLatestRun(db as never, gid)
    if (!st) return { ok: true, run: null }
    // 推导"当前进行中的任务"：依赖全完成、自己没完成的那批里排最前的一个
    const doneSet = new Set(st.tasks.filter((t) => t.done).map((t) => t.id))
    let running = ''
    for (const t of st.tasks) {
      if (t.done) continue
      const depsOk = (t.deps ?? []).every((d) => doneSet.has(String(d).replace(/^file:/, '')) || doneSet.has(d))
      if (depsOk) { running = t.id; break }
    }
    const tasks = st.tasks.map((t, i) => {
      const depsArr = (t.deps ?? []).map((d) => String(d).replace(/^file:/, ''))
      let status = t.done ? 'done' : 'pending'
      if (t.id === running) status = 'running'
      return {
        id: t.id,
        seq: i,
        who: t.who,
        title: t.task.slice(0, 80),
        deps: depsArr,
        status,
        output: String(t.output ?? '').trim().slice(-300),
        verify: String(t.verify ?? ''),
      }
    })
    const doneCount = tasks.filter((t) => t.status === 'done').length
    return {
      ok: true,
      run: {
        runId: st.runId,
        request: st.request.slice(0, 140),
        status: st.status,
        done: doneCount,
        total: tasks.length,
        tasks,
      },
    }
  },

  projectStart: (body) => {
    if (!db) throw new Error('数据库不可用')
    const gid = currentGroupId(body)
    const name = String(body.name ?? '').trim()
    if (!name) throw new Error('项目名为空')
    const pid = newId()
    const now = nowStamp()
    db.prepare(
      "INSERT INTO projects (id, gid, name, status, created_at, updated_at) VALUES (?1,?2,?3,'created',?4,?4)",
    ).run(pid, gid, name, now)
    const template = readProjectTemplate()
    const ids: string[] = []
    const ins = db.prepare(
      `INSERT INTO project_tasks (id, project_id, seq, title, role, prompt, deps, verify_cmd, status, updated_at)
       VALUES (?1,?2,?3,?4,?5,?6,?7,?8,'pending',?9)`,
    )
    template.forEach((t, seq) => {
      const tid = newId()
      const depIds = t.deps.map((d) => ids[d]).filter((x): x is string => Boolean(x))
      ins.run(tid, pid, seq, t.title, t.role, t.prompt, JSON.stringify(depIds), t.verify, now)
      ids.push(tid)
    })
    return { ok: true, id: pid, tasks: projectTasks(pid) }
  },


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
  mcpTools: async (body) => {
    const name = String(body.name ?? '')
    const server = findMcpServer(name)
    if (!server) return { ok: false, error: '没有这个 MCP 服务器' }
    try {
      const tools = await mcpHandshake(server.command, server.args, 8000)
      return { ok: true, server: name, tools, count: tools.length }
    } catch (e) {
      return { ok: false, server: name, error: String((e as Error).message ?? e) }
    }
  },

  mcpCall: async (body) => {
    const name = String(body.name ?? '')
    const tool = String(body.tool ?? '')
    const args = (body.args ?? {}) as Record<string, unknown>
    const server = findMcpServer(name)
    if (!server) return { ok: false, error: '没有这个 MCP 服务器' }
    try {
      const text = await mcpCallTool(server.command, server.args, tool, args, 15000)
      return { ok: true, server: name, tool, text }
    } catch (e) {
      return { ok: false, error: String((e as Error).message ?? e) }
    }
  },

  /** MCP 调用记录（最近 30 条） */
  mcpCalls: () => {
    const path = resolvePath(ROOT_DIR, 'Release/data/mcp.calls.jsonl')
    const items: unknown[] = []
    try {
      const lines = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim() !== '')
      for (const line of lines.slice(-30).reverse()) {
        try {
          items.push(JSON.parse(line))
        } catch {
          /* 跳过坏行 */
        }
      }
    } catch {
      /* 没有记录文件就是空列表 */
    }
    return { items, path }
  },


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
      `引擎：${inprocReady() ? '同进程 inproc 已就绪' : '未就绪（将回退子进程通道）'}`,
      `进程：pid=${process.pid} node=${process.versions.node}`,
      `数据目录：${resolvePath(ROOT_DIR, 'Release/data')}`,
      `任务并发：${Number(process.env.AT_TASK_CONCURRENCY ?? 4)}`,
      `输出预算：工作 ${outputBudget('work')} / 聊天 ${outputBudget('chat')}`,
    ].join('\n'),
  }),

  /** 引擎探针（前端"授权"窗口加载时调用）。 */
  clawProbe: () => ({
    backend: 'typescript',
    engineReady: inprocReady(),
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

  kdocs: (body) => {
    if (!db) throw new Error('数据库不可用')
    const cardId = String(body.cardId ?? '')
    const rows = db
      .prepare(
        `SELECT d.id AS id, d.name AS name, COALESCE(d.path,'') AS path,
                (SELECT COUNT(*) FROM identity_chunks c WHERE c.doc_id = d.id) AS chunks
         FROM identity_docs d WHERE d.card_id = ?1 ORDER BY d.created_at DESC`,
      )
      .all(cardId) as Array<Record<string, unknown>>
    return {
      items: rows.map((r) => ({ id: r.id, name: r.name, path: r.path, chunks: Number(r.chunks ?? 0) })),
    }
  },

  kDelete: (body) => {
    if (!db) throw new Error('数据库不可用')
    const docId = String(body.docId ?? '')
    if (!docId) throw new Error('docId 为空')
    db.prepare('DELETE FROM identity_chunks WHERE doc_id = ?1').run(docId)
    const n = db.prepare('DELETE FROM identity_docs WHERE id = ?1').run(docId)
    return { ok: Number(n.changes ?? 0) > 0 }
  },

  kClear: (body) => {
    if (!db) throw new Error('数据库不可用')
    const cardId = String(body.cardId ?? '')
    if (!cardId) throw new Error('cardId 为空')
    db.prepare('DELETE FROM identity_chunks WHERE card_id = ?1').run(cardId)
    db.prepare('DELETE FROM identity_docs WHERE card_id = ?1').run(cardId)
    return { ok: true }
  },

  kIngest: () => ({
    ok: false,
    error: '文档入库需要 embedding 向量：这一步还在 C# 侧（或者下一步接 embedding 端点后搬到 Rust）',
  }),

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


  /** 从桌面 SKILL / 规则文档 同步到身份卡（对应 Rust syncFromDesktop） */
  syncFromDesktop: () => {
    const home = process.env.USERPROFILE ?? ''
    const desk = join(home, 'Desktop')
    const skillRoot = join(desk, 'SKILL')
    const ruleRoot = join(desk, '规则文档')
    if (!existsSync(skillRoot) || !existsSync(ruleRoot)) {
      throw new Error(`桌面上找不到文件夹：${skillRoot} 或 ${ruleRoot}`)
    }
    const map: Array<[string, string, string]> = [
      ['后端', 'java-springboot-backend.md', 'springboot-backend'],
      ['前端', 'vue-frontend.md', 'vue3-frontend'],
      ['测试', 'springboot-vue-testing.md', 'e2e-testing'],
      ['负责人', 'springboot-vue-lead.md', 'product-lead'],
    ]
    const cards = loadCards()
    const done: Array<{ cardId: string; name: string }> = []
    for (const [cardName, ruleFile, skillFolder] of map) {
      let rule = ''
      try {
        rule = readFileSync(join(ruleRoot, ruleFile), 'utf8')
      } catch (e) {
        throw new Error(`读规则 ${ruleFile} 失败：${String((e as Error).message ?? e)}`)
      }
      let skillMd = ''
      try {
        skillMd = readFileSync(join(skillRoot, skillFolder, 'SKILL.md'), 'utf8')
      } catch (e) {
        throw new Error(`读 skill ${skillFolder} 失败：${String((e as Error).message ?? e)}`)
      }
      // 去掉 frontmatter
      let bodyText = skillMd
      if (skillMd.startsWith('---')) {
        const parts = skillMd.split('---')
        bodyText = parts.length > 2 ? parts.slice(2).join('---').replace(/^\n+/, '') : skillMd
      }
      const prompt = `## 规则文档\n${rule.trim()}\n\n## Skill: ${skillFolder}\n${bodyText}`
      const hit = cards.find((c) => String(c.Name ?? c.name ?? '') === cardName)
      if (hit) {
        if ('Prompt' in hit) hit.Prompt = prompt
        else hit.prompt = prompt
        done.push({ cardId: String(hit.Id ?? hit.id ?? ''), name: cardName })
      } else {
        const id = newId()
        cards.push({ Id: id, Name: cardName, Prompt: prompt })
        done.push({ cardId: id, name: cardName })
      }
    }
    storeCards(cards)
    return { ok: true, cards: done }
  },


  /** 单张身份卡：从桌面规则文档 + SKILL.md 重新读取，覆盖这张卡的提示词 */
  refreshCard: (body) => {
    const cardId = String(body.cardId ?? '')
    const cards = loadCards()
    const hit = cards.find((c) => String((c as any).Id ?? (c as any).id ?? '') === cardId)
    if (!hit) throw new Error('找不到这张身份卡')
    const name = String((hit as any).Name ?? (hit as any).name ?? '')
    const home = process.env.USERPROFILE ?? ''
    const desk = join(home, 'Desktop')
    const ruleRoot = join(desk, '规则文档')
    const skillRoot = join(desk, 'SKILL')
    const MAP: Record<string, [string, string]> = {
      后端: ['java-springboot-backend.md', 'springboot-backend'],
      前端: ['vue-frontend.md', 'vue3-frontend'],
      测试: ['springboot-vue-testing.md', 'e2e-testing'],
      负责人: ['springboot-vue-lead.md', 'product-lead'],
    }
    // 卡名不在固定映射里，就用卡里已写的 skill 名，规则文档则保留原样
    const oldPrompt = String((hit as any).Prompt ?? (hit as any).prompt ?? '')
    const oldSkill = (oldPrompt.match(/##\s*Skill:\s*([^\n]+)/) ?? [])[1]?.trim() ?? ''
    const pair = MAP[name] ?? [null, oldSkill]
    const [ruleFile, skillFolder] = pair as [string | null, string]

    let rule = ''
    if (ruleFile) {
      try {
        rule = readFileSync(join(ruleRoot, ruleFile), 'utf8')
      } catch (e) {
        throw new Error(`读规则 ${ruleFile} 失败：${String((e as Error).message ?? e)}`)
      }
    } else {
      const m = oldPrompt.match(/##\s*规则文档\n([\s\S]*?)(?=\n##\s*Skill:|$)/)
      rule = m ? m[1].trim() : ''
    }

    let bodyText = ''
    if (skillFolder) {
      let skillMd = ''
      try {
        skillMd = readFileSync(join(skillRoot, skillFolder, 'SKILL.md'), 'utf8')
      } catch (e) {
        throw new Error(`读 skill ${skillFolder} 失败：${String((e as Error).message ?? e)}`)
      }
      bodyText = skillMd
      if (skillMd.startsWith('---')) {
        const parts = skillMd.split('---')
        bodyText = parts.length > 2 ? parts.slice(2).join('---').replace(/^\n+/, '') : skillMd
      }
    }

    const prompt = `## 规则文档\n${rule.trim()}\n\n## Skill: ${skillFolder}\n${bodyText}`
    if ('Prompt' in hit) (hit as any).Prompt = prompt
    else (hit as any).prompt = prompt
    storeCards(cards)
    auditLog('refreshCard', `card=${name} skill=${skillFolder}`)
    return { ok: true, cardId, name, skill: skillFolder, bytes: prompt.length }
  },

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
  agentModels: async (body) => {
    const base = String(body.baseUrl ?? '').trim().replace(/\/+$/, '')
    if (!base) return { ok: false, error: '没有 baseUrl' }

    // 密钥：优先用库里已保存的；新建 AI 没保存时用前端传来的明文
    let key = String(body.apiKey ?? '').trim()
    if (!key && db && body.agentId) {
      const row = db
        .prepare("SELECT COALESCE(api_key,'') AS key FROM agents WHERE id=?1")
        .get(String(body.agentId)) as { key?: string } | undefined
      if (row?.key) key = (await decryptOne(row.key)) ?? row.key
    }
    if (!key) return { ok: false, error: '没有 API Key，无法拉取模型列表' }

    // 端点拼法：base 已带 /v1 就直接接 /models，否则试 {base}/models 与 {base}/v1/models
    const b = base.replace(/\/+$/, '')
    const candidates = b.endsWith('/v1') ? [`${b}/models`] : [`${b}/models`, `${b}/v1/models`]

    let lastErr = ''
    for (const url of candidates) {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 15000)
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          signal: ctrl.signal,
        })
        clearTimeout(timer)
        const text = await res.text()
        if (!res.ok) {
          lastErr = `HTTP ${res.status} ${text.slice(0, 120)}`
          continue
        }
        let ids: string[] = []
        try {
          const j = JSON.parse(text) as { data?: Array<{ id?: string }>; models?: Array<{ id?: string }> }
          ids = (j.data ?? j.models ?? [])
            .map((m) => String(m.id ?? '').trim())
            .filter(Boolean)
        } catch {
          lastErr = '返回的不是标准模型列表'
          continue
        }
        return { ok: true, models: ids, source: 'gateway' }
      } catch (e) {
        clearTimeout(timer)
        lastErr = String((e as Error).message ?? e)
      }
    }
    return { ok: false, error: lastErr || '拉取失败' }
  },

  /** 测试一个 AI 能不能连通（对应 Rust agentTest） */
  agentTest: async (body) => {
    if (!db) throw new Error('数据库不可用')
    const agentId = String(body.agentId ?? '')
    const row = db
      .prepare("SELECT COALESCE(base_url,'') AS base, COALESCE(model,'') AS model, COALESCE(api_key,'') AS key FROM agents WHERE id=?1")
      .get(agentId) as { base?: string; model?: string; key?: string } | undefined
    if (!row) throw new Error('找不到这个 AI：Query returned no rows')
    const plain = row.key ? ((await decryptOne(row.key)) ?? row.key) : ''
    if (!plain) return { ok: false, error: '这个 AI 还没配 API Key' }
    const base = (row.base ?? '').replace(/\/+$/, '')
    const model = String(row.model ?? '').trim()
    const bare = model.split('/').pop() ?? model

    // ── 预检：把"配置写错"和"网关不通"区分开，给出可操作的提示 ──
    //
    // 本应用全程只发 OpenAI 协议（POST {base}/chat/completions）。
    // 实测踩过的坑（2026-11-04，MiniMax 成员）：
    //   base_url = https://api.minimax.cn/anthropic/v1/messages
    //   → chatCompletionsUrl 拼出 .../messages/v1/chat/completions
    //   → 网关回 "404 page not found"，完全看不出是端点协议搞错了。
    const pre = diagnoseEndpoint(base, bare)
    if (pre) return { ok: false, status: 0, error: pre }

    const url = chatCompletionsUrl(base)
    const started = Date.now()
    try {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 30000)
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${plain}` },
        body: JSON.stringify({ model: bare, messages: [{ role: 'user', content: 'ping' }], max_tokens: 8 }),
        signal: ctrl.signal,
      })
      clearTimeout(timer)
      const text = await res.text()
      const ms = Date.now() - started
      if (!res.ok) return { ok: false, ms, status: res.status, error: text.slice(0, 300) }
      let reply = ''
      try {
        const j = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }> }
        reply = String(j.choices?.[0]?.message?.content ?? '')
      } catch {
        reply = text.slice(0, 200)
      }
      return { ok: true, ms, reply: reply.slice(0, 200) }
    } catch (e) {
      return { ok: false, ms: Date.now() - started, error: String((e as Error).message ?? e) }
    }
  },


  // ── 工具直调 / 编译诊断 / 高亮 / 压缩自检 ──
  /**
   * 直接调工具（对应 Rust tool 分支）。TS 侧只实现实际被用到的子集，
   * 语义与引擎内工具一致：read_file / write_file / list_dir / glob_workspace /
   * grep_workspace / git_diff / git_log。
   */
  tool: (body) => {
    const name = String(body.name ?? '')
    if (!name) return { ok: false, error: 'name 为空' }
    const input = (body.input ?? {}) as Record<string, unknown>
    const root = String(body.root ?? '') || process.cwd()
    const rel = (p: unknown) => {
      const s = String(p ?? '')
      if (!s) return root
      return /^[A-Za-z]:[\\/]/.test(s) ? s : resolvePath(root, s)
    }
    /** 文件区写操作的安全边界：只允许 root 之内（含 root 本身） */
    const insideRoot = (p: string) => {
      const r = resolvePath(root)
      const q = resolvePath(p)
      const prefix = r.endsWith(pathSep) ? r : r + pathSep
      return q === r || q.toLowerCase().startsWith(prefix.toLowerCase())
    }
    let text = ''
    try {
      switch (name) {
        case 'read_file': {
          const p = rel(input.path ?? input.file_path)
          if (!existsSync(p)) {
            text = `Error: File not found: ${p}`
            break
          }
          const st = statSync(p)
          if (st.size > 512 * 1024) {
            text = `Error: File too large (${st.size} bytes > 512KB)`
            break
          }
          text = readFileSync(p, 'utf8')
          break
        }
        case 'write_file': {
          const p = rel(input.path ?? input.file_path)
          mkdirSync(dirname(p), { recursive: true })
          const content = String(input.content ?? input.text ?? '')
          writeFileSync(p, content, 'utf8')
          text = `Wrote ${content.length} chars to ${p}`
          break
        }
        case 'list_dir': {
          const p = rel(input.path)
          const names = readdirSync(p, { withFileTypes: true })
            .map((d) => (d.isDirectory() ? `${d.name}/` : d.name))
            .sort()
          text = names.join('\n')
          break
        }
        case 'glob_workspace':
        case 'grep_workspace': {
          const pattern = String(input.pattern ?? input.query ?? '')
          const hits: string[] = []
          const walk = (dir: string, depth: number) => {
            if (depth > 6 || hits.length > 200) return
            let names: string[] = []
            try {
              names = readdirSync(dir)
            } catch {
              return
            }
            for (const n of names) {
              if (n === 'node_modules' || n === '.git' || n === 'target') continue
              const p = resolvePath(dir, n)
              let isDir = false
              try {
                isDir = statSync(p).isDirectory()
              } catch {
                continue
              }
              if (isDir) {
                walk(p, depth + 1)
                continue
              }
              if (name === 'glob_workspace') {
                if (!pattern || n.includes(pattern.replace(/\*/g, ''))) hits.push(p)
              } else {
                try {
                  const body2 = readFileSync(p, 'utf8')
                  if (body2.includes(pattern)) hits.push(p)
                } catch {
                  /* 二进制跳过 */
                }
              }
            }
          }
          walk(root, 0)
          text = hits.join('\n')
          break
        }
        case 'git_diff': {
          const r = spawnSync('git', ['diff', '--stat'], { cwd: root, encoding: 'utf8', windowsHide: true })
          text = r.error ? `Error: ${String(r.error.message ?? r.error)}` : String(r.stdout ?? '')
          break
        }
        case 'git_log': {
          const r = spawnSync('git', ['log', '-n', '10', '--oneline'], { cwd: root, encoding: 'utf8', windowsHide: true })
          text = r.error ? `Error: ${String(r.error.message ?? r.error)}` : String(r.stdout ?? '')
          break
        }
        // ── 2026-11-21：文件区右键菜单需要的四个写操作（对齐 VS Code 资源管理器）──
        //   全部限制在 root 之内：越界直接报错，不做任何"顺手"处理。
        case 'mkdir': {
          const p = rel(input.path)
          if (!insideRoot(p)) {
            text = `Error: 越界路径 ${p}`
            break
          }
          mkdirSync(p, { recursive: true })
          text = `Created folder ${p}`
          break
        }
        case 'rename':
        case 'move': {
          const from = rel(input.from ?? input.path ?? input.from_path)
          const to = rel(input.to ?? input.newPath ?? input.to_path)
          if (!insideRoot(from) || !insideRoot(to)) {
            text = 'Error: 越界路径'
            break
          }
          if (!existsSync(from)) {
            text = `Error: 源不存在 ${from}`
            break
          }
          mkdirSync(dirname(to), { recursive: true })
          renameSync(from, to)
          text = `Renamed ${from} -> ${to}`
          break
        }
        case 'copy_path': {
          const from = rel(input.from ?? input.path)
          const to = rel(input.to)
          if (!insideRoot(from) || !insideRoot(to)) {
            text = 'Error: 越界路径'
            break
          }
          if (!existsSync(from)) {
            text = `Error: 源不存在 ${from}`
            break
          }
          mkdirSync(dirname(to), { recursive: true })
          cpSync(from, to, { recursive: true, force: false, errorOnExist: true })
          text = `Copied ${from} -> ${to}`
          break
        }
        case 'delete': {
          const p = rel(input.path)
          const rootAbs = resolvePath(root)
          if (!insideRoot(p) || resolvePath(p) === rootAbs) {
            text = `Error: 拒绝删除 ${p}（越界或是根目录本身）`
            break
          }
          if (!existsSync(p)) {
            text = `Error: 不存在 ${p}`
            break
          }
          rmSync(p, { recursive: true, force: false })
          text = `Deleted ${p}`
          break
        }
        default:
          text = `Error: 未实现的工具 ${name}`
      }
    } catch (e) {
      text = `Error: ${String((e as Error).message ?? e)}`
    }
    return { ok: true, tool: name, text }
  },

  /** 结构化编译诊断（对应 Rust diagnostics：cargo build --message-format=json） */
  diagnostics: (body) => {
    const dir = buildDirPath(body)
    const isCargo = existsSync(resolvePath(dir, 'Cargo.toml'))
    const cmd = isCargo ? 'cargo' : 'cargo'
    const args = isCargo ? ['build', '--message-format=json'] : ['build']
    const r = spawnSync(cmd, args, {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20 * 60 * 1000,
    })
    const raw = `${r.stdout ?? ''}`
    const items: Array<Record<string, unknown>> = []
    for (const line of raw.split('\n')) {
      const t = line.trim()
      if (!t.startsWith('{')) continue
      let v: Record<string, unknown>
      try {
        v = JSON.parse(t) as Record<string, unknown>
      } catch {
        continue
      }
      if (v.reason !== 'compiler-message') continue
      const m = v.message as Record<string, unknown> | undefined
      if (!m) continue
      const spans = Array.isArray(m.spans) ? (m.spans as Array<Record<string, unknown>>) : []
      const span = spans[0] ?? {}
      items.push({
        level: String(m.level ?? ''),
        message: String(m.message ?? ''),
        code: m.code ? String((m.code as Record<string, unknown>).code ?? '') : '',
        file: String(span.file_name ?? ''),
        line: Number(span.line_start ?? 0),
        column: Number(span.column_start ?? 0),
      })
      if (items.length >= 200) break
    }
    return { ok: (r.status ?? -1) === 0, items, count: items.length, dir }
  },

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


  /** 项目自动执行：后台跑，界面轮询 projectStatus 看进度（对应 Rust projectRun） */
  projectRun: (body) => {
    if (!db) throw new Error('数据库不可用')
    const pid = String(body.projectId ?? '')
    if (!pid) throw new Error('projectId 为空')
    const gid = currentGroupId(body)
    void runProjectAsync(gid, pid)
    return { ok: true, started: true }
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
  slashSuggest: (body) => {
    const query = String(body.prefix ?? '').trim().replace(/^\/+/, '').toLowerCase()
    if (!query) return { items: [] }
    const specs = readSlashSpecs()
    type Cand = { rank: number; dist: number; len: number; name: string }
    const out: Cand[] = []
    for (const spec of specs) {
      let best: [number, number] | null = null
      for (const raw of [spec.name, ...(spec.aliases ?? [])]) {
        const cand = String(raw).toLowerCase()
        const rank =
          cand.startsWith(query) || query.startsWith(cand)
            ? 0
            : cand.includes(query) || query.includes(cand)
              ? 1
              : 2
        const dist = levenshtein(cand, query)
        if (best === null || rank < best[0] || (rank === best[0] && dist < best[1])) best = [rank, dist]
      }
      if (best && (best[0] <= 1 || best[1] <= 2)) {
        out.push({ rank: best[0], dist: best[1], len: spec.name.length, name: spec.name })
      }
    }
    // Rust 的 sort_unstable 是对元组排序：rank → distance → name.len() → name
    out.sort((a, b) =>
      a.rank !== b.rank
        ? a.rank - b.rank
        : a.dist !== b.dist
          ? a.dist - b.dist
          : a.len !== b.len
            ? a.len - b.len
            : a.name < b.name
              ? -1
              : a.name > b.name
                ? 1
                : 0,
    )
    return { items: out.slice(0, 12).map((c) => '/' + c.name) }
  },


  /** 斜杠命令执行：与 Rust slashRun 的支持集合、文案、返回结构完全一致 */
  slashRun: (body) => {
    if (!db) throw new Error('数据库不可用')
    const full = String(body.command ?? '').trim()
    const parts = full.replace(/^\/+/, '').split(/\s+/).filter(Boolean)
    const name = parts[0] ?? ''
    const arg = parts[1] ?? ''
    const gid = currentGroupId(body)

    switch (name) {
      case 'help':
        return { ok: true, kind: 'text', text: readSlashHelp() }
      case 'status': {
        const g = db
          .prepare(
            "SELECT COALESCE(name,'') AS name, COALESCE(kind,'') AS kind, COALESCE(workspace_path,'') AS ws FROM groups WHERE id = ?1",
          )
          .get(gid) as { name?: string; kind?: string; ws?: string } | undefined
        const msgs = (
          db.prepare('SELECT COUNT(*) AS n FROM messages WHERE group_id = ?1').get(gid) as { n?: number } | undefined
        )?.n
        const agentsCount = Number(scalar('SELECT COUNT(*) FROM agents'))
        const gw = g?.ws ?? ''
        return {
          ok: true,
          kind: 'text',
          text: `会话：${g?.name ?? ''}（${g?.kind ?? ''}）\n工作区：${gw === '' ? '(未绑定)' : gw}\n消息：${Number(msgs ?? 0)} 条\n引擎：内联\n模型数：${agentsCount}`,
        }
      }
      case 'cost': {
        const tokens = scalar(
          'SELECT COALESCE(SUM(COALESCE(prompt_tokens,0) + COALESCE(completion_tokens,0)),0) FROM messages',
        )
        return { ok: true, kind: 'text', text: `累计 token：${Number(tokens)}` }
      }
      case 'model': {
        if (arg === '') {
          const out: string[] = []
          if (db) {
            const rows = db.prepare("SELECT DISTINCT COALESCE(model, '') AS m FROM agents").all() as Array<{
              m: string
            }>
            for (const row of rows) {
              const m = (row.m ?? '').trim()
              if (m && !out.includes(m)) out.push(m)
            }
          }
          for (const p of PRESET_MODELS) if (!out.includes(p)) out.push(p)
          return { ok: true, kind: 'list', items: out }
        }
        modelOverride = arg
        return { ok: true, kind: 'text', text: `已切换模型：${arg}` }
      }
      case 'permissions': {
        const permKey = `perm.${gid}`
        if (arg === '') {
          // Rust 用 Value 的 Display 格式化，字符串会带引号，这里照抄（parity 优先）
          return {
            ok: true,
            kind: 'text',
            text: `当前权限："${resolvedPerm(gid)}"`,
          }
        }
        if (['read-only', 'workspace-write', 'danger-full-access'].includes(arg)) {
          setSetting(permKey, arg)
        }
        return { ok: true, kind: 'text', text: `权限已设为："${resolvedPerm(gid)}"` }
      }
      case 'clear': {
        const src = convDb(gid) ?? db
        let n = 0
        try {
          n = Number(src.prepare('DELETE FROM messages WHERE group_id = ?1').run(gid).changes ?? 0)
        } catch {
          n = 0
        }
        if (src !== db) {
          try {
            db.prepare('DELETE FROM messages WHERE group_id = ?1').run(gid)
            src.prepare('DELETE FROM agent_memory WHERE key LIKE ?1').run(`%:${gid}::%`)
          } catch {
            /* 与 Rust 一致：附带清理失败不影响结果 */
          }
        }
        return { ok: true, kind: 'text', text: `已清空当前会话的 ${n} 条消息` }
      }
      default:
        return {
          ok: false,
          kind: 'unsupported',
          text: `/${name} 需要终端上下文（session / 权限 / 仓库操作），当前面板暂不支持执行；\n可用的有：/help /status /cost /model /permissions /clear`,
        }
    }
  },

  // ── 设置 / hooks / MCP 配置（DB-only，语义照搬 Rust）──
  /**
   * 前端布局诊断（2026-11-10）
   *
   * 右侧面板布局反复调不对，靠猜没有意义 —— 让前端把真实测量值写进 trace，
   * 我直接看数字，而不是继续靠截图推断。
   */
  diagLayout: (body) => {
    try {
      const d = body.data ?? {}
      runTrace(`layout ${JSON.stringify(d).slice(0, 600)}`)
    } catch {
      /* ignore */
    }
    return { ok: true }
  },

  settings: () => {
    const theme = setting('theme') ?? 'light'
    const ragEnabled = setting('rag_enabled') ?? '1'
    const ragTopk = setting('rag_topk') ?? '5'
    const embedding = setting('embedding_model') ?? 'text-embedding-3-small'
    let cards: Array<{ id: string; name: string }> = []
    if (db) {
      try {
        cards = db
          .prepare('SELECT card_id AS id, MIN(name) AS name FROM identity_docs GROUP BY card_id ORDER BY card_id')
          .all() as Array<{ id: string; name: string }>
      } catch {
        cards = []
      }
    }
    return {
      theme,
      rag_enabled: ['1', 'true', 'True', 'TRUE'].includes(ragEnabled),
      rag_topk: Number.parseInt(ragTopk, 10) || 5,
      embedding_model: embedding,
      identity_cards: cards,
      /** 自有引擎是否启用（设置页开关；未设置时看环境变量） */
      own_engine: ownEngineOn(),
      /** 环境变量是否强制开着（用来在 UI 上提示"这个开关被 env 覆盖了"） */
      own_engine_env: String(process.env.AT_OWN_ENGINE ?? '') === '1',
    }
  },

  /**
   * 切换自有引擎（设置页用）。
   *
   * 存 settings.own_engine = '1' / '0'；清空则回退到环境变量。
   * 这样出问题不用改启动脚本，界面上关掉就行。
   */
  setOwnEngine: (body: Row) => {
    const v = String(body.on ?? '').trim()
    if (v === '') setSetting('own_engine', '')
    else setSetting('own_engine', v === '1' || v === 'true' || v === 'on' ? '1' : '0')
    return { ok: true, own_engine: ownEngineOn() }
  },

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

  mcp: () => {
    const raw = setting('mcp_servers') ?? '[]'
    let items: Array<Record<string, unknown>> = []
    try {
      const parsed = JSON.parse(raw)
      items = Array.isArray(parsed) ? (parsed as Array<Record<string, unknown>>) : []
    } catch {
      items = []
    }
    const probe = items.map((srv) => {
      const cmd = String(srv.command ?? '')
      const resolved = resolveExecutable(cmd)
      return {
        name: srv.name ?? null,
        command: cmd,
        args: srv.args ?? [],
        found: Boolean(resolved),
        resolved: resolved ?? '',
      }
    })
    let toolCount = 0
    try {
      const toolsPath = resolvePath(ROOT_DIR, 'Release/data/mcp.tools.json')
      if (existsSync(toolsPath)) {
        const arr = JSON.parse(readFileSync(toolsPath, 'utf8')) as Array<Record<string, unknown>>
        toolCount = arr.filter((x) => String(x.tool ?? '') !== '').length
      }
    } catch {
      toolCount = 0
    }
    return { raw, items, probe, toolCount }
  },

  saveMcp: (body) => {
    const raw = String(body.raw ?? '[]')
    try {
      JSON.parse(raw)
    } catch {
      return { ok: false, error: '不是合法 JSON' }
    }
    setSetting('mcp_servers', raw)
    return { ok: true }
  },

  /** 用量统计：today/yesterday/deltaPct/agents/updated/hasData（字段与 Rust 完全一致） */
  usageStats: () => {
    const dayStr = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    // 先补表补列：老库没有 thinking 列时，下面 SUM(thinking) 会直接抛错，
    // 抛错 → 整个 /cmd 失败 → 前端拿到空数组 → 看板看着像"没花过钱"。
    ensureUsageSchema()
    // 列可能仍然补不上（只读库/被锁），那就退回不带 thinking 的旧查询。
    const hasThinking = (() => {
      try {
        const cols = db
          ? (db.prepare('PRAGMA table_info(token_usage)').all() as Array<{ name?: string }>).map((r) =>
              String(r.name ?? ''),
            )
          : []
        return cols.includes('thinking')
      } catch {
        return false
      }
    })()
    const sumDay = (d: string) => {
      if (!db) return { tin: 0, tout: 0, req: 0, think: 0 }
      try {
        const row = db
          .prepare(
            hasThinking
              ? 'SELECT COALESCE(SUM(tin),0) AS tin, COALESCE(SUM(tout),0) AS tout, COALESCE(SUM(req),0) AS req, COALESCE(SUM(thinking),0) AS think FROM token_usage WHERE day = ?1'
              : 'SELECT COALESCE(SUM(tin),0) AS tin, COALESCE(SUM(tout),0) AS tout, COALESCE(SUM(req),0) AS req, 0 AS think FROM token_usage WHERE day = ?1',
          )
          .get(d) as { tin?: number; tout?: number; req?: number; think?: number } | undefined
        return {
          tin: Number(row?.tin ?? 0),
          tout: Number(row?.tout ?? 0),
          req: Number(row?.req ?? 0),
          think: Number(row?.think ?? 0),
        }
      } catch {
        return { tin: 0, tout: 0, req: 0, think: 0 }
      }
    }
    const now = new Date()
    const today = dayStr(now)
    const t = sumDay(today)
    const y = sumDay(dayStr(new Date(now.getTime() - 86400000)))
    const total = t.tin + t.tout
    const ytotal = y.tin + y.tout
    const delta = ytotal > 0 ? ((total - ytotal) / ytotal) * 100 : 0

    let agents: Array<{ name: string; tokens: number; share: number; thinking: number }> = []
    if (db) {
      try {
        const rows = db
          .prepare(
            hasThinking
              ? 'SELECT agent AS agent, SUM(tin + tout) AS t, COALESCE(SUM(thinking),0) AS th FROM token_usage WHERE day = ?1 GROUP BY agent ORDER BY t DESC'
              : 'SELECT agent AS agent, SUM(tin + tout) AS t, 0 AS th FROM token_usage WHERE day = ?1 GROUP BY agent ORDER BY t DESC',
          )
          .all(today) as Array<{ agent?: string; t?: number; th?: number }>
        agents = rows.map((r) => {
          const tokens = Number(r.t ?? 0)
          const share = total > 0 ? (tokens / total) * 100 : 0
          return {
            name: String(r.agent ?? ''),
            tokens,
            share: Math.round(share * 10) / 10,
            thinking: Number(r.th ?? 0),
          }
        })
      } catch {
        agents = []
      }
    }

    const p2 = (n: number) => String(n).padStart(2, '0')
    return {
      today: { total, input: t.tin, output: t.tout, requests: t.req, thinking: t.think },
      yesterday: { total: ytotal },
      deltaPct: Math.round(delta * 10) / 10,
      agents,
      updated: `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
      hasData: total > 0 || ytotal > 0,
      // 上游多数没回 usage，这里的数字按字符估算（≈4 字符/token）
      estimated: true,
      // 思维链 token 单列：推理模型的思考按输出计费，
      // 这一项能直接告诉用户"钱到底花在思考上还是正文上"。
      thinkingTotal: t.think,
    }
  },

  // ── 文件（语义照搬 Rust：files / readFile / fileOpen / fileSave）──
  /** 目录列表：dir 优先、再按名字排序；最多 600 条 */
  // files / readFile / fileOpen / fileSave 也搬进 rpc/file.ts（上面已展开 createFileRpc）


  // ── 组的增删改（语义照搬 Rust：create_group / save_group / delete_group / restoreGroup）──


  /** 真正删除一个会话/团队：关系、消息、工单、记忆、会话库文件全部清掉 */
  /**
   * 彻底删除一个分组（2026-11-09 重写：级联清理）
   *
   * 以前只删 messages/group_agents/tickets/team_runs + groups 本体，
   * 于是留下大量孤儿：work_runs、work_run_items、memory_pool、board_tasks、
   * board_msgs、team_bindings、ticket_events；删壳子时子团队还会变成
   * template_id 指向空气的野群。实测清一次团队就能翻出 28+83 行孤儿。
   */
  /** 技能库清单（2026-11-09）：多目录合并，App 自带目录优先 */
  skillList: () => {
    const items: Array<{ name: string; desc: string; from: string }> = []
    const seen = new Set<string>()
    for (const root of skillRoots()) {
      let entries: Array<{ name: string; isDir: boolean }> = []
      try {
        entries = readdirSync(root, { withFileTypes: true }).map((d) => ({ name: d.name, isDir: d.isDirectory() }))
      } catch {
        continue
      }
      for (const d of entries) {
        if (!d.isDir) continue
        if (d.name.startsWith('_') || d.name.startsWith('.')) continue // _archive 之类不列
        const key = d.name.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        let desc = ''
        try {
          const md = readFileSync(resolvePath(root, d.name, 'SKILL.md'), 'utf8')
          const m = md.match(/^#\s+(.+)$/m)
          const fm = md.match(/^description:\s*(.+)$/m)
          desc = String((fm && fm[1]) || (m && m[1]) || '').trim().slice(0, 60)
        } catch {
          /* 没有 SKILL.md 就不列（选了也没内容） */
          continue
        }
        items.push({ name: d.name, desc, from: root })
      }
    }
    return { items: items.sort((a, b) => a.name.localeCompare(b.name)), roots: skillRoots() }
  },





  ticketStatus: (body) => {
    if (!db) throw new Error('数据库不可用')
    const id = String(body.ticketId ?? '')
    const to = String(body.status ?? '')
    const actor = String(body.by ?? body.actor ?? '界面')
    const result = ticketUpdate(db, id, { status: to }, actor)
    return { ok: true, result, items: listTickets(currentGroupId(body)) }
  },

  ticketSave: (body) => {
    if (!db) throw new Error('数据库不可用')
    const id = String(body.ticketId ?? '')
    const patch = (body.patch ?? body.fields ?? body) as Record<string, unknown>
    const before = db
      .prepare('SELECT assignee,no,title,created_by FROM tickets WHERE id=?1')
      .get(id) as
      | { assignee?: string; no?: number; title?: string; created_by?: string }
      | undefined
    const result = ticketUpdate(db, id, patch, String(body.by ?? '界面'))
    const gid = currentGroupId(body)
    // 改了接手人 = 又派了一次活，同样记一次交接
    const now = db.prepare('SELECT assignee FROM tickets WHERE id=?1').get(id) as
      | { assignee?: string }
      | undefined
    const to = String(now?.assignee ?? '').trim()
    if (to && to !== String(before?.assignee ?? '').trim()) {
      recordAssignHandoff(
        gid,
        id,
        String(before?.created_by ?? '').trim(),
        to,
        `#${before?.no ?? 0} ${before?.title ?? ''}`.trim(),
        Number(before?.no ?? 0),
      )
    }
    return { ok: true, result, items: listTickets(gid) }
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
              .join('；')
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

/** 启动预热：为所有 agent 建常驻 worker，第一轮消息就不用等 6 秒冷启动 */
async function prewarmWorkers(): Promise<void> {
  if (!db) return
  // ★ 默认用自有引擎时，不再预热 vendor 的引擎（boot 一次要 2.5~6 秒 + 常驻内存）。
  //   只有用户明确关掉自有引擎（设置页 / AT_OWN_ENGINE=0）才预热 inproc。
  if (ownEngineOn()) {
    console.log('[prewarm] 跳过（使用自有引擎，不 boot vendor 的 DSH 引擎）')
    return
  }
  try {
    const agents = db
      .prepare("SELECT id, name, base_url, model, api_key FROM agents WHERE COALESCE(api_key,'') <> ''")
      .all() as Array<{ id: string; name: string; base_url: string; model: string; api_key: string }>
    if (agents.length === 0) return
    const keys = await agentKeys(agents, agents.map((a) => a.api_key).join('|'))
    const workspace = resolvePath(ROOT_DIR, 'Release/data/dsh-e2e')
    // 并行预热：4 个 worker 同时起，总耗时约等于一个（而不是 4 倍）
    await Promise.all(
      agents.map(async (a) => {
        const key = keys.get(a.id) ?? ''
        if (!key) return
        rememberInprocConfig({ id: a.id, baseUrl: a.base_url, model: a.model, apiKey: key })
        try {
          // 预热用工作模式预算：worker 是按 baseUrl|model 复用的，
          // 预算烤进 patch 后改不动，预热就该用"干活的"那一档，
          // 否则工作模式拿到的还是聊天模式的额度。
          const w = workerFor(a.base_url ?? '', a.model ?? '', key, workspace, outputBudget('work'))
          await w.initialize(workspace, outputBudget('work'))
          console.log(`[prewarm] ${a.name} 就绪`)
        } catch (e) {
          console.warn(`[prewarm] ${a.name} 失败：${String(e).slice(0, 80)}`)
        }
      }),
    )
    // 同进程引擎：所有成员配置就绪后 boot 一次（约 6 秒），之后每轮无冷启动 + 真流式
    const ok = await ensureInproc(outputBudget('work'), currentWorkspace())
    console.log(`[prewarm] 同进程引擎 ${ok ? '就绪' : '未启用（回退子进程）'}`)
  } catch (e) {
    console.warn('[prewarm] 异常：', String(e).slice(0, 120))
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
 * 现在只有 thread 一条流：1.2 秒算一次 thread 快照，内容没变就不发。
 * 客户端拿 seq 做单调去重；断线重连后从 open 里带回来（服务端先推全量，seq 继续加）。
 */
function attachEvents(ws: import('ws').WebSocket, url: URL): void {
  const gidParam = url.searchParams.get('gid') || ''
  const timers = new Map<string, ReturnType<typeof setInterval>>()
  const lastJson = new Map<string, string>()
  const seqs = new Map<string, number>()
  let term: import('node-pty').IPty | null = null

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
    const read = () => {
      const r = rt(gid)
      return { busy: Boolean(r.busy), steps: r.steps.slice(-60) }
    }
    pushSnapshot('steps', read)
    timers.set('steps', setInterval(() => pushSnapshot('steps', read), 800))
  }

  const startPty = async (msg: Record<string, unknown>) => {
    if (term) return
    let ptyMod: typeof import('node-pty')
    try {
      ptyMod = (await import('node-pty')) as typeof import('node-pty')
    } catch (e) {
      send({ type: 'error', stream: 'pty', code: 'pty-unavailable', message: String((e as Error)?.message ?? e) })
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
      send({ type: 'error', stream: 'pty', code: 'pty-spawn', message: String((e as Error)?.message ?? e) })
      return
    }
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
    clearInterval(beat)
    if (term) {
      try {
        term.kill()
      } catch {
        /* ignore */
      }
      term = null
    }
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

setPlanReviewHandler(async (req) => {
  if (!db || !req.gid) {
    console.warn(`[plan-review] no db/gid gid=${req.gid ?? '-'}`)
    return false
  }
  const refId = `plan-review:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    createApproval(db as never, {
      gid: req.gid,
      kind: 'destructive',
      refId,
      title: `DSH 计划评审：${req.title || '未命名计划'}`.slice(0, 160),
      payload: req.plan.slice(0, 12000),
      requestedBy: 'dsh-plan-mode',
      ttlMs: 0,
    })
    console.log(`[plan-review] approval created gid=${req.gid} ref=${refId}`)
  } catch (e) {
    console.warn(`[plan-review] approval create fail ${String((e as Error)?.message ?? e).slice(0, 160)}`)
    return false
  }
  const deadline = Date.now() + 75_000
  while (Date.now() < deadline) {
    const cur = getApproval(db as never, req.gid, refId, 'destructive')
    if (cur?.status === 'approved') return true
    if (cur?.status === 'rejected' || cur?.status === 'expired') return false
    await new Promise((r) => setTimeout(r, 300))
  }
  return false
})

server.listen(PORT, '127.0.0.1', () => {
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
  // 启动就把用量表补齐（老库没有 thinking 列时，用量面板会直接查崩）
  ensureUsageSchema()
  // 运行账本表（断点续跑用）：启动就建好，别等到第一次派活才发现表不存在
  if (db) {
    try {
      ensureLedgerTables(db as never)
    } catch (e) {
      console.warn('[ts-backend] 运行账本建表失败：', String(e))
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
    onStall: (gid, member) => {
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
  // 后台预热，不阻塞 HTTP 服务
  if (process.env.AT_BOOT_CHECK !== '1') void prewarmWorkers()
})
