import { readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import WordExtractor from 'word-extractor'
import { MAX_ATTACHMENT_DOC_BYTES } from '../shared/chatAttachments.ts'

export const MAX_EXTRACTED_DOC_CHARS = 400_000

interface PdfTextItem {
  str?: unknown
  hasEOL?: unknown
}

interface PdfPage {
  getTextContent(): Promise<{ items?: unknown[] }>
  cleanup?(): void
}

interface PdfDocument {
  numPages: number
  getPage(pageNumber: number): Promise<PdfPage>
  destroy?(): Promise<void>
}

interface PdfjsModule {
  getDocument(options: Record<string, unknown>): {
    promise: Promise<PdfDocument>
    destroy?(): Promise<void>
  }
}

const pdfjsCache = new Map<string, Promise<PdfjsModule>>()

// The legacy pdf.js build is ESM only, so load it through a native import that the
// CJS main-bundle transform leaves alone, resolved from the app's package root.
function loadPdfjs(basePackageJson: string): Promise<PdfjsModule> {
  const cached = pdfjsCache.get(basePackageJson)
  if (cached) return cached
  const loading = (async () => {
    const requireFrom = createRequire(basePackageJson)
    const entry = requireFrom.resolve('pdfjs-dist/legacy/build/pdf.mjs')
    const importer = new Function('url', 'return import(url)') as (url: string) => Promise<PdfjsModule>
    return importer(pathToFileURL(entry).href)
  })().catch((error) => {
    pdfjsCache.delete(basePackageJson)
    throw error
  })
  pdfjsCache.set(basePackageJson, loading)
  return loading
}

export function cleanExtractedText(raw: string): string {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_DOC_CHARS)
}

function pageText(items: unknown[]): string {
  const lines: string[] = []
  let line = ''
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as PdfTextItem
    if (typeof item.str !== 'string') continue
    line += item.str
    if (item.hasEOL) {
      lines.push(line.trim())
      line = ''
    }
  }
  if (line.trim()) lines.push(line.trim())
  return lines.filter(Boolean).join('\n')
}

export async function extractPdfText(
  buffer: Buffer,
  basePackageJson = join(process.cwd(), 'package.json')
): Promise<string> {
  const pdfjs = await loadPdfjs(basePackageJson)
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0
  })
  const doc = await task.promise
  try {
    const pages: string[] = []
    let total = 0
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber)
      const content = await page.getTextContent()
      const text = pageText(Array.isArray(content.items) ? content.items : [])
      if (text) {
        pages.push(text)
        total += text.length
      }
      page.cleanup?.()
      if (total >= MAX_EXTRACTED_DOC_CHARS) break
    }
    return cleanExtractedText(pages.join('\n\n'))
  } finally {
    try {
      if (typeof doc.destroy === 'function') await doc.destroy()
      else if (typeof task.destroy === 'function') await task.destroy()
    } catch {
      // Cleanup is best-effort once the text has been read.
    }
  }
}

export async function extractWordText(buffer: Buffer): Promise<string> {
  const extractor = new WordExtractor()
  const extracted = await extractor.extract(buffer)
  return cleanExtractedText(extracted.getBody())
}

export async function extractDocumentText(
  file: string,
  ext: string,
  basePackageJson?: string
): Promise<string> {
  const info = await stat(file)
  if (info.size > MAX_ATTACHMENT_DOC_BYTES) {
    throw new Error(
      `Document must be ${Math.round(MAX_ATTACHMENT_DOC_BYTES / (1024 * 1024))} MB or smaller.`
    )
  }
  const buffer = await readFile(file)
  const raw =
    ext === '.pdf' ? await extractPdfText(buffer, basePackageJson) : await extractWordText(buffer)
  if (!raw.trim()) {
    throw new Error('No readable text was found in this document.')
  }
  return raw
}
