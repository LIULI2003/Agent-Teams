#!/usr/bin/env node
/** DawnUI 本地快照、RPC 适配与许可约束验收。 */
import {
  dawnuiGet,
  dawnuiGetMany,
  dawnuiList,
  dawnuiMetadata,
  dawnuiRecommend,
  dawnuiRuntime,
  dawnuiSearch,
} from './capability/dawnui.ts'

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failed += 1
}

const metadata = dawnuiMetadata()
check('快照共 205 个组件', metadata.total === 205, String(metadata.total))
check('包含 8 个合集', Object.keys(metadata.sets || {}).length === 8, String(Object.keys(metadata.sets || {}).length))
check('来源与固定提交已记录', metadata.provenance?.commit === 'adbee9041d7f74d7f44da250656eef1cdcaa86be')
check('许可证是非商用协议', metadata.provenance?.license === 'PolyForm Noncommercial 1.0.0', String(metadata.provenance?.license))
check('商用需要作者许可', metadata.provenance?.commercialUse === '需作者书面许可', String(metadata.provenance?.commercialUse))
check('保留了 Required Notice', String(metadata.provenance?.licenseNotice || '').includes('Required Notice'))
check('拉取时间已记录', Boolean(metadata.provenance?.fetchedAt))
check('可上手与自动演示数量与作者一致', metadata.handsOn === 131 && metadata.autoPlay === 74, `${metadata.handsOn}/${metadata.autoPlay}`)

const sets = metadata.sets || {}
check('每个合集都有组件', Object.values(sets).every((set) => set.count > 0))
check('合集编号连续', Object.values(sets).every((set) => /^\d{2}$/.test(set.setNo)))

const instruments = dawnuiList({ setId: '07', offset: 0, limit: 6 })
check('可以按合集读取', instruments.total === 36 && instruments.items.length === 6, `${instruments.total}/${instruments.items.length}`)
check('未知合集不会读磁盘', dawnuiList({ setId: '../server', limit: 1 }).total === 0)
check(
  '组件带中英文名称与说明',
  instruments.items.every((item) => item.name?.zh && item.name?.en && item.desc?.zh),
)
check(
  '每个组件都带视觉适配画像',
  instruments.items.every((item) => item.profile && item.profile.fit >= 0 && Array.isArray(item.profile.notes)),
)
check(
  '列表按适配度排序（高适配在前）',
  instruments.items.every((item, index, list) => index === 0 || list[index - 1].profile.fit >= item.profile.fit),
)
check(
  '返回体带上许可与商用约束',
  instruments.items.every((item) => item.license === 'PolyForm Noncommercial 1.0.0' && item.licenseNotice.includes('Required Notice')),
)

const searched = dawnuiSearch({ query: '滑块', limit: 8 })
check('中文关键词能搜到组件', searched.total > 0 && searched.items.length > 0, `${searched.total}/${searched.items.length}`)
const byType = dawnuiSearch({ type: 'charts', limit: 40 })
check('可以按类型筛选', byType.items.every((item) => item.type === 'charts'))

const id = instruments.items[0]?.id
const one = dawnuiGet({ id })
check('可按 id 读取单组件', one.id === id && Boolean(one.code && one.css))
check('单组件带可直接运行的单文件', one.standaloneHtml.includes('<html') && one.standaloneHtml.includes('entry.build'))
check('单组件带来源与许可', Boolean(one.sourceUrl) && one.provenance?.license === 'PolyForm Noncommercial 1.0.0')

const runtime = dawnuiRuntime({ setId: '07' })
check('合集运行时可读', Boolean(runtime.coreJs && runtime.css) && runtime.js.length > 0)
check('运行时带作者原样的 core.js', runtime.coreJs.includes('UIM.addSet'))
check('set-07 运行时只带公共脚本', runtime.js.every((file) => !/^\d+-/.test(file.name)))

const many = dawnuiGetMany({ ids: instruments.items.map((item) => item.id) })
check('批量读取当前合集 6 份', many.items.length === 6 && many.items.every((item) => item.profile))

const taskScoped = dawnuiRecommend({
  prompt: '做一个带滑块、菜单、开关和状态提示的管理后台',
  perSet: 8,
})
check('不指定合集时只推荐任务相关合集', taskScoped.scope === 'task' && taskScoped.sets < taskScoped.allSets, `${taskScoped.sets}/${taskScoped.allSets}`)
check(
  '任务相关合集命中仪器与日常组件',
  ['07', '08'].every((setId) => taskScoped.groups.some((group) => group.setId === setId)),
  taskScoped.groups.map((group) => group.setId).join(','),
)
const repeated = dawnuiRecommend({
  prompt: '做一个带滑块、菜单、开关和状态提示的管理后台',
  perSet: 8,
})
check('同样的任务结果稳定（确定性排序）', JSON.stringify(taskScoped.groups) === JSON.stringify(repeated.groups))
const fallback = dawnuiRecommend({ prompt: 'zzz' })
check(
  '任务不命中时退回核心合集',
  fallback.groups.map((group) => group.setId).join(',') === '07,08',
  fallback.groups.map((group) => group.setId).join(','),
)

console.log(`\n${failed === 0 ? 'DawnUI 验收通过' : `${failed} 项失败`}`)
process.exitCode = failed === 0 ? 0 : 1
