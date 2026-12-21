/** Claude Code（Tier 1）：stream-json 事件、usage、模型/权限映射。 */
import { presetArgv } from './presets.ts'
import type { AgentAdapter } from './types.ts'

export const claudeAdapter: AgentAdapter = {
  id: 'claude',
  label: 'Claude Code',
  tier: 1,
  preset: 'claude',
  command: 'claude',
  args: (cfg, permission, model) => presetArgv(cfg, permission, model),
  parse: 'stream-json',
  probe: { args: ['--version'], version: /(\d+)\.(\d+)\.(\d+)/ },
  caps: {
    structuredEvents: true,
    usage: true,
    modelArg: /claude|sonnet|opus|haiku/i,
    effortArg: true,
    permissionMap: {
      'read-only': 'plan',
      'workspace-write': 'acceptEdits',
      'danger-full-access': 'bypassPermissions',
    },
  },
  setupHint: '安装 Claude Code：npm i -g @anthropic-ai/claude-code，再在成员设置里点「检测」',
  minVersion: '1.0.0',
}
