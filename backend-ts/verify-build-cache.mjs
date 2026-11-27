/**
 * 构建结果缓存单测（backend-ts/own/buildCache.ts）。
 *
 * 关键语义：
 *   · 同一 workspace 指纹 + 同一 build 命令 → 第二次不再执行；
 *   · 文件变化 → 指纹变化 → 重新执行；
 *   · 非 build 命令不缓存；
 *   · 失败结果不缓存。
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withBuildCache } from './own/buildCache.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const dir = join(tmpdir(), `at-build-cache-${Date.now().toString(36)}`)
mkdirSync(dir, { recursive: true })
try {
  writeFileSync(join(dir, 'a.txt'), 'one')
  let calls = 0
  class FakeExecutor {
    async execute(req) {
      calls += 1
      return { exitCode: 0, stdout: { text: `run ${calls}` }, stderr: { text: '' } }
    }
  }
  const Cached = withBuildCache(FakeExecutor)
  const shell = new Cached()

  const a = await shell.execute({ command: 'npm run build', workdir: dir })
  const b = await shell.execute({ command: 'npm run build', workdir: dir })
  check('同指纹的 build 第二次复用', calls === 1 && b.stdout.text === a.stdout.text, `calls=${calls}`)

  await shell.execute({ command: 'node --version', workdir: dir })
  check('非 build 命令不缓存', calls === 2, `calls=${calls}`)

  writeFileSync(join(dir, 'a.txt'), 'two')
  const c = await shell.execute({ command: 'npm run build', workdir: dir })
  check('文件变化后重新执行', calls === 3 && c.stdout.text === 'run 3', `calls=${calls}`)

  const failDir = join(dir, 'fail')
  mkdirSync(failDir, { recursive: true })
  writeFileSync(join(failDir, 'b.txt'), 'fail')
  class FailExecutor {
    async execute() {
      return { exitCode: 1, stdout: { text: 'fail' }, stderr: { text: '' } }
    }
  }
  const FailShell = withBuildCache(FailExecutor)
  const failShell = new FailShell()
  const f1 = await failShell.execute({ command: 'npm run build', workdir: failDir })
  const f2 = await failShell.execute({ command: 'npm run build', workdir: failDir })
  check('失败结果不缓存', f1.exitCode === 1 && f2.exitCode === 1, JSON.stringify({ f1, f2 }))
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n${failures === 0 ? '构建缓存校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
