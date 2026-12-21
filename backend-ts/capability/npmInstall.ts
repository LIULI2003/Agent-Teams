/**
 * npm 安装命令的唯一口径。
 *
 * 有锁文件时必须用 npm ci，保证“本机能装”和“CI/别的电脑能装”是同一次解析；
 * 没有锁文件才允许 npm install。安装是否成功由调用方检查真实退出码。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export function npmInstallArgs(cwd: string): string[] {
  const locked =
    existsSync(join(cwd, 'package-lock.json')) ||
    existsSync(join(cwd, 'npm-shrinkwrap.json'))
  return [
    ...(locked ? ['ci'] : ['install']),
    '--no-audit',
    '--no-fund',
    '--loglevel',
    'error',
  ]
}

export function npmInstallCommand(cwd: string): string {
  return `npm ${npmInstallArgs(cwd).join(' ')}`
}
