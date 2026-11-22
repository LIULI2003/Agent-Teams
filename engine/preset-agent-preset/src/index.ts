/** A declarative preset row in an ordinary Cordis composition. */
import { Context, Service } from '../../cordis/src/index.ts'
import { EntryGroup } from '@deepseek-ai/cordis-plugin-loader'
import z from '../../schemastery/src/index.ts'
import type { PresetDefinition } from '../../preset-agent-preset-registry/src/index.ts'
import type {} from '../../preset-agent-preset-registry/src/index.ts'

/** Definition submitted to the preset registry. */
export type Config = PresetDefinition

/** Registers child plugin configuration without owning Agents using older revisions. */
export default class AgentPreset {
  static inject = ['agentPresets']
  /** Preserve child expressions until their own plugins activate. */
  static readonly [EntryGroup.key] = true
  static Config: z<Config> = z.object({
    id: z.string().required(),
    name: z.string(),
    description: z.string(),
    order: z.number(),
    // Cordis owns individual plugin schemas; the registry validates entry structure.
    plugins: z.array(z.any()).required(),
  }) as z<Config>

  constructor(private readonly ctx: Context, private readonly config: Config) {}

  async* [Service.init]() {
    yield await this.ctx.agentPresets.register(this.config)
  }
}
