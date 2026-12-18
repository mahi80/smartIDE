import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  appendMeetChat,
  buildMeetMessage,
  cleanMeetName,
  MAX_MEET_CHAT_CHARS,
  MAX_MEET_HISTORY,
  MAX_MEET_KEY_CHARS,
  MAX_MEET_PASTE_CHARS,
  MAX_MEET_SDP_CHARS,
  sanitizeMeetChat,
  sanitizeMeetInput,
  sanitizeMeetKey,
  sanitizeMeetSignal,
  sanitizeMeetState
} from '../src/shared/meetingCore.ts'

test('cleanMeetName collapses spaces and falls back', () => {
  assert.equal(cleanMeetName('  Ada   Lovelace  '), 'Ada Lovelace')
  assert.equal(cleanMeetName('Ada\u0000\u0007'), 'Ada')
  assert.equal(cleanMeetName('   '), 'Guest')
  assert.equal(cleanMeetName(null, 'Host'), 'Host')
  assert.equal(cleanMeetName('x'.repeat(80)).length, 48)
})

test('sanitizeMeetChat keeps code formatting and drops control characters', () => {
  assert.equal(sanitizeMeetChat('Hello\r\n\tworld'), 'Hello\n\tworld')
  assert.equal(sanitizeMeetChat('  \n  code();  \n'), 'code();')
  assert.equal(sanitizeMeetChat('a\u0000b\u0007c\u007fd'), 'abcd')
  assert.equal(sanitizeMeetChat('   '), null)
  assert.equal(sanitizeMeetChat(42), null)
  assert.equal(sanitizeMeetChat('x'.repeat(MAX_MEET_CHAT_CHARS + 50))?.length, MAX_MEET_CHAT_CHARS)
})

test('sanitizeMeetState only trusts boolean flags', () => {
  assert.deepEqual(sanitizeMeetState({ audio: true, muted: true, sharing: true, speaker: true }), {
    audio: true,
    muted: true,
    sharing: true,
    speaker: true
  })
  assert.deepEqual(sanitizeMeetState({ audio: false, muted: true, sharing: 'yes' }), {
    audio: false,
    muted: false,
    sharing: false,
    speaker: false
  })
  assert.deepEqual(sanitizeMeetState({ audio: true, muted: false, speaker: 'yes' }), {
    audio: true,
    muted: false,
    sharing: false,
    speaker: false
  })
  assert.deepEqual(sanitizeMeetState(null), {
    audio: false,
    muted: false,
    sharing: false,
    speaker: false
  })
})

test('sanitizeMeetSignal validates descriptions and candidates', () => {
  assert.deepEqual(sanitizeMeetSignal({ description: { type: 'offer', sdp: 'v=0' } }), {
    description: { type: 'offer', sdp: 'v=0' }
  })
  assert.deepEqual(sanitizeMeetSignal({ description: { type: 'rollback' } }), {
    description: { type: 'rollback' }
  })
  assert.equal(sanitizeMeetSignal({ description: { type: 'offer', sdp: '' } }), null)
  assert.equal(
    sanitizeMeetSignal({ description: { type: 'offer', sdp: 'x'.repeat(MAX_MEET_SDP_CHARS + 1) } }),
    null
  )
  assert.equal(sanitizeMeetSignal({ description: { type: 'banana', sdp: 'v=0' } }), null)
  assert.deepEqual(
    sanitizeMeetSignal({
      candidate: {
        candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host',
        sdpMid: null,
        sdpMLineIndex: null,
        usernameFragment: null
      }
    }),
    {
      candidate: {
        candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host',
        sdpMid: null,
        sdpMLineIndex: null,
        usernameFragment: null
      }
    }
  )
  assert.equal(sanitizeMeetSignal({ candidate: { candidate: '' } }), null)
  assert.equal(sanitizeMeetSignal({ candidate: { candidate: 'x', sdpMLineIndex: -1 } }), null)
  assert.equal(sanitizeMeetSignal({}), null)
  assert.equal(sanitizeMeetSignal('nope'), null)
})

test('sanitizeMeetKey accepts named keys, function keys and single printable characters', () => {
  assert.equal(sanitizeMeetKey('Enter'), 'Enter')
  assert.equal(sanitizeMeetKey('ArrowLeft'), 'ArrowLeft')
  assert.equal(sanitizeMeetKey('F12'), 'F12')
  assert.equal(sanitizeMeetKey('F24'), 'F24')
  assert.equal(sanitizeMeetKey('a'), 'a')
  assert.equal(sanitizeMeetKey(' '), ' ')
  assert.equal(sanitizeMeetKey('F25'), null)
  assert.equal(sanitizeMeetKey('EnterEnter'), null)
  assert.equal(sanitizeMeetKey('\n'), null)
  assert.equal(sanitizeMeetKey(''), null)
  assert.equal(sanitizeMeetKey(42), null)
  assert.equal(sanitizeMeetKey(`F1${'x'.repeat(MAX_MEET_KEY_CHARS)}`), null)
})

test('sanitizeMeetInput validates and clamps remote-control input events', () => {
  assert.deepEqual(sanitizeMeetInput({ type: 'mouseMove', x: 0.25, y: 1.7 }), {
    type: 'mouseMove',
    x: 0.25,
    y: 1
  })
  assert.deepEqual(sanitizeMeetInput({ type: 'mouseMove', x: -1, y: Number.NaN }), null)
  assert.deepEqual(
    sanitizeMeetInput({ type: 'mouseButton', button: 'left', down: true, x: 0.5, y: 0.5 }),
    { type: 'mouseButton', button: 'left', down: true, x: 0.5, y: 0.5 }
  )
  assert.equal(sanitizeMeetInput({ type: 'mouseButton', button: 'side', down: true, x: 0, y: 0 }), null)
  assert.equal(sanitizeMeetInput({ type: 'mouseButton', button: 'left', down: 'yes', x: 0, y: 0 }), null)
  assert.deepEqual(sanitizeMeetInput({ type: 'wheel', x: 0.2, y: 0.3, deltaY: 99999 }), {
    type: 'wheel',
    x: 0.2,
    y: 0.3,
    deltaY: 2400
  })
  assert.equal(sanitizeMeetInput({ type: 'wheel', x: 0, y: 0, deltaY: 'down' }), null)
  assert.deepEqual(sanitizeMeetInput({ type: 'text', text: 'a' }), { type: 'text', text: 'a' })
  assert.deepEqual(sanitizeMeetInput({ type: 'text', text: 'a\u0000b' }), { type: 'text', text: 'ab' })
  assert.equal(sanitizeMeetInput({ type: 'text', text: '\u0007' }), null)
  assert.deepEqual(sanitizeMeetInput({ type: 'key', key: 'Backspace', down: false }), {
    type: 'key',
    key: 'Backspace',
    down: false
  })
  assert.equal(sanitizeMeetInput({ type: 'key', key: 'NotAKey', down: true }), null)
  assert.equal(sanitizeMeetInput({ type: 'key', key: 'a', down: 1 }), null)
  const pasted = sanitizeMeetInput({ type: 'paste', text: 'const x = 1\r\n\tprint(x)\u0000' })
  assert.deepEqual(pasted, { type: 'paste', text: 'const x = 1\n\tprint(x)' })
  const longPaste = sanitizeMeetInput({ type: 'paste', text: 'y'.repeat(MAX_MEET_PASTE_CHARS + 20) })
  assert.ok(longPaste && longPaste.type === 'paste' && longPaste.text.length === MAX_MEET_PASTE_CHARS)
  assert.equal(sanitizeMeetInput({ type: 'paste', text: '' }), null)
  assert.equal(sanitizeMeetInput({ type: 'nope' }), null)
  assert.equal(sanitizeMeetInput(null), null)
  assert.equal(sanitizeMeetInput('mouseMove'), null)
})

test('appendMeetChat keeps the newest messages up to the limit', () => {
  const base = { from: 'a', name: 'Ada', text: 'hi', at: 1 }
  let history = [] as ReturnType<typeof appendMeetChat>
  for (let i = 0; i < MAX_MEET_HISTORY + 5; i += 1) {
    history = appendMeetChat(history, { ...base, id: String(i) })
  }
  assert.equal(history.length, MAX_MEET_HISTORY)
  assert.equal(history[0].id, '5')
  assert.equal(history[history.length - 1].id, String(MAX_MEET_HISTORY + 4))
})

test('buildMeetMessage sanitizes text and name', () => {
  assert.equal(buildMeetMessage({ id: '1', from: 'a', name: 'Ada', text: '  \n ' }), null)
  assert.deepEqual(buildMeetMessage({ id: '1', from: 'a', name: ' Ada ', text: '\tconst x = 1', at: 5 }), {
    id: '1',
    from: 'a',
    name: 'Ada',
    text: 'const x = 1',
    at: 5
  })
  const now = buildMeetMessage({ id: '2', from: 'host', name: 'Host', text: 'hello' })
  assert.ok(now && typeof now.at === 'number' && now.at > 0)
})
