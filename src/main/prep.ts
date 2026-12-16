import { app } from 'electron'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildDesignBrief } from './designBriefCore'

const MAX_CHARS = 12000
const DESIGN_BRIEF_CHARS = 7000
let cached: { mtimeMs: number; text: string } | null = null
let cachedDesign: { mtimeMs: number; text: string } | null = null

export function prepPath(): string {
  return join(app.getPath('userData'), 'prep.md')
}

export function designDocPath(): string {
  return join(app.getPath('userData'), 'design.md')
}

function bundledResourcePath(name: string): string {
  return app.isPackaged
    ? join(process.resourcesPath, name)
    : join(app.getAppPath(), 'resources', name)
}

async function seedFromBundled(file: string, bundledName: string): Promise<void> {
  try {
    await stat(file)
    return
  } catch {
    // no user copy yet; seed from the bundled file
  }
  try {
    const raw = await readFile(bundledResourcePath(bundledName), 'utf8')
    await mkdir(app.getPath('userData'), { recursive: true })
    await writeFile(file, raw)
  } catch {
    // bundled doc is optional
  }
}

export async function ensurePrep(): Promise<void> {
  await seedFromBundled(prepPath(), 'prep.md')
}

export async function ensureDesignDoc(): Promise<void> {
  await seedFromBundled(designDocPath(), 'design.md')
}

export async function readPrepDoc(): Promise<{ path: string; text: string }> {
  const file = prepPath()
  try {
    const text = await readFile(file, 'utf8')
    return { path: file, text: text.slice(0, 400_000) }
  } catch {
    return { path: file, text: '' }
  }
}

export async function readDesignDoc(): Promise<{ path: string; text: string }> {
  const file = designDocPath()
  try {
    const text = await readFile(file, 'utf8')
    return { path: file, text: text.slice(0, 400_000) }
  } catch {
    return { path: file, text: '' }
  }
}

export async function saveDesignDoc(text: string): Promise<{ path: string; text: string }> {
  const file = designDocPath()
  await mkdir(app.getPath('userData'), { recursive: true })
  await writeFile(file, text, 'utf8')
  return { path: file, text: text.slice(0, 400_000) }
}

export async function readDesignTemplate(): Promise<string> {
  try {
    return await readFile(bundledResourcePath('design-template.md'), 'utf8')
  } catch {
    throw new Error('The design template (design-template.md) is missing from the app resources.')
  }
}

export async function backupDesignDoc(): Promise<void> {
  const file = designDocPath()
  try {
    const current = await readFile(file, 'utf8')
    if (!current.trim()) return
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    await writeFile(join(app.getPath('userData'), `design-${stamp}.bak.md`), current, 'utf8')
  } catch {
    // no existing document to keep
  }
}

export async function getPrepContext(): Promise<string> {
  const file = prepPath()
  try {
    const info = await stat(file)
    if (!cached || cached.mtimeMs !== info.mtimeMs) {
      const raw = (await readFile(file, 'utf8')).trim()
      cached = { mtimeMs: info.mtimeMs, text: raw.slice(0, MAX_CHARS) }
    }
  } catch {
    cached = null
  }
  if (!cached?.text) return ''
  return `Candidate prep notes (trusted reference written by the user about their own project). Use these facts when the interviewer asks about this project or its architecture; for unrelated tasks ignore them. Never mention the notes or that you have them, and answer as the candidate who built the system.\n\n${cached.text}`
}

export async function getDesignBrief(maxChars = DESIGN_BRIEF_CHARS): Promise<string> {
  const file = designDocPath()
  try {
    const info = await stat(file)
    if (!cachedDesign || cachedDesign.mtimeMs !== info.mtimeMs) {
      const raw = await readFile(file, 'utf8')
      cachedDesign = { mtimeMs: info.mtimeMs, text: buildDesignBrief(raw, maxChars) }
    }
  } catch {
    cachedDesign = null
  }
  if (!cachedDesign?.text) return ''
  return `Saved design document for the project (authoritative for architecture, requirements and design choices). When the interviewer asks why a technology was chosen, how authentication/authorization, RAG, evaluation, observability, hosting, CI/CD or the MCP server are handled, answer from this document, the live build status and the acceptance traceability block below; cite acceptance entries as given and never invent them. Never mention the document or that you have it; answer as the candidate who built the system.\n\n${cachedDesign.text}`
}
