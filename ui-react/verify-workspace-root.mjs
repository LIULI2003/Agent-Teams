import fs from 'node:fs'
import path from 'node:path'
import { workspaceFileRoot } from './src/lib/workspace-root.js'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const oldTeam = { id: 'old', kind: 'work', ws: 'D:\\Agent Project' }
const newTeam = { id: 'new', kind: 'work', ws: 'D:\\Agent test' }

check(
  '资源管理器跟随当前工作区',
  workspaceFileRoot(newTeam, 'D:\\Agent Project', 'D:\\Agent Project') === 'D:\\Agent test',
)
check(
  '切回旧工作区时根目录同步切回',
  workspaceFileRoot(oldTeam, 'D:\\Agent test', 'D:\\Agent test') === 'D:\\Agent Project',
)
check(
  '线程目录滞后不会覆盖工作区绑定',
  workspaceFileRoot(newTeam, '', 'D:\\Agent Project') === 'D:\\Agent test',
)
check(
  '未绑定工作区的团队不回退到别的目录',
  workspaceFileRoot({ kind: 'work', ws: '' }, 'D:\\Agent Project', 'D:\\Agent Project') === '',
)
check(
  'AI / 群聊仍使用最近工作区兜底',
  workspaceFileRoot({ kind: 'direct', ws: '' }, 'D:\\Agent Project', '') === 'D:\\Agent Project',
)

const mainSrc = fs.readFileSync(path.join(import.meta.dirname, 'src/main.jsx'), 'utf8')
check(
  '旧 pull 晚回来不能覆盖新工作区选择',
  mainSrc.includes('seq !== pullSeqRef.current || selectingRef.current > 0'),
)
check(
  '切换工作区会作废在途轮询',
  mainSrc.includes('pullSeqRef.current += 1') && mainSrc.includes('selectingRef.current += 1'),
)

console.log(`\n${failures === 0 ? '资源管理器根目录跟随校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
