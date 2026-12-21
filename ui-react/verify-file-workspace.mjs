/** 文件工作台纯函数与标签栏结构校验（无需浏览器 / 网关）。 */
import fs from 'node:fs'
import path from 'node:path'
import {
  buildPathTree,
  parseGitStatus,
  parseUnifiedDiff,
  statusLabel,
  sameEntries,
  sameChanges,
  isUnderRoot,
} from './src/lib/fileWorkspace.js'
import {
  isInternalWorkspaceEntry,
  isInternalWorkspacePath,
} from './src/lib/workspaceSystemFiles.js'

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
check(
  '应用支撑文件不在资源管理器展示',
  ['.cache', '.mvn', '.npmrc', 'AGENTS.md', '.agentteams', '.agentctx'].every(isInternalWorkspaceEntry),
)
check(
  '支撑目录下的路径也会被过滤',
  isInternalWorkspacePath('D:\\project\\.cache\\npm\\index.json') &&
    isInternalWorkspacePath('D:\\project\\AGENTS.md') &&
    !isInternalWorkspacePath('D:\\project\\src\\App.vue'),
)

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
const pane = fs.readFileSync(path.join(import.meta.dirname, 'src/components/files-pane.jsx'), 'utf8')
const css = fs.readFileSync(path.join(import.meta.dirname, 'src/files.css'), 'utf8')
check('标签条有独立滚动容器', component.includes('className="fws-tab-scroll"') && component.includes('ref={tabScrollRef}'))
check('当前标签会滚入可视区', component.includes('querySelector(".fws-tab.on")') && component.includes('scrollIntoView'))
check(
  '旧工作区的目录/刷新响应不能覆盖新工作区',
  component.includes('rootRef.current !== rootAtStart') && component.includes('rootRef.current = root'),
)
check('标签保持可读宽度，不被压成 0', /\.fws-tab\s*\{[\s\S]*?flex:\s*0 0 180px/.test(css) && css.includes('width: 180px'))
check('标签过多时横向滚动而非撑开整行', /\.fws-tab-scroll\s*\{[\s\S]*?overflow-x:\s*auto/.test(css))
check(
  '资源管理器不再渲染更改分组',
  !component.includes('>更改<') &&
    !component.includes('ChangedTree') &&
    !component.includes('fws-change-tree'),
)
check('资源管理器仍保留文件分组', component.includes('>文件</b>') && component.includes('AllFilesTree'))
check(
  '资源管理器标题与代码第一行同高',
  /\.fws-side-titlebar\s*\{[\s\S]*?top:\s*var\(--fws-tabs-h\)/.test(css),
)
check(
  '资源管理器内容从标题栏下方开始',
  /\.fws-sidebar\s*\{[\s\S]*?padding-top:\s*calc\(var\(--fws-tabs-h\) \+ var\(--fws-side-title-h\)\)/.test(css),
)
{
  const start = component.indexOf('className="fws-side-titlebar"')
  const end = component.indexOf('</div>', start)
  const titlebar = component.slice(start, end)
  check('收回按钮不再嵌在资源管理器标题栏里', !titlebar.includes('fws-side-close'))
  check(
    '收回按钮固定在右上角、不随文件树下移',
    /\.fws-side-close\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?top:\s*7px;[\s\S]*?right:\s*10px;/.test(css),
  )
}
check('差异首次加载不依赖每次 rev', component.includes('}, [view, diffPath, loadDiff]);'))
check(
  '差异后台刷新是静默且节流的',
  component.includes('loadDiff(diffPath, { silent: true })') && component.includes('}, 400);'),
)
check(
  '静默刷新延时短于 rev 的 1 秒节拍（否则永远不触发）',
  /setTimeout\([\s\S]*?\}, 400\);/.test(component) && !component.includes('}, 1200);'),
)
check('旧差异响应不会覆盖新文件', component.includes('diffSeqRef.current') && component.includes('seq !== diffSeqRef.current'))
check(
  '差异 loading 由拿到内容的那次请求收（不会被作废的请求留在“读取中”）',
  /setDiff\(text\);[\s\S]{0,400}?setDiffLoading\(false\);/.test(component) &&
    !/finally \{[\s\S]{0,200}?setDiffLoading\(false\)/.test(component),
)
check('空差异不再展示整块提示页', !component.includes('没有可显示的差异') && !component.includes('在当前对比范围内没有改动'))
check(
  '空差异自动回到文件正文',
  component.includes('const showDiff = view === "diff"') && component.includes('Boolean(diff.trim())') && component.includes('{showDiff ?'),
)

// ── 切换工作区时文件树不许来回闪（2026-11-30）──────────────────
check(
  '树的根目录显式记录，不用「谁先写进去谁就是根」',
  component.includes('<AllFilesTree') && component.includes('path={shownRoot}') && !component.includes('Object.keys(tree)[0]'),
)
check(
  '侧栏那套文件树也显式记根',
  pane.includes('const rootPath = treeRoot || "";') && !pane.includes('Object.keys(tree)[0]'),
)
check(
  '切换工作区不再先清空树（清空 = 必然闪一下空树）',
  !pane.includes('setTree({});') && !component.includes('setTree({});'),
)
check(
  '在途请求有「代」守卫：旧工作区的响应整份作废',
  component.includes('genRef') && component.includes('gen !== genRef.current') &&
    pane.includes('genRef') && pane.includes('gen !== genRef.current'),
)
check(
  '目录内容没变就不换 state 对象（轮询不再整棵树重绘）',
  component.includes('sameEntries') && pane.includes('sameEntries') &&
    component.includes('if (sameEntries(prev[d.path], entries)) return prev;'),
)
check(
  'git 改动列表没变就不更新（下游 diff 不再反复重载）',
  component.includes('sameChanges(prev, nextChanges) ? prev : nextChanges'),
)
check(
  '旧工作区的改动不会被自动打开',
  component.includes('isUnderRoot(first, shownRoot)'),
)
check(
  '工具根与显示根分开：切工作区时树不会空一帧',
  component.includes('const [shownRoot, setShownRoot] = useState(root);') && component.includes('setShownRoot(d.path);'),
)

// ── 纯函数行为 ────────────────────────────────────────────────
check(
  'sameEntries：内容一致才算一致',
  sameEntries([{ path: 'a', dir: false }], [{ path: 'a', dir: false }]) &&
    !sameEntries([{ path: 'a', dir: false }], [{ path: 'a', dir: true }]) &&
    !sameEntries([{ path: 'a' }], [{ path: 'a' }, { path: 'b' }]),
)
check(
  'sameChanges：状态变了才算变了',
  sameChanges([{ path: 'a', status: 'modified' }], [{ path: 'a', status: 'modified' }]) &&
    !sameChanges([{ path: 'a', status: 'modified' }], [{ path: 'a', status: 'added' }]),
)
check(
  'isUnderRoot：只认当前根目录下的路径',
  isUnderRoot('D:\\ws\\src\\a.ts', 'D:\\ws') &&
    isUnderRoot('D:\\ws', 'D:\\ws') &&
    !isUnderRoot('D:\\other\\a.ts', 'D:\\ws'),
)

console.log(`\n${failures === 0 ? '文件工作台校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
