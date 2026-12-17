export type SpanAttributeValue = string | number | boolean

export interface TelemetrySpan {
  name: string
  startTime: number
  endTime: number
  attributes?: Record<string, SpanAttributeValue>
  status?: 'ok' | 'error'
  statusMessage?: string
}

export interface OtlpPayloadInput {
  serviceName: string
  serviceVersion: string
  traceId: string
  spans: TelemetrySpan[]
  scopeName?: string
  scopeVersion?: string
}

function hex(value: number, width: number): string {
  return Math.max(0, Math.floor(value)).toString(16).padStart(width, '0').slice(-width)
}

export function normalizeTraceId(raw: string): string {
  const cleaned = String(raw ?? '').toLowerCase().replace(/[^0-9a-f]/g, '')
  if (cleaned.length >= 32) return cleaned.slice(0, 32)
  return cleaned.padStart(32, '0')
}

export function spanIdFor(traceId: string, index: number): string {
  return `${normalizeTraceId(traceId).slice(0, 12)}${hex(index + 1, 4)}`
}

function anyValue(value: SpanAttributeValue): Record<string, unknown> {
  if (typeof value === 'boolean') return { boolValue: value }
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? { intValue: String(value) }
      : { doubleValue: value }
  }
  return { stringValue: String(value) }
}

function attributes(list: Record<string, SpanAttributeValue> | undefined): Array<Record<string, unknown>> {
  if (!list) return []
  return Object.entries(list)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => ({ key, value: anyValue(value) }))
}

function unixNanos(ms: number): string {
  return String(Math.max(0, Math.round(ms * 1_000_000)))
}

export function otlpTracesUrl(endpoint: string): string {
  const trimmed = String(endpoint ?? '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  if (/\/v1\/traces$/i.test(trimmed)) return trimmed
  return `${trimmed}/v1/traces`
}

export function buildOtlpPayload(input: OtlpPayloadInput): Record<string, unknown> {
  const traceId = normalizeTraceId(input.traceId)
  return {
    resourceSpans: [
      {
        resource: {
          attributes: attributes({
            'service.name': input.serviceName || 'smartide',
            'service.version': input.serviceVersion || '0.0.0'
          })
        },
        scopeSpans: [
          {
            scope: {
              name: input.scopeName || 'smartide.ide',
              ...(input.scopeVersion ? { version: input.scopeVersion } : {})
            },
            spans: input.spans.map((span, index) => {
              const start = Math.min(span.startTime, span.endTime)
              const end = Math.max(span.startTime, span.endTime)
              return {
                traceId,
                spanId: spanIdFor(traceId, index),
                name: span.name,
                kind: 1,
                startTimeUnixNano: unixNanos(start),
                endTimeUnixNano: unixNanos(end),
                attributes: attributes(span.attributes),
                status:
                  span.status === 'error'
                    ? { code: 2, message: span.statusMessage || 'error' }
                    : { code: 1 }
              }
            })
          }
        ]
      }
    ]
  }
}
