import type {
  MeetChatMessage,
  MeetInputEvent,
  MeetMouseButton,
  MeetSignalCandidate,
  MeetSignalDescription,
  MeetSignalPayload,
  MeetStateUpdate
} from './types'

export const MEET_HOST_ID = 'host'
export const MAX_MEET_CHAT_CHARS = 2000
export const MAX_MEET_HISTORY = 100
export const MAX_MEET_NAME_CHARS = 48
export const MAX_MEET_SDP_CHARS = 24_000
export const MAX_MEET_CANDIDATE_CHARS = 2_000
export const MAX_MEET_SOURCES = 24
export const MAX_MEET_PASTE_CHARS = 100_000
export const MAX_MEET_TEXT_CHARS = 8
export const MAX_MEET_KEY_CHARS = 32
export const MAX_MEET_WHEEL_DELTA = 2_400

// Keeps tabs and newlines so pasted code stays usable in the meeting chat.
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
const DESCRIPTION_TYPES = new Set(['offer', 'answer', 'pranswer', 'rollback'])
const MOUSE_BUTTONS = new Set<MeetMouseButton>(['left', 'right', 'middle'])
const NAMED_KEYS = new Set([
  'Enter',
  'Backspace',
  'Tab',
  'Escape',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowLeft',
  'ArrowUp',
  'ArrowRight',
  'ArrowDown',
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock'
])

export function cleanMeetName(raw: unknown, fallback = 'Guest'): string {
  const text =
    typeof raw === 'string'
      ? raw
          .replace(CONTROL_CHARS, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, MAX_MEET_NAME_CHARS)
      : ''
  return text || fallback
}

export function sanitizeMeetChat(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.replace(/\r\n/g, '\n').replace(CONTROL_CHARS, '').trim()
  if (!text) return null
  return text.slice(0, MAX_MEET_CHAT_CHARS)
}

export function sanitizeMeetState(raw: unknown): MeetStateUpdate {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const audio = source.audio === true
  const sharing = source.sharing === true
  const speaker = source.speaker === true
  return { audio, muted: audio && source.muted === true, sharing, speaker }
}

export function sanitizeMeetSignal(raw: unknown): MeetSignalPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>
  const result: MeetSignalPayload = {}

  if (source.description !== undefined && source.description !== null) {
    if (typeof source.description !== 'object' || Array.isArray(source.description)) return null
    const value = source.description as Record<string, unknown>
    const type = typeof value.type === 'string' ? value.type : ''
    if (!DESCRIPTION_TYPES.has(type)) return null
    const sdp = typeof value.sdp === 'string' ? value.sdp : ''
    if (type !== 'rollback' && (!sdp || sdp.length > MAX_MEET_SDP_CHARS)) return null
    result.description = (sdp ? { type, sdp } : { type }) as MeetSignalDescription
  }

  if (source.candidate !== undefined && source.candidate !== null) {
    if (typeof source.candidate !== 'object' || Array.isArray(source.candidate)) return null
    const value = source.candidate as Record<string, unknown>
    const candidate = typeof value.candidate === 'string' ? value.candidate : ''
    if (!candidate || candidate.length > MAX_MEET_CANDIDATE_CHARS) return null
    const payload: MeetSignalCandidate = { candidate }
    if (value.sdpMid !== undefined) {
      if (typeof value.sdpMid === 'string') payload.sdpMid = value.sdpMid.slice(0, 64)
      else if (value.sdpMid === null) payload.sdpMid = null
      else return null
    }
    if (value.sdpMLineIndex !== undefined) {
      if (
        typeof value.sdpMLineIndex === 'number' &&
        Number.isInteger(value.sdpMLineIndex) &&
        value.sdpMLineIndex >= 0 &&
        value.sdpMLineIndex <= 64
      ) {
        payload.sdpMLineIndex = value.sdpMLineIndex
      } else if (value.sdpMLineIndex === null) {
        payload.sdpMLineIndex = null
      } else {
        return null
      }
    }
    if (value.usernameFragment !== undefined) {
      if (typeof value.usernameFragment === 'string') {
        payload.usernameFragment = value.usernameFragment.slice(0, 256)
      } else if (value.usernameFragment === null) {
        payload.usernameFragment = null
      } else {
        return null
      }
    }
    result.candidate = payload
  }

  if (!result.description && !result.candidate) return null
  return result
}

export function sanitizeMeetKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const key = raw.slice(0, MAX_MEET_KEY_CHARS)
  if (!key) return null
  if (NAMED_KEYS.has(key)) return key
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return key
  const chars = [...key]
  if (chars.length !== 1) return null
  const code = key.charCodeAt(0)
  if (code < 0x20 || code === 0x7f) return null
  return key
}

function normalizedPoint(source: Record<string, unknown>): { x: number; y: number } | null {
  if (typeof source.x !== 'number' || typeof source.y !== 'number') return null
  if (!Number.isFinite(source.x) || !Number.isFinite(source.y)) return null
  return {
    x: Math.min(1, Math.max(0, source.x)),
    y: Math.min(1, Math.max(0, source.y))
  }
}

export function sanitizeMeetInput(raw: unknown): MeetInputEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>

  if (source.type === 'mouseMove') {
    const point = normalizedPoint(source)
    return point ? { type: 'mouseMove', ...point } : null
  }
  if (source.type === 'mouseButton') {
    const point = normalizedPoint(source)
    const button = source.button as MeetMouseButton
    if (!point || !MOUSE_BUTTONS.has(button) || typeof source.down !== 'boolean') return null
    return { type: 'mouseButton', button, down: source.down, ...point }
  }
  if (source.type === 'wheel') {
    const point = normalizedPoint(source)
    if (!point || typeof source.deltaY !== 'number' || !Number.isFinite(source.deltaY)) return null
    const deltaY = Math.max(-MAX_MEET_WHEEL_DELTA, Math.min(MAX_MEET_WHEEL_DELTA, source.deltaY))
    return { type: 'wheel', ...point, deltaY }
  }
  if (source.type === 'text') {
    if (typeof source.text !== 'string') return null
    const text = source.text.replace(CONTROL_CHARS, '').slice(0, MAX_MEET_TEXT_CHARS)
    return text ? { type: 'text', text } : null
  }
  if (source.type === 'key') {
    const key = sanitizeMeetKey(source.key)
    if (!key || typeof source.down !== 'boolean') return null
    return { type: 'key', key, down: source.down }
  }
  if (source.type === 'paste') {
    if (typeof source.text !== 'string') return null
    const text = source.text
      .replace(/\r\n/g, '\n')
      .replace(CONTROL_CHARS, '')
      .slice(0, MAX_MEET_PASTE_CHARS)
    return text ? { type: 'paste', text } : null
  }
  return null
}

export function appendMeetChat(
  history: MeetChatMessage[],
  message: MeetChatMessage,
  limit = MAX_MEET_HISTORY
): MeetChatMessage[] {
  const next = [...history, message]
  return next.length > limit ? next.slice(next.length - limit) : next
}

export function buildMeetMessage(input: {
  id: string
  from: string
  name: string
  text: string
  at?: number
}): MeetChatMessage | null {
  const text = sanitizeMeetChat(input.text)
  if (!text) return null
  return {
    id: input.id,
    from: input.from,
    name: cleanMeetName(input.name),
    text,
    at: typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now()
  }
}
