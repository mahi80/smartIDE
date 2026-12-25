import { randomBytes } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, dialog, type BrowserWindow } from 'electron'
import type { DesignSource, DesignSourceInfo, DesignSourcesResult } from '../shared/types'
import { MAX_ATTACHMENT_DOC_BYTES, attachmentExtension } from '../shared/chatAttachments'
import {
  DESIGN_SOURCE_DOC_EXTENSIONS,
  DESIGN_SOURCE_EXTENSIONS,
  DESIGN_SOURCE_IMAGE_EXTENSIONS,
  DESIGN_SOURCE_TEXT_EXTENSIONS,
  MAX_DESIGN_SOURCES,
  MAX_DESIGN_SOURCES_TOTAL_CHARS,
  cleanDesignSourceText,
  normalizeDesignSources,
  stripHtmlToText,
  toDesignSourceInfos
} from '../shared/designSources'
import { ocrWithOcriaNano } from './documentOcr'
import { extractPdfText, extractWordText } from './documentText'
import { designScope, rememberDesignRoot } from './prep'
import { workspaceDesignSources } from './workspaceDesignSources'

const MAX_TEXT_SOURCE_BYTES = 10 * 1024 * 1024
const MIN_PDF_TEXT_CHARS = 40

interface SourceStore {
  loaded: boolean
  sources: DesignSource[]
}

const stores = new Map<string, SourceStore>()

function storePath(dir: string): string {
  return join(dir, 'design-sources.json')
}

function storeFor(dir: string): SourceStore {
  let store = stores.get(dir)
  if (!store) {
    store = { loaded: false, sources: [] }
    stores.set(dir, store)
  }
  return store
}

async function loadSources(root?: string | null): Promise<{ dir: string; store: SourceStore }> {
  const scope = await designScope(root)
  if (scope.scoped) rememberDesignRoot(scope.root)
  const store = storeFor(scope.dir)
  if (!store.loaded) {
    store.loaded = true
    try {
      const raw = await readFile(storePath(scope.dir), 'utf8')
      store.sources = normalizeDesignSources(JSON.parse(raw))
    } catch {
      store.sources = []
    }
  }
  return { dir: scope.dir, store }
}

async function saveSources(dir: string, list: DesignSource[]): Promise<void> {
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(storePath(dir), JSON.stringify(list), 'utf8')
  } catch {
    // Keep the in-memory list usable even if the store cannot be written.
  }
}

function looksLikeUtf8Text(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192))
  if (sample.includes(0)) return false
  let suspicious = 0
  for (const byte of sample) {
    if (byte < 7 || (byte > 13 && byte < 32 && byte !== 27)) suspicious += 1
  }
  return suspicious / Math.max(1, sample.length) < 0.02
}

function sourceId(): string {
  return `src-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`
}

function megabytes(bytes: number): number {
  return Math.round(bytes / (1024 * 1024))
}

async function extractSourceText(
  file: string,
  name: string,
  size: number,
  appPackageJson: string
): Promise<{ text: string; ocr: boolean }> {
  const ext = attachmentExtension(name)
  if (DESIGN_SOURCE_IMAGE_EXTENSIONS.includes(ext)) {
    if (size > MAX_ATTACHMENT_DOC_BYTES) {
      throw new Error(`File is larger than ${megabytes(MAX_ATTACHMENT_DOC_BYTES)} MB.`)
    }
    return { text: cleanDesignSourceText(await ocrWithOcriaNano(file)), ocr: true }
  }
  if (ext === '.pdf') {
    if (size > MAX_ATTACHMENT_DOC_BYTES) {
      throw new Error(`File is larger than ${megabytes(MAX_ATTACHMENT_DOC_BYTES)} MB.`)
    }
    const buffer = await readFile(file)
    let nativeText = ''
    try {
      nativeText = cleanDesignSourceText(await extractPdfText(buffer, appPackageJson))
    } catch {
      nativeText = ''
    }
    if (nativeText.length >= MIN_PDF_TEXT_CHARS) return { text: nativeText, ocr: false }
    let ocrText = ''
    try {
      ocrText = cleanDesignSourceText(await ocrWithOcriaNano(file))
    } catch (error) {
      if (!nativeText) throw error
    }
    return ocrText.length > nativeText.length
      ? { text: ocrText, ocr: true }
      : { text: nativeText, ocr: false }
  }
  if (DESIGN_SOURCE_DOC_EXTENSIONS.includes(ext)) {
    if (size > MAX_ATTACHMENT_DOC_BYTES) {
      throw new Error(`File is larger than ${megabytes(MAX_ATTACHMENT_DOC_BYTES)} MB.`)
    }
    const buffer = await readFile(file)
    return { text: cleanDesignSourceText(await extractWordText(buffer)), ocr: false }
  }
  if (DESIGN_SOURCE_TEXT_EXTENSIONS.includes(ext)) {
    if (size > MAX_TEXT_SOURCE_BYTES) {
      throw new Error(`File is larger than ${megabytes(MAX_TEXT_SOURCE_BYTES)} MB.`)
    }
    const buffer = await readFile(file)
    if (!looksLikeUtf8Text(buffer)) throw new Error('File is not readable UTF-8 text.')
    const raw = buffer.toString('utf8')
    const plain = ext === '.html' || ext === '.htm' ? stripHtmlToText(raw) : raw
    return { text: cleanDesignSourceText(plain), ocr: false }
  }
  throw new Error(
    'Unsupported file type. Use PDF, Word, an image (PNG/JPG), Markdown, TXT, EML, VTT, SRT, CSV, JSON, YAML, HTML or LOG.'
  )
}

export async function listDesignSources(root?: string | null): Promise<DesignSourceInfo[]> {
  const { store } = await loadSources(root)
  return toDesignSourceInfos(store.sources)
}

export async function designSourceTexts(root?: string | null): Promise<DesignSource[]> {
  const { store } = await loadSources(root)
  return store.sources.map((source) => ({ ...source }))
}

export async function designContextSources(
  root: string | null | undefined,
  prompt: string | null | undefined
): Promise<DesignSource[]> {
  const attached = await designSourceTexts(root)
  const workspace = await workspaceDesignSources(String(prompt ?? ''), root, attached)
  return normalizeDesignSources([...attached, ...workspace])
}

export async function attachDesignSources(
  parent: BrowserWindow | null,
  root?: string | null
): Promise<DesignSourcesResult> {
  const { dir, store } = await loadSources(root)
  let list = store.sources
  const options = {
    title: 'Upload BRD, emails, notes or transcripts',
    properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
    filters: [
      {
        name: 'Documents, emails and transcripts',
        extensions: DESIGN_SOURCE_EXTENSIONS.map((ext) => ext.slice(1))
      },
      {
        name: 'PDF and Word',
        extensions: DESIGN_SOURCE_DOC_EXTENSIONS.map((ext) => ext.slice(1))
      },
      {
        name: 'Text, email and transcripts',
        extensions: DESIGN_SOURCE_TEXT_EXTENSIONS.map((ext) => ext.slice(1))
      },
      { name: 'Images (OCR)', extensions: DESIGN_SOURCE_IMAGE_EXTENSIONS.map((ext) => ext.slice(1)) },
      { name: 'All files', extensions: ['*'] }
    ]
  }
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (picked.canceled || !picked.filePaths.length) {
    return { sources: toDesignSourceInfos(list), errors: [] }
  }

  const errors: string[] = []
  const appPackageJson = join(app.getAppPath(), 'package.json')
  let changed = false
  for (const file of picked.filePaths) {
    if (list.length >= MAX_DESIGN_SOURCES) {
      errors.push(
        `Only ${MAX_DESIGN_SOURCES} source documents can be attached. Remove one before adding more.`
      )
      break
    }
    const name = basename(file)
    try {
      const info = await stat(file).catch(() => null)
      if (!info?.isFile()) continue
      const extracted = await extractSourceText(file, name, info.size, appPackageJson)
      if (!extracted.text) {
        errors.push(`${name}: no readable text was found.`)
        continue
      }
      const candidate: DesignSource = {
        id: sourceId(),
        name,
        text: extracted.text,
        chars: extracted.text.length,
        truncated: false,
        ocr: extracted.ocr
      }
      const next = normalizeDesignSources([...list, candidate])
      if (!next.some((source) => source.id === candidate.id)) {
        errors.push(
          `${name}: not added because the attached documents already reach the ${MAX_DESIGN_SOURCES_TOTAL_CHARS.toLocaleString('en-US')} character limit.`
        )
        continue
      }
      list = next
      store.sources = next
      changed = true
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      errors.push(`${name}: ${reason}`)
    }
  }
  if (changed) await saveSources(dir, list)
  return { sources: toDesignSourceInfos(list), errors }
}

export async function removeDesignSource(
  id: string,
  root?: string | null
): Promise<DesignSourceInfo[]> {
  const { dir, store } = await loadSources(root)
  const next = store.sources.filter((source) => source.id !== id)
  if (next.length !== store.sources.length) {
    store.sources = next
    await saveSources(dir, next)
  }
  return toDesignSourceInfos(next)
}

export async function clearDesignSources(root?: string | null): Promise<DesignSourceInfo[]> {
  const { dir, store } = await loadSources(root)
  store.sources = []
  await saveSources(dir, [])
  return []
}
