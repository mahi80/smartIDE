import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import type {
  ChatAttachment,
  ChatContext,
  ChatToolEvent,
  EditorSnapshot,
  Mode,
  ModelOption,
  PlanInfo,
  ProjectTree,
  RunInfo,
  SettingsStatus
} from '../../shared/types'
import { MAX_CHAT_ATTACHMENTS, formatAttachmentSize } from '../../shared/chatAttachments'
import { stripHighlightTag } from '../../shared/highlightTag'
import { MarkdownLite } from './MarkdownLite'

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

const CHAT_STORE_KEY = 'smartide.chat.entries'
const CHAT_STORE_LIMIT = 80

function persistableEntry(entry: Entry): boolean {
  return (
    entry.kind === 'user' ||
    entry.kind === 'note' ||
    (entry.kind === 'assistant' && !entry.streaming)
  )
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
  const [status, setStatus] = useState<SettingsStatus | null>(null)
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelError, setModelError] = useState<string | null>(null)
  const [plans, setPlans] = useState<PlanInfo[]>([])
  const [agentRuns, setAgentRuns] = useState<RunInfo[]>([])
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([])
  const [attachError, setAttachError] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (guest) return
    try {
      const raw = window.localStorage.getItem(CHAT_STORE_KEY)
      if (!raw) return
      const stored = JSON.parse(raw) as Entry[]
      if (!Array.isArray(stored) || !stored.length) return
      const valid = stored.filter(
        (entry) => entry && typeof entry === 'object' && typeof entry.id === 'number'
      )
      if (!valid.length) return
      setEntries(valid)
      nextEntryId = Math.max(
        nextEntryId,
        valid.reduce(
          (max, entry) => Math.max(max, typeof entry.id === 'number' ? entry.id : 0),
          0
        ) + 1
      )
    } catch {
      /* corrupt or unavailable storage: start fresh */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (guest) return
    try {
      window.localStorage.setItem(
        CHAT_STORE_KEY,
        JSON.stringify(entries.filter(persistableEntry).slice(-CHAT_STORE_LIMIT))
      )
    } catch {
      /* storage full or unavailable */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries])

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
        setEntries((previous) => {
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
        setEntries((previous) => {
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
        setEntries((previous) => {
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
        setEntries((previous) => {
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
      }),
      window.smartide.chat.onError((message) => {
        setBusy(false)
        setEntries((previous) => {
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

  const send = (): void => {
    const text = input.trim()
    const attachments = pendingAttachments
    if ((!text && attachments.length === 0) || busy) return
    if (!projects.length) {
      setEntries((previous) => [
        ...previous,
        { kind: 'note', id: nextEntryId++, text: 'Open a project folder first.' }
      ])
      return
    }
    const context: ChatContext = {
      roots: projects.map((tree) => tree.root),
      activePath,
      activeName,
      dirty,
      snapshot: readSnapshot(),
      mode,
      attachments: attachments.length ? attachments : undefined
    }
    setInput('')
    setPendingAttachments([])
    setAttachError(null)
    setBusy(true)
    setEntries((previous) => [
      ...previous,
      {
        kind: 'user',
        id: nextEntryId++,
        text,
        attachments: attachments.length ? attachments : undefined
      }
    ])
    void window.smartide.chat.send(text, context).catch((error) => {
      setBusy(false)
      setEntries((previous) => [
        ...previous,
        {
          kind: 'assistant',
          id: nextEntryId++,
          text: cleanError(error),
          streaming: false,
          error: true
        }
      ])
    })
  }

  const stop = (): void => {
    void window.smartide.chat.cancel()
  }

  const newChat = async (): Promise<void> => {
    if (busy) return
    if (entries.length && !window.confirm('Start a new chat? This clears the conversation.')) {
      return
    }
    await window.smartide.chat.reset()
    setEntries([])
    setInput('')
    setPendingAttachments([])
    setAttachError(null)
    inputRef.current?.focus()
  }

  const undo = async (): Promise<void> => {
    if (busy) return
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
  const agentPlan =
    plans.find((plan) => plan.status === 'running' || plan.status === 'interrupted') ??
    plans.find((plan) => plan.steps.some((step) => step.runId)) ??
    plans[0] ??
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
          {!guest && (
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
          <button className="ide-mini" onClick={() => void newChat()} disabled={busy} title="Start a new chat">
            New
          </button>
          <button className="ide-mini" onClick={() => void undo()} disabled={busy} title="Undo the last file edit">
            Undo
          </button>
          <button className="ide-mini" onClick={onClose} title="Hide the assistant" aria-label="Hide assistant">
            ×
          </button>
        </div>
      </div>

      {!guest && agentPlan && agentPlan.steps.length > 0 && (
        <div className="chat-agents" aria-label="Plan agents">
          {agentPlan.steps.map((step) => {
            const run = step.runId ? agentRuns.find((item) => item.id === step.runId) ?? null : null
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

      {status && !status.hasKey && status.openRouterKeySource === 'none' && (
        <div className="chat-banner">
          <span>No Anthropic or OpenRouter API key. Add one in the assistant overlay under Settings.</span>
          <button className="ide-mini" onClick={() => void window.smartide.showOverlay()}>
            Open assistant
          </button>
        </div>
      )}

      <div className="chat-scroll" ref={scrollRef}>
        {entries.length === 0 && (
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

        {entries.map((entry) => {
          if (entry.kind === 'user') {
            return (
              <div key={`u-${entry.id}`} className="chat-entry user">
                <div className="chat-user-bubble">
                  {entry.attachments && entry.attachments.length > 0 && (
                    <div className="chat-user-attachments">
                      {entry.attachments.map((attachment, index) => (
                        <span key={index} className="chat-user-attachment" title={attachment.path ?? attachment.name}>
                          {attachment.data && attachment.mediaType.startsWith('image/') ? (
                            <img
                              src={`data:${attachment.mediaType};base64,${attachment.data}`}
                              alt={attachment.name}
                            />
                          ) : (
                            <span className="chat-attachment-glyph">▤</span>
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
              <div key={`t-${entry.id}`} className={`chat-tool ${entry.status}`}>
                <span className="chat-tool-dot" />
                <span className="chat-tool-label" title={entry.label}>
                  {entry.label}
                </span>
                {entry.detail && <span className="chat-tool-detail">{entry.detail}</span>}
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

      <div className="chat-compose">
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
                className="chat-attachment-chip"
                title={attachment.path ?? attachment.name}
              >
                {attachment.data && attachment.mediaType.startsWith('image/') ? (
                  <img
                    src={`data:${attachment.mediaType};base64,${attachment.data}`}
                    alt={attachment.name}
                  />
                ) : (
                  <span className="chat-attachment-glyph">▤</span>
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
        <textarea
          ref={inputRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onComposerKey}
          rows={3}
          spellCheck={false}
          placeholder={
            projects.length
              ? MODE_PLACEHOLDER[mode]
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
            <span className="chat-hint">
              {guest
                ? 'Enter sends · Shift+Enter newline · edits apply on the host'
                : 'Enter sends · Shift+Enter newline · edits apply immediately'}
            </span>
          </div>
          {busy ? (
            <button className="stop" onClick={stop}>
              Stop
            </button>
          ) : (
            <button
              className="primary"
              onClick={send}
              disabled={(!input.trim() && pendingAttachments.length === 0) || !projects.length}
              title="Send"
            >
              Send
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}
