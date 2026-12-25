import { useEffect, useRef, useState } from 'react'
import type {
  ClipboardEvent as ReactClipboardEvent,
  DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent,
  ReactElement
} from 'react'
import type {
  ChatAttachment,
  ChatContext,
  ChatToolEvent,
  ChatUsageInfo,
  ConversationMeta,
  ConversationRecord,
  EditorSnapshot,
  Mode,
  ModelOption,
  PlanInfo,
  ProjectTree,
  RunInfo,
  SettingsStatus,
  SttResult
} from '../../shared/types'
import {
  MAX_CHAT_ATTACHMENTS,
  createPastedTextAttachment,
  formatAttachmentSize,
  shouldCollapsePastedText
} from '../../shared/chatAttachments'
import { entriesToHistory, parseBtwCommand } from '../../shared/conversationCore'
import { stripHighlightTag } from '../../shared/highlightTag'
import { formatTokenCount } from '../../shared/usageCore'
import { chunkForSpeech, plainTextForSpeech } from '../../shared/voiceCore'
import { MicListener } from './audio'
import { DesignWorkspace } from './DesignWorkspace'
import { sameProjectRoot } from './designScope'
import { MarkdownLite } from './MarkdownLite'
import { McpAppFrame } from './McpAppFrame'

const MODE_LETTER: Record<Mode, string> = { plan: 'P', solve: 'S', explain: 'E' }

const MODE_TITLE: Record<Mode, string> = {
  plan: 'P — end-to-end plan from functional and non-functional requirements',
  solve: 'S — highlight editor code, or solve a coding task with code and tests',
  explain: 'E — explain the code or answer a question in a few bullets'
}

const MODE_PLACEHOLDER: Record<Mode, string> = {
  plan: 'Paste functional and non-functional requirements — P plans end to end…',
  solve: 'Ask about a code portion, or paste a coding task — S answers with code + tests…',
  explain: 'Ask about the repo or the code in the editor…'
}

interface ToolEntry extends ChatToolEvent {
  kind: 'tool'
}

interface ApprovalEntry {
  kind: 'approval'
  id: string
  command: string
  cwd: string
  decision?: 'allowed' | 'denied'
}

type Entry =
  | { kind: 'user'; id: number; text: string; attachments?: ChatAttachment[] }
  | { kind: 'assistant'; id: number; text: string; streaming: boolean; error?: boolean }
  | ToolEntry
  | ApprovalEntry
  | { kind: 'note'; id: number; text: string }

let nextEntryId = 1

const LEGACY_CHAT_STORE_KEY = 'smartide.chat.entries'

interface SideTab {
  id: number
  title: string
  entries: Entry[]
}

function persistableEntry(entry: Entry): Entry | null {
  if (entry.kind === 'user') {
    if (!entry.attachments?.length) return entry
    return {
      ...entry,
      attachments: entry.attachments.map((attachment) => ({
        name: attachment.name,
        mediaType: attachment.mediaType,
        path: attachment.path,
        size: attachment.size,
        ...(attachment.pasted ? { pasted: true } : {})
      }))
    }
  }
  if (entry.kind === 'note') return entry
  if (entry.kind === 'assistant' && !entry.streaming) return entry
  return null
}

function persistableEntries(entries: Entry[]): Entry[] {
  const out: Entry[] = []
  for (const entry of entries) {
    const kept = persistableEntry(entry)
    if (kept) out.push(kept)
  }
  return out
}

function formatConversationTime(stamp: number): string {
  const diff = Date.now() - stamp
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return new Date(stamp).toLocaleDateString()
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function agentState(status: string): { text: string; glyph: string } {
  switch (status) {
    case 'done':
      return { text: 'done', glyph: '✓' }
    case 'running':
      return { text: 'running', glyph: '▮' }
    case 'waiting':
      return { text: 'waiting', glyph: '!' }
    case 'paused':
      return { text: 'paused', glyph: '⏸' }
    case 'queued':
      return { text: 'queued', glyph: '·' }
    case 'failed':
      return { text: 'failed', glyph: '✗' }
    case 'cancelled':
      return { text: 'cancelled', glyph: '✗' }
    case 'interrupted':
      return { text: 'interrupted', glyph: '!' }
    default:
      return { text: 'pending', glyph: '·' }
  }
}

interface ChatPanelProps {
  open: boolean
  width?: number
  projects: ProjectTree[]
  activeRoot: string | null
  activePath: string | null
  activeName: string | null
  dirty: boolean
  guest?: boolean
  readSnapshot: () => EditorSnapshot | null
  onFocusRun?: (runId: string) => void
  onClose: () => void
}

export function ChatPanel({
  open,
  width = 384,
  projects,
  activeRoot,
  activePath,
  activeName,
  dirty,
  guest = false,
  readSnapshot,
  onFocusRun,
  onClose
}: ChatPanelProps): ReactElement {
  const [entries, setEntries] = useState<Entry[]>([])
  const [input, setInput] = useState('')
  const [mode, setMode] = useState<Mode>('explain')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('smartide:chat-busy', { detail: busy }))
  }, [busy])
  const [status, setStatus] = useState<SettingsStatus | null>(null)
  const [usage, setUsage] = useState<ChatUsageInfo | null>(null)
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelError, setModelError] = useState<string | null>(null)
  const [plans, setPlans] = useState<PlanInfo[]>([])
  const [agentRuns, setAgentRuns] = useState<RunInfo[]>([])
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([])
  const [attachError, setAttachError] = useState<string | null>(null)
  const [conversations, setConversations] = useState<ConversationMeta[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [navigatorOpen, setNavigatorOpen] = useState(false)
  const [view, setView] = useState<'chat' | 'design'>('chat')
  const [convQuery, setConvQuery] = useState('')
  const [sideTabs, setSideTabs] = useState<SideTab[]>([])
  const [activeSideId, setActiveSideId] = useState<number | null>(null)
  const [voiceOn, setVoiceOn] = useState(false)
  const [voiceLevel, setVoiceLevel] = useState(0)
  const [speaking, setSpeaking] = useState(false)
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null)

  useEffect(() => window.smartide.chat.onUsage((info) => setUsage(info)), [])
  const hydratedRef = useRef(false)
  const lastSavedRef = useRef('')
  const loadedRootRef = useRef<string | null>(null)
  const loadGenRef = useRef(0)
  const activeRootRef = useRef<string | null>(activeRoot)
  activeRootRef.current = activeRoot
  const streamTargetRef = useRef<'main' | number>('main')
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const micRef = useRef<MicListener | null>(null)
  const voiceOnRef = useRef(false)
  const busyRef = useRef(false)
  const speakGenRef = useRef(0)
  const transcribingRef = useRef(false)
  const streamTextRef = useRef('')
  const speakRef = useRef<(markdown: string) => void>(() => undefined)
  const sendRef = useRef<(text?: string) => void>(() => undefined)
  const handleVoiceRef = useRef<(samples: Float32Array) => Promise<void>>(async () => undefined)
  const entriesRef = useRef<Entry[]>(entries)
  const appContextsRef = useRef<Map<string, string>>(new Map())
  entriesRef.current = entries
  const activeIdRef = useRef<string | null>(activeId)
  activeIdRef.current = activeId

  useEffect(() => {
    busyRef.current = busy
  }, [busy])

  useEffect(() => {
    appContextsRef.current.clear()
  }, [activeId, activeRoot])

  useEffect(() => {
    return () => {
      voiceOnRef.current = false
      micRef.current?.stop()
      micRef.current = null
      speakGenRef.current += 1
      try {
        window.speechSynthesis?.cancel()
      } catch {
        /* speech synthesis unavailable */
      }
    }
  }, [])

  const updateStreamEntries = (updater: (previous: Entry[]) => Entry[]): void => {
    const target = streamTargetRef.current
    if (target === 'main') {
      setEntries(updater)
      return
    }
    setSideTabs((previous) =>
      previous.map((tab) => (tab.id === target ? { ...tab, entries: updater(tab.entries) } : tab))
    )
  }

  const hydrateConversation = (record: ConversationRecord): void => {
    const valid = record.entries as unknown as Entry[]
    nextEntryId = Math.max(
      nextEntryId,
      valid.reduce((max, entry) => Math.max(max, typeof entry.id === 'number' ? entry.id : 0), 0) + 1
    )
    lastSavedRef.current = JSON.stringify(persistableEntries(valid))
    setActiveId(record.id)
    setEntries(valid)
    setSideTabs([])
    setActiveSideId(null)
    setUsage(null)
    streamTargetRef.current = 'main'
    void window.smartide.chat
      .restore(entriesToHistory(record.entries))
      .catch(() => undefined)
  }

  const rememberConversation = (record: ConversationRecord): void => {
    const meta: ConversationMeta = {
      id: record.id,
      title: record.title,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      projectRoot: record.projectRoot,
      entryCount: record.entries.length,
      preview: ''
    }
    setConversations((previous) => [meta, ...previous.filter((item) => item.id !== record.id)])
  }

  const resetChatUi = (): void => {
    lastSavedRef.current = '[]'
    setActiveId(null)
    setEntries([])
    setSideTabs([])
    setActiveSideId(null)
    setUsage(null)
    streamTargetRef.current = 'main'
  }

  const flushConversation = async (
    root: string,
    list: Entry[],
    id: string | null
  ): Promise<void> => {
    if (guest) return
    const persistable = persistableEntries(list)
    if (!persistable.length && !id) return
    const payload = JSON.stringify(persistable)
    if (payload === lastSavedRef.current) return
    lastSavedRef.current = payload
    const record = await window.smartide.conversations
      .save({ id, entries: persistable, projectRoot: root })
      .catch(() => null)
    if (!record) return
    if (sameProjectRoot(activeRootRef.current, root)) {
      if (!activeIdRef.current) setActiveId(record.id)
      rememberConversation(record)
    }
  }

  useEffect(() => {
    if (guest) return
    if (!activeRoot) {
      loadGenRef.current += 1
      loadedRootRef.current = null
      setConversations([])
      resetChatUi()
      void window.smartide.chat.reset().catch(() => undefined)
      return
    }
    const generation = ++loadGenRef.current
    let cancelled = false
    const previousRoot = loadedRootRef.current
    const previousEntries = entriesRef.current
    const previousId = activeIdRef.current
    loadedRootRef.current = null
    void (async () => {
      if (previousRoot && previousRoot !== activeRoot) {
        await flushConversation(previousRoot, previousEntries, previousId)
      }
      if (cancelled || generation !== loadGenRef.current) return
      resetChatUi()
      setConversations([])
      await window.smartide.chat.reset().catch(() => undefined)
      if (cancelled || generation !== loadGenRef.current) return
      const list = await window.smartide.conversations
        .list(activeRoot)
        .catch(() => [] as ConversationMeta[])
      if (cancelled || generation !== loadGenRef.current) return
      setConversations(list)
      const active = await window.smartide.conversations.active(activeRoot).catch(() => null)
      if (cancelled || generation !== loadGenRef.current) return
      const target = list.find((item) => item.id === active) ?? list[0]
      if (target) {
        const record = await window.smartide.conversations.get(target.id).catch(() => null)
        if (cancelled || generation !== loadGenRef.current) return
        if (record) {
          hydrateConversation(record)
          loadedRootRef.current = activeRoot
        }
      } else {
        try {
          const legacy = window.localStorage.getItem(LEGACY_CHAT_STORE_KEY)
          if (legacy) {
            const parsed = JSON.parse(legacy) as unknown
            if (Array.isArray(parsed) && parsed.length) {
              const record = await window.smartide.conversations
                .save({ id: null, entries: parsed, projectRoot: activeRoot })
                .catch(() => null)
              if (record && !cancelled && generation === loadGenRef.current) {
                rememberConversation(record)
                hydrateConversation(record)
              }
            }
            window.localStorage.removeItem(LEGACY_CHAT_STORE_KEY)
          }
        } catch {
          /* ignore legacy storage */
        }
      }
      if (cancelled || generation !== loadGenRef.current) return
      hydratedRef.current = true
      loadedRootRef.current = activeRoot
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRoot, guest])

  useEffect(() => {
    if (guest || !activeRoot || loadedRootRef.current !== activeRoot) return
    const persistable = persistableEntries(entries)
    if (!persistable.length && !activeId) return
    const payload = JSON.stringify(persistable)
    if (payload === lastSavedRef.current) return
    const root = activeRoot
    const timer = window.setTimeout(() => {
      if (loadedRootRef.current !== root) return
      lastSavedRef.current = payload
      void window.smartide.conversations
        .save({ id: activeId, entries: persistable, projectRoot: root })
        .then((record) => {
          if (loadedRootRef.current !== root) return
          setActiveId((current) => current ?? record.id)
          rememberConversation(record)
        })
        .catch(() => undefined)
    }, 500)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, activeId, activeRoot, guest])

  useEffect(() => {
    if (!open || guest) return
    let cancelled = false
    void window.smartide.settings
      .status()
      .then((next) => {
        if (!cancelled) setStatus(next)
      })
      .catch(() => undefined)
    void window.smartide.settings
      .listModels('anthropic')
      .then((result) => {
        if (cancelled) return
        setModels(result.models)
        setModelError(result.ok ? null : (result.error ?? null))
      })
      .catch((error) => {
        if (!cancelled) setModelError(cleanError(error))
      })
    return () => {
      cancelled = true
    }
  }, [open, guest])

  useEffect(() => {
    const offs = [
      window.smartide.chat.onDelta((delta) => {
        if (!delta) return
        if (streamTargetRef.current === 'main') streamTextRef.current += delta
        updateStreamEntries((previous) => {
          const next = [...previous]
          const last = next[next.length - 1]
          if (last && last.kind === 'assistant' && last.streaming) {
            next[next.length - 1] = { ...last, text: last.text + delta }
          } else {
            next.push({
              kind: 'assistant',
              id: nextEntryId++,
              text: delta,
              streaming: true
            })
          }
          return next
        })
      }),
      window.smartide.chat.onTool((event) => {
        updateStreamEntries((previous) => {
          const index = previous.findIndex(
            (entry) => entry.kind === 'tool' && entry.id === event.id
          )
          if (index < 0) return [...previous, { kind: 'tool', ...event }]
          const next = [...previous]
          next[index] = { ...next[index], ...event, kind: 'tool' } as ToolEntry
          return next
        })
      }),
      window.smartide.chat.onApproval((request) => {
        updateStreamEntries((previous) => {
          if (previous.some((entry) => entry.kind === 'approval' && entry.id === request.id)) {
            return previous
          }
          return [
            ...previous,
            {
              kind: 'approval',
              id: request.id,
              command: request.command,
              cwd: request.cwd
            }
          ]
        })
      }),
      window.smartide.chat.onDone(({ aborted }) => {
        setBusy(false)
        const reply = streamTextRef.current
        streamTextRef.current = ''
        if (!aborted && reply.trim()) speakRef.current(reply)
        updateStreamEntries((previous) => {
          const next = [...previous]
          for (let i = next.length - 1; i >= 0; i -= 1) {
            const entry = next[i]
            if (entry.kind !== 'assistant') continue
            if (!entry.streaming) break
            next[i] = {
              ...entry,
              streaming: false,
              text: aborted ? `${entry.text}\n\n[stopped]` : entry.text
            }
            break
          }
          return next
        })
        streamTargetRef.current = 'main'
      }),
      window.smartide.chat.onError((message) => {
        setBusy(false)
        streamTextRef.current = ''
        updateStreamEntries((previous) => {
          const next = [...previous]
          for (let i = next.length - 1; i >= 0; i -= 1) {
            const entry = next[i]
            if (entry.kind !== 'assistant') continue
            if (!entry.streaming) break
            next[i] = {
              ...entry,
              streaming: false,
              error: true,
              text: entry.text ? `${entry.text}\n\n${message}` : message
            }
            return next
          }
          return [
            ...next,
            {
              kind: 'assistant',
              id: nextEntryId++,
              text: message,
              streaming: false,
              error: true
            }
          ]
        })
        streamTargetRef.current = 'main'
      })
    ]
    return () => {
      offs.forEach((off) => off())
    }
  }, [])

  useEffect(() => {
    if (!open || guest) return
    let cancelled = false
    void window.smartide.plans
      .list()
      .then((list) => {
        if (!cancelled) setPlans(list)
      })
      .catch(() => undefined)
    void window.smartide.runs
      .list()
      .then((list) => {
        if (!cancelled) setAgentRuns(list)
      })
      .catch(() => undefined)
    const offPlan = window.smartide.plans.onEvent((event) => {
      if (event.type === 'removed') {
        setPlans((previous) => previous.filter((plan) => plan.id !== event.planId))
        return
      }
      const plan = event.plan
      setPlans((previous) =>
        [plan, ...previous.filter((item) => item.id !== plan.id)].sort(
          (a, b) => b.createdAt - a.createdAt
        )
      )
    })
    const offRun = window.smartide.runs.onEvent((event) => {
      if (event.type === 'status' || event.type === 'done') {
        const run = event.run
        setAgentRuns((previous) => {
          const index = previous.findIndex((item) => item.id === run.id)
          if (index < 0) return [...previous, run]
          const next = [...previous]
          next[index] = run
          return next
        })
        return
      }
      if (event.type === 'removed') {
        setAgentRuns((previous) => previous.filter((run) => run.id !== event.runId))
        return
      }
      if (event.type === 'steer') {
        setAgentRuns((previous) =>
          previous.map((run) => (run.id === event.runId ? { ...run, lastSteer: event.text } : run))
        )
      }
    })
    return () => {
      cancelled = true
      offPlan()
      offRun()
    }
  }, [open, guest])

  useEffect(() => {
    const list = scrollRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [entries, busy])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  const attachmentRoot = (): string | null => {
    if (activeRoot) return activeRoot
    if (activePath) {
      const match = projects.find(
        (tree) =>
          activePath === tree.root ||
          activePath.startsWith(`${tree.root}\\`) ||
          activePath.startsWith(`${tree.root}/`)
      )
      if (match) return match.root
    }
    return projects[0]?.root ?? null
  }

  const pickAttachment = async (): Promise<void> => {
    if (busy || guest || !projects.length) return
    if (pendingAttachments.length >= MAX_CHAT_ATTACHMENTS) {
      setAttachError(`You can attach up to ${MAX_CHAT_ATTACHMENTS} files per message.`)
      return
    }
    setAttachError(null)
    try {
      const picked = await window.smartide.chat.pickAttachment(attachmentRoot())
      if (!picked.length) return
      setPendingAttachments((previous) =>
        [...previous, ...picked].slice(0, MAX_CHAT_ATTACHMENTS)
      )
    } catch (error) {
      setAttachError(cleanError(error))
    }
  }

  const removeAttachment = (index: number): void => {
    setPendingAttachments((previous) => previous.filter((_, itemIndex) => itemIndex !== index))
  }

  const send = (overrideText?: string): void => {
    const text = (overrideText ?? input).trim()
    const attachments = overrideText === undefined ? pendingAttachments : []
    if ((!text && attachments.length === 0) || busy) return
    if (!projects.length) {
      setEntries((previous) => [
        ...previous,
        { kind: 'note', id: nextEntryId++, text: 'Open a project folder first.' }
      ])
      return
    }
    const btw = activeSideId === null ? parseBtwCommand(text) : text || null
    const sideMode = btw !== null && activeSideId !== null ? true : Boolean(btw)
    const outgoing = btw ?? text
    if (sideMode && !outgoing) return
    const editorInActive =
      Boolean(activePath && activeRoot) &&
      (activePath === activeRoot ||
        activePath!.startsWith(`${activeRoot}\\`) ||
        activePath!.startsWith(`${activeRoot}/`))
    const appContext = [...appContextsRef.current.values()]
      .filter(Boolean)
      .join('\n\n')
      .trim()
    const context: ChatContext = {
      roots: projects.map((tree) => tree.root),
      activeRoot,
      activePath: editorInActive ? activePath : null,
      activeName: editorInActive ? activeName : null,
      dirty: editorInActive ? dirty : false,
      snapshot: editorInActive ? readSnapshot() : null,
      mode,
      attachments: attachments.length ? attachments : undefined,
      ...(appContext ? { appContext: appContext.slice(0, 12_000) } : {}),
      ...(sideMode ? { btw: true } : {})
    }
    if (overrideText === undefined) setInput('')
    setPendingAttachments([])
    setAttachError(null)
    setBusy(true)
    busyRef.current = true
    streamTextRef.current = ''
    stopSpeaking()
    let target: 'main' | number = 'main'
    if (sideMode) {
      let tabId = activeSideId
      if (tabId === null) {
        tabId = nextEntryId++
        const title = outgoing.replace(/\s+/g, ' ').slice(0, 48) || 'Side question'
        const tab: SideTab = { id: tabId, title, entries: [] }
        setSideTabs((previous) => [...previous, tab])
        setActiveSideId(tabId)
      }
      target = tabId
      streamTargetRef.current = tabId
      const userEntry: Entry = { kind: 'user', id: nextEntryId++, text: outgoing }
      setSideTabs((previous) =>
        previous.map((tab) =>
          tab.id === target ? { ...tab, entries: [...tab.entries, userEntry] } : tab
        )
      )
    } else {
      streamTargetRef.current = 'main'
      setEntries((previous) => [
        ...previous,
        {
          kind: 'user',
          id: nextEntryId++,
          text,
          attachments: attachments.length ? attachments : undefined
        }
      ])
    }
    void window.smartide.chat.send(outgoing, context).catch((error) => {
      setBusy(false)
      streamTargetRef.current = target
      updateStreamEntries((previous) => [
        ...previous,
        {
          kind: 'assistant',
          id: nextEntryId++,
          text: cleanError(error),
          streaming: false,
          error: true
        }
      ])
      streamTargetRef.current = 'main'
    })
  }

  const stop = (): void => {
    stopSpeaking()
    void window.smartide.chat.cancel()
  }

  function stopSpeaking(): void {
    speakGenRef.current += 1
    setSpeaking(false)
    try {
      window.speechSynthesis?.cancel()
    } catch {
      /* speech synthesis unavailable */
    }
    if (voiceOnRef.current) micRef.current?.setMuted(false)
  }

  function speakReply(markdown: string): void {
    if (!voiceOnRef.current) return
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
      setVoiceNotice('Speech synthesis is not available in this environment.')
      return
    }
    try {
      synth.cancel()
    } catch {
      /* ignore */
    }
    const chunks = chunkForSpeech(plainTextForSpeech(markdown))
    if (!chunks.length) return
    const generation = (speakGenRef.current += 1)
    setSpeaking(true)
    micRef.current?.setMuted(true)
    let remaining = chunks.length
    const finish = (): void => {
      if (generation !== speakGenRef.current) return
      remaining -= 1
      if (remaining > 0) return
      setSpeaking(false)
      if (voiceOnRef.current) micRef.current?.setMuted(false)
    }
    for (const chunk of chunks) {
      const utterance = new SpeechSynthesisUtterance(chunk)
      utterance.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US'
      utterance.rate = 1.02
      utterance.onend = finish
      utterance.onerror = finish
      synth.speak(utterance)
    }
  }

  async function handleVoiceSegment(samples: Float32Array): Promise<void> {
    if (!voiceOnRef.current || busyRef.current || transcribingRef.current) return
    transcribingRef.current = true
    try {
      const result: SttResult = await window.smartide.transcribe(samples)
      if (!voiceOnRef.current) return
      if (!result.ok) {
        setVoiceNotice(result.error ?? 'Speech-to-text failed.')
        return
      }
      const text = result.text.replace(/\s+/g, ' ').trim()
      if (text.length < 2 || busyRef.current) return
      setVoiceNotice(null)
      sendRef.current(text)
    } catch (error) {
      setVoiceNotice(`Speech-to-text failed: ${cleanError(error)}`)
    } finally {
      transcribingRef.current = false
    }
  }

  async function startVoice(): Promise<void> {
    if (voiceOnRef.current) return
    setVoiceNotice(null)
    const listener = new MicListener()
    try {
      await listener.start(
        (samples) => {
          void handleVoiceRef.current(samples)
        },
        (level) => setVoiceLevel(level),
        () => {
          if (!voiceOnRef.current) return
          voiceOnRef.current = false
          micRef.current = null
          setVoiceOn(false)
          setVoiceLevel(0)
          setVoiceNotice('Microphone disconnected.')
        }
      )
    } catch (error) {
      listener.stop()
      setVoiceNotice(`Microphone unavailable: ${cleanError(error)}`)
      return
    }
    micRef.current = listener
    voiceOnRef.current = true
    setVoiceOn(true)
  }

  function stopVoice(): void {
    voiceOnRef.current = false
    setVoiceOn(false)
    setVoiceLevel(0)
    const mic = micRef.current
    micRef.current = null
    mic?.stop()
    stopSpeaking()
  }

  function toggleVoice(): void {
    if (voiceOnRef.current) stopVoice()
    else void startVoice()
  }

  speakRef.current = speakReply
  sendRef.current = send
  handleVoiceRef.current = handleVoiceSegment

  const newChat = async (): Promise<void> => {
    if (busy || guest) return
    lastSavedRef.current = JSON.stringify(persistableEntries(entries))
    await window.smartide.chat.reset()
    setActiveId(null)
    setEntries([])
    setInput('')
    setPendingAttachments([])
    setAttachError(null)
    setSideTabs([])
    setActiveSideId(null)
    setUsage(null)
    streamTargetRef.current = 'main'
    inputRef.current?.focus()
  }

  const openConversation = async (id: string): Promise<void> => {
    if (busy) return
    setNavigatorOpen(false)
    if (id === activeId) return
    const record = await window.smartide.conversations.get(id).catch(() => null)
    if (!record) return
    if (activeRoot && record.projectRoot && !sameProjectRoot(record.projectRoot, activeRoot)) return
    hydrateConversation(record)
    if (activeRoot) {
      void window.smartide.conversations.setActive(id, activeRoot).catch(() => undefined)
    }
    setInput('')
    setPendingAttachments([])
    setAttachError(null)
  }

  const forkChat = async (): Promise<void> => {
    if (busy) return
    const record = await window.smartide.conversations
      .fork(activeId, persistableEntries(entries), activeRoot)
      .catch(() => null)
    if (!record) return
    rememberConversation(record)
    hydrateConversation(record)
    setNavigatorOpen(false)
  }

  const removeConversation = async (id: string): Promise<void> => {
    if (busy) return
    await window.smartide.conversations.delete(id).catch(() => false)
    setConversations((previous) => previous.filter((item) => item.id !== id))
    if (id === activeId) {
      await window.smartide.chat.reset()
      lastSavedRef.current = '[]'
      setActiveId(null)
      setEntries([])
      setSideTabs([])
      setActiveSideId(null)
    }
  }

  const closeSideTab = (id: number): void => {
    if (busy && activeSideId === id) return
    setSideTabs((previous) => previous.filter((tab) => tab.id !== id))
    if (activeSideId === id) setActiveSideId(null)
  }

  const onComposerDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    const raw =
      event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain')
    if (!raw.trim()) return
    event.preventDefault()
    const links = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
    if (!links.length) return
    const dropped = links.join('\n')
    setInput((previous) => (previous.trim() ? `${previous.trimEnd()}\n${dropped}` : dropped))
    inputRef.current?.focus()
  }

  const onComposerPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>): void => {
    if (guest || !projects.length) return
    const data = event.clipboardData
    if (!data || data.files.length > 0) return
    const text = data.getData('text/plain')
    if (!shouldCollapsePastedText(text)) return
    event.preventDefault()
    if (pendingAttachments.length >= MAX_CHAT_ATTACHMENTS) {
      setAttachError(`You can attach up to ${MAX_CHAT_ATTACHMENTS} files per message.`)
      return
    }
    const attachment = createPastedTextAttachment(
      text,
      pendingAttachments.map((pending) => pending.name)
    )
    if (!attachment) return
    setPendingAttachments((previous) => [...previous, attachment].slice(0, MAX_CHAT_ATTACHMENTS))
    setAttachError(null)
    inputRef.current?.focus()
  }

  const undo = async (): Promise<void> => {
    if (busy || guest) return
    try {
      const result = await window.smartide.chat.undo()
      setEntries((previous) => [
        ...previous,
        {
          kind: 'note',
          id: nextEntryId++,
          text: result.ok
            ? `Undid the last edit to ${result.path ? baseName(result.path) : 'a file'}. Chat context was reset.`
            : result.error ?? 'Nothing to undo.'
        }
      ])
    } catch (error) {
      setEntries((previous) => [
        ...previous,
        { kind: 'note', id: nextEntryId++, text: cleanError(error) }
      ])
    }
  }

  const decide = (id: string, allow: boolean): void => {
    if (guest) return
    setEntries((previous) =>
      previous.map((entry) =>
        entry.kind === 'approval' && entry.id === id
          ? { ...entry, decision: allow ? 'allowed' : 'denied' }
          : entry
      )
    )
    void window.smartide.chat.approve(id, allow)
  }

  const onComposerKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  const switchModel = async (id: string): Promise<void> => {
    if (!id || id === status?.model) return
    try {
      const result = await window.smartide.settings.saveModel(id, 'anthropic')
      setStatus(result.status)
      setModelError(result.ok ? null : (result.error ?? 'Could not switch models.'))
    } catch (error) {
      setModelError(cleanError(error))
    }
  }

  const model = status?.model ?? ''
  const visibleEntries =
    activeSideId === null
      ? entries
      : (sideTabs.find((tab) => tab.id === activeSideId)?.entries ?? [])
  const scopedConversations = conversations.filter(
    (conversation) =>
      !activeRoot ||
      !conversation.projectRoot ||
      sameProjectRoot(conversation.projectRoot, activeRoot)
  )
  const filteredConversations = scopedConversations.filter((conversation) => {
    const query = convQuery.trim().toLowerCase()
    if (!query) return true
    return (
      conversation.title.toLowerCase().includes(query) ||
      conversation.preview.toLowerCase().includes(query)
    )
  })
  const scopedPlans = activeRoot
    ? plans.filter((plan) => sameProjectRoot(plan.root, activeRoot))
    : []
  const scopedAgentRuns = activeRoot
    ? agentRuns.filter((run) => sameProjectRoot(run.root, activeRoot))
    : []
  const agentPlan =
    scopedPlans.find((plan) => plan.status === 'running' || plan.status === 'interrupted') ??
    scopedPlans.find((plan) => plan.steps.some((step) => step.runId)) ??
    scopedPlans[0] ??
    null

  const toggleAgent = (run: RunInfo | null, status: string): void => {
    if (!run || !['running', 'waiting', 'paused'].includes(status)) return
    const action =
      status === 'paused'
        ? window.smartide.runs.resume(run.id)
        : window.smartide.runs.pause(run.id)
    void action.catch(() => undefined)
  }

  return (
    <aside className={`ide-chat ${open ? '' : 'closed'}`} style={{ width }}>
      <div className="chat-head">
        <div className="chat-head-text">
          <span className="chat-title">Assistant</span>
          {!guest && view === 'chat' && (
            <select
              className="chat-model-select"
              value={model}
              onChange={(event) => void switchModel(event.target.value)}
              disabled={busy || models.length === 0}
              title={modelError ?? 'Model used for the repository chat'}
              aria-label="Chat model"
            >
              {!model && <option value="">Loading…</option>}
              {model && !models.some((option) => option.id === model) && (
                <option value={model}>{model}</option>
              )}
              {models.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.displayName}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="chat-head-actions">
          {!guest && view === 'chat' && (
            <>
              <button
                className={navigatorOpen ? 'ide-mini on' : 'ide-mini'}
                onClick={() => setNavigatorOpen((value) => !value)}
                title="Conversation history"
                aria-pressed={navigatorOpen}
              >
                Chats
              </button>
              <button
                className="ide-mini"
                onClick={() => void forkChat()}
                disabled={busy || entries.length === 0}
                title="Fork this conversation into a new chat"
              >
                Fork
              </button>
            </>
          )}
          {view === 'chat' && !guest && (
            <>
              <button className="ide-mini" onClick={() => void newChat()} disabled={busy} title="Start a new chat">
                New
              </button>
              <button className="ide-mini" onClick={() => void undo()} disabled={busy} title="Undo the last file edit">
                Undo
              </button>
            </>
          )}
          <button className="ide-mini" onClick={onClose} title="Hide the assistant" aria-label="Hide assistant">
            ×
          </button>
        </div>
      </div>

      {!guest && (
        <div className="chat-view-tabs" role="tablist" aria-label="Assistant view">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'design'}
            className={view === 'design' ? 'chat-view-tab on' : 'chat-view-tab'}
            onClick={() => setView('design')}
          >
            Design
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'chat'}
            className={view === 'chat' ? 'chat-view-tab on' : 'chat-view-tab'}
            onClick={() => setView('chat')}
          >
            Chat
          </button>
        </div>
      )}

      {view === 'design' && !guest && (
        <DesignWorkspace
          key={activeRoot ?? 'no-project'}
          variant="embedded"
          projectRoot={activeRoot}
        />
      )}

      {view === 'chat' && (
        <>
      {!guest && navigatorOpen && (
        <div className="chat-nav" aria-label="Conversation history">
          <div className="chat-nav-scope" title={activeRoot ?? undefined}>
            {activeRoot ? `Project: ${baseName(activeRoot)}` : 'No project selected'}
          </div>
          <input
            className="chat-nav-search"
            value={convQuery}
            onChange={(event) => setConvQuery(event.target.value)}
            placeholder="Search conversations"
            spellCheck={false}
            autoFocus
          />
          <div className="chat-nav-list">
            {filteredConversations.length === 0 && (
              <div className="chat-nav-empty">
                {!activeRoot
                  ? 'Open a project folder to see its conversations.'
                  : scopedConversations.length === 0
                    ? 'No conversations in this project yet.'
                    : 'No matches.'}
              </div>
            )}
            {filteredConversations.map((conversation) => (
              <div
                key={conversation.id}
                className={conversation.id === activeId ? 'chat-nav-item on' : 'chat-nav-item'}
              >
                <button
                  type="button"
                  className="chat-nav-open"
                  onClick={() => void openConversation(conversation.id)}
                  disabled={busy && conversation.id !== activeId}
                  title={conversation.preview || conversation.title}
                >
                  <span className="chat-nav-title">{conversation.title}</span>
                  <span className="chat-nav-meta">
                    {conversation.entryCount} entries · {formatConversationTime(conversation.updatedAt)}
                  </span>
                </button>
                <button
                  type="button"
                  className="chat-nav-del"
                  onClick={() => void removeConversation(conversation.id)}
                  disabled={busy}
                  title={`Delete ${conversation.title}`}
                  aria-label={`Delete conversation ${conversation.title}`}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {!guest && sideTabs.length > 0 && (
        <div className="chat-tabs" role="tablist" aria-label="Side questions">
          <button
            type="button"
            role="tab"
            aria-selected={activeSideId === null}
            className={activeSideId === null ? 'chat-tab on' : 'chat-tab'}
            onClick={() => setActiveSideId(null)}
          >
            Main chat
          </button>
          {sideTabs.map((tab) => (
            <span key={tab.id} className={activeSideId === tab.id ? 'chat-tab on' : 'chat-tab'}>
              <button
                type="button"
                role="tab"
                aria-selected={activeSideId === tab.id}
                className="chat-tab-label"
                onClick={() => setActiveSideId(tab.id)}
                title={`/btw: ${tab.title}`}
              >
                ↳ {tab.title}
              </button>
              <button
                type="button"
                className="chat-tab-x"
                onClick={() => closeSideTab(tab.id)}
                disabled={busy && activeSideId === tab.id}
                aria-label="Close side question"
                title="Close side question"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {!guest && agentPlan && agentPlan.steps.length > 0 && activeSideId === null && (
        <div className="chat-agents" aria-label="Plan agents">
          {agentPlan.steps.map((step) => {
            const run = step.runId ? scopedAgentRuns.find((item) => item.id === step.runId) ?? null : null
            const status = run?.status ?? step.status
            const state = agentState(status)
            const canToggle = Boolean(run) && ['running', 'waiting', 'paused'].includes(status)
            return (
              <div key={step.id} className={`chat-agent ${status}`} title={step.task}>
                <button
                  type="button"
                  className="chat-agent-title"
                  onClick={() => {
                    if (step.runId) onFocusRun?.(step.runId)
                  }}
                  disabled={!step.runId || !onFocusRun}
                  title={
                    step.runId
                      ? `${step.label} (${step.id}): ${step.title} — show in Runs panel`
                      : `${step.label} (${step.id}): ${step.title}`
                  }
                >
                  <span className="chat-agent-label">{step.label}</span>
                  <span className="chat-agent-name">{step.title}</span>
                </button>
                <button
                  type="button"
                  className="chat-agent-state"
                  onClick={() => toggleAgent(run, status)}
                  disabled={!canToggle}
                  title={
                    status === 'paused'
                      ? `Resume ${step.label}`
                      : canToggle
                        ? `Pause ${step.label}${run?.lastSteer ? ` · last steer: ${run.lastSteer}` : ''}`
                        : `${step.label} is ${state.text}`
                  }
                  aria-label={
                    status === 'paused' ? `Resume agent ${step.label}` : `Agent ${step.label} ${state.text}`
                  }
                >
                  {state.text} <span className="chat-agent-glyph">{state.glyph}</span>
                </button>
              </div>
            )
          })}
        </div>
      )}

      {status && !guest && !status.hasKey && status.openRouterKeySource === 'none' && (
        <div className="chat-banner">
          <span>No Anthropic or OpenRouter API key. Add one in the assistant overlay under Settings.</span>
          <button className="ide-mini" onClick={() => void window.smartide.showOverlay()}>
            Open assistant
          </button>
        </div>
      )}

      <div className="chat-scroll" ref={scrollRef}>
        {visibleEntries.length === 0 && activeSideId === null && (
          <div className="chat-empty">
            <p>
              {guest
                ? 'Ask about the shared workspace. The assistant runs on the host with its API key; edits and commands happen on the host machine.'
                : 'Ask about this repository or request a change. I can list and search files, read code, edit files, and run commands after you approve them.'}
            </p>
            <p className="hint">
              Try “Where is the entry point?”, “Explain how the validator works”, or “Add tests
              for the pairing token sweep”.
            </p>
          </div>
        )}

        {visibleEntries.map((entry) => {
          if (entry.kind === 'user') {
            return (
              <div key={`u-${entry.id}`} className="chat-entry user">
                <div className="chat-user-bubble">
                  {entry.attachments && entry.attachments.length > 0 && (
                    <div className="chat-user-attachments">
                      {entry.attachments.map((attachment, index) => (
                        <span
                          key={index}
                          className={`chat-user-attachment${attachment.pasted ? ' pasted' : ''}`}
                          title={
                            attachment.path ??
                            (attachment.pasted ? `${attachment.name} (pasted text)` : attachment.name)
                          }
                        >
                          {attachment.data && attachment.mediaType.startsWith('image/') ? (
                            <img
                              src={`data:${attachment.mediaType};base64,${attachment.data}`}
                              alt={attachment.name}
                            />
                          ) : (
                            <span className="chat-attachment-glyph">
                              {attachment.pasted ? '≣' : '▤'}
                            </span>
                          )}
                          <span>{attachment.name}</span>
                        </span>
                      ))}
                    </div>
                  )}
                  {entry.text && <span>{entry.text}</span>}
                </div>
              </div>
            )
          }
          if (entry.kind === 'assistant') {
            return (
              <div
                key={`a-${entry.id}`}
                className={`chat-entry assistant ${entry.error ? 'error' : ''}`}
              >
                <MarkdownLite
                  text={stripHighlightTag(entry.text)}
                  onEdit={(code) => void window.smartide.openInIde(code)}
                />
                {entry.streaming && <span className="caret" />}
              </div>
            )
          }
          if (entry.kind === 'tool') {
            return (
              <div
                key={`t-${entry.id}`}
                className={`chat-tool ${entry.status}${entry.app ? ' has-app' : ''}`}
              >
                <div className="chat-tool-row">
                  <span className="chat-tool-dot" />
                  <span className="chat-tool-label" title={entry.label}>
                    {entry.label}
                  </span>
                  {entry.detail && <span className="chat-tool-detail">{entry.detail}</span>}
                </div>
                {entry.app && !guest && (
                  <McpAppFrame
                    app={entry.app}
                    onMessage={(text) => {
                      if (busyRef.current) return
                      const trimmed = text.trim()
                      if (trimmed) sendRef.current(trimmed)
                    }}
                    onModelContext={(appId, text) => {
                      if (text.trim()) appContextsRef.current.set(appId, text.trim())
                      else appContextsRef.current.delete(appId)
                    }}
                  />
                )}
              </div>
            )
          }
          if (entry.kind === 'approval') {
            return (
              <div key={`c-${entry.id}`} className="chat-approval">
                <div className="chat-approval-title">Run this command?</div>
                <code className="chat-approval-command">{entry.command}</code>
                <span className="chat-approval-cwd">{entry.cwd}</span>
                {entry.decision ? (
                  <span className={`chat-approval-decision ${entry.decision}`}>
                    {entry.decision === 'allowed' ? 'Allowed' : 'Denied'}
                  </span>
                ) : guest ? (
                  <span className="chat-approval-decision">Waiting for the host to approve</span>
                ) : (
                  <div className="chat-approval-actions">
                    <button className="primary" onClick={() => decide(entry.id, true)}>
                      Allow
                    </button>
                    <button className="danger" onClick={() => decide(entry.id, false)}>
                      Deny
                    </button>
                  </div>
                )}
              </div>
            )
          }
          return (
            <div key={`n-${entry.id}`} className="chat-note">
              {entry.text}
            </div>
          )
        })}

        {busy && (
          <div className="chat-working">
            <span className="caret" /> Working…
          </div>
        )}
      </div>

      <div
        className="chat-compose"
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes('text/uri-list') || event.dataTransfer.types.includes('text/plain')) {
            event.preventDefault()
          }
        }}
        onDrop={onComposerDrop}
      >
        <div className="modes chat-modes" role="group" aria-label="Assistant mode">
          {(['plan', 'solve', 'explain'] as Mode[]).map((value) => (
            <button
              key={value}
              className={mode === value ? 'mode on' : 'mode'}
              onClick={() => setMode(value)}
              title={MODE_TITLE[value]}
              aria-label={MODE_TITLE[value]}
            >
              {MODE_LETTER[value]}
            </button>
          ))}
        </div>
        {pendingAttachments.length > 0 && (
          <div className="chat-attachments" aria-label="Attached files">
            {pendingAttachments.map((attachment, index) => (
              <span
                key={`${attachment.name}-${index}`}
                className={`chat-attachment-chip${attachment.pasted ? ' pasted' : ''}`}
                title={
                  attachment.path ??
                  (attachment.pasted ? `${attachment.name} (pasted into the message)` : attachment.name)
                }
              >
                {attachment.data && attachment.mediaType.startsWith('image/') ? (
                  <img
                    src={`data:${attachment.mediaType};base64,${attachment.data}`}
                    alt={attachment.name}
                  />
                ) : (
                  <span className="chat-attachment-glyph">
                    {attachment.pasted ? '≣' : '▤'}
                  </span>
                )}
                <span className="chat-attachment-name">{attachment.name}</span>
                <span className="chat-attachment-size">
                  {formatAttachmentSize(attachment.size)}
                </span>
                <button
                  type="button"
                  className="chat-attachment-x"
                  onClick={() => removeAttachment(index)}
                  disabled={busy}
                  title={`Remove ${attachment.name}`}
                  aria-label={`Remove ${attachment.name}`}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {attachError && <div className="chat-attach-error">{attachError}</div>}
        {(voiceOn || voiceNotice) && (
          <div className={`chat-voice-bar ${voiceOn ? 'on' : ''}`}>
            {voiceOn && (
              <span
                className={`chat-voice-dot ${speaking ? 'speaking' : 'listening'}`}
                style={{ opacity: 0.35 + Math.min(0.65, voiceLevel * 3) }}
              />
            )}
            <span className="chat-voice-text">
              {voiceOn
                ? speaking
                  ? 'Speaking reply — microphone paused'
                  : 'Listening — pause to send, replies are read aloud'
                : voiceNotice}
            </span>
            {voiceOn && (
              <button type="button" className="ide-mini" onClick={stopVoice}>
                Stop voice
              </button>
            )}
            {!voiceOn && voiceNotice && (
              <button type="button" className="ide-mini" onClick={() => setVoiceNotice(null)}>
                Dismiss
              </button>
            )}
          </div>
        )}
        {voiceOn && voiceNotice && <div className="chat-attach-error">{voiceNotice}</div>}
        <textarea
          ref={inputRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onPaste={onComposerPaste}
          onKeyDown={onComposerKey}
          rows={3}
          spellCheck={false}
          placeholder={
            projects.length
              ? activeSideId !== null
                ? 'Side question — answers stay out of the main chat history…'
                : MODE_PLACEHOLDER[mode]
              : 'Open a project folder to chat about the code'
          }
        />
        <div className="chat-compose-row">
          <div className="chat-compose-left">
            {!guest && (
              <button
                type="button"
                className="ide-mini chat-attach-btn"
                onClick={() => void pickAttachment()}
                disabled={busy || !projects.length || pendingAttachments.length >= MAX_CHAT_ATTACHMENTS}
                title="Attach a diagram image (PNG, JPG, WEBP, GIF), diagram source (MMD, draw.io, SVG, Markdown, YAML, JSON, TXT) or document (PDF, DOC, DOCX)"
              >
                Attach
              </button>
            )}
            {!guest && (
              <button
                type="button"
                className={`ide-mini chat-voice-btn ${voiceOn ? 'on' : ''}`}
                onClick={toggleVoice}
                disabled={!projects.length}
                title="Hands-free voice mode: speak to send messages and hear replies read aloud"
              >
                {voiceOn ? (speaking ? 'Speaking' : 'Listening') : 'Voice'}
              </button>
            )}
            {usage && (
              <span
                className={`chat-usage ${usage.percent >= 80 ? 'warn' : ''}`}
                title={`Last turn: ${formatTokenCount(usage.inputTokens)} input + ${formatTokenCount(usage.outputTokens)} output tokens${usage.estimated ? ' (estimated — the provider did not report usage)' : ''}. Context window ${formatTokenCount(usage.contextWindow)} for ${usage.model}.`}
              >
                <span className="chat-usage-meter">
                  <span className="chat-usage-fill" style={{ width: `${Math.max(2, usage.percent)}%` }} />
                </span>
                <span className="chat-usage-text">
                  {`${usage.estimated ? '~' : ''}${formatTokenCount(usage.contextTokens)} / ${formatTokenCount(usage.contextWindow)} · ${usage.percent}%`}
                </span>
              </span>
            )}
            <span className="chat-hint">
              {guest
                ? 'Enter sends · Shift+Enter newline · edits apply on the host'
                : '/goal /grill-me /schedule /browser /btw · drag in links · Enter sends'}
            </span>
          </div>
          {busy ? (
            <button className="stop" onClick={stop}>
              Stop
            </button>
          ) : (
            <button
              className="primary"
              onClick={() => send()}
              disabled={(!input.trim() && pendingAttachments.length === 0) || !projects.length}
              title="Send"
            >
              Send
            </button>
          )}
        </div>
      </div>
        </>
      )}
    </aside>
  )
}
