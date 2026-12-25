import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseCsvFields, readDataTablePage, tableKind } from '../src/main/dataTableCore.ts'

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `smartide-${prefix}-`))
}

test('detects supported table kinds', () => {
  assert.equal(tableKind('a.csv'), 'csv')
  assert.equal(tableKind('a.TSV'), 'csv')
  assert.equal(tableKind('a.tab'), 'csv')
  assert.equal(tableKind('a.jsonl'), 'jsonl')
  assert.equal(tableKind('a.ndjson'), 'jsonl')
  assert.equal(tableKind('a.json'), null)
})

test('parses quoted CSV fields with escaped quotes', () => {
  assert.deepEqual(parseCsvFields('1,"hello, ""world""",tail'), ['1', 'hello, "world"', 'tail'])
  assert.deepEqual(parseCsvFields('a,,c', ','), ['a', '', 'c'])
})

test('pages a CSV beyond 2,000 rows with exact offsets and quoting', async () => {
  const dir = await tempDir('table-csv')
  try {
    const file = join(dir, 'records.csv')
    const lines = ['id,name,notes']
    for (let i = 1; i <= 2200; i += 1) {
      if (i === 500) lines.push('500,"multi, line","first\nsecond ""quoted"" line"')
      else if (i === 1500) lines.push('1500,row-1500,"CRLF\r\ninside quotes"')
      else lines.push(`${i},row-${i},note ${i}`)
    }
    await writeFile(file, lines.join('\r\n') + '\r\n', 'utf8')
    const indexDir = join(dir, 'index')

    const first = await readDataTablePage(file, { indexDir, offset: 0, limit: 500 })
    assert.equal(first.format, 'csv')
    assert.deepEqual(first.columns, ['id', 'name', 'notes'])
    assert.deepEqual(first.header, ['id', 'name', 'notes'])
    assert.equal(first.totalRows, 2200)
    assert.equal(first.rows.length, 500)
    assert.equal(first.offset, 0)
    assert.equal(first.hasMore, true)

    const quoted = await readDataTablePage(file, { indexDir, offset: 490, limit: 20 })
    assert.equal(quoted.rows.length, 20)
    assert.deepEqual(quoted.rows[9], ['500', 'multi, line', 'first\nsecond "quoted" line'])

    const crlfQuoted = await readDataTablePage(file, { indexDir, offset: 1495, limit: 8 })
    assert.deepEqual(crlfQuoted.rows[4], ['1500', 'row-1500', 'CRLF\r\ninside quotes'])
    assert.equal(crlfQuoted.rows[5][0], '1501')

    const last = await readDataTablePage(file, { indexDir, offset: 2000, limit: 500 })
    assert.equal(last.rows.length, 200)
    assert.equal(last.offset, 2000)
    assert.equal(last.hasMore, false)
    assert.deepEqual(last.rows[last.rows.length - 1], ['2200', 'row-2200', 'note 2200'])

    const pastEnd = await readDataTablePage(file, { indexDir, offset: 5000, limit: 100 })
    assert.equal(pastEnd.rows.length, 0)
    assert.equal(pastEnd.offset, 2200)
    assert.equal(pastEnd.hasMore, false)

    const cached = await readDataTablePage(file, { indexDir, offset: 100, limit: 10 })
    assert.equal(cached.rows[0][0], '101')
    const indexFiles = (await readdir(indexDir)).filter((name) => name.endsWith('.idx'))
    assert.equal(indexFiles.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('pages TSV with CRLF and padded short rows', async () => {
  const dir = await tempDir('table-tsv')
  try {
    const file = join(dir, 'data.tsv')
    const lines = ['id\tlabel\tnote']
    for (let i = 1; i <= 2050; i += 1) {
      lines.push(i % 3 === 0 ? `${i}\tlabel-${i}` : `${i}\tlabel-${i}\tnote-${i}`)
    }
    await writeFile(file, lines.join('\r\n'), 'utf8')
    const page = await readDataTablePage(file, {
      indexDir: join(dir, 'index'),
      offset: 2048,
      limit: 5
    })
    assert.equal(page.totalRows, 2050)
    assert.equal(page.rows.length, 2)
    assert.deepEqual(page.rows[0], ['2049', 'label-2049', ''])
    assert.deepEqual(page.rows[1], ['2050', 'label-2050', 'note-2050'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('pages a large JSONL file across chunk boundaries with unicode and invalid rows', async () => {
  const dir = await tempDir('table-jsonl')
  try {
    const file = join(dir, 'corpus.jsonl')
    const padding = 'x'.repeat(260)
    const lines: string[] = []
    for (let i = 1; i <= 3600; i += 1) {
      if (i === 2501) lines.push('{invalid json line')
      else if (i % 4 === 0) lines.push(JSON.stringify({ id: i, title: `记录-${i}`, extra: { pad: padding } }))
      else lines.push(JSON.stringify({ id: i, title: `row ${i}`, pad: padding }))
    }
    await writeFile(file, '\uFEFF' + lines.join('\n') + '\n', 'utf8')
    const indexDir = join(dir, 'index')

    const tail = await readDataTablePage(file, { indexDir, offset: 2450, limit: 600 })
    assert.equal(tail.format, 'jsonl')
    assert.deepEqual(tail.columns, ['id', 'title', 'pad', 'extra'])
    assert.equal(tail.totalRows, 3600)
    assert.equal(tail.rows.length, 600)
    assert.equal(tail.hasMore, true)
    assert.equal(tail.rows[0][0], '2451')
    assert.equal(tail.rows[49][0], '2500')
    assert.equal(tail.rows[50][0], '(invalid JSON)')
    assert.equal(tail.rows[51][0], '2502')
    assert.equal(tail.rows[51][1], 'row 2502')
    assert.equal(tail.rows[99][0], '2550')
    assert.equal(tail.rows[99][1], 'row 2550')
    assert.equal(tail.rows[101][0], '2552')
    assert.equal(tail.rows[101][1], '记录-2552')
    assert.match(tail.rows[101][3], /"pad"/)

    const last = await readDataTablePage(file, { indexDir, offset: 3590, limit: 100 })
    assert.equal(last.rows.length, 10)
    assert.equal(last.hasMore, false)
    assert.equal(last.rows[9][0], '3600')
    assert.equal(last.rows[9][1], '记录-3600')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('handles header-only and malformed JSONL files without crashing', async () => {
  const dir = await tempDir('table-empty')
  try {
    const csv = join(dir, 'header.csv')
    await writeFile(csv, 'a,b,c\n', 'utf8')
    const page = await readDataTablePage(csv, { indexDir: join(dir, 'index'), offset: 0, limit: 50 })
    assert.equal(page.totalRows, 0)
    assert.deepEqual(page.rows, [])
    assert.equal(page.hasMore, false)

    const jsonl = join(dir, 'bad.jsonl')
    await writeFile(jsonl, 'not json\n{bad}\n\n{"ok":1}\n', 'utf8')
    const badPage = await readDataTablePage(jsonl, {
      indexDir: join(dir, 'index'),
      offset: 0,
      limit: 10
    })
    assert.equal(badPage.totalRows, 2)
    assert.deepEqual(badPage.rows, [['(invalid JSON)'], ['1']])
    assert.deepEqual(badPage.columns, ['ok'])

    await assert.rejects(
      readDataTablePage(join(dir, 'notes.txt'), { indexDir: join(dir, 'index') }),
      /supports CSV/
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
