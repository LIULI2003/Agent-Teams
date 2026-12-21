/**
 * Crush（Tier 2，2026-12-07）：智谱官方文档推荐的 GLM 编码 CLI。
 *
 * `crush run --quiet -y` 从 stdin 读完整任务提示；没有结构化事件，
 * 只有最终文本，所以 parse=text、无 usage。`-yy` 在 full-access 时放行危险命令。
 */
import { presetArgv } from './presets.ts'
import type { AgentAdapter } from './types.ts'

export const crushAdapter: AgentAdapter = {
  id: 'crush',
  label: 'Crush (GLM)',
  tier: 2,
  preset: 'crush',
  command: 'crush',
  args: (cfg, permission, model) => presetArgv(cfg, permission, model),
  parse: 'text',
  probe: { args: ['--version'], version: /(\d+)\.(\d+)\.(\d+)/ },
  caps: {
    structuredEvents: false,
    usage: false,
    permissionMap: {
      'read-only': 'y',
      'workspace-write': 'y',
      'danger-full-access': 'yy',
    },
  },
  setupHint: '安装 Crush：npm i -g @charmland/crush；在 Crush 里配置 GLM provider 和 API Key',
  minVersion: '0.80.0',
}
