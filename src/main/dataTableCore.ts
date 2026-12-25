import { createHash } from 'node:crypto'
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { DataTablePage } from '../shared/types'

const INDEX_VERSION = 1
const CHUNK_SIZE = 1024 * 1024
const COLUMN_SAMPLE_ROWS = 2000
const MAX_COLUMNS = 256
const MAX_CELL_CHARS = 400
const DEFAULT_PAGE_SIZE = 500
const MAX_PAGE_SIZE = 5000
const OFFSET_BYTES = 8
const OFFSET_BATCH = 8192

interface TableMeta {
  version: number
  kind: 'csv' | 'jsonl'
  size: number
  mtimeMs: number
  rows: number
  columns: string[]
  header: string[]
  delimiter?: string
  skipped: number
}

interface CsvRecord {
  offset: number
  raw: Buffer | null
  fields: number
}

type CaptureFn = (recordIndex: number) => boolean

export function tableKind(path: string): 'csv' | 'jsonl' | null {
  if (/\.(jsonl|ndjson)$/i.test(path)) return 'jsonl'
  if (/\.(csv|tsv|tab)$/i.test(path)) return 'csv'
  return null
}

function delimiterForPath(path: string): string {
  return /\.(tsv|tab)$/i.test(path) ? '\t' : ','
}

export function parseCsvFields(text: string, delimiter = ','): string[] {
  const fields: string[] = []
  let field = ''
  let inQuotes = false
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"' && field === '') {
      inQuotes = true
      continue
    }
    if (ch === delimiter) {
      fields.push(field)
      field = ''
      continue
    }
    field += ch
  }
  fields.push(field)
  return fields
}

function cleanCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  let text: string
  if (typeof value === 'string') text = value
  else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    text = String(value)
  } else {
    try {
      text = JSON.stringify(value) ?? ''
    } catch {
      text = String(value)
    }
  }
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text
}

function addColumn(columns: string[], seen: Set<string>, key: string): void {
  if (seen.has(key) || columns.length >= MAX_COLUMNS) return
  seen.add(key)
  columns.push(key)
}

function linesFromJson(line: string, columns: string[], seen: Set<string>): string[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const value = parsed as Record<string, unknown>
    for (const key of Object.keys(value)) addColumn(columns, seen, key)
    return columns.map((column) =>
      Object.prototype.hasOwnProperty.call(value, column) ? cleanCell(value[column]) : ''
    )
  }
  addColumn(columns, seen, 'value')
  return columns.map((column) => (column === 'value' ? cleanCell(parsed) : ''))
}

function looksLikeJsonStart(byte: number): boolean {
  return (
    byte === 0x7b ||
    byte === 0x5b ||
    byte === 0x22 ||
    byte === 0x2d ||
    byte === 0x74 ||
    byte === 0x66 ||
    byte === 0x6e ||
    (byte >= 0x30 && byte <= 0x39)
  )
}

function plausibleJsonHead(head: string, first: number): boolean {
  if (!looksLikeJsonStart(first)) return false
  if (first === 0x6e) return /^null(?:[^A-Za-z0-9_$]|$)/.test(head)
  if (first === 0x74) return /^true(?:[^A-Za-z0-9_$]|$)/.test(head)
  if (first === 0x66) return /^false(?:[^A-Za-z0-9_$]|$)/.test(head)
  return true
}

async function* scanCsv(
  file: string,
  startOffset: number,
  delimiter: number,
  capture: CaptureFn
): AsyncGenerator<CsvRecord> {
  const handle = await open(file, 'r')
  try {
    const chunk = Buffer.allocUnsafe(CHUNK_SIZE)
    let position = startOffset
    let inQuotes = false
    let pendingQuote = false
    let fieldEmpty = true
    let skipLF = false
    let recordActive = false
    let recordCapturing = false
    let recordStart = 0
    let fieldCount = 1
    let recordIndex = 0
    let parts: Buffer[] = []

    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, CHUNK_SIZE, position)
      if (!bytesRead) break
      const data = chunk.subarray(0, bytesRead)
      let chunkCaptureStart = recordActive && recordCapturing ? 0 : -1

      for (let i = 0; i < bytesRead; i += 1) {
        const byte = data[i]
        const abs = position + i

        if (!recordActive) {
          if (skipLF) {
            skipLF = false
            if (byte === 0x0a) continue
          }
          if (byte === 0x0a || byte === 0x0d) {
            if (byte === 0x0d) skipLF = true
            continue
          }
          recordActive = true
          recordStart = abs
          recordCapturing = capture(recordIndex)
          chunkCaptureStart = recordCapturing ? i : -1
          fieldCount = 1
          fieldEmpty = true
          inQuotes = false
          pendingQuote = false
          parts = []
        }

        if (pendingQuote) {
          pendingQuote = false
          if (byte === 0x22) continue
          inQuotes = false
        }

        if (inQuotes) {
          if (byte === 0x22) pendingQuote = true
          continue
        }

        if (byte === 0x22 && fieldEmpty) {
          inQuotes = true
          fieldEmpty = false
          continue
        }
        if (byte === delimiter) {
          fieldCount += 1
          fieldEmpty = true
          continue
        }
        if (byte === 0x0a || byte === 0x0d) {
          if (recordCapturing && chunkCaptureStart >= 0 && i > chunkCaptureStart) {
            parts.push(Buffer.from(data.subarray(chunkCaptureStart, i)))
          }
          const raw = recordCapturing ? (parts.length ? Buffer.concat(parts) : Buffer.alloc(0)) : null
          yield { offset: recordStart, raw, fields: fieldCount }
          recordIndex += 1
          recordActive = false
          recordCapturing = false
          parts = []
          inQuotes = false
          pendingQuote = false
          chunkCaptureStart = -1
          if (byte === 0x0d) skipLF = true
          continue
        }
        fieldEmpty = false
      }

      if (recordActive && recordCapturing && chunkCaptureStart >= 0 && chunkCaptureStart < bytesRead) {
        parts.push(Buffer.from(data.subarray(chunkCaptureStart)))
      }
      position += bytesRead
    }

    if (recordActive) {
      const raw = recordCapturing ? (parts.length ? Buffer.concat(parts) : Buffer.alloc(0)) : null
      yield { offset: recordStart, raw, fields: fieldCount }
    }
  } finally {
    await handle.close()
  }
}

interface JsonlLine {
  offset: number
  raw: Buffer | null
}

async function* scanJsonl(file: string, capture: CaptureFn): AsyncGenerator<JsonlLine> {
  const handle = await open(file, 'r')
  try {
    const chunk = Buffer.allocUnsafe(CHUNK_SIZE)
    let position = 0
    let lineStarted = false
    let lineCapturing = false
    let lineStart = 0
    let lineLength = 0
    let hasContent = false
    let firstNonSpace = -1
    let lineHead = ''
    let lineIndex = 0
    let parts: Buffer[] = []
    let firstChunk = true

    while (true) {
      const { bytesRead } = await handle.read(chunk, 0, CHUNK_SIZE, position)
      if (!bytesRead) break
      const data = chunk.subarray(0, bytesRead)
      let startIndex = 0
      if (firstChunk && bytesRead >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
        startIndex = 3
      }
      firstChunk = false
      let chunkCaptureStart = lineStarted && lineCapturing ? 0 : -1

      for (let i = startIndex; i < bytesRead; i += 1) {
        const byte = data[i]
        const abs = position + i
        if (!lineStarted) {
          lineStarted = true
          lineStart = abs
          lineLength = 0
          hasContent = false
          firstNonSpace = -1
          lineHead = ''
          lineCapturing = capture(lineIndex)
          chunkCaptureStart = lineCapturing ? i : -1
          parts = []
        }
        if (byte === 0x0a) {
          if (lineCapturing && chunkCaptureStart >= 0 && i > chunkCaptureStart) {
            parts.push(Buffer.from(data.subarray(chunkCaptureStart, i)))
          }
          if (hasContent && plausibleJsonHead(lineHead, firstNonSpace)) {
            const raw = lineCapturing ? (parts.length ? Buffer.concat(parts) : Buffer.alloc(0)) : null
            yield { offset: lineStart, raw }
            lineIndex += 1
          }
          lineStarted = false
          lineCapturing = false
          lineLength = 0
          hasContent = false
          firstNonSpace = -1
          lineHead = ''
          parts = []
          chunkCaptureStart = -1
          continue
        }
        lineLength += 1
        if (!hasContent) {
          if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0d && byte !== 0x0c) {
            hasContent = true
            firstNonSpace = byte
            lineHead = String.fromCharCode(byte)
          }
        } else if (lineHead.length < 8) {
          lineHead += String.fromCharCode(byte)
        }
      }

      if (lineStarted && lineCapturing && chunkCaptureStart >= 0 && chunkCaptureStart < bytesRead) {
        parts.push(Buffer.from(data.subarray(chunkCaptureStart)))
      }
      position += bytesRead
    }

    if (lineStarted && hasContent && plausibleJsonHead(lineHead, firstNonSpace)) {
      const raw = lineCapturing ? (parts.length ? Buffer.concat(parts) : Buffer.alloc(0)) : null
      yield { offset: lineStart, raw }
    }
  } finally {
    await handle.close()
  }
}

function indexPathFor(indexDir: string, file: string, info: { size: number; mtimeMs: number }, kind: string): string {
  const key = createHash('sha1').update(resolve(file).toLowerCase()).digest('hex').slice(0, 20)
  return resolve(indexDir, `${key}-${kind}-${info.size}-${Math.trunc(info.mtimeMs)}.idx`)
}

async function readMeta(metaPath: string): Promise<TableMeta | null> {
  try {
    const parsed = JSON.parse(await readFile(metaPath, 'utf8')) as TableMeta
    if (
      parsed?.version !== INDEX_VERSION ||
      typeof parsed.rows !== 'number' ||
      !Array.isArray(parsed.columns) ||
      !Array.isArray(parsed.header)
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

class OffsetWriter {
  private batch = Buffer.alloc(OFFSET_BATCH * OFFSET_BYTES)
  private count = 0
  private position = 0
  private handle: Awaited<ReturnType<typeof open>>

  constructor(handle: Awaited<ReturnType<typeof open>>) {
    this.handle = handle
  }

  async add(offset: number): Promise<void> {
    this.batch.writeBigUInt64LE(BigInt(offset), this.count * OFFSET_BYTES)
    this.count += 1
    if (this.count >= OFFSET_BATCH) await this.flush()
  }

  async flush(): Promise<void> {
    if (!this.count) return
    const length = this.count * OFFSET_BYTES
    await this.handle.write(this.batch, 0, length, this.position)
    this.position += length
    this.count = 0
  }
}

const building = new Map<string, Promise<{ meta: TableMeta; indexFile: string }>>()

async function ensureTableIndex(
  file: string,
  indexDir: string,
  kind: 'csv' | 'jsonl'
): Promise<{ meta: TableMeta; indexFile: string }> {
  const info = await stat(file)
  if (!info.isFile()) throw new Error('The selected path is not a file.')
  const indexFile = indexPathFor(indexDir, file, info, kind)
  const metaPath = `${indexFile}.json`
  const existing = await readMeta(metaPath)
  if (
    existing &&
    existing.kind === kind &&
    existing.size === info.size &&
    existing.mtimeMs === info.mtimeMs
  ) {
    try {
      const indexInfo = await stat(indexFile)
      if (indexInfo.isFile() && indexInfo.size >= existing.rows * OFFSET_BYTES) {
        return { meta: existing, indexFile }
      }
    } catch {
      /* rebuild below */
    }
  }

  const running = building.get(indexFile)
  if (running) return running
  const task = buildTableIndex(file, indexDir, indexFile, metaPath, kind, info)
  building.set(indexFile, task)
  try {
    return await task
  } finally {
    building.delete(indexFile)
  }
}

async function buildTableIndex(
  file: string,
  indexDir: string,
  indexFile: string,
  metaPath: string,
  kind: 'csv' | 'jsonl',
  info: { size: number; mtimeMs: number }
): Promise<{ meta: TableMeta; indexFile: string }> {
  await mkdir(indexDir, { recursive: true })
  const tempIndex = `${indexFile}.${process.pid}.${Date.now()}.tmp`
  const tempMeta = `${metaPath}.${process.pid}.${Date.now()}.tmp`
  const indexHandle = await open(tempIndex, 'w')
  const writer = new OffsetWriter(indexHandle)
  try {
    let rows = 0
    let skipped = 0
    let columns: string[] = []
    let header: string[] = []
    const columnSet = new Set<string>()
    let delimiter: string | undefined

    if (kind === 'jsonl') {
      for await (const line of scanJsonl(file, (recordIndex) => recordIndex < COLUMN_SAMPLE_ROWS)) {
        await writer.add(line.offset)
        rows += 1
        if (line.raw) {
          const parsed = linesFromJson(line.raw.toString('utf8').trim(), columns, columnSet)
          if (!parsed) {
            /* columns are sampled from the first valid records */
          }
        }
      }
    } else {
      delimiter = delimiterForPath(file)
      const delimiterByte = delimiter.charCodeAt(0)
      let maxColumns = 0
      let recordIndex = 0
      for await (const record of scanCsv(file, 0, delimiterByte, (index) => index === 0)) {
        if (recordIndex === 0 && record.raw) {
          header = parseCsvFields(record.raw.toString('utf8').replace(/^\uFEFF/, ''), delimiter)
          maxColumns = Math.min(MAX_COLUMNS, Math.max(maxColumns, header.length))
        } else {
          await writer.add(record.offset)
          rows += 1
          maxColumns = Math.min(MAX_COLUMNS, Math.max(maxColumns, record.fields))
        }
        recordIndex += 1
      }
      if (maxColumns > 0) {
        if (header.length > maxColumns) header = header.slice(0, maxColumns)
        columns = Array.from({ length: maxColumns }, (_, index) => header[index] ?? `column ${index + 1}`)
        while (header.length < maxColumns) header.push('')
      }
    }

    await writer.flush()
    await indexHandle.close()
    const meta: TableMeta = {
      version: INDEX_VERSION,
      kind,
      size: info.size,
      mtimeMs: info.mtimeMs,
      rows,
      columns,
      header: kind === 'csv' ? header : columns,
      ...(delimiter ? { delimiter } : {}),
      skipped
    }
    await writeFile(tempMeta, JSON.stringify(meta), 'utf8')
    await rename(tempIndex, indexFile)
    await rename(tempMeta, metaPath)
    return { meta, indexFile }
  } catch (error) {
    await indexHandle.close().catch(() => undefined)
    await unlink(tempIndex).catch(() => undefined)
    await unlink(tempMeta).catch(() => undefined)
    throw error
  }
}

async function readOffsetAt(indexFile: string, rowIndex: number): Promise<number> {
  const handle = await open(indexFile, 'r')
  try {
    const buffer = Buffer.allocUnsafe(OFFSET_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, OFFSET_BYTES, rowIndex * OFFSET_BYTES)
    if (bytesRead < OFFSET_BYTES) throw new Error('The table index is incomplete. Reopen the file.')
    return Number(buffer.readBigUInt64LE(0))
  } finally {
    await handle.close()
  }
}

async function readJsonlPageRows(
  file: string,
  columns: string[],
  startOffset: number,
  limit: number
): Promise<string[][]> {
  const rows: string[][] = []
  let position = startOffset
  let carry = ''
  const decoder = new StringDecoder('utf8')
  const handle = await open(file, 'r')
  const pushLine = (rawLine: string): void => {
    if (rows.length >= limit) return
    const line = rawLine.replace(/\r$/, '').trim()
    if (!line) return
    const parsed = linesFromJson(line, columns, new Set(columns))
    if (parsed) {
      while (parsed.length < columns.length) parsed.push('')
      rows.push(parsed.slice(0, Math.max(columns.length, 1)))
    } else {
      rows.push(columns.map((_, index) => (index === 0 ? '(invalid JSON)' : '')))
    }
  }
  try {
    const chunk = Buffer.allocUnsafe(CHUNK_SIZE)
    while (rows.length < limit) {
      const { bytesRead } = await handle.read(chunk, 0, CHUNK_SIZE, position)
      if (!bytesRead) break
      const text = carry + decoder.write(chunk.subarray(0, bytesRead))
      const lines = text.split('\n')
      carry = lines.pop() ?? ''
      for (const rawLine of lines) {
        pushLine(rawLine)
        if (rows.length >= limit) break
      }
      position += bytesRead
    }
    if (rows.length < limit) {
      const tail = carry + decoder.end()
      if (tail.trim()) pushLine(tail)
    }
    return rows
  } finally {
    await handle.close()
  }
}

async function readCsvPageRows(
  file: string,
  delimiter: string,
  columns: string[],
  startOffset: number,
  limit: number
): Promise<string[][]> {
  const rows: string[][] = []
  const delimiterByte = delimiter.charCodeAt(0)
  for await (const record of scanCsv(file, startOffset, delimiterByte, () => true)) {
    if (rows.length >= limit) break
    const parsed = record.raw
      ? parseCsvFields(record.raw.toString('utf8'), delimiter)
      : []
    while (parsed.length < columns.length) parsed.push('')
    rows.push(parsed.slice(0, columns.length))
    if (rows.length >= limit) break
  }
  return rows
}

export interface DataTablePageOptions {
  indexDir: string
  offset?: number
  limit?: number
}

export async function readDataTablePage(
  file: string,
  options: DataTablePageOptions
): Promise<DataTablePage> {
  const kind = tableKind(file)
  if (!kind) throw new Error('Paged table view supports CSV, TSV, JSONL and NDJSON files.')
  if (!file || !options.indexDir) throw new Error('A file path and index directory are required.')
  const { meta, indexFile } = await ensureTableIndex(file, options.indexDir, kind)
  const requestedLimit = Number.isFinite(options.limit) ? Math.trunc(options.limit ?? 0) : 0
  const limit = Math.max(1, Math.min(MAX_PAGE_SIZE, requestedLimit || DEFAULT_PAGE_SIZE))
  const requestedOffset = Number.isFinite(options.offset) ? Math.trunc(options.offset ?? 0) : 0
  const offset = Math.max(0, Math.min(requestedOffset, meta.rows))
  if (!meta.rows || offset >= meta.rows) {
    return {
      format: kind,
      columns: meta.columns,
      header: meta.header,
      rows: [],
      offset,
      totalRows: meta.rows,
      hasMore: false,
      skipped: meta.skipped
    }
  }
  const startOffset = await readOffsetAt(indexFile, offset)
  const rows =
    kind === 'jsonl'
      ? await readJsonlPageRows(file, meta.columns, startOffset, limit)
      : await readCsvPageRows(file, meta.delimiter ?? delimiterForPath(file), meta.columns, startOffset, limit)
  return {
    format: kind,
    columns: meta.columns,
    header: meta.header,
    rows,
    offset,
    totalRows: meta.rows,
    hasMore: offset + rows.length < meta.rows,
    skipped: meta.skipped
  }
}
