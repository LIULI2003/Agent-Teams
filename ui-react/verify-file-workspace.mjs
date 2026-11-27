/** 文件工作台纯函数与标签栏结构校验（无需浏览器 / 网关）。 */
import fs from 'node:fs'
import path from 'node:path'
import { buildPathTree, parseGitStatus, parseUnifiedDiff, statusLabel } from './src/lib/fileWorkspace.js'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const status = parseGitStatus([
  ' M backend/src/server.ts',
  '?? docs/NEW.md',
  'R  old/a.ts -> src/new.ts',
  ' D src/old.ts',
].join('\n'))
check('解析修改 / 新增 / 重命名 / 删除', status.map((x) => x.status).join(',') === 'modified,added,renamed,deleted', JSON.stringify(status))
check('重命名取目标路径', status[2].path === 'src/new.ts', JSON.stringify(status[2]))
check('状态字母', status.map((x) => statusLabel(x.status)).join('') === 'MARD', status.map((x) => statusLabel(x.status)).join(''))

const tree = buildPathTree(status)
check('路径树目录优先', tree.map((x) => x.name).join(',') === 'backend,docs,src', JSON.stringify(tree))
check('路径树保留叶节点状态', tree.find((x) => x.name === 'backend')?.children[0]?.children[0]?.status === 'modified')

const diff = parseUnifiedDiff([
  'diff --git a/a.ts b/a.ts',
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -2,2 +2,2 @@',
  '-old',
  '+new',
  ' same',
].join('\n'))
check('diff 行号', diff.find((x) => x.text === 'old')?.oldNo === 2 && diff.find((x) => x.text === 'new')?.newNo === 2, JSON.stringify(diff))
check('diff 类型', diff.map((x) => x.type).join(',') === 'meta,meta,meta,hunk,del,add,context', diff.map((x) => x.type).join(','))

const component = fs.readFileSync(path.join(import.meta.dirname, 'src/components/file-workspace.jsx'), 'utf8')
const css = fs.readFileSync(path.join(import.meta.dirname, 'src/files.css'), 'utf8')
check('标签条有独立滚动容器', component.includes('className="fws-tab-scroll"') && component.includes('ref={tabScrollRef}'))
check('当前标签会滚入可视区', component.includes('querySelector(".fws-tab.on")') && component.includes('scrollIntoView'))
check('标签保持可读宽度，不被压成 0', /\.fws-tab\s*\{[\s\S]*?flex:\s*0 0 180px/.test(css) && css.includes('width: 180px'))
check('标签过多时横向滚动而非撑开整行', /\.fws-tab-scroll\s*\{[\s\S]*?overflow-x:\s*auto/.test(css))

console.log(`\n${failures === 0 ? '文件工作台校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
