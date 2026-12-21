/**
 * 组件的视觉适配画像（2026-12-18）。
 *
 * Uiverse 与 DawnUI 都是社区作品：渐变、跑马灯、3D 投影、外部图片都有。
 * 本项目自己的纪律是「灰阶 + 一个强调色、细发丝线、静阴影、不堆装饰」
 * （见 ui-react/src/app-skin.css 顶部那段注释）。
 *
 * 这里按这条纪律给组件算一个适配分：色数多、带渐变、带动画、投影过重、
 * 依赖外部资源的，拿回来都要整块改写，分就低。特征全部从 CSS/HTML/JS 静态分析得到。
 */

export type StyleProfile = {
  colors: number
  gradients: number
  animations: number
  heavyShadows: number
  externalAssets: number
  selfContained: boolean
  /** 2 = 自带 CSS 可直接渲染；1 = 其它；0 = 只有 Tailwind 类 */
  style: number
  /** 0-100，越高越接近本项目视觉语言；-1 = 只有摘要没代码，算不出来 */
  fit: number
  notes: string[]
}

export const FIT_RULES = {
  colorBudget: 3,
  colorPenalty: 5,
  gradientPenalty: 10,
  gradientCap: 2,
  animationPenalty: 8,
  animationCap: 2,
  shadowPenalty: 6,
  shadowCap: 2,
  externalPenalty: 22,
  /** 偏离总量越大，适配分按指数衰减：偏离 60 分约等于打对折。 */
  decay: 60,
}

const COLOR_PATTERN = /#[0-9a-f]{3,8}\b|\brgba?\([^)]*\)|\bhsla?\([^)]*\)/gi
const profileCache = new Map<string, StyleProfile>()

export type StyleInput = {
  /** 组件样式（CSS 文本）。 */
  css?: string
  /** 组件主体（HTML 或 JS 文本）。 */
  body?: string
  /** 渲染方式提示：2 = 自带 CSS，1 = 其它，0 = 只有 Tailwind 类。 */
  style?: number
}

/** 算一次画像（不走缓存）。 */
export function analyzeStyle(input: StyleInput): StyleProfile {
  const css = String(input.css || '')
  const body = String(input.body || '')
  const style = input.style ?? (css.trim() ? 2 : 1)
  if (!css && !body) {
    return {
      colors: 0,
      gradients: 0,
      animations: 0,
      heavyShadows: 0,
      externalAssets: 0,
      selfContained: false,
      style,
      fit: -1,
      notes: ['仅摘要'],
    }
  }
  const source = `${css}\n${body}`
  const colors = new Set(
    (source.match(COLOR_PATTERN) || []).map((value) => value.toLowerCase().replace(/\s+/g, '')),
  )
  const gradients = (source.match(/linear-gradient|radial-gradient|conic-gradient/gi) || []).length
  const animations = (source.match(/@keyframes|animation\s*:/gi) || []).length
  const heavyShadows = (source.match(/box-shadow\s*:[^;}]*/gi) || []).filter((rule) =>
    [...rule.matchAll(/(\d+)px/g)].some((match) => Number(match[1]) >= 18),
  ).length
  const externalAssets = (
    source.match(/url\(\s*['"]?https?:|\b(?:src|href)\s*=\s*['"]https?:/gi) || []
  ).length

  const notes: string[] = []
  if (colors.size > FIT_RULES.colorBudget) notes.push(`${colors.size} 种颜色`)
  if (gradients) notes.push('含渐变')
  if (animations) notes.push('含动画')
  if (heavyShadows) notes.push('重投影')
  if (externalAssets) notes.push('依赖外部资源')
  if (!css.trim()) notes.push('无独立 CSS')

  let penalty = Math.max(0, colors.size - FIT_RULES.colorBudget) * FIT_RULES.colorPenalty
  penalty += Math.min(FIT_RULES.gradientCap, gradients) * FIT_RULES.gradientPenalty
  penalty += Math.min(FIT_RULES.animationCap, animations) * FIT_RULES.animationPenalty
  penalty += Math.min(FIT_RULES.shadowCap, heavyShadows) * FIT_RULES.shadowPenalty
  penalty += externalAssets * FIT_RULES.externalPenalty
  const fit = Math.round(100 * Math.exp(-penalty / FIT_RULES.decay))

  return {
    colors: colors.size,
    gradients,
    animations,
    heavyShadows,
    externalAssets,
    selfContained: Boolean(css.trim()) && externalAssets === 0,
    style,
    fit: Math.max(0, Math.min(100, fit)),
    notes,
  }
}

/** 带缓存的版本：同一个 id 只算一次；只有摘要（没代码）的不进缓存。 */
export function styleProfile(id: string, input: StyleInput): StyleProfile {
  const css = String(input.css || '')
  const body = String(input.body || '')
  if (!css.trim() && !body.trim()) return analyzeStyle(input)
  const cached = profileCache.get(id)
  if (cached) return cached
  const profile = analyzeStyle(input)
  profileCache.set(id, profile)
  return profile
}
