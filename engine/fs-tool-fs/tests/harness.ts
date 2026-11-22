import { Context } from '../../cordis/lib/index.js'
import WorkingDirectory from '../../session-working-directory/lib/index.js'
import type { Agent } from '../../core-agent/lib/index.js'
import AgentLoop from '../../core-agent-loop/lib/index.js'
import { mountAgentLoopTestDependencies } from '../../test-support-agent-loop-testkit/lib/index.js'
import LocalFileSystem from '../../fs-fs-local/lib/index.js'
import * as FsPolicy from '../../fs-fs-observation-policy/lib/index.js'
import * as ToolFs from '../../fs-tool-fs/lib/index.js'
import * as LlmDeepSeek from '../../llm-llm-deepseek-api-key/lib/index.js'

/**
 * Build the real fs-tool stack for with-key e2e tests. Agents have no session
 * cwd, so `fsCwd` is their workspace; `persona` configures the deployment prompt.
 * This helper lives outside the e2e glob so imports do not register tests.
 */
export async function fsHarness(fsCwd: string, persona = ''): Promise<Context> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: persona } })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(LlmDeepSeek)
  await ctx.plugin(LocalFileSystem, { cwd: fsCwd })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: fsCwd })
  await ctx.plugin(FsPolicy)
  await ctx.plugin(ToolFs)
  return ctx
}

export function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}
