/**
 * 验证分层与构建结果复用回归。
 *
 * 用法：node backend-ts/verify-verification-policy.mjs
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isFullBuildCommand,
  isFullTestSuiteCommand,
  verificationPlanIssue,
} from './core/verificationPolicy.ts'
import { runVerifyCommand } from './capability/verify.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

check('识别 npm 完整构建', isFullBuildCommand('npm run build'))
check('识别带子目录参数的完整构建', isFullBuildCommand('npm --prefix frontend run build'))
check('识别 Maven 完整打包', isFullBuildCommand('mvn -B package'))
check('识别整套 npm test', isFullTestSuiteCommand('npm test'))
check('npm test 只加覆盖率参数仍是整套测试', isFullTestSuiteCommand('npm test -- --coverage'))
check('单文件 npm test 属于定向检查', !isFullTestSuiteCommand('npm test -- src/Card.test.tsx'))
check('单个 test script 仍可定向执行', !isFullTestSuiteCommand('npm run test:unit -- src/Card.test.tsx'))
check('node --check 属于轻量检查', !isFullBuildCommand('node --check src/card.js') && !isFullTestSuiteCommand('node --check src/card.js'))
check('dev 完整构建被校验拦截', verificationPlanIssue('dev', 'npm run build').includes('完整构建'))
check('test 最终任务允许一次完整构建', verificationPlanIssue('test', 'npm run build') === '')

const root = mkdtempSync(join(tmpdir(), 'at-verify-reuse-'))
const counter = join(tmpdir(), `at-verify-reuse-count-${process.pid}-${Date.now()}.txt`)
try {
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ private: true, scripts: { build: 'node build.mjs' } }),
  )
  writeFileSync(
    join(root, 'build.mjs'),
    [
      "import { existsSync, readFileSync, writeFileSync } from 'node:fs'",
      `const file = ${JSON.stringify(counter)}`,
      'const count = existsSync(file) ? Number(readFileSync(file, "utf8")) || 0 : 0',
      'writeFileSync(file, String(count + 1))',
      'console.log("build", count + 1)',
    ].join('\n'),
  )

  const first = await runVerifyCommand(root, 'npm run build', 60_000)
  const second = await runVerifyCommand(root, 'npm run build', 60_000)
  check(
    '未变化源码的第二次完整构建直接复用',
    first.ok && second.ok && second.cached === true && readFileSync(counter, 'utf8') === '1',
    JSON.stringify({ first, second, count: readFileSync(counter, 'utf8') }),
  )

  writeFileSync(
    join(root, 'build.mjs'),
    readFileSync(join(root, 'build.mjs'), 'utf8') + '\n// changed\n',
  )
  const third = await runVerifyCommand(root, 'npm run build', 60_000)
  check(
    '源码变化后缓存失效并重新构建',
    third.ok && third.cached !== true && readFileSync(counter, 'utf8') === '2',
    JSON.stringify({ third, count: readFileSync(counter, 'utf8') }),
  )

  const lightOne = await runVerifyCommand(root, 'node --check build.mjs', 30_000)
  const lightTwo = await runVerifyCommand(root, 'node --check build.mjs', 30_000)
  check('轻量检查不会误用构建缓存', lightOne.ok && lightTwo.ok && lightTwo.cached !== true)
} finally {
  rmSync(root, { recursive: true, force: true })
  rmSync(counter, { force: true })
}

console.log(`\n${failures === 0 ? '验证分层与构建复用校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
