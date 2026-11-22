import { provideWorkingDirectoryFixture } from '../../test-support-agent-loop-testkit/lib/index.js'
import { describe, expect, it, vi } from 'vitest'
import { Context } from '../../cordis/lib/index.js'
import { installProxyFromEnvironment } from '../../util-http-proxy/lib/index.js'
import SubagentRuntime from '../../subagent-subagent/lib/index.js'
import PtcWorkflowEngine from '../lib/index.js'
import { fakeParent, mountPtcRuntime } from './setup.ts'

describe('workflow program environment', () => {
  it('does not expose ambient credentials, proxy settings or host loader paths', async () => {
    const ctx = new Context()
    await mountPtcRuntime(ctx)
    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    ctx.subagents.registerProvider({
      name: 'stub',
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
      inheritsParentContext: false,
      start: () => Promise.reject(new Error('environment script must not start a child')),
    })
    await ctx.plugin(PtcWorkflowEngine, { provider: 'stub' })
    const disposeProxy = await installProxyFromEnvironment({
      get: name => name === 'HTTP_PROXY' || name === 'HTTPS_PROXY'
        ? { value: 'http://fixture:canary@proxy.example:8080' } : undefined,
    }, () => undefined)
    vi.stubEnv('WORKFLOW_ENV_CANARY', 'must-not-inherit')
    vi.stubEnv('TSX_TSCONFIG_PATH', '/fixture/tsconfig.json')
    try {
      const run = ctx.workflowEngine.start({
        script: "return { ...globalThis.constructor.constructor('return process')().env }",
        meta: { name: 'environment', description: 'program environment' },
        parent: await fakeParent(ctx),
      })
      try {
        const result = await run.result
        expect(result.stopReason).toBe('completed')
        expect(result.value).toEqual({})
      } finally { await run.dispose() }
    } finally {
      vi.unstubAllEnvs()
      await disposeProxy()
    }
  })
})
