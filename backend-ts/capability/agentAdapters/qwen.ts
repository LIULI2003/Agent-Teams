/** Qwen Code（Tier 2）：基础适配，stream-json + approval-mode。 */
import { presetArgv } from './presets.ts'
import type { AgentAdapter } from './types.ts'

export const qwenAdapter: AgentAdapter = {
  id: 'qwen',
  label: 'Qwen Code',
  tier: 2,
  preset: 'qwen',
  command: 'qwen',
  args: (cfg, permission, model) => presetArgv(cfg, permission, model),
  parse: 'stream-json',
  probe: { args: ['--version'], version: /(\d+)\.(\d+)\.(\d+)/ },
  caps: {
    structuredEvents: true,
    usage: false,
    modelArg: /qwen/i,
    permissionMap: {
      'read-only': 'plan',
      'workspace-write': 'auto-edit',
      'danger-full-access': 'yolo',
    },
  },
  setupHint: '安装 Qwen Code：npm i -g @qwen-code/qwen-code',
}
