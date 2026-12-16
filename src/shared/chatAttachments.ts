import type { ChatAttachment } from './types.ts'

export const MAX_CHAT_ATTACHMENTS = 4
export const MAX_ATTACHMENT_IMAGE_BYTES = 4 * 1024 * 1024
export const MAX_ATTACHMENT_TEXT_CHARS = 24_000

export const IMAGE_ATTACHMENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}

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
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

export const DIAGRAM_ATTACHMENT_PROMPT = `When the user attaches an architecture or network diagram (image or diagram source):
- Read it carefully: list components, connections and data flows, external systems, trust boundaries and anything visibly unfinished or still pending.
- If asked for a BRD, design document, new requirement or plan, write the diagram's components, flows and pending items into the saved overlay design document with explicit requirement IDs (FR-*, NFR-*, SEC-*) before calling save_design_doc, generate_design_doc, create_plan or orchestrate_build.
- Saved diagram files live under the project so text diagram sources can be re-read with read_file.
- Never claim diagram details you cannot see; state clearly what is unreadable or missing.`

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

export function truncateAttachmentText(text: string): string {
  if (text.length <= MAX_ATTACHMENT_TEXT_CHARS) return text
  return `${text.slice(0, MAX_ATTACHMENT_TEXT_CHARS)}\n…(diagram text truncated)`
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
    if (typeof record.text === 'string' && record.text.trim()) {
      const text = truncateAttachmentText(record.text)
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
  inlineTexts: Array<{ name: string; path?: string; text: string }>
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
      inlineTexts.push({ name: attachment.name, path: attachment.path, text: attachment.text })
      notes.push(`Attached diagram source: ${attachment.name}${where}`)
    }
  }
  return { notes, inlineTexts, images }
}
