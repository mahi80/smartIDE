import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  entriesToHistory,
  parseBtwCommand,
  sanitizeConversationEntries,
  titleFromEntries
} from '../src/shared/conversationCore.ts'

test('titleFromEntries uses the first user message and falls back for empty chats', () => {
  assert.equal(titleFromEntries([]), 'New conversation')
  assert.equal(
    titleFromEntries([
      { kind: 'note', text: 'welcome' },
      { kind: 'user', text: '  Explain   the pairing token sweep in detail please, including expiry rules and tests  ' }
    ]),
    'Explain the pairing token sweep in detail please, including e…'
  )
})

test('sanitizeConversationEntries drops bad entries, streaming flags and inline image payloads', () => {
  const cleaned = sanitizeConversationEntries([
    { kind: 'user', id: 1, text: 'hi', attachments: [{ name: 'a.png', mediaType: 'image/png', data: 'AAAA', path: '.smartide/attachments/a.png', size: 3 }] },
    { kind: 'assistant', id: 2, text: 'partial', streaming: true },
    { kind: 'assistant', id: 3, text: '' },
    { kind: 'tool', id: 't1', label: 'read_file', status: 'done', detail: 'a.ts' },
    { kind: 'approval', id: 'c1', command: 'npm test', cwd: '/repo' },
    { kind: 'bogus', id: 9, text: 'nope' },
    { kind: 'note', id: 4, text: 'hello note' }
  ])
  assert.equal(cleaned.length, 5)
  assert.deepEqual(cleaned[0].attachments, [
    { name: 'a.png', mediaType: 'image/png', path: '.smartide/attachments/a.png', size: 3 }
  ])
  assert.equal('streaming' in cleaned[1], false)
  assert.deepEqual(cleaned[2], { kind: 'tool', id: 't1', label: 'read_file', status: 'done', detail: 'a.ts' })
  assert.deepEqual(cleaned[3], { kind: 'approval', id: 'c1', command: 'npm test', cwd: '/repo' })
})

test('entriesToHistory keeps merged user/assistant turns and skips errors, notes and /btw', () => {
  const history = entriesToHistory([
    { kind: 'note', text: 'note' },
    { kind: 'assistant', text: 'orphan' },
    { kind: 'user', text: 'first' },
    { kind: 'tool', text: '' },
    { kind: 'user', text: 'second' },
    { kind: 'assistant', text: 'answer' },
    { kind: 'assistant', text: 'failed', error: true },
    { kind: 'user', text: '/btw quick side question' }
  ])
  assert.deepEqual(history, [
    { role: 'user', content: 'first\n\nsecond' },
    { role: 'assistant', content: 'answer' }
  ])
})

test('entriesToHistory trims to the limit and starts with a user turn', () => {
  const entries = Array.from({ length: 20 }, (_, index) => ({
    kind: index % 2 === 0 ? 'user' : 'assistant',
    text: `m${index}`
  }))
  const history = entriesToHistory(entries, 4)
  assert.equal(history.length, 4)
  assert.equal(history[0].role, 'user')
  assert.deepEqual(history.map((item) => item.content), ['m16', 'm17', 'm18', 'm19'])
})

test('parseBtwCommand recognises side questions only', () => {
  assert.equal(parseBtwCommand('/btw why is this failing?'), 'why is this failing?')
  assert.equal(parseBtwCommand('  /BTW   spaced  '), 'spaced')
  assert.equal(parseBtwCommand('/btw'), null)
  assert.equal(parseBtwCommand('what is /btw'), null)
})
