/**
 * MiniMax Code（Tier 2，2026-12-07）
 *
 * 官方 CLI：`mcode`（npm `@minimax-ai/code`）。
 * headless 约定：`mcode exec --input -` 读 stdin；权限 smart/full/off。
 * 和 mmx 的区别：mmx 是文本/图像/搜索 API CLI，mcode 才是编码 agent。
 */
import { presetArgv } from './presets.ts'
import type { AgentAdapter } from './types.ts'

export const minimaxAdapter: AgentAdapter = {
  id: 'minimax',
  label: 'MiniMax Code',
  tier: 2,
  preset: 'minimax',
  command: 'mcode',
  args: (cfg, permission, model) => presetArgv(cfg, permission, model),
  parse: 'stream-json',
  probe: { args: ['--version'], version: /(\d+)\.(\d+)\.(\d+)/ },
  caps: {
    structuredEvents: true,
    usage: true,
    modelArg: /[\\/]/, // 只接受 provider/model
    effortArg: true,
    permissionMap: {
      'read-only': 'off',
      'workspace-write': 'smart',
      'danger-full-access': 'full',
    },
  },
  setupHint: '安装 MiniMax Code：npm i -g @minimax-ai/code，然后 mcode login --region cn',
  minVersion: '0.8.0',
}
