import { useMemo } from 'react'
import type { ReactElement } from 'react'
import { delimiterFor, parseDelimited } from './delimited'
import { parseJsonl } from './jsonl'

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

export function JsonlTable({ text, name }: { text: string; name: string }): ReactElement {
  const table = useMemo(() => parseJsonl(text), [text, name])

  if (table.rows.length === 0) {
    return (
      <div className="table-hint">
        {table.skipped > 0
          ? `No valid JSON records found — skipped ${table.skipped} invalid line${table.skipped === 1 ? '' : 's'}.`
          : 'This file is empty.'}
      </div>
    )
  }

  return (
    <div className="csv-wrap">
      {table.truncated && (
        <div className="table-hint">
          Large file — showing the first {table.rows.length} records and {table.columns.length}{' '}
          columns.
        </div>
      )}
      {table.skipped > 0 && (
        <div className="table-hint">
          Skipped {table.skipped} line{table.skipped === 1 ? '' : 's'} that were not valid JSON.
        </div>
      )}
      <table className="csv-table jsonl-table">
        <thead>
          <tr>
            <th className="csv-rownum">#</th>
            {table.columns.map((column, index) => (
              <th key={index}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              <td className="csv-rownum">{rowIndex + 1}</td>
              {row.map((cell, colIndex) => (
                <td key={colIndex} title={cell || undefined}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
