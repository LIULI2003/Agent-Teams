/** DeepSeek DSH（Tier 1）：headless profile，权限直传，文本/stdout 结构化事件。 */
import { presetArgv } from './presets.ts'
import type { AgentAdapter } from './types.ts'

export const dshAdapter: AgentAdapter = {
  id: 'dsh',
  label: 'DeepSeek DSH',
  tier: 1,
  preset: 'dsh',
  command: 'dsh',
  args: (cfg, permission, model) => presetArgv(cfg, permission, model),
  parse: 'stream-json',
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
  setupHint: '安装 DeepSeek DSH 后把命令填成它的可执行名，再点「检测」',
  minVersion: '0.1.0',
}
