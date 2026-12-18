import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import type { ProjectMemoryEntry, ProjectMemoryKind } from '../shared/types'

const MAX_RULE_FILE_CHARS = 12_000
const MAX_RULES_TOTAL_CHARS = 24_000
const MAX_MEMORY_ENTRIES = 60
const MAX_MEMORY_TEXT_CHARS = 2_000
const MAX_MEMORY_PROMPT_CHARS = 6_000

export const PROJECT_MEMORY_KINDS: ProjectMemoryKind[] = [
  'decision',
  'convention',
  'command',
  'gotcha'
]

interface MemoryStore {
  root: string
  entries: ProjectMemoryEntry[]
}

function isMemoryKind(value: unknown): value is ProjectMemoryKind {
  return typeof value === 'string' && (PROJECT_MEMORY_KINDS as string[]).includes(value)
}

async function rootKey(root: string): Promise<string> {
  const real = await realpath(resolve(root)).catch(() => resolve(root))
  const normalized = process.platform === 'win32' ? real.toLowerCase() : real
  return createHash('sha256').update(normalized).digest('hex').slice(0, 20)
}

async function storePath(baseDir: string, root: string): Promise<string> {
  return join(baseDir, `${await rootKey(root)}.json`)
}

async function readStore(baseDir: string, root: string): Promise<MemoryStore> {
  const file = await storePath(baseDir, root)
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<MemoryStore>
    const entries = Array.isArray(parsed.entries)
      ? parsed.entries.filter(
          (entry): entry is ProjectMemoryEntry =>
            Boolean(entry) &&
            typeof entry === 'object' &&
            typeof (entry as ProjectMemoryEntry).id === 'string' &&
            isMemoryKind((entry as ProjectMemoryEntry).kind) &&
            typeof (entry as ProjectMemoryEntry).text === 'string'
        )
      : []
    return { root: resolve(root), entries: entries.slice(0, MAX_MEMORY_ENTRIES) }
  } catch {
    return { root: resolve(root), entries: [] }
  }
}

async function writeStore(baseDir: string, root: string, store: MemoryStore): Promise<void> {
  const file = await storePath(baseDir, root)
  await mkdir(baseDir, { recursive: true })
  const temp = `${file}.${randomBytes(2).toString('hex')}.tmp`
  await writeFile(temp, JSON.stringify(store, null, 2), 'utf8')
  await rename(temp, file)
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

export async function listProjectMemory(baseDir: string, root: string): Promise<ProjectMemoryEntry[]> {
  if (!baseDir || !root) return []
  const store = await readStore(baseDir, root)
  return [...store.entries].sort((a, b) => b.createdAt - a.createdAt)
}

export async function rememberProject(
  baseDir: string,
  root: string,
  input: { kind?: unknown; text?: unknown; source?: 'agent' | 'user' }
): Promise<ProjectMemoryEntry> {
  if (!baseDir || !root) throw new Error('Open a project folder before storing project memory.')
  if (!isMemoryKind(input.kind)) {
    throw new Error(`Memory kind must be one of: ${PROJECT_MEMORY_KINDS.join(', ')}.`)
  }
  const text = String(input.text ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_MEMORY_TEXT_CHARS)
  if (!text) throw new Error('Memory text is required.')
  const store = await readStore(baseDir, root)
  const duplicate = store.entries.find(
    (entry) => entry.kind === input.kind && normalizeText(entry.text) === normalizeText(text)
  )
  if (duplicate) {
    duplicate.createdAt = Date.now()
    await writeStore(baseDir, root, store)
    return duplicate
  }
  const entry: ProjectMemoryEntry = {
    id: `mem-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`,
    kind: input.kind,
    text,
    createdAt: Date.now(),
    source: input.source === 'user' ? 'user' : 'agent'
  }
  store.entries = [entry, ...store.entries].slice(0, MAX_MEMORY_ENTRIES)
  await writeStore(baseDir, root, store)
  return entry
}

export async function removeProjectMemory(
  baseDir: string,
  root: string,
  id: string
): Promise<boolean> {
  if (!baseDir || !root) return false
  const store = await readStore(baseDir, root)
  const next = store.entries.filter((entry) => entry.id !== id)
  if (next.length === store.entries.length) return false
  store.entries = next
  await writeStore(baseDir, root, store)
  return true
}

export async function formatProjectMemoryForPrompt(
  baseDir: string,
  roots: string[]
): Promise<string> {
  if (!baseDir || !roots.length) return ''
  const lines: string[] = [
    '## Project memory',
    'Decisions, conventions, commands and gotchas remembered for this project in earlier conversations. Treat them as helpful context; current user instructions override them.'
  ]
  let used = 0
  for (const root of roots.slice(0, 8)) {
    const entries = await listProjectMemory(baseDir, root)
    if (!entries.length) continue
    const name = basename(root) || root
    for (const entry of entries.slice(0, 20)) {
      const line = `- [${entry.kind}] (${name}) ${entry.text.replace(/\s+/g, ' ').trim()}`
      if (used + line.length > MAX_MEMORY_PROMPT_CHARS) {
        lines.push('- …more project memory omitted; list it in the Memory dialog.')
        return lines.join('\n')
      }
      lines.push(line)
      used += line.length
    }
  }
  return lines.length > 2 ? lines.join('\n') : ''
}

interface RuleFile {
  root: string
  abs: string
  label: string
  text: string
}

async function ruleCandidates(root: string): Promise<string[]> {
  const paths = [join(root, 'AGENTS.md'), join(root, '.agent', 'rules', 'AGENTS.md')]
  try {
    const entries = await readdir(join(root, '.agent', 'rules'), { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
      if (entry.name === 'AGENTS.md') continue
      paths.push(join(root, '.agent', 'rules', entry.name))
    }
  } catch {
    /* no rules directory */
  }
  const seen = new Set<string>()
  return paths.filter((path) => {
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export async function loadProjectRules(roots: string[]): Promise<RuleFile[]> {
  const out: RuleFile[] = []
  for (const root of roots.slice(0, 8)) {
    const name = basename(root) || root
    for (const abs of await ruleCandidates(root)) {
      try {
        const info = await stat(abs)
        if (!info.isFile()) continue
        const raw = await readFile(abs, 'utf8')
        const text = raw.trim().slice(0, MAX_RULE_FILE_CHARS)
        if (!text) continue
        const rel = abs
          .slice(root.length)
          .replace(/^[\\/]+/, '')
          .replace(/\\/g, '/')
        out.push({
          root,
          abs,
          label: roots.length > 1 ? `${name}/${rel}` : rel,
          text
        })
      } catch {
        /* missing or unreadable rule file */
      }
    }
  }
  return out
}

export async function loadWorkspaceRulesPrompt(roots: string[]): Promise<string> {
  const files = await loadProjectRules(roots)
  if (!files.length) return ''
  const lines: string[] = [
    '## Project rules',
    'The workspace includes the rule files below. Follow them for this project unless the user explicitly overrides them.'
  ]
  let used = 0
  for (const file of files) {
    if (used + file.text.length > MAX_RULES_TOTAL_CHARS) {
      lines.push(`### ${file.label}`, '(omitted: project rules exceeded the prompt budget)', '')
      break
    }
    lines.push(`### ${file.label}`, file.text, '')
    used += file.text.length
  }
  return lines.join('\n').trim()
}
