/** 前端任务开工前的 UI 设计闸：识别、构造上下文、解析用户选择。 */

export type UiDesignTaskLike = {
  id: string
  title: string
  ask: string
  owner: string
  deliverable?: string[]
  role?: string
  phase?: 'dev' | 'test'
}

const UI_FILE = /\.(?:tsx|jsx|vue|svelte|css|scss|sass|less|html)$/i
const UI_TEXT = /前端|页面|界面|看板|仪表盘|工作台|控制台|组件|样式|布局|交互|路由|导航|响应式|移动端|ui\b|ux\b/i
const BACKEND_ONLY = /^(?:实现|开发|修复|修改)?\s*(?:后端|服务端|数据库|接口|api|脚本|迁移)/i
const DESIGN_VERB =
  /(?:做|实现|搭建|创建|交付|重新设计|重做|改版|设计|美化|升级).{0,48}(?:页面|界面|看板|仪表盘|工作台|控制台|登录页|视觉|布局|主题|ui\b|ux\b)/i
const EXPLICIT_DESIGN = /(?:ui|ux)\s*设计|界面设计|视觉设计|设计系统|设计画布|重新设计|重做|改版|换肤/i
const MAINTENANCE =
  /修复|修正|修掉|缺陷|bug|报错|不一致|构建失败|编译失败|测试失败|依赖|补齐|补全|p[0-3][-:]?\d*|能跑|能用|能交/i
const STRONG_DESIGN = /(?:ui|ux)\s*设计|界面设计|视觉设计|设计系统|重新设计|重做|改版|美化|换肤|主题设计/i

/** 只看“会交付用户界面”的开发任务；测试任务和纯后端任务不触发。 */
export function isFrontendGraphTask(task: UiDesignTaskLike): boolean {
  if (!task || task.phase === 'test') return false
  const role = String(task.role ?? '')
  const text = `${task.title ?? ''}\n${task.ask ?? ''}`
  const files = Array.isArray(task.deliverable) ? task.deliverable : []
  const hasUiFile = files.some((file) => UI_FILE.test(String(file)))
  const uiText = UI_TEXT.test(`${role}\n${text}`)
  if (BACKEND_ONLY.test(text.trim()) && !hasUiFile) return false
  return hasUiFile || /前端|ui\s*设计|ux|样式|页面|界面/i.test(role) || (uiText && files.length > 0)
}

/**
 * 只有“真的要设计界面”时才展示设计提案。
 *
 * 仅有 .vue/.tsx 文件或“页面/表单”字样，不足以证明用户要换视觉：
 * 修字段、补依赖、修构建、P0/P1 缺陷修复都属于工程返工，必须直接开工。
 */
export function shouldOfferUiDesign(goal: string, tasks: UiDesignTaskLike[]): boolean {
  const frontendTasks = (tasks ?? []).filter(isFrontendGraphTask)
  if (!frontendTasks.length) return false
  const goalText = String(goal ?? '').trim()
  const taskText = frontendTasks
    .map((task) => `${task.title}\n${task.ask}`)
    .join('\n')
  const combined = `${goalText}\n${taskText}`
  const designIntent =
    DESIGN_VERB.test(goalText) ||
    EXPLICIT_DESIGN.test(goalText) ||
    DESIGN_VERB.test(taskText) ||
    EXPLICIT_DESIGN.test(taskText)
  if (!designIntent) return false
  if (MAINTENANCE.test(combined) && !STRONG_DESIGN.test(goalText)) return false
  return true
}

/** 旧版本留下的 ui-design pending question 是否仍符合新触发规则。 */
export function isUiDesignQuestionCurrent(detail: string): boolean {
  try {
    const payload = JSON.parse(String(detail ?? '{}')) as {
      goal?: string
      tasks?: UiDesignTaskLike[]
      frontendTasks?: UiDesignTaskLike[]
    }
    const tasks = Array.isArray(payload.tasks)
      ? payload.tasks
      : Array.isArray(payload.frontendTasks)
        ? payload.frontendTasks
        : []
    return shouldOfferUiDesign(String(payload.goal ?? ''), tasks)
  } catch {
    return false
  }
}

export function buildUiDesignQuestionPayload(input: {
  goal: string
  runId: string
  workspacePath: string
  projectName?: string
  tasks: UiDesignTaskLike[]
  triggerTaskId: string
}) {
  const frontendTasks = input.tasks.filter(isFrontendGraphTask)
  return {
    type: 'ui-design',
    version: 2,
    goal: String(input.goal ?? ''),
    runId: String(input.runId ?? ''),
    workspacePath: String(input.workspacePath ?? ''),
    projectName: String(input.projectName ?? ''),
    triggerTaskId: String(input.triggerTaskId ?? ''),
    tasks: input.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      ask: task.ask,
      owner: task.owner,
      role: task.role ?? '',
      deliverable: task.deliverable ?? [],
      phase: task.phase ?? 'dev',
    })),
    frontendTasks: frontendTasks.map((task) => ({
      id: task.id,
      title: task.title,
      ask: task.ask,
      owner: task.owner,
      role: task.role ?? '',
      deliverable: task.deliverable ?? [],
    })),
    featureNames: frontendTasks.map((task) => task.title).filter(Boolean),
  }
}

/** 用户选择转成给执行成员的硬约束；取消时沿用现有视觉，不阻塞任务。 */
export function designBriefFromAnswer(answer: string): string {
  const raw = String(answer ?? '').trim()
  try {
    const parsed = JSON.parse(raw) as {
      type?: string
      choice?: string
      implementationPrompt?: string
      design?: Record<string, unknown> & {
        kitName?: string
        pages?: Array<{ name?: string; route?: string }>
      }
      designState?: Record<string, unknown>
    }
    if (parsed?.type === 'ui-design' && parsed.choice === 'keep-existing') {
      return '【UI 预检】用户选择沿用项目现有视觉和组件。不要引入新的 UI 套件，只按现有设计语言完成前端任务。'
    }
    if (parsed?.type === 'ui-design' && (parsed.implementationPrompt || parsed.designState || parsed.design)) {
      const spec = parsed.designState ?? parsed.design
      const structured = spec
        ? JSON.stringify(spec, null, 2).slice(0, 48_000)
        : ''
      const prompt = String(parsed.implementationPrompt ?? '').slice(0, 32_000)
      return [
        '【已确认 UI 方案】',
        prompt,
        structured ? '【结构化设计规格】' : '',
        structured,
        '以上页面、路由、组件、令牌、响应式和文案是硬约束；任何取舍必须写进交付结果。',
      ].filter(Boolean).join('\n\n')
    }
  } catch {
    /* 兼容用户直接输入的文本 */
  }
  return raw ? `【已确认 UI 方案】\n${raw.slice(0, 24_000)}` : ''
}

export function createUiDesignGate(input: {
  goal: string
  runId: string
  workspacePath: string
  projectName: string
  tasks: UiDesignTaskLike[]
  ask: (request: { question: string; detail: string }) => Promise<string>
  trace?: (message: string) => void
}) {
  const enabled = String(process.env.AT_UI_DESIGN ?? '') === '1'
    && shouldOfferUiDesign(input.goal, input.tasks)
  let pending: Promise<string> | null = null
  return async (task: UiDesignTaskLike): Promise<string> => {
    if (!enabled) {
      input.trace?.('ui-design skipped no-explicit-design-intent')
      return ''
    }
    if (!isFrontendGraphTask(task)) return ''
    if (pending) return pending
    pending = (async () => {
      let brief = ''
      try {
        const payload = buildUiDesignQuestionPayload({
          goal: input.goal,
          runId: input.runId,
          workspacePath: input.workspacePath,
          projectName: input.projectName,
          tasks: input.tasks,
          triggerTaskId: task.id,
        })
        const answer = await input.ask({
          question: `分工已完成，前端任务「${task.title}」即将开始。请确认整套 UI 方案。`,
          detail: JSON.stringify(payload),
        })
        brief = designBriefFromAnswer(answer)
        input.trace?.(`ui-design decision task=${task.id} bytes=${brief.length}`)
      } catch (e) {
        input.trace?.(`ui-design skipped ${String((e as Error)?.message ?? e).slice(0, 160)}`)
        brief =
          '【UI 预检】设计确认未完成或已超时，沿用项目现有视觉和组件继续前端任务；不要因此阻塞原任务。'
      }
      return brief
    })()
    return pending
  }
}

