/**
 * Agent Adapter 注册表（Orca 对齐 R4）
 *
 * 新增一家 CLI = 加一个数据文件并在 `ADAPTERS` 里注册；调度器、server、设置页
 * 都只认 `AgentAdapter` 接口。
 *
 * 灰度：`AT_AGENT_ADAPTER=1` 时调用方可以走这里的解析结果；`=0`（默认）保持旧
 * preset 分支。`AT_CLI_FALLBACK=0` 关闭"不可用就回退内置 DSH"（不推荐）。
 */
import { presetArgv } from './presets.ts'
import { claudeAdapter } from './claude.ts'
import { codexAdapter } from './codex.ts'
import { crushAdapter } from './crush.ts'
import { dshAdapter } from './dsh.ts'
import { geminiAdapter } from './gemini.ts'
import { kimiAdapter } from './kimi.ts'
import { minimaxAdapter } from './minimax.ts'
import { qwenAdapter } from './qwen.ts'
import type { AgentAdapter, AgentPreset, PresetArgvConfig } from './types.ts'

/** Tier 3：用户自填命令；我们只负责透传，不猜参数。 */
export const customAdapter: AgentAdapter = {
  id: 'custom',
  label: '自定义命令',
  tier: 3,
  preset: 'custom',
  command: '',
  args: (cfg, permission, model) => presetArgv(cfg, permission, model),
  parse: 'text',
  probe: { args: ['--version'] },
  caps: {
    structuredEvents: false,
    usage: false,
    permissionMap: {
      'read-only': 'read-only',
      'workspace-write': 'workspace-write',
      'danger-full-access': 'danger-full-access',
    },
  },
  setupHint: '填一个支持非交互执行、并从 stdin 读任务的命令',
}

export const ADAPTERS: AgentAdapter[] = [
  claudeAdapter,
  codexAdapter,
  dshAdapter,
  qwenAdapter,
  kimiAdapter,
  geminiAdapter,
  minimaxAdapter,
  crushAdapter,
  customAdapter,
]

export function resolveAgentAdapter(preset: AgentPreset | string): AgentAdapter {
  const id = String(preset ?? '').trim().toLowerCase()
  return ADAPTERS.find((a) => a.id === id || a.preset === id) ?? customAdapter
}

/** 成员配置 → 适配器（custom 永远落到 Tier 3）。 */
export function adapterForConfig(cfg: Pick<PresetArgvConfig, 'preset'>): AgentAdapter {
  return resolveAgentAdapter(cfg.preset)
}

/** 适配器注册表开关：默认 0（旧 preset 分支）；1=走注册表。 */
export function agentAdapterEnabled(): boolean {
  return process.env.AT_AGENT_ADAPTER === '1'
}

/** 内置回退开关：默认开；显式 `AT_CLI_FALLBACK=0` 才关。 */
export function cliFallbackEnabled(): boolean {
  return process.env.AT_CLI_FALLBACK !== '0'
}
