export type ConversationEntryKind = 'user' | 'assistant' | 'tool' | 'approval' | 'note'

export interface StoredConversationEntry {
  kind: ConversationEntryKind
  id: number | string
  text?: string
  error?: boolean
  attachments?: Array<{
    name: string
    mediaType: string
    path?: string
    size?: number
  }>
  [key: string]: unknown
}

export interface ConversationHistoryMessage {
  role: 'user' | 'assistant'
  content: string
}

export const MAX_HISTORY_RESTORE = 12
const ENTRY_KINDS = new Set<ConversationEntryKind>(['user', 'assistant', 'tool', 'approval', 'note'])

export function titleFromEntries(entries: ReadonlyArray<{ kind: string; text?: string }>): string {
  for (const entry of entries) {
    if (entry.kind !== 'user') continue
    const text = (entry.text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    return text.length > 64 ? `${text.slice(0, 61).trimEnd()}…` : text
  }
  return 'New conversation'
}

function scrubAttachments(raw: unknown): StoredConversationEntry['attachments'] {
  if (!Array.isArray(raw)) return undefined
  const out: NonNullable<StoredConversationEntry['attachments']> = []
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (typeof record.name !== 'string' || !record.name.trim()) continue
    const mediaType =
      typeof record.mediaType === 'string' && record.mediaType.trim()
        ? record.mediaType.trim()
        : 'application/octet-stream'
    const path = typeof record.path === 'string' && record.path.trim() ? record.path.trim() : undefined
    const size =
      typeof record.size === 'number' && Number.isFinite(record.size) ? Math.max(0, Math.round(record.size)) : undefined
    out.push({ name: record.name.trim().slice(0, 160), mediaType, path, size })
  }
  return out.length ? out : undefined
}

export function sanitizeConversationEntries(raw: unknown): StoredConversationEntry[] {
  if (!Array.isArray(raw)) return []
  const out: StoredConversationEntry[] = []
  let index = 0
  for (const item of raw) {
    index += 1
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const kind = record.kind as ConversationEntryKind
    if (!ENTRY_KINDS.has(kind)) continue
    const id =
      typeof record.id === 'number' || (typeof record.id === 'string' && record.id.trim())
        ? (record.id as number | string)
        : `entry-${index}`
    if (kind === 'user') {
      const text = typeof record.text === 'string' ? record.text : ''
      const attachments = scrubAttachments(record.attachments)
      if (!text.trim() && !attachments) continue
      out.push({ kind, id, text, ...(attachments ? { attachments } : {}) })
      continue
    }
    if (kind === 'assistant') {
      const text = typeof record.text === 'string' ? record.text : ''
      if (!text.trim()) continue
      out.push({ kind, id, text, ...(record.error === true ? { error: true } : {}) })
      continue
    }
    if (kind === 'tool') {
      const label = typeof record.label === 'string' ? record.label : ''
      if (!label) continue
      out.push({
        kind,
        id,
        label: label.slice(0, 200),
        status: typeof record.status === 'string' ? record.status : 'done',
        ...(typeof record.detail === 'string' ? { detail: record.detail.slice(0, 400) } : {})
      })
      continue
    }
    if (kind === 'approval') {
      if (typeof record.command !== 'string') continue
      const decision =
        record.decision === 'allowed' || record.decision === 'denied' ? record.decision : undefined
      out.push({
        kind,
        id,
        command: record.command.slice(0, 2000),
        cwd: typeof record.cwd === 'string' ? record.cwd.slice(0, 400) : '',
        ...(decision ? { decision } : {})
      })
      continue
    }
    if (typeof record.text === 'string' && record.text.trim()) {
      out.push({ kind: 'note', id, text: record.text.slice(0, 4000) })
    }
  }
  return out
}

export function entriesToHistory(
  entries: ReadonlyArray<{ kind: string; text?: string; error?: boolean }>,
  limit = MAX_HISTORY_RESTORE
): ConversationHistoryMessage[] {
  const messages: ConversationHistoryMessage[] = []
  for (const entry of entries) {
    if (entry.kind !== 'user' && entry.kind !== 'assistant') continue
    if (entry.kind === 'assistant' && entry.error) continue
    const text = (entry.text ?? '').trim()
    if (!text) continue
    if (entry.kind === 'user' && text.startsWith('/btw')) continue
    const role = entry.kind === 'user' ? 'user' : 'assistant'
    const last = messages[messages.length - 1]
    if (last && last.role === role) {
      last.content = `${last.content}\n\n${text}`
    } else {
      messages.push({ role, content: text })
    }
  }
  let trimmed = messages.length > limit ? messages.slice(-limit) : messages
  while (trimmed.length && trimmed[0].role !== 'user') trimmed = trimmed.slice(1)
  return trimmed
}

export function parseBtwCommand(text: string): string | null {
  const match = /^\s*\/btw(?:\s+([\s\S]*))?$/i.exec(text)
  if (!match) return null
  const question = (match[1] ?? '').trim()
  return question || null
}
