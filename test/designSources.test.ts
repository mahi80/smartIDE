import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_DESIGN_SOURCES,
  MAX_DESIGN_SOURCE_CHARS,
  MAX_DESIGN_SOURCES_TOTAL_CHARS,
  cleanDesignSourceText,
  formatDesignSourcesForPrompt,
  normalizeDesignSources,
  stripHtmlToText,
  toDesignSourceInfos
} from '../src/shared/designSources.ts'

test('normalizes and truncates uploaded design sources', () => {
  const long = 'x'.repeat(MAX_DESIGN_SOURCE_CHARS + 250)
  const sources = normalizeDesignSources([
    { id: 'a', name: '  BRD.md  ', text: '  Goal: underwriting  \r\n\r\n\r\nFR-40 Manual review.  ', ocr: false },
    { id: 'b', name: 'C:\\docs\\scan.pdf', text: long, ocr: true },
    { id: 'c', name: 'empty.txt', text: '   ' },
    { id: 'd', name: 'notes.eml', text: 'NFR-40 latency under 300 ms.' }
  ])
  assert.equal(sources.length, 3)
  assert.deepEqual(sources[0], {
    id: 'a',
    name: 'BRD.md',
    text: 'Goal: underwriting\n\nFR-40 Manual review.',
    chars: 40,
    truncated: false,
    ocr: false
  })
  assert.equal(sources[1].name, 'scan.pdf')
  assert.equal(sources[1].chars, MAX_DESIGN_SOURCE_CHARS)
  assert.equal(sources[1].ocr, true)
  assert.equal(sources[1].truncated, true)
  assert.equal(sources[2].truncated, false)
  assert.deepEqual(
    toDesignSourceInfos(sources).map((info) => info.name),
    ['BRD.md', 'scan.pdf', 'notes.eml']
  )
  assert.ok(toDesignSourceInfos(sources).every((info) => !('text' in info)))
})

test('caps the number of sources and the total characters', () => {
  const many = Array.from({ length: MAX_DESIGN_SOURCES + 3 }, (_, index) => ({
    id: `s${index}`,
    name: `doc-${index}.txt`,
    text: 'Requirement '.repeat(10)
  }))
  assert.equal(normalizeDesignSources(many).length, MAX_DESIGN_SOURCES)

  const chunk = 'y'.repeat(MAX_DESIGN_SOURCE_CHARS)
  const two = normalizeDesignSources([
    { id: '1', name: 'one.txt', text: chunk },
    { id: '2', name: 'two.txt', text: chunk },
    { id: '3', name: 'three.txt', text: chunk }
  ])
  assert.equal(two.length, 2)
  assert.equal(two[0].chars, MAX_DESIGN_SOURCE_CHARS)
  assert.equal(two[1].chars, MAX_DESIGN_SOURCE_CHARS)
  assert.equal(two.reduce((sum, source) => sum + source.chars, 0), MAX_DESIGN_SOURCES_TOTAL_CHARS)

  const part = 'z'.repeat(25_000)
  const trimmed = normalizeDesignSources([
    { id: '1', name: 'one.txt', text: part },
    { id: '2', name: 'two.txt', text: part },
    { id: '3', name: 'three.txt', text: part }
  ])
  assert.equal(trimmed.length, 3)
  assert.equal(trimmed[2].chars, 10_000)
  assert.equal(trimmed[2].truncated, true)
  assert.equal(trimmed.reduce((sum, source) => sum + source.chars, 0), MAX_DESIGN_SOURCES_TOTAL_CHARS)
  assert.ok(normalizeDesignSources('not an array').length === 0)
})

test('keeps ids unique when uploaded sources collide', () => {
  const sources = normalizeDesignSources([
    { id: 'dup', name: 'a.txt', text: 'first requirement' },
    { id: 'dup', name: 'b.txt', text: 'second requirement' }
  ])
  assert.deepEqual(
    sources.map((source) => source.id),
    ['dup', 'dup-2']
  )
})

test('cleans text and strips HTML uploads down to readable content', () => {
  assert.equal(cleanDesignSourceText('a\r\n\r\n\r\n\r\nb\u0000  \n'), 'a\n\nb')
  assert.equal(
    stripHtmlToText(
      '<html><head><style>p{color:red}</style><script>alert(1)</script></head><body><h1>BRD &amp; Scope</h1><p>FR-1 &lt;upload&gt; cards</p></body></html>'
    ).trim(),
    'BRD & Scope\nFR-1 <upload> cards'
  )
})

test('formats attached sources for the plan prompt', () => {
  assert.equal(formatDesignSourcesForPrompt([]), '')
  const block = formatDesignSourcesForPrompt([
    {
      id: 'a',
      name: 'BRD.pdf',
      text: 'FR-40 Manual review under 600.',
      chars: 30,
      truncated: true,
      ocr: true
    }
  ])
  assert.match(block, /Attached source documents/)
  assert.match(block, /do not design a utility that merely reads or checks the file/i)
  assert.match(block, /FR-4, FR-5/)
  assert.match(block, /NFR-5/)
  assert.match(block, /### BRD\.pdf \(30 chars, truncated, OCR\)/)
  assert.ok(block.endsWith('FR-40 Manual review under 600.'))
})
