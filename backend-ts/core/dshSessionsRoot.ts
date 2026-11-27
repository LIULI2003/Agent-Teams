/**
 * DSH 会话落盘根的**唯一**解析处（2026-11-27）
 *
 * dshRuntime boot（写会话）和轨迹冷读（读会话）必须指向同一个目录：
 * 以前这个逻辑只写在 dshRuntime 的 defaultDataRoot 里，轨迹要再抄一份就会分叉。
 *
 * 优先级：AT_DSH_SESSIONS（测试/对跑用）> AT_ROOT/Release/data/dsh-sessions。
 */
import { join } from 'node:path'

export function dshSessionsRoot(): string {
  const override = String(process.env.AT_DSH_SESSIONS ?? '').trim()
  if (override) return override
  const root = String(process.env.AT_ROOT ?? process.cwd())
  return join(root, 'Release', 'data', 'dsh-sessions')
}
