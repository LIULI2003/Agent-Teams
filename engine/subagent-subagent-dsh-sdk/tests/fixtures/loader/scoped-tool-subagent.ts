/** Mount the SDK delegation tool in each fixture Agent's scope. */

import type { Context } from '../../../../cordis/src/index.ts'
import type { Agent } from '../../../../core-agent/src/index.ts'
import * as ToolSubagent from '../../../../subagent-tool-subagent/src/index.ts'
import type { Config } from '../../../../subagent-tool-subagent/src/index.ts'

export const name = 'scoped-tool-subagent'
export const inject = ['agents', 'subagentModelSelection']

/**
 * Install the configured delegation tool before a published Agent starts its loop.
 * @param ctx - fixture Host context carrying Agent lifecycle events.
 * @param config - delegation-tool configuration forwarded into each Agent scope.
 */
export function apply(ctx: Context, config: Config): void {
  const install = (agent: Agent): void => {
    agent.ctx.inject(ToolSubagent.inject, (runtimeCtx) => {
      return ToolSubagent.apply(runtimeCtx, {
        provider: config.provider,
        modelSelection: true,
        modelDiscovery: true,
        ...(config.toolName === undefined ? {} : { toolName: config.toolName }),
        ...(config.agentOptions === undefined ? {} : { agentOptions: config.agentOptions }),
        ...(config.maxDepth === undefined ? {} : { maxDepth: config.maxDepth }),
      })
    })
  }
  ctx.on('agent/created', ({ agent }) => { install(agent) })
  for (const agent of ctx.agents.list()) install(agent)
}
