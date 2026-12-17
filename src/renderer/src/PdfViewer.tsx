import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

function base64ToBytes(base64: string): Uint8Array {
  const raw = atob(base64)
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  return bytes
}

interface PdfViewerProps {
  base64: string
  name: string
}

export function PdfViewer({ base64, name }: PdfViewerProps): ReactElement {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [scale, setScale] = useState(1.2)
  const [numPages, setNumPages] = useState(0)
  const [renderedPages, setRenderedPages] = useState(0)
  const canvasRefs = useRef<Array<HTMLCanvasElement | null>>([])

  useEffect(() => {
    let cancelled = false
    setDoc(null)
    setError(null)
    setNumPages(0)
    setRenderedPages(0)
    const task = pdfjsLib.getDocument({ data: base64ToBytes(base64) })
    task.promise
      .then((pdf) => {
        if (cancelled) return
        setDoc(pdf)
        setNumPages(pdf.numPages)
      })
      .catch((reason) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : String(reason))
        }
      })
    return () => {
      cancelled = true
      void task.destroy()
    }
  }, [base64])

  useEffect(() => {
    if (!doc) return
    let cancelled = false
    const tasks: Array<{ cancel(): void } | null> = []
    const pixelRatio = window.devicePixelRatio || 1
    const render = async (): Promise<void> => {
      for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
        if (cancelled) return
        const page = await doc.getPage(pageNumber)
        if (cancelled) return
        const canvas = canvasRefs.current[pageNumber - 1]
        if (!canvas) continue
        const viewport = page.getViewport({ scale: scale * pixelRatio })
        canvas.width = Math.floor(viewport.width)
        canvas.height = Math.floor(viewport.height)
        canvas.style.width = `${Math.floor(viewport.width / pixelRatio)}px`
        canvas.style.height = `${Math.floor(viewport.height / pixelRatio)}px`
        const task = page.render({ canvas, viewport })
        tasks[pageNumber - 1] = task
        try {
          await task.promise
          if (!cancelled) setRenderedPages(pageNumber)
        } catch {
          /* cancelled or destroyed */
        }
      }
    }
    void render()
    return () => {
      cancelled = true
      for (const task of tasks) task?.cancel()
    }
  }, [doc, scale])

  return (
    <div className="pdf-viewer" aria-label={`PDF preview: ${name}`}>
      <div className="pdf-toolbar">
        <span className="pdf-title">{name}</span>
        <span className="pdf-pages">
          {numPages > 0 ? `${renderedPages}/${numPages} pages` : 'Loading…'}
        </span>
        <div className="pdf-zoom">
          <button
            type="button"
            className="ide-mini"
            onClick={() => setScale((value) => Math.max(0.5, Math.round((value - 0.2) * 10) / 10))}
            disabled={!doc}
            title="Zoom out"
          >
            −
          </button>
          <span>{Math.round(scale * 100)}%</span>
          <button
            type="button"
            className="ide-mini"
            onClick={() => setScale((value) => Math.min(3, Math.round((value + 0.2) * 10) / 10))}
            disabled={!doc}
            title="Zoom in"
          >
            +
          </button>
        </div>
      </div>
      {error && <div className="pdf-error">Could not render this PDF: {error}</div>}
      <div className="pdf-pages-scroll">
        {Array.from({ length: numPages }, (_, index) => (
          <canvas
            key={index}
            ref={(node) => {
              canvasRefs.current[index] = node
            }}
            className="pdf-page"
            aria-label={`Page ${index + 1}`}
          />
        ))}
      </div>
    </div>
  )
}
