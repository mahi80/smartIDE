import { useMemo } from 'react'
import type { ReactElement } from 'react'
import { parseNotebook, type NotebookOutput } from '../../shared/notebookCore'
import { MarkdownLite } from './MarkdownLite'

interface NotebookViewProps {
  text: string
  name: string
}

function OutputBlock({ output, index }: { output: NotebookOutput; index: number }): ReactElement {
  if (output.type === 'stream') {
    return (
      <pre key={index} className={`nb-output nb-stream ${output.name}`}>
        {output.text}
      </pre>
    )
  }
  if (output.type === 'error') {
    return (
      <pre key={index} className="nb-output nb-error">
        {output.ename}: {output.evalue}
        {output.traceback.length ? `\n${output.traceback.join('\n')}` : ''}
      </pre>
    )
  }
  if (output.image) {
    return (
      <div key={index} className="nb-output nb-image">
        <img src={`data:${output.image.mediaType};base64,${output.image.base64}`} alt="Notebook output" />
      </div>
    )
  }
  if (output.mime === 'text/html' && output.html) {
    return (
      <iframe
        key={index}
        className="nb-output nb-html"
        sandbox=""
        srcDoc={output.html}
        title="Notebook HTML output"
      />
    )
  }
  return (
    <pre key={index} className="nb-output nb-result">
      {output.text}
    </pre>
  )
}

export function NotebookView({ text, name }: NotebookViewProps): ReactElement {
  const parsed = useMemo(() => {
    try {
      return { doc: parseNotebook(text), error: null as string | null }
    } catch (error) {
      return {
        doc: null,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }, [text])

  if (!parsed.doc) {
    return (
      <div className="nb-error-page">
        <p>{parsed.error ?? 'Could not read this notebook.'}</p>
        <p className="hint">Switch to Raw JSON to inspect the file.</p>
      </div>
    )
  }
  const doc = parsed.doc
  return (
    <div className="nb-view" aria-label={`Notebook preview: ${name}`}>
      <div className="nb-head">
        <span className="nb-kernel">{doc.kernel}</span>
        <span className="nb-meta">
          {doc.language} · {doc.cells.length} cells · nbformat {doc.nbformat}
        </span>
      </div>
      <div className="nb-cells">
        {doc.cells.map((cell) => (
          <div key={cell.index} className={`nb-cell ${cell.cellType}`}>
            <div className="nb-gutter">
              {cell.cellType === 'code' ? `[${cell.executionCount ?? ' '}]:` : cell.cellType === 'markdown' ? 'md' : 'raw'}
            </div>
            <div className="nb-body">
              {cell.cellType === 'markdown' ? (
                <div className="nb-markdown">
                  <MarkdownLite text={cell.source} />
                </div>
              ) : (
                <pre className={`nb-source ${cell.cellType}`}>{cell.source}</pre>
              )}
              {cell.outputs.length > 0 && (
                <div className="nb-outputs">
                  {cell.outputs.map((output, index) => (
                    <OutputBlock key={index} output={output} index={index} />
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
