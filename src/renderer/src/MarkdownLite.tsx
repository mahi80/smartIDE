import { useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { PythonResult } from '../../shared/types'
import { highlightToHtml } from './highlight'
import { parseProseBlocks } from './markdownBlocks'

function CodeBlock({
  code,
  lang,
  onEdit,
  onReplace
}: {
  code: string
  lang: string
  onEdit?: (code: string) => void
  onReplace?: (code: string) => void
}): ReactElement {
  const [copied, setCopied] = useState(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<PythonResult | null>(null)
  const canRun = ['python', 'py', 'python3', ''].includes(lang.toLowerCase())
  const html = useMemo(() => highlightToHtml(code), [code])

  const copy = (): void => {
    void window.smartide.copy(code)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1200)
  }

  const run = async (): Promise<void> => {
    setRunning(true)
    try {
      setResult(await window.smartide.runPython(code))
    } catch (error) {
      setResult({
        ok: false,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        images: []
      })
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="code">
      <div className="code-head">
        <span>{lang || 'code'}</span>
        <div className="code-actions">
          {onReplace && (
            <button onClick={() => onReplace(code)} title="Replace the highlighted code in the IDE">
              Replace sel
            </button>
          )}
          {onEdit && (
            <button onClick={() => onEdit(code)} title="Open this code in the IDE">
              Open in IDE
            </button>
          )}
          {canRun && (
            <button
              onClick={() => void run()}
              disabled={running}
              title="Run this cell in the local Python kernel"
            >
              {running ? 'Running…' : 'Run'}
            </button>
          )}
          <button onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        </div>
      </div>
      <pre>
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
      {result && (
        <div className="run-output">
          {result.stdout && <pre className="out">{result.stdout}</pre>}
          {result.stderr && <pre className="err">{result.stderr}</pre>}
          {result.images.map((image, index) => (
            <img
              key={index}
              className="plot"
              alt={`Plot ${index + 1}`}
              src={`data:image/png;base64,${image}`}
            />
          ))}
          {!result.stdout && !result.stderr && result.images.length === 0 && (
            <span className="hint">No output.</span>
          )}
        </div>
      )}
    </div>
  )
}

function Inline({ text }: { text: string }): ReactElement {
  const pieces = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g)
  return (
    <>
      {pieces.map((piece, index) => {
        if (piece.length > 4 && piece.startsWith('**') && piece.endsWith('**')) {
          return <strong key={index}>{piece.slice(2, -2)}</strong>
        }
        if (piece.length > 2 && piece.startsWith('`') && piece.endsWith('`')) {
          return (
            <code key={index} className="inline-code">
              {piece.slice(1, -1)}
            </code>
          )
        }
        return <span key={index}>{piece}</span>
      })}
    </>
  )
}

function Prose({ text }: { text: string }): ReactElement {
  const blocks = parseProseBlocks(text)
  return (
    <div className="prose">
      {blocks.map((block, index) => {
        if (block.kind === 'heading') {
          const Tag = `h${Math.min(block.level, 6)}` as 'h1'
          return (
            <Tag key={index} className={`md-h md-h${block.level}`}>
              <Inline text={block.text} />
            </Tag>
          )
        }
        if (block.kind === 'list') {
          const List = block.ordered ? 'ol' : 'ul'
          return (
            <List key={index} className="md-list">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <Inline text={item} />
                </li>
              ))}
            </List>
          )
        }
        return <Inline key={index} text={block.text} />
      })}
    </div>
  )
}

export function MarkdownLite({
  text,
  onEdit,
  onReplace
}: {
  text: string
  onEdit?: (code: string) => void
  onReplace?: (code: string) => void
}): ReactElement {
  const blocks = useMemo(() => {
    return text.split('```').map((chunk, index) => {
      if (index % 2 === 1) {
        const newline = chunk.indexOf('\n')
        const lang = newline >= 0 ? chunk.slice(0, newline).trim() : ''
        const code = newline >= 0 ? chunk.slice(newline + 1) : chunk
        return (
          <CodeBlock
            key={`code-${index}`}
            code={code.replace(/\n$/, '')}
            lang={lang}
            onEdit={onEdit}
            onReplace={onReplace}
          />
        )
      }
      return chunk ? <Prose key={`prose-${index}`} text={chunk} /> : null
    })
  }, [text, onEdit, onReplace])

  return <div className="md">{blocks}</div>
}
