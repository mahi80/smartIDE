import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import {
  sanitizeConversationEntries,
  titleFromEntries,
  type StoredConversationEntry
} from '../shared/conversationCore'
import type { ConversationMeta, ConversationRecord } from '../shared/types'

const ID_RE = /^[a-z0-9-]{6,60}$/

function conversationsDir(): string {
  return join(app.getPath('userData'), 'conversations')
}

function safeId(raw: unknown): string | null {
  return typeof raw === 'string' && ID_RE.test(raw) ? raw : null
}

function newId(): string {
  return `${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(conversationsDir(), { recursive: true })
  const temp = `${path}.${randomBytes(2).toString('hex')}.tmp`
  await writeFile(temp, JSON.stringify(value), 'utf8')
  await rename(temp, path)
}

async function readRecord(id: string): Promise<ConversationRecord | null> {
  try {
    const raw = await readFile(join(conversationsDir(), `${id}.json`), 'utf8')
    const parsed = JSON.parse(raw) as Partial<ConversationRecord>
    const entries = sanitizeConversationEntries(parsed.entries)
    const createdAt = typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now()
    const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : createdAt
    return {
      id,
      title:
        typeof parsed.title === 'string' && parsed.title.trim()
          ? parsed.title.trim()
          : titleFromEntries(entries),
      createdAt,
      updatedAt,
      entries
    }
  } catch {
    return null
  }
}

function toMeta(record: ConversationRecord): ConversationMeta {
  const lastText = [...record.entries]
    .reverse()
    .find((entry) => entry.kind === 'assistant' || entry.kind === 'user')?.text
  return {
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    entryCount: record.entries.length,
    preview: typeof lastText === 'string' ? lastText.replace(/\s+/g, ' ').slice(0, 120) : ''
  }
}

async function activePath(): Promise<string> {
  return join(conversationsDir(), 'active.json')
}

export async function setActiveConversation(id: string | null): Promise<void> {
  const safe = safeId(id)
  try {
    await writeJson(await activePath(), { id: safe })
  } catch {
    /* ignore */
  }
}

export async function listConversations(): Promise<ConversationMeta[]> {
  let names: string[]
  try {
    names = await readdir(conversationsDir())
  } catch {
    return []
  }
  const records: ConversationRecord[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = safeId(name.slice(0, -5))
    if (!id) continue
    const record = await readRecord(id)
    if (record) records.push(record)
  }
  return records.sort((a, b) => b.updatedAt - a.updatedAt).map(toMeta)
}

export async function getConversation(id: unknown): Promise<ConversationRecord | null> {
  const safe = safeId(id)
  return safe ? readRecord(safe) : null
}

export async function getActiveConversationId(): Promise<string | null> {
  try {
    const raw = await readFile(await activePath(), 'utf8')
    const parsed = JSON.parse(raw) as { id?: unknown }
    const id = safeId(parsed.id)
    if (id && (await readRecord(id))) return id
  } catch {
    /* fall through */
  }
  const list = await listConversations()
  return list[0]?.id ?? null
}

export interface SaveConversationInput {
  id?: unknown
  title?: unknown
  entries?: unknown
}

export async function saveConversation(input: SaveConversationInput): Promise<ConversationRecord> {
  const entries = sanitizeConversationEntries(input.entries)
  const requestedId = safeId(input.id)
  const existing = requestedId ? await readRecord(requestedId) : null
  const now = Date.now()
  const explicitTitle = typeof input.title === 'string' ? input.title.trim().slice(0, 120) : ''
  const record: ConversationRecord = existing
    ? {
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: now,
        title: explicitTitle || existing.title || titleFromEntries(entries),
        entries
      }
    : {
        id: requestedId ?? newId(),
        createdAt: now,
        updatedAt: now,
        title: explicitTitle || titleFromEntries(entries),
        entries
      }
  await writeJson(join(conversationsDir(), `${record.id}.json`), record)
  await setActiveConversation(record.id)
  return record
}

export async function forkConversation(
  id: unknown,
  overrideEntries?: unknown
): Promise<ConversationRecord | null> {
  const source = await getConversation(id)
  if (!source && !Array.isArray(overrideEntries)) return null
  const entries: StoredConversationEntry[] = Array.isArray(overrideEntries)
    ? sanitizeConversationEntries(overrideEntries)
    : (source?.entries ?? [])
  const now = Date.now()
  const baseTitle = source?.title ?? titleFromEntries(entries)
  const record: ConversationRecord = {
    id: newId(),
    createdAt: now,
    updatedAt: now,
    title: `${baseTitle} (fork)`.slice(0, 120),
    entries
  }
  await writeJson(join(conversationsDir(), `${record.id}.json`), record)
  await setActiveConversation(record.id)
  return record
}

export async function deleteConversation(id: unknown): Promise<boolean> {
  const safe = safeId(id)
  if (!safe) return false
  try {
    await unlink(join(conversationsDir(), `${safe}.json`))
  } catch {
    return false
  }
  const active = await getActiveConversationId()
  if (active === safe) {
    await setActiveConversation(null)
  }
  return true
}
