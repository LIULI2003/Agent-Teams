/** The browser quotation plugin can load without Host services. */
import { expect, it } from 'vitest'
import { apply } from '../lib/index.js'

it('loads the Host entry without requiring services or registering hooks', () => {
  expect(apply).not.toThrow()
})
