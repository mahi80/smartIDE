import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  FallbackError,
  OpenRouterStreamAccumulator,
  geminiHeaders,
  openCodeHeaders,
  openRouterCompletionResult,
  openRouterCompletionText,
  openRouterDataPayload,
  parseGeminiModels,
  parseOpenCodeModels,
  parseOpenRouterModels,
  readOpenRouterStream,
  toOpenRouterMessages,
  toOpenRouterTools
} from '../src/main/openRouterCore.ts'

function chunkedStream(chunks: string[]): { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } {
  const encoder = new TextEncoder()
  let index = 0
  return {
    getReader() {
      return {
        async read() {
          if (index >= chunks.length) return { done: true }
          const value = encoder.encode(chunks[index])
          index += 1
          return { done: false, value }
        }
      }
    }
  }
}

test('toOpenRouterTools maps Anthropic tool schemas to function tools', () => {
  const tools = toOpenRouterTools([
    {
      name: 'read_file',
      description: 'Read a file',
      input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    },
    { name: 'no_schema' }
  ])
  assert.deepEqual(tools[0], {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] }
    }
  })
  assert.equal(tools[1].function.name, 'no_schema')
  assert.equal(tools[1].function.description, '')
  assert.deepEqual(tools[1].function.parameters, { type: 'object', properties: {} })
})

test('toOpenRouterMessages converts text, tool_use and tool_result turns', () => {
  const messages = toOpenRouterMessages('system rules', [
    { role: 'user', content: 'find the bug' },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Looking now.' },
        { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } },
        { type: 'tool_use', id: 'toolu_2', name: 'list_files', input: { dir: '.' } }
      ]
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: 'file body' },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: 'a.ts' }], is_error: true }
      ]
    },
    { role: 'user', content: 'now explain it' },
    { role: 'assistant', content: [{ type: 'text', text: 'It does things.' }] }
  ])
  assert.deepEqual(messages, [
    { role: 'system', content: 'system rules' },
    { role: 'user', content: 'find the bug' },
    {
      role: 'assistant',
      content: 'Looking now.',
      tool_calls: [
        { id: 'toolu_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } },
        { id: 'toolu_2', type: 'function', function: { name: 'list_files', arguments: '{"dir":"."}' } }
      ]
    },
    { role: 'tool', tool_call_id: 'toolu_1', content: 'file body' },
    { role: 'tool', tool_call_id: 'toolu_2', content: 'a.ts' },
    { role: 'user', content: 'now explain it' },
    { role: 'assistant', content: 'It does things.' }
  ])
})

test('toOpenRouterMessages leaves content null for tool-only assistant turns and keeps images', () => {
  const messages = toOpenRouterMessages('sys', [
    {
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'call_a', name: 'noop', input: {} }]
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'call_a', content: [{ type: 'image' }, { type: 'text', text: 'ok' }] },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
        { type: 'text', text: 'what is this?' }
      ]
    }
  ])
  assert.deepEqual(messages[1], {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'noop', arguments: '{}' } }]
  })
  assert.deepEqual(messages[2], { role: 'tool', tool_call_id: 'call_a', content: '[image omitted]\nok' })
  assert.deepEqual(messages[3], {
    role: 'user',
    content: [
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      { type: 'text', text: 'what is this?' }
    ]
  })
})

test('OpenRouterStreamAccumulator stitches text and streamed tool call arguments', () => {
  const accumulator = new OpenRouterStreamAccumulator()
  const deltas: string[] = []
  const chunks = [
    { choices: [{ delta: { content: 'Let me ' } }] },
    { choices: [{ delta: { content: 'check.' } }] },
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"pa' } }
            ]
          }
        }
      ]
    },
    {
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 1, id: 'call_2', type: 'function', function: { name: 'list_files', arguments: '{}' } },
              { index: 0, function: { arguments: 'th":"a.ts"}' } }
            ]
          },
          finish_reason: 'tool_calls'
        }
      ]
    }
  ]
  for (const chunk of chunks) {
    const delta = accumulator.push(chunk)
    if (delta) deltas.push(delta)
  }
  assert.deepEqual(deltas, ['Let me ', 'check.'])
  assert.equal(accumulator.textContent, 'Let me check.')
  assert.equal(accumulator.finishReason, 'tool_calls')
  assert.deepEqual(accumulator.contentBlocks(), [
    { type: 'text', text: 'Let me check.' },
    { type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'a.ts' } },
    { type: 'tool_use', id: 'call_2', name: 'list_files', input: {} }
  ])
})

test('OpenRouterStreamAccumulator rejects error chunks and bad tool arguments', () => {
  assert.throws(() => new OpenRouterStreamAccumulator().push({ error: { message: 'bad key' } }), /bad key/)
  assert.throws(
    () => new OpenRouterStreamAccumulator().push({ choices: [{ error: { message: 'model down' } }] }),
    /model down/
  )

  const badJson = new OpenRouterStreamAccumulator()
  badJson.push({
    choices: [
      { delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'run', arguments: '{"cmd":' } }] } }
    ]
  })
  assert.throws(() => badJson.contentBlocks(), /invalid JSON arguments for run/)

  const noName = new OpenRouterStreamAccumulator()
  noName.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { arguments: '{}' } }] } }] })
  assert.throws(() => noName.contentBlocks(), /without a name/)
})

test('openRouterDataPayload extracts SSE data lines and ignores the rest', () => {
  assert.equal(openRouterDataPayload('data: {"a":1}'), '{"a":1}')
  assert.equal(openRouterDataPayload('data: [DONE]'), null)
  assert.equal(openRouterDataPayload('data:  '), null)
  assert.equal(openRouterDataPayload(': keep-alive'), null)
  assert.equal(openRouterDataPayload('event: message'), null)
})

test('readOpenRouterStream handles lines split across chunks and skips malformed JSON', async () => {
  const toolChunk = JSON.stringify({
    choices: [
      {
        delta: {
          tool_calls: [
            { index: 0, id: 'call_9', function: { name: 'edit_file', arguments: '{"path":"b.ts"}' } }
          ]
        },
        finish_reason: 'tool_calls'
      }
    ]
  })
  const stream = chunkedStream([
    'data: {"choices":[{"delta":{"content":"Hel',
    'lo"}}]}\n\ndata: not-json\n',
    `data: ${toolChunk}\r\n\r\ndata: [DONE]\n\n`
  ])
  const deltas: string[] = []
  const accumulator = await readOpenRouterStream(stream, (delta) => deltas.push(delta))
  assert.deepEqual(deltas, ['Hello'])
  assert.equal(accumulator.finishReason, 'tool_calls')
  assert.deepEqual(accumulator.contentBlocks(), [
    { type: 'text', text: 'Hello' },
    { type: 'tool_use', id: 'call_9', name: 'edit_file', input: { path: 'b.ts' } }
  ])
})

test('readOpenRouterStream flushes a final line without a trailing newline', async () => {
  const stream = chunkedStream(['data: {"choices":[{"delta":{"content":"tail"}}]}'])
  const accumulator = await readOpenRouterStream(stream)
  assert.equal(accumulator.textContent, 'tail')
})

test('openRouterCompletionText reads string and part-array content and maps failures', () => {
  assert.equal(
    openRouterCompletionText({ choices: [{ message: { content: '{"steps":[]}' } }] }),
    '{"steps":[]}'
  )
  assert.equal(
    openRouterCompletionText({
      choices: [{ message: { content: [{ type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }] } }]
    }),
    '{"a":1}'
  )
  assert.throws(() => openRouterCompletionText({ error: { message: 'quota exceeded' } }), /quota exceeded/)
  assert.throws(
    () => openRouterCompletionText({ choices: [{ error: { message: 'provider down' } }] }),
    /provider down/
  )
  assert.throws(() => openRouterCompletionText({ choices: [{ message: { content: '' } }] }), /empty plan/)
  assert.throws(
    () => openRouterCompletionText({ choices: [{ message: { content: null }, finish_reason: 'length' }] }),
    /output limit/
  )
})

test('openRouterCompletionResult flags truncated output when finish_reason is length', () => {
  assert.deepEqual(
    openRouterCompletionResult({ choices: [{ message: { content: null }, finish_reason: 'length' }] }),
    { text: '', truncated: true }
  )
  assert.deepEqual(
    openRouterCompletionResult({
      choices: [{ message: { content: '{"steps":[{"id":"a"' }, finish_reason: 'length' }]
    }),
    { text: '{"steps":[{"id":"a"', truncated: true }
  )
  assert.deepEqual(
    openRouterCompletionResult({
      choices: [{ message: { content: '{"steps":[]}' }, finish_reason: 'stop' }]
    }),
    { text: '{"steps":[]}', truncated: false }
  )
})

test('FallbackError carries both underlying errors', () => {
  const direct = new Error('claude down')
  const fallback = new Error('openrouter down')
  const error = new FallbackError(direct, fallback)
  assert.equal(error.direct, direct)
  assert.equal(error.fallback, fallback)
  assert.match(error.message, /both failed/)
})

test('OpenCode model list marks free models first and skips non-chat entries', () => {
  const models = parseOpenCodeModels({
    data: [
      { id: 'paid-model', name: 'Paid Model', type: 'chat', cost: { text: { input: { price: 1 }, output: { price: 2 } } } },
      { id: 'zeta-free', name: 'Zeta', type: 'chat' },
      { id: 'price-zero', name: 'Zero', type: 'chat', cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
      { id: 'embed-1', name: 'Embed', type: 'embedding' },
      { id: 'alpha-paid', name: 'Alpha', type: 'chat' }
    ]
  })
  assert.deepEqual(models, [
    { id: 'price-zero', displayName: 'Zero · Free' },
    { id: 'zeta-free', displayName: 'Zeta · Free' },
    { id: 'alpha-paid', displayName: 'Alpha' },
    { id: 'paid-model', displayName: 'Paid Model' }
  ])
  assert.deepEqual(parseOpenCodeModels(null), [])
})

test('OpenRouter model list keeps text-output chat models with names and drops the rest', () => {
  const models = parseOpenRouterModels({
    data: [
      { id: 'openrouter/auto', name: 'Auto Router', architecture: { modality: 'text->text', output_modalities: ['text'] } },
      { id: 'anthropic/claude-haiku-5.5', name: 'Anthropic: Claude Haiku 5.5', architecture: { modality: 'text+image->text' } },
      { id: 'openai/gpt-6.2-sol', architecture: { output_modalities: ['text'] } },
      { id: 'openai/text-embedding-4', name: 'Embedding', architecture: { output_modalities: ['embeddings'] } },
      { id: 'vendor/image-only', name: 'Image', architecture: { modality: 'text->image' } },
      { id: 'openrouter/auto', name: 'Duplicate' },
      { id: '', name: 'No id' }
    ]
  })
  assert.deepEqual(models, [
    { id: 'anthropic/claude-haiku-5.5', displayName: 'Anthropic: Claude Haiku 5.5' },
    { id: 'openai/gpt-6.2-sol', displayName: 'openai/gpt-6.2-sol' },
    { id: 'openrouter/auto', displayName: 'Auto Router' }
  ])
  assert.deepEqual(parseOpenRouterModels(null), [])
})

test('OpenCode headers carry the bearer key without OpenRouter headers', () => {
  const headers = openCodeHeaders('key-123')
  assert.equal(headers.Authorization, 'Bearer key-123')
  assert.equal(headers['HTTP-Referer'], undefined)
})

test('Gemini model list strips prefix, filters non-chat entries and marks free flash tiers', () => {
  const models = parseGeminiModels({
    data: [
      { name: 'models/gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-preview', supportedGenerationMethods: ['generateContent', 'countTokens'] },
      { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-2.5-flash', displayName: 'Duplicate' }
    ]
  })
  assert.deepEqual(models, [
    { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash · Free tier' },
    { id: 'gemini-2.5-flash-preview', displayName: 'Gemini 2.5 Flash Preview · Free tier' },
    { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' }
  ])
  assert.deepEqual(parseGeminiModels(null), [])
})

test('Gemini headers use bearer auth and keep OpenRouter attribution headers out', () => {
  const headers = geminiHeaders('gem-key')
  assert.equal(headers.Authorization, 'Bearer gem-key')
  assert.equal(headers['Content-Type'], 'application/json')
  assert.equal(headers['HTTP-Referer'], undefined)
})

test('OpenRouter stream accumulator records usage tokens', () => {
  const acc = new OpenRouterStreamAccumulator()
  assert.equal(acc.push({ choices: [{ delta: { content: 'Hi' } }] }), 'Hi')
  assert.equal(acc.inputTokens, null)
  assert.equal(acc.push({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } }), '')
  assert.equal(acc.inputTokens, 12)
  assert.equal(acc.outputTokens, 3)
})
