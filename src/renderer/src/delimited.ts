export interface DelimitedTable {
  rows: string[][]
  columns: number
  truncated: boolean
}

export function delimiterFor(name: string): string {
  return /\.(tsv|tab)$/i.test(name) ? '\t' : ','
}

// RFC 4180 style parser with hard caps so a large paste never freezes the table view.
export function parseDelimited(
  text: string,
  delimiter: string,
  maxRows = 2000,
  maxCols = 64
): DelimitedTable {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  let columns = 0
  let truncated = false
  let i = 0

  const endField = (): void => {
    if (row.length < maxCols) row.push(field)
    else truncated = true
    field = ''
  }

  const endRow = (): void => {
    endField()
    if (rows.length >= maxRows) {
      truncated = true
      row = []
      return
    }
    columns = Math.max(columns, row.length)
    rows.push(row)
    row = []
  }

  while (i < body.length) {
    const ch = body[i]
    if (inQuotes) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += ch
      i += 1
      continue
    }
    if (ch === '"' && field === '') {
      inQuotes = true
      i += 1
      continue
    }
    if (ch === delimiter) {
      endField()
      i += 1
      continue
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && body[i + 1] === '\n') i += 1
      i += 1
      endRow()
      if (rows.length >= maxRows) {
        if (i < body.length) truncated = true
        break
      }
      continue
    }
    field += ch
    i += 1
  }

  if (field.length > 0 || row.length > 0) endRow()

  return { rows, columns, truncated }
}
