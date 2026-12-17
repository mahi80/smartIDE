import test from 'node:test'
import assert from 'node:assert/strict'
import { inflateRawSync } from 'node:zlib'
import { buildChatUsage, contextWindowFor, estimateTokensFromChars, formatTokenCount } from '../src/shared/usageCore.ts'
import { buildOtlpPayload, normalizeTraceId, otlpTracesUrl, spanIdFor } from '../src/shared/otelCore.ts'
import { crc32, createZip } from '../src/main/zip.ts'

test('buildChatUsage derives context percent and window from the model', () => {
  const usage = buildChatUsage({
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    inputTokens: 120_000,
    outputTokens: 3_500,
    estimated: false,
    at: 1_700_000_000_000
  })
  assert.equal(usage.contextTokens, 123_500)
  assert.equal(usage.contextWindow, 1_000_000)
  assert.equal(usage.percent, 12.4)
  assert.equal(usage.estimated, false)
  assert.equal(contextWindowFor('claude-sonnet-4-5'), 200_000)
  assert.equal(contextWindowFor('gpt-4o-mini'), 128_000)
})

test('token estimates and formatting stay readable', () => {
  assert.equal(estimateTokensFromChars(0), 0)
  assert.equal(estimateTokensFromChars(1), 1)
  assert.equal(estimateTokensFromChars(400), 100)
  assert.equal(formatTokenCount(950), '950')
  assert.equal(formatTokenCount(12_340), '12k')
  assert.equal(formatTokenCount(1_500_000), '1.5M')
})

test('OTLP payload carries resource, scope, spans, attributes and status', () => {
  const payload = buildOtlpPayload({
    serviceName: 'smartide',
    serviceVersion: '0.1.42',
    traceId: 'abc123',
    spans: [
      {
        name: 'smartide.chat.completion',
        startTime: 1000,
        endTime: 1500,
        attributes: {
          'chat.provider': 'gemini',
          'gen_ai.usage.input_tokens': 120,
          'chat.usage.estimated': true
        },
        status: 'ok'
      },
      {
        name: 'smartide.tool',
        startTime: 1500,
        endTime: 1400,
        status: 'error',
        statusMessage: 'boom'
      }
    ]
  }) as {
    resourceSpans: Array<{
      resource: { attributes: Array<{ key: string; value: Record<string, unknown> }> }
      scopeSpans: Array<{
        scope: { name: string }
        spans: Array<{
          traceId: string
          spanId: string
          name: string
          startTimeUnixNano: string
          endTimeUnixNano: string
          attributes: Array<{ key: string; value: Record<string, unknown> }>
          status: { code: number; message?: string }
        }>
      }>
    }>
  }
  const rs = payload.resourceSpans[0]
  assert.equal(rs.resource.attributes[0].key, 'service.name')
  assert.deepEqual(rs.resource.attributes[0].value, { stringValue: 'smartide' })
  const spans = rs.scopeSpans[0].spans
  assert.equal(spans[0].traceId, normalizeTraceId('abc123'))
  assert.equal(spans[0].traceId.length, 32)
  assert.equal(spans[0].spanId, spanIdFor('abc123', 0))
  assert.equal(spans[0].spanId.length, 16)
  assert.equal(spans[0].startTimeUnixNano, '1000000000')
  assert.equal(spans[0].endTimeUnixNano, '1500000000')
  assert.deepEqual(spans[0].attributes[1], {
    key: 'gen_ai.usage.input_tokens',
    value: { intValue: '120' }
  })
  assert.deepEqual(spans[0].attributes[2].value, { boolValue: true })
  assert.equal(spans[0].status.code, 1)
  assert.equal(spans[1].endTimeUnixNano, '1500000000')
  assert.deepEqual(spans[1].status, { code: 2, message: 'boom' })
})

test('OTLP endpoint URL appends /v1/traces once', () => {
  assert.equal(otlpTracesUrl('https://collector.example.com:4318'), 'https://collector.example.com:4318/v1/traces')
  assert.equal(
    otlpTracesUrl('https://collector.example.com/otlp/v1/traces/'),
    'https://collector.example.com/otlp/v1/traces'
  )
  assert.equal(otlpTracesUrl(''), '')
})

function readZipEntries(zip: Buffer): Array<{ name: string; method: number; data: Buffer }> {
  const out: Array<{ name: string; method: number; data: Buffer }> = []
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(eocd >= 0, 'missing EOCD')
  const count = zip.readUInt16LE(eocd + 10)
  let central = zip.readUInt32LE(eocd + 16)
  for (let i = 0; i < count; i += 1) {
    assert.equal(zip.readUInt32LE(central), 0x02014b50)
    const method = zip.readUInt16LE(central + 10)
    const crc = zip.readUInt32LE(central + 16)
    const compSize = zip.readUInt32LE(central + 20)
    const rawSize = zip.readUInt32LE(central + 24)
    const nameLen = zip.readUInt16LE(central + 28)
    const extraLen = zip.readUInt16LE(central + 30)
    const commentLen = zip.readUInt16LE(central + 32)
    const localOffset = zip.readUInt32LE(central + 42)
    const name = zip.subarray(central + 46, central + 46 + nameLen).toString('utf8')
    assert.equal(zip.readUInt32LE(localOffset), 0x04034b50)
    const localNameLen = zip.readUInt16LE(localOffset + 26)
    const localExtraLen = zip.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localNameLen + localExtraLen
    const payload = zip.subarray(start, start + compSize)
    const data = method === 8 ? inflateRawSync(payload) : Buffer.from(payload)
    assert.equal(data.length, rawSize)
    assert.equal(crc32(data), crc)
    out.push({ name, method, data })
    central += 46 + nameLen + extraLen + commentLen
  }
  return out
}

test('createZip writes readable entries and compresses repetitive data', () => {
  const zip = createZip(
    [
      { name: 'manifest.json', data: JSON.stringify({ ok: true }) },
      { name: 'logs/main.log', data: 'INFO line repeated\n'.repeat(400) }
    ],
    new Date('2026-12-17T10:00:00Z')
  )
  const entries = readZipEntries(zip)
  assert.deepEqual(entries.map((entry) => entry.name), ['manifest.json', 'logs/main.log'])
  assert.equal(entries[0].data.toString('utf8'), JSON.stringify({ ok: true }))
  assert.equal(entries[1].data.toString('utf8'), 'INFO line repeated\n'.repeat(400))
  assert.equal(entries[1].method, 8)
  assert.ok(zip.length < 2000)
})
