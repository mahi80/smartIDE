import { useMemo } from 'react'
import type { ReactElement } from 'react'
import { delimiterFor, parseDelimited } from './delimited'

export function CsvTable({ text, name }: { text: string; name: string }): ReactElement {
  const table = useMemo(
    () => parseDelimited(text, delimiterFor(name)),
    [text, name]
  )

  if (table.rows.length === 0) {
    return <div className="table-hint">This file is empty.</div>
  }

  const head = table.rows[0]
  const body = table.rows.slice(1)
  const cols = table.columns

  return (
    <div className="csv-wrap">
      {table.truncated && (
        <div className="table-hint">
          Large file — showing the first {table.rows.length} rows and {cols} columns.
        </div>
      )}
      <table className="csv-table">
        <thead>
          <tr>
            <th className="csv-rownum">#</th>
            {Array.from({ length: cols }, (_, index) => (
              <th key={index}>{head[index] ?? ''}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>
              <td className="csv-rownum">{rowIndex + 2}</td>
              {Array.from({ length: cols }, (_, colIndex) => (
                <td key={colIndex}>{row[colIndex] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
