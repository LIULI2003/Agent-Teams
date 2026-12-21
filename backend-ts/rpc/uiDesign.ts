/**
 * UI 设计简报 / 方向 RPC。
 *
 * 前端不再自己猜页面。两个命令都按 questionId 读取待确认的设计问题，
 * 用真实任务计划 + 仓库扫描 + 接口契约生成 JSON，并校验/持久化：
 *
 *   uiDesignBrief       → DesignBrief（每页带 source / confidence）
 *   uiDesignDirections  → 同一页面的三套方向（各自 token / 字体 / 圆角 / 密度）
 *
 * 模型不可用时返回 fallback，但 engine.status='fallback'，前端必须标「草稿推断」。
 */
import {
  buildBriefPrompt,
  buildDirectionsPrompt,
  inferDesignBrief,
  inferDirections,
  parseModelBrief,
  parseModelDirections,
  type DesignBrief,
  type DesignBriefInput,
  type DesignDirections,
  type DesignTaskLike,
} from '../core/uiDesignBrief.ts'
import { scanDesignRepo } from '../core/uiDesignRepo.ts'

type Row = Record<string, unknown>

type Db = {
  prepare: (sql: string) => {
    get: (...args: unknown[]) => unknown
    all: (...args: unknown[]) => unknown[]
    run: (...args: unknown[]) => unknown
  }
  exec?: (sql: string) => unknown
}

type QuestionRow = {
  id: string
  gid: string
  question?: string
  detail?: string
  kind?: string
  status?: string
}

export interface CompleteJsonInput {
  gid: string
  system: string
  user: string
  maxTokens: number
}

export interface CompleteJsonResult {
  ok: boolean
  text: string
  model: string
  error?: string
}

export interface UiDesignRpcDeps {
  db: Db | null
  currentGroupId: (body: Row) => string
  ensureUiDesignTables: () => void
  /** 用负责人模型生成 JSON；不实现时全部走 fallback。 */
  completeJson?: (input: CompleteJsonInput) => Promise<CompleteJsonResult>
  runTrace?: (message: string) => void
}

type BriefRecord = {
  question_id: string
  gid: string
  brief_json: string
  directions_json: string
  engine_json: string
  updated_at: string
}

function parseJson<T>(text: unknown): T | null {
  try {
    const parsed = JSON.parse(String(text ?? ''))
    return parsed && typeof parsed === 'object' ? parsed as T : null
  } catch {
    return null
  }
}

function detailOf(row: QuestionRow | undefined): Record<string, unknown> {
  return parseJson<Record<string, unknown>>(row?.detail) ?? {}
}

function tasksFrom(detail: Record<string, unknown>, body: Row): DesignTaskLike[] {
  const source = Array.isArray(body.tasks)
    ? body.tasks
    : Array.isArray(detail.tasks)
      ? detail.tasks
      : Array.isArray(detail.frontendTasks)
        ? detail.frontendTasks
        : []
  return source.map((task) => {
    const entry = (task && typeof task === 'object' ? task : {}) as Record<string, unknown>
    return {
      id: String(entry.id ?? ''),
      title: String(entry.title ?? ''),
      ask: String(entry.ask ?? ''),
      owner: String(entry.owner ?? ''),
      role: String(entry.role ?? ''),
      deliverable: Array.isArray(entry.deliverable) ? entry.deliverable.map(String) : [],
      phase: String(entry.phase ?? ''),
    }
  })
}

function publicScan(scan: ReturnType<typeof scanDesignRepo>) {
  return {
    workspacePath: scan.workspacePath,
    projectName: scan.projectName,
    framework: scan.framework,
    language: scan.language,
    contextLine: scan.contextLine,
    uiLibraryId: scan.uiLibraryId,
    uiLibraryName: scan.uiLibraryName,
    packageName: scan.packageName,
    pageCount: scan.pageFiles.length,
    componentFiles: scan.componentFiles,
    entityCount: scan.entities.length,
    operationCount: scan.apiOperations.length,
    contractFiles: scan.contractFiles,
    evidence: scan.evidence,
    scannedAt: scan.scannedAt,
  }
}

export function createUiDesignRpc(deps: UiDesignRpcDeps) {
  const { db, currentGroupId, ensureUiDesignTables } = deps

  function readQuestion(gid: string, questionId: string): QuestionRow | undefined {
    if (!db || !questionId) return undefined
    ensureUiDesignTables()
    try {
      return db
        .prepare('SELECT * FROM pending_questions WHERE id=?1 AND gid=?2')
        .get(questionId, gid) as QuestionRow | undefined
    } catch {
      return undefined
    }
  }

  function readRecord(gid: string, questionId: string): BriefRecord | undefined {
    if (!db || !questionId) return undefined
    ensureUiDesignTables()
    try {
      return db
        .prepare('SELECT * FROM ui_design_briefs WHERE question_id=?1 AND gid=?2')
        .get(questionId, gid) as BriefRecord | undefined
    } catch {
      return undefined
    }
  }

  function writeRecord(
    gid: string,
    questionId: string,
    patch: { brief?: DesignBrief; directions?: DesignDirections },
  ): void {
    if (!db || !questionId) return
    ensureUiDesignTables()
    const current = readRecord(gid, questionId)
    const briefJson = patch.brief ? JSON.stringify(patch.brief) : String(current?.brief_json ?? '')
    const directionsJson = patch.directions
      ? JSON.stringify(patch.directions)
      : String(current?.directions_json ?? '')
    const engineJson = JSON.stringify(patch.brief?.engine || parseJson(current?.engine_json) || {})
    const updatedAt = new Date().toISOString()
    try {
      db.prepare(
        `INSERT INTO ui_design_briefs (question_id,gid,brief_json,directions_json,engine_json,updated_at)
         VALUES (?1,?2,?3,?4,?5,?6)
         ON CONFLICT(question_id) DO UPDATE SET
           gid=excluded.gid, brief_json=excluded.brief_json, directions_json=excluded.directions_json,
           engine_json=excluded.engine_json, updated_at=excluded.updated_at`,
      ).run(questionId, gid, briefJson, directionsJson, engineJson, updatedAt)
    } catch (error) {
      deps.runTrace?.(`ui-design persist failed ${String((error as Error)?.message ?? error).slice(0, 160)}`)
    }
  }

  function inputFor(gid: string, questionId: string, body: Row): DesignBriefInput {
    const question = readQuestion(gid, questionId)
    const detail = detailOf(question)
    const goal = String(body.goal ?? detail.goal ?? question?.question ?? '').trim()
    const tasks = tasksFrom(detail, body)
    const workspacePath = String(body.workspacePath ?? detail.workspacePath ?? '').trim()
    const projectName = String(body.projectName ?? detail.projectName ?? '').trim()
    const planMarkdown = String(body.planMarkdown ?? detail.planMarkdown ?? '').trim()
    const scan = scanDesignRepo(workspacePath || process.cwd(), { planMarkdown })
    return {
      goal: goal || '设计当前业务界面',
      tasks,
      workspacePath: workspacePath || scan.workspacePath,
      projectName,
      planMarkdown,
      scan,
      model: '',
    }
  }

  async function generateBrief(gid: string, questionId: string, body: Row): Promise<{
    brief: DesignBrief
    scan: ReturnType<typeof scanDesignRepo>
    issues: string[]
    cached: boolean
  }> {
    const input = inputFor(gid, questionId, body)
    const cached = readRecord(gid, questionId)
    if (!body.refresh && cached?.brief_json) {
      const saved = parseJson<DesignBrief>(cached.brief_json)
      if (saved?.pages?.length) {
        return { brief: saved, scan: input.scan!, issues: [], cached: true }
      }
    }
    const forceFallback = body.forceFallback === true || body.mode === 'fallback'
    if (!forceFallback && deps.completeJson) {
      let issues: string[] = []
      try {
        const system = '你只输出一个合法 JSON 对象，不要输出 Markdown 或解释。所有字段名必须来自给定证据。'
        let prompt = buildBriefPrompt(input)
        let modelText = ''
        let modelName = ''
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const generated = await deps.completeJson({ gid, system, user: prompt, maxTokens: 5200 })
          if (!generated.ok || !generated.text.trim()) {
            issues = [String(generated.error || '模型没有返回内容')]
            break
          }
          modelText = generated.text
          modelName = generated.model
          const parsed = parseModelBrief(modelText, { ...input, model: modelName }, input.scan)
          if (parsed.ok) {
            const brief: DesignBrief = {
              ...parsed.brief,
              engine: {
                provider: 'model',
                model: modelName,
                status: 'ready',
                generatedAt: new Date().toISOString(),
                reason: '',
              },
            }
            writeRecord(gid, questionId, { brief })
            deps.runTrace?.(`ui-design brief model ok pages=${brief.pages.length}`)
            return { brief, scan: input.scan!, issues: [], cached: false }
          }
          issues = parsed.issues
          prompt = [
            buildBriefPrompt(input),
            '',
            '【上一次输出不合规，必须修正这些点】',
            ...parsed.issues.slice(0, 8).map((issue, index) => `${index + 1}. ${issue}`),
            '只返回修正后的完整 JSON。',
          ].join('\n')
        }
        deps.runTrace?.(`ui-design brief model rejected ${issues.join('；').slice(0, 200)}`)
      } catch (error) {
        issues = [String((error as Error)?.message ?? error)]
        deps.runTrace?.(`ui-design brief model failed ${issues[0].slice(0, 160)}`)
      }
      const fallback = inferDesignBrief({ ...input, scan: input.scan })
      fallback.engine.reason = `模型生成失败：${issues.slice(0, 3).join('；') || '未知原因'}`
      writeRecord(gid, questionId, { brief: fallback })
      return { brief: fallback, scan: input.scan!, issues, cached: false }
    }
    const fallback = inferDesignBrief({ ...input, scan: input.scan })
    writeRecord(gid, questionId, { brief: fallback })
    return { brief: fallback, scan: input.scan!, issues: [], cached: false }
  }

  return {
    /** 生成/读取 DesignBrief：每页带 source + confidence，字段经契约校验。 */
    uiDesignBrief: async (body: Row) => {
      const gid = currentGroupId(body)
      const questionId = String(body.questionId ?? '').trim()
      if (!db) throw new Error('数据库不可用')
      if (!gid) throw new Error('还没有选中会话')
      if (!questionId) throw new Error('缺少 questionId')
      const question = readQuestion(gid, questionId)
      if (!question) throw new Error('找不到这个设计问题')
      const { brief, scan, issues, cached } = await generateBrief(gid, questionId, body)
      return {
        ok: true,
        questionId,
        brief,
        engine: brief.engine,
        issues,
        cached,
        scan: publicScan(scan),
      }
    },

    /** 生成/读取三套方向：同一页面，各自 token / 字体 / 圆角 / 密度。 */
    uiDesignDirections: async (body: Row) => {
      const gid = currentGroupId(body)
      const questionId = String(body.questionId ?? '').trim()
      if (!db) throw new Error('数据库不可用')
      if (!gid) throw new Error('还没有选中会话')
      if (!questionId) throw new Error('缺少 questionId')
      const question = readQuestion(gid, questionId)
      if (!question) throw new Error('找不到这个设计问题')
      const cached = readRecord(gid, questionId)
      if (!body.refresh && cached?.directions_json) {
        const saved = parseJson<DesignDirections>(cached.directions_json)
        if (saved?.directions?.length === 3) {
          return { ok: true, questionId, ...saved, cached: true }
        }
      }
      let brief = parseJson<DesignBrief>(body.brief) || parseJson<DesignBrief>(cached?.brief_json)
      if (!brief?.pages?.length) {
        brief = (await generateBrief(gid, questionId, body)).brief
      }
      const forceFallback = body.forceFallback === true || body.mode === 'fallback'
      if (!forceFallback && deps.completeJson) {
        try {
          const generated = await deps.completeJson({
            gid,
            system: '你只输出一个合法 JSON 对象，不要输出 Markdown 或解释。',
            user: buildDirectionsPrompt(brief),
            maxTokens: 2600,
          })
          if (generated.ok && generated.text.trim()) {
            const parsed = parseModelDirections(generated.text, brief)
            if (parsed.ok) {
              const result: DesignDirections = {
                ...parsed.result,
                engine: {
                  provider: 'model',
                  model: generated.model,
                  status: 'ready',
                  reason: '',
                },
              }
              writeRecord(gid, questionId, { directions: result })
              deps.runTrace?.(`ui-design directions model ok count=${result.directions.length}`)
              return { ok: true, questionId, ...result, cached: false }
            }
            deps.runTrace?.(`ui-design directions rejected ${parsed.issues.join('；').slice(0, 160)}`)
          }
        } catch (error) {
          deps.runTrace?.(`ui-design directions failed ${String((error as Error)?.message ?? error).slice(0, 160)}`)
        }
      }
      const fallback = inferDirections(brief)
      writeRecord(gid, questionId, { directions: fallback })
      return { ok: true, questionId, ...fallback, cached: false }
    },
  }
}
