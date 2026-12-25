import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { DataTablePage } from '../../shared/types'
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

const PAGE_SIZES = [100, 200, 500, 1000]

export function FileDataTable({
  path,
  name
}: {
  path: string
  name: string
}): ReactElement {
  const [pageSize, setPageSize] = useState(200)
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<DataTablePage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [jump, setJump] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    window.smartide
      .dataTablePage({ path, offset, limit: pageSize })
      .then((result) => {
        if (cancelled) return
        setPage(result)
        setOffset(result.offset)
        setLoading(false)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        setError(reason instanceof Error ? reason.message : String(reason))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [path, offset, pageSize, reload])

  const total = page?.totalRows ?? 0
  const rows = page?.rows ?? []
  const columns = page?.columns ?? []
  const lastOffset = total > 0 ? Math.floor((total - 1) / pageSize) * pageSize : 0
  const goTo = (next: number): void => {
    const clamped = Math.max(0, Math.min(lastOffset, next))
    if (clamped !== offset || error) {
      setOffset(clamped)
      if (clamped === offset) setReload((value) => value + 1)
    }
  }
  const jumpToPage = (): void => {
    const wanted = Math.trunc(Number(jump))
    if (!Number.isFinite(wanted) || wanted < 1 || !total) return
    const pages = Math.max(1, Math.ceil(total / pageSize))
    goTo((Math.min(pages, wanted) - 1) * pageSize)
    setJump('')
  }

  if (error && !page) {
    return (
      <div className="data-table-view">
        <div className="table-hint data-table-error">
          Could not open the table: {error}
          <button onClick={() => setReload((value) => value + 1)}>Retry</button>
        </div>
      </div>
    )
  }
  if (!page && loading) {
    return (
      <div className="data-table-view">
        <div className="table-hint">Indexing file and loading rows…</div>
      </div>
    )
  }
  if (page && total === 0) {
    return (
      <div className="data-table-view">
        <div className="table-hint">This file has no data rows.</div>
      </div>
    )
  }

  const start = total > 0 ? offset + 1 : 0
  const end = offset + rows.length
  const pageNumber = Math.floor(offset / pageSize) + 1
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  return (
    <div className="data-table-view">
      <div className="data-table-bar">
        <span className="data-table-range" aria-live="polite">
          {loading
            ? rows.length
              ? `Loading… ${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`
              : 'Loading rows…'
            : `Rows ${start.toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`}
        </span>
        <span className="hint">
          Page {pageNumber.toLocaleString()} / {pageCount.toLocaleString()}
          {page?.skipped ? ` · skipped ${page.skipped.toLocaleString()} invalid lines` : ''}
        </span>
        <div className="data-table-controls">
          <button onClick={() => goTo(0)} disabled={loading || offset <= 0} aria-label="First page">
            First
          </button>
          <button
            onClick={() => goTo(Math.max(0, offset - pageSize))}
            disabled={loading || offset <= 0}
            aria-label="Previous page"
          >
            Prev
          </button>
          <button
            onClick={() => goTo(offset + pageSize)}
            disabled={loading || offset + pageSize >= total}
            aria-label="Next page"
          >
            Next
          </button>
          <button
            onClick={() => goTo(lastOffset)}
            disabled={loading || offset >= lastOffset}
            aria-label="Last page"
          >
            Last
          </button>
          <select
            value={pageSize}
            onChange={(event) => {
              setPageSize(Number(event.target.value))
              setOffset(0)
            }}
            aria-label="Rows per page"
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size} rows
              </option>
            ))}
          </select>
          <input
            type="number"
            min={1}
            max={pageCount}
            value={jump}
            onChange={(event) => setJump(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') jumpToPage()
            }}
            placeholder="Page #"
            aria-label="Jump to page"
          />
          <button onClick={jumpToPage} disabled={!jump.trim() || loading} aria-label="Go to page">
            Go
          </button>
        </div>
        {error && (
          <span className="data-table-error">
            {error}
            <button onClick={() => setReload((value) => value + 1)}>Retry</button>
          </span>
        )}
      </div>
      <div className="csv-wrap">
        <table className={`csv-table ${page?.format === 'jsonl' ? 'jsonl-table' : ''}`}>
          <thead>
            <tr>
              <th className="csv-rownum">#</th>
              {(page?.format === 'jsonl' ? columns : (page?.header ?? columns)).map((column, index) => (
                <th key={index}>{column || columns[index] || ''}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={offset + rowIndex}>
                <td className="csv-rownum">
                  {offset + rowIndex + (page?.format === 'jsonl' ? 1 : 2)}
                </td>
                {Array.from({ length: columns.length }, (_, colIndex) => (
                  <td key={colIndex} title={row[colIndex] || undefined}>
                    {row[colIndex] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
