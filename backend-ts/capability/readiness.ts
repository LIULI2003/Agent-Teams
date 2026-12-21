/**
 * 测试前的环境关（readiness gate）。
 *
 * 这里只回答一个便宜的问题：依赖是否可用。
 * 完整构建由最终验证执行一次；测试前的环境关不再提前重复 build。
 * 所有命令都走异步执行器 —— 不能再用 spawnSync，否则一次 npm install
 * 就会阻塞整个后端事件循环，界面、看门狗和“停止”全部失效。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runVerifyCommand } from './verify.ts'
import { npmInstallCommand } from './npmInstall.ts'

export interface ReadinessCommand {
  label: string
  cmd: string
  cwd: string
}

export interface ReadinessReport {
  ok: boolean
  cmd: string
  out: string
}

export interface ReadinessOptions {
  /** 仅回归/显式部署前检查时开启；正常任务流只安装依赖。 */
  includeBuild?: boolean
}

/** 环境关的固定命令集合；默认只装依赖，完整构建留给最终验证。 */
export function readinessCommands(
  workspace: string,
  opts: ReadinessOptions = {},
): ReadinessCommand[] {
  const has = (rel: string): boolean => existsSync(join(workspace, rel))
  const out: ReadinessCommand[] = []
  const nodeDir = has('frontend/package.json')
    ? join(workspace, 'frontend')
    : has('package.json')
      ? workspace
      : ''
  if (nodeDir) {
    out.push({
      label: 'install',
      cmd: npmInstallCommand(nodeDir),
      cwd: nodeDir,
    })
    if (opts.includeBuild) {
      out.push({
        label: 'build',
        cmd: 'npm run build',
        cwd: nodeDir,
      })
    }
  }
  const mavenDir = has('backend/pom.xml')
    ? join(workspace, 'backend')
    : has('pom.xml')
      ? workspace
      : ''
  if (mavenDir && opts.includeBuild) {
    out.push({
      label: 'compile',
      cmd: 'mvn -B -q -DskipTests compile',
      cwd: mavenDir,
    })
  }
  return out
}

/**
 * 执行环境关。
 *
 * `commands` 只用于回归测试；生产调用不传，走 `readinessCommands()`。
 * 任何一条失败就停下，避免构建已经红了还继续跑后端编译。
 */
export async function readinessGate(
  workspace: string,
  opts: {
    commands?: ReadinessCommand[]
    includeBuild?: boolean
    timeoutMs?: number
    log?: (message: string) => void
  } = {},
): Promise<ReadinessReport> {
  const commands = opts.commands ?? readinessCommands(workspace, {
    includeBuild: opts.includeBuild === true,
  })
  if (!commands.length) return { ok: true, cmd: '', out: '（没有可识别的构建文件，跳过环境关卡）' }

  for (const item of commands) {
    const shown = `${item.label}: ${item.cmd}`
    const result = await runVerifyCommand(
      item.cwd,
      item.cmd,
      Math.max(1000, Number(opts.timeoutMs) || 12 * 60 * 1000),
    )
    if (!result.ok) {
      opts.log?.(`readiness fail ${shown}`)
      const tail = String(result.tail ?? '')
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-20)
        .join('\n')
      return {
        ok: false,
        cmd: shown,
        out: tail || (result.timedOut ? `命令超时（${result.elapsedMs}ms）` : `退出码 ${result.code}`),
      }
    }
    opts.log?.(`readiness ok ${shown}`)
  }
  return {
    ok: true,
    cmd: commands.map((item) => item.label).join(' → '),
    out: opts.includeBuild ? '依赖已安装、显式构建通过' : '依赖已安装；完整构建留给最终验证',
  }
}
