/**
 * Review 返修与最终交付门。
 *
 * Review 任务本身通过不代表实现没有问题：Review 的职责是发现问题。这里把打回的
 * Review 追溯回它依赖的开发任务，重开原任务、带上 Review 证据返工，再复跑失败
 * 的 Review；只要复测仍未通过，收口就必须被阻断。
 */
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import type { GraphTask, TaskOutcome } from './orchestrator.ts'
import { loadRecipe, runSmoke, type SmokeResult } from '../capability/smoke.ts'
import {
  auditContractImplementation,
  extractMachineContract,
  type MachineContract,
} from './contractGate.ts'

export interface ReviewFinding {
  reviewTaskId: string
  targets: string[]
  report: string
  reviewer: string
}

export interface ReviewReworkPlan {
  findings: ReviewFinding[]
  devTasks: GraphTask[]
  reviewTasks: GraphTask[]
  unresolved: string[]
}

export interface FinalDeliveryReport {
  ok: boolean
  contract: string
  smoke: Array<{ label: string; result: SmokeResult }>
  issues: string[]
  elapsedMs: number
}

function isReviewTask(task: GraphTask | undefined): boolean {
  if (!task) return false
  if (task.phase === 'test') return true
  return /测试|审查|review|qa|验收/i.test(String(task.role ?? ''))
}

function isIntegrationTask(task: GraphTask | undefined): boolean {
  return /集成|整合|integrator/i.test(String(task?.role ?? ''))
}

function devDependencies(taskId: string, byId: Map<string, GraphTask>, seen = new Set<string>()): string[] {
  if (seen.has(taskId)) return []
  seen.add(taskId)
  const task = byId.get(taskId)
  if (!task) return []
  const out: string[] = []
  for (const dep of task.deps ?? []) {
    if (dep.startsWith('file:')) continue
    const upstream = byId.get(dep)
    if (!upstream) continue
    if (isReviewTask(upstream) || isIntegrationTask(upstream)) {
      out.push(...devDependencies(upstream.id, byId, seen))
    } else {
      out.push(upstream.id)
    }
  }
  return [...new Set(out)]
}

/** 找出被 Review 打回的任务，以及它们真正对应的开发任务。 */
export function collectReviewFindings(
  tasks: GraphTask[],
  outcomes: TaskOutcome[],
  workspace = '',
): { findings: ReviewFinding[]; unresolved: string[] } {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const outcomeById = new Map(outcomes.map((outcome) => [outcome.id, outcome]))
  const findings: ReviewFinding[] = []
  const unresolved: string[] = []
  for (const task of tasks) {
    if (!isReviewTask(task)) continue
    const outcome = outcomeById.get(task.id)
    if (!outcome) continue
    const report = [
      `Review 任务：${task.title || task.id}`,
      outcome.text,
      outcome.verifyOutput,
      ...(workspace
        ? outcome.files
            .filter((file) => /\.(?:md|txt)$/i.test(file))
            .slice(0, 4)
            .map((file) => {
              const abs = isAbsolute(file) ? file : resolve(workspace, file)
              const rel = relative(workspace, abs)
              if (rel.startsWith('..') || isAbsolute(rel)) return ''
              try {
                return readFileSync(abs, 'utf8').slice(-12_000)
              } catch {
                return ''
              }
            })
        : []),
    ]
      .filter(Boolean)
      .join('\n')
    const hasBlockingFinding =
      /\bP[01](?:-\d+)?\b/i.test(report) &&
      !/(?:未发现|没有|无)\s*P[01]/i.test(report.slice(-1200))
    if (!outcome.testFailed && !hasBlockingFinding) continue
    const targets = devDependencies(task.id, byId)
    const trimmedReport = report.slice(-5000)
    if (!targets.length) {
      unresolved.push(`${task.id} 未通过，但依赖链里找不到可返工的原开发任务`)
      continue
    }
    findings.push({
      reviewTaskId: task.id,
      targets,
      report: trimmedReport,
      reviewer: outcome.actualOwner || outcome.owner || task.owner,
    })
  }
  return { findings, unresolved }
}

/**
 * 生成一轮最小返修图：只重开被 Review 点名的开发任务和失败的 Review，
 * 不重跑无关任务，避免把一次小修复拖成全量重做。
 */
export function buildReviewReworkPlan(tasks: GraphTask[], findings: ReviewFinding[]): ReviewReworkPlan {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const targetIds = new Set(findings.flatMap((finding) => finding.targets))
  const reviewIds = new Set(findings.map((finding) => finding.reviewTaskId))
  const devTasks = [...targetIds]
    .map((id) => byId.get(id))
    .filter((task): task is GraphTask => Boolean(task))
    .map((task) => ({
      ...task,
      deps: task.deps.filter((dep) => dep.startsWith('file:') || targetIds.has(dep)),
      deliverable: [...task.deliverable],
    }))
  const reviewTasks = [...reviewIds]
    .map((id) => byId.get(id))
    .filter((task): task is GraphTask => Boolean(task))
    .map((task) => ({
      ...task,
      deps: [...new Set([...task.deps.filter((dep) => dep.startsWith('file:') || targetIds.has(dep)), ...targetIds])],
      deliverable: [...task.deliverable],
    }))
  return {
    findings,
    devTasks,
    reviewTasks,
    unresolved: findings
      .filter((finding) => !finding.targets.length)
      .map((finding) => finding.reviewTaskId),
  }
}

/** 用新一轮结果覆盖同 id 的旧结果，保留无关任务。 */
export function mergeOutcomes(previous: TaskOutcome[], next: TaskOutcome[]): TaskOutcome[] {
  const merged = new Map(previous.map((outcome) => [outcome.id, outcome]))
  for (const outcome of next) merged.set(outcome.id, outcome)
  return [...merged.values()]
}

function hasAuthContract(contract: MachineContract | null): boolean {
  if (!contract) return false
  const text = JSON.stringify(contract)
  return /"security"|bearer|jwt|\/auth\/login|40100/i.test(text)
}

function authProbePath(contract: MachineContract | null): string | undefined {
  if (!contract) return undefined
  for (const [path, methods] of Object.entries(contract.paths ?? {})) {
    if (!methods || typeof methods !== 'object') continue
    if (!('get' in methods) || path.includes('{')) continue
    if (/auth|login|register/i.test(path)) continue
    return path
  }
  return undefined
}

/** 运行时冒烟目标：自带整项目配方时跑根目录；分离项目则后端、前端各跑一次。 */
function smokeTargets(workspace: string): Array<{ label: string; dir: string }> {
  if (existsSync(join(workspace, '.agentteams', 'test.json'))) {
    const loaded = loadRecipe(workspace)
    const cwd = String(loaded.recipe.cwd ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const out = [{ label: '整项目接口与流程', dir: workspace }]
    // 自带配方在 backend 子目录时，前端页面仍要单独起一次，避免“接口通了但页面白屏”。
    if (cwd === 'backend' && existsSync(join(workspace, 'frontend', 'package.json'))) {
      out.push({ label: '前端页面', dir: join(workspace, 'frontend') })
    }
    return out
  }
  const targets: Array<{ label: string; dir: string }> = []
  if (existsSync(join(workspace, 'backend', 'pom.xml'))) {
    targets.push({ label: '后端接口', dir: join(workspace, 'backend') })
  }
  if (existsSync(join(workspace, 'frontend', 'package.json'))) {
    targets.push({ label: '前端页面', dir: join(workspace, 'frontend') })
  }
  if (!targets.length) {
    if (existsSync(join(workspace, 'pom.xml')) || existsSync(join(workspace, 'package.json'))) {
      targets.push({ label: '项目', dir: workspace })
    }
  }
  return targets
}

/**
 * 最终交付门。
 *
 * 构建已经由 verifyWorkspace 跑过，这里不重复 build；只复用产物执行：
 *   · 静态契约一致性；
 *   · 后端启动 + 接口探针；
 *   · 前端页面启动 + 页面探针。
 */
export async function runFinalDeliveryGate(
  workspace: string,
  opts: {
    markdown?: string
    reachableWorkspace?: string
    authRequired?: boolean
    log?: (message: string) => void
  } = {},
): Promise<FinalDeliveryReport> {
  const started = Date.now()
  const issues: string[] = []
  const smoke: Array<{ label: string; result: SmokeResult }> = []
  let contractText = '未提供机器契约，跳过静态契约对比。'
  const extracted = opts.markdown ? extractMachineContract(opts.markdown) : { contract: null, error: '' }
  const contract = extracted.contract
  const authRequired = opts.authRequired === true || hasAuthContract(contract)
  if (contract) {
    const audit = auditContractImplementation(opts.reachableWorkspace || workspace, contract, 'all')
    contractText = audit.detail
    if (!audit.ok) issues.push(...audit.issues)
  }

  const hasProjectRecipe = existsSync(join(workspace, '.agentteams', 'test.json'))
  if (authRequired && !hasProjectRecipe) {
    issues.push(
      '这是带鉴权的项目，但没有 `.agentteams/test.json`；系统无法证明真实登录 → 列表 → CRUD 流程。请让测试任务提供该配方。',
    )
  }

  const targets = smokeTargets(workspace)
  if (authRequired && !hasProjectRecipe) {
    // 已知无法完成认证链路时不再空跑两个服务；构建结果已经在本步之前取得。
  } else if (!targets.length) {
    issues.push('没有识别到可启动的后端或前端，无法完成页面/接口冒烟。')
  } else {
    for (const target of targets) {
      opts.log?.(`delivery-smoke start ${target.label} ${target.dir}`)
      try {
        const result = await runSmoke(target.dir, {
          skipBuild: true,
          skipInstall: true,
          authProbePath: target.label.includes('后端') ? authProbePath(contract) : undefined,
        })
        smoke.push({ label: target.label, result })
        if (!result.ok) {
          issues.push(
            `${target.label}冒烟未通过：${result.error || result.steps.find((step) => !step.ok)?.output || '未知原因'}`,
          )
        }
      } catch (e) {
        issues.push(`${target.label}冒烟执行异常：${String((e as Error)?.message ?? e).slice(0, 300)}`)
      }
      opts.log?.(`delivery-smoke ${target.label} ${smoke.at(-1)?.result.ok ? 'ok' : 'fail'}`)
    }
  }

  if (authRequired && hasProjectRecipe) {
    const { recipe } = loadRecipe(workspace)
    const probes = recipe.probes ?? []
    const loginPath = recipe.login?.path || ''
    const hasLogin = Boolean(loginPath)
    const hasList = probes.some(
      (probe) =>
        String(probe.method || 'GET').toUpperCase() === 'GET' &&
        probe.path !== loginPath,
    )
    const hasMutation = probes.some(
      (probe) =>
        ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(probe.method || '').toUpperCase()) &&
        probe.path !== loginPath,
    )
    if (!hasLogin) issues.push('`.agentteams/test.json` 缺少 login 配置，不能证明登录流程。')
    if (!hasList) issues.push('`.agentteams/test.json` 缺少登录后的列表 GET 探针。')
    if (!hasMutation) issues.push('`.agentteams/test.json` 缺少登录后的新增/修改/删除探针。')
  }

  return {
    ok: issues.length === 0,
    contract: contractText,
    smoke,
    issues: [...new Set(issues)],
    elapsedMs: Date.now() - started,
  }
}

export function formatFinalDeliveryReport(report: FinalDeliveryReport): string {
  const lines = [
    `${report.ok ? '通过' : '未通过'}｜契约与运行时交付门（${Math.round(report.elapsedMs / 1000)}s）`,
    report.contract,
  ]
  for (const item of report.smoke) {
    lines.push(
      `${item.result.ok ? '✓' : '✗'} ${item.label}：${item.result.stack} · 端口 ${item.result.port} · ${item.result.probes.length} 个探针`,
    )
    for (const probe of item.result.probes) {
      lines.push(`  ${probe.ok ? '✓' : '✗'} ${probe.method} ${probe.path} → ${probe.status}（期望 ${probe.expect}）`)
    }
  }
  if (report.issues.length) lines.push('问题：', ...report.issues.map((issue) => `· ${issue}`))
  return lines.join('\n')
}
