/** Exercise Messages request conversion with recorded responses from another protocol. */
import type { Context } from '../../../cordis/lib/index.js'
import { resolveAdapterOptions } from '../../lib/config.js'
import { serialize } from '../../lib/serialize.js'

export const name = 'messages-history-snapshot'
export const inject = ['llm']

export function apply(ctx: Context): void {
  const connection = resolveAdapterOptions({})
  ctx.on('llm/stream', (options, next) => {
    const request = serialize(options, connection, options.messages, new Map(), () => undefined)
    if (request.messages.some(message => message.content.some(block => block.type === 'text' && block.text.length === 0))) {
      throw new Error('Messages history contains an empty text block')
    }
    return next()
  })
}
