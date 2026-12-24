export interface JsonlTable {
  columns: string[]
  rows: string[][]
  truncated: boolean
  skipped: number
}

type ParsedRecord =
  | { kind: 'object'; value: Record<string, unknown> }
  | { kind: 'value'; value: unknown }

function cellText(value: unknown, maxCellChars: number): string {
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
  return text.length > maxCellChars ? `${text.slice(0, maxCellChars)}…` : text
}

// One JSON object per line, with hard caps so a large corpus never freezes the table view.
export function parseJsonl(
  text: string,
  maxRows = 2000,
  maxCols = 64,
  maxCellChars = 400
): JsonlTable {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const columns: string[] = []
  const columnSet = new Set<string>()
  const records: ParsedRecord[] = []
  let skipped = 0
  let truncated = false
  let hasPrimitive = false

  const addColumn = (key: string): void => {
    if (columnSet.has(key) || columns.length >= maxCols) return
    columnSet.add(key)
    columns.push(key)
  }

  for (const rawLine of body.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (!line.trim()) continue
    if (records.length >= maxRows) {
      truncated = true
      break
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      skipped += 1
      continue
    }
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const value = parsed as Record<string, unknown>
      for (const key of Object.keys(value)) addColumn(key)
      records.push({ kind: 'object', value })
    } else {
      hasPrimitive = true
      records.push({ kind: 'value', value: parsed })
    }
  }

  if (hasPrimitive) addColumn('value')

  const rows = records.map((record) =>
    record.kind === 'object'
      ? columns.map((column) =>
          Object.prototype.hasOwnProperty.call(record.value, column)
            ? cellText(record.value[column], maxCellChars)
            : ''
        )
      : columns.map((column) =>
          column === 'value' ? cellText(record.value, maxCellChars) : ''
        )
  )

  return { columns, rows, truncated, skipped }
}
