/**
 * Agent Adapter 契约（Orca 对齐 R4）
 *
 * 不管哪家 CLI，产品只依赖四个稳定契约：启动方式（命令+参数）、输入（stdin）、
 * 输出（事件流/文本）、交付（文件写进 cwd + outbox）。适配器只声明这些，
 * 调度器不认识具体厂商。
 *
 * 新增一家 CLI = 在 `agentAdapters/` 加一个数据文件 + 在 index.ts 注册，
 * 不改 `memberCli.ts` / `server.ts` 的分支。
 */
import type { AgentPermission, AgentPreset, PresetArgvConfig } from './presets.ts'

export type { AgentPermission, AgentPreset, PresetArgvConfig }

export type AdapterParse = 'stream-json' | 'jsonl' | 'text'

export interface AdapterProbe {
  /** 版本探测参数，默认 ['--version'] */
  args: string[]
  /** 输出里匹配版本号的正则（默认 /(\d+)\.(\d+)\.(\d+)/） */
  version?: RegExp
  /** 认为探测成功的判定；默认退出码 0 */
  ok?: (out: string) => boolean
}

export interface AgentAdapter {
  id: string
  label: string
  /** 1=深度适配；2=基础适配；3=自定义命令 */
  tier: 1 | 2 | 3
  preset: AgentPreset
  /** 默认命令（可被成员设置里的路径覆盖） */
  command: string
  /** 非交互 argv（与旧参数入口共用 `presetArgv`，参数只有一处） */
  args: (cfg: PresetArgvConfig, permission: AgentPermission, model?: string) => string[]
  parse: AdapterParse
  probe: AdapterProbe
  caps: {
    /** 有结构化事件流（stream-json / JSONL） */
    structuredEvents: boolean
    /** stdout 能拿到 token usage */
    usage: boolean
    /** 只把它能认的模型 ID 传进去 */
    modelArg?: RegExp
    /** 支持 effort/thinking 档位参数 */
    effortArg?: boolean
    /** 产品权限档 → CLI 权限档 */
    permissionMap: Record<AgentPermission, string>
  }
  /** 未安装时给用户的一句话 */
  setupHint?: string
  /** 版本范围（不在范围内标记"未验证"，允许试跑一次） */
  minVersion?: string
  maxVersion?: string
}
