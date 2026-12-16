import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_ATTACHMENT_TEXT_CHARS,
  MAX_CHAT_ATTACHMENTS,
  attachmentMessageParts,
  formatAttachmentSize,
  normalizeChatAttachments,
  safeAttachmentName,
  truncateAttachmentText
} from '../src/shared/chatAttachments.ts'

test('normalizeChatAttachments keeps valid images and text diagram sources', () => {
  const base64 = 'iVBORw0KGgo='
  const normalized = normalizeChatAttachments([
    {
      name: 'arch.png',
      mediaType: 'IMAGE/PNG',
      data: base64,
      path: '.smartide/attachments/arch.png',
      size: 2048
    },
    {
      name: 'flow.mmd',
      mediaType: 'text/plain',
      text: 'graph TD\n  A --> B',
      path: '.smartide/attachments/flow.mmd'
    },
    null,
    'nope'
  ])
  assert.equal(normalized.length, 2)
  assert.deepEqual(normalized[0], {
    name: 'arch.png',
    mediaType: 'image/png',
    data: base64,
    path: '.smartide/attachments/arch.png',
    size: 2048
  })
  assert.equal(normalized[1].text, 'graph TD\n  A --> B')
  assert.equal(normalized[1].size, 'graph TD\n  A --> B'.length)
})

test('normalizeChatAttachments rejects invalid images, unsafe paths and caps count', () => {
  assert.deepEqual(normalizeChatAttachments('nope'), [])
  const rejected = normalizeChatAttachments([
    { name: 'bad.svg', mediaType: 'image/svg+xml', data: 'PHN2Zz4=' },
    { name: 'bad.png', mediaType: 'image/png', data: 'not base64!' },
    { name: 'empty.png', mediaType: 'image/png', data: '' }
  ])
  assert.deepEqual(rejected, [])

  const oversized = normalizeChatAttachments([
    {
      name: 'huge.png',
      mediaType: 'image/png',
      data: 'A'.repeat(Math.ceil(((4 * 1024 * 1024 + 4096) * 4) / 3))
    }
  ])
  assert.deepEqual(oversized, [])

  const [withTraversal] = normalizeChatAttachments([
    { name: 'notes.md', mediaType: 'text/markdown', text: 'diagram', path: '../secrets/notes.md' }
  ])
  assert.equal(withTraversal.path, undefined)

  const many = normalizeChatAttachments(
    Array.from({ length: 7 }, (_, index) => ({
      name: `d${index}.txt`,
      mediaType: 'text/plain',
      text: `diagram ${index}`
    }))
  )
  assert.equal(many.length, MAX_CHAT_ATTACHMENTS)
  assert.equal(many[0].name, 'd0.txt')
  assert.equal(many[3].name, 'd3.txt')
})

test('normalizeChatAttachments truncates long diagram text', () => {
  const long = 'x'.repeat(MAX_ATTACHMENT_TEXT_CHARS + 500)
  const [attachment] = normalizeChatAttachments([{ name: 'big.drawio', mediaType: 'text/plain', text: long }])
  assert.equal(attachment.text?.length, MAX_ATTACHMENT_TEXT_CHARS + '\n…(diagram text truncated)'.length)
  assert.ok(attachment.text?.endsWith('…(diagram text truncated)'))
  assert.equal(truncateAttachmentText('short'), 'short')
})

test('attachmentMessageParts separates notes, inline sources and vision images', () => {
  const parts = attachmentMessageParts([
    {
      name: 'arch.png',
      mediaType: 'image/png',
      data: 'AAAA',
      path: '.smartide/attachments/arch.png'
    },
    {
      name: 'flow.mmd',
      mediaType: 'text/plain',
      text: 'graph TD\nA-->B',
      path: '.smartide/attachments/flow.mmd'
    },
    { name: 'no-path.md', mediaType: 'text/plain', text: 'flow' }
  ])
  assert.deepEqual(parts.notes, [
    'Attached diagram image: arch.png (saved at .smartide/attachments/arch.png)',
    'Attached diagram source: flow.mmd (saved at .smartide/attachments/flow.mmd)',
    'Attached diagram source: no-path.md'
  ])
  assert.deepEqual(parts.images, [{ name: 'arch.png', mediaType: 'image/png', data: 'AAAA' }])
  assert.deepEqual(parts.inlineTexts, [
    { name: 'flow.mmd', path: '.smartide/attachments/flow.mmd', text: 'graph TD\nA-->B' },
    { name: 'no-path.md', path: undefined, text: 'flow' }
  ])
})

test('attachment helpers sanitize names and format sizes', () => {
  assert.equal(safeAttachmentName('C:\\tmp\\My Arch (v2)!.png'), 'My-Arch-v2-.png')
  assert.equal(safeAttachmentName('../../evil'), 'evil')
  assert.equal(safeAttachmentName('...'), 'diagram')
  assert.equal(safeAttachmentName(''), 'diagram')
  assert.equal(safeAttachmentName('a'.repeat(120)).length, 90)
  assert.equal(formatAttachmentSize(undefined), '')
  assert.equal(formatAttachmentSize(0), '')
  assert.equal(formatAttachmentSize(512), '512 B')
  assert.equal(formatAttachmentSize(2048), '2 KB')
  assert.equal(formatAttachmentSize(3 * 1024 * 1024), '3.0 MB')
})
