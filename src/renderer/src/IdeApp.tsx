import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  CollabState,
  EditorSnapshot,
  HighlightTarget,
  LicenseStatus,
  MeetStatus,
  MayaSessionStatus,
  Mode,
  ProjectEntry,
  ProjectTree,
  RunInfo,
  UpdateStatus
} from '../../shared/types'
import { ChatPanel } from './ChatPanel'
import { DesignWorkspace } from './DesignWorkspace'
import { BrowserPanel } from './BrowserPanel'
import { ArtifactsDialog } from './ArtifactsPanel'
import { CheckpointsDialog } from './CheckpointsPanel'
import { ProjectMemoryDialog } from './ProjectMemoryPanel'
import { HubDialog } from './HubDialog'
import QaDialog from './QaDialog'
import { AddProjectDialog } from './AddProjectDialog'
import { CloneDialog } from './CloneDialog'
import { CodeGraphDialog } from './CodeGraphDialog'
import { EditorPane } from './EditorPane'
import type { EditorLoad, EditorRead, EditorStateInfo, OpenBrief } from './EditorPane'
import { GitPanel } from './GitPanel'
import { LicenseCard, LicenseDialog } from './LicenseCard'
import { Maya } from './Maya'
import { projectOverview, type WorkRequest } from '../../shared/mayaWork'
import { MOD } from './platform'
import { RunsPanel } from './RunsPanel'
import { SplitGrip, loadLayoutNumber, saveLayoutNumber } from './SplitGrip'
import { sameProjectRoot } from './designScope'
import { useTheme, type ThemeMode } from './theme'

const THEME_NEXT: Record<ThemeMode, ThemeMode> = { dark: 'light', light: 'blue', blue: 'dark' }
const THEME_LABELS: Record<ThemeMode, string> = { dark: 'Dark', light: 'Light', blue: 'Blue' }

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function resolveActiveRoot(list: ProjectTree[], preferred: string | null | undefined): string | null {
  if (preferred) {
    const match = list.find((tree) => sameProjectRoot(tree.root, preferred))
    if (match) return match.root
  }
  return list[0]?.root ?? null
}

export function IdeApp(): ReactElement {
  const [projects, setProjects] = useState<ProjectTree[]>([])
  const [activeRoot, setActiveRoot] = useState<string | null>(null)
  const projectsLoaded = useRef(false)
  const [chatBusy, setChatBusy] = useState(false)
  const [theme, setThemeMode] = useTheme()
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
  const [addOpen, setAddOpen] = useState(false)
  const [gitOpen, setGitOpen] = useState<string | null>(null)
  const [graphOpen, setGraphOpen] = useState<string | null>(null)
  const [chatOpen, setChatOpen] = useState(true)
  const [browserOpen, setBrowserOpen] = useState(false)
  const [artifactsOpen, setArtifactsOpen] = useState(false)
  const [qaOpen, setQaOpen] = useState(false)
  const [checkpointsOpen, setCheckpointsOpen] = useState(false)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [hubOpen, setHubOpen] = useState(false)
  const [runsOpen, setRunsOpen] = useState(false)
  const [runsExpanded, setRunsExpanded] = useState(false)
  const [focusRun, setFocusRun] = useState<{ id: string; at: number } | null>(null)
  const [activeRuns, setActiveRuns] = useState(0)
  const [runTrees, setRunTrees] = useState<Array<{ id: string; title: string; tree: ProjectTree }>>([])
  const [collab, setCollab] = useState<CollabState>({ role: 'none' })
  const collabRoleRef = useRef<CollabState['role']>('none')
  const isGuest = collab.role === 'guest'
  const [meetStatus, setMeetStatus] = useState<MeetStatus>({
    joined: false,
    muted: false,
    micAvailable: false
  })
  const [sideWidth, setSideWidth] = useState(() => loadLayoutNumber('smartide.layout.side', 260))
  const [chatWidth, setChatWidth] = useState(() => loadLayoutNumber('smartide.layout.chat', 384))
  const [browserWidth, setBrowserWidth] = useState(() => loadLayoutNumber('smartide.layout.browser', 520))
  const [version, setVersion] = useState('')
  const [license, setLicense] = useState<LicenseStatus | null>(null)
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [highlight, setHighlight] = useState<HighlightTarget | null>(null)
  const [brief, setBrief] = useState<OpenBrief | null>(null)
  const [guideHost, setGuideHost] = useState<HTMLDivElement | null>(null)
  const [mayaSession, setMayaSession] = useState<MayaSessionStatus | null>(null)
  const [work, setWork] = useState<{ session: MayaSessionStatus; request: WorkRequest } | null>(null)
  const [dismissed, setDismissed] = useState<string[]>([])

  useEffect(() => {
    return window.smartide.onIdeHighlight((target) => setHighlight({ ...target }))
  }, [])

  useEffect(() => {
    const onBusy = (event: Event): void => {
      setChatBusy(Boolean((event as CustomEvent<boolean>).detail))
    }
    window.addEventListener('smartide:chat-busy', onBusy)
    return () => window.removeEventListener('smartide:chat-busy', onBusy)
  }, [])

  useEffect(() => {
    if (!projectsLoaded.current || collabRoleRef.current === 'guest') return
    try {
      if (activeRoot) window.localStorage.setItem('smartide.activeProject', activeRoot)
      else window.localStorage.removeItem('smartide.activeProject')
    } catch {
      /* storage unavailable */
    }
  }, [activeRoot])

  useEffect(() => {
    let active = true
    void window.smartide.meet
      .status()
      .then((status) => {
        if (active) setMeetStatus(status)
      })
      .catch(() => undefined)
    const off = window.smartide.meet.onStatus((status) => setMeetStatus(status))
    return () => {
      active = false
      off()
    }
  }, [])

  useEffect(() => {
    void window.smartide
      .appVersion()
      .then((value) => setVersion(value))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    let alive = true
    const refresh = (): void => {
      void window.smartide
        .licenseStatus()
        .then((next) => {
          if (alive) setLicense(next)
        })
        .catch(() => undefined)
    }
    refresh()
    const timer = window.setInterval(refresh, 60 * 1000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.smartide
      .updateStatus()
      .then((next) => {
        if (alive) setUpdate(next)
      })
      .catch(() => undefined)
    const off = window.smartide.onUpdateStatus((next) => setUpdate(next))
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    if (isGuest) return
    return window.smartide.plans.onEvent((event) => {
      if (event.type === 'plan' && event.plan.status === 'draft') setRunsOpen(true)
    })
  }, [isGuest])

  useEffect(() => {
    if (isGuest) return
    let alive = true
    let debounce = 0
    const refresh = async (): Promise<void> => {
      const runs = await window.smartide.runs.list().catch((): RunInfo[] => [])
      const active = runs.filter((run) => Boolean(run.worktree) && !run.merged)
      const trees = await Promise.all(
        active.map(async (run) => {
          const tree = await window.smartide
            .scanProject(run.worktree as string)
            .catch(() => null)
          return tree ? { id: run.id, title: run.title || run.id, tree } : null
        })
      )
      if (alive) {
        setRunTrees(trees.filter((item): item is { id: string; title: string; tree: ProjectTree } => item !== null))
      }
    }
    const schedule = (): void => {
      window.clearTimeout(debounce)
      debounce = window.setTimeout(() => void refresh(), 700)
    }
    void refresh()
    const off = window.smartide.runs.onEvent((event) => {
      if (event.type !== 'delta' && event.type !== 'steer' && event.type !== 'note') schedule()
    })
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => {
      alive = false
      window.clearTimeout(debounce)
      window.clearInterval(timer)
      off()
    }
  }, [isGuest])

  useEffect(() => {
    saveLayoutNumber('smartide.layout.side', sideWidth)
  }, [sideWidth])

  useEffect(() => {
    saveLayoutNumber('smartide.layout.chat', chatWidth)
    saveLayoutNumber('smartide.layout.browser', browserWidth)
  }, [chatWidth])

  const resizeSide = (delta: number): void => {
    const maxSide = Math.max(150, Math.min(600, window.innerWidth - (chatOpen ? chatWidth : 0) - 360))
    setSideWidth((width) => Math.min(maxSide, Math.max(150, width + delta)))
  }

  const resizeChat = (delta: number): void => {
    const maxChat = Math.max(280, Math.min(800, window.innerWidth - (sideOpen ? sideWidth : 0) - 360))
    setChatWidth((width) => Math.min(maxChat, Math.max(280, width - delta)))
  }
  const resizeBrowser = (delta: number): void => {
    const maxBrowser = Math.max(360, Math.min(1100, window.innerWidth - (sideOpen ? sideWidth : 0) - 360))
    setBrowserWidth((width) => Math.min(maxBrowser, Math.max(360, width - delta)))
  }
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
    if (collabRoleRef.current === 'guest') return
    try {
      window.localStorage.setItem(
        'smartide.projects',
        JSON.stringify(list.map((tree) => tree.root))
      )
    } catch {
      /* storage unavailable */
    }
  }

  const loadStoredProjects = async (): Promise<void> => {
    projectsLoaded.current = true
    let stored: unknown = []
    let preferred: string | null = null
    try {
      stored = JSON.parse(window.localStorage.getItem('smartide.projects') ?? '[]')
      preferred = window.localStorage.getItem('smartide.activeProject')
    } catch {
      stored = []
    }
    if (!Array.isArray(stored)) {
      setProjects([])
      setActiveRoot(null)
      return
    }
    const trees: ProjectTree[] = []
    for (const root of stored) {
      if (typeof root !== 'string' || !root) continue
      const tree = await window.smartide.scanProject(root).catch(() => null)
      if (!tree || trees.some((entry) => sameProjectRoot(entry.root, tree.root))) continue
      trees.push(tree)
    }
    setProjects(trees)
    setActiveRoot(resolveActiveRoot(trees, preferred))
  }

  useEffect(() => {
    void loadStoredProjects()
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.smartide.collab
      .status()
      .then(async (state) => {
        if (cancelled) return
        collabRoleRef.current = state.role
        setCollab(state)
        if (state.role === 'guest') {
          const trees = await window.smartide.collab.projects().catch(() => [])
          if (!cancelled && trees.length) {
            setProjects(trees)
            setActiveRoot((current) => resolveActiveRoot(trees, current))
          }
        }
      })
      .catch(() => undefined)
    const off = window.smartide.collab.onUpdate((update) => {
      const previous = collabRoleRef.current
      collabRoleRef.current = update.state.role
      setCollab(update.state)
      if (update.projects) {
        setProjects(update.projects)
        setActiveRoot((current) => resolveActiveRoot(update.projects ?? [], current))
      }
      if (previous === 'guest' && update.state.role === 'none') void loadStoredProjects()
    })
    return () => {
      cancelled = true
      off()
    }
  }, [])

  useEffect(() => {
    window.smartide.collab.syncRoots(projects.map((tree) => tree.root))
  }, [projects])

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

  const selectProject = (root: string): void => {
    if (busy || chatBusy) return
    const match = projects.find((tree) => sameProjectRoot(tree.root, root))
    if (!match || sameProjectRoot(match.root, activeRoot)) return
    setActiveRoot(match.root)
    setCollapsedProjects((previous) => {
      const next = new Set(previous)
      next.delete(match.root)
      return next
    })
    setNotice(`Switched to ${match.name}.`)
  }

  const closeProject = (root: string): void => {
    if (chatBusy && sameProjectRoot(activeRoot, root)) {
      setNotice('Wait for the assistant to finish before closing the active project.')
      return
    }
    const next = projects.filter((tree) => !sameProjectRoot(tree.root, root))
    setProjects(next)
    persist(next)
    if (sameProjectRoot(activeRoot, root)) setActiveRoot(next[0]?.root ?? null)
  }

  const addProjectTree = (tree: ProjectTree, note: string): void => {
    const existing = projects.find((entry) => sameProjectRoot(entry.root, tree.root))
    if (existing) {
      setCollapsedProjects((previous) => {
        const next = new Set(previous)
        next.delete(existing.root)
        return next
      })
      if (!chatBusy) setActiveRoot(existing.root)
      setNotice(`${tree.name} is already open.`)
      return
    }
    const next = [...projects, tree]
    setProjects(next)
    persist(next)
    if (!chatBusy) setActiveRoot(tree.root)
    setNotice(note)
  }

  const handleProjectOpened = (tree: ProjectTree, note: string): void => {
    setAddOpen(false)
    addProjectTree(tree, note)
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
    if (activeRoot) {
      const active = projects.find((tree) => sameProjectRoot(tree.root, activeRoot))
      if (active) return active.root
    }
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
        : askMode === 'solve'
          ? 'Highlighting the relevant code and explaining that portion.'
          : askMode === 'plan'
            ? 'Planning from the editor content.'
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
    if (!chatBusy && !sameProjectRoot(activeRoot, tree.root)) {
      setActiveRoot(tree.root)
      setCollapsedProjects((previous) => {
        const next = new Set(previous)
        next.delete(tree.root)
        return next
      })
    }
    setBusy(true)
    try {
      if (/\.pdf$/i.test(entry.path)) {
        const binary = await window.smartide.readFileBase64(entry.path)
        if (binary) {
          loadNonceRef.current += 1
          setLoad({
            text: '',
            binaryBase64: binary.base64,
            path: binary.path,
            name: binary.name,
            nonce: loadNonceRef.current
          })
          setNotice(null)
        }
      } else {
        const file = await window.smartide.readFile(entry.path)
        if (file) {
          loadNonceRef.current += 1
          setLoad({ text: file.content, path: file.path, name: file.name, nonce: loadNonceRef.current, deferred: file.deferred })
          setNotice(null)
        }
      }
    } catch (error) {
      setNotice(`Could not open ${entry.relative}: ${cleanError(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const activeSession = !isGuest && mayaSession?.root === activeRoot && mayaSession?.sessionId ? mayaSession : null
  const tree = projects.find((item) => item.root === activeRoot)
  const welcome = activeSession && tree && !activeSession.history.length && !dismissed.includes(activeSession.sessionId!) && brief?.root !== activeRoot
  function startWork(request: WorkRequest) {
    if (!activeSession?.sessionId) return
    if (welcome) setDismissed([...dismissed, activeSession.sessionId])
    setWork({ session: activeSession, request })
  }
  return (
    <div className="ide">
      <header className="ide-top">
        <div className="ide-brand">
          <span className="ide-logo">S</span>
          SmartIDE
          {version && (
            <span className="ide-version" title="Installed SmartIDE version">
              v{version}
            </span>
          )}
          {license && (
            <button
              type="button"
              className={`ide-license ${license.state}`}
              onClick={() => setLicenseOpen(true)}
              title="Licence status and activation"
            >
              {license.state === 'licensed'
                ? 'Licensed'
                : license.state === 'expired'
                  ? 'Trial ended'
                  : `Trial ${license.daysLeft}d`}
            </button>
          )}
        </div>
        <div className="ide-project">
          {projects.length ? (
            <>
              <span className="ide-project-name">
                {projects.length === 1 ? projects[0].name : `${projects.length} projects`}
              </span>
              {projects.length > 1 && (
                <select
                  className="ide-project-select"
                  aria-label="Active project"
                  value={activeRoot ?? projects[0].root}
                  onChange={(event) => selectProject(event.target.value)}
                  disabled={busy || chatBusy}
                  title={
                    chatBusy
                      ? 'Wait for the assistant to finish before switching projects'
                      : 'Switch the active project for the assistant, design workspace, Git and terminal'
                  }
                >
                  {projects.map((tree) => (
                    <option key={tree.root} value={tree.root} title={tree.root}>
                      {tree.name}
                    </option>
                  ))}
                </select>
              )}
              <span
                className="ide-path"
                title={activeRoot ?? projects[0].root}
              >
                {activeRoot ?? projects[0].root}
              </span>
            </>
          ) : (
            <span className="ide-path">No folder open</span>
          )}
        </div>
        <div className="ide-actions">
          <button
            type="button"
            className="ide-theme-toggle"
            onClick={() => setThemeMode(THEME_NEXT[theme])}
            title={`Switch to the ${THEME_LABELS[THEME_NEXT[theme]]} theme`}
            aria-label={`Switch to ${THEME_LABELS[THEME_NEXT[theme]]} theme`}
          >
            {`${THEME_LABELS[THEME_NEXT[theme]]} theme`}
          </button>
          {isGuest && meetStatus.joined && (
            <button
              className={meetStatus.muted || !meetStatus.micAvailable ? 'on' : undefined}
              onClick={() => window.smartide.meet.toggleMic()}
              aria-pressed={meetStatus.muted || !meetStatus.micAvailable}
              title="Meeting microphone — muted by default so the host does not hear you"
            >
              {!meetStatus.micAvailable ? 'Enable microphone' : meetStatus.muted ? 'Unmute mic' : 'Mute mic'}
            </button>
          )}
          {!isGuest && (
            <button
              onClick={() => setAddOpen(true)}
              disabled={busy}
              title="Open a local folder or create a new Git project, optionally copied to GitHub, GitHub Enterprise, GitLab or GitLab Enterprise"
            >
              Add Project
            </button>
          )}
          {!isGuest && (
            <button
              onClick={() => setCloneOpen(true)}
              disabled={busy}
              title="Clone a GitHub, GitHub Enterprise, GitLab or GitLab Enterprise repository"
            >
              Clone
            </button>
          )}
          {!isGuest && (
            <button
              onClick={() => setGitOpen(gitRootForEditor())}
              disabled={busy || projects.length === 0}
              title="Branches, commits, push, pull, merge, rebase and pull requests"
            >
              Git
            </button>
          )}
          {!isGuest && (
            <button
              onClick={() => setGraphOpen(gitRootForEditor() ?? projects[0]?.root ?? null)}
              disabled={busy || projects.length === 0}
              title="Code dependency graph with blast radius and FR/NFR requirement coverage"
            >
              Graph
            </button>
          )}
          {!isGuest && (
            <button
              onClick={() => setArtifactsOpen(true)}
              title="Artifacts — design doc, implementation plans, walkthroughs and HTML/markdown files with search"
            >
              Artifacts
            </button>
          )}
          {!isGuest && (
            <button
              className={qaOpen ? 'on' : undefined}
              onClick={() => setQaOpen(true)}
              title="QA mode — isolated test runs, browser smoke and UI/UX audit, evidence report and fix handoff"
            >
              QA
            </button>
          )}
          {!isGuest && (
            <button
              onClick={() => setCheckpointsOpen(true)}
              disabled={projects.length === 0}
              title="Workspace checkpoints — changed files per agent turn and whole-workspace restore"
            >
              Checkpoints
            </button>
          )}
          {!isGuest && (
            <button
              onClick={() => setMemoryOpen(true)}
              title="Project memory — remembered decisions, conventions, commands and gotchas"
            >
              Memory
            </button>
          )}
          {!isGuest && (
            <button
              className={hubOpen ? 'on' : undefined}
              onClick={() => setHubOpen(true)}
              title="Hub — subagents, workflows, scheduled automations, plugin marketplace and remote SSH hosts"
            >
              Hub
            </button>
          )}
          {!isGuest && (
            <button
              className={browserOpen ? 'on' : undefined}
              onClick={() => setBrowserOpen((value) => !value)}
              title="Built-in browser — tabs, history, downloads, find in page, site rules and session recordings"
            >
              Browser
            </button>
          )}
          <button
            className={chatOpen ? 'on' : undefined}
            onClick={() => setChatOpen((value) => !value)}
            title={
              isGuest
                ? 'Host assistant — ask questions or request changes on the host'
                : 'Repository chat — ask questions or request changes'
            }
          >
            Chat
          </button>
          {!isGuest && (
            <button
              className={runsOpen ? 'on' : undefined}
              onClick={() => {
                setRunsOpen((value) => !value)
                if (runsOpen) setRunsExpanded(false)
              }}
              title="Background agent runs in isolated Git worktrees"
            >
              {activeRuns > 0 ? `Runs ${activeRuns}` : 'Runs'}
            </button>
          )}
          {!isGuest && (
            <button onClick={() => void window.smartide.restartPython()} title="Restart the Python kernel">
              Restart Kernel
            </button>
          )}
          {update && ['available', 'downloading', 'ready'].includes(update.state) && (
            <button
              className={`ide-update ${update.state}`}
              onClick={() => void window.smartide.installUpdate()}
              disabled={update.state === 'downloading'}
              title={
                update.state === 'ready'
                  ? 'Restart to install the downloaded update'
                  : update.state === 'downloading'
                    ? 'Downloading the update'
                    : `Download SmartIDE v${update.latestVersion}`
              }
            >
              {update.state === 'ready'
                ? `Restart v${update.latestVersion}`
                : update.state === 'downloading'
                  ? `Updating ${update.percent ?? 0}%`
                  : `Update v${update.latestVersion}`}
            </button>
          )}
          <button className="primary" onClick={() => void window.smartide.showOverlay()}>
            Assistant
          </button>
        </div>
      </header>

      <div className="ide-body">
        <aside
          className={sideOpen ? 'ide-side' : 'ide-side collapsed'}
          style={sideOpen ? { width: sideWidth } : undefined}
        >
          <div className="ide-side-head">
            {sideOpen && <span>Projects</span>}
            <div className="ide-side-tools">
              {sideOpen && !isGuest && (
                <button className="ide-mini" onClick={() => setAddOpen(true)} disabled={busy}>
                  Add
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
          {sideOpen && (projects.length === 0 && runTrees.length === 0 ? (
            <div className="ide-side-empty">
              <p>
                {isGuest
                  ? 'Waiting for the host to share the project tree…'
                  : 'Open a folder or create a new Git project. Add as many projects as you need.'}
              </p>
              {!isGuest && (
                <button onClick={() => setAddOpen(true)} disabled={busy}>
                  Open Folder
                </button>
              )}
            </div>
          ) : (
            <div className="ide-tree">
              {projects.map((tree) => {
                const projectCollapsed = collapsedProjects.has(tree.root)
                const isActive = sameProjectRoot(tree.root, activeRoot)
                return (
                  <div
                    key={tree.root}
                    className={isActive ? 'ide-project-group active' : 'ide-project-group'}
                  >
                    <div
                      className={`ide-project-row ${projectCollapsed ? 'closed' : ''}`}
                      role="button"
                      tabIndex={0}
                      aria-current={isActive ? 'true' : undefined}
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
                      {isActive && projects.length > 1 && (
                        <span className="ide-project-active">active</span>
                      )}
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
              {runTrees.map(({ id, title, tree }) => {
                const projectCollapsed = collapsedProjects.has(tree.root)
                return (
                  <div key={`run:${id}`} className="ide-project-group run">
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
                      <span className="ide-project-title">{title}</span>
                      <span className="ide-run-badge">agent</span>
                      <span className="ide-project-count">{tree.entries.length}</span>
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

        {sideOpen && <SplitGrip axis="x" onDelta={resizeSide} label="Resize the project panel" />}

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
          <div className="maya-guide-host" ref={setGuideHost}>
            {welcome && <section className="maya-welcome maya-task-row" aria-label="Maya project welcome">
              <strong>Maya · What would you like to do?</strong>
              <span>{projectOverview(tree).summary}</span>
              <button onClick={() => startWork({ goal: '', intent: 'Explore' })}>Explore or plan</button>
              <button onClick={() => startWork({ goal: '', intent: 'Review code' })}>Review code</button>
              <button onClick={() => startWork({ goal: '', intent: 'Add a feature', tracker: 'links' })}>Tickets &amp; pages</button>
              <button onClick={() => setDismissed([...dismissed, activeSession.sessionId!])}>Not now</button>
            </section>}
          </div>
          <EditorPane
            taskRoot={isGuest ? null : activeRoot}
            onBrief={setBrief}
            load={load}
            workspace={gitRootForEditor()}
            remoteGuest={isGuest}
            onStateChange={setEditor}
            readCodeRef={readCodeRef}
            contextRef={contextRef}
            replaceRef={replaceRef}
            highlight={highlight}
          />
          {!isGuest && (
            <RunsPanel
              open={runsOpen}
              expanded={runsExpanded}
              projects={projects}
              onToggleExpand={() => setRunsExpanded((value) => !value)}
              onClose={() => {
                setRunsOpen(false)
                setRunsExpanded(false)
              }}
              onActiveCount={setActiveRuns}
              focusRun={focusRun}
            />
          )}
        </main>

        {chatOpen && <SplitGrip axis="x" onDelta={resizeChat} label="Resize the assistant" />}

        {isGuest ? (
          <ChatPanel
            open={chatOpen}
            width={chatWidth}
            projects={projects}
            activeRoot={activeRoot}
            activePath={editor.path}
            activeName={editor.name}
            dirty={editor.dirty}
            guest
            readSnapshot={() => contextRef.current?.() ?? null}
            onClose={() => setChatOpen(false)}
          />
        ) : (
          <aside
            className={`ide-chat ${chatOpen ? '' : 'closed'}`}
            style={{ width: chatWidth }}
            aria-label="Assistant"
          >
            <div className="chat-head">
              <div className="chat-head-text">
                <span className="chat-title">Assistant</span>
              </div>
              <div className="chat-head-actions">
                <button
                  className="ide-mini"
                  onClick={() => setChatOpen(false)}
                  title="Hide the assistant"
                  aria-label="Hide assistant"
                >
                  ×
                </button>
              </div>
            </div>
            <DesignWorkspace
              key={activeRoot ?? 'no-project'}
              variant="embedded"
              projectRoot={activeRoot}
              work={tree && activeSession && work?.session === activeSession ? {
                tree, request: work.request, close: () => setWork(null),
                git: () => { setWork(null); setGitOpen(tree.root) },
                clone: () => { setWork(null); setCloneOpen(true) }
              } : undefined}
              guide={brief && brief.root === activeRoot && guideHost ? {
                brief, host: guideHost, session: activeSession?.sessionId ?? null, openDock: () => setChatOpen(true)
              } : undefined}
            />
          </aside>
        )}

        {!isGuest && browserOpen && (
          <SplitGrip axis="x" onDelta={resizeBrowser} label="Resize the browser" />
        )}
        {!isGuest && (
          <BrowserPanel
            open={browserOpen}
            width={browserWidth}
            projectRoot={activeRoot}
            onClose={() => setBrowserOpen(false)}
          />
        )}
      </div>

      {!isGuest && (
        <Maya
          key={activeRoot ?? 'no-project'}
          projectRoot={activeRoot}
          projects={projects}
          onSessionChange={setMayaSession}
          onWork={startWork}
          chatPanel={(sessionId) => (
            <ChatPanel
              mayaSessionId={sessionId}
              open
              variant="maya"
              projects={projects}
              activeRoot={activeRoot}
              activePath={editor.path}
              activeName={editor.name}
              dirty={editor.dirty}
              readSnapshot={() => contextRef.current?.() ?? null}
              onFocusRun={(runId) => {
                setFocusRun({ id: runId, at: Date.now() })
                setRunsOpen(true)
              }}
            />
          )}
        />
      )}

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

      {addOpen && !isGuest && (
        <AddProjectDialog
          onClose={() => setAddOpen(false)}
          onOpened={handleProjectOpened}
        />
      )}
      {cloneOpen && !isGuest && (
        <CloneDialog
          onClose={() => setCloneOpen(false)}
          onCloned={(path, name) => void handleCloned(path, name)}
        />
      )}
      {gitOpen && !isGuest && (
        <GitPanel
          projects={projects.map((tree) => ({ root: tree.root, name: tree.name }))}
          initialRoot={gitOpen}
          onClose={() => setGitOpen(null)}
        />
      )}
      {hubOpen && !isGuest && (
        <HubDialog
          projects={projects.map((tree) => ({ root: tree.root, name: tree.name }))}
          onClose={() => setHubOpen(false)}
        />
      )}
      {artifactsOpen && !isGuest && (
        <ArtifactsDialog
          projects={projects}
          onClose={() => setArtifactsOpen(false)}
          onOpenFile={(path) => {
            void window.smartide
              .readFile(path)
              .then((file) => {
                if (!file) return
                loadNonceRef.current += 1
                setLoad({ text: file.content, path: file.path, name: file.name, nonce: loadNonceRef.current, deferred: file.deferred })
                setNotice(null)
              })
              .catch((err: unknown) => setNotice(cleanError(err)))
          }}
        />
      )}
      {qaOpen && !isGuest && (
        <QaDialog
          projects={projects.map((tree) => ({ root: tree.root, name: tree.name }))}
          initialRoot={activeRoot}
          onClose={() => setQaOpen(false)}
          onOpenFile={(path) => {
            void window.smartide
              .readFile(path)
              .then((file) => {
                if (!file) return
                loadNonceRef.current += 1
                setLoad({ text: file.content, path: file.path, name: file.name, nonce: loadNonceRef.current, deferred: file.deferred })
                setNotice(null)
              })
              .catch((err: unknown) => setNotice(cleanError(err)))
          }}
          onOpenRuns={(runId) => {
            setQaOpen(false)
            setFocusRun({ id: runId, at: Date.now() })
            setRunsOpen(true)
          }}
        />
      )}
      {checkpointsOpen && !isGuest && (
        <CheckpointsDialog
          projects={projects.map((tree) => ({ root: tree.root, name: tree.name }))}
          onClose={() => setCheckpointsOpen(false)}
        />
      )}
      {memoryOpen && !isGuest && (
        <ProjectMemoryDialog
          root={activeRoot}
          projectName={projects.find((tree) => tree.root === activeRoot)?.name ?? 'this project'}
          onClose={() => setMemoryOpen(false)}
        />
      )}
      {graphOpen && !isGuest && (
        <CodeGraphDialog
          projects={projects.map((tree) => ({ root: tree.root, name: tree.name }))}
          initialRoot={graphOpen}
          allowExport={!isGuest}
          onClose={() => setGraphOpen(null)}
        />
      )}
      {licenseOpen && (
        <LicenseDialog
          status={license}
          onStatus={setLicense}
          onClose={() => setLicenseOpen(false)}
        />
      )}
      {license?.state === 'expired' && (
        <div className="license-wall" role="dialog" aria-modal="true" aria-label="Activate SmartIDE">
          <LicenseCard status={license} onStatus={setLicense} blocking />
        </div>
      )}
    </div>
  )
}
