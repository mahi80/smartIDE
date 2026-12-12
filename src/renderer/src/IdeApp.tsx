import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { EditorSnapshot, Mode, ProjectEntry, ProjectTree } from '../../shared/types'
import { CloneDialog } from './CloneDialog'
import { EditorPane } from './EditorPane'
import type { EditorLoad, EditorRead, EditorStateInfo } from './EditorPane'
import { GitPanel } from './GitPanel'
import { MOD } from './platform'

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function IdeApp(): ReactElement {
  const [projects, setProjects] = useState<ProjectTree[]>([])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set())
  const [load, setLoad] = useState<EditorLoad | null>(null)
  const [editor, setEditor] = useState<EditorStateInfo>({
    name: 'untitled.py',
    path: null,
    dirty: false
  })
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sideOpen, setSideOpen] = useState(true)
  const [cloneOpen, setCloneOpen] = useState(false)
  const [gitOpen, setGitOpen] = useState<string | null>(null)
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

  const dirKey = (root: string, relative: string): string => `${root}|${relative}`

  const visibleFor = (tree: ProjectTree): ProjectEntry[] =>
    tree.entries.filter((entry) => {
      const parts = entry.relative.split('/')
      for (let i = 1; i < parts.length; i += 1) {
        if (collapsed.has(dirKey(tree.root, parts.slice(0, i).join('/')))) return false
      }
      return true
    })

  const persist = (list: ProjectTree[]): void => {
    try {
      window.localStorage.setItem(
        'smartide.projects',
        JSON.stringify(list.map((tree) => tree.root))
      )
    } catch {
      /* storage unavailable */
    }
  }

  useEffect(() => {
    let stored: unknown = []
    try {
      stored = JSON.parse(window.localStorage.getItem('smartide.projects') ?? '[]')
    } catch {
      stored = []
    }
    if (!Array.isArray(stored)) return
    let cancelled = false
    void (async () => {
      for (const root of stored) {
        if (typeof root !== 'string' || !root) continue
        const tree = await window.smartide.scanProject(root).catch(() => null)
        if (cancelled || !tree) continue
        setProjects((previous) =>
          previous.some((entry) => entry.root === tree.root) ? previous : [...previous, tree]
        )
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const toggleDir = (root: string, relative: string): void => {
    const key = dirKey(root, relative)
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleProject = (root: string): void => {
    setCollapsedProjects((previous) => {
      const next = new Set(previous)
      if (next.has(root)) next.delete(root)
      else next.add(root)
      return next
    })
  }

  const closeProject = (root: string): void => {
    const next = projects.filter((tree) => tree.root !== root)
    setProjects(next)
    persist(next)
  }

  const addProjectTree = (tree: ProjectTree, note: string): void => {
    if (projects.some((entry) => entry.root === tree.root)) {
      setCollapsedProjects((previous) => {
        const next = new Set(previous)
        next.delete(tree.root)
        return next
      })
      setNotice(`${tree.name} is already open.`)
      return
    }
    const next = [...projects, tree]
    setProjects(next)
    persist(next)
    setNotice(note)
  }

  const openFolder = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const tree = await window.smartide.openFolder()
      if (!tree) return
      addProjectTree(
        tree,
        tree.entries.length >= 3000
          ? `${tree.name} opened (list truncated at 3000 entries).`
          : `${tree.name} opened.`
      )
    } catch (error) {
      setNotice(`Could not open folder: ${cleanError(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const handleCloned = async (path: string, name: string): Promise<void> => {
    setCloneOpen(false)
    setBusy(true)
    try {
      const tree = await window.smartide.scanProject(path)
      if (!tree) {
        setNotice(`Cloned ${name}, but the folder could not be scanned.`)
        return
      }
      addProjectTree(tree, `${tree.name} cloned and opened.`)
    } catch (error) {
      setNotice(`Cloned ${name}, but opening it failed: ${cleanError(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const gitRootForEditor = (): string | null => {
    const current = editor.path
    if (current) {
      const match = projects.find(
        (tree) =>
          current === tree.root ||
          current.startsWith(`${tree.root}\\`) ||
          current.startsWith(`${tree.root}/`)
      )
      if (match) return match.root
    }
    return projects[0]?.root ?? null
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

  const openEntry = async (tree: ProjectTree, entry: ProjectEntry): Promise<void> => {
    if (entry.isDir) {
      toggleDir(tree.root, entry.relative)
      return
    }
    if (busy) return
    if (editor.dirty && !window.confirm(`Discard unsaved changes to ${editor.name}?`)) return
    setBusy(true)
    try {
      const file = await window.smartide.readFile(entry.path)
      if (file) {
        loadNonceRef.current += 1
        setLoad({ text: file.content, path: file.path, name: file.name, nonce: loadNonceRef.current })
        setNotice(null)
      }
    } catch (error) {
      setNotice(`Could not open ${entry.relative}: ${cleanError(error)}`)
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
          {projects.length ? (
            <>
              <span className="ide-project-name">
                {projects.length === 1 ? projects[0].name : `${projects.length} projects`}
              </span>
              <span
                className="ide-path"
                title={projects.map((tree) => tree.root).join('\n')}
              >
                {projects.length === 1
                  ? projects[0].root
                  : projects.map((tree) => tree.name).join(' · ')}
              </span>
            </>
          ) : (
            <span className="ide-path">No folder open</span>
          )}
        </div>
        <div className="ide-actions">
          <button onClick={() => void openFolder()} disabled={busy} title="Add another project folder">
            Add Project
          </button>
          <button
            onClick={() => setCloneOpen(true)}
            disabled={busy}
            title="Clone a GitHub or GitLab repository"
          >
            Clone
          </button>
          <button
            onClick={() => setGitOpen(gitRootForEditor())}
            disabled={busy || projects.length === 0}
            title="Branches, commits, push, pull, merge, rebase and pull requests"
          >
            Git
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
            {sideOpen && <span>Projects</span>}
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
          {sideOpen && (projects.length === 0 ? (
            <div className="ide-side-empty">
              <p>Open a folder to browse and edit files. Add as many projects as you need.</p>
              <button onClick={() => void openFolder()} disabled={busy}>
                Open Folder
              </button>
            </div>
          ) : (
            <div className="ide-tree">
              {projects.map((tree) => {
                const projectCollapsed = collapsedProjects.has(tree.root)
                return (
                  <div key={tree.root} className="ide-project-group">
                    <div
                      className={`ide-project-row ${projectCollapsed ? 'closed' : ''}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => toggleProject(tree.root)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          toggleProject(tree.root)
                        }
                      }}
                      title={tree.root}
                    >
                      <span className="ide-twist">{projectCollapsed ? '▸' : '▾'}</span>
                      <span className="ide-project-title">{tree.name}</span>
                      <span className="ide-project-count">{tree.entries.length}</span>
                      <button
                        type="button"
                        className="ide-mini ide-project-x"
                        aria-label={`Close ${tree.name}`}
                        title="Close this project"
                        onClick={(event) => {
                          event.stopPropagation()
                          closeProject(tree.root)
                        }}
                      >
                        ×
                      </button>
                    </div>
                    {!projectCollapsed &&
                      visibleFor(tree).map((entry) => {
                        const isCollapsed =
                          entry.isDir && collapsed.has(dirKey(tree.root, entry.relative))
                        return (
                          <button
                            key={entry.path}
                            className={`ide-row ${entry.isDir ? 'dir' : ''}`}
                            style={{ paddingLeft: `${24 + entry.depth * 14}px` }}
                            onClick={() => void openEntry(tree, entry)}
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
            workspace={gitRootForEditor()}
            onStateChange={setEditor}
            readCodeRef={readCodeRef}
            contextRef={contextRef}
            replaceRef={replaceRef}
          />
        </main>
      </div>

      <footer className="ide-foot">
        <span>
          {notice ??
            `${MOD}+Enter runs · Git panel: commit, branches, merge/rebase, push, PR · Tab accepts AI completion`}
        </span>
        <span>
          {projects.length
            ? `${projects.length} project${projects.length > 1 ? 's' : ''} · ${projects.reduce(
                (total, tree) => total + tree.entries.length,
                0
              )} entries`
            : 'No folder'}
        </span>
      </footer>

      {cloneOpen && (
        <CloneDialog
          onClose={() => setCloneOpen(false)}
          onCloned={(path, name) => void handleCloned(path, name)}
        />
      )}
      {gitOpen && (
        <GitPanel
          projects={projects.map((tree) => ({ root: tree.root, name: tree.name }))}
          initialRoot={gitOpen}
          onClose={() => setGitOpen(null)}
        />
      )}
    </div>
  )
}
