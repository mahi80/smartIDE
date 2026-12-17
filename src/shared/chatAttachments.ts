import type { ChatAttachment } from './types.ts'

export const MAX_CHAT_ATTACHMENTS = 4
export const MAX_ATTACHMENT_IMAGE_BYTES = 4 * 1024 * 1024
export const MAX_ATTACHMENT_DOC_BYTES = 20 * 1024 * 1024
export const MAX_ATTACHMENT_TEXT_CHARS = 24_000
export const MAX_ATTACHMENT_DOC_CHARS = 48_000
export const MAX_ATTACHMENT_ANY_BYTES = 25 * 1024 * 1024
export const NOTEBOOK_EXTENSIONS = ['.ipynb']

export const IMAGE_ATTACHMENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}

export const DOCUMENT_ATTACHMENT_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
}

export const DOCUMENT_EXTENSIONS = Object.keys(DOCUMENT_ATTACHMENT_TYPES)

export const DIAGRAM_TEXT_EXTENSIONS = [
  '.mmd',
  '.puml',
  '.plantuml',
  '.drawio',
  '.svg',
  '.md',
  '.txt',
  '.json',
  '.yaml',
  '.yml'
]

const ALLOWED_IMAGE_TYPES = new Set(Object.values(IMAGE_ATTACHMENT_TYPES))
const DOCUMENT_MEDIA_TYPES = new Set(Object.values(DOCUMENT_ATTACHMENT_TYPES))
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

export const DIAGRAM_ATTACHMENT_PROMPT = `When the user attaches an architecture or network diagram (image or source) or a document (PDF, DOC, DOCX, Markdown, TXT):
- For diagrams, read them carefully: list components, connections and data flows, external systems, trust boundaries and anything visibly unfinished or still pending.
- For documents, read the extracted text carefully: cite section headings or page numbers, pull out requirements, scope, constraints, integrations and open questions, and say when the text was truncated or a section could not be extracted.
- For Jupyter notebooks (.ipynb), use the extracted cell-by-cell text: cite cell numbers and outputs, and say when outputs were truncated.
- For any other attached file (code, config, logs, binary), use the saved file path and extracted text when present; never invent its contents when only metadata was attached.
- If asked for a BRD, design document, new requirement or plan, write the diagram and document details into the saved overlay design document with explicit requirement IDs (FR-*, NFR-*, SEC-*, EVAL-*) before calling save_design_doc, generate_design_doc, create_plan or orchestrate_build.
- Saved attachment files live under .smartide/attachments (extracted document text is saved as readable .txt files) so they can be re-read with read_file.
- For a RAG bot or document-grounded build, use knowledge/ as the project document directory for ingest (PDF, DOCX, DOC, Markdown, TXT), plan hybrid vector + keyword/BM25 search with citations and an MCP search_docs tool, and reference or ingest the saved uploads from .smartide/attachments.
- Never claim diagram or document details you cannot see; state clearly what is unreadable, truncated or missing.`

export function attachmentExtension(name: string): string {
  const clean = name.trim().toLowerCase()
  const dot = clean.lastIndexOf('.')
  return dot >= 0 ? clean.slice(dot) : ''
}

export function safeAttachmentName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'diagram'
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '')
    .slice(0, 90)
  return cleaned || 'diagram'
}

export function isNotebookAttachment(
  attachment: Pick<ChatAttachment, 'name' | 'mediaType'>
): boolean {
  return NOTEBOOK_EXTENSIONS.includes(attachmentExtension(attachment.name))
}

export function isDocumentAttachment(
  attachment: Pick<ChatAttachment, 'name' | 'mediaType'>
): boolean {
  return (
    DOCUMENT_EXTENSIONS.includes(attachmentExtension(attachment.name)) ||
    DOCUMENT_MEDIA_TYPES.has(attachment.mediaType.toLowerCase()) ||
    isNotebookAttachment(attachment)
  )
}

export function truncateAttachmentText(
  text: string,
  maxChars = MAX_ATTACHMENT_TEXT_CHARS,
  label = 'diagram text'
): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n…(${label} truncated)`
}

export function formatAttachmentSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function normalizeChatAttachments(raw: unknown): ChatAttachment[] {
  if (!Array.isArray(raw)) return []
  const out: ChatAttachment[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    if (out.length >= MAX_CHAT_ATTACHMENTS) break
    const record = item as Record<string, unknown>
    const name =
      typeof record.name === 'string' && record.name.trim()
        ? record.name.trim().slice(0, 160)
        : 'diagram'
    const mediaType =
      typeof record.mediaType === 'string' ? record.mediaType.trim().toLowerCase() : ''
    const rawPath = typeof record.path === 'string' ? record.path.trim() : ''
    const path =
      rawPath && !rawPath.includes('..') ? rawPath.slice(0, 300) : undefined
    const size =
      typeof record.size === 'number' && Number.isFinite(record.size)
        ? Math.max(0, Math.round(record.size))
        : undefined
    if (ALLOWED_IMAGE_TYPES.has(mediaType)) {
      const data = typeof record.data === 'string' ? record.data.replace(/\s+/g, '') : ''
      if (!data || !BASE64_RE.test(data)) continue
      const approxBytes = Math.floor((data.length * 3) / 4)
      if (approxBytes > MAX_ATTACHMENT_IMAGE_BYTES + 1024) continue
      out.push({ name, mediaType, data, path, size: size ?? approxBytes })
      continue
    }
    if (record.binary === true && path) {
      const safeSize = size !== undefined && size <= MAX_ATTACHMENT_ANY_BYTES ? size : undefined
      out.push({
        name,
        mediaType: mediaType || 'application/octet-stream',
        path,
        size: safeSize,
        binary: true
      })
      continue
    }
    if (typeof record.text === 'string' && record.text.trim()) {
      const document = isDocumentAttachment({ name, mediaType })
      const text = truncateAttachmentText(
        record.text,
        document ? MAX_ATTACHMENT_DOC_CHARS : MAX_ATTACHMENT_TEXT_CHARS,
        document ? 'document text' : 'diagram text'
      )
      out.push({
        name,
        mediaType: mediaType || 'text/plain',
        text,
        path,
        size: size ?? text.length
      })
    }
  }
  return out
}

export interface AttachmentMessageParts {
  notes: string[]
  inlineTexts: Array<{ name: string; path?: string; text: string; document?: boolean }>
  images: Array<{ name: string; mediaType: string; data: string }>
}

export function attachmentMessageParts(
  attachments: ReadonlyArray<ChatAttachment>
): AttachmentMessageParts {
  const notes: string[] = []
  const inlineTexts: AttachmentMessageParts['inlineTexts'] = []
  const images: AttachmentMessageParts['images'] = []
  for (const attachment of attachments) {
    const where = attachment.path ? ` (saved at ${attachment.path})` : ''
    if (attachment.data && attachment.mediaType.startsWith('image/')) {
      images.push({ name: attachment.name, mediaType: attachment.mediaType, data: attachment.data })
      notes.push(`Attached diagram image: ${attachment.name}${where}`)
    } else if (typeof attachment.text === 'string' && attachment.text.trim()) {
      if (isNotebookAttachment(attachment)) {
        inlineTexts.push({
          name: attachment.name,
          path: attachment.path,
          text: attachment.text,
          document: true
        })
        notes.push(`Attached Jupyter notebook: ${attachment.name}${where}`)
      } else if (isDocumentAttachment(attachment)) {
        inlineTexts.push({
          name: attachment.name,
          path: attachment.path,
          text: attachment.text,
          document: true
        })
        notes.push(`Attached document: ${attachment.name}${where}`)
      } else {
        inlineTexts.push({ name: attachment.name, path: attachment.path, text: attachment.text })
        const isDiagram = DIAGRAM_TEXT_EXTENSIONS.includes(attachmentExtension(attachment.name))
        notes.push(`${isDiagram ? 'Attached diagram source' : 'Attached file'}: ${attachment.name}${where}`)
      }
    } else if (attachment.binary) {
      const sizeLabel = formatAttachmentSize(attachment.size)
      notes.push(
        `Attached file: ${attachment.name}${where} (${attachment.mediaType}${sizeLabel ? `, ${sizeLabel}` : ''}; binary content was not inlined)`
      )
    }
  }
  return { notes, inlineTexts, images }
}
