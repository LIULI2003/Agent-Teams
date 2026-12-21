/**
 * 环境关回归：异步执行、命令探测、缓存重定向、失败输出。
 *
 * 用法：node backend-ts/verify-readiness.mjs
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readinessCommands, readinessGate } from './capability/readiness.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const root = mkdtempSync(join(tmpdir(), 'at-readiness-'))
try {
  mkdirSync(join(root, 'frontend'), { recursive: true })
  mkdirSync(join(root, 'backend'), { recursive: true })
  writeFileSync(join(root, 'frontend', 'package.json'), '{"scripts":{"build":"node build.mjs"}}\n')
  writeFileSync(join(root, 'backend', 'pom.xml'), '<project />\n')
  const detected = readinessCommands(root)
  check(
    '环境关默认只安装依赖，不提前完整构建',
    detected.map((x) => x.label).join(',') === 'install',
    JSON.stringify(detected),
  )
  check('前端命令在 frontend 目录执行', detected[0]?.cwd === join(root, 'frontend'), String(detected[0]?.cwd))
  const explicitBuild = readinessCommands(root, { includeBuild: true })
  check(
    '显式回归仍可请求 install/build/compile',
    explicitBuild.map((x) => x.label).join(',') === 'install,build,compile',
    JSON.stringify(explicitBuild),
  )
  check('后端命令在 backend 目录执行', explicitBuild[2]?.cwd === join(root, 'backend'), String(explicitBuild[2]?.cwd))

  writeFileSync(join(root, 'wait.mjs'), 'setTimeout(() => process.exit(0), 350)\n')
  let timerFired = false
  const timer = setTimeout(() => {
    timerFired = true
  }, 25)
  const ok = await readinessGate(root, {
    commands: [{ label: 'slow-check', cmd: 'node wait.mjs', cwd: root }],
    timeoutMs: 5000,
  })
  clearTimeout(timer)
  check('环境命令通过', ok.ok === true, JSON.stringify(ok))
  check('执行环境命令时事件循环未被阻塞', timerFired === true)

  writeFileSync(join(root, 'fail.mjs'), 'console.error("readiness-boom"); process.exit(3)\n')
  const bad = await readinessGate(root, {
    commands: [{ label: 'fail-check', cmd: 'node fail.mjs', cwd: root }],
    timeoutMs: 5000,
  })
  check('环境命令失败会返回失败', bad.ok === false, JSON.stringify(bad))
  check('失败原因带命令', String(bad.cmd).includes('fail-check'), String(bad.cmd))
  check('失败输出带原始报错', String(bad.out).includes('readiness-boom'), String(bad.out))

  check('不再写入 Maven 缓存配置', !existsSync(join(root, '.mvn', 'maven.config')))
  check('不再写入 npm 缓存配置', !existsSync(join(root, '.npmrc')))
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '环境关校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
