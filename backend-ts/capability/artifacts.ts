/**
 * 项目阶段产物：把批准的计划落成可读文件，给成员/下一轮 fresh context 当权威输入。
 *
 * 这不是 DSH 的 workspace-changes，也不是完整的 PRD 生成器；
 * 只把 plan 已确定的字段稳定写盘，避免每轮重读聊天记录。
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface ArtifactPlan {
  goal?: string
  scope?: string
  assumptions?: string[]
  acceptance?: string[]
  contract?: string
  tasks?: Array<Record<string, unknown>>
}

export interface ArtifactResult {
  dir: string
  files: string[]
}

function bullet(items: string[] | undefined, empty = '（未填写）'): string {
  const list = (items || []).map((x) => String(x ?? '').trim()).filter(Boolean)
  return list.length ? list.map((x) => `- ${x}`).join('\n') : empty
}

function taskRows(tasks: Array<Record<string, unknown>> | undefined): string {
  const list = tasks || []
  if (!list.length) return '（未拆任务）'
  return [
    '| id | owner | 任务 | 依赖 | 产出 | 验收 |',
    '|---|---|---|---|---|---|',
    ...list.map((t) => {
      const deps = Array.isArray(t.deps) ? t.deps.join('、') : ''
      const deliverable = Array.isArray(t.deliverable) ? t.deliverable.join('、') : ''
      return `| ${String(t.id ?? '')} | ${String(t.to ?? t.owner ?? '')} | ${String(t.ask ?? t.title ?? '').replace(/\|/g, '\\|')} | ${deps} | ${deliverable} | ${String(t.verify ?? '')} |`
    }),
  ].join('\n')
}

/**
 * 写一次计划产物。已存在的 PROGRESS.md 不覆盖（保留上一轮进度）。
 * @returns 写入的目录和文件名
 */
export function writePlanArtifacts(
  workspace: string,
  runId: string,
  plan: ArtifactPlan,
): ArtifactResult {
  const safeRun = String(runId || 'run').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 64)
  const dir = join(workspace, '.agentteams', safeRun)
  mkdirSync(dir, { recursive: true })
  const files: string[] = []
  const write = (name: string, text: string, overwrite = true) => {
    const p = join(dir, name)
    if (!overwrite && existsSync(p)) return
    writeFileSync(p, text.endsWith('\n') ? text : `${text}\n`, 'utf8')
    files.push(p)
  }

  write(
    'PRD.md',
    [
      `# PRD · ${plan.goal || '未命名项目'}`,
      '',
      '## 目标',
      plan.goal || '（未填写）',
      '',
      '## 范围',
      plan.scope || '（未填写）',
      '',
      '## 假设',
      bullet(plan.assumptions),
      '',
      '## 验收标准',
      bullet(plan.acceptance),
      '',
      '## 任务图',
      taskRows(plan.tasks),
      '',
    ].join('\n'),
  )

  write(
    'ARCH.md',
    [
      `# 架构 · ${plan.goal || '未命名项目'}`,
      '',
      '## 契约',
      plan.contract || '（未填写）',
      '',
      '## 任务归属',
      taskRows(plan.tasks),
      '',
    ].join('\n'),
  )

  write(
    'API.md',
    [
      `# API · ${plan.goal || '未命名项目'}`,
      '',
      plan.contract || '（契约里没有单独列 API）',
      '',
    ].join('\n'),
  )

  write('TASKS.json', `${JSON.stringify({ runId, ...plan }, null, 2)}\n`)
  write(
    'PROGRESS.md',
    [
      `# 进度 · ${plan.goal || '未命名项目'}`,
      '',
      `- run: ${runId}`,
      `- 状态: 进行中`,
      `- 更新时间: ${new Date().toISOString()}`,
      '',
      '## 任务',
      ...(plan.tasks || []).map(
        (t) => `- [ ] ${String(t.id ?? '')} ${String(t.to ?? t.owner ?? '')}：${String(t.ask ?? '')}`,
      ),
      '',
    ].join('\n'),
    false,
  )

  return { dir, files }
}
