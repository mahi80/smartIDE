import { app, net } from 'electron'
import { randomBytes } from 'node:crypto'
import type { ChatUsageInfo } from '../shared/types'
import { buildOtlpPayload, otlpTracesUrl, type TelemetrySpan } from '../shared/otelCore'
import { resolveOtelEndpoint } from './settings'
import { logLine } from './log'

const MAX_SPANS = 400
let spans: TelemetrySpan[] = []
let flushing = false

export function recordSpan(span: TelemetrySpan): void {
  spans.push(span)
  if (spans.length > MAX_SPANS) spans = spans.slice(-MAX_SPANS)
}

export function recordChatUsage(usage: ChatUsageInfo, startedAt = usage.at): void {
  recordSpan({
    name: 'smartide.chat.completion',
    startTime: startedAt,
    endTime: usage.at,
    attributes: {
      'chat.provider': usage.provider,
      'chat.model': usage.model,
      'gen_ai.usage.input_tokens': usage.inputTokens,
      'gen_ai.usage.output_tokens': usage.outputTokens,
      'chat.usage.estimated': usage.estimated,
      'chat.context.percent': usage.percent
    },
    status: 'ok'
  })
  void flushTelemetry()
}

export function pendingSpanCount(): number {
  return spans.length
}

export async function flushTelemetry(): Promise<boolean> {
  const endpoint = resolveOtelEndpoint()
  if (!endpoint || !spans.length || flushing) return false
  const url = otlpTracesUrl(endpoint)
  if (!url) return false
  flushing = true
  const batch = spans.slice()
  try {
    const payload = buildOtlpPayload({
      serviceName: 'smartide',
      serviceVersion: app.getVersion(),
      traceId: randomBytes(16).toString('hex'),
      scopeName: 'smartide.ide',
      spans: batch
    })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8000)
    let status = 0
    try {
      const response = await net.fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal
      })
      status = response.status
    } finally {
      clearTimeout(timer)
    }
    if (status < 200 || status >= 300) {
      logLine('otel', `OTLP export failed with HTTP ${status}`)
      return false
    }
    spans = spans.filter((span) => !batch.includes(span))
    logLine('otel', `exported ${batch.length} span(s) to the configured OTLP endpoint`)
    return true
  } catch (error) {
    logLine('otel', `OTLP export failed: ${error instanceof Error ? error.message : String(error)}`)
    return false
  } finally {
    flushing = false
  }
}
