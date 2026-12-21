/** Codex（Tier 1）：`exec --json` 事件、usage、sandbox 权限映射。 */
import { presetArgv } from './presets.ts'
import type { AgentAdapter } from './types.ts'

export const codexAdapter: AgentAdapter = {
  id: 'codex',
  label: 'Codex CLI',
  tier: 1,
  preset: 'codex',
  command: 'codex',
  args: (cfg, permission, model) => presetArgv(cfg, permission, model),
  parse: 'jsonl',
  probe: { args: ['--version'], version: /(\d+)\.(\d+)\.(\d+)/ },
  caps: {
    structuredEvents: true,
    usage: true,
    effortArg: true,
    permissionMap: {
      'read-only': 'read-only',
      'workspace-write': 'workspace-write',
      'danger-full-access': 'danger-full-access',
    },
  },
  setupHint: '安装 Codex：npm i -g @openai/codex，再在成员设置里点「检测」',
  minVersion: '0.20.0',
}
