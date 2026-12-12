import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { EditorSnapshot, Mode, ProjectTree } from '../../shared/types'
import { EditorPane } from './EditorPane'
import type { EditorLoad, EditorRead, EditorStateInfo } from './EditorPane'

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function IdeApp(): ReactElement {
  const [project, setProject] = useState<ProjectTree | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [load, setLoad] = useState<EditorLoad | null>(null)
  const [editor, setEditor] = useState<EditorStateInfo>({
    name: 'untitled.py',
    path: null,
    dirty: false
  })
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sideOpen, setSideOpen] = useState(true)
  const loadNonceRef = useRef(0)
  const readCodeRef = useRef<(() => EditorRead) | null>(null)
  const contextRef = useRef<(() => EditorSnapshot | null) | null>(null)
  const replaceRef = useRef<((find: string, replacement: string) => boolean) | null>(null)

  useEffect(() => {
    return window.smartide.onIdeInject((info) => {
      loadNonceRef.current += 1
      setLoad({
        text: info.code,
        path: null,
        name: 'untitled.py',
        nonce: loadNonceRef.current
      })
      setNotice('Snippet from the assistant loaded. Save it to keep it.')
    })
  }, [])

  useEffect(() => {
    let lastKey = ''
    const timer = window.setInterval(() => {
      const snapshot = contextRef.current?.() ?? null
      if (!snapshot) return
      const key = JSON.stringify({ ...snapshot, at: 0 })
      if (key === lastKey) return
      lastKey = key
      void window.smartide.editorSync(snapshot).catch(() => undefined)
    }, 900)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    return window.smartide.onIdeReplace(({ find, replaceWith }) => {
      if (replaceRef.current?.(find, replaceWith)) {
        setNotice('Replaced the highlighted code in the editor.')
        return
      }
      loadNonceRef.current += 1
      setLoad({
        text: replaceWith,
        path: null,
        name: 'replacement.py',
        nonce: loadNonceRef.current
      })
      setNotice('Could not match the original code; the replacement was loaded as a snippet.')
    })
  }, [])

  const visible = useMemo(() => {
    if (!project) return []
    return project.entries.filter((entry) => {
      const parts = entry.relative.split('/')
      for (let i = 1; i < parts.length; i += 1) {
        if (collapsed.has(parts.slice(0, i).join('/'))) return false
      }
      return true
    })
  }, [project, collapsed])

  const toggleDir = (relative: string): void => {
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(relative)) next.delete(relative)
      else next.add(relative)
      return next
    })
  }

  const openFolder = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const tree = await window.smartide.openFolder()
      if (tree) {
        setProject(tree)
        setCollapsed(new Set())
        setNotice(
          tree.entries.length >= 3000
            ? `${tree.name} opened (list truncated at 3000 entries).`
            : `${tree.name} opened.`
        )
      }
    } catch (error) {
      setNotice(`Could not open folder: ${cleanError(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const askAssistant = (askMode: Mode): void => {
    const read = readCodeRef.current?.() ?? { text: '', selected: false }
    if (!read.text.trim()) {
      setNotice('Write a task or code in the editor first.')
      return
    }
    setNotice(
      askMode === 'explain' && read.selected
        ? 'Explaining the highlighted code.'
        : 'Sent to the assistant.'
    )
    void window.smartide.ideQuery(read.text, askMode, read.selected)
  }

  const openEntry = async (path: string, isDir: boolean, relative: string): Promise<void> => {    if (isDir) {
      toggleDir(relative)
      return
    }
    if (busy) return
    if (editor.dirty && !window.confirm(`Discard unsaved changes to ${editor.name}?`)) return
    setBusy(true)
    try {
      const file = await window.smartide.readFile(path)
      if (file) {
        loadNonceRef.current += 1
        setLoad({ text: file.content, path: file.path, name: file.name, nonce: loadNonceRef.current })
        setNotice(null)
      }
    } catch (error) {
      setNotice(`Could not open ${relative}: ${cleanError(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ide">
      <header className="ide-top">
        <div className="ide-brand">
          <span className="ide-logo">S</span>
          SmartIDE
        </div>
        <div className="ide-project">
          {project ? (
            <>
              <span className="ide-project-name">{project.name}</span>
              <span className="ide-path" title={project.root}>
                {project.root}
              </span>
            </>
          ) : (
            <span className="ide-path">No folder open</span>
          )}
        </div>
        <div className="ide-actions">
          <button onClick={() => void openFolder()} disabled={busy}>
            Open Folder
          </button>
          <button onClick={() => void window.smartide.restartPython()} title="Restart the Python kernel">
            Restart Kernel
          </button>
          <button className="primary" onClick={() => void window.smartide.showOverlay()}>
            Assistant
          </button>
        </div>
      </header>

      <div className="ide-body">
        <aside className={sideOpen ? 'ide-side' : 'ide-side collapsed'}>
          <div className="ide-side-head">
            {sideOpen && <span>Project</span>}
            <div className="ide-side-tools">
              {sideOpen && (
                <button className="ide-mini" onClick={() => void openFolder()} disabled={busy}>
                  Open
                </button>
              )}
              <button
                className="ide-mini"
                onClick={() => setSideOpen((value) => !value)}
                title={sideOpen ? 'Collapse the project panel' : 'Expand the project panel'}
              >
                {sideOpen ? '−' : '+'}
              </button>
            </div>
          </div>
          {sideOpen && (!project ? (
            <div className="ide-side-empty">
              <p>Open a folder to browse and edit files.</p>
              <button onClick={() => void openFolder()} disabled={busy}>
                Open Folder
              </button>
            </div>
          ) : (
            <div className="ide-tree">
              {visible.map((entry) => {
                const isCollapsed = entry.isDir && collapsed.has(entry.relative)
                return (
                  <button
                    key={entry.path}
                    className={`ide-row ${entry.isDir ? 'dir' : ''}`}
                    style={{ paddingLeft: `${10 + entry.depth * 14}px` }}
                    onClick={() => void openEntry(entry.path, entry.isDir, entry.relative)}
                    title={entry.path}
                  >
                    <span className="ide-twist">
                      {entry.isDir ? (isCollapsed ? '▸' : '▾') : ''}
                    </span>
                    <span className={`ide-file-name ${!entry.isDir ? 'file' : ''}`}>
                      {entry.name}
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
        </aside>

        <main className="ide-main">
          <div className="ide-tabbar">
            <span className={`ide-tab ${editor.dirty ? 'dirty' : ''}`}>
              {editor.name}
              {editor.dirty ? ' •' : ''}
            </span>
            <span className="ide-tab-path" title={editor.path ?? 'Unsaved scratch file'}>
              {editor.path ?? 'Unsaved scratch file'}
            </span>
            <div className="ide-ask">
              {(['plan', 'solve', 'explain'] as Mode[]).map((value) => (
                <button
                  key={value}
                  className="ide-mini"
                  onClick={() => askAssistant(value)}
                  title={`Send the editor contents to the assistant (${value})`}
                >
                  {value[0].toUpperCase()}
                </button>
              ))}
            </div>
          </div>
          <EditorPane
            load={load}
            onStateChange={setEditor}
            readCodeRef={readCodeRef}
            contextRef={contextRef}
            replaceRef={replaceRef}
          />
        </main>
      </div>

      <footer className="ide-foot">
        <span>{notice ?? 'Python · Ctrl+Enter runs selection or buffer · Ctrl+S saves'}</span>
        <span>{project ? `${project.entries.length} entries` : 'No folder'}</span>
      </footer>
    </div>
  )
}
