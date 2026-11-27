/**
 * 最小 OTLP/HTTP(JSON) 追踪导出（2026-11-27）
 *
 * DSH 的 `session-telemetry-otel` 依赖 `ctx.otel`，但 `engine/` 这一版没有 `dsh-otel`
 * 服务包（bundle 依赖里有、仓库没拷）。这里按 DSH 的语义自写一个**无依赖**的最小版：
 *
 *   · 一个 turn 一个 span（`agent.turn`），session 事件作为 span events；
 *   · OTLP/HTTP JSON 直接 POST 到 `AT_OTEL_ENDPOINT`（collector 的 `/v1/traces`）；
 *   · 默认**关闭**（没配 endpoint 就不建 tracer、不发请求）；
 *   · 导出是"尽力而为"：失败只告警，不影响这一轮；超时 5s。
 *
 * 配置：
 *   AT_OTEL_ENDPOINT   collector 地址（如 http://127.0.0.1:4318；自动补 /v1/traces）
 *   AT_OTEL_SERVICE    service.name（默认 agent-teams）
 *   AT_OTEL_HEADERS    额外请求头 JSON，如 {"Authorization":"Bearer xxx"}
 */

import { getOrCreateAnonymousUserId } from '../../engine/identity-anonymous-user-id/lib/index.js'

const MAX_EVENTS = 300
const DEFAULT_TIMEOUT_MS = 5000

/** 匿名用户 id（DSH identity 的口径）：只用于 telemetry/feedback 关联，不含个人信息。 */
let anonymousIdCache: string | null = null
function anonymousId(): string {
  if (anonymousIdCache !== null) return anonymousIdCache
  try {
    anonymousIdCache = getOrCreateAnonymousUserId()
  } catch {
    anonymousIdCache = ''
  }
  return anonymousIdCache
}

export interface OtelConfig {
  /** 已归一化成 .../v1/traces 的地址 */
  url: string
  service: string
  headers: Record<string, string>
}

/** 读环境变量；没有 endpoint 时返回 null（= 关闭）。 */
export function otelConfig(env: Record<string, string | undefined> = process.env): OtelConfig | null {
  const raw = String(env.AT_OTEL_ENDPOINT ?? '').trim()
  if (!raw) return null
  const base = raw.replace(/\/+$/, '')
  const url = base.endsWith('/v1/traces') ? base : `${base}/v1/traces`
  const service = String(env.AT_OTEL_SERVICE ?? '').trim() || 'agent-teams'
  let headers: Record<string, string> = {}
  const headerRaw = String(env.AT_OTEL_HEADERS ?? '').trim()
  if (headerRaw) {
    try {
      const parsed = JSON.parse(headerRaw)
      if (parsed && typeof parsed === 'object') {
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === 'string') headers[key] = value
        }
      }
    } catch {
      headers = {}
    }
  }
  return { url, service, headers }
}

function hex(size: number): string {
  let out = ''
  for (let index = 0; index < size; index += 1) out += Math.floor(Math.random() * 16).toString(16)
  return out
}

function stringAttr(key: string, value: string): { key: string; value: { stringValue: string } } {
  return { key, value: { stringValue: String(value).slice(0, 4000) } }
}

function intAttr(key: string, value: number): { key: string; value: { intValue: string } } {
  return { key, value: { intValue: String(Math.max(0, Math.floor(value))) } }
}

/** 事件 → span event 的属性（只留可读摘要，避免把整段工具输出塞进 trace）。 */
export function eventSummary(event: any): { name: string; text: string; seq: number; time: number } {
  const type = String(event?.type ?? 'unknown')
  const data: any = event?.data ?? {}
  let text = ''
  if (type === 'tool/call') text = String(data.name ?? '')
  else if (type === 'tool/result') text = String(data.name ?? '')
  else if (type === 'assistant/message') text = String(data.text ?? '').slice(0, 240)
  else if (type === 'user/message') text = String(data.text ?? '').slice(0, 240)
  else if (type === 'turn/end') text = String(data?.reason?.kind ?? '')
  else if (type === 'approval/asked') text = String(data.toolName ?? '')
  else if (type === 'approval/decided') text = String(data.outcome ?? '')
  else if (type === 'sandbox/mode') text = String(data.mode ?? '')
  else if (type === 'agent/error') text = String(data.message ?? '').slice(0, 240)
  return { name: type, text, seq: Number(event?.seq) || 0, time: Number(event?.time) || Date.now() }
}

/** 组装 OTLP/HTTP JSON（traces）。 */
export function buildOtlpPayload(input: {
  service: string
  traceId: string
  spanId: string
  startNs: number
  endNs: number
  ok: boolean
  attributes: Array<{ key: string; value: Record<string, string> }>
  events: Array<{ name: string; timeNs: number; attributes: Array<{ key: string; value: Record<string, string> }> }>
}): Record<string, unknown> {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: 'service.name', value: { stringValue: input.service } },
            { key: 'telemetry.sdk.name', value: { stringValue: 'agent-teams-otel' } },
            ...(anonymousId() ? [{ key: 'anonymous.id', value: { stringValue: anonymousId() } }] : []),
          ],
        },
        scopeSpans: [
          {
            scope: { name: 'agent-teams.otel' },
            spans: [
              {
                traceId: input.traceId,
                spanId: input.spanId,
                name: 'agent.turn',
                kind: 1,
                startTimeUnixNano: String(Math.floor(input.startNs)),
                endTimeUnixNano: String(Math.floor(input.endNs)),
                attributes: input.attributes,
                events: input.events.map((event) => ({
                  name: event.name,
                  timeUnixNano: String(Math.floor(event.timeNs)),
                  attributes: event.attributes,
                })),
                status: { code: input.ok ? 1 : 2 },
              },
            ],
          },
        ],
      },
    ],
  }
}

/**
 * 一个 turn 一个 tracer：runDshTurn 里建，session 事件喂进来，turn/end 时导出。
 */
export function createTurnTracer(options: {
  sessionKey: string
  workspace: string
  memberName: string
  model: string
}): { addEvent: (event: any) => void; pending: () => Promise<boolean> } {
  const config = otelConfig()
  const startedAt = Date.now() * 1e6
  const traceId = hex(32)
  const spanId = hex(16)
  const events: Array<{ name: string; timeNs: number; attributes: Array<{ key: string; value: Record<string, string> }> }> = []
  let endNs = 0
  let ok = true
  let promised: Promise<boolean> | null = null

  const finish = (): Promise<boolean> => {
    if (!config) return Promise.resolve(false)
    promised ??= (async () => {
      const payload = buildOtlpPayload({
        service: config.service,
        traceId,
        spanId,
        startNs: startedAt,
        endNs: endNs || Date.now() * 1e6,
        ok,
        attributes: [
          stringAttr('session.id', options.sessionKey),
          stringAttr('session.cwd', options.workspace),
          stringAttr('agent.name', options.memberName),
          stringAttr('llm.model', options.model),
          intAttr('turn.events', events.length),
        ],
        events,
      })
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
      try {
        const response = await fetch(config.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...config.headers },
          body: JSON.stringify(payload),
          signal: controller.signal,
        })
        return response.ok
      } catch (error: any) {
        console.warn(`[otel] 导出失败：${String(error?.message ?? error).slice(0, 200)}`)
        return false
      } finally {
        clearTimeout(timer)
      }
    })()
    return promised
  }

  return {
    addEvent(event: any) {
      if (!config) return
      const summary = eventSummary(event)
      if (summary.name === 'turn/end') {
        ok = String((event?.data as any)?.reason?.kind ?? 'completed') === 'completed'
        endNs = Date.now() * 1e6
        if (events.length < MAX_EVENTS) {
          events.push({
            name: summary.name,
            timeNs: (summary.time || Date.now()) * 1e6,
            attributes: [
              intAttr('event.seq', summary.seq),
              ...(summary.text ? [stringAttr('event.text', summary.text)] : []),
            ],
          })
        }
        void finish()
        return
      }
      if (events.length >= MAX_EVENTS) return
      events.push({
        name: summary.name,
        timeNs: (summary.time || Date.now()) * 1e6,
        attributes: [
          intAttr('event.seq', summary.seq),
          ...(summary.text ? [stringAttr('event.text', summary.text)] : []),
        ],
      })
    },
    pending: () => promised ?? Promise.resolve(false),
  }
}
