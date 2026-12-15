import { app } from 'electron'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_CHARS = 12000
let cached: { mtimeMs: number; text: string } | null = null

export function prepPath(): string {
  return join(app.getPath('userData'), 'prep.md')
}

export function designDocPath(): string {
  return join(app.getPath('userData'), 'design.md')
}

async function seedFromBundled(file: string, bundledName: string): Promise<void> {
  try {
    await stat(file)
    return
  } catch {
    // no user copy yet; seed from the bundled file
  }
  try {
    const bundled = app.isPackaged
      ? join(process.resourcesPath, bundledName)
      : join(app.getAppPath(), 'resources', bundledName)
    const raw = await readFile(bundled, 'utf8')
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
