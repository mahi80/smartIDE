import { randomBytes } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { dialog, type BrowserWindow } from 'electron'
import type { ChatAttachment } from '../shared/types'
import {
  DIAGRAM_TEXT_EXTENSIONS,
  IMAGE_ATTACHMENT_TYPES,
  MAX_ATTACHMENT_IMAGE_BYTES,
  MAX_CHAT_ATTACHMENTS,
  attachmentExtension,
  safeAttachmentName,
  truncateAttachmentText
} from '../shared/chatAttachments'

const TEXT_EXTENSIONS = new Set(DIAGRAM_TEXT_EXTENSIONS)
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024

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
    title: 'Attach architecture or network diagram',
    properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
    filters: [
      {
        name: 'Images and diagrams',
        extensions: [
          ...Object.keys(IMAGE_ATTACHMENT_TYPES).map((ext) => ext.slice(1)),
          ...DIAGRAM_TEXT_EXTENSIONS.map((ext) => ext.slice(1))
        ]
      },
      { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
      {
        name: 'Diagram sources',
        extensions: DIAGRAM_TEXT_EXTENSIONS.map((ext) => ext.slice(1))
      }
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
    if (TEXT_EXTENSIONS.has(ext)) {
      if (info.size > MAX_TEXT_FILE_BYTES) {
        throw new Error(`${name} is too large for a diagram source attachment (max 2 MB).`)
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
    throw new Error(
      `${name} is not a supported diagram file. Use PNG, JPG, WEBP, GIF, MMD, PUML, draw.io, SVG, Markdown, YAML or JSON.`
    )
  }
  return attachments
}
