import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement
} from 'react'
import type {
  AcceptanceEvidence,
  AcceptanceMatrix,
  AcceptanceStatus,
  DesignDoc,
  EditorSnapshot,
  EvalProgress,
  EvalReport,
  InterviewerCommand,
  Mode,
  SettingsStatus,
  StartedInfo,
  SttResult,
  TranscriptEntry
} from '../../shared/types'
import { stripHighlightTag } from '../../shared/highlightTag'
import { isCodeQuestion, isCodingTask } from '../../shared/interviewIntent'
import { SystemAudioListener } from './audio'
import { EvalPanel } from './EvalPanel'
import { highlightToHtml } from './highlight'
import { InterviewerPanel } from './InterviewerPanel'
import { MarkdownLite } from './MarkdownLite'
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

interface DesignChatItem {
  id: number
  role: 'user' | 'assistant'
  text: string
  error?: boolean
  streaming?: boolean
}

const ACCEPTANCE_STATUS_LABEL: Record<AcceptanceStatus, string> = {
  verified: 'verified',
  tested: 'tested',
  implemented: 'implemented',
  in_progress: 'in progress',
  pending: 'pending',
  failed: 'failed',
  uncovered: 'uncovered'
}

function AcceptanceScreenshots({
  evidence
}: {
  evidence: AcceptanceEvidence
}): ReactElement | null {
  const [images, setImages] = useState<Record<string, string>>({})
  const id = evidence.verifyId ?? evidence.runId
  const names = evidence.screenshots.join('|')
  useEffect(() => {
    if (!id || !evidence.screenshots.length) return
    let cancelled = false
    for (const name of evidence.screenshots) {
      void window.smartide.runs
        .verifyImage(id, name)
        .then((data) => {
          if (!cancelled && data) {
            setImages((previous) =>
              previous[name] === data ? previous : { ...previous, [name]: data }
            )
          }
        })
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [id, names])
  if (!evidence.screenshots.length) return null
  return (
    <div className="acceptance-shots">
      {evidence.screenshots.map((name) => (
        <figure key={name} className="acceptance-shot">
          {images[name] ? <img src={images[name]} alt={name} /> : null}
          <figcaption>{name}</figcaption>
        </figure>
      ))}
    </div>
  )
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

function timeLabel(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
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
  const [designOpen, setDesignOpen] = useState(false)
  const [designDoc, setDesignDoc] = useState<DesignDoc | null>(null)
  const [designDraft, setDesignDraft] = useState('')
  const [designError, setDesignError] = useState<string | null>(null)
  const [designSaving, setDesignSaving] = useState(false)
  const [designStatus, setDesignStatus] = useState<string | null>(null)
  const [designChat, setDesignChat] = useState<DesignChatItem[]>([])
  const [designAsk, setDesignAsk] = useState('')
  const [designBusy, setDesignBusy] = useState(false)
  const [designTab, setDesignTab] = useState<'design' | 'plan' | 'acceptance' | 'eval'>('design')
  const [matrix, setMatrix] = useState<AcceptanceMatrix | null>(null)
  const [matrixLoading, setMatrixLoading] = useState(false)
  const [matrixError, setMatrixError] = useState<string | null>(null)
  const [matrixExporting, setMatrixExporting] = useState(false)
  const [matrixNotice, setMatrixNotice] = useState<string | null>(null)
  const [evalReport, setEvalReport] = useState<EvalReport | null>(null)
  const [evalRunning, setEvalRunning] = useState(false)
  const [evalProgress, setEvalProgress] = useState<EvalProgress | null>(null)
  const [evalError, setEvalError] = useState<string | null>(null)
  const [evalNotice, setEvalNotice] = useState<string | null>(null)
  const [planPrompt, setPlanPrompt] = useState('')
  const [designProgress, setDesignProgress] = useState(0)
  const designDeltaRef = useRef(0)
  const designProgressAtRef = useRef(0)
  const designChatRef = useRef<HTMLDivElement>(null)
  const designDirty = designDoc !== null && designDraft !== designDoc.text
  const [notice, setNotice] = useState<string | null>(null)
  const [callItems, setCallItems] = useState<TranscriptEntry[]>([])
  const [transcriptOpen, setTranscriptOpen] = useState(true)
  const [transcriptPath, setTranscriptPath] = useState<string | null>(null)
  const [listening, setListening] = useState(false)
  const [level, setLevel] = useState(0)
  const [autoAnswer, setAutoAnswer] = useState(true)
  const [listenNotice, setListenNotice] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorSnapshot | null>(null)
  const [codeOpen, setCodeOpen] = useState(false)
  const [maxed, setMaxed] = useState(false)
  const [mirrorHeight, setMirrorHeight] = useState<number | null>(null)
  const mirrorDragRef = useRef<{ startY: number; startH: number } | null>(null)
  const mirrorHtml = useMemo(
    () => highlightToHtml(editor?.selection?.text ?? editor?.windowText ?? ''),
    [editor?.selection?.text, editor?.windowText]
  )
  const listenerRef = useRef<SystemAudioListener | null>(null)
  const startingRef = useRef(false)
  const autoAnswerRef = useRef(false)
  const modeRef = useRef<Mode>('explain')
  const busyRef = useRef(false)
  const lastLineRef = useRef<{ text: string; at: number } | null>(null)
  const pendingCallRef = useRef<TranscriptEntry | null>(null)
  const pendingSolveRef = useRef<string | null>(null)
  const interviewerCommandRef = useRef<(command: InterviewerCommand) => void>(() => undefined)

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
      window.smartide.onDesignReviseDelta((delta: string) => {
        designDeltaRef.current += delta.length
        const now = Date.now()
        if (now - designProgressAtRef.current >= 150) {
          designProgressAtRef.current = now
          setDesignProgress(designDeltaRef.current)
        }
      }),
      window.smartide.eval.onInterviewProgress((progress: EvalProgress) => {
        setEvalProgress(progress)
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
    const log = designChatRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [designChat, designProgress, designOpen])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (designOpen) setDesignOpen(false)
      else if (settingsOpen) setSettingsOpen(false)
      else void window.smartide.hide()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settingsOpen, designOpen])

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

  const loadMatrix = async (): Promise<void> => {
    setMatrixLoading(true)
    setMatrixError(null)
    try {
      setMatrix(await window.smartide.acceptance.matrix())
    } catch (error) {
      setMatrixError(cleanError(error))
    } finally {
      setMatrixLoading(false)
    }
  }

  const selectDesignTab = (tab: 'design' | 'plan' | 'acceptance' | 'eval'): void => {
    setDesignTab(tab)
    if (tab === 'acceptance') void loadMatrix()
  }

  const runEval = async (): Promise<void> => {
    if (evalRunning) return
    setEvalRunning(true)
    setEvalError(null)
    setEvalNotice(null)
    setEvalProgress(null)
    try {
      const report = await window.smartide.eval.runInterview()
      setEvalReport(report)
      if (report.reportPath) setEvalNotice(`Report saved to ${report.reportPath}`)
    } catch (error) {
      setEvalError(cleanError(error))
    } finally {
      setEvalRunning(false)
      setEvalProgress(null)
    }
  }

  const stopEval = (): void => {
    void window.smartide.eval.cancelInterview()
  }

  const exportMatrixPdf = async (): Promise<void> => {
    if (matrixExporting || !matrix) return
    setMatrixExporting(true)
    setMatrixError(null)
    setMatrixNotice(null)
    try {
      const saved = await window.smartide.acceptance.exportPdf()
      if (saved) setMatrixNotice(`Saved ${saved.name}`)
    } catch (error) {
      setMatrixError(cleanError(error))
    } finally {
      setMatrixExporting(false)
    }
  }

  const openDesign = (): void => {
    setDesignOpen(true)
    setDesignTab('design')
    setDesignError(null)
    setDesignDoc(null)
    setDesignDraft('')
    setDesignStatus(null)
    setMatrix(null)
    setMatrixError(null)
    setMatrixNotice(null)
    setEvalReport(null)
    setEvalError(null)
    setEvalNotice(null)
    setEvalProgress(null)
    void window.smartide
      .designDoc()
      .then((doc) => {
        setDesignDoc(doc)
        setDesignDraft(doc.text)
      })
      .catch((error) => setDesignError(cleanError(error)))
  }

  const saveDesign = async (): Promise<void> => {
    if (designSaving || designDoc === null || designBusy) return
    setDesignSaving(true)
    setDesignStatus(null)
    try {
      const saved = await window.smartide.designSave(designDraft)
      setDesignDoc(saved)
      setDesignDraft(saved.text)
      setDesignStatus(`Saved ${timeLabel()}`)
    } catch (error) {
      setDesignStatus(`Could not save: ${cleanError(error)}`)
    } finally {
      setDesignSaving(false)
    }
  }

  const discardDesign = (): void => {
    if (!designDoc) return
    setDesignDraft(designDoc.text)
    setDesignStatus(null)
  }

  const reviseDesign = async (): Promise<void> => {
    const instruction = designAsk.trim()
    if (!instruction || designBusy || designDoc === null) return
    setDesignAsk('')
    setDesignBusy(true)
    designDeltaRef.current = 0
    designProgressAtRef.current = 0
    setDesignProgress(0)
    const assistantId = nextId++
    setDesignChat((previous) => [
      ...previous,
      { id: nextId++, role: 'user', text: instruction },
      { id: assistantId, role: 'assistant', text: '', streaming: true }
    ])
    const finish = (patch: Partial<DesignChatItem>): void => {
      setDesignChat((previous) =>
        previous.map((item) =>
          item.id === assistantId ? { ...item, ...patch, streaming: false } : item
        )
      )
    }
    try {
      const result = await window.smartide.designRevise({ instruction, doc: designDraft })
      if (result.ok && result.doc) {
        const summary = result.summary ?? 'Updated the design document.'
        setDesignDraft(result.doc)
        try {
          const saved = await window.smartide.designSave(result.doc)
          setDesignDoc(saved)
          setDesignDraft(saved.text)
          setDesignStatus(`Saved ${timeLabel()}`)
          finish({
            text: `${summary}\nSaved (${result.doc.length.toLocaleString()} characters).`
          })
        } catch (error) {
          finish({
            error: true,
            text: `${summary}\nCould not save: ${cleanError(error)}. Use Save to retry.`
          })
        }
      } else if (result.canceled) {
        finish({ text: 'Stopped. The document was not changed.' })
      } else {
        finish({ error: true, text: result.error ?? 'Could not update the document.' })
      }
    } catch (error) {
      finish({ error: true, text: cleanError(error) })
    } finally {
      setDesignBusy(false)
    }
  }

  const generateDesign = async (): Promise<void> => {
    const prompt = planPrompt.trim()
    if (!prompt || designBusy || designDoc === null) return
    setDesignBusy(true)
    setDesignStatus(null)
    designDeltaRef.current = 0
    designProgressAtRef.current = 0
    setDesignProgress(0)
    const assistantId = nextId++
    setDesignChat((previous) => [
      ...previous,
      { id: nextId++, role: 'user', text: prompt },
      { id: assistantId, role: 'assistant', text: '', streaming: true }
    ])
    const finish = (patch: Partial<DesignChatItem>): void => {
      setDesignChat((previous) =>
        previous.map((item) =>
          item.id === assistantId ? { ...item, ...patch, streaming: false } : item
        )
      )
    }
    try {
      const result = await window.smartide.designPlan(prompt)
      if (result.ok && result.doc) {
        const summary = result.summary ?? 'Generated the design document from the plan.'
        setDesignDraft(result.doc)
        setDesignTab('design')
        try {
          const saved = await window.smartide.designSave(result.doc)
          setDesignDoc(saved)
          setDesignDraft(saved.text)
          setDesignStatus(`Saved ${timeLabel()}`)
          finish({
            text: `${summary}\nSaved (${result.doc.length.toLocaleString()} characters). Review or edit it above, or describe changes below.`
          })
        } catch (error) {
          finish({
            error: true,
            text: `${summary}\nCould not save: ${cleanError(error)}. Use Save to retry.`
          })
        }
      } else if (result.canceled) {
        finish({ text: 'Stopped. The design document was not changed.' })
      } else {
        finish({ error: true, text: result.error ?? 'Could not generate the design document.' })
      }
    } catch (error) {
      finish({ error: true, text: cleanError(error) })
    } finally {
      setDesignBusy(false)
    }
  }

  const onDesignEditorKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void saveDesign()
    }
  }

  const onDesignAskKey = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void reviseDesign()
    }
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
    void window.smartide.answerCall(item.text, 'explain')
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
    void window.smartide.answerCall(text, 'solve')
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
      listenerRef.current = listener
      setListening(true)
      if (modeRef.current === 'plan') {
        listener.stop()
        listenerRef.current = null
        setListening(false)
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
    setListening(false)
    setLevel(0)
  }

  const toggleListening = (): void => {
    if (modeRef.current === 'plan') {
      setListenNotice('Listening is off in P. Switch to E to transcribe or S for code answers.')
      return
    }
    if (listenerRef.current) stopListening()
    else void startListening()
  }

  interviewerCommandRef.current = (command: InterviewerCommand): void => {
    if (command.type === 'toggle-listening') toggleListening()
    else if (command.type === 'set-auto-answer') setAutoAnswer(command.value)
    else if (command.type === 'answer') answerFromCall(command.item)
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
    const timer = window.setTimeout(() => {
      void startListening()
    }, 300)
    return () => window.clearTimeout(timer)
    // startListening reads the live mode through modeRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  useEffect(() => {
    if (mode === 'plan') stopListening()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  useEffect(() => {
    return () => {
      listenerRef.current?.stop()
      listenerRef.current = null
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
      })
      .catch((error) => {
        if (!cancelled) setListenNotice(`Could not load the transcript: ${cleanError(error)}`)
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

  return (
    <div className={`app ${maxed ? 'maxed' : ''}`}>
      <header className="titlebar">
        <div className="brand">
          <span className={`dot ${busy || capturing || listening ? 'live' : ''}`} />
          SmartIDE
        </div>
        <div className="win-actions">
          <button
            className="ghost"
            onClick={() => void toggleMaximize()}
            title={maxed ? 'Restore the overlay size' : 'Maximize the overlay'}
          >
            {maxed ? 'Restore' : 'Max'}
          </button>
          <button
            className="ghost"
            onClick={openDesign}
            title="Open the design sheet: plan a new design from a prompt or edit the document (overlay only, excluded from screen capture)"
          >
            Design
          </button>
          <button className="ghost" onClick={() => void window.smartide.showIde()}>
            IDE
          </button>
          <button className="ghost" onClick={openSettings}>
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
          level={mode !== 'plan' ? level : 0}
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

      {designOpen && (
        <div className="scrim" onMouseDown={() => setDesignOpen(false)}>
          <div className="sheet design-sheet" onMouseDown={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <h2>Design document</h2>
              <div className="design-actions">
                {(designDirty || designStatus) && (
                  <span className={`design-state ${designDirty ? 'dirty' : ''}`}>
                    {designDirty ? 'Unsaved changes' : designStatus}
                  </span>
                )}
                <button
                  className={designDirty ? 'primary' : 'ghost'}
                  onClick={() => void saveDesign()}
                  disabled={
                    !designDirty ||
                    designSaving ||
                    designBusy ||
                    designDoc === null ||
                    designTab !== 'design'
                  }
                  title="Save the design document (Ctrl+S)"
                >
                  {designSaving ? 'Saving…' : 'Save'}
                </button>
                <button
                  className="ghost"
                  onClick={discardDesign}
                  disabled={!designDirty || designSaving || designBusy || designTab !== 'design'}
                  title="Discard unsaved edits and reload the saved document"
                >
                  Discard
                </button>
                <button
                  className="ghost"
                  onClick={() => setDesignOpen(false)}
                  aria-label="Close design document"
                >
                  Close
                </button>
              </div>
            </div>
            <div className="segmented design-tabs" role="group" aria-label="Design sheet mode">
              <button
                type="button"
                className={designTab === 'design' ? 'seg on' : 'seg'}
                aria-pressed={designTab === 'design'}
                onClick={() => selectDesignTab('design')}
                disabled={designBusy}
              >
                Design
              </button>
              <button
                type="button"
                className={designTab === 'plan' ? 'seg on' : 'seg'}
                aria-pressed={designTab === 'plan'}
                onClick={() => selectDesignTab('plan')}
                disabled={designBusy}
              >
                Plan
              </button>
              <button
                type="button"
                className={designTab === 'acceptance' ? 'seg on' : 'seg'}
                aria-pressed={designTab === 'acceptance'}
                onClick={() => selectDesignTab('acceptance')}
                disabled={designBusy}
              >
                Acceptance
              </button>
              <button
                type="button"
                className={designTab === 'eval' ? 'seg on' : 'seg'}
                aria-pressed={designTab === 'eval'}
                onClick={() => selectDesignTab('eval')}
                disabled={designBusy}
              >
                Eval
              </button>
            </div>
            {designTab === 'plan' ? (
              <div className="design-plan">
                <label className="field">
                  <span>Describe your project in 3–4 lines</span>
                  <textarea
                    className="design-plan-input"
                    value={planPrompt}
                    onChange={(event) => setPlanPrompt(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault()
                        void generateDesign()
                      }
                    }}
                    rows={5}
                    spellCheck={false}
                    placeholder="What you are building, the stack, and anything fixed (e.g. Azure, LangGraph, RAG over internal docs)…"
                    aria-label="Plan prompt"
                    disabled={designBusy}
                  />
                </label>
                <p className="hint">
                  Fills the full design template — RAG, LangGraph router, security guardrails, MCP
                  server policy, agent tool-call authorization via Key Vault, DeepEval and custom
                  evaluation, observability, cloud hosting (Azure Container Apps by default), CI/CD,
                  performance testing, SonarQube, coverage, ruff/pylint, requirements, decisions and
                  milestones. Default architecture checks are filled for every cloud. You can edit
                  the result afterwards.
                </p>
                {designChat.length > 0 && (
                  <div className="design-chat-log design-plan-log" ref={designChatRef}>
                    {designChat.map((item) => (
                      <div
                        key={item.id}
                        className={`design-chat-msg ${item.role} ${item.error ? 'error' : ''}`}
                      >
                        {item.role === 'assistant' && item.streaming
                          ? `Writing the design document… ${designProgress.toLocaleString()} characters`
                          : item.text}
                      </div>
                    ))}
                  </div>
                )}
                <div className="design-plan-foot">
                  {designBusy ? (
                    <button
                      className="stop"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void window.smartide.designReviseCancel()}
                    >
                      Stop
                    </button>
                  ) : (
                    <button
                      className="primary"
                      onClick={() => void generateDesign()}
                      disabled={!planPrompt.trim() || designDoc === null}
                      title="Generate the design document from this prompt (Ctrl+Enter)"
                    >
                      Generate design
                    </button>
                  )}
                </div>
              </div>
            ) : designTab === 'acceptance' ? (
              <div className="acceptance-panel">                <div className="acceptance-head">
                  <div className="acceptance-summary">
                    <strong>Acceptance matrix</strong>
                    <span className="hint">
                      {matrix
                        ? matrix.summary
                        : designDirty
                          ? 'Save design changes first, then refresh.'
                          : 'Requirement → plan step → files → tests → demo screenshots.'}
                    </span>
                  </div>
                  <div className="acceptance-actions">
                    <button
                      className="ghost"
                      onClick={() => void loadMatrix()}
                      disabled={matrixLoading || matrixExporting}
                    >
                      {matrixLoading ? 'Refreshing…' : 'Refresh'}
                    </button>
                    <button
                      className="primary"
                      onClick={() => void exportMatrixPdf()}
                      disabled={!matrix || matrixExporting || matrixLoading}
                      title="Export the acceptance matrix as a PDF"
                    >
                      {matrixExporting ? 'Exporting…' : 'Export PDF'}
                    </button>
                  </div>
                </div>
                {matrixError && <p className="acceptance-error">{matrixError}</p>}
                {matrixNotice && <p className="hint">{matrixNotice}</p>}
                {matrixLoading && !matrix ? (
                  <p className="hint">Building acceptance matrix…</p>
                ) : matrix && matrix.requirements.length === 0 ? (
                  <p className="hint">
                    No numbered requirements found yet. Add FR-1 / NFR-1 items, security guardrails
                    and evaluation points to the design document, save it, then generate a plan that
                    declares which requirement IDs each step satisfies.
                  </p>
                ) : matrix ? (
                  <div className="acceptance-list">
                    {matrix.requirements.map((row) => (
                      <div
                        key={row.requirementId}
                        className={`acceptance-row ${row.status}`}
                        data-requirement={row.requirementId}
                      >
                        <div className="acceptance-row-head">
                          <span className="acceptance-id">{row.requirementId}</span>
                          <span className="acceptance-section">{row.section || 'not in design'}</span>
                          <span className={`acceptance-badge ${row.status}`}>
                            {ACCEPTANCE_STATUS_LABEL[row.status]}
                          </span>
                        </div>
                        <div className="acceptance-text">{row.text}</div>
                        {row.steps.length ? (
                          <div className="acceptance-evidence">
                            {row.steps.map((evidence) => (
                              <div
                                key={`${evidence.planId}:${evidence.stepId}`}
                                className="acceptance-step"
                              >
                                <div className="acceptance-step-title">
                                  <strong>
                                    {evidence.stepLabel} {evidence.stepTitle}
                                  </strong>
                                  <span className="hint">
                                    {evidence.stepStatus}
                                    {evidence.gateStatus ? ` · gate ${evidence.gateStatus}` : ''}
                                    {evidence.verificationStatus
                                      ? ` · verify ${evidence.verificationStatus}`
                                      : ''}
                                  </span>
                                </div>
                                {evidence.files.length > 0 && (
                                  <div className="acceptance-files">
                                    {evidence.files.slice(0, 5).map((file) => (
                                      <code key={file}>{file}</code>
                                    ))}
                                    {evidence.files.length > 5 && (
                                      <span className="hint">+{evidence.files.length - 5}</span>
                                    )}
                                  </div>
                                )}
                                {evidence.checks.length > 0 && (
                                  <div className="acceptance-checks">
                                    {evidence.checks.map((check) => (
                                      <span key={check.name} className={`check-${check.status}`}>
                                        {check.name} {check.status}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                <AcceptanceScreenshots evidence={evidence} />
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="hint">No plan step declares this requirement yet.</div>
                        )}
                        <div className="acceptance-citation">{row.citation}</div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : designTab === 'eval' ? (
              <EvalPanel
                report={evalReport}
                running={evalRunning}
                progress={evalProgress}
                error={evalError}
                notice={evalNotice}
                onRun={() => void runEval()}
                onStop={stopEval}
              />
            ) : (
              <>
                {designDoc ? (
                  <textarea
                    className="design-doc design-editor"
                    value={designDraft}
                    onChange={(event) => setDesignDraft(event.target.value)}
                    onKeyDown={onDesignEditorKey}
                    readOnly={designBusy}
                    spellCheck={false}
                    placeholder="The design document is empty."
                    aria-label="Design document"
                  />
                ) : (
                  <p className="hint">{designError ?? 'Loading…'}</p>
                )}
                <div className="design-chat">
                  <div className="design-chat-head">
                    <span>Change with AI</span>
                    <span className="hint">Describe a new requirement — the document is rewritten to match.</span>
                  </div>
                  {designChat.length > 0 && (
                    <div className="design-chat-log" ref={designChatRef}>
                      {designChat.map((item) => (
                        <div
                          key={item.id}
                          className={`design-chat-msg ${item.role} ${item.error ? 'error' : ''}`}
                        >
                          {item.role === 'assistant' && item.streaming
                            ? `Writing updated document… ${designProgress.toLocaleString()} characters`
                            : item.text}
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="design-chat-input">
                    <textarea
                      value={designAsk}
                      onChange={(event) => setDesignAsk(event.target.value)}
                      onKeyDown={onDesignAskKey}
                      rows={2}
                      spellCheck={false}
                      placeholder="New requirement or change… (Enter to update, Shift+Enter for a new line)"
                      aria-label="Design change request"
                      disabled={designBusy}
                    />
                    {designBusy ? (
                      <button
                        className="stop"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void window.smartide.designReviseCancel()}
                      >
                        Stop
                      </button>
                    ) : (
                      <button
                        className="primary"
                        onClick={() => void reviseDesign()}
                        disabled={!designAsk.trim() || designDoc === null}
                      >
                        Update
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {settingsOpen && (
        <SettingsPanel
          status={status}
          onClose={() => setSettingsOpen(false)}
          onStatus={setStatus}
        />
      )}
    </div>
  )
}
