/**
 * 版本 / 能力探测与错误归一化（Orca 对齐 R4）
 *
 * 目标不是"永远支持最新版"，而是"上游改坏了不会拖垮整轮"：
 *   探测 → 标记未验证 → 允许试跑一次 → 失败回退内置 DSH，并写 trace。
 */
import type { AgentAdapter } from './types.ts'

/** 从 `--version` 输出里取版本号；拿不到返回 ''。 */
export function parseCliVersion(output: string, pattern?: RegExp): string {
  const text = String(output ?? '')
  const re = pattern ?? /(\d+)\.(\d+)\.(\d+)/
  const m = text.match(re)
  return m ? `${m[1]}.${m[2]}.${m[3]}` : ''
}

function parts(version: string): number[] {
  return String(version)
    .split('.')
    .map((x) => Number(x.replace(/[^0-9].*$/, '')) || 0)
    .slice(0, 3)
}

export function compareVersion(a: string, b: string): number {
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** 版本是否在适配器声明的范围内；没有版本号时返回 false（未验证）。 */
export function versionSupported(adapter: Pick<AgentAdapter, 'minVersion' | 'maxVersion'>, version: string): boolean {
  if (!version) return false
  if (adapter.minVersion && compareVersion(version, adapter.minVersion) < 0) return false
  if (adapter.maxVersion && compareVersion(version, adapter.maxVersion) > 0) return false
  return true
}

export type CliFailureCode = 'not-installed' | 'auth-failed' | 'rate-limited' | 'bad-args' | 'crashed'

/**
 * CLI 退出码/错误文本 → 统一错误码。UI 直接给可操作提示，
 * 不再显示笼统的"CLI 执行失败"。
 */
export function normalizeCliError(text: string, exitCode?: number | null): CliFailureCode {
  const s = String(text ?? '')
  if (/ENOENT|not recognized|不是内部或外部命令|command not found|not found/i.test(s)) return 'not-installed'
  if (/\b401\b|\b403\b|unauthorized|invalid api key|authentication|please log ?in|未登录|登录失效/i.test(s)) return 'auth-failed'
  if (/\b429\b|rate ?limit|too many requests|quota|额度|限流/i.test(s)) return 'rate-limited'
  if (/unknown option|unrecognized|invalid (?:argument|option)|bad (?:args|arguments)|无效参数/i.test(s)) return 'bad-args'
  if (exitCode === 0) return 'crashed'
  return 'crashed'
}

/** 适配器版本探测的结论（纯函数，测试直接钉）。 */
export function adapterProbeVerdict(
  adapter: AgentAdapter,
  output: string,
  exitCode: number | null,
): { ok: boolean; version: string; supported: boolean; errorCode: CliFailureCode | '' } {
  if (exitCode !== 0) {
    return { ok: false, version: '', supported: false, errorCode: normalizeCliError(output, exitCode) }
  }
  const version = parseCliVersion(output, adapter.probe.version)
  const supported = version ? versionSupported(adapter, version) : false
  return { ok: true, version, supported, errorCode: '' }
}
