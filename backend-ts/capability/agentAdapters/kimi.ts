/** Kimi Code（Tier 2，新版）：基础适配，文本输出。 */
import { presetArgv } from './presets.ts'
import type { AgentAdapter } from './types.ts'

export const kimiAdapter: AgentAdapter = {
  id: 'kimi',
  label: 'Kimi Code',
  tier: 2,
  preset: 'kimi',
  command: 'kimi',
  args: (cfg, permission, model) => presetArgv(cfg, permission, model),
  parse: 'text',
  probe: { args: ['--version'], version: /(\d+)\.(\d+)\.(\d+)/ },
  caps: {
    structuredEvents: false,
    usage: false,
    permissionMap: {
      'read-only': 'read-only',
      'workspace-write': 'workspace-write',
      'danger-full-access': 'danger-full-access',
    },
  },
  setupHint:
    'Kimi Code CLI 2.x 已安装（命令 kimi），但它用 -p <prompt> 传任务、原生 stdin 契约还没适配；本产品里暂时请用内置 DSH，别选 Kimi 预设',
}
