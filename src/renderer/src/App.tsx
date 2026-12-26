import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement
} from 'react'
import type {
  CollabState,
  EditorSnapshot,
  InterviewerCommand,
  Mode,
  SettingsStatus,
  StartedInfo,
  SttResult,
  TranscriptEntry
} from '../../shared/types'
import { stripHighlightTag } from '../../shared/highlightTag'
import { isCodeQuestion, isCodingTask } from '../../shared/interviewIntent'
import { MicListener, SystemAudioListener } from './audio'
import { CollabDialog } from './CollabDialog'
import { GuideAvatar } from './GuideAvatar'
import { highlightToHtml } from './highlight'
import { InterviewerPanel } from './InterviewerPanel'
import { MarkdownLite } from './MarkdownLite'
import { MayaCoach } from './MayaCoach'
import { MeetDialog } from './MeetDialog'
import { MOD_ALT } from './platform'
import { SettingsPanel } from './SettingsPanel'

interface ChatItem {
  id: number
  role: 'user' | 'assistant'
  text: string
  tag?: 'screen' | 'you' | 'call'
  error?: boolean
  streaming?: boolean
}

const MODE_LETTER: Record<Mode, string> = {
  plan: 'P',
  solve: 'S',
  explain: 'E'
}

const MODE_TITLE: Record<Mode, string> = {
  plan: 'Plan — end-to-end from functional and non-functional requirements',
  solve: 'S — highlight editor code, or answer a coding task with code and tests',
  explain: 'E — interviewer questions (auto-answered)'
}

const MESSAGES_SIZE_KEY = 'smartide.overlay.messages.v1'

interface MessagesSize {
  height: number
  reserve: number
}

function readMessagesSize(): MessagesSize | null {
  try {
    const raw = JSON.parse(window.localStorage.getItem(MESSAGES_SIZE_KEY) ?? 'null')
    if (!raw || typeof raw !== 'object') return null
    const value = raw as Record<string, unknown>
    const height = Number(value.height)
    const reserve = Number(value.reserve)
    if (!Number.isFinite(height) || !Number.isFinite(reserve)) return null
    if (height < 120 || height > 2000 || reserve < 80 || reserve > 2000) return null
    return { height: Math.round(height), reserve: Math.round(reserve) }
  } catch {
    return null
  }
}

interface MessagesDrag {
  startX: number
  startY: number
  startW: number
  startH: number
  startMsgH: number
  reserve: number
  dy: number
  wantW: number
  wantH: number
  frame: number | null
}

const FILLER_LINE =
  /^(okay|ok|mm+|hmm+|uh huh|right|yeah|yes|sure|alright|so|well|let's (start|begin)|thank you|thanks)\.?$/i

let nextId = 1

const QUESTION_START =
  /^(what|what's|why|how|when|where|which|who|whom|whose|can|could|would|should|do|does|did|is|are|was|were|have|has|had|will|tell me|explain|describe|walk me through|talk me through|give me|difference between|write|implement|build|create|code|solve|fix|debug|design|reverse|sort|find|count|merge|traverse|compute|calculate|define|given)\b/i

function looksLikeQuestion(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.includes('?') || QUESTION_START.test(trimmed)
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function mergeEntries(first: TranscriptEntry[], second: TranscriptEntry[]): TranscriptEntry[] {
  const byId = new Map<number, TranscriptEntry>()
  for (const entry of first) byId.set(entry.id, entry)
  for (const entry of second) if (!byId.has(entry.id)) byId.set(entry.id, entry)
  return [...byId.values()].sort((a, b) => a.id - b.id)
}

function mergeEntry(entries: TranscriptEntry[], entry: TranscriptEntry): TranscriptEntry[] {
  return [...entries.filter((candidate) => candidate.id !== entry.id), entry].sort(
    (a, b) => a.id - b.id
  )
}

export default function App(): ReactElement {
  const [items, setItems] = useState<ChatItem[]>([])
  const [input, setInput] = useState('')
  const [mode, setMode] = useState<Mode>('explain')
  const [mirrorSel, setMirrorSel] = useState('')
  const mirrorRef = useRef<HTMLPreElement>(null)
  const [busy, setBusy] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [status, setStatus] = useState<SettingsStatus | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [collabOpen, setCollabOpen] = useState(false)
  const [meetOpen, setMeetOpen] = useState(false)
  const [collab, setCollab] = useState<CollabState>({ role: 'none' })
  const [collabRoots, setCollabRoots] = useState<string[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [callItems, setCallItems] = useState<TranscriptEntry[]>([])
  const [transcriptReady, setTranscriptReady] = useState(false)
  const [transcriptOpen, setTranscriptOpen] = useState(true)
  const [transcriptPath, setTranscriptPath] = useState<string | null>(null)
  const [listening, setListening] = useState(false)
  const [level, setLevel] = useState(0)
  const [interviewOn, setInterviewOn] = useState(true)
  const [autoAnswer, setAutoAnswer] = useState(true)
  const [listenNotice, setListenNotice] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorSnapshot | null>(null)
  const [codeOpen, setCodeOpen] = useState(false)
  const [maxed, setMaxed] = useState(false)
  const [mirrorHeight, setMirrorHeight] = useState<number | null>(null)
  const [messagesSize, setMessagesSize] = useState<MessagesSize | null>(readMessagesSize)
  const mirrorDragRef = useRef<{ startY: number; startH: number } | null>(null)
  const messagesWrapRef = useRef<HTMLDivElement>(null)
  const messagesDragRef = useRef<MessagesDrag | null>(null)
  const messagesSeqRef = useRef(0)
  const mirrorHtml = useMemo(
    () => highlightToHtml(editor?.selection?.text ?? editor?.windowText ?? ''),
    [editor?.selection?.text, editor?.windowText]
  )
  const lastAnswer = useMemo(() => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]
      if (item.role === 'assistant' && !item.error && item.text.trim()) return item.text
    }
    return ''
  }, [items])
  const listenerRef = useRef<SystemAudioListener | null>(null)
  const youListenerRef = useRef<MicListener | null>(null)
  const lastYouLineRef = useRef<{ text: string; at: number } | null>(null)
  const startingRef = useRef(false)
  const interviewOnRef = useRef(interviewOn)
  const autoAnswerRef = useRef(false)
  const modeRef = useRef<Mode>('explain')
  const busyRef = useRef(false)
  const lastLineRef = useRef<{ text: string; at: number } | null>(null)
  const pendingCallRef = useRef<TranscriptEntry | null>(null)
  const pendingSolveRef = useRef<string | null>(null)
  const interviewerCommandRef = useRef<(command: InterviewerCommand) => void>(() => undefined)

  interviewOnRef.current = interviewOn
  autoAnswerRef.current = autoAnswer
  modeRef.current = mode
  busyRef.current = busy

  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const activeIdRef = useRef<number | null>(null)

  useEffect(() => {
    const offs = [
      window.smartide.onStarted((info: StartedInfo) => {
        const user: ChatItem = {
          id: nextId++,
          role: 'user',
          tag: info.kind === 'capture' ? 'screen' : info.kind === 'call' ? 'call' : 'you',
          text:
            info.kind === 'capture'
              ? `Screen · ${MODE_LETTER[info.mode]}`
              : info.kind === 'call'
                ? `Interviewer: ${info.text ?? ''}`
                : info.text ?? ''
        }
        const assistant: ChatItem = {
          id: nextId++,
          role: 'assistant',
          text: '',
          streaming: true
        }
        activeIdRef.current = assistant.id
        setItems((previous) => [...previous, user, assistant])
        setBusy(true)
        if (info.kind === 'text') setInput('')
      }),
      window.smartide.onDelta((delta: string) => {
        const activeId = activeIdRef.current
        if (activeId == null) return
        setItems((previous) =>
          previous.map((item) =>
            item.id === activeId ? { ...item, text: item.text + delta } : item
          )
        )
      }),
      window.smartide.onFinal(({ aborted }: { aborted: boolean }) => {
        const activeId = activeIdRef.current
        if (activeId != null) {
          setItems((previous) =>
            previous.map((item) =>
              item.id === activeId
                ? {
                    ...item,
                    streaming: false,
                    text: aborted ? `${item.text}\n\n[stopped]` : item.text
                  }
                : item
            )
          )
        }
        activeIdRef.current = null
        setBusy(false)
      }),
      window.smartide.onError((message: string) => {
        const activeId = activeIdRef.current
        setItems((previous) => {
          if (activeId != null && previous.some((item) => item.id === activeId)) {
            return previous.map((item) =>
              item.id === activeId
                ? {
                    ...item,
                    streaming: false,
                    error: true,
                    text: item.text ? `${item.text}\n\n${message}` : message
                  }
                : item
            )
          }
          return [
            ...previous,
            { id: nextId++, role: 'assistant' as const, text: message, error: true }
          ]
        })
        activeIdRef.current = null
        setBusy(false)
        if (/api key|settings/i.test(message)) setSettingsOpen(true)
      }),
      window.smartide.onCaptureState((state: 'capturing' | 'idle') => {
        setCapturing(state === 'capturing')
      }),
      window.smartide.onIgnoreMouse((ignored: boolean) => {
        setNotice(
          ignored ? `Click-through is on. Press ${MOD_ALT}+M to interact again.` : null
        )
      }),
      window.smartide.onShown(() => {
        inputRef.current?.focus()
      }),
      window.smartide.onUiMode((next: Mode) => {
        setMode(next)
      }),
      window.smartide.onMaximized((maximized: boolean) => {
        setMaxed(maximized)
      }),
      window.smartide.transcript.onEntry((entry: TranscriptEntry) => {
        setCallItems((previous) => mergeEntry(previous, entry))
      }),
      window.smartide.transcript.onUpdated((entry: TranscriptEntry) => {
        setCallItems((previous) => mergeEntry(previous, entry))
      }),
      window.smartide.interviewer.onCommand((command: InterviewerCommand) => {
        interviewerCommandRef.current(command)
      })
    ]

    return () => {
      offs.forEach((off) => off())
    }
  }, [])

  useEffect(() => {
    void window.smartide.settings.status().then(setStatus)
    void window.smartide.editorContext().then(setEditor).catch(() => undefined)
    return window.smartide.onEditorContext((snapshot) => setEditor(snapshot))
  }, [])

  useEffect(() => {
    const list = listRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [items])

  useEffect(() => {
    let cancelled = false
    const apply = (enabled: boolean): void => {
      interviewOnRef.current = enabled
      autoAnswerRef.current = enabled
      setInterviewOn(enabled)
      setAutoAnswer(enabled)
      if (!enabled) {
        pendingCallRef.current = null
        pendingSolveRef.current = null
        if (busyRef.current) void window.smartide.cancel()
      } else {
        setListenNotice(null)
      }
    }
    const unsubscribe = window.smartide.interviewAssistant.onChanged((enabled) => {
      if (!cancelled) apply(enabled)
    })
    void window.smartide.interviewAssistant
      .get()
      .then((enabled) => {
        if (cancelled) return
        if (enabled !== interviewOnRef.current) apply(enabled)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    try {
      if (messagesSize == null) window.localStorage.removeItem(MESSAGES_SIZE_KEY)
      else window.localStorage.setItem(MESSAGES_SIZE_KEY, JSON.stringify(messagesSize))
    } catch {
      /* storage unavailable */
    }
  }, [messagesSize])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (settingsOpen) setSettingsOpen(false)
      else if (guideOpen) setGuideOpen(false)
      else void window.smartide.hide()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settingsOpen, guideOpen])

  const changeMode = (next: Mode): void => {
    setMode(next)
    void window.smartide.setMode(next)
  }

  const startCapture = (): void => {
    if (busy || capturing) return
    setBusy(true)
    void window.smartide.capture(mode)
  }

  const rememberMirrorSelection = (): void => {
    const pre = mirrorRef.current
    const selection = window.getSelection()
    if (!pre || !selection || selection.isCollapsed || selection.rangeCount === 0) return
    if (!pre.contains(selection.getRangeAt(0).commonAncestorContainer)) return
    setMirrorSel(selection.toString().trim())
  }

  useEffect(() => {
    setMirrorSel('')
  }, [editor?.selection?.text, editor?.windowText])

  const send = (): void => {
    const text = input.trim()
    if ((!text && !editor?.selection && !mirrorSel) || busy) return
    const excerpt = mirrorSel
      ? `\n\nThe code I highlighted in the editor pane:\n\`\`\`\n${mirrorSel.slice(0, 6000)}\n\`\`\``
      : ''
    const request =
      text ||
      (mode === 'plan'
        ? 'Plan end to end from this editor content.'
        : mode === 'solve'
          ? 'Which part of this editor code is the core logic, and what does it do?'
          : 'Explain the highlighted selection.')
    setBusy(true)
    setMirrorSel('')
    void window.smartide.prompt(`${request}${excerpt}`, text ? mode : 'explain')
  }

  const stop = (): void => {
    void window.smartide.cancel()
  }

  const openSettings = (): void => {
    setSettingsOpen(true)
    void window.smartide.settings.status().then(setStatus)
  }

  const openInIde = (code: string): void => {
    void window.smartide.openInIde(code)
  }

  const replaceInIde = (code: string): void => {
    void window.smartide.replaceSelection(code).then((result) => {
      if (!result.ok) setNotice(result.reason ?? 'Could not replace the highlighted code.')
    })
  }

  const answerFromCall = (item: TranscriptEntry): void => {
    if (modeRef.current !== 'explain') {
      setListenNotice('Interviewer answers run in E. P plans, S highlights editor code.')
      return
    }
    if (busyRef.current) {
      pendingCallRef.current = item
      pendingSolveRef.current = null
      setListenNotice('Interrupted — answering the new question.')
      void window.smartide.cancel()
      return
    }
    setListenNotice(null)
    setCallItems((previous) =>
      previous.map((entry) => (entry.id === item.id ? { ...entry, answered: true } : entry))
    )
    void window.smartide.transcript.markAnswered(item.id).catch((error) => {
      setListenNotice(`Could not update the transcript: ${cleanError(error)}`)
    })
    void window.smartide.answerCall(item.text, 'explain', interviewOnRef.current)
  }

  const answerCodingTask = (text: string): void => {
    if (busyRef.current) {
      pendingSolveRef.current = text
      pendingCallRef.current = null
      setListenNotice('Interrupted — answering the new coding task.')
      void window.smartide.cancel()
      return
    }
    setListenNotice('Coding task detected — answering with code and tests.')
    void window.smartide.answerCall(text, 'solve', interviewOnRef.current)
  }

  useEffect(() => {
    if (busy) return
    const pending = pendingCallRef.current
    const pendingSolve = pendingSolveRef.current
    if (!pending && !pendingSolve) return
    pendingCallRef.current = null
    pendingSolveRef.current = null
    const timer = window.setTimeout(() => {
      if (pending) answerFromCall(pending)
      else if (pendingSolve) answerCodingTask(pendingSolve)
    }, 150)
    return () => window.clearTimeout(timer)
    // answerFromCall/answerCodingTask are recreated per render; the busy transition is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy])

  const transcribeSegment = async (samples: Float32Array): Promise<void> => {
    const activeMode = modeRef.current
    if (activeMode === 'plan') return
    let result: SttResult
    try {
      result = await window.smartide.transcribe(samples)
    } catch (error) {
      setListenNotice(`Speech-to-text failed: ${cleanError(error)}`)
      return
    }
    if (!result.ok) {
      setListenNotice(result.error ?? 'Speech-to-text failed.')
      return
    }
    if (modeRef.current !== activeMode) return

    const text = result.text.replace(/\s+/g, ' ').trim()
    if (text.length < 3) return
    if (FILLER_LINE.test(text)) return
    const question = looksLikeQuestion(text)
    if (activeMode === 'explain' && !question && text.split(/\s+/).length < 2) return
    if (activeMode === 'solve' && !isCodingTask(text) && !isCodeQuestion(text)) return
    const normalized = text.toLowerCase()
    const now = Date.now()
    if (
      lastLineRef.current &&
      lastLineRef.current.text === normalized &&
      now - lastLineRef.current.at < 6000
    ) {
      return
    }
    lastLineRef.current = { text: normalized, at: now }

    if (activeMode === 'solve') {
      answerCodingTask(text)
      return
    }

    let item: TranscriptEntry
    try {
      item = await window.smartide.transcript.append({ text, question })
    } catch (error) {
      setListenNotice(`Could not save the transcript: ${cleanError(error)}`)
      return
    }
    setCallItems((previous) => [...previous, item])
    setListenNotice(null)
    if (autoAnswerRef.current && modeRef.current === 'explain') {
      answerFromCall(item)
    }
  }

  const transcribeYouSegment = async (samples: Float32Array): Promise<void> => {
    if (modeRef.current !== 'explain') return
    let result: SttResult
    try {
      result = await window.smartide.transcribe(samples)
    } catch {
      return
    }
    if (!result.ok || modeRef.current !== 'explain') return
    const text = result.text.replace(/\s+/g, ' ').trim()
    if (text.length < 3) return
    if (FILLER_LINE.test(text)) return
    const normalized = text.toLowerCase()
    const now = Date.now()
    if (
      lastYouLineRef.current &&
      lastYouLineRef.current.text === normalized &&
      now - lastYouLineRef.current.at < 6000
    ) {
      return
    }
    lastYouLineRef.current = { text: normalized, at: now }
    let item: TranscriptEntry
    try {
      item = await window.smartide.transcript.append({
        text,
        question: false,
        speaker: 'you'
      })
    } catch {
      return
    }
    setCallItems((previous) => mergeEntry(previous, item))
  }

  const startYouListening = async (): Promise<void> => {
    if (youListenerRef.current) return
    const listener = new MicListener()
    try {
      await listener.start(
        (samples) => {
          void transcribeYouSegment(samples)
        },
        () => undefined,
        () => {
          if (youListenerRef.current === listener) youListenerRef.current = null
        }
      )
      if (!listener.active) return
      if (modeRef.current !== 'explain' || !listenerRef.current) {
        listener.stop()
        return
      }
      youListenerRef.current = listener
    } catch (error) {
      if (modeRef.current === 'explain') {
        setListenNotice(`Your microphone is not recorded: ${cleanError(error)}`)
      }
    }
  }

  const stopYouListening = (): void => {
    youListenerRef.current?.stop()
    youListenerRef.current = null
  }

  const startListening = async (): Promise<void> => {
    if (listenerRef.current || startingRef.current) return
    startingRef.current = true
    setListenNotice(null)
    const listener = new SystemAudioListener()
    try {
      await listener.start(
        (samples) => {
          void transcribeSegment(samples)
        },
        (nextLevel) => setLevel(nextLevel),
        () => {
          listenerRef.current = null
          setListening(false)
          setLevel(0)
          setListenNotice('System audio capture stopped. Press Listen to resume.')
        },
        (message) => {
          listener.stop()
          if (listenerRef.current === listener) listenerRef.current = null
          setListening(false)
          setLevel(0)
          setListenNotice(message)
        }
      )
      if (!listener.active) return
      if (modeRef.current === 'explain' && !interviewOnRef.current) {
        listener.stop()
        return
      }
      listenerRef.current = listener
      setListening(true)
      if (modeRef.current === 'plan') {
        listener.stop()
        listenerRef.current = null
        setListening(false)
      } else if (modeRef.current === 'explain') {
        void startYouListening()
      }
    } catch (error) {
      setListening(false)
      setLevel(0)
      setListenNotice(`Could not listen: ${cleanError(error)}`)
    } finally {
      startingRef.current = false
    }
  }

  const stopListening = (): void => {
    listenerRef.current?.stop()
    listenerRef.current = null
    stopYouListening()
    setListening(false)
    setLevel(0)
  }

  const toggleListening = (): void => {
    if (modeRef.current === 'plan') {
      setListenNotice('Listening is off in P. Switch to E to transcribe or S for code answers.')
      return
    }
    if (listenerRef.current) {
      stopListening()
      if (modeRef.current === 'explain') {
        interviewOnRef.current = false
        setInterviewOn(false)
        void window.smartide.interviewAssistant.set(false).catch(() => undefined)
      }
    } else {
      if (modeRef.current === 'explain') {
        interviewOnRef.current = true
        setInterviewOn(true)
        void window.smartide.interviewAssistant.set(true).catch(() => undefined)
      }
      void startListening()
    }
  }

  const toggleInterviewAssistant = (): void => {
    if (interviewOn && autoAnswer) {
      interviewOnRef.current = false
      autoAnswerRef.current = false
      setInterviewOn(false)
      setAutoAnswer(false)
      pendingCallRef.current = null
      pendingSolveRef.current = null
      stopListening()
      if (busyRef.current) void window.smartide.cancel()
      void window.smartide.interviewAssistant.set(false).catch(() => undefined)
      return
    }
    interviewOnRef.current = true
    autoAnswerRef.current = true
    setInterviewOn(true)
    setAutoAnswer(true)
    setListenNotice(null)
    void window.smartide.interviewAssistant.set(true).catch(() => undefined)
    if (modeRef.current !== 'plan') void startListening()
  }

  interviewerCommandRef.current = (command: InterviewerCommand): void => {
    if (command.type === 'toggle-listening') toggleListening()
    else if (command.type === 'set-auto-answer') {
      autoAnswerRef.current = command.value
      setAutoAnswer(command.value)
    } else if (command.type === 'answer') answerFromCall(command.item)
  }

  useEffect(() => {
    window.smartide.interviewer.publish({
      mode,
      active: mode === 'explain',
      listening: mode !== 'plan' && listening,
      level: mode !== 'plan' ? level : 0,
      autoAnswer,
      notice: mode === 'plan' ? null : listenNotice,
      path: transcriptPath,
      open: transcriptOpen
    })
  }, [mode, listening, level, autoAnswer, listenNotice, transcriptPath, transcriptOpen])

  const openTranscriptFile = async (): Promise<void> => {
    try {
      const result = await window.smartide.transcript.openFile()
      if (typeof result === 'string' && result) {
        setListenNotice(`Could not open the transcript: ${result}`)
      }
    } catch (error) {
      setListenNotice(`Could not open the transcript: ${cleanError(error)}`)
    }
  }

  useEffect(() => {
    if (mode === 'plan') return
    if (mode === 'explain' && !interviewOnRef.current) {
      stopListening()
      return
    }
    const timer = window.setTimeout(() => {
      void startListening()
    }, 300)
    return () => window.clearTimeout(timer)
    // startListening reads the live mode through modeRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, interviewOn])

  useEffect(() => {
    if (mode === 'plan') stopListening()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  useEffect(() => {
    return () => {
      listenerRef.current?.stop()
      listenerRef.current = null
      youListenerRef.current?.stop()
      youListenerRef.current = null
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.smartide.transcript
      .load()
      .then((state) => {
        if (cancelled) return
        setTranscriptPath(state.path)
        setCallItems((previous) => mergeEntries(state.entries, previous))
        setTranscriptReady(true)
      })
      .catch((error) => {
        if (!cancelled) {
          setListenNotice(`Could not load the transcript: ${cleanError(error)}`)
          setTranscriptReady(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const onComposerKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    const canSend = Boolean(input.trim() || editor?.selection || mirrorSel)
    if (event.key === 'Enter' && !event.shiftKey && canSend) {
      event.preventDefault()
      send()
    }
  }

  const toggleMaximize = async (): Promise<void> => {
    setMaxed(await window.smartide.toggleMaximize())
  }

  useEffect(() => {
    let cancelled = false
    void window.smartide.collab
      .status()
      .then((state) => {
        if (!cancelled) setCollab(state)
      })
      .catch(() => undefined)
    const off = window.smartide.collab.onUpdate((update) => {
      setCollab(update.state)
      if (update.notice) setNotice(update.notice)
    })
    return () => {
      cancelled = true
      off()
    }
  }, [])

  const openCollab = async (): Promise<void> => {
    setCollabOpen(true)
    try {
      const [state, roots] = await Promise.all([
        window.smartide.collab.status(),
        window.smartide.collab.roots()
      ])
      setCollab(state)
      setCollabRoots(roots)
    } catch {
      /* keep the state we already have */
    }
  }

  const startMirrorDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    mirrorDragRef.current = {
      startY: event.clientY,
      startH: mirrorRef.current?.clientHeight ?? 150
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const moveMirrorDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = mirrorDragRef.current
    if (!drag) return
    const next = drag.startH - (event.clientY - drag.startY)
    setMirrorHeight(Math.max(64, Math.min(window.innerHeight * 0.7, next)))
  }

  const endMirrorDrag = (): void => {
    mirrorDragRef.current = null
  }

  const runMessagesResize = (drag: MessagesDrag): void => {
    drag.frame = null
    const seq = ++messagesSeqRef.current
    void window.smartide
      .resizeOverlay({ width: drag.wantW, height: drag.wantH })
      .then((bounds) => {
        if (!bounds || seq !== messagesSeqRef.current || drag.dy === 0) return
        const maxHeight = Math.max(120, bounds.height - drag.reserve)
        setMessagesSize({
          height: Math.round(Math.max(120, Math.min(drag.startMsgH + drag.dy, maxHeight))),
          reserve: drag.reserve
        })
      })
      .catch(() => undefined)
  }

  const startMessagesResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const wrap = messagesWrapRef.current
    if (!wrap) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const startW = window.innerWidth
    const startH = window.innerHeight
    const startMsgH = Math.round(wrap.getBoundingClientRect().height)
    messagesDragRef.current = {
      startX: window.screenX + event.clientX,
      startY: window.screenY + event.clientY,
      startW,
      startH,
      startMsgH,
      reserve: Math.max(80, startH - startMsgH),
      dy: 0,
      wantW: startW,
      wantH: startH,
      frame: null
    }
  }

  const moveMessagesResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const drag = messagesDragRef.current
    if (!drag) return
    const dx = window.screenX + event.clientX - drag.startX
    const dy = window.screenY + event.clientY - drag.startY
    drag.dy = dy
    const wantW = Math.round(Math.max(380, Math.min(1800, drag.startW - dx)))
    const wantH = Math.round(Math.max(320, Math.min(1400, drag.startH + dy)))
    if (dy !== 0) {
      setMessagesSize({
        height: Math.round(Math.max(120, drag.startMsgH + dy)),
        reserve: drag.reserve
      })
    }
    if (wantW === drag.wantW && wantH === drag.wantH) return
    drag.wantW = wantW
    drag.wantH = wantH
    if (drag.frame != null) return
    drag.frame = window.requestAnimationFrame(() => {
      const live = messagesDragRef.current
      if (live) runMessagesResize(live)
    })
  }

  const endMessagesResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const drag = messagesDragRef.current
    if (!drag) return
    if (drag.frame != null) {
      window.cancelAnimationFrame(drag.frame)
      drag.frame = null
      runMessagesResize(drag)
    }
    messagesDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const resetMessagesResize = (event: ReactMouseEvent<HTMLSpanElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    messagesSeqRef.current += 1
    messagesDragRef.current = null
    setMessagesSize(null)
    void window.smartide.resizeOverlay({ reset: true }).catch(() => undefined)
  }

  return (
    <div className={`app ${maxed ? 'maxed' : ''}`}>
      <header className="titlebar">
        <div className="brand">
          <span className={`dot ${busy || capturing || listening ? 'live' : ''}`} />
          SmartIDE
        </div>
        <div className="win-actions">
          <GuideAvatar
            open={guideOpen}
            onToggle={() => setGuideOpen((value) => !value)}
            status={status}
            asked={items.some((item) => item.role === 'assistant' && !item.error)}
            onOpenIde={() => void window.smartide.showIde()}
            onOpenSettings={openSettings}
          />
          <button
            className={collab.role !== 'none' || meetOpen ? 'on' : 'ghost'}
            onClick={() => void openCollab()}
            data-guide-target="share"
            title="Share this workspace over the internet, join a live session, or open the meeting room (overlay only, excluded from screen capture)"
          >
            {collab.role === 'host'
              ? collab.host?.guests.length
                ? `L=${collab.host.guests.length}`
                : 'Live'
              : collab.role === 'guest'
                ? collab.guest?.reconnecting
                  ? 'Reconnecting'
                  : 'Guest'
                : 'Share'}
          </button>
          <button
            className="ghost"
            onClick={() => void toggleMaximize()}
            title={maxed ? 'Restore the overlay size' : 'Maximize the overlay'}
          >
            {maxed ? 'Restore' : 'Max'}
          </button>
          <button
            className="ghost"
            onClick={() => void window.smartide.showIde()}
            data-guide-target="ide"
          >
            IDE
          </button>
          <button
            className="ghost"
            onClick={openSettings}
            data-guide-target="settings"
          >
            Settings
          </button>
          <button className="ghost" onClick={() => void window.smartide.hide()} title="Hide">
            Hide
          </button>
        </div>
      </header>

      {notice && <div className="banner quiet">{notice}</div>}

      <div className="chat-pane">
        {status &&
          status.provider === 'anthropic' &&
          !status.hasKey &&
          status.openRouterKeySource === 'none' && (
          <div className="banner">
            No API key. <button onClick={openSettings}>Add one</button> to enable answers.
          </div>
        )}

        <InterviewerPanel
          mode={mode}
          active={mode === 'explain'}
          listening={mode !== 'plan' && listening}
          items={mode === 'explain' ? callItems : []}
          autoAnswer={autoAnswer}
          notice={mode === 'plan' ? null : listenNotice}
          path={transcriptPath}
          open={transcriptOpen}
          onToggle={toggleListening}
          onToggleOpen={() => setTranscriptOpen((value) => !value)}
          onPopOut={() => void window.smartide.showInterviewer()}
          onAutoAnswer={setAutoAnswer}
          onAnswer={answerFromCall}
          onOpenFile={() => void openTranscriptFile()}
        />

        {collab.role !== 'guest' && (
          <MayaCoach
            mode={mode}
            listening={mode !== 'plan' && listening}
            transcript={callItems}
            ready={transcriptReady}
            lastAnswer={lastAnswer}
            interviewOn={interviewOn && autoAnswer}
            onToggleInterview={toggleInterviewAssistant}
          />
        )}

        <div
          className="messages-wrap"
          ref={messagesWrapRef}
          style={
            messagesSize != null
              ? {
                  flex: 'none',
                  height: messagesSize.height,
                  maxHeight: `calc(100vh - ${messagesSize.reserve}px)`
                }
              : undefined
          }
        >
          <div className="messages" ref={listRef}>
          {items.map((item) => (
              <div key={item.id} className={`msg ${item.role} ${item.error ? 'error' : ''}`}>
                {item.role === 'user' ? (
                  <div className="user-bubble">
                    <span className="tag">
                      {item.tag === 'screen'
                        ? 'SCREEN'
                        : item.tag === 'call'
                          ? 'INTERVIEWER'
                          : 'YOU'}
                    </span>
                    {item.text}
                  </div>
                ) : (
                  <>
                    <MarkdownLite
                      text={stripHighlightTag(item.text)}
                      onEdit={openInIde}
                      onReplace={editor?.selection ? replaceInIde : undefined}
                    />
                    {item.streaming && <span className="caret" />}
                  </>
                )}
              </div>
            ))}
          </div>
          <span
            className="messages-grip"
            role="separator"
            aria-label="Resize answers pane"
            title="Drag left or down to enlarge the answers pane. Double-click to reset."
            onPointerDown={startMessagesResize}
            onPointerMove={moveMessagesResize}
            onPointerUp={endMessagesResize}
            onPointerCancel={endMessagesResize}
            onDoubleClick={resetMessagesResize}
          />
        </div>

        {editor && codeOpen && (
          <div
            className="split-handle"
            title="Drag to resize the code pane"
            onPointerDown={startMirrorDrag}
            onPointerMove={moveMirrorDrag}
            onPointerUp={endMirrorDrag}
            onPointerCancel={endMirrorDrag}
          />
        )}
        {editor && (
          <div className="editor-mirror">
            <button
              className="mirror-head"
              onClick={() => setCodeOpen((value) => !value)}
              title={editor.path ?? 'Unsaved scratch file'}
            >
              <span className="mirror-dot" />
              <span className="mirror-file">{editor.name}</span>
              <span className="mirror-meta">
                Ln {editor.cursorLine}/{editor.totalLines}
                {editor.selection
                  ? ` · sel ${editor.selection.fromLine}–${editor.selection.toLine}`
                  : ''}
              </span>
              <span className="mirror-caret">{codeOpen ? '▾' : '▸'}</span>
            </button>
            {codeOpen && (
              <pre
                className="mirror-code"
                ref={mirrorRef}
                onMouseUp={rememberMirrorSelection}
                style={
                  mirrorHeight != null ? { height: mirrorHeight, maxHeight: 'none' } : undefined
                }
                dangerouslySetInnerHTML={{ __html: mirrorHtml }}
              />
            )}
          </div>
        )}

        <div className="composer">
          <div className="modes">
            {(Object.keys(MODE_TITLE) as Mode[]).map((value) => (
              <button
                key={value}
                className={mode === value ? 'mode on' : 'mode'}
                onClick={() => changeMode(value)}
                title={MODE_TITLE[value]}
                aria-label={MODE_TITLE[value]}
              >
                {MODE_LETTER[value]}
              </button>
            ))}
          </div>
          <div className="input-row">
            <textarea
              ref={inputRef}
              data-guide-target="ask"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onComposerKey}
              rows={2}
              spellCheck={false}
              placeholder={
                mode === 'plan'
                  ? 'Paste functional and non-functional requirements — P returns an end-to-end plan'
                  : mode === 'solve'
                    ? 'Ask about a code portion (S highlights it), or paste a coding task — S answers with code and tests'
                    : 'E answers the interviewer automatically — click a line or type a question'
              }
            />
            <div className="row-actions">
              <button
                className="ghost"
                onClick={startCapture}
                disabled={busy || capturing}
                aria-label="Capture"
              >
                ◉
              </button>
              {busy ? (
                <button className="stop" onClick={stop}>
                  Stop
                </button>
              ) : (
                <button
                  className="primary"
                  data-guide-target="ask"
                  onClick={send}
                  disabled={!input.trim() && !editor?.selection && !mirrorSel}
                  aria-label="Send"
                >
                  ↑
                </button>
              )}
            </div>
          </div>
        </div>

        {(capturing || busy) && (
          <div className="statusline">
            <span>{capturing ? 'Capturing…' : 'Working…'}</span>
          </div>
        )}
      </div>

      {settingsOpen && (
        <SettingsPanel
          status={status}
          onClose={() => setSettingsOpen(false)}
          onStatus={setStatus}
        />
      )}

      {collabOpen && (
        <CollabDialog
          roots={collabRoots}
          state={collab}
          onState={(state) => setCollab(state)}
          onOpenMeet={() => {
            setCollabOpen(false)
            setMeetOpen(true)
          }}
          onClose={() => setCollabOpen(false)}
        />
      )}

      {meetOpen && (
        <MeetDialog
          state={collab}
          onOpenSession={() => {
            setMeetOpen(false)
            void openCollab()
          }}
          onClose={() => setMeetOpen(false)}
        />
      )}
    </div>
  )
}
