import {
  buildCollaborationInteractions,
  interactionLabel,
  layoutCollaborationNodes,
} from './src/lib/collaborationGraph.js'
import { readFileSync } from 'node:fs'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const tasks = [
  { id: 't1', who: 'GLM', deps: [], phase: 'dev', task: '后端骨架', done: true },
  { id: 't2', who: 'Qwen', deps: ['t1'], phase: 'dev', task: '前端页面', done: true },
  { id: 't3', who: 'kimi', deps: ['t2'], phase: 'test', task: '前端审查' },
  { id: 't4', who: 'deepseek', deps: ['t3'], phase: 'test', task: '集成收口' },
  { id: 't5', who: 'Qwen', deps: ['t2'], phase: 'dev', task: '同成员后续任务' },
  { id: 't6', who: 'Qwen', deps: ['t1'], phase: 'dev', task: '第二项同向交付' },
]
const interactions = buildCollaborationInteractions(tasks, [
  { from: 'GLM', to: 'kimi', count: 2, fails: 1 },
])
const has = (from, to, kind) =>
  interactions.some((edge) => edge.from === from && edge.to === to && (!kind || edge.kind === kind))

check('每条跨成员依赖生成独立交互', interactions.length === 6, JSON.stringify(interactions))
check('开发依赖标记为交付', has('GLM', 'Qwen', 'delivery'))
check('测试依赖标记为审查', has('Qwen', 'kimi', 'review'))
check('同一方向的两次依赖保留两条线', interactions.filter((e) => e.from === 'GLM' && e.to === 'Qwen').length === 2)
check('交接次数生成对应数量的线', interactions.filter((e) => e.kind === 'handoff').length === 2)
check('每条交互都有唯一键', new Set(interactions.map((e) => e.key)).size === interactions.length)
check('失败交互保留失败标记', interactions.filter((e) => e.kind === 'handoff' && e.fails === 1).length === 1)
check('同成员任务依赖不生成自环', !interactions.some((e) => e.from === e.to))
check('不再伪造负责人到所有成员的关系', !interactions.some((e) => e.from === '负责人'))
check('交互类型文案', interactionLabel('review') === '审查' && interactionLabel('handoff') === '交接')

const positions = layoutCollaborationNodes(['GLM', 'Qwen', 'kimi', 'deepseek'])
const points = [...positions.values()]
const xs = points.map((p) => p.x)
const ys = points.map((p) => p.y)
check('所有成员都有独立坐标', points.length === 4 && new Set(points.map((p) => `${p.x},${p.y}`)).size === 4)
check('成员横向和纵向分散', Math.max(...xs) - Math.min(...xs) > 60 && Math.max(...ys) - Math.min(...ys) > 60)
check(
  '成员坐标不重叠',
  points.every((a, i) => points.every((b, j) => i === j || Math.hypot(a.x - b.x, a.y - b.y) > 20)),
)
check('成员保持在协作区域内', points.every((p) => p.x >= 10 && p.x <= 90 && p.y >= 10 && p.y <= 90))

const panel = readFileSync(new URL('./src/components/run-panel.jsx', import.meta.url), 'utf8')
check('运行面板使用逐次交互数据', panel.includes('buildCollaborationInteractions(tasks, handoffEdges)'))
check('运行面板使用分散成员网络', panel.includes('layoutCollaborationNodes(collaborationNames)') && panel.includes('className="rc-network"'))
check('每次交互独立绘制路径', panel.includes('collaborationPaths.map((edge)') && panel.includes('<path d={edge.path}'))
check('交互线带流动光点', panel.includes('<animateMotion') && panel.includes('path={edge.path}'))
check('不再使用旧列表或负责人星形图', !panel.includes('rc-routes') && !panel.includes('rc-side') && !panel.includes('rc-node hub'))

const css = readFileSync(new URL('./src/collaboration.css', import.meta.url), 'utf8')
check('交互线持续闪烁', /\.rc-network-edge path[\s\S]*animation:\s*rcNetworkDash/.test(css) && css.includes('@keyframes rcNetworkDash'))
check('成员节点绝对定位在协作区域', /\.rc-network-node\s*\{[\s\S]*position:\s*absolute/.test(css))

console.log(`\n${failures === 0 ? '协作关系图校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
