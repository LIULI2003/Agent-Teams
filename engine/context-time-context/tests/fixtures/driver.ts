#!/usr/bin/env node
/** Test driver that sends two turns through one Headless Loader composition. */

import { resolveConfigPath } from '../../../boot-app-boot/src/index.ts'
import { runFixtureTurn } from '../../../test-support-loader-smoke/src/index.ts'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('time-context driver requires a config path')

const ctx = await bootProductionProfile({
  binName: 'time-context-e2e',
  profile: 'headless',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
})
try {
  await runFixtureTurn(ctx, { task: 'first' })
  await runFixtureTurn(ctx, { task: 'second' })
} finally {
  await ctx.fiber.dispose()
}
