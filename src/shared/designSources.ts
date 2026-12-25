import type { DesignSource, DesignSourceInfo } from './types.ts'

export const MAX_DESIGN_SOURCES = 8
export const MAX_DESIGN_SOURCE_CHARS = 30_000
export const MAX_DESIGN_SOURCES_TOTAL_CHARS = 60_000

export const DESIGN_SOURCE_DOC_EXTENSIONS = ['.pdf', '.doc', '.docx']

export const DESIGN_SOURCE_TEXT_EXTENSIONS = [
  '.md',
  '.markdown',
  '.txt',
  '.eml',
  '.vtt',
  '.srt',
  '.csv',
  '.json',
  '.yaml',
  '.yml',
  '.html',
  '.htm',
  '.log'
]

export const DESIGN_SOURCE_IMAGE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.bmp',
  '.tiff',
  '.tif',
  '.gif'
]

export const DESIGN_SOURCE_EXTENSIONS = [
  ...DESIGN_SOURCE_DOC_EXTENSIONS,
  ...DESIGN_SOURCE_TEXT_EXTENSIONS,
  ...DESIGN_SOURCE_IMAGE_EXTENSIONS
]

export function cleanDesignSourceText(raw: string): string {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function stripHtmlToText(html: string): string {
  return String(html ?? '')
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|table|ul|ol|blockquote|pre|td|th)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
}

export function normalizeDesignSources(raw: unknown): DesignSource[] {
  if (!Array.isArray(raw)) return []
  const out: DesignSource[] = []
  const ids = new Set<string>()
  let total = 0
  for (const item of raw) {
    if (out.length >= MAX_DESIGN_SOURCES) break
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const rawText = typeof record.text === 'string' ? cleanDesignSourceText(record.text) : ''
    if (!rawText) continue
    const remaining = MAX_DESIGN_SOURCES_TOTAL_CHARS - total
    if (remaining < 500) break
    let text = rawText
    let truncated = record.truncated === true
    if (text.length > MAX_DESIGN_SOURCE_CHARS) {
      text = text.slice(0, MAX_DESIGN_SOURCE_CHARS).trimEnd()
      truncated = true
    }
    if (text.length > remaining) {
      text = text.slice(0, remaining).trimEnd()
      truncated = true
    }
    if (!text) continue
    const rawName = typeof record.name === 'string' ? record.name.trim() : ''
    const leaf = rawName ? (rawName.replace(/[\\/]/g, '/').split('/').pop() ?? '') : ''
    const name = leaf.slice(0, 160) || 'Source'
    let id =
      typeof record.id === 'string' && record.id.trim()
        ? record.id.trim().slice(0, 80)
        : `src-${out.length + 1}`
    while (ids.has(id)) id = `${id}-${out.length + 1}`
    ids.add(id)
    out.push({
      id,
      name,
      text,
      chars: text.length,
      truncated,
      ocr: record.ocr === true
    })
    total += text.length
  }
  return out
}

export function toDesignSourceInfos(sources: ReadonlyArray<DesignSource>): DesignSourceInfo[] {
  return sources.map(({ id, name, chars, truncated, ocr }) => ({
    id,
    name,
    chars,
    truncated,
    ocr
  }))
}

export interface DesignSourcesPromptOptions {
  frSection?: number
  nfrSection?: number
  nfrCount?: number
}

export function formatDesignSourcesForPrompt(
  sources: ReadonlyArray<DesignSource>,
  options: DesignSourcesPromptOptions = {}
): string {
  if (!sources.length) return ''
  const frSection = options.frSection ?? 12
  const nfrSection = options.nfrSection ?? 13
  const nfrCount = options.nfrCount ?? 4
  const blocks = sources
    .map(
      (source) =>
        `### ${source.name} (${source.chars.toLocaleString('en-US')} chars${source.truncated ? ', truncated' : ''}${source.ocr ? ', OCR' : ''})\n${source.text}`
    )
    .join('\n\n')
  return `Attached source documents (BRD, emails, meeting notes, transcripts) and workspace files referenced by the prompt. Treat them as primary requirement sources alongside the project prompt. Extract every requirement, constraint, actor, data field, integration and non-functional target they contain and carry them through the design document: map them into the numbered requirement sections ${frSection} and ${nfrSection}, keeping the template FR-1..FR-3 and NFR-1..NFR-${nfrCount} lines and appending FR-4, FR-5, ... and NFR-${nfrCount + 1}, ... when the sources need more. Cite the source name in brackets where useful. If the project prompt only asks to read, check or use one of these files (for example "check task.md"), the file contents are the actual project requirements to design for; summarize that actual ask under "### Ask interpretation" and do not design a utility that merely reads or checks the file. Follow the supplied data format: when a prepared corpus is supplied (for example JSONL such as data/corpus.jsonl), make that the primary ingestion path and do not require PDF/DOCX loaders unless those formats are supplied or requested. Include a concrete working slice with fixtures/mocks and run instructions derived from the brief, and do not invent precise numeric targets as facts (mark them as proposed targets or assumptions). Do not invent unrelated product requirements that are absent from both the project prompt and these sources; template-driven enterprise defaults must be marked as assumptions or optional hardening.\n\n${blocks}`
}
