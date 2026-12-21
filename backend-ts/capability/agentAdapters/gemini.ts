/** Gemini CLI（Tier 2）：基础适配，stream-json 事件 + approval-mode。 */
import { presetArgv } from './presets.ts'
import type { AgentAdapter } from './types.ts'

export const geminiAdapter: AgentAdapter = {
  id: 'gemini',
  label: 'Gemini CLI',
  tier: 2,
  preset: 'gemini',
  command: 'gemini',
  args: (cfg, permission, model) => presetArgv(cfg, permission, model),
  parse: 'stream-json',
  probe: { args: ['--version'], version: /(\d+)\.(\d+)\.(\d+)/ },
  caps: {
    structuredEvents: true,
    usage: false,
    modelArg: /gemini/i,
    permissionMap: {
      'read-only': 'plan',
      'workspace-write': 'auto_edit',
      'danger-full-access': 'yolo',
    },
  },
  setupHint: '安装 Gemini CLI：npm i -g @google/gemini-cli，再在成员设置里点「检测」',
  minVersion: '0.1.0',
}
