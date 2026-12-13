import { useEffect, useRef, useState } from 'react'
import type { MutableRefObject, ReactElement } from 'react'
import { basicSetup } from 'codemirror'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import {
  completeFromList,
  snippetCompletion,
  type CompletionSource
} from '@codemirror/autocomplete'
import { python, pythonLanguage } from '@codemirror/lang-python'
import { oneDark } from '@codemirror/theme-one-dark'
import type { EditorSnapshot, PythonResult } from '../../shared/types'
import { aiCompletion } from './aiComplete'
import { MOD } from './platform'
import { SplitGrip, loadLayoutNumber, saveLayoutNumber } from './SplitGrip'
import { TerminalPane } from './TerminalPane'

export interface EditorStateInfo {
  name: string
  path: string | null
  dirty: boolean
}

export interface EditorLoad {
  text: string
  path: string | null
  name: string
  nonce: number
}

export interface EditorRead {
  text: string
  selected: boolean
}

interface EditorPaneProps {
  load: EditorLoad | null
  workspace?: string | null
  remoteGuest?: boolean
  onStateChange?: (state: EditorStateInfo) => void
  readCodeRef?: MutableRefObject<(() => EditorRead) | null>
  contextRef?: MutableRefObject<(() => EditorSnapshot | null) | null>
  replaceRef?: MutableRefObject<((find: string, replacement: string) => boolean) | null>
}

const kernelCompletions: CompletionSource = async (context) => {
  const match = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*\.?/)
  if (!match || !match.text.includes('.')) return null
  const dot = match.text.lastIndexOf('.')
  const expr = match.text.slice(0, dot)
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(expr)) return null
  const items = await window.smartide.completePython(expr)
  if (!items.length) return null
  return {
    from: match.from + dot + 1,
    options: items.map((label) => ({ label, type: 'property' })),
    validFor: /^[A-Za-z_][A-Za-z0-9_]*$/
  }
}

const pythonSnippets = completeFromList([
  snippetCompletion('async def ${name}(${params}):\n\t${}', {
    label: 'async def',
    detail: 'async function',
    type: 'keyword'
  }),
  snippetCompletion('with ${expr} as ${name}:\n\t${}', {
    label: 'with',
    detail: 'context manager',
    type: 'keyword'
  }),
  snippetCompletion('if __name__ == "__main__":\n\t${}', {
    label: '__main__',
    detail: 'script entry',
    type: 'keyword'
  }),
  snippetCompletion('match ${}:\n\tcase ${}:\n\t\t${}', {
    label: 'match',
    detail: 'case block',
    type: 'keyword'
  }),
  snippetCompletion('@dataclass\nclass ${name}:\n\t${}', {
    label: 'dataclass',
    detail: 'dataclass',
    type: 'keyword'
  })
])

const smartCompletion = [
  pythonLanguage.data.of({ autocomplete: pythonSnippets }),
  pythonLanguage.data.of({ autocomplete: kernelCompletions })
]

const theme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: '#07090d', color: '#d6dbe7' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--mono)', overflow: 'auto' },
    '.cm-content': { padding: '8px 0', caretColor: '#8ea4ff' },
    '.cm-gutters': { backgroundColor: '#07090d', color: '#4a5263', border: 'none' },
    '.cm-activeLine': { backgroundColor: 'rgba(255, 255, 255, 0.035)' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(255, 255, 255, 0.05)' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'rgba(95, 124, 247, 0.3)'
    }
  },
  { dark: true }
)

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function EditorPane({
  load,
  workspace = null,
  remoteGuest = false,
  onStateChange,
  readCodeRef,
  contextRef,
  replaceRef
}: EditorPaneProps): ReactElement {
  const hostRef = useRef<HTMLDivElement>(null)
  const paneRef = useRef<HTMLElement>(null)
  const dockRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const loadingRef = useRef(false)
  const draftTimer = useRef<number | null>(null)
  const pathRef = useRef<string | null>(null)
  const nameRef = useRef('untitled.py')
  const dirtyRef = useRef(false)
  const noteTimer = useRef<number | null>(null)

  const [fileName, setFileName] = useState('untitled.py')
  const [filePath, setFilePath] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [ready, setReady] = useState(false)
  const [cursor, setCursor] = useState('1:1')
  const [note, setNote] = useState<string | null>(null)
  const [output, setOutput] = useState<PythonResult | null>(null)
  const [termFocus, setTermFocus] = useState(0)
  const [termKey, setTermKey] = useState(0)
  const [running, setRunning] = useState(false)
  const [dockPct, setDockPct] = useState(() => loadLayoutNumber('smartide.layout.dock', 42))
  const [outputPct, setOutputPct] = useState(() => loadLayoutNumber('smartide.layout.output', 42))

  useEffect(() => {
    saveLayoutNumber('smartide.layout.dock', dockPct)
  }, [dockPct])

  useEffect(() => {
    saveLayoutNumber('smartide.layout.output', outputPct)
  }, [outputPct])

  const resizeDock = (delta: number): void => {
    const height = paneRef.current?.clientHeight ?? 0
    if (!height) return
    setDockPct((pct) => Math.min(65, Math.max(15, pct - (delta / height) * 100)))
  }

  const resizeOutput = (delta: number): void => {
    const width = dockRef.current?.clientWidth ?? 0
    if (!width) return
    setOutputPct((pct) => Math.min(85, Math.max(15, pct + (delta / width) * 100)))
  }

  const runRef = useRef<() => void>(() => {})
  const saveRef = useRef<() => void>(() => {})
  const openRef = useRef<() => void>(() => {})
  const terminalRef = useRef<() => void>(() => {})
  const runningRef = useRef(false)

  nameRef.current = fileName
  pathRef.current = filePath
  dirtyRef.current = dirty

  const flash = (message: string): void => {
    setNote(message)
    if (noteTimer.current != null) window.clearTimeout(noteTimer.current)
    noteTimer.current = window.setTimeout(() => setNote(null), 2600)
  }

  useEffect(() => {
    return () => {
      if (noteTimer.current != null) window.clearTimeout(noteTimer.current)
    }
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const view = new EditorView({
      state: EditorState.create({
        doc: '',
        extensions: [
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                runRef.current()
                return true
              }
            },
            {
              key: 'Mod-s',
              run: () => {
                saveRef.current()
                return true
              }
            },
            {
              key: 'Mod-o',
              run: () => {
                openRef.current()
                return true
              }
            },
            {
              key: 'Mod-`',
              run: () => {
                terminalRef.current()
                return true
              }
            }
          ]),
          basicSetup,
          python(),
          smartCompletion,
          aiCompletion(),
          oneDark,
          theme,
          placeholder(
            `# Write Python here. ${MOD}+Enter runs the buffer. !pip install <pkg> installs a package.`
          ),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !loadingRef.current) {
              setDirty(true)
              const file = pathRef.current
              if (file) {
                if (draftTimer.current != null) window.clearTimeout(draftTimer.current)
                draftTimer.current = window.setTimeout(() => {
                  draftTimer.current = null
                  const current = viewRef.current
                  const filePath = pathRef.current
                  if (current && filePath) {
                    window.smartide.editorLive(filePath, current.state.doc.toString())
                  }
                }, 250)
              }
            }
            if (update.docChanged || update.selectionSet) {
              const head = update.state.selection.main.head
              const line = update.state.doc.lineAt(head)
              setCursor(`${line.number}:${head - line.from + 1}`)
            }
          })
        ]
      }),
      parent: host
    })
    viewRef.current = view
    setReady(true)
    return () => {
      if (draftTimer.current != null) window.clearTimeout(draftTimer.current)
      draftTimer.current = null
      view.destroy()
      viewRef.current = null
    }
  }, [])

  useEffect(() => {
    onStateChange?.({ name: fileName, path: filePath, dirty })
  }, [fileName, filePath, dirty, onStateChange])

  useEffect(() => {
    if (!readCodeRef) return
    readCodeRef.current = () => {
      const view = viewRef.current
      if (!view) return { text: '', selected: false }
      const selection = view.state.selection.main
      return selection.empty
        ? { text: view.state.doc.toString(), selected: false }
        : { text: view.state.sliceDoc(selection.from, selection.to), selected: true }
    }
    return () => {
      readCodeRef.current = null
    }
  }, [readCodeRef])

  useEffect(() => {
    if (!contextRef) return
    contextRef.current = () => {
      const view = viewRef.current
      if (!view) return null
      const doc = view.state.doc
      const selection = view.state.selection.main
      const headLine = doc.lineAt(selection.head)
      const start = Math.max(1, headLine.number - 100)
      const end = Math.min(doc.lines, headLine.number + 100)
      const windowText = doc.sliceString(doc.line(start).from, doc.line(end).to)
      const outline: string[] = []
      for (const line of doc.iterLines()) {
        if (outline.length >= 60) break
        const trimmed = line.trim()
        if (/^(class |def |async def |function |export (default )?(class |function )|interface |type )/.test(trimmed)) {
          outline.push(trimmed.slice(0, 120))
        }
      }
      return {
        name: nameRef.current,
        path: pathRef.current,
        cursorLine: headLine.number,
        totalLines: doc.lines,
        windowText: windowText.slice(0, 12000),
        windowStartLine: start,
        selection: selection.empty
          ? null
          : {
              fromLine: doc.lineAt(selection.from).number,
              toLine: doc.lineAt(selection.to).number,
              text: view.state.sliceDoc(selection.from, selection.to).slice(0, 9000)
            },
        outline,
        at: Date.now()
      }
    }
    return () => {
      contextRef.current = null
    }
  }, [contextRef])

  useEffect(() => {
    if (!replaceRef) return
    replaceRef.current = (find: string, replacement: string) => {
      const view = viewRef.current
      if (!view || !find.trim()) return false
      const doc = view.state.doc.toString()
      const index = doc.indexOf(find)
      if (index < 0) return false
      if (doc.indexOf(find, index + find.length) >= 0) return false
      view.dispatch({ changes: { from: index, to: index + find.length, insert: replacement } })
      view.focus()
      return true
    }
    return () => {
      replaceRef.current = null
    }
  }, [replaceRef])

  useEffect(() => {
    if (!ready || load == null) return
    const view = viewRef.current
    if (!view) return
    const existing = view.state.doc.toString()
    if (existing.trim() && existing !== load.text) {
      if (!window.confirm(`Replace the current editor contents with ${load.name}?`)) return
    }
    loadingRef.current = true
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: load.text },
      selection: { anchor: 0 }
    })
    loadingRef.current = false
    setFileName(load.name)
    setFilePath(load.path)
    setDirty(load.path == null)
    view.focus()
  }, [load?.nonce, ready])

  useEffect(() => {
    return window.smartide.onFileChanged((info) => {
      const view = viewRef.current
      if (!view || pathRef.current !== info.path) return
      if (view.state.doc.toString() === info.content) return
      if (dirtyRef.current && !info.live) {
        flash('This file changed on disk — saving now would overwrite that change.')
        return
      }
      const head = Math.min(view.state.selection.main.head, info.content.length)
      loadingRef.current = true
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: info.content },
        selection: { anchor: head }
      })
      loadingRef.current = false
      setDirty(false)
      if (!info.live) flash('Reloaded after an external edit')
    })
  }, [])

  const run = async (): Promise<void> => {
    const view = viewRef.current
    if (!view || runningRef.current) return
    const selection = view.state.selection.main
    const code = selection.empty
      ? view.state.doc.toString()
      : view.state.sliceDoc(selection.from, selection.to)
    if (!code.trim()) {
      flash('Nothing to run')
      return
    }
    runningRef.current = true
    setRunning(true)
    try {
      setOutput(await window.smartide.runPython(code))
    } catch (error) {
      setOutput({ ok: false, stdout: '', stderr: cleanError(error), images: [] })
    } finally {
      runningRef.current = false
      setRunning(false)
    }
  }

  const newFile = (): void => {
    const view = viewRef.current
    if (!view) return
    if (dirty && !window.confirm('Discard unsaved changes?')) return
    loadingRef.current = true
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: '' },
      selection: { anchor: 0 }
    })
    loadingRef.current = false
    pathRef.current = null
    setFileName('untitled.py')
    setFilePath(null)
    setDirty(false)
    view.focus()
  }

  const open = async (): Promise<void> => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return
    try {
      const file = await window.smartide.openFile()
      if (!file) return
      const view = viewRef.current
      if (!view) return
      loadingRef.current = true
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: file.content },
        selection: { anchor: 0 }
      })
      loadingRef.current = false
      pathRef.current = file.path
      setFileName(file.name)
      setFilePath(file.path)
      setDirty(false)
      flash(`Opened ${file.name}`)
    } catch (error) {
      flash(`Open failed: ${cleanError(error)}`)
    }
  }

  const save = async (): Promise<void> => {
    const view = viewRef.current
    if (!view) return
    try {
      const saved = await window.smartide.saveFile(
        pathRef.current,
        view.state.doc.toString(),
        nameRef.current
      )
      if (!saved) return
      pathRef.current = saved.path
      setFileName(saved.name)
      setFilePath(saved.path)
      setDirty(false)
      flash(`Saved ${saved.name}`)
    } catch (error) {
      flash(`Save failed: ${cleanError(error)}`)
    }
  }

  const focusTerminal = (): void => {
    setTermFocus((value) => value + 1)
  }

  const restartTerminal = (): void => {
    if (!window.confirm('Stop the running terminal and start a new session?')) return
    setTermKey((key) => key + 1)
  }

  runRef.current = () => void run()
  saveRef.current = () => void save()
  openRef.current = () => void open()
  terminalRef.current = focusTerminal

  const terminalCwd = workspace ?? (filePath ? filePath.replace(/[\\/][^\\/]+$/, '') : null)

  return (
    <section className="editor-pane" ref={paneRef}>
      <div className="editor-bar">
        <span className={`file-name ${dirty ? 'dirty' : ''}`}>
          {fileName}
          {dirty ? ' •' : ''}
        </span>
        <div className="code-actions">
          {!remoteGuest && (
            <button onClick={newFile} title="New scratch file">
              New
            </button>
          )}
          {!remoteGuest && (
            <button onClick={() => void open()} title={`Open file (${MOD}+O)`}>
              Open
            </button>
          )}
          <button onClick={() => void save()} title={`Save (${MOD}+S)`}>
            Save
          </button>
          <button
            className="primary"
            onClick={() => void run()}
            disabled={running}
            title={`Run selection or whole buffer (${MOD}+Enter)`}
          >
            {running ? 'Running…' : 'Run'}
          </button>
          <button onClick={focusTerminal} title={`Focus the terminal (${MOD}+\`)`}>
            Terminal
          </button>
        </div>
      </div>

      <div className="editor-host" ref={hostRef} />

      <SplitGrip axis="y" onDelta={resizeDock} label="Resize the output and terminal dock" />

      <div className="editor-output" ref={dockRef} style={{ flexBasis: `${dockPct}%` }}>
        <div className="dock-section dock-output" style={{ flexBasis: `${outputPct}%` }}>
          <div className="editor-output-head">
            <span>Output</span>
            <div className="output-actions">
              <button onClick={() => setOutput(null)} disabled={running}>
                Clear
              </button>
            </div>
          </div>
          <div className="editor-output-body">
            {running && <span className="hint">Running…</span>}
            {output?.stdout && <pre className="out">{output.stdout}</pre>}
            {output?.stderr && <pre className="err">{output.stderr}</pre>}
            {output?.images.map((image, index) => (
              <img
                key={index}
                className="plot"
                alt={`Plot ${index + 1}`}
                src={`data:image/png;base64,${image}`}
              />
            ))}
            {!running &&
              output &&
              !output.stdout &&
              !output.stderr &&
              output.images.length === 0 && <span className="hint">No output.</span>}
          </div>
        </div>
        <SplitGrip axis="x" onDelta={resizeOutput} label="Resize the output and terminal split" />
        <div className="dock-section dock-terminal">
          <div className="editor-output-head">
            <span>Terminal</span>
            <div className="output-actions">
              <button onClick={restartTerminal} title="Stop this shell and start a new one">
                Restart
              </button>
            </div>
          </div>
          {remoteGuest ? (
            <div className="terminal-pane">
              <span className="hint">The terminal runs on the host during a shared session.</span>
            </div>
          ) : terminalCwd ? (
            <div className="terminal-pane">
              <TerminalPane
                key={termKey}
                workspace={terminalCwd}
                active
                focusToken={termFocus}
              />
            </div>
          ) : (
            <div className="terminal-pane">
              <span className="hint">Open a folder to start a terminal.</span>
            </div>
          )}
        </div>
      </div>

      <div className="editor-status">
        <span>{note ?? `Ln ${cursor}`}</span>
        <span className="hint">{`${MOD}+Enter runs · ${MOD}+S saves · ${MOD}+\` terminal`}</span>
      </div>
    </section>
  )
}
