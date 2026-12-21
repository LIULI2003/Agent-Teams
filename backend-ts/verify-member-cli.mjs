/**
 * 成员原生 CLI 配置与真实子进程回归。
 *
 * 用法：node backend-ts/verify-member-cli.mjs
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  memberCliArgs,
  parseMemberCliConfig,
  probeMemberCli,
  readMemberCliConfig,
  runMemberCliTurn,
} from './capability/memberCli.ts'

let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✓ ${name}` : `✗ ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures += 1
}

const builtin = parseMemberCliConfig('')
check('默认沿用内置 DSH', builtin.mode === 'builtin')
check('坏 JSON fail-closed 到内置通道', parseMemberCliConfig('{bad').mode === 'builtin')
check(
  '从成员设置读取 CLI 配置',
  readMemberCliConfig({
    prepare: () => ({
      get: () => ({
        value: JSON.stringify({ mode: 'cli', preset: 'claude', command: 'claude', useMemberModel: false }),
      }),
    }),
  }, 'a1').preset === 'claude',
)
const codex = parseMemberCliConfig({
  mode: 'cli',
  preset: 'codex',
  command: '',
  args: ['--search'],
  useMemberModel: true,
})
check('Codex 预设补齐真实命令', codex.mode === 'cli' && /codex/.test(codex.command))
check(
  'Codex 使用非交互 JSON 和成员权限',
  memberCliArgs(codex, 'workspace-write', 'gpt-test').includes('exec')
    && memberCliArgs(codex, 'workspace-write', 'gpt-test').includes('--json')
    && memberCliArgs(codex, 'workspace-write', 'gpt-test').includes('workspace-write')
    && memberCliArgs(codex, 'workspace-write', 'gpt-test').includes('gpt-test'),
)

const claude = parseMemberCliConfig({
  mode: 'cli',
  preset: 'claude',
  command: 'claude',
  args: [],
  useMemberModel: true,
})
const claudeArgs = memberCliArgs(claude, 'workspace-write', 'sonnet')
check(
  'Claude Code 使用 print + stream-json',
  claudeArgs.includes('-p') && claudeArgs.includes('stream-json') && claudeArgs.includes('sonnet'),
)
check(
  'Claude 只接收 Claude 系模型 ID（glm/qwen 不传，避免 404）',
  !memberCliArgs(claude, 'workspace-write', 'glm-5.3').includes('glm-5.3') &&
    memberCliArgs(claude, 'workspace-write', 'claude-sonnet-4-6').includes('claude-sonnet-4-6'),
)
const dsh = parseMemberCliConfig({ mode: 'cli', preset: 'dsh' })
const dshArgs = memberCliArgs(dsh, 'read-only', '')
check(
  'DeepSeek DSH 使用 headless 且从 stdin 读任务',
  dsh.command === 'dsh' && dshArgs.includes('headless') && dshArgs.at(-1) === '-',
)
const qwen = parseMemberCliConfig({ mode: 'cli', preset: 'qwen' })
const qwenArgs = memberCliArgs(qwen, 'workspace-write', 'qwen-coder')
check(
  'Qwen Code 使用 stream-json 和自动编辑权限',
  qwen.command === 'qwen'
    && qwenArgs.includes('stream-json')
    && qwenArgs.includes('auto-edit')
    && memberCliArgs({ ...qwen, useMemberModel: true }, 'workspace-write', 'qwen-coder').includes('qwen-coder'),
)
check(
  'Qwen 不接收别家模型 ID',
  !memberCliArgs({ ...qwen, useMemberModel: true }, 'workspace-write', 'glm-5.3').includes('glm-5.3'),
)

const root = mkdtempSync(join(tmpdir(), 'at-member-cli-'))
try {
  const script = join(root, 'fake-cli.mjs')
  writeFileSync(
    script,
    [
      "import { writeFileSync } from 'node:fs'",
      "let input = ''",
      "process.stdin.setEncoding('utf8')",
      "process.stdin.on('data', (chunk) => { input += chunk })",
      "process.stdin.on('end', () => {",
      "  writeFileSync('cli-project.txt', 'edited by native cli')",
      "  process.stdout.write('CLI received ' + input.trim().length + ' chars')",
      "})",
    ].join('\n'),
  )
  const custom = parseMemberCliConfig({
    mode: 'cli',
    preset: 'custom',
    command: process.execPath,
    args: [script],
    useMemberModel: false,
  })
  const probe = await probeMemberCli({ ...custom, args: [] }, root)
  check('成员测试按钮可检查 CLI 可执行文件', probe.ok && probe.output.length > 0, JSON.stringify(probe))
  let streamed = ''
  const result = await runMemberCliTurn({
    sessionKey: 'verify-member-cli',
    cfg: custom,
    workspace: root,
    prompt: '实现任务并修改当前工作区',
    permission: 'workspace-write',
    timeoutMs: 20_000,
    onText: (delta) => { streamed += delta },
  })
  check('自定义 CLI 真实启动', result.ok, JSON.stringify(result))
  check('任务提示通过 stdin 传入', result.text.includes('CLI received') && result.text.includes(`${'实现任务并修改当前工作区'.length}`))
  check('CLI 流式文本进入产品回调', streamed.includes('CLI received'))
  check('CLI 可在成员工作区写文件', readFileSync(join(root, 'cli-project.txt'), 'utf8') === 'edited by native cli')
} finally {
  rmSync(root, { recursive: true, force: true })
}

const agentPanelSource = readFileSync(
  new URL('../ui-react/src/components/agent-panel.jsx', import.meta.url),
  'utf8',
)
check(
  '成员设置可选择原生 CLI 与执行命令',
  agentPanelSource.includes('成员自己的原生 CLI')
    && agentPanelSource.includes('Codex CLI')
    && agentPanelSource.includes('Claude Code')
    && agentPanelSource.includes('DeepSeek DSH')
    && agentPanelSource.includes('Qwen Code')
    && agentPanelSource.includes('Kimi Code')
    && agentPanelSource.includes('cliCommand'),
)

console.log(`\n${failures === 0 ? '成员原生 CLI 校验通过' : `${failures} 项失败`}`)
process.exitCode = failures === 0 ? 0 : 1
