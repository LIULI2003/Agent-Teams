#!/usr/bin/env node
/** Uiverse 本地快照、RPC 适配与安全约束验收。 */
import {
  uiverseGet,
  uiverseGetMany,
  uiverseList,
  uiverseMetadata,
  uiverseRecommend,
  uiverseSearch,
} from './capability/uiverse.ts'

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

const metadata = uiverseMetadata()
check('固定 Uiverse 快照共 3802 个组件', metadata.total === 3802, String(metadata.total))
check('包含 11 个官方分类', Object.keys(metadata.categories || {}).length === 11)
check('来源与固定提交已记录', metadata.provenance?.commit === 'adbd2adde0a299a3956ea288fb444ec01891ca41')
check('许可证为 MIT', metadata.provenance?.license === 'MIT')
check('拉取时间已记录', Boolean(metadata.provenance?.fetchedAt))

const buttons = uiverseList({ category: 'Buttons', offset: 0, limit: 6 })
check('按钮分类可读取', buttons.total === 1231 && buttons.items.length === 6, `${buttons.total}/${buttons.items.length}`)
check('未知或越界分类不会读取磁盘', uiverseList({ category: '../server', limit: 1 }).total === 0)
check(
  '预览返回真实 HTML（CSS 可为独立、内嵌或 Tailwind 类）',
  buttons.items.every((item) => item.html && (item.css || /<style\b|<[^>]+\sclass=/i.test(item.html))),
)
check('每个组件都有作者和来源', buttons.items.every((item) => item.creator && item.sourceUrl))
check('接口不重复返回 rawHtml', buttons.items.every((item) => !('rawHtml' in item)))

const searched = uiverseSearch({ query: 'button', limit: 8 })
check('搜索能命中真实组件', searched.total > 0 && searched.items.length > 0, `${searched.total}/${searched.items.length}`)
check(
  '搜索结果带真实适配度（不是"仅摘要"）',
  searched.items.every((item) => item.profile && item.profile.fit >= 0 && Array.isArray(item.profile.notes)),
)
const searchFits = searched.items.map((item) => item.profile.fit)
check(
  '搜索结果在同等匹配度下按适配度排序',
  searchFits.every((fit, index) => index === 0 || searchFits[index - 1] >= fit),
)
const paged = uiverseSearch({ query: 'button', offset: 4, limit: 4, includeCode: true })
check(
  '搜索结果支持分页并返回原始代码',
  paged.total === searched.total
    && paged.items.length > 0
    && paged.items.every((item) => item.html && (item.css || /<style\b/i.test(item.html))),
)

const id = buttons.items[0]?.id
const one = uiverseGet({ id })
check('可按 id 读取单组件', one.id === id && Boolean(one.html && one.creator) && !('rawHtml' in one))
check('单组件带快照来源', one.provenance?.commit === metadata.provenance?.commit)

const recommended = uiverseRecommend({
  taskId: 'verify-88',
  prompt: '做一个带登录表单、加载动画、通知和设置开关的管理后台',
  categories: 'all',
  perCategory: 8,
  seed: 'verify-88',
})
check('推荐覆盖全部分类', recommended.categories === 11, String(recommended.categories))
check('每个分类正好 8 个组件', recommended.groups.every((group) => group.count === 8 && group.items.length === 8))
check('推荐包总计 88 个组件', recommended.total === 88, String(recommended.total))
check('推荐组件全部唯一', new Set(recommended.groups.flatMap((group) => group.items.map((item) => item.id))).size === 88)
check('推荐组件带功能用途', recommended.groups.flatMap((group) => group.items).every((item) => item.recommendedUse))
const repeated = uiverseRecommend({
  taskId: 'verify-88',
  prompt: '做一个带登录表单、加载动画、通知和设置开关的管理后台',
  categories: 'all',
  perCategory: 8,
  seed: 'verify-88',
})
check('同一任务与种子结果稳定', JSON.stringify(recommended.groups) === JSON.stringify(repeated.groups))
const rerolled = uiverseRecommend({
  taskId: 'verify-88',
  prompt: '做一个带登录表单、加载动画、通知和设置开关的管理后台',
  categories: 'all',
  perCategory: 8,
  seed: 'verify-88:reroll',
})
check('换种子不改变推荐结果（排序是确定的）', JSON.stringify(recommended.groups) === JSON.stringify(rerolled.groups))
const loaderItems = recommended.groups.find((group) => group.category === 'loaders')?.items || []
check('功能词会影响对应分类排序', loaderItems.some((item) => item.relevance >= 4))
check(
  '每个推荐组件都带视觉适配画像',
  recommended.groups
    .flatMap((group) => group.items)
    .every((item) => item.profile && item.profile.fit >= 0 && item.profile.notes.length >= 0),
)
check(
  '每个分类内按适配度排序（高适配在前）',
  recommended.groups.every((group) =>
    group.items.every((item, index, items) => index === 0 || items[index - 1].profile.fit >= item.profile.fit),
  ),
)

const taskScoped = uiverseRecommend({
  taskId: 'verify-task',
  prompt: '做一个带登录表单、加载动画、通知和设置开关的管理后台',
  perCategory: 8,
})
check(
  '不传分类时只推荐任务相关分类',
  taskScoped.scope === 'task'
    && taskScoped.categories > 0
    && taskScoped.categories < taskScoped.allCategories
    && !taskScoped.groups.some((group) => group.category === 'Patterns'),
  `${taskScoped.categories}/${taskScoped.allCategories}`,
)
check(
  '任务相关分类命中表单、加载、通知、开关',
  ['Forms', 'loaders', 'Notifications', 'Toggle-switches'].every((category) =>
    taskScoped.groups.some((group) => group.category === category),
  ),
  taskScoped.groups.map((group) => group.category).join(','),
)
const unrelated = uiverseRecommend({ taskId: 'verify-none', prompt: 'zzz' })
check(
  '任务不命中任何分类时退回通用控件分类',
  unrelated.scope === 'task'
    && unrelated.groups.map((group) => group.category).join(',') === 'Buttons,Cards,Inputs,Forms',
  unrelated.groups.map((group) => group.category).join(','),
)

const buttonHead = uiverseList({ category: 'Buttons', offset: 0, limit: 40 })
const buttonTail = uiverseList({ category: 'Buttons', offset: buttons.total - 40, limit: 40 })
const headFits = buttonHead.items.map((item) => item.profile.fit)
const tailFits = buttonTail.items.map((item) => item.profile.fit)
check(
  '列表按适配度排序（从高到低）',
  headFits.every((fit, index) => index === 0 || headFits[index - 1] >= fit),
)
check(
  '社区风格差异能被适配度区分',
  tailFits.some((fit) => fit < 60) && Math.max(...tailFits) < Math.max(...headFits),
  `head=${Math.max(...headFits)} tail=${Math.max(...tailFits)}`,
)
check(
  '适配画像会标出要改写的地方',
  buttonTail.items.some((item) => item.profile.notes.length > 0),
)

const many = uiverseGetMany({ ids: recommended.groups[0].items.map((item) => item.id) })
check('批量读取当前分类 8 份代码', many.items.length === 8 && many.items.every((item) => item.html))
check('批量读取仍不返回 rawHtml', many.items.every((item) => !('rawHtml' in item)))

const unsafePattern = /<script\b|\son[a-z]+\s*=|\bjavascript\s*:/i
const sample = uiverseList({ category: 'Cards', offset: 0, limit: 40 })
check('快照已移除脚本、内联事件和 javascript 协议', sample.items.every((item) => !unsafePattern.test(`${item.html}\n${item.css}`)))

console.log(`\n${failed === 0 ? 'Uiverse 验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
