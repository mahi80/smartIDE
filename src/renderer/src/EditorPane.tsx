import { useEffect, useRef, useState } from 'react'
import type { MutableRefObject, ReactElement } from 'react'
import { basicSetup } from 'codemirror'
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import type { Extension } from '@codemirror/state'
import { Decoration, EditorView, keymap, placeholder } from '@codemirror/view'
import type { DecorationSet } from '@codemirror/view'
import {
  completeFromList,
  snippetCompletion,
  type CompletionSource
} from '@codemirror/autocomplete'
import { python, pythonLanguage } from '@codemirror/lang-python'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { markdown } from '@codemirror/lang-markdown'
import { sql } from '@codemirror/lang-sql'
import { yaml } from '@codemirror/lang-yaml'
import { oneDark } from '@codemirror/theme-one-dark'
import type { EditorSnapshot, HighlightTarget, LineRange, PythonResult } from '../../shared/types'
import { normalizeRootKey } from './designScope'
import { aiCompletion } from './aiComplete'
import { CsvTable, FileDataTable, JsonlTable } from './DataViews'
import { MarkdownLite } from './MarkdownLite'
import { NotebookView } from './NotebookView'
import { PdfViewer } from './PdfViewer'
import { MOD } from './platform'
import { SplitGrip, loadLayoutNumber, saveLayoutNumber } from './SplitGrip'
import { TerminalPane } from './TerminalPane'
import { readTheme, subscribeTheme, type ThemeMode } from './theme'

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
  binaryBase64?: string
  deferred?: boolean
}

export interface EditorRead {
  text: string
  selected: boolean
}

export interface OpenBrief {
  root: string
  name: string
  path: string
  text: string
  visible: boolean
  point: (range: LineRange | null, navigate?: boolean) => void
}

const briefName = /^(?:task|brief|brd|prd|assignment|requirements?|spec(?:ification)?|prompt)(?:[-_. ][\w .-]+)?\.(?:md|markdown|txt)$/i

interface EditorPaneProps {
  taskRoot?: string | null
  onBrief?: (brief: OpenBrief | null) => void
  load: EditorLoad | null
  workspace?: string | null
  remoteGuest?: boolean
  highlight?: HighlightTarget | null
  onStateChange?: (state: EditorStateInfo) => void
  readCodeRef?: MutableRefObject<(() => EditorRead) | null>
  contextRef?: MutableRefObject<(() => EditorSnapshot | null) | null>
  replaceRef?: MutableRefObject<((find: string, replacement: string) => boolean) | null>
}

type TabMode = 'edit' | 'preview' | 'table' | 'pdf' | 'notebook'

interface TabInfo {
  id: number
  name: string
  path: string | null
  dirty: boolean
  mode: TabMode
  binaryBase64?: string
  deferred?: boolean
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

const languageSlot = new Compartment()
const themeSlot = new Compartment()

const setAiHighlight = StateEffect.define<{ from: number; to: number } | null>()

const aiHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(setAiHighlight)) continue
      if (!effect.value) return Decoration.none
      return Decoration.set([
        Decoration.mark({ class: 'cm-ai-highlight' }).range(
          effect.value.from,
          effect.value.to
        )
      ])
    }
    return value.map(transaction.changes)
  },
  provide: (field) => EditorView.decorations.from(field)
})

const markTask = StateEffect.define<LineRange | null>()
const taskField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    if (transaction.docChanged) return Decoration.none
    for (const effect of transaction.effects) {
      if (!effect.is(markTask)) continue
      if (!effect.value) return Decoration.none
      const { fromLine, toLine } = effect.value
      const doc = transaction.newDoc
      return Decoration.set([
        Decoration.line({ class: 'cm-maya-start' }).range(doc.line(fromLine).from),
        Decoration.mark({ class: 'cm-ai-highlight cm-maya-point' }).range(doc.line(fromLine).from, doc.line(toLine).to)
      ], true)
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field)
})

function isMarkdown(name: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(name)
}

function isCsv(name: string): boolean {
  return /\.(csv|tsv|tab)$/i.test(name)
}

function isJsonl(name: string): boolean {
  return /\.(jsonl|ndjson)$/i.test(name)
}

function isPdf(name: string): boolean {
  return /\.pdf$/i.test(name)
}

function isNotebook(name: string): boolean {
  return /\.ipynb$/i.test(name)
}

function dockerKindFor(name: string): 'dockerfile' | 'compose' | null {
  if (/^dockerfile/i.test(name) || /\.dockerfile$/i.test(name)) return 'dockerfile'
  if (/^(docker-)?compose\.ya?ml$/i.test(name)) return 'compose'
  return null
}

function defaultMode(name: string): TabMode {
  if (isPdf(name)) return 'pdf'
  if (isNotebook(name)) return 'notebook'
  return isCsv(name) || isJsonl(name) ? 'table' : 'edit'
}

function languageFor(name: string): Extension {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  switch (ext) {
    case 'py':
    case 'pyw':
      return [python(), smartCompletion]
    case 'js':
    case 'mjs':
    case 'cjs':
      return javascript()
    case 'jsx':
      return javascript({ jsx: true })
    case 'ts':
    case 'mts':
    case 'cts':
      return javascript({ typescript: true })
    case 'tsx':
      return javascript({ jsx: true, typescript: true })
    case 'json':
    case 'jsonc':
    case 'webmanifest':
    case 'ipynb':
      return json()
    case 'html':
    case 'htm':
    case 'vue':
    case 'svelte':
      return html()
    case 'css':
    case 'scss':
    case 'less':
      return css()
    case 'md':
    case 'markdown':
    case 'mdx':
      return markdown()
    case 'sql':
      return sql()
    case 'yaml':
    case 'yml':
      return yaml()
    default:
      return []
  }
}

function placeholderFor(name: string): string {
  if (/\.py$/i.test(name)) {
    return `# Write Python here. ${MOD}+Enter runs the buffer. !pip install <pkg> installs a package.`
  }
  if (isMarkdown(name)) return `Markdown file — use Preview to render it. ${MOD}+S saves.`
  if (isCsv(name)) return 'Comma-separated values — switch to Raw to edit the text.'
  if (isJsonl(name)) return 'JSON Lines — switch to Raw to edit the records.'
  return `Edit ${name}. ${MOD}+S saves · ${MOD}+W closes the tab · ${MOD}+Enter runs (Python).`
}

const darkEditorTheme = EditorView.theme(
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
    },
    '.cm-ai-highlight': {
      backgroundColor: 'rgba(255, 196, 0, 0.2)',
      borderRadius: '2px',
      boxShadow: 'inset 0 0 0 1px rgba(255, 196, 0, 0.45)'
    }
  },
  { dark: true }
)

const lightEditorTheme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: '#ffffff', color: '#1f2328' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--mono)', overflow: 'auto' },
    '.cm-content': { padding: '8px 0', caretColor: '#0969da' },
    '.cm-gutters': { backgroundColor: '#f6f8fa', color: '#8c959f', border: 'none' },
    '.cm-activeLine': { backgroundColor: 'rgba(37, 99, 235, 0.06)' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(37, 99, 235, 0.09)', color: '#57606a' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'rgba(37, 99, 235, 0.2)'
    },
    '.cm-ai-highlight': {
      backgroundColor: 'rgba(255, 196, 0, 0.32)',
      borderRadius: '2px',
      boxShadow: 'inset 0 0 0 1px rgba(154, 103, 0, 0.45)'
    }
  },
  { dark: false }
)

const lightHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.modifier, tags.self, tags.null, tags.atom, tags.bool], color: '#cf222e' },
  { tag: [tags.string, tags.docString, tags.character, tags.attributeValue, tags.regexp, tags.escape, tags.url], color: '#0a3069' },
  { tag: [tags.number, tags.integer, tags.float, tags.unit, tags.color], color: '#0550ae' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: '#6e7781', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName], color: '#8250df' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: '#953800' },
  { tag: [tags.propertyName, tags.variableName, tags.definition(tags.variableName), tags.local(tags.variableName)], color: '#1f2328' },
  { tag: [tags.tagName], color: '#116329' },
  { tag: [tags.attributeName, tags.meta, tags.annotation, tags.processingInstruction], color: '#0550ae' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket, tags.paren, tags.brace, tags.squareBracket], color: '#57606a' },
  { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6], color: '#0550ae', fontWeight: '600' },
  { tag: [tags.link], color: '#0969da', textDecoration: 'underline' },
  { tag: [tags.emphasis], fontStyle: 'italic' },
  { tag: [tags.strong], fontWeight: '600' },
  { tag: [tags.invalid], color: '#82071e' }
])

const blueEditorTheme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: '#0a1b36', color: '#e6f0ff' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'var(--mono)', overflow: 'auto' },
    '.cm-content': { padding: '8px 0', caretColor: '#579dff' },
    '.cm-gutters': { backgroundColor: '#0d2444', color: '#7b93b5', border: 'none' },
    '.cm-activeLine': { backgroundColor: 'rgba(133, 184, 255, 0.07)' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(133, 184, 255, 0.12)', color: '#9fadbc' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'rgba(56, 139, 255, 0.35)'
    },
    '.cm-ai-highlight': {
      backgroundColor: 'rgba(255, 196, 0, 0.22)',
      borderRadius: '2px',
      boxShadow: 'inset 0 0 0 1px rgba(255, 196, 0, 0.5)'
    }
  },
  { dark: true }
)

const blueHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.modifier, tags.self, tags.null, tags.atom, tags.bool], color: '#ff7b86' },
  { tag: [tags.string, tags.docString, tags.character, tags.attributeValue, tags.regexp, tags.escape, tags.url], color: '#98c379' },
  { tag: [tags.number, tags.integer, tags.float, tags.unit, tags.color], color: '#79b8ff' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: '#8fa3bd', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName], color: '#c9a6ff' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: '#f5a97f' },
  { tag: [tags.propertyName, tags.variableName, tags.definition(tags.variableName), tags.local(tags.variableName)], color: '#e6f0ff' },
  { tag: [tags.tagName], color: '#57d9a3' },
  { tag: [tags.attributeName, tags.meta, tags.annotation, tags.processingInstruction], color: '#79b8ff' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket, tags.paren, tags.brace, tags.squareBracket], color: '#9fadbc' },
  { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6], color: '#79b8ff', fontWeight: '600' },
  { tag: [tags.link], color: '#85b8ff', textDecoration: 'underline' },
  { tag: [tags.emphasis], fontStyle: 'italic' },
  { tag: [tags.strong], fontWeight: '600' },
  { tag: [tags.invalid], color: '#ff8f8f' }
])

function editorThemeFor(mode: ThemeMode): Extension {
  if (mode === 'light') return [lightEditorTheme, syntaxHighlighting(lightHighlightStyle)]
  if (mode === 'blue') return [blueEditorTheme, syntaxHighlighting(blueHighlightStyle)]
  return [oneDark, darkEditorTheme]
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function EditorPane({
  load,
  workspace = null,
  remoteGuest = false,
  highlight = null,
  taskRoot,
  onBrief,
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
  const liveTimers = useRef(new Map<number, number>())
  const pathRef = useRef<string | null>(null)
  const nameRef = useRef('untitled.py')
  const noteTimer = useRef<number | null>(null)

  const initialTab: TabInfo = { id: 0, name: 'untitled.py', path: null, dirty: false, mode: 'edit' }
  const tabsRef = useRef<TabInfo[]>([initialTab])
  const nextIdRef = useRef(1)
  const activeIdRef = useRef(0)
  const statesRef = useRef(new Map<number, EditorState>())
  const [tabs, setTabs] = useState<TabInfo[]>([initialTab])
  const [activeId, setActiveId] = useState(0)
  const trackedBrief = useRef<number | null>(null)
  const [briefRevision, setBriefRevision] = useState(0)

  const [ready, setReady] = useState(false)
  const [cursor, setCursor] = useState('1:1')
  const [note, setNote] = useState<string | null>(null)
  const [output, setOutput] = useState<PythonResult | null>(null)
  const [termFocus, setTermFocus] = useState(0)
  const [termKey, setTermKey] = useState(0)
  const [termCommand, setTermCommand] = useState<{ text: string; nonce: number } | null>(null)
  const [running, setRunning] = useState(false)
  const [dockPct, setDockPct] = useState(() => loadLayoutNumber('smartide.layout.dock', 42))
  const [outputPct, setOutputPct] = useState(() => loadLayoutNumber('smartide.layout.output', 42))
  const [dockOpen, setDockOpen] = useState(() => {
    try {
      return window.localStorage.getItem('smartide.layout.dockOpen') !== '0'
    } catch {
      return true
    }
  })

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0]

  useEffect(() => {
    saveLayoutNumber('smartide.layout.dock', dockPct)
  }, [dockPct])

  useEffect(() => {
    saveLayoutNumber('smartide.layout.output', outputPct)
  }, [outputPct])

  useEffect(() => {
    try {
      window.localStorage.setItem('smartide.layout.dockOpen', dockOpen ? '1' : '0')
    } catch {
      /* storage unavailable */
    }
  }, [dockOpen])

  useEffect(() => {
    const off = subscribeTheme((mode) => {
      const view = viewRef.current
      if (!view) return
      const effect = themeSlot.reconfigure(editorThemeFor(mode))
      for (const [id, state] of statesRef.current) {
        if (id !== activeIdRef.current) {
          statesRef.current.set(id, state.update({ effects: effect }).state)
        }
      }
      view.dispatch({ effects: effect })
    })
    return off
  }, [])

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
  const closeRef = useRef<() => void>(() => {})
  const newRef = useRef<() => void>(() => {})
  const cycleRef = useRef<(delta: number) => void>(() => {})
  const runningRef = useRef(false)

  nameRef.current = activeTab?.name ?? 'untitled.py'
  pathRef.current = activeTab?.path ?? null

  const flash = (message: string): void => {
    setNote(message)
    if (noteTimer.current != null) window.clearTimeout(noteTimer.current)
    noteTimer.current = window.setTimeout(() => setNote(null), 2600)
  }

  const commitTabs = (next: TabInfo[]): void => {
    tabsRef.current = next
    setTabs(next)
  }

  const patchTab = (id: number, patch: Partial<TabInfo>): void => {
    commitTabs(tabsRef.current.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)))
  }

  const markDirty = (id: number): void => {
    const tab = tabsRef.current.find((entry) => entry.id === id)
    if (!tab) return
    if (!tab.dirty) patchTab(id, { dirty: true })
    if (!tab.path) return
    const previous = liveTimers.current.get(id)
    if (previous != null) window.clearTimeout(previous)
    liveTimers.current.set(
      id,
      window.setTimeout(() => {
        liveTimers.current.delete(id)
        const file = tabsRef.current.find((entry) => entry.id === id)
        if (!file?.path) return
        const state =
          id === activeIdRef.current ? viewRef.current?.state : statesRef.current.get(id)
        if (state) window.smartide.editorLive(file.path, state.doc.toString())
      }, 250)
    )
  }

  const makeState = (tab: TabInfo, text: string): EditorState =>
    EditorState.create({
      doc: text,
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
            key: 'Mod-w',
            run: () => {
              closeRef.current()
              return true
            }
          },
          {
            key: 'Mod-n',
            run: () => {
              newRef.current()
              return true
            }
          },
          {
            key: 'Mod-`',
            run: () => {
              terminalRef.current()
              return true
            }
          },
          {
            key: 'Ctrl-Tab',
            run: () => {
              cycleRef.current(1)
              return true
            }
          },
          {
            key: 'Ctrl-Shift-Tab',
            run: () => {
              cycleRef.current(-1)
              return true
            }
          }
        ]),
        basicSetup,
        languageSlot.of(languageFor(tab.name)),
        aiCompletion(),
        aiHighlightField,
        ...(briefName.test(tab.name) ? [taskField, EditorView.lineWrapping] : []),
        themeSlot.of(editorThemeFor(readTheme())),
        placeholder(placeholderFor(tab.name)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && briefName.test(tab.name)) setBriefRevision((value) => value + 1)
          if (update.docChanged && !loadingRef.current) {
            markDirty(tab.id)
          }
          if (update.docChanged || update.selectionSet) {
            const head = update.state.selection.main.head
            const line = update.state.doc.lineAt(head)
            setCursor(`${line.number}:${head - line.from + 1}`)
          }
        })
      ]
    })

  const activateTab = (id: number): void => {
    const view = viewRef.current
    if (!view) return
    if (id === activeIdRef.current) {
      view.focus()
      return
    }
    if (tabsRef.current.some((tab) => tab.id === activeIdRef.current)) {
      statesRef.current.set(activeIdRef.current, view.state)
    }
    const next = statesRef.current.get(id)
    if (!next) return
    view.setState(next)
    activeIdRef.current = id
    setActiveId(id)
    const head = next.selection.main.head
    const line = next.doc.lineAt(head)
    setCursor(`${line.number}:${head - line.from + 1}`)
    window.requestAnimationFrame(() => {
      try {
        view.focus()
      } catch {
        /* host not attached yet */
      }
    })
  }

  const addTab = (
    rawName: string,
    path: string | null,
    text: string,
    dirty: boolean,
    binaryBase64?: string,
    deferred = false
  ): void => {
    let name = rawName
    if (!path) {
      const taken = new Set(tabsRef.current.map((tab) => tab.name))
      if (taken.has(name)) {
        const dot = name.lastIndexOf('.')
        const base = dot > 0 ? name.slice(0, dot) : name
        const ext = dot > 0 ? name.slice(dot) : ''
        let serial = 2
        while (taken.has(`${base}-${serial}${ext}`)) serial += 1
        name = `${base}-${serial}${ext}`
      }
    }
    const id = nextIdRef.current
    nextIdRef.current += 1
    const tab: TabInfo = {
      id,
      name,
      path,
      dirty,
      mode: defaultMode(name),
      ...(binaryBase64 ? { binaryBase64 } : {}),
      ...(deferred ? { deferred: true } : {})
    }
    statesRef.current.set(id, makeState(tab, text))
    commitTabs([...tabsRef.current, tab])
    activateTab(id)
  }

  const closeTab = (id: number): void => {
    const tab = tabsRef.current.find((entry) => entry.id === id)
    if (!tab) return
    if (tab.dirty && !window.confirm(`Close ${tab.name} without saving?`)) return
    const timer = liveTimers.current.get(id)
    if (timer != null) {
      window.clearTimeout(timer)
      liveTimers.current.delete(id)
    }
    statesRef.current.delete(id)
    const index = tabsRef.current.findIndex((entry) => entry.id === id)
    const rest = tabsRef.current.filter((entry) => entry.id !== id)
    commitTabs(rest)
    if (id !== activeIdRef.current) return
    if (rest.length) {
      activateTab(rest[Math.min(index, rest.length - 1)].id)
      return
    }
    const fresh: TabInfo = {
      id: nextIdRef.current,
      name: 'untitled.py',
      path: null,
      dirty: false,
      mode: 'edit'
    }
    nextIdRef.current += 1
    statesRef.current.set(fresh.id, makeState(fresh, ''))
    commitTabs([fresh])
    activateTab(fresh.id)
  }

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const first = tabsRef.current[0]
    const state = makeState(first, '')
    statesRef.current.set(first.id, state)
    const view = new EditorView({ state, parent: host })
    viewRef.current = view
    setReady(true)
    return () => {
      for (const timer of liveTimers.current.values()) window.clearTimeout(timer)
      liveTimers.current.clear()
      if (noteTimer.current != null) window.clearTimeout(noteTimer.current)
      view.destroy()
      viewRef.current = null
    }
    // The editor view is created once; tabs are swapped through setState.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !highlight) return
    const tab = tabsRef.current.find((entry) => entry.id === activeIdRef.current)
    if (highlight.path && tab?.path && highlight.path !== tab.path) return
    const doc = view.state.doc
    const fromLine = Math.max(1, Math.min(doc.lines, Math.trunc(highlight.fromLine)))
    const toLine = Math.max(fromLine, Math.min(doc.lines, Math.trunc(highlight.toLine)))
    const from = doc.line(fromLine).from
    const to = doc.line(toLine).to
    view.dispatch({
      effects: [
        setAiHighlight.of({ from, to }),
        EditorView.scrollIntoView(from, { y: 'center' })
      ]
    })
    flash(`S · highlighted lines ${fromLine}–${toLine}`)
    // flash only sets a transient status note.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight])

  useEffect(() => {
    if (!onBrief) return
    const root = normalizeRootKey(taskRoot)
    const belongs = (tab: TabInfo) => Boolean(root && normalizeRootKey(tab.path)?.startsWith(`${root}/`))
    if (activeTab && briefName.test(activeTab.name) && belongs(activeTab)) trackedBrief.current = activeId
    const tab = tabs.find((entry) => entry.id === trackedBrief.current && belongs(entry))
    const state = tab?.id === activeId ? viewRef.current?.state : tab && statesRef.current.get(tab.id)
    if (!taskRoot || !tab?.path || !state || !state.field(taskField, false)) {
      trackedBrief.current = null
      onBrief(null)
      return
    }
    const doc = state.doc
    onBrief({
      root: taskRoot, name: tab.name, path: tab.path, text: doc.toString(),
      visible: activeId === tab.id && tab.mode === 'edit',
      point(range, navigate) {
        const view = viewRef.current
        const current = tabsRef.current.find((entry) => entry.id === tab.id && entry.path === tab.path)
        const background = activeIdRef.current !== tab.id
        const target = background ? statesRef.current.get(tab.id) : view?.state
        if (!view || !current || !target || target.doc !== doc) return
        const effect = markTask.of(range)
        if (background && !navigate) {
          if (!range) statesRef.current.set(tab.id, target.update({ effects: effect }).state)
          return
        }
        if (navigate) {
          if (current.mode !== 'edit') patchTab(tab.id, { mode: 'edit' })
          if (background) activateTab(tab.id)
        }
        view.dispatch({ effects: range ? [effect, EditorView.scrollIntoView(doc.line(range.fromLine).from, { y: 'center' })] : effect })
      }
    })
  }, [taskRoot, tabs, activeTab, activeId, briefRevision, onBrief])

  useEffect(() => {
    if (!activeTab) return
    onStateChange?.({ name: activeTab.name, path: activeTab.path, dirty: activeTab.dirty })
  }, [activeTab?.name, activeTab?.path, activeTab?.dirty, onStateChange, activeTab])

  useEffect(() => {
    if (activeTab?.mode !== 'edit') return
    const frame = window.requestAnimationFrame(() => viewRef.current?.requestMeasure())
    return () => window.cancelAnimationFrame(frame)
  }, [activeTab?.mode, activeId])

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
    if (load.path) {
      const existing = tabsRef.current.find((tab) => tab.path === load.path)
      if (existing) {
        activateTab(existing.id)
        return
      }
      addTab(load.name, load.path, load.text, false, load.binaryBase64, load.deferred)
      return
    }
    const active = tabsRef.current.find((tab) => tab.id === activeIdRef.current)
    const view = viewRef.current
    if (active && view && active.path == null && !active.dirty) {
      loadingRef.current = true
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: load.text },
        selection: { anchor: 0 }
      })
      loadingRef.current = false
      patchTab(active.id, { name: load.name, dirty: true })
      view.focus()
      return
    }
    addTab(load.name, null, load.text, true)
    // Opening a load creates or focuses a tab; re-running on nonce changes is the intent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load?.nonce, ready])

  useEffect(() => {
    return window.smartide.onFileChanged((info) => {
      const tab = tabsRef.current.find((entry) => entry.path === info.path)
      if (!tab || tab.deferred) return
      if (tab.id === activeIdRef.current) {
        const view = viewRef.current
        if (!view) return
        if (view.state.doc.toString() === info.content) return
        if (tab.dirty && !info.live) {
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
        patchTab(tab.id, { dirty: false })
        if (!info.live) flash('Reloaded after an external edit')
        return
      }
      const state = statesRef.current.get(tab.id)
      if (!state) return
      if (state.doc.toString() === info.content) return
      if (tab.dirty && !info.live) return
      const head = Math.min(state.selection.main.head, info.content.length)
      const transaction = state.update({
        changes: { from: 0, to: state.doc.length, insert: info.content },
        selection: { anchor: head }
      })
      statesRef.current.set(tab.id, transaction.state)
      patchTab(tab.id, { dirty: false })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const run = async (): Promise<void> => {
    const view = viewRef.current
    if (!view || runningRef.current) return
    const activeRunTab = tabsRef.current.find((entry) => entry.id === activeIdRef.current)
    if (activeRunTab?.deferred) {
      flash('Large data tables open in paged read-only view.')
      return
    }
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
    setDockOpen(true)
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
    addTab('untitled.py', null, '', false)
  }

  const open = async (): Promise<void> => {
    try {
      const file = await window.smartide.openFile()
      if (!file) return
      const existing = tabsRef.current.find((tab) => tab.path === file.path)
      if (existing) {
        activateTab(existing.id)
        return
      }
      addTab(file.name, file.path, file.content, false, file.binaryBase64, file.deferred)
      flash(`Opened ${file.name}`)
    } catch (error) {
      flash(`Open failed: ${cleanError(error)}`)
    }
  }

  const save = async (): Promise<void> => {
    const view = viewRef.current
    const tab = tabsRef.current.find((entry) => entry.id === activeIdRef.current)
    if (!view || !tab) return
    if (tab.mode === 'pdf') {
      flash('PDF files are shown read-only.')
      return
    }
    if (tab.deferred) {
      flash('Large data tables open in paged read-only view.')
      return
    }
    try {
      const saved = await window.smartide.saveFile(
        tab.path,
        view.state.doc.toString(),
        tab.name
      )
      if (!saved) return
      if (saved.name !== tab.name) {
        view.dispatch({ effects: languageSlot.reconfigure(languageFor(saved.name)) })
      }
      patchTab(tab.id, {
        path: saved.path,
        name: saved.name,
        dirty: false,
        mode: tab.mode === 'edit' ? defaultMode(saved.name) : tab.mode
      })
      flash(`Saved ${saved.name}`)
    } catch (error) {
      flash(`Save failed: ${cleanError(error)}`)
    }
  }

  const setTabMode = (mode: TabMode): void => {
    patchTab(activeIdRef.current, { mode })
  }

  const cycleTab = (delta: number): void => {
    const list = tabsRef.current
    if (list.length < 2) return
    const index = list.findIndex((tab) => tab.id === activeIdRef.current)
    const next = list[(index + delta + list.length) % list.length]
    activateTab(next.id)
  }

  const focusTerminal = (): void => {
    setDockOpen(true)
    setTermFocus((value) => value + 1)
  }

  const restartTerminal = (): void => {
    if (!window.confirm('Stop the running terminal and start a new session?')) return
    setTermKey((key) => key + 1)
  }

  const terminalCwd = workspace ?? (activeTab?.path ? activeTab.path.replace(/[\\/][^\\/]+$/, '') : null)

  const runDocker = async (kind: 'dockerfile' | 'compose'): Promise<void> => {
    if (!terminalCwd) {
      flash('Open a project folder before running Docker.')
      return
    }
    try {
      const status = await window.smartide.dockerStatus()
      if (!status.installed) {
        flash(
          'Docker was not found. With the Local Windows runtime install Docker Desktop; with the WSL runtime install Docker in the distro or enable its Docker Desktop WSL integration.'
        )
        return
      }
      if (!status.running) {
        flash('Docker is installed but the engine is not running — start it, then retry.')
        return
      }
    } catch {
      /* let the CLI report the real problem */
    }
    const folder = terminalCwd.split(/[\\/]/).filter(Boolean).pop() ?? 'smartide-app'
    const image =
      folder
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[-.]+|[-.]+$/g, '') || 'smartide-app'
    const command =
      kind === 'compose' ? 'docker compose up --build' : `docker build -t ${image}:latest .`
    setTermCommand({ text: command, nonce: Date.now() + Math.random() })
    focusTerminal()
    flash(`Sent to the terminal: ${command}`)
  }

  runRef.current = () => void run()
  saveRef.current = () => void save()
  openRef.current = () => void open()
  terminalRef.current = focusTerminal
  closeRef.current = () => closeTab(activeIdRef.current)
  newRef.current = newFile
  cycleRef.current = cycleTab

  const dockerKind = activeTab ? dockerKindFor(activeTab.name) : null
  const csvTab = activeTab ? isCsv(activeTab.name) : false
  const jsonlTab = activeTab ? isJsonl(activeTab.name) : false
  const tableTab = csvTab || jsonlTab
  const markdownTab = activeTab ? isMarkdown(activeTab.name) : false
  const notebookTab = activeTab ? isNotebook(activeTab.name) : false
  const pdfTab = activeTab ? isPdf(activeTab.name) : false
  const mode = activeTab?.mode ?? 'edit'
  const viewText =
    activeTab && mode !== 'edit' ? viewRef.current?.state.doc.toString() ?? '' : ''

  return (
    <section className="editor-pane" ref={paneRef}>
      <div className="editor-tabs" role="tablist" aria-label="Open files">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            role="tab"
            aria-selected={tab.id === activeId}
            className={`editor-tab ${tab.id === activeId ? 'active' : ''} ${tab.dirty ? 'dirty' : ''}`}
            title={tab.path ?? `${tab.name} (unsaved)`}
            onClick={() => activateTab(tab.id)}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.preventDefault()
                closeTab(tab.id)
              }
            }}
          >
            <span className="editor-tab-name">{tab.name}</span>
            {tab.dirty && <span className="editor-tab-dot">•</span>}
            <button
              type="button"
              className="editor-tab-x"
              aria-label={`Close ${tab.name}`}
              title="Close tab"
              onClick={(event) => {
                event.stopPropagation()
                closeTab(tab.id)
              }}
            >
              ×
            </button>
          </div>
        ))}
        {!remoteGuest && (
          <button
            type="button"
            className="editor-tab-add"
            onClick={newFile}
            title={`New file (${MOD}+N)`}
          >
            +
          </button>
        )}
      </div>

      <div className="editor-bar">
        <span className={`file-name ${activeTab?.dirty ? 'dirty' : ''}`}>
          {activeTab?.name ?? 'untitled.py'}
          {activeTab?.dirty ? ' •' : ''}
        </span>
        <div className="code-actions">
          {tableTab && (
            <>
              <button
                className={mode === 'table' ? 'on' : undefined}
                onClick={() => setTabMode('table')}
                title={jsonlTab ? 'View one JSON record per row' : 'View as a table'}
              >
                Table
              </button>
              {!activeTab?.deferred && (
                <button
                  className={mode === 'edit' ? 'on' : undefined}
                  onClick={() => setTabMode('edit')}
                  title="Edit the raw text"
                >
                  Raw
                </button>
              )}
              {activeTab?.deferred && <span className="editor-badge">Paged</span>}
            </>
          )}
          {markdownTab && (
            <button
              className={mode === 'preview' ? 'on' : undefined}
              onClick={() => setTabMode(mode === 'preview' ? 'edit' : 'preview')}
              title="Toggle rendered Markdown"
            >
              {mode === 'preview' ? 'Edit' : 'Preview'}
            </button>
          )}
          {notebookTab && (
            <button
              className={mode === 'notebook' ? 'on' : undefined}
              onClick={() => setTabMode(mode === 'notebook' ? 'edit' : 'notebook')}
              title="Toggle the Jupyter notebook viewer"
            >
              {mode === 'notebook' ? 'Raw JSON' : 'Notebook'}
            </button>
          )}
          {pdfTab && <span className="editor-badge">PDF</span>}
          {!remoteGuest && (
            <button onClick={newFile} title={`New scratch file (${MOD}+N)`}>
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
          {dockerKind && !remoteGuest && (
            <button
              onClick={() => void runDocker(dockerKind)}
              title={
                dockerKind === 'compose'
                  ? 'Run docker compose up --build in the terminal'
                  : 'Build this Dockerfile in the terminal'
              }
            >
              {dockerKind === 'compose' ? 'Compose Up' : 'Docker Build'}
            </button>
          )}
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

      <div className="editor-stage">
        <div
          className="editor-host"
          ref={hostRef}
          style={mode === 'edit' ? undefined : { display: 'none' }}
        />
        {mode === 'preview' && (
          <div className="editor-preview">
            <MarkdownLite text={viewText} />
          </div>
        )}
        {mode === 'table' && activeTab && (
          activeTab.path && !activeTab.dirty ? (
            <FileDataTable key={activeTab.path} path={activeTab.path} name={activeTab.name} />
          ) : jsonlTab ? (
            <JsonlTable text={viewText} name={activeTab.name} />
          ) : (
            <CsvTable text={viewText} name={activeTab.name} />
          )
        )}
        {mode === 'notebook' && activeTab && (
          <NotebookView text={viewText} name={activeTab.name} />
        )}
        {mode === 'pdf' && activeTab?.binaryBase64 && (
          <PdfViewer base64={activeTab.binaryBase64} name={activeTab.name} />
        )}
      </div>

      {dockOpen ? (
        <>
          <SplitGrip axis="y" onDelta={resizeDock} label="Resize the output and terminal dock" />

          <div className="editor-output" ref={dockRef} style={{ flexBasis: `${dockPct}%` }}>
            <div className="dock-section dock-output" style={{ flexBasis: `${outputPct}%` }}>
              <div className="editor-output-head">
                <span>Output</span>
                <div className="output-actions">
                  <button onClick={() => setOutput(null)} disabled={running}>
                    Clear
                  </button>
                  <button
                    onClick={() => setDockOpen(false)}
                    title="Hide the output and terminal panel"
                  >
                    Hide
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
                  <button
                    onClick={() => setDockOpen(false)}
                    title="Hide the output and terminal panel"
                  >
                    Hide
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
                    command={termCommand}
                  />
                </div>
              ) : (
                <div className="terminal-pane">
                  <span className="hint">Open a folder to start a terminal.</span>
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="editor-dock-collapsed">
          <span>Output · Terminal</span>
          <button onClick={() => setDockOpen(true)} title="Show the output and terminal panel">
            Show
          </button>
        </div>
      )}

      <div className="editor-status">
        <span>{note ?? `Ln ${cursor}`}</span>
        <span className="hint">{`${MOD}+Enter runs · ${MOD}+S saves · ${MOD}+W closes · ${MOD}+\` terminal`}</span>
      </div>
    </section>
  )
}
