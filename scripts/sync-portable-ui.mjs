#!/usr/bin/env node
/**
 * 把 electron/ui 同步到便携包 app/electron/ui。
 *
 * 注意：不要用 `Copy-Item electron/ui <target> -Recurse`，
 * 目标已存在时 Windows 会生成 `<target>/ui/ui`，Electron 仍加载旧 index.html。
 * 本脚本先清空目标，再复制内容，保证 UI 哈希与构建输出一致。
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const src = join(root, 'electron', 'ui')
const dst = join(root, 'dist', 'AgentTeams-portable', 'app', 'electron', 'ui')

if (!existsSync(src)) {
  console.error('找不到 electron/ui；先运行 ui-react/npm run build:electron')
  process.exit(1)
}
if (!existsSync(join(root, 'dist', 'AgentTeams-portable'))) {
  console.error('找不到 dist/AgentTeams-portable；先打包便携版')
  process.exit(1)
}

rmSync(dst, { recursive: true, force: true })
mkdirSync(dst, { recursive: true })
cpSync(src, dst, { recursive: true })
console.log(`[sync-portable-ui] ${src} -> ${dst}`)
