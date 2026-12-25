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
// 图标主题 + 二进制判定（2026-12-25）
import { TEXTMATE_SCOPES } from './src/monaco/textmate-langs.js'
import { LANG_ICON, resolveFileIcon } from './src/lib/file-icon-theme.js'
import { hasArtwork } from './src/lib/file-icon-artwork.js'
import { fileMeta } from './src/lib/tools.js'
import { looksBinary } from './src/monaco/languages.js'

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
// ★ 2026-12-24（用户：「只删页面，保留文件，重做浏览器，保留终端，任务视图。
//   重做唤出他们各自页面的方式」）：面板层那条常驻页签栏 + 文件视图自己的页签栏整块删除，
//   pane-tab-bar.jsx 也一并删掉。四个页面改由面板右缘的竖排活动栏唤出；文件只留单个打开项。
const main = fs.readFileSync(path.join(import.meta.dirname, 'src/main.jsx'), 'utf8')
const chatCss = fs.readFileSync(path.join(import.meta.dirname, 'src/chat.css'), 'utf8')
const css = fs.readFileSync(path.join(import.meta.dirname, 'src/files.css'), 'utf8')
check(
  '页签栏组件已删除（pane-tab-bar.jsx 不存在，JSX 里也没有 PaneTabBar）',
  !fs.existsSync(path.join(import.meta.dirname, 'src/components/pane-tab-bar.jsx')) &&
    !component.includes('PaneTabBar') &&
    !main.includes('PaneTabBar'),
)
// props 签名块：注释里提到这些名字不算数，只看真正解构出来的 props
const sigAt = component.indexOf('export function FileWorkspace(')
const sig = component.slice(sigAt, component.indexOf('}) {', sigAt))
check(
  '文件视图只留单个打开项（props 里不再有 tabs / onSelectFile / onCloseFile）',
  !/\btabs\b/.test(sig) &&
    !sig.includes('onSelectFile') &&
    !sig.includes('onCloseFile') &&
    component.includes('openPaths={[file.path]}'),
)
// ★ 2026-12-24（用户：「这个东西不能放到主窗口外吗」）：面板入口卡从主窗口 DOM 里
//   搬出去了 —— 现在是一个**独立原生悬浮窗**（electron/rail/），钉在主窗口右侧外缘。
//   DOM 画不出窗口边界，CSS 负偏移只会被 .app 的 overflow:hidden 裁掉，
//   所以「放到主窗口外」只能靠真的 BrowserWindow。
const elMain = fs.readFileSync(path.join(import.meta.dirname, '../electron/main.js'), 'utf8')
const elPreload = fs.readFileSync(path.join(import.meta.dirname, '../electron/preload.js'), 'utf8')
const railHtml = fs.readFileSync(path.join(import.meta.dirname, '../electron/rail/rail.html'), 'utf8')
const railCss = fs.readFileSync(path.join(import.meta.dirname, '../electron/rail/rail.css'), 'utf8')
const railJs = fs.readFileSync(path.join(import.meta.dirname, '../electron/rail/rail.js'), 'utf8')
check(
  '入口卡不再是主窗口里的 DOM（pane-rail 从 JSX 与样式里彻底消失）',
  !main.includes('className="pane-rail"') &&
    !chatCss.includes('.pane-rail {') &&
    !chatCss.includes('.pane-rail-btn') &&
    !css.includes('.pane-rail'),
)
check(
  '入口卡是独立原生悬浮窗：置顶、不抢焦点、不进任务栏，钉在主窗右侧外缘随主窗移动',
  elMain.includes('createRailWindow') &&
    elMain.includes('alwaysOnTop: true') &&
    elMain.includes('focusable: false') &&
    elMain.includes('skipTaskbar: true') &&
    elMain.includes('win.on("move", positionRail)') &&
    elMain.includes('b.x + b.width + RAIL_GAP'),
)
check(
  '浮窗是白色圆角卡片：透明窗 + CSS 画圆角与投影（窗口矩形是方的，不借用系统阴影）',
  elMain.includes('transparent: true') &&
    elMain.includes('hasShadow: false') &&
    railCss.includes('border-radius: 22px') &&
    railCss.includes('background: #ffffff') &&
    railCss.includes('box-shadow: 0 4px 16px'),
)
check(
  '卡片尺寸与主进程里的窗口常量一致（44×268，否则内容会被裁掉）',
  railCss.includes('width: 44px') &&
    railCss.includes('height: 268px') &&
    elMain.includes('RAIL_CARD_W = 44') &&
    elMain.includes('RAIL_CARD_H = 268'),
)
check(
  '按钮照参考图：30×30 圆角方块 chip，顶部浅灰 chip、底部蓝色实心块、选中深一档 + 细环',
  railCss.includes('width: 30px') &&
    railCss.includes('height: 30px') &&
    railCss.includes('border-radius: 9px') &&
    railCss.includes('.rail-btn[data-act="files"]') &&
    railCss.includes('.rail-btn[data-act="close"]') &&
    railCss.includes('.rail-btn.on'),
)
// ★ 2026-12-25（用户：「这个选中状态太丑了，又黑又大，改为浅灰」）：
//   顶部那枚按钮原来是一块黑色实心块 + 白图标 —— 整条栏里最重的一块，
//   看着像"选中态"，可平时面板并没有开，跟"正常都是非选中状态"对不上。
//   现在改成浅灰 chip + 深色图标；真的选中了才比默认深一档 + 外圈细环。
check(
  '顶部主入口不再是黑色实心块（浅灰 chip，选中才深一档 + 细环）',
  /\.rail-btn\[data-act="files"\]\s*\{[^}]*background:\s*#eceef1/.test(railCss) &&
    /\.rail-btn\[data-act="files"\]\.on\s*\{[^}]*background:\s*#dfe3e8/.test(railCss) &&
    /\.rail-btn\[data-act="files"\]\.on\s*\{[^}]*box-shadow:/.test(railCss) &&
    !/\.rail-btn\[data-act="files"\]\s*\{[^}]*background:\s*#1b1d21/.test(railCss),
)
check(
  '挑好外部编辑器后按钮换成首字母 chip（图标与 .rail-letter 二选一）',
  railHtml.includes('class="rail-letter"') &&
    railCss.includes('.rail-btn.has-letter') &&
    railJs.includes('has-letter') &&
    railJs.includes('editorLetter'),
)
check(
  '卡片贴着主窗口右缘外侧，并且垂直居中（不是钉在顶沿）',
  elMain.includes('b.x + b.width + RAIL_GAP - RAIL_PAD') &&
    elMain.includes('(b.height - RAIL_CARD_H) / 2'),
)
// ★ 2026-12-25（用户：「点击右上角关闭按钮，会残留在桌面上」）：关主窗口必须把浮窗一起带走。
//   以前只在 "closed" 里 railWin.close() —— 可浮窗是 closable:false（不让用户关），
//   程序化 close() 在 Windows 上关不掉它：主窗口没了，浮窗还飘在桌面上，
//   浮窗不关 → window-all-closed 不来 → app.quit() 不执行 → 后端也还活着。
//   现在：close 阶段先藏，closed 阶段 destroy 强拆，并显式退出应用。
check(
  '关主窗口 = 浮窗一起销毁 + 应用退出（不用关不掉的 close()，改 destroy()）',
  /win\.on\("closed",[\s\S]{0,400}railWin\.destroy\(\)/.test(elMain) &&
    /win\.on\("closed",[\s\S]{0,600}app\.quit\(\)/.test(elMain) &&
    // 只看代码行：注释里为了说明旧 bug 可能仍写着 railWin.close()
    !/railWin\.close\(\)/.test(elMain.replace(/^\s*\/\/.*$/gm, '')),
)
check(
  '浮窗有四个页面入口 + 调试 / 外部编辑器 / 收起面板',
  railHtml.includes('data-act="files"') &&
    railHtml.includes('data-act="browser"') &&
    railHtml.includes('data-act="terminal"') &&
    railHtml.includes('data-act="board"') &&
    railHtml.includes('data-act="debug"') &&
    railHtml.includes('data-act="editor"') &&
    railHtml.includes('data-act="close"'),
)
check(
  '浮窗 ↔ 主窗口双向通道：动作上行 rail:action，状态下行 rail:state',
  elPreload.includes('rail:action') &&
    elPreload.includes('rail:state') &&
    elMain.includes('push: "paneRail"') &&
    main.includes('paneRail') &&
    main.includes('railActionRef') &&
    railJs.includes('rail.action') === false, // 浮窗页只发动作，不自己 setState
)
check(
  '主窗口把「当前该显示什么」推给浮窗（当前页面 / 外部编辑器可用性 / 深浅色）',
  main.includes('rail.setState') &&
    main.includes('visible: railVisible') &&
    main.includes('canOpenEditor') &&
    main.includes('active: stagePane'),
)
check(
  '「＋」下拉菜单与 Ctrl+T / Ctrl+P 一并撤掉（不留半截）',
  !main.includes('paneNewMenu') && !main.includes('fws-newmenu') && !css.includes('fws-newmenu'),
)
check(
  '文件视图的启动页（搜索框 + 四张卡片）已删除，JSX 与三份皮肤的样式一并清掉',
  !component.includes('fws-newtab') &&
    !component.includes('runNewTabSearch') &&
    !component.includes('" newtab"') &&
    !css.includes('fws-newtab') &&
    !fs.readFileSync(path.join(import.meta.dirname, 'src/app-skin.css'), 'utf8').includes('fws-newtab') &&
    !fs.readFileSync(path.join(import.meta.dirname, 'src/qoder-skin.css'), 'utf8').includes('fws-newtab'),
)
check(
  '旧工作区的目录/刷新响应不能覆盖新工作区',
  component.includes('rootRef.current !== rootAtStart') && component.includes('rootRef.current = root'),
)
check(
  '资源管理器不再渲染更改分组',
  !component.includes('>更改<') &&
    !component.includes('ChangedTree') &&
    !component.includes('fws-change-tree'),
)
check('资源管理器仍保留文件分组', component.includes('>文件</b>') && component.includes('AllFilesTree'))
// ── 页签栏品牌区 + 资源管理器标题条已删除（2026-12-22 用户要求）────────
// 图二 = 页签栏最左的「logo + 工作区名」；图三 = 右侧栏顶的「资源管理器 工作区名」。
// 两条都是纯装饰，删掉后不能留下孤儿 CSS（死 CSS 检查会判失败）、
// 也不能在侧栏顶部留下那条 40px 的空白。
{
  const skins = ['files.css', 'app-skin.css', 'qoder-skin.css'].map((f) =>
    fs.readFileSync(path.join(import.meta.dirname, 'src', f), 'utf8'),
  )
  check(
    '页签栏品牌区已从 JSX 移除',
    !component.includes('fws-brand') && !component.includes('AppMark'),
  )
  check(
    '资源管理器标题条已从 JSX 移除',
    !component.includes('fws-side-titlebar'),
  )
  check(
    '两者对应的 CSS 全部清掉（含三个皮肤文件）',
    skins.every((s) => !s.includes('fws-brand') && !s.includes('fws-side-titlebar')),
  )
  check(
    '标题条高度变量一并删除（留着就是没人用的死变量）',
    skins.every((s) => !s.includes('--fws-side-title-h')),
  )
  check(
    '侧栏顶部不再让出页签那一行（页签栏已删，不留 40px 空白）',
    !/\.fws-sidebar\s*\{[\s\S]*?padding-top:\s*var\(--fws-tabs-h\)/.test(css),
  )
  check(
    '页签栏高度变量一并删除（留着就是没人用的死变量）',
    skins.every((s) => !s.includes('--fws-tabs-h')),
  )
  check(
    '右上角那枚收回按钮已随页签栏删除（收回改由活动栏最下面那枚）',
    !component.includes('fws-side-close') && skins.every((s) => !s.includes('fws-side-close')),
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
  component.includes('const showDiff = view === "diff"') &&
    component.includes('Boolean(diff.trim())') &&
    // 2026-12-22：并排 diff（Git 面板点改动文件）插到了 showDiff 前面，
    //   所以这里不再要求字面量 "{showDiff ?"，只看它还在渲染分支里。
    /showDiff \? \(/.test(component),
)

// ── 外部编辑器改了文件要看得见（2026-12-22）──────────────────────
// 以前只有 rev 变化（后端说"这文件改了"）才读盘。用户把文件交给外部编辑器
// （OpenIDEA / VS Code…）改完再切回来，后端根本不知道磁盘变了 —— 代码区
// 就停在旧内容，看起来像"改了没反应"。现在窗口回到前台也读一次盘。
{
  const monacoPane = fs.readFileSync(path.join(import.meta.dirname, 'src/components/monaco-pane.jsx'), 'utf8')
  const codePane = fs.readFileSync(path.join(import.meta.dirname, 'src/components/code-pane.jsx'), 'utf8')
  for (const [name, src] of [
    ['Monaco 代码区', monacoPane],
    ['只读代码区', codePane],
  ]) {
    check(
      `${name}：窗口重新获得焦点时重新读盘`,
      src.includes('window.addEventListener("focus", check)'),
    )
    check(
      `${name}：页面重新可见时也重新读盘`,
      src.includes('visibilitychange') && src.includes('document.visibilityState === "visible"'),
    )
  }
  check(
    '读盘动作抽成同一个函数，rev 触发与焦点触发共用一套规则',
    monacoPane.includes('const reloadFromDisk = useCallback') &&
      monacoPane.includes('await reloadFromDisk("rev")') &&
      monacoPane.includes('await reloadFromDisk("focus")'),
  )
  check(
    '有未保存修改时不覆盖，改成让用户选（重新加载 / 保留我的）',
    monacoPane.includes('if (dirtyRef.current)') && monacoPane.includes('setExternal({ text })'),
  )
}

// ── 「在外部编辑器里打开当前文件」（2026-12-22；2026-12-24 起改由活动栏唤出）────────────────────
check(
  '「用外部编辑器打开当前文件」改由活动栏唤出（状态与动作经 onBarState 交到面板层）',
  main.includes('filesBar?.onOpenEditor?.()') &&
    component.includes('onOpenEditor: openInEditor') &&
    component.includes('canOpenEditor: Boolean(file?.path)'),
)
check(
  '打开时带上当前文件与光标行列',
  component.includes('bridge.open(id, path, { line: cursor?.line, column: cursor?.col })'),
)
check(
  '光标位置由 Monaco 回调上来',
  component.includes('onCursorChange={(line, col) => setCursor({ line, col })}') &&
    fs.readFileSync(path.join(import.meta.dirname, 'src/components/monaco-pane.jsx'), 'utf8').includes('onCursorChangeRef.current?.('),
)
check(
  '记住上次挑的编辑器（跟聊天卡那个选择器共用一个键）',
  component.includes('at.editorId'),
)
check('入口卡按钮样式有定义（在悬浮窗自己的样式里）', /\.rail-btn\s*\{/.test(railCss))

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

// ── 文件树层级缩进不能被皮肤抹平（2026-12-22）──────────────────
// 症状：所有行文字挤在同一列（src / main / java / com / balance 平齐），
// 而 ::before 的缩进参考线仍按 --depth 逐级画 → 几条竖线孤零零飘在文字中间。
// 根因：缩进只写在 CSS 的 calc(6px + var(--depth) * 12px) 里，
// 皮肤里任何一条 `padding: 3px 8px` 简写都会把 padding-left 一起覆盖掉。
// 缩进是结构性的、不该被皮肤改，所以必须写进行内样式。
check(
  '层级缩进写进行内样式（皮肤里的 padding 简写抹不掉）',
  component.includes('paddingLeft: 6 + depth * 12') &&
    component.includes('"--depth": depth'),
)
check(
  '缩进参考线与文字缩进用同一套步进（6px 基数 + 每级 12px）',
  /\.fws-tree-row::before\s*\{[\s\S]*?width:\s*calc\(6px \+ var\(--depth, 0\) \* 12px\)/.test(css),
)
{
  // 侧栏那套文件树（files-pane）也要是行内缩进，别只修一半。
  const treeSrc = fs.readFileSync(path.join(import.meta.dirname, 'src/components/file-tree.jsx'), 'utf8')
  check(
    '侧栏文件树同样用行内缩进',
    treeSrc.includes('paddingLeft: 8 + depth * 14'),
  )
}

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

// ── 文件图标主题（2026-12-25）───────────────────────────────
// 起因：树里的图标原来靠一张手写的扩展名表（constants.js 的 FILE_TYPES），
// 编辑器认得 33 种语言、树却常常认不出来（.graphql / .proto / .ps1 / .bat / .scala 全是灰文档）。
// 现在按语言给图标；这几条钉住「33 种语言每一种都有图标」和「别再退回手写表」。
{
  const langs = Object.keys(TEXTMATE_SCOPES)
  const noIcon = langs.filter((id) => !LANG_ICON[id] || !hasArtwork(LANG_ICON[id]))
  check(
    `编辑器接管的 ${langs.length} 种语言每一种都有图标`,
    langs.length === 33 && noIcon.length === 0,
    noIcon.length ? `没有图标：${noIcon.join(', ')}` : `语言数不是 33（${langs.length}）`,
  )

  // 每种语言给一个真实文件名：既要认得出这门语言，也要给出这门语言自己的图标
  const samples = {
    typescript: 'a.ts', javascript: 'a.js', java: 'a.java', json: 'a.json', xml: 'a.xml',
    python: 'a.py', rust: 'a.rs', go: 'a.go', cpp: 'a.cpp', csharp: 'a.cs',
    php: 'a.php', ruby: 'a.rb', swift: 'a.swift', kotlin: 'a.kt', dart: 'a.dart',
    lua: 'a.lua', scala: 'a.scala', powershell: 'a.ps1', bat: 'a.bat', shell: 'a.sh',
    markdown: 'a.md', yaml: 'a.yaml', css: 'a.css', scss: 'a.scss', less: 'a.less',
    html: 'a.html', sql: 'a.sql', graphql: 'a.graphql', protobuf: 'a.proto',
    dockerfile: 'Dockerfile', ini: 'a.ini', vue: 'a.vue', svelte: 'a.svelte',
  }
  const wrong = []
  for (const [lang, file] of Object.entries(samples)) {
    const r = resolveFileIcon(file)
    if (r.lang !== lang) wrong.push(`${file} 语言认成 ${r.lang || '（没认出来）'}`)
    else if (r.type !== LANG_ICON[lang]) wrong.push(`${file} 图标是 ${r.type}，要 ${LANG_ICON[lang]}`)
    else if (!hasArtwork(r.type)) wrong.push(`${file} 的 ${r.type} 没有资产`)
  }
  check('每种语言都有扩展名能认出它，并且给的是它自己的图标', wrong.length === 0, wrong.join(' / '))

  check(
    '截图里那几类文件现在都认得出来',
    fileMeta('a.ts').kind === 'typescript' &&
      fileMeta('crush.db').kind === 'database' &&
      fileMeta('crush.db-shm').kind === 'database' &&
      fileMeta('crush.db-wal').kind === 'database' &&
      fileMeta('crush.log').kind === 'log' &&
      fileMeta('.gitignore').kind === 'git',
  )
  check(
    '文件名撞上 Object 原型成员也不会把函数当图标',
    fileMeta('constructor').kind === 'other' && fileMeta('toString').kind === 'other',
  )

  const constantsSrc = fs.readFileSync(path.join(import.meta.dirname, 'src/lib/constants.js'), 'utf8')
  check(
    '手写的扩展名表已删除（constants.js 不再导出 FILE_TYPES / SPECIAL_FILES，main.jsx 也不再 import）',
    !/export const FILE_TYPES/.test(constantsSrc) &&
      !/export const SPECIAL_FILES/.test(constantsSrc) &&
      !/FILE_TYPES|SPECIAL_FILES/.test(main),
  )

  // ── 二进制文件点开不再是乱码（2026-12-25）────────────────────
  const codePaneSrc = fs.readFileSync(path.join(import.meta.dirname, 'src/components/code-pane.jsx'), 'utf8')
  const languagesSrc = fs.readFileSync(path.join(import.meta.dirname, 'src/monaco/languages.js'), 'utf8')
  check(
    '二进制判定：NUL 与大面积替换字符算二进制，纯文本与空文件不算',
    looksBinary('ab\u0000cd') &&
      looksBinary('x'.repeat(80) + '\ufffd'.repeat(20)) &&
      !looksBinary('hello\nworld') &&
      !looksBinary(''),
  )
  check(
    'Monaco 入口与代码区共用同一条判定（别各判各的）',
    languagesSrc.includes('return !looksBinary(text)') && codePaneSrc.includes('looksBinary'),
  )
  check(
    '代码区对二进制给提示而不是渲染乱码',
    codePaneSrc.includes('二进制文件，无法预览') && /: binary \? \(/.test(codePaneSrc),
  )
}

console.log(`\n${failures === 0 ? '文件工作台校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
