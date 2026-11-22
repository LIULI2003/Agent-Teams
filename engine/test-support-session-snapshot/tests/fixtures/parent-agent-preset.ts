/** Compose a blank headless Session through the scenario's preset selections. */

import type { Context } from '../../../cordis/src/index.ts'
import type {} from '../../../core-agent/src/index.ts'
import type {} from '../../../preset-agent-preset-registry/src/index.ts'

export const name = 'parent-agent-preset'
export const inject = ['agentPresets']

/**
 * Select the root Session's presets before its first model request.
 * @param ctx - Snapshot composition context with the preset roster.
 * @param config - Ordered preset selections; omission selects the parent preset once.
 */
export function apply(ctx: Context, config: { presets?: string[] } = {}): void {
  ctx.on('agent/created', async ({ agent }) => {
    if (agent.session.header.parentSession !== undefined) return
    for (const preset of config.presets ?? ['parent']) {
      await ctx.agentPresets.select(agent, preset)
    }
  }, { prepend: true })
}
