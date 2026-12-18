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
import { normalizeRoot, rootKey, sameRoot } from './projectScope'

const ID_RE = /^[a-z0-9-]{6,60}$/
const RESERVED_IDS = new Set(['active'])

function conversationsDir(): string {
  return join(app.getPath('userData'), 'conversations')
}

function safeId(raw: unknown): string | null {
  return typeof raw === 'string' && ID_RE.test(raw) && !RESERVED_IDS.has(raw) ? raw : null
}

function safeRoot(raw: unknown): string | null {
  return typeof raw === 'string' ? normalizeRoot(raw) : null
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
      projectRoot: safeRoot(parsed.projectRoot),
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
    projectRoot: record.projectRoot,
    entryCount: record.entries.length,
    preview: typeof lastText === 'string' ? lastText.replace(/\s+/g, ' ').slice(0, 120) : ''
  }
}

async function activePath(): Promise<string> {
  return join(conversationsDir(), 'active.json')
}

interface ActiveState {
  projects: Record<string, string | null>
  legacyId: string | null
}

async function readActive(): Promise<ActiveState> {
  try {
    const raw = await readFile(await activePath(), 'utf8')
    const parsed = JSON.parse(raw) as { id?: unknown; projects?: unknown }
    const projects: Record<string, string | null> = {}
    if (parsed.projects && typeof parsed.projects === 'object' && !Array.isArray(parsed.projects)) {
      for (const [key, value] of Object.entries(parsed.projects as Record<string, unknown>)) {
        projects[key] = safeId(value)
      }
    }
    return { projects, legacyId: safeId(parsed.id) }
  } catch {
    return { projects: {}, legacyId: null }
  }
}

async function writeActive(state: ActiveState): Promise<void> {
  await writeJson(await activePath(), {
    projects: state.projects,
    id: state.legacyId
  })
}

export async function setActiveConversation(
  id: string | null,
  root?: string | null
): Promise<void> {
  const safe = safeId(id)
  const state = await readActive()
  const target = root === undefined ? null : normalizeRoot(root)
  const key = rootKey(target)
  if (key) {
    state.projects[key] = safe
    if (safe === null || state.legacyId === safe) state.legacyId = null
  } else {
    state.legacyId = safe
    if (safe === null) {
      // unscoped reset clears the legacy pointer only
    }
  }
  try {
    await writeActive(state)
  } catch {
    /* ignore */
  }
}

export async function listConversations(root?: string | null): Promise<ConversationMeta[]> {
  let names: string[]
  try {
    names = await readdir(conversationsDir())
  } catch {
    return []
  }
  const target = root === undefined ? null : normalizeRoot(root)
  const records: ConversationRecord[] = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const id = safeId(name.slice(0, -5))
    if (!id) continue
    const record = await readRecord(id)
    if (!record) continue
    if (target) {
      if (record.projectRoot === null) {
        // Legacy conversations had no project; claim them for the first project viewed.
        record.projectRoot = target
        try {
          await writeJson(join(conversationsDir(), `${record.id}.json`), record)
        } catch {
          /* keep the in-memory adoption */
        }
      }
      if (!sameRoot(record.projectRoot, target)) continue
    }
    records.push(record)
  }
  return records.sort((a, b) => b.updatedAt - a.updatedAt).map(toMeta)
}

export async function getConversation(id: unknown): Promise<ConversationRecord | null> {
  const safe = safeId(id)
  return safe ? readRecord(safe) : null
}

export async function getActiveConversationId(root?: string | null): Promise<string | null> {
  if (root !== undefined) {
    const target = normalizeRoot(root)
    if (target) {
      const list = await listConversations(target)
      const ids = new Set(list.map((item) => item.id))
      const state = await readActive()
      const key = rootKey(target)
      const stored = key ? state.projects[key] : null
      if (stored && ids.has(stored)) return stored
      if (state.legacyId && ids.has(state.legacyId)) {
        const legacyId = state.legacyId
        if (key) {
          state.projects[key] = legacyId
          state.legacyId = null
          try {
            await writeActive(state)
          } catch {
            /* ignore */
          }
        }
        return legacyId
      }
      return list[0]?.id ?? null
    }
  }
  const state = await readActive()
  if (state.legacyId && (await readRecord(state.legacyId))) return state.legacyId
  for (const value of Object.values(state.projects)) {
    if (value && (await readRecord(value))) return value
  }
  const list = await listConversations()
  return list[0]?.id ?? null
}

export interface SaveConversationInput {
  id?: unknown
  title?: unknown
  entries?: unknown
  projectRoot?: unknown
}

export async function saveConversation(input: SaveConversationInput): Promise<ConversationRecord> {
  const entries = sanitizeConversationEntries(input.entries)
  const requestedId = safeId(input.id)
  const existing = requestedId ? await readRecord(requestedId) : null
  const target = safeRoot(input.projectRoot)
  const now = Date.now()
  const explicitTitle = typeof input.title === 'string' ? input.title.trim().slice(0, 120) : ''
  const record: ConversationRecord = existing
    ? {
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: now,
        title: explicitTitle || existing.title || titleFromEntries(entries),
        projectRoot: existing.projectRoot ?? target,
        entries
      }
    : {
        id: requestedId ?? newId(),
        createdAt: now,
        updatedAt: now,
        title: explicitTitle || titleFromEntries(entries),
        projectRoot: target,
        entries
      }
  await writeJson(join(conversationsDir(), `${record.id}.json`), record)
  await setActiveConversation(record.id, record.projectRoot)
  return record
}

export async function forkConversation(
  id: unknown,
  overrideEntries?: unknown,
  projectRoot?: string | null
): Promise<ConversationRecord | null> {
  const source = await getConversation(id)
  if (!source && !Array.isArray(overrideEntries)) return null
  const entries: StoredConversationEntry[] = Array.isArray(overrideEntries)
    ? sanitizeConversationEntries(overrideEntries)
    : (source?.entries ?? [])
  const target = safeRoot(projectRoot) ?? source?.projectRoot ?? null
  const now = Date.now()
  const baseTitle = source?.title ?? titleFromEntries(entries)
  const record: ConversationRecord = {
    id: newId(),
    createdAt: now,
    updatedAt: now,
    title: `${baseTitle} (fork)`.slice(0, 120),
    projectRoot: target,
    entries
  }
  await writeJson(join(conversationsDir(), `${record.id}.json`), record)
  await setActiveConversation(record.id, target)
  return record
}

export async function deleteConversation(id: unknown): Promise<boolean> {
  const safe = safeId(id)
  if (!safe) return false
  const record = await readRecord(safe)
  try {
    await unlink(join(conversationsDir(), `${safe}.json`))
  } catch {
    return false
  }
  const state = await readActive()
  let changed = false
  for (const key of Object.keys(state.projects)) {
    if (state.projects[key] === safe) {
      state.projects[key] = null
      changed = true
    }
  }
  if (state.legacyId === safe) {
    state.legacyId = null
    changed = true
  }
  if (record?.projectRoot) {
    const key = rootKey(record.projectRoot)
    if (key && state.projects[key] === undefined) {
      state.projects[key] = null
      changed = true
    }
  }
  if (changed) {
    try {
      await writeActive(state)
    } catch {
      /* ignore */
    }
  }
  return true
}
