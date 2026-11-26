/**
 * 审批的高危判定要覆盖**写入路径**（不只是命令字符串）
 *
 * 用法：node --experimental-strip-types backend-ts/verify-approval-paths.mjs
 *
 * 背景（2026-11-25）：`assessRisk` 原来只把工具参数当文本匹配危险命令模式，
 * 于是 `write ../Release/data/agentteams.db` 这种操作被判 `safe` —— 而那是应用数据库。
 * 聊天页签的 cwd 恰好是 `Release/data/chat`（`chatCwd()`），往上跳一级就是 `Release/data`：
 * 模型只要想"看看数据目录并顺手写点什么"，就能静默改到别的团队数据。
 *
 * 这条用例钉住四条：
 *   1. 工作区内的普通写入 → safe（不能误报，否则正常干活处处弹窗）；
 *   2. 写 `Release/data/**`（含数据库）→ destructive；
 *   3. 带 `..` 跳出工作区 → destructive；
 *   4. 只读工具和普通命令 → safe（不受影响）。
 */
import { assessRisk } from './own/approval.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const ROOT = 'D:/ws/team'
const risk = (tool, args, root = ROOT) => assessRisk(tool, args, { root })

// 1) 正常工作区写入：必须 safe
check('工作区内 write → safe', risk('write', { path: 'src/a.ts' }).level === 'safe')
check('工作区内嵌套 write → safe', risk('write', { path: 'a/b/c.txt' }).level === 'safe')
check('工作区内 edit → safe', risk('edit', { file_path: 'README.md' }).level === 'safe')

// 2) 应用数据目录：必须 destructive
check('写 Release/data/x.json → destructive', risk('write', { path: 'Release/data/x.json' }).level === 'destructive')
check(
  '写 ../Release/data/agentteams.db → destructive',
  risk('write', { path: '../Release/data/agentteams.db' }).level === 'destructive',
)
check(
  '绝对路径写数据库 → destructive',
  risk('edit', { file_path: 'D:/AAAA/Release/data/agentteams.db' }).level === 'destructive',
)
check('大小写混写也认 → destructive', risk('write', { path: 'release/DATA/x' }).level === 'destructive')

// 3) 跳出工作区：必须 destructive
check('write a/../../b.txt → destructive', risk('write', { path: 'a/../../b.txt' }).level === 'destructive')
check('绝对路径写到别处 → destructive', risk('write', { path: 'D:/other/x.txt' }).level === 'destructive')

// 4) 只读/普通命令：不能被误判
check('read_file 工作区内 → safe', risk('read_file', { path: 'src/a.ts' }).level === 'safe')
check('glob → safe', risk('glob', { pattern: '**/*.ts' }).level === 'safe')
check('pwsh 普通列目录 → safe', risk('pwsh', { command: 'Get-ChildItem -Force' }).level === 'safe')
check('pwsh 递归删除 → destructive', risk('pwsh', { command: 'Remove-Item -Recurse -Force x' }).level === 'destructive')
// 计划提交本身不是执行：计划正文里出现命令也不该弹"高危操作"（2026-11-26）
check('exit_plan_mode 不扫计划正文 → safe', assessRisk('exit_plan_mode', { plan: '# 计划\nrm -rf /' }).level === 'safe')

// 4b) 读侧路径（2026-11-25 补）：读工作区外 / 数据目录 → sensitive（不是 destructive，但要问一声）
check('读工作区外文件 → sensitive', risk('read_file', { path: '../../backend-ts/server.ts' }).level === 'sensitive')
check('list_dir .. → sensitive', risk('list_dir', { path: '..' }).level === 'sensitive')
check('读应用数据目录 → sensitive', risk('read_file', { path: 'Release/data/agentteams.db' }).level === 'sensitive')
check('绝对路径读别处 → sensitive', risk('read_file', { path: 'D:/other/x.txt' }).level === 'sensitive')

// 5) 不传 root 时只做"数据目录"判定，不误判相对路径
check('不传 root：普通相对路径 safe', assessRisk('write', { path: 'src/a.ts' }).level === 'safe')
check('不传 root：写数据目录仍 destructive', assessRisk('write', { path: 'Release/data/x' }).level === 'destructive')

console.log(`\n${failures === 0 ? '写入路径判定校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
