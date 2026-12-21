import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupManagedWorkspaceScaffold } from './core/workspaceScaffoldCleanup.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const root = mkdtempSync(join(tmpdir(), 'at-scaffold-cleanup-'))
try {
  mkdirSync(join(root, '.mvn'), { recursive: true })
  mkdirSync(join(root, '.cache', 'npm'), { recursive: true })
  writeFileSync(join(root, '.mvn', 'maven.config'), '-Dmaven.repo.local=.cache/m2\n')
  writeFileSync(join(root, '.npmrc'), 'cache=.cache/npm\n')
  writeFileSync(join(root, 'AGENTS.md'), '用户自己的规则\n\n<!-- agentteams:begin -->\n托管内容\n<!-- agentteams:end -->\n')
  writeFileSync(join(root, '.cache', 'npm', 'cache-file'), 'keep-cache-data')

  const removed = cleanupManagedWorkspaceScaffold(root)
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8')
  check('删除托管 AGENTS 块但保留用户规则', agents.includes('用户自己的规则') && !agents.includes('agentteams:begin'))
  check('删除托管 Maven 配置', !existsSync(join(root, '.mvn', 'maven.config')))
  check('删除托管 npm 配置', !existsSync(join(root, '.npmrc')))
  check('非空缓存目录不会被误删', existsSync(join(root, '.cache', 'npm', 'cache-file')))
  check('清理结果包含托管文件', removed.includes('.mvn/maven.config') && removed.includes('.npmrc'))

  writeFileSync(join(root, '.npmrc'), 'registry=https://example.invalid\n')
  cleanupManagedWorkspaceScaffold(root)
  check('用户自己的 npm 配置保留', readFileSync(join(root, '.npmrc'), 'utf8').includes('registry='))
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '工作区脚手架清理校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
