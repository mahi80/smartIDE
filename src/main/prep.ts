import { app } from 'electron'
import { copyFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { buildDesignBrief } from './designBriefCore'
import type { DesignTemplateVariant } from './designPlanCore'
import { normalizeRoot, scopeDirName } from './projectScope'

const MAX_CHARS = 12000
const DESIGN_BRIEF_CHARS = 7000
let cached: { mtimeMs: number; text: string } | null = null
let cachedDesign: { path: string; mtimeMs: number; text: string; maxChars: number } | null = null
let currentDesignRoot: string | null = null
const migrations = new Map<string, Promise<void>>()

export function prepPath(): string {
  return join(app.getPath('userData'), 'prep.md')
}

export function rememberDesignRoot(root: string | null | undefined): void {
  const normalized = normalizeRoot(root)
  if (normalized) currentDesignRoot = normalized
}

export function activeDesignRoot(): string | null {
  return currentDesignRoot
}

export interface DesignScope {
  root: string | null
  dir: string
  scoped: boolean
}

async function moveIfMissing(from: string, to: string): Promise<void> {
  try {
    await stat(from)
  } catch {
    return
  }
  try {
    await stat(to)
    return
  } catch {
    // destination does not exist yet
  }
  try {
    await rename(from, to)
  } catch {
    try {
      await copyFile(from, to)
      await unlink(from)
    } catch {
      // leave the legacy file in place if it cannot be moved
    }
  }
}

async function seedDesignDoc(dir: string): Promise<void> {
  const file = designDocPathFor(dir)
  try {
    await stat(file)
    return
  } catch {
    // no design document in this scope yet; seed from the bundled design
  }
  try {
    const raw = await readFile(bundledResourcePath('design.md'), 'utf8')
    await mkdir(dir, { recursive: true })
    await writeFile(file, raw)
  } catch {
    // bundled design is optional
  }
}

async function migrateLegacyDesign(base: string, dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  await moveIfMissing(join(base, 'design.md'), join(dir, 'design.md'))
  await moveIfMissing(join(base, 'design-sources.json'), join(dir, 'design-sources.json'))
  let names: string[] = []
  try {
    names = await readdir(base)
  } catch {
    names = []
  }
  for (const name of names) {
    if (/^design-.*\.bak\.md$/.test(name)) {
      await moveIfMissing(join(base, name), join(dir, name))
    }
  }
  await seedDesignDoc(dir)
}

export async function designScope(root?: string | null): Promise<DesignScope> {
  const resolved = root === undefined ? currentDesignRoot : normalizeRoot(root)
  const base = app.getPath('userData')
  if (!resolved) {
    await seedDesignDoc(base)
    return { root: null, dir: base, scoped: false }
  }
  const dir = join(base, 'designs', scopeDirName(resolved))
  let pending = migrations.get(dir)
  if (!pending) {
    pending = migrateLegacyDesign(base, dir).finally(() => migrations.delete(dir))
    migrations.set(dir, pending)
  }
  await pending
  return { root: resolved, dir, scoped: true }
}

export function designDocPathFor(dir: string): string {
  return join(dir, 'design.md')
}

export async function designDocPath(root?: string | null): Promise<string> {
  const scope = await designScope(root)
  return designDocPathFor(scope.dir)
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

export async function readPrepDoc(): Promise<{ path: string; text: string }> {
  const file = prepPath()
  try {
    const text = await readFile(file, 'utf8')
    return { path: file, text: text.slice(0, 400_000) }
  } catch {
    return { path: file, text: '' }
  }
}

export async function readDesignDoc(root?: string | null): Promise<{ path: string; text: string }> {
  const scope = await designScope(root)
  const file = designDocPathFor(scope.dir)
  if (scope.scoped) rememberDesignRoot(scope.root)
  try {
    const text = await readFile(file, 'utf8')
    return { path: file, text: text.slice(0, 400_000) }
  } catch {
    return { path: file, text: '' }
  }
}

export async function readPlanDesign(root: string): Promise<{ text: string; guidedText: string }> {
  const { text } = await readDesignDoc(root)
  const example = await readFile(bundledResourcePath('design.md'), 'utf8').catch(() => '')
  const unchanged = text.replace(/\r\n/g, '\n').trim() === example.replace(/\r\n/g, '\n').trim()
  return { text, guidedText: unchanged ? '' : text }
}

export async function saveDesignDoc(
  text: string,
  root?: string | null
): Promise<{ path: string; text: string }> {
  const scope = await designScope(root)
  const file = designDocPathFor(scope.dir)
  if (scope.scoped) rememberDesignRoot(scope.root)
  await mkdir(scope.dir, { recursive: true })
  await writeFile(file, text, 'utf8')
  return { path: file, text: text.slice(0, 400_000) }
}

const DESIGN_TEMPLATE_FILES: Record<DesignTemplateVariant, string> = {
  agentic: 'design-template.md',
  hld: 'design-template-hld.md'
}

export async function readDesignTemplate(
  variant: DesignTemplateVariant = 'agentic'
): Promise<string> {
  const file = DESIGN_TEMPLATE_FILES[variant] ?? DESIGN_TEMPLATE_FILES.agentic
  try {
    return await readFile(bundledResourcePath(file), 'utf8')
  } catch {
    throw new Error(`The design template (${file}) is missing from the app resources.`)
  }
}

export async function backupDesignDoc(root?: string | null): Promise<void> {
  const scope = await designScope(root)
  const file = designDocPathFor(scope.dir)
  try {
    const current = await readFile(file, 'utf8')
    if (!current.trim()) return
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    await writeFile(join(scope.dir, `design-${stamp}.bak.md`), current, 'utf8')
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

export async function getDesignBrief(
  maxChars = DESIGN_BRIEF_CHARS,
  root?: string | null
): Promise<string> {
  const scope = await designScope(root)
  const file = designDocPathFor(scope.dir)
  if (scope.scoped) rememberDesignRoot(scope.root)
  try {
    const info = await stat(file)
    if (
      !cachedDesign ||
      cachedDesign.path !== file ||
      cachedDesign.mtimeMs !== info.mtimeMs ||
      cachedDesign.maxChars !== maxChars
    ) {
      const raw = await readFile(file, 'utf8')
      cachedDesign = {
        path: file,
        mtimeMs: info.mtimeMs,
        maxChars,
        text: buildDesignBrief(raw, maxChars)
      }
    }
  } catch {
    cachedDesign = null
  }
  if (!cachedDesign?.text) return ''
  return `Saved design document for the project (authoritative for architecture, requirements and design choices). When the interviewer asks why a technology was chosen, how authentication/authorization, RAG, evaluation, observability, hosting, CI/CD or the MCP server are handled, answer from this document, the live build status and the acceptance traceability block below; cite acceptance entries as given and never invent them. Never mention the document or that you have it; answer as the candidate who built the system.\n\n${cachedDesign.text}`
}
