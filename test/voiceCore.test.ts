import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chunkForSpeech, plainTextForSpeech } from '../src/shared/voiceCore.ts'

test('plainTextForSpeech strips markdown syntax but keeps the words', () => {
  const text = plainTextForSpeech(
    '# Title\n\nUse **bold** and `inline` code.\n\n- first item\n- second item\n\n> quoted line\n\n```ts\nconst x = 1\n```\n\nSee [docs](https://example.com) and ![diagram](img.png).'
  )
  assert.equal(
    text,
    'Title Use bold and inline code. first item second item quoted line Code block omitted. See docs and diagram.'
  )
  assert.equal(plainTextForSpeech(''), '')
  assert.equal(plainTextForSpeech('1. one\n2. two'), 'one two')
})

test('chunkForSpeech groups sentences up to the limit', () => {
  const chunks = chunkForSpeech('First sentence. Second sentence! Third sentence?', 35)
  assert.deepEqual(chunks, ['First sentence. Second sentence!', 'Third sentence?'])
})

test('chunkForSpeech returns nothing for blank input and clamps tiny limits', () => {
  assert.deepEqual(chunkForSpeech('   '), [])
  assert.deepEqual(chunkForSpeech(''), [])
  const long = 'a'.repeat(120) + '.'
  const chunks = chunkForSpeech(long, 10)
  assert.ok(chunks.length >= 1)
  for (const chunk of chunks) assert.ok(chunk.length <= 120)
  assert.ok(chunks.every((chunk) => chunk.length <= 40))
})

test('chunkForSpeech keeps short replies in one chunk', () => {
  assert.deepEqual(chunkForSpeech('Voice reply is ready.'), ['Voice reply is ready.'])
})
