import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeModelOption, parseModelSpec } from '../src/shared/modelSpec.ts'

test('parseModelSpec splits known provider prefixes', () => {
  assert.deepEqual(parseModelSpec('anthropic:claude-sonnet-4-5'), { provider: 'anthropic', model: 'claude-sonnet-4-5' })
  assert.deepEqual(parseModelSpec('gemini/gemini-2.5-flash'), { provider: 'gemini', model: 'gemini-2.5-flash' })
  assert.deepEqual(parseModelSpec('  opencode : qwen3-coder  '), { provider: 'opencode', model: 'qwen3-coder' })
  assert.deepEqual(parseModelSpec('openai:gpt-5'), { provider: 'openai', model: 'gpt-5' })
  assert.deepEqual(parseModelSpec('copilot/gpt-4.1'), { provider: 'copilot', model: 'gpt-4.1' })
  assert.deepEqual(parseModelSpec('bedrock:anthropic.claude-sonnet-4-5'), {
    provider: 'bedrock',
    model: 'anthropic.claude-sonnet-4-5'
  })
  assert.deepEqual(parseModelSpec('vertex:google/gemini-2.5-pro'), { provider: 'vertex', model: 'google/gemini-2.5-pro' })
})

test('parseModelSpec keeps unknown prefixes as part of the model name', () => {
  assert.deepEqual(parseModelSpec('claude-test-small'), { provider: null, model: 'claude-test-small' })
  assert.deepEqual(parseModelSpec('groq:llama-3.3-70b'), { provider: null, model: 'groq:llama-3.3-70b' })
  assert.deepEqual(parseModelSpec(''), { provider: null, model: null })
  assert.deepEqual(parseModelSpec(null), { provider: null, model: null })
  assert.deepEqual(parseModelSpec(undefined), { provider: null, model: null })
  assert.deepEqual(parseModelSpec('anthropic:'), { provider: null, model: 'anthropic:' })
})

test('parseModelSpec caps very long model names', () => {
  const result = parseModelSpec('x'.repeat(300))
  assert.equal(result.provider, null)
  assert.equal(result.model?.length, 120)
})

test('normalizeModelOption accepts only override providers', () => {
  assert.deepEqual(normalizeModelOption('anthropic', '  claude-test-small '), {
    provider: 'anthropic',
    model: 'claude-test-small'
  })
  assert.deepEqual(normalizeModelOption('openai', 'gpt-5'), { provider: 'openai', model: 'gpt-5' })
  assert.deepEqual(normalizeModelOption('copilot', ' gpt-4.1 '), { provider: 'copilot', model: 'gpt-4.1' })
  assert.deepEqual(normalizeModelOption('bedrock', 'amazon.nova-pro-v1:0'), {
    provider: 'bedrock',
    model: 'amazon.nova-pro-v1:0'
  })
  assert.deepEqual(normalizeModelOption('vertex', 'google/gemini-2.5-flash'), {
    provider: 'vertex',
    model: 'google/gemini-2.5-flash'
  })
  assert.deepEqual(normalizeModelOption('groq', 'llama-3.3-70b'), { provider: null, model: 'llama-3.3-70b' })
  assert.deepEqual(normalizeModelOption('gemini', '   '), { provider: 'gemini', model: null })
  assert.deepEqual(normalizeModelOption(undefined, undefined), { provider: null, model: null })
  assert.deepEqual(normalizeModelOption(42, { model: 'x' }), { provider: null, model: null })
})
