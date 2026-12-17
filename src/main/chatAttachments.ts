import { randomBytes } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { app, dialog, type BrowserWindow } from 'electron'
import type { ChatAttachment } from '../shared/types'
import {
  DIAGRAM_TEXT_EXTENSIONS,
  DOCUMENT_ATTACHMENT_TYPES,
  DOCUMENT_EXTENSIONS,
  IMAGE_ATTACHMENT_TYPES,
  MAX_ATTACHMENT_ANY_BYTES,
  MAX_ATTACHMENT_DOC_BYTES,
  MAX_ATTACHMENT_DOC_CHARS,
  MAX_ATTACHMENT_IMAGE_BYTES,
  MAX_CHAT_ATTACHMENTS,
  NOTEBOOK_EXTENSIONS,
  attachmentExtension,
  safeAttachmentName,
  truncateAttachmentText
} from '../shared/chatAttachments'
import { notebookToText, parseNotebook } from '../shared/notebookCore'
import { extractDocumentText } from './documentText'

const TEXT_EXTENSIONS = new Set(DIAGRAM_TEXT_EXTENSIONS)
const DOCUMENT_EXTENSION_SET = new Set(DOCUMENT_EXTENSIONS)
const NOTEBOOK_EXTENSION_SET = new Set(NOTEBOOK_EXTENSIONS)
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024
const MAX_TEXT_FALLBACK_BYTES = 4 * 1024 * 1024

function looksLikeUtf8Text(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192))
  if (sample.includes(0)) return false
  let suspicious = 0
  for (const byte of sample) {
    if (byte < 7 || (byte > 13 && byte < 32 && byte !== 27)) suspicious += 1
  }
  return suspicious / Math.max(1, sample.length) < 0.02
}

async function storeAttachment(
  dir: string | null,
  name: string,
  content: Buffer | string
): Promise<string | undefined> {
  if (!dir) return undefined
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${randomBytes(2).toString('hex')}`
    const target = join(dir, `${stem}${suffix}${ext}`)
    try {
      await writeFile(target, content, { flag: 'wx' })
      return `.smartide/attachments/${basename(target)}`
    } catch {
      /* try another name */
    }
  }
  const fallback = join(dir, `${stem}-${Date.now()}${ext}`)
  await writeFile(fallback, content)
  return `.smartide/attachments/${basename(fallback)}`
}

export async function pickChatAttachments(
  parent: BrowserWindow | null,
  requestedRoot: unknown
): Promise<ChatAttachment[]> {
  const options = {
    title: 'Attach diagram or document',
    properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
    filters: [
      {
        name: 'Images, diagrams and documents',
        extensions: [
          ...Object.keys(IMAGE_ATTACHMENT_TYPES).map((ext) => ext.slice(1)),
          ...DIAGRAM_TEXT_EXTENSIONS.map((ext) => ext.slice(1)),
          ...DOCUMENT_EXTENSIONS.map((ext) => ext.slice(1))
        ]
      },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
      {
        name: 'Diagram sources',
        extensions: DIAGRAM_TEXT_EXTENSIONS.map((ext) => ext.slice(1))
      },
      { name: 'Documents', extensions: DOCUMENT_EXTENSIONS.map((ext) => ext.slice(1)) },
      { name: 'Notebooks', extensions: ['ipynb'] },
      { name: 'All files', extensions: ['*'] }
    ]
  }
  const picked = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (picked.canceled || !picked.filePaths.length) return []

  const root =
    typeof requestedRoot === 'string' && requestedRoot.trim()
      ? resolve(requestedRoot.trim())
      : null
  let storeDir: string | null = null
  if (root) {
    const info = await stat(root).catch(() => null)
    if (info?.isDirectory()) {
      storeDir = join(root, '.smartide', 'attachments')
      await mkdir(storeDir, { recursive: true }).catch(() => {
        storeDir = null
      })
    }
  }

  const appPackageJson = join(app.getAppPath(), 'package.json')
  const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14)
  const attachments: ChatAttachment[] = []
  for (const file of picked.filePaths.slice(0, MAX_CHAT_ATTACHMENTS)) {
    const name = basename(file)
    const ext = attachmentExtension(name)
    const info = await stat(file).catch(() => null)
    if (!info?.isFile()) continue
    const storedName = `${stamp}-${safeAttachmentName(name)}`
    const imageType = IMAGE_ATTACHMENT_TYPES[ext]
    if (imageType) {
      if (info.size > MAX_ATTACHMENT_IMAGE_BYTES) {
        throw new Error(
          `${name} is ${(info.size / (1024 * 1024)).toFixed(1)} MB; image attachments must be ${Math.round(
            MAX_ATTACHMENT_IMAGE_BYTES / (1024 * 1024)
          )} MB or smaller.`
        )
      }
      const buffer = await readFile(file)
      const storedPath = await storeAttachment(storeDir, storedName, buffer).catch(() => undefined)
      attachments.push({
        name,
        mediaType: imageType,
        data: buffer.toString('base64'),
        path: storedPath,
        size: buffer.length
      })
      continue
    }
    if (DOCUMENT_EXTENSION_SET.has(ext)) {
      if (info.size > MAX_ATTACHMENT_DOC_BYTES) {
        throw new Error(
          `${name} is ${(info.size / (1024 * 1024)).toFixed(1)} MB; document attachments must be ${Math.round(
            MAX_ATTACHMENT_DOC_BYTES / (1024 * 1024)
          )} MB or smaller.`
        )
      }
      let raw: string
      try {
        raw = await extractDocumentText(file, ext, appPackageJson)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(`${name}: could not extract document text (${reason})`)
      }
      const buffer = await readFile(file)
      // Keep the original for RAG ingestion and save readable extracted text for read_file.
      await storeAttachment(storeDir, storedName, buffer).catch(() => undefined)
      const text = truncateAttachmentText(raw, MAX_ATTACHMENT_DOC_CHARS, 'document text')
      const storedText = await storeAttachment(storeDir, `${storedName}.txt`, text).catch(
        () => undefined
      )
      attachments.push({
        name,
        mediaType: DOCUMENT_ATTACHMENT_TYPES[ext],
        text,
        path: storedText,
        size: info.size
      })
      continue
    }
    if (NOTEBOOK_EXTENSION_SET.has(ext)) {
      if (info.size > MAX_ATTACHMENT_DOC_BYTES) {
        throw new Error(
          `${name} is ${(info.size / (1024 * 1024)).toFixed(1)} MB; notebook attachments must be ${Math.round(
            MAX_ATTACHMENT_DOC_BYTES / (1024 * 1024)
          )} MB or smaller.`
        )
      }
      const raw = await readFile(file, 'utf8')
      let text: string
      try {
        text = truncateAttachmentText(notebookToText(parseNotebook(raw)), MAX_ATTACHMENT_DOC_CHARS, 'notebook text')
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(`${name}: could not read notebook (${reason})`)
      }
      await storeAttachment(storeDir, storedName, raw).catch(() => undefined)
      const storedText = await storeAttachment(storeDir, `${storedName}.txt`, text).catch(() => undefined)
      attachments.push({
        name,
        mediaType: 'application/x-ipynb+json',
        text,
        path: storedText,
        size: info.size
      })
      continue
    }
    if (TEXT_EXTENSIONS.has(ext)) {
      if (info.size > MAX_TEXT_FILE_BYTES) {
        throw new Error(`${name} is too large for a text diagram attachment (max 2 MB).`)
      }
      const raw = await readFile(file, 'utf8')
      const text = truncateAttachmentText(raw)
      const storedPath = await storeAttachment(storeDir, storedName, text).catch(() => undefined)
      attachments.push({
        name,
        mediaType: 'text/plain',
        text,
        path: storedPath,
        size: info.size
      })
      continue
    }
    if (info.size > MAX_ATTACHMENT_ANY_BYTES) {
      throw new Error(
        `${name} is ${(info.size / (1024 * 1024)).toFixed(1)} MB; attachments must be ${Math.round(
          MAX_ATTACHMENT_ANY_BYTES / (1024 * 1024)
        )} MB or smaller.`
      )
    }
    const buffer = await readFile(file)
    if (info.size <= MAX_TEXT_FALLBACK_BYTES && looksLikeUtf8Text(buffer)) {
      const text = truncateAttachmentText(buffer.toString('utf8'))
      const storedPath = await storeAttachment(storeDir, storedName, text).catch(() => undefined)
      attachments.push({
        name,
        mediaType: 'text/plain',
        text,
        path: storedPath,
        size: info.size
      })
      continue
    }
    const storedBinary = await storeAttachment(storeDir, storedName, buffer).catch(() => undefined)
    attachments.push({
      name,
      mediaType: 'application/octet-stream',
      path: storedBinary,
      size: info.size,
      binary: true
    })
  }
  return attachments
}
