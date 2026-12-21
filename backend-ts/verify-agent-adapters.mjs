/**
 * Agent Adapter 验收（Orca 对齐 R4）
 *
 * 钉住三件事：
 *   ① 注册表契约：Tier 1 = Claude / Codex / DSH，Tier 2 = Qwen / Kimi，Tier 3 = custom；
 *      每个适配器都声明 parse / probe / caps / permissionMap / setupHint；
 *   ② 参数快照：给定权限/模型/额外参数，适配器生成的 argv **逐字不变**；
 *      并且与旧 `memberCliArgs` 完全一致（灰度期行为不变）；
 *   ③ 探测与错误归一化：版本范围、未安装/鉴权/限流/坏参数/崩溃；
 *      开关 AT_AGENT_ADAPTER / AT_CLI_FALLBACK 默认值。
 *
 * 用法：node --experimental-strip-types backend-ts/verify-agent-adapters.mjs
 */
import { ADAPTERS, adapterForConfig, agentAdapterEnabled, cliFallbackEnabled, resolveAgentAdapter } from './capability/agentAdapters/index.ts'
import { adapterProbeVerdict, compareVersion, normalizeCliError, parseCliVersion, versionSupported } from './capability/agentAdapters/probe.ts'
import { memberCliArgs, parseMemberCliConfig } from './capability/memberCli.ts'

let failures = 0
const check = (name, cond, detail = '') => {
  console.log(cond ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!cond) failures += 1
}

const cfg = (preset, extra = [], useMemberModel = false) =>
  parseMemberCliConfig({ mode: 'cli', preset, command: `${preset}-bin`, args: extra, useMemberModel })

// ── ① 注册表契约 ──
check('注册表有 9 家（3 家 Tier1 + 5 家 Tier2 + custom）', ADAPTERS.length === 9, String(ADAPTERS.length))
check('id 唯一', new Set(ADAPTERS.map((a) => a.id)).size === ADAPTERS.length)
check('Tier 1 = claude / codex / dsh', ['claude', 'codex', 'dsh'].every((id) => resolveAgentAdapter(id).tier === 1))
check('Tier 2 = qwen / kimi / gemini / minimax / crush', ['qwen', 'kimi', 'gemini', 'minimax', 'crush'].every((id) => resolveAgentAdapter(id).tier === 2))
check('custom 落 Tier 3', resolveAgentAdapter('custom').tier === 3 && resolveAgentAdapter('unknown').id === 'custom')
check(
  '每个适配器都有 parse / probe / caps / permissionMap / setupHint',
  ADAPTERS.every(
    (a) =>
      ['stream-json', 'jsonl', 'text'].includes(a.parse) &&
      Array.isArray(a.probe.args) &&
      typeof a.caps.structuredEvents === 'boolean' &&
      ['read-only', 'workspace-write', 'danger-full-access'].every((p) => Boolean(a.caps.permissionMap?.[p])) &&
      typeof a.setupHint === 'string' &&
      a.setupHint.length > 0,
  ),
)
check('成员配置能解析到对应适配器', adapterForConfig(cfg('claude')).id === 'claude' && adapterForConfig(cfg('custom')).id === 'custom')

// ── ② 参数快照（硬编码；上游改参数时必须先改快照再人工确认）──
{
  const a = resolveAgentAdapter('claude')
  const argv = a.args(cfg('claude', [], true), 'workspace-write', 'claude-sonnet-4-5')
  check(
    '快照：claude workspace-write + 兼容模型',
    JSON.stringify(argv) === JSON.stringify([
      '-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
      '--permission-mode', 'acceptEdits', '--model', 'claude-sonnet-4-5',
    ]),
    JSON.stringify(argv),
  )
  const danger = a.args(cfg('claude'), 'danger-full-access', '')
  check('快照：claude danger-full-access 加 skip 权限标记', danger.includes('--permission-mode') && danger.includes('bypassPermissions') && danger.includes('--allow-dangerously-skip-permissions'))
  const foreign = a.args(cfg('claude', [], true), 'workspace-write', 'glm-5.3')
  check('claude 不传别家模型 ID', !foreign.includes('--model') && !foreign.includes('glm-5.3'))
}
{
  const a = resolveAgentAdapter('codex')
  const argv = a.args(cfg('codex', [], true), 'danger-full-access', 'gpt-5')
  check(
    '快照：codex danger-full-access + 模型',
    JSON.stringify(argv) === JSON.stringify([
      'exec', '--json', '--skip-git-repo-check',
      '--sandbox', 'danger-full-access', '--model', 'gpt-5', '-',
    ]),
    JSON.stringify(argv),
  )
}
{
  const a = resolveAgentAdapter('dsh')
  const argv = a.args(cfg('dsh'), 'read-only', '')
  check(
    '快照：dsh read-only',
    JSON.stringify(argv) === JSON.stringify([
      '--profile', 'headless', '--permission-mode', 'read-only', '--approval-policy', 'never', '-',
    ]),
    JSON.stringify(argv),
  )
}
{
  const a = resolveAgentAdapter('custom')
  const argv = a.args(cfg('custom', ['--foo']), 'workspace-write', 'x')
  check('快照：custom 透传额外参数', JSON.stringify(argv) === JSON.stringify(['--foo']), JSON.stringify(argv))
}
{
  const a = resolveAgentAdapter('gemini')
  const argv = a.args(cfg('gemini', [], true), 'workspace-write', 'gemini-2.5-pro')
  check(
    '快照：gemini workspace-write + 模型',
    JSON.stringify(argv) === JSON.stringify([
      '-p', '-', '--output-format', 'stream-json', '--approval-mode', 'auto_edit',
      '--model', 'gemini-2.5-pro',
    ]),
    JSON.stringify(argv),
  )
}
{
  const a = resolveAgentAdapter('minimax')
  const argv = a.args(cfg('minimax', [], false), 'workspace-write', '')
  check(
    '快照：MiniMax Code headless（stdin + smart）',
    JSON.stringify(argv) === JSON.stringify([
      'exec', '--input', '-', '--output-format', 'stream-json',
      '--prompt-mode', 'coding', '--permission', 'smart',
    ]),
    JSON.stringify(argv),
  )
  const readOnly = a.args(cfg('minimax'), 'read-only', '')
  check('MiniMax 权限映射：只读 → off', readOnly.includes('--permission') && readOnly.includes('off'))
  const bare = a.args(cfg('minimax', [], true), 'workspace-write', 'MiniMax-M3')
  const qualified = a.args(cfg('minimax', [], true), 'workspace-write', 'minimax/MiniMax-M3')
  check('MiniMax 只传 provider/model 形式的模型', !bare.includes('--model') && qualified.includes('--model'), JSON.stringify({ bare, qualified }))
}
{
  const a = resolveAgentAdapter('kimi')
  const argv = a.args(cfg('kimi', [], false), 'workspace-write', '')
  check('快照：Kimi Code 只给输出格式（prompt 由临时文件注入）', JSON.stringify(argv) === JSON.stringify(['--output-format', 'stream-json']), JSON.stringify(argv))
}
{
  const a = resolveAgentAdapter('crush')
  const argv = a.args(cfg('crush', [], false), 'workspace-write', '')
  check(
    '快照：Crush headless（stdin + yolo + flash 思考档）',
    JSON.stringify(argv) === JSON.stringify(['run', '--quiet', '-y', '--reasoning-effort', 'low']),
    JSON.stringify(argv),
  )
  const danger = a.args(cfg('crush'), 'danger-full-access', '')
  const readOnly = a.args(cfg('crush'), 'read-only', '')
  check('Crush 权限映射：全权 -yy / 只读 -y', danger.includes('-yy') && readOnly.includes('-y'))
}

// 适配器与旧入口逐项一致（灰度期老行为不变）
{
  const perms = ['read-only', 'workspace-write', 'danger-full-access']
  const models = ['', 'claude-sonnet-4-5', 'gpt-5', 'qwen3.8-max', 'glm-5.3']
  const bad = []
  for (const adapter of ADAPTERS) {
    for (const useMemberModel of [false, true]) {
      for (const perm of perms) {
        for (const model of models) {
          const c = cfg(adapter.preset, ['--extra'], useMemberModel)
          const a = adapter.args(c, perm, model)
          const b = memberCliArgs(c, perm, model)
          if (JSON.stringify(a) !== JSON.stringify(b)) bad.push(`${adapter.id}:${perm}:${model || '-'}:${useMemberModel}`)
        }
      }
    }
  }
  check('所有适配器 argv 与旧 memberCliArgs 完全一致', bad.length === 0, bad.slice(0, 5).join(', '))
}

// ── ③ 版本 / 错误归一化 / 开关 ──
check('版本解析：v1.2.3', parseCliVersion('claude v1.2.3 (build)') === '1.2.3')
check('版本比较：1.10 > 1.9', compareVersion('1.10.0', '1.9.0') > 0)
check('版本范围：范围内 / 低于下限 / 无版本', versionSupported({ minVersion: '1.0.0', maxVersion: '2.0.0' }, '1.5.0') === true && versionSupported({ minVersion: '1.0.0' }, '0.9.0') === false && versionSupported({ minVersion: '1.0.0' }, '') === false)
check('错误归一化：未安装', normalizeCliError("'codex' is not recognized as an internal or external command") === 'not-installed')
check('错误归一化：鉴权失败', normalizeCliError('401 Unauthorized: invalid api key') === 'auth-failed')
check('错误归一化：限流', normalizeCliError('429 Too Many Requests') === 'rate-limited')
check('错误归一化：坏参数', normalizeCliError('error: unknown option --nope') === 'bad-args')
check('错误归一化：崩溃', normalizeCliError('segfault', 139) === 'crashed')
{
  const v = adapterProbeVerdict(resolveAgentAdapter('claude'), 'claude 1.2.3', 0)
  check('探测结论：在范围内', v.ok === true && v.version === '1.2.3' && v.supported === true)
  const low = adapterProbeVerdict(resolveAgentAdapter('claude'), 'claude 0.1.0', 0)
  check('探测结论：低于最低版本 → 未验证（不立刻判死）', low.ok === true && low.supported === false)
  const miss = adapterProbeVerdict(resolveAgentAdapter('codex'), 'not recognized', 1)
  check('探测结论：未安装 → not-installed', miss.ok === false && miss.errorCode === 'not-installed')
}
check('AT_AGENT_ADAPTER 默认关', agentAdapterEnabled() === false)
process.env.AT_AGENT_ADAPTER = '1'
check('AT_AGENT_ADAPTER=1 打开注册表', agentAdapterEnabled() === true)
delete process.env.AT_AGENT_ADAPTER
check('AT_CLI_FALLBACK 默认开', cliFallbackEnabled() === true)
process.env.AT_CLI_FALLBACK = '0'
check('AT_CLI_FALLBACK=0 关闭回退', cliFallbackEnabled() === false)
delete process.env.AT_CLI_FALLBACK

console.log(`\n${failures === 0 ? 'Agent Adapter 验收通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
