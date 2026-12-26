import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import type {
  AcceptanceEvidence,
  AcceptanceMatrix,
  AcceptanceRow,
  AcceptanceStatus,
  AcceptanceWalkthrough,
  DesignAskCoverage,
  DesignAskItem,
  DesignDoc,
  DesignReview,
  DesignSourceInfo,
  RequirementKind
} from '../../shared/types'
import {
  applyAcceptanceLineDelete,
  applyAcceptanceTextEdit,
  composeAcceptanceCriterion,
  inferAcceptanceKind,
  insertAcceptanceCriterion,
  type AcceptanceInsertExisting
} from '../../shared/acceptanceEdit'
import {
  classifyDesignChatMode,
  type DesignChatMode,
  type ResolvedDesignChatMode
} from '../../shared/designChatIntent'
import { DesignAskPanels, type DesignAskPanelKey } from './DesignAskPanels'
import { DesignReviewPanel } from './DesignReviewPanel'
import { readPlanPrompt, sameProjectRoot, writePlanPrompt } from './designScope'
import FinalPlan from './FinalPlan'
import { MayaWork, type WorkContext } from './MayaWork'
import { MayaTaskGuide, type GuideContext } from './MayaTaskGuide'
import { nextAcceptanceRow } from '../../shared/taskGuidance'

interface DesignChatItem {
  id: number
  role: 'user' | 'assistant'
  text: string
  mode?: 'answer' | 'revise'
  error?: boolean
  streaming?: boolean
}

function WebSearchFlag({
  webSearch,
  disabled,
  onChange
}: {
  webSearch: boolean
  disabled: boolean
  onChange: (enabled: boolean) => void
}): ReactElement {
  return (
    <label
      className={`design-review-web-check${disabled ? ' disabled' : ''}`}
      title="Second opinion: let the reviewer plan targeted web searches for current standards, regulations and industry practice, then cite what it used"
    >
      <input
        type="checkbox"
        checked={webSearch}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>Web search</span>
    </label>
  )
}

const ACCEPTANCE_STATUS_LABEL: Record<AcceptanceStatus, string> = {
  verified: 'verified',
  tested: 'tested',
  walked: 'walkthrough',
  implemented: 'implemented',
  in_progress: 'in progress',
  pending: 'pending',
  failed: 'failed',
  uncovered: 'uncovered'
}

const NEW_CRITERION_KINDS: Array<{ value: RequirementKind; label: string; placeholder: string }> = [
  {
    value: 'functional',
    label: 'Functional (FR)',
    placeholder:
      'e.g. A support agent opens a ticket and sees a one-sentence summary with a citation; if omitted, triage takes longer and sign-off cannot be evidenced.'
  },
  {
    value: 'non-functional',
    label: 'Non-functional (NFR)',
    placeholder:
      'e.g. p95 response latency stays under 2s under 20 concurrent ticket opens; if omitted, slow releases reach users and SLA targets stay unproven.'
  },
  {
    value: 'security',
    label: 'Security (SEC)',
    placeholder:
      'e.g. Customer secrets are redacted from prompts and logs, proven by negative tests; if omitted, data can leak and compliance audits fail.'
  },
  {
    value: 'evaluation',
    label: 'Evaluation (EVAL)',
    placeholder:
      'e.g. Deep evaluation runs on a golden held-out dataset and reports precision, recall and F1; if omitted, metrics can mislead and regressions ship.'
  },
  {
    value: 'other',
    label: 'Other (REQ)',
    placeholder: 'Describe the observable criterion, its evidence and the business impact if omitted.'
  }
]

function summarizeMatrix(rows: AcceptanceRow[], previous: AcceptanceMatrix): AcceptanceMatrix {
  const total = rows.length
  const covered = rows.filter((row) => row.status !== 'uncovered').length
  const verified = rows.filter((row) => row.status === 'verified').length
  const walked = rows.filter((row) => row.status === 'walked').length
  const failed = rows.filter((row) => row.status === 'failed').length
  const parts = [`${covered}/${total} requirements covered`, `${verified} verified`]
  if (walked) parts.push(`${walked} walked`)
  if (failed) parts.push(`${failed} failing`)
  return {
    ...previous,
    requirements: rows,
    total,
    covered,
    verified,
    walked,
    summary: parts.join(' · ')
  }
}

let nextId = 1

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

function AcceptanceWalkthroughs({
  walkthroughs
}: {
  walkthroughs: AcceptanceWalkthrough[]
}): ReactElement | null {
  const [images, setImages] = useState<Record<string, string>>({})
  const key = walkthroughs
    .map(
      (walkthrough) =>
        `${walkthrough.id}:${walkthrough.frames.map((frame) => frame.artifact).join(',')}`
    )
    .join('|')
  useEffect(() => {
    if (!walkthroughs.length) return
    let cancelled = false
    for (const walkthrough of walkthroughs) {
      for (const frame of walkthrough.frames.slice(0, 12)) {
        void window.smartide.artifacts
          .image(frame.artifact)
          .then((data) => {
            if (!cancelled && data) {
              setImages((previous) =>
                previous[frame.artifact] === data
                  ? previous
                  : { ...previous, [frame.artifact]: data }
              )
            }
          })
          .catch(() => undefined)
      }
    }
    return () => {
      cancelled = true
    }
  }, [key])
  if (!walkthroughs.length) return null
  return (
    <div className="acceptance-walkthroughs">
      {walkthroughs.map((walkthrough) => (
        <div key={walkthrough.id} className="acceptance-walkthrough">
          <div className="acceptance-walkthrough-head">
            <strong>{walkthrough.title}</strong>
            <span className="hint">
              {walkthrough.frames.length} frames · {walkthrough.urlCount} URLs
            </span>
          </div>
          {walkthrough.frames.length > 0 && (
            <div className="acceptance-shots">
              {walkthrough.frames.slice(0, 12).map((frame) => (
                <figure key={frame.name} className="acceptance-shot">
                  {images[frame.artifact] ? (
                    <img src={images[frame.artifact]} alt={frame.name} />
                  ) : null}
                  <figcaption title={frame.detail || frame.name}>
                    {frame.name}
                    {frame.detail ? ` · ${frame.detail}` : ''}
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

function AcceptanceRows({
  matrix,
  editable = false,
  editDisabled = false,
  onChangeText,
  onDeleteRow,
  focusId,
  onFocusHandled,
  large = false
}: {
  matrix: AcceptanceMatrix
  editable?: boolean
  editDisabled?: boolean
  onChangeText?: (row: AcceptanceRow, text: string) => void
  onDeleteRow?: (row: AcceptanceRow) => void
  focusId?: string | null
  onFocusHandled?: () => void
  large?: boolean
}): ReactElement {
  return (
    <div className={`acceptance-list${large ? ' acceptance-list-large' : ''}`}>
      {matrix.requirements.map((row) => {
        const sourceEditable = row.sourceLine !== undefined && !row.orphan
        return (
          <div
            key={row.requirementId}
            className={`acceptance-row ${row.status}`}
            data-requirement={row.requirementId}
            tabIndex={editable ? undefined : -1}
            ref={!editable && focusId === row.requirementId ? (element) => {
              if (!element) return
              element.focus()
              element.scrollIntoView({ block: 'nearest' })
              onFocusHandled?.()
            } : undefined}
          >
            <div className="acceptance-row-head">
              <span className="acceptance-id">{row.requirementId}</span>
              <span className="acceptance-section">{row.section || 'not in design'}</span>
              <span className={`acceptance-badge ${row.status}`}>
                {ACCEPTANCE_STATUS_LABEL[row.status]}
              </span>
              {editable && sourceEditable && onDeleteRow ? (
                <button
                  type="button"
                  className="ghost acceptance-delete"
                  onClick={() => onDeleteRow(row)}
                  disabled={editDisabled}
                  aria-label={`Delete requirement ${row.requirementId}`}
                  title="Delete this criterion from the design draft"
                >
                  Delete
                </button>
              ) : null}
            </div>
            {editable && sourceEditable ? (
              <textarea
                className="acceptance-text-edit"
                value={row.text}
                onChange={(event) => onChangeText?.(row, event.target.value)}
                ref={(element) => {
                  if (element && focusId === row.requirementId) {
                    element.focus()
                    const end = element.value.length
                    element.setSelectionRange(end, end)
                  }
                }}
                onFocus={() => {
                  if (focusId === row.requirementId) onFocusHandled?.()
                }}
                disabled={editDisabled}
                rows={2}
                spellCheck={false}
                aria-label={`Requirement ${row.requirementId} text`}
                title={
                  editDisabled
                    ? 'Save or discard design changes before editing requirement text'
                    : 'Edit this requirement; it updates the matching line in the design document'
                }
              />
            ) : (
              <div className="acceptance-text">{row.text}</div>
            )}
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
            ) : row.walkthroughs?.length ? null : (
              <div className="hint">No plan step declares this requirement yet.</div>
            )}
            {row.walkthroughs?.length ? (
              <AcceptanceWalkthroughs walkthroughs={row.walkthroughs} />
            ) : null}
            <div className="acceptance-citation">{row.citation}</div>
          </div>
        )
      })}
    </div>
  )
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function timeLabel(): string {
  return new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  })
}

function DesignChatSection({
  chat,
  progress,
  ask,
  onAskChange,
  mode,
  onModeChange,
  effectiveMode,
  busy,
  activityBusy,
  working,
  hasDoc,
  onKeyDown,
  onSubmit,
  onCancel,
  large = false
}: {
  chat: DesignChatItem[]
  progress: number
  ask: string
  onAskChange: (value: string) => void
  mode: DesignChatMode
  onModeChange: (mode: DesignChatMode) => void
  effectiveMode: ResolvedDesignChatMode
  busy: boolean
  activityBusy: boolean
  working: boolean
  hasDoc: boolean
  onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void
  onSubmit: () => void
  onCancel: () => void
  large?: boolean
}): ReactElement {
  const logRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [chat, progress])
  return (
    <div className={`design-chat${large ? ' design-chat-large' : ''}`}>
      <div className="design-chat-head">
        <span>Design chat</span>
        <span className="hint">
          {effectiveMode === 'answer'
            ? 'Ask about the complete codebase — the answer cites files and leaves the document unchanged.'
            : 'Describe a new requirement — the document is rewritten to match.'}
        </span>
      </div>
      <div className="design-chat-modes">
        <select
          value={mode}
          onChange={(event) => onModeChange(event.target.value as DesignChatMode)}
          aria-label="Design chat mode"
          title="Auto asks questions about the codebase and rewrites the design for change requests."
        >
          <option value="auto">Auto</option>
          <option value="ask">Ask codebase</option>
          <option value="revise">Change design</option>
        </select>
        <span className="hint">
          {effectiveMode === 'answer'
            ? 'Answer only — design document will not be modified.'
            : 'Change request — design document will be updated.'}
        </span>
      </div>
      {chat.length > 0 && (
        <div className="design-chat-log" ref={logRef}>
          {chat.map((item) => (
            <div
              key={item.id}
              className={`design-chat-msg ${item.role} ${item.mode === 'answer' ? 'answer' : ''} ${item.error ? 'error' : ''}`}
            >
              {item.role === 'assistant' && item.streaming
                ? item.mode === 'answer'
                  ? item.text || 'Searching the workspace codebase…'
                  : `Writing updated document… ${progress.toLocaleString()} characters`
                : item.text}
            </div>
          ))}
        </div>
      )}
      <div className="design-chat-input">
        <textarea
          value={ask}
          onChange={(event) => onAskChange(event.target.value)}
          onKeyDown={onKeyDown}
          rows={2}
          spellCheck={false}
          placeholder={
            effectiveMode === 'answer'
              ? 'Ask about the codebase… (Enter to ask, Shift+Enter for a new line)'
              : 'New requirement or change… (Enter to update, Shift+Enter for a new line)'
          }
          aria-label="Design change request"
          disabled={working}
        />
        {busy || activityBusy ? (
          <button
            type="button"
            className="stop"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onCancel}
          >
            Stop
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            onClick={onSubmit}
            disabled={!ask.trim() || (effectiveMode === 'revise' && !hasDoc)}
          >
            {effectiveMode === 'answer' ? 'Ask' : 'Update'}
          </button>
        )}
      </div>
    </div>
  )
}

export function DesignWorkspace({
  variant = 'sheet',
  onClose,
  projectRoot,
  guide,
  work
}: {
  work?: WorkContext
  guide?: GuideContext
  variant?: 'sheet' | 'embedded'
  onClose?: () => void
  projectRoot: string | null
}): ReactElement {
  const [designDoc, setDesignDoc] = useState<DesignDoc | null>(null)
  const [designDraft, setDesignDraft] = useState('')
  const workspaceRef = useRef<HTMLDivElement>(null)
  const [designError, setDesignError] = useState<string | null>(null)
  const [designSaving, setDesignSaving] = useState(false)
  const [designStatus, setDesignStatus] = useState<string | null>(null)
  const [designChat, setDesignChat] = useState<DesignChatItem[]>([])
  const [designAsk, setDesignAsk] = useState('')
  const [designChatMode, setDesignChatMode] = useState<DesignChatMode>('auto')
  const [designBusy, setDesignBusy] = useState(false)
  const [activityBusy, setActivityBusy] = useState(false)
  const [review, setReview] = useState<DesignReview | null>(null)
  const [reviewBaseDoc, setReviewBaseDoc] = useState<string | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [acceptanceOpen, setAcceptanceOpen] = useState(false)
  const [finalOpen, setFinalOpen] = useState(false)
  const [startGuided, setStartGuided] = useState(false)
  const [taskPlan, setTaskPlan] = useState<{ goal: string; mode: 'business' | 'enterprise' } | null>(null)
  const matrixRequest = useRef(0)
  const [reviewRunning, setReviewRunning] = useState(false)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [reviewWebSearch, setReviewWebSearch] = useState(true)
  const [designTab, setDesignTab] = useState<'design' | 'plan' | 'acceptance'>('plan')
  const [matrix, setMatrix] = useState<AcceptanceMatrix | null>(null)
  const [matrixBaseValid, setMatrixBaseValid] = useState(false)
  const [matrixLoading, setMatrixLoading] = useState(false)
  const [matrixError, setMatrixError] = useState<string | null>(null)
  const [matrixExporting, setMatrixExporting] = useState(false)
  const [matrixNotice, setMatrixNotice] = useState<string | null>(null)
  const [newCriterionKind, setNewCriterionKind] = useState<RequirementKind>('functional')
  const [newCriterionText, setNewCriterionText] = useState('')
  const [newCriterionDeepen, setNewCriterionDeepen] = useState(true)
  const [focusRequirementId, setFocusRequirementId] = useState<string | null>(null)
  const retiredIdsRef = useRef<Set<string>>(new Set())
  const [planPrompt, setPlanPrompt] = useState(() => readPlanPrompt(projectRoot))
  const [sources, setSources] = useState<DesignSourceInfo[]>([])
  const [sourcesBusy, setSourcesBusy] = useState(false)
  const [sourcesNotice, setSourcesNotice] = useState<string | null>(null)
  const [askCoverage, setAskCoverage] = useState<DesignAskCoverage | null>(null)
  const [askCoverageLoading, setAskCoverageLoading] = useState(false)
  const [askCoverageError, setAskCoverageError] = useState<string | null>(null)
  const [designProgress, setDesignProgress] = useState(0)
  const designDeltaRef = useRef(0)
  const designProgressAtRef = useRef(0)
  const designAnswerTextRef = useRef('')
  const designAnswerIdRef = useRef<number | null>(null)
  const designReplyModeRef = useRef<'answer' | 'revise' | null>(null)
  const designChatRef = useRef<HTMLDivElement>(null)
  const designDocRef = useRef<DesignDoc | null>(null)
  const designDraftRef = useRef('')
  const designBusyRef = useRef(false)
  const designDirty = designDoc !== null && designDraft !== designDoc.text
  const designWorking = designBusy || activityBusy || reviewRunning
  const criterionEditDisabled = !matrixBaseValid || designWorking || matrixLoading
  const newCriterionPlaceholder =
    NEW_CRITERION_KINDS.find((item) => item.value === newCriterionKind)?.placeholder ?? ''
  const reviewStale = review !== null && reviewBaseDoc !== null && designDraft !== reviewBaseDoc
  const effectiveChatMode = classifyDesignChatMode(designAsk, designChatMode)
  designDocRef.current = designDoc
  designDraftRef.current = designDraft
  designBusyRef.current = designBusy || activityBusy
  const clearReview = (): void => {
    setReview(null)
    setReviewBaseDoc(null)
    setReviewOpen(false)
    setReviewError(null)
  }

  useEffect(() => {
    setReview(null)
    setReviewBaseDoc(null)
    setReviewOpen(false)
    setEditorOpen(false)
    setAcceptanceOpen(false)
    setFinalOpen(false)
    setStartGuided(false)
    matrixRequest.current++
    setMatrix(null)
    setMatrixBaseValid(false)
    setMatrixNotice(null)
    setNewCriterionText('')
    setFocusRequirementId(null)
    retiredIdsRef.current.clear()
    setReviewRunning(false)
    setReviewError(null)
    if (!projectRoot) {
      setDesignDoc(null)
      setDesignDraft('')
      return
    }
    let cancelled = false
    setDesignError(null)
    void window.smartide
      .designDoc(projectRoot)
      .then((doc) => {
        if (cancelled) return
        setDesignDoc(doc)
        setDesignDraft(doc.text)
      })
      .catch((error) => {
        if (!cancelled) setDesignError(cleanError(error))
      })
    return () => {
      cancelled = true
    }
  }, [projectRoot])

  useEffect(() => {
    if (!projectRoot) {
      setSources([])
      return
    }
    let cancelled = false
    void window.smartide
      .designSources(projectRoot)
      .then((list) => {
        if (!cancelled) setSources(list)
      })
      .catch((error) => {
        if (!cancelled) setSourcesNotice(cleanError(error))
      })
    return () => {
      cancelled = true
    }
  }, [projectRoot])

  useEffect(() => {
    if (!projectRoot) {
      setAskCoverage(null)
      setAskCoverageError(null)
      setAskCoverageLoading(false)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setAskCoverageLoading(true)
      setAskCoverageError(null)
      void window.smartide
        .designAskCoverage({
          doc: designDraft,
          prompt: planPrompt,
          root: projectRoot
        })
        .then((coverage) => {
          if (!cancelled) setAskCoverage(coverage)
        })
        .catch((error) => {
          if (!cancelled) setAskCoverageError(cleanError(error))
        })
        .finally(() => {
          if (!cancelled) setAskCoverageLoading(false)
        })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [projectRoot, designDraft, planPrompt, sources])

  useEffect(() => {
    const log = designChatRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [designChat, designProgress])

  useEffect(() => {
    if (!projectRoot) return
    writePlanPrompt(planPrompt, projectRoot)
    window.dispatchEvent(new Event('smartide:plan-prompt-changed'))
  }, [planPrompt, projectRoot])

  useEffect(() => {
    const adopt = (): void => {
      setPlanPrompt(projectRoot ? readPlanPrompt(projectRoot) : '')
      clearReview()
    }
    window.addEventListener('smartide:plan-prompt', adopt)
    return () => window.removeEventListener('smartide:plan-prompt', adopt)
  }, [projectRoot])

  useEffect(() => window.smartide.onDesignBusy((busy: boolean) => setActivityBusy(busy)), [])

  useEffect(() => {
    if (finalOpen || (!editorOpen && !reviewOpen && !acceptanceOpen)) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (editorOpen) {
        setEditorOpen(false)
        setReviewOpen(false)
      } else if (reviewOpen) {
        setReviewOpen(false)
      } else if (acceptanceOpen) {
        setAcceptanceOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editorOpen, reviewOpen, acceptanceOpen, finalOpen])

  useEffect(() => {
    if (!projectRoot) return
    return window.smartide.onDesignChanged(() => {
      void window.smartide
        .designDoc(projectRoot)
        .then((doc) => {
          if (designBusyRef.current) return
          if (designDraftRef.current !== (designDocRef.current?.text ?? '')) return
          designDocRef.current = doc
          designDraftRef.current = doc.text
          setDesignDoc(doc)
          setDesignDraft(doc.text)
        })
        .catch(() => undefined)
    })
  }, [projectRoot])

  useEffect(() => {
    const offDelta = window.smartide.onDesignReviseDelta((delta: string) => {
      designDeltaRef.current += delta.length
      const now = Date.now()
      if (designReplyModeRef.current === 'answer') designAnswerTextRef.current += delta
      if (now - designProgressAtRef.current >= 150) {
        designProgressAtRef.current = now
        setDesignProgress(designDeltaRef.current)
        if (designReplyModeRef.current === 'answer' && designAnswerIdRef.current !== null) {
          const id = designAnswerIdRef.current
          const text = designAnswerTextRef.current
          setDesignChat((previous) =>
            previous.map((item) => (item.id === id ? { ...item, text } : item))
          )
        }
      }
    })
    return () => {
      offDelta()
    }
  }, [])

  const loadMatrix = async (background = false): Promise<void> => {
    if (!projectRoot) return
    const ticket = ++matrixRequest.current
    const draftAtLoad = designDraftRef.current
    const savedAtLoad = designDocRef.current?.text ?? ''
    if (!background) {
      setMatrixLoading(true)
      setMatrixNotice(null)
      setFocusRequirementId(null)
    }
    try {
      const next = await window.smartide.acceptance.matrix(projectRoot)
      if (ticket !== matrixRequest.current || draftAtLoad !== designDraftRef.current) return
      setMatrixError(null)
      setMatrix(next)
      setMatrixBaseValid(draftAtLoad === savedAtLoad)
    } catch (error) {
      if (ticket === matrixRequest.current) setMatrixError(cleanError(error))
    } finally {
      if (ticket === matrixRequest.current) setMatrixLoading(false)
    }
  }

  useEffect(() => {
    if (!projectRoot || !designDoc) return
    if (designDraftRef.current === designDoc.text) void loadMatrix(true)
    let timer: number | undefined
    const refresh = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (designDraftRef.current === designDoc.text) void loadMatrix(true)
      }, 250)
    }
    const offPlan = window.smartide.plans.onEvent((event) => {
      if (event.type === 'removed' || sameProjectRoot(projectRoot, event.plan.root)) refresh()
    })
    const offRun = window.smartide.runs.onEvent((event) => {
      if (event.type === 'done' && sameProjectRoot(projectRoot, event.run.root)) refresh()
    })
    return () => {
      window.clearTimeout(timer)
      offPlan()
      offRun()
    }
  }, [projectRoot, designDoc])

  useEffect(() => {
    if (!projectRoot || !designDoc) return
    const activeView = finalOpen ? 'final-plan' : acceptanceOpen ? 'acceptance-editor' : reviewOpen ? 'second-opinion' : editorOpen ? 'design-editor' : designTab
    const timer = window.setTimeout(() => {
      const rows = matrix?.requirements.map(({ requirementId, kind, status, orphan, text }) => ({
        requirementId, kind, status, covered: status !== 'uncovered', orphan: !!orphan, text
      })) ?? []
      window.smartide.maya.publishSurface({
        root: projectRoot, at: Date.now(), ready: true, activeView, busy: designWorking,
        designSavedChars: designDoc.text.length, designDraft, designDirty, planPrompt,
        askCoverage: askCoverageLoading || askCoverageError ? null : askCoverage,
        acceptance: matrix && !matrixError ? {
          at: matrix.generatedAt, baseValid: matrixBaseValid, rows, total: rows.length,
          covered: rows.filter((row) => row.covered).length,
          verified: rows.filter((row) => row.status === 'verified').length,
          walked: rows.filter((row) => row.status === 'walked').length,
          uncovered: rows.filter((row) => !row.covered).length,
          failed: rows.filter((row) => row.status === 'failed').length,
          orphan: rows.filter((row) => row.orphan).length
        } : null
      })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [projectRoot, designDoc, designDraft, designDirty, planPrompt, askCoverage, askCoverageLoading, askCoverageError, matrix, matrixError, matrixBaseValid, finalOpen, acceptanceOpen, reviewOpen, editorOpen, designTab, designWorking])

  const openAcceptancePopup = (): void => {
    setAcceptanceOpen(true)
    if (!matrix && !matrixLoading) void loadMatrix()
  }

  const editAcceptanceText = (row: AcceptanceRow, text: string): void => {
    if (!matrixBaseValid || designWorking) return
    setMatrix((previous) =>
      previous
        ? {
            ...previous,
            requirements: previous.requirements.map((item) =>
              item.requirementId === row.requirementId ? { ...item, text } : item
            )
          }
        : previous
    )
    const next = applyAcceptanceTextEdit(designDraftRef.current, row, text)
    if (next === null) return
    designDraftRef.current = next
    setDesignDraft(next)
    setDesignStatus(null)
  }

  const addAcceptanceCriterion = (
    kind: RequirementKind,
    rawText: string,
    sourceNote?: string
  ): AcceptanceRow | null => {
    if (!matrix || !matrixBaseValid || designWorking) return null
    const current = designDraftRef.current
    const existing: AcceptanceInsertExisting[] = [
      ...matrix.requirements.map((row) => ({
        requirementId: row.requirementId,
        sourceKind: row.sourceKind,
        sourceLine: row.sourceLine,
        orphan: row.orphan
      })),
      ...[...retiredIdsRef.current].map((requirementId) => ({
        requirementId,
        orphan: true
      }))
    ]
    const inserted = insertAcceptanceCriterion(current, {
      kind,
      text: rawText,
      existing
    })
    if (!inserted) {
      setMatrixError('Could not add the criterion to the design draft.')
      return null
    }
    designDraftRef.current = inserted.doc
    setDesignDraft(inserted.doc)
    setDesignStatus(null)
    setMatrixError(null)
    const newRow: AcceptanceRow = {
      requirementId: inserted.requirementId,
      kind,
      text: inserted.text,
      section: inserted.section,
      sectionTitle: inserted.sectionTitle,
      status: 'uncovered',
      steps: [],
      citation: `Design ${inserted.section ? `${inserted.section} ` : ''}${inserted.requirementId}, not yet covered by a plan step`,
      sourceLine: inserted.lineIndex,
      sourceKind: inserted.sourceKind,
      ...(inserted.sourceCells ? { sourceCells: inserted.sourceCells } : {})
    }
    setMatrix((previous) => {
      if (!previous) return previous
      const shifted = previous.requirements.map((row) =>
        row.sourceLine !== undefined && row.sourceLine >= inserted.lineIndex
          ? { ...row, sourceLine: row.sourceLine + 1 }
          : row
      )
      const insertAt = shifted.findIndex(
        (row) => row.orphan || (row.sourceLine !== undefined && row.sourceLine > inserted.lineIndex)
      )
      const nextRows = [...shifted]
      if (insertAt < 0) nextRows.push(newRow)
      else nextRows.splice(insertAt, 0, newRow)
      return summarizeMatrix(nextRows, previous)
    })
    setFocusRequirementId(inserted.requirementId)
    setMatrixNotice(
      `${sourceNote ? `${sourceNote} ` : ''}Added as ${inserted.requirementId}. Edit it here, then Save.`
    )
    return newRow
  }

  const addCriterionFromAsk = (panel: DesignAskPanelKey, item: DesignAskItem): void => {
    if (!matrix || !matrixBaseValid || designWorking) return
    const kind = inferAcceptanceKind(item.text)
    const text = composeAcceptanceCriterion(item.text, kind)
    if (!text) return
    const duplicate = matrix.requirements.find(
      (row) => !row.orphan && row.text.trim().toLowerCase() === text.trim().toLowerCase()
    )
    if (duplicate) {
      setMatrixNotice(`${duplicate.requirementId} already captures this ask; focused for editing.`)
      setFocusRequirementId(duplicate.requirementId)
      return
    }
    const sourceNote =
      panel === 'required-behaviors' ? 'Added from required behavior.' : 'Added from key requirement.'
    addAcceptanceCriterion(kind, text, sourceNote)
  }

  const addManualCriterion = (): void => {
    const raw = newCriterionText.trim()
    if (!raw || !matrix || !matrixBaseValid || designWorking) return
    const kind = newCriterionKind
    const text = newCriterionDeepen ? composeAcceptanceCriterion(raw, kind) : raw
    const row = addAcceptanceCriterion(kind, text, 'Added your criterion.')
    if (row) setNewCriterionText('')
  }

  const deleteAcceptanceRow = (row: AcceptanceRow): void => {
    if (!matrix || !matrixBaseValid || designWorking || row.orphan) return
    const lineIndex = row.sourceLine
    if (lineIndex === undefined) return
    const next = applyAcceptanceLineDelete(designDraftRef.current, row)
    if (next === null) {
      setMatrixError(
        `Could not delete ${row.requirementId}: its source line no longer matches the design draft. Save and refresh, then try again.`
      )
      return
    }
    retiredIdsRef.current.add(row.requirementId)
    designDraftRef.current = next
    setDesignDraft(next)
    setDesignStatus(null)
    setMatrixError(null)
    setMatrix((previous) => {
      if (!previous) return previous
      const nextRows = previous.requirements
        .filter((item) => item.requirementId !== row.requirementId)
        .map((item) =>
          item.sourceLine !== undefined && item.sourceLine > lineIndex
            ? { ...item, sourceLine: item.sourceLine - 1 }
            : item
        )
      return summarizeMatrix(nextRows, previous)
    })
    if (focusRequirementId === row.requirementId) setFocusRequirementId(null)
    setMatrixNotice(`Deleted ${row.requirementId} from the design draft. Save to keep the change.`)
  }

  const selectDesignTab = (tab: 'design' | 'plan' | 'acceptance'): void => {
    setDesignTab(tab)
    if (tab !== 'design') setReviewOpen(false)
    if (tab === 'acceptance') void loadMatrix()
  }

  const exportMatrixPdf = async (): Promise<void> => {
    if (matrixExporting || !matrix || !projectRoot) return
    setMatrixExporting(true)
    setMatrixError(null)
    setMatrixNotice(null)
    try {
      const saved = await window.smartide.acceptance.exportPdf(projectRoot)
      if (saved) setMatrixNotice(`Saved ${saved.name}`)
    } catch (error) {
      setMatrixError(cleanError(error))
    } finally {
      setMatrixExporting(false)
    }
  }

  const saveDesign = async (): Promise<void> => {
    if (designSaving || designDoc === null || designBusy || reviewRunning || !projectRoot) return
    setDesignSaving(true)
    setDesignStatus(null)
    try {
      const saved = await window.smartide.designSave(designDraft, projectRoot)
      designDocRef.current = saved
      designDraftRef.current = saved.text
      setDesignDoc(saved)
      setDesignDraft(saved.text)
      setDesignStatus(`Saved ${timeLabel()}`)
      if (designTab === 'acceptance' || acceptanceOpen) void loadMatrix()
    } catch (error) {
      setDesignStatus(`Could not save: ${cleanError(error)}`)
    } finally {
      setDesignSaving(false)
    }
  }

  const discardDesign = (): void => {
    if (!designDoc) return
    designDraftRef.current = designDoc.text
    setDesignDraft(designDoc.text)
    setDesignStatus(null)
    if (designTab === 'acceptance' || acceptanceOpen) void loadMatrix()
  }

  const updateDesignDraft = (value: string): void => {
    designDraftRef.current = value
    setDesignDraft(value)
  }

  const appendDesignSnippet = (text: string): string => {
    const snippet = text.trim()
    if (!snippet) return ''
    const current = designDraftRef.current
    const separator = current.trim()
      ? current.endsWith('\n\n')
        ? ''
        : current.endsWith('\n')
          ? '\n'
          : '\n\n'
      : ''
    const addition = `${separator}${snippet}`
    const next = `${current}${addition}`
    designDraftRef.current = next
    setDesignDraft(next)
    return addition
  }

  const removeDesignSnippet = (inserted: string): void => {
    if (!inserted) return
    const current = designDraftRef.current
    const index = current.lastIndexOf(inserted)
    if (index < 0) return
    const next = current.slice(0, index) + current.slice(index + inserted.length)
    designDraftRef.current = next
    setDesignDraft(next)
  }

  const reviseDesign = async (): Promise<void> => {
    const instruction = designAsk.trim()
    const mode = classifyDesignChatMode(instruction, designChatMode)
    if (!instruction || designBusy || reviewRunning || !projectRoot) return
    if (mode === 'revise' && designDoc === null) return
    setDesignAsk('')
    setDesignBusy(true)
    setReview(null)
    setReviewBaseDoc(null)
    setReviewOpen(false)
    setReviewError(null)
    designDeltaRef.current = 0
    designProgressAtRef.current = 0
    designAnswerTextRef.current = ''
    setDesignProgress(0)
    const assistantId = nextId++
    designAnswerIdRef.current = assistantId
    designReplyModeRef.current = mode
    setDesignChat((previous) => [
      ...previous,
      { id: nextId++, role: 'user', text: instruction },
      { id: assistantId, role: 'assistant', mode, text: '', streaming: true }
    ])
    const finish = (patch: Partial<DesignChatItem>): void => {
      setDesignChat((previous) =>
        previous.map((item) =>
          item.id === assistantId ? { ...item, ...patch, streaming: false } : item
        )
      )
    }
    try {
      const result = await window.smartide.designRevise({
        instruction,
        doc: designDraft,
        root: projectRoot,
        mode: designChatMode
      })
      if (result.ok && result.mode === 'answer') {
        finish({ text: result.answer ?? 'No answer returned.' })
      } else if (result.ok && result.doc) {
        const summary = result.summary ?? 'Updated the design document.'
        designDraftRef.current = result.doc
        setDesignDraft(result.doc)
        try {
          const saved = await window.smartide.designSave(result.doc, projectRoot)
          designDocRef.current = saved
          designDraftRef.current = saved.text
          setDesignDoc(saved)
          setDesignDraft(saved.text)
          setDesignStatus(`Saved ${timeLabel()}`)
          if (designTab === 'acceptance' || acceptanceOpen) void loadMatrix()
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
        finish({
          error: true,
          text: result.error ?? 'Could not update the document.'
        })
      }
    } catch (error) {
      finish({ error: true, text: cleanError(error) })
    } finally {
      designAnswerIdRef.current = null
      designReplyModeRef.current = null
      setDesignBusy(false)
    }
  }

  const attachSources = async (): Promise<void> => {
    if (sourcesBusy || designBusy || reviewRunning || !projectRoot) return
    setSourcesBusy(true)
    setSourcesNotice(null)
    try {
      const result = await window.smartide.designAttachSources(projectRoot)
      setSources(result.sources)
      clearReview()
      if (result.errors.length) setSourcesNotice(result.errors.join(' '))
    } catch (error) {
      setSourcesNotice(cleanError(error))
    } finally {
      setSourcesBusy(false)
    }
  }

  const removeSource = async (id: string): Promise<void> => {
    if (sourcesBusy || designBusy || reviewRunning || !projectRoot) return
    setSourcesBusy(true)
    setSourcesNotice(null)
    try {
      setSources(await window.smartide.designRemoveSource(id, projectRoot))
      clearReview()
    } catch (error) {
      setSourcesNotice(cleanError(error))
    } finally {
      setSourcesBusy(false)
    }
  }

  const clearSources = async (): Promise<void> => {
    if (sourcesBusy || designBusy || reviewRunning || !projectRoot) return
    setSourcesBusy(true)
    setSourcesNotice(null)
    try {
      setSources(await window.smartide.designClearSources(projectRoot))
      clearReview()
    } catch (error) {
      setSourcesNotice(cleanError(error))
    } finally {
      setSourcesBusy(false)
    }
  }

  const generateDesign = async (): Promise<void> => {
    const prompt = planPrompt.trim()
    if (
      (!prompt && sources.length === 0) ||
      designBusy ||
      reviewRunning ||
      designDoc === null ||
      !projectRoot
    )
      return
    setDesignBusy(true)
    setDesignStatus(null)
    setReview(null)
    setReviewBaseDoc(null)
    setReviewOpen(false)
    setReviewError(null)
    designDeltaRef.current = 0
    designProgressAtRef.current = 0
    setDesignProgress(0)
    const attachedLabel = sources.length
      ? `Attached: ${sources.map((source) => source.name).join(', ')}`
      : ''
    const assistantId = nextId++
    setDesignChat((previous) => [
      ...previous,
      {
        id: nextId++,
        role: 'user',
        text: prompt ? (attachedLabel ? `${prompt}\n\n${attachedLabel}` : prompt) : attachedLabel
      },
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
      const result = await window.smartide.designPlan(prompt, projectRoot)
      if (result.ok && result.doc) {
        const summary = result.summary ?? 'Generated the design document from the plan.'
        designDraftRef.current = result.doc
        setDesignDraft(result.doc)
        setDesignTab('design')
        try {
          const saved = await window.smartide.designSave(result.doc, projectRoot)
          designDocRef.current = saved
          designDraftRef.current = saved.text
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
        finish({
          error: true,
          text: result.error ?? 'Could not generate the design document.'
        })
      }
    } catch (error) {
      finish({ error: true, text: cleanError(error) })
    } finally {
      setDesignBusy(false)
    }
  }

  const runSecondOpinion = async (): Promise<void> => {
    if (!projectRoot || reviewRunning || designBusy || designDoc === null) return
    if (!designDraft.trim()) {
      setReviewError('Generate or write a design document first.')
      setReviewOpen(true)
      return
    }
    const submittedDoc = designDraft
    setReviewOpen(true)
    setReviewRunning(true)
    setReviewError(null)
    try {
      const result = await window.smartide.designSecondOpinion({
        doc: submittedDoc,
        prompt: planPrompt,
        root: projectRoot,
        webSearch: reviewWebSearch
      })
      if (result.ok && result.review) {
        setReview(result.review)
        setReviewBaseDoc(submittedDoc)
      } else if (result.canceled) {
        setReviewError('Stopped. No second opinion was produced.')
      } else {
        setReviewError(result.error ?? 'Could not get a second opinion.')
      }
    } catch (error) {
      setReviewError(cleanError(error))
    } finally {
      setReviewRunning(false)
    }
  }

  const showSecondOpinion = (): void => {
    if (review && !reviewRunning && !reviewStale) {
      setReviewOpen(true)
      return
    }
    void runSecondOpinion()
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

  return (
    <div ref={workspaceRef} className={`design-workspace ${variant === 'sheet' ? 'in-sheet' : 'embedded'}`}>
      {work && createPortal(<MayaWork context={work} canPlan={!!designDoc && !designDirty && !designWorking && !designSaving}
        onPlan={(goal, mode) => {
          setTaskPlan({ goal, mode })
          setStartGuided(true)
          setFinalOpen(true)
        }} />, document.body)}
      {guide && createPortal(
        <MayaTaskGuide key={`${guide.brief.path}:${guide.session ?? ''}`} brief={guide.brief}
          doc={designDoc ? designDraft : null} error={!designDoc ? designError : null}
          busy={designWorking || designSaving} dirty={designDirty}
          matrix={matrixBaseValid && !matrixError && !matrixLoading ? matrix : null}
          review={reviewStale ? 'stale' : review?.verdict}
          canAsk={!designAsk.trim()} onPlan={(scope, focus) => {
            setTaskPlan({ goal: [planPrompt.trim(), focus].filter(Boolean).join('\n\n'), mode: scope === 'Enterprise' ? 'enterprise' : 'business' })
            setStartGuided(true)
            setFinalOpen(true)
          }} onAction={(action, range, question) => {
            guide.openDock()
            if (action === 'build') { setFinalOpen(true); return }
            if (action === 'acceptance') {
              selectDesignTab('acceptance')
              setFocusRequirementId(nextAcceptanceRow(matrixBaseValid && !matrixError ? matrix : null)?.requirementId ?? null)
              return
            }
            selectDesignTab('design')
            if (action === 'ask' && question && !designAsk.trim()) {
              setDesignChatMode('ask')
              setDesignAsk(question)
            }
            window.requestAnimationFrame(() => {
              const field = workspaceRef.current?.querySelector<HTMLTextAreaElement>(
                action === 'ask' ? '.design-chat-input textarea' : '.design-doc')
              if (!field) return
              field.focus()
              if (!range || action !== 'design' || field.value !== designDraft.replace(/\r\n?/g, '\n')) return
              const lines = field.value.split('\n')
              const start = lines.slice(0, range.fromLine - 1).reduce((n, line) => n + line.length + 1, 0)
              field.setSelectionRange(start, start + lines.slice(range.fromLine - 1, range.toLine).join('\n').length)
            })
          }} />,
        guide.host
      )}
      <div className={variant === 'sheet' ? 'sheet-head' : 'design-embedded-head'}>
        {variant === 'sheet' && <h2>Design document</h2>}
        {projectRoot && (
          <span className="design-scope" title={projectRoot}>
            Project: {projectRoot.split(/[\\/]/).filter(Boolean).pop() ?? projectRoot}
          </span>
        )}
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
              designWorking ||
              designDoc === null ||
              (designTab !== 'design' && designTab !== 'acceptance')
            }
            title="Save the design document (Ctrl+S)"
          >
            {designSaving ? 'Saving…' : 'Save'}
          </button>
          <button
            className="ghost"
            onClick={discardDesign}
            disabled={
              !designDirty ||
              designSaving ||
              designWorking ||
              (designTab !== 'design' && designTab !== 'acceptance')
            }
            title="Discard unsaved edits and reload the saved document"
          >
            Discard
          </button>
          {!reviewOpen && (
            <WebSearchFlag
              webSearch={reviewWebSearch}
              disabled={designWorking || designTab !== 'design'}
              onChange={setReviewWebSearch}
            />
          )}
          <button
            className="ghost"
            onClick={showSecondOpinion}
            disabled={
              designTab !== 'design' || designDoc === null || designWorking || !designDraft.trim()
            }
            title="Ask an independent reviewer to check brief fidelity, scope, missing decisions and risks"
          >
            {reviewRunning ? 'Reviewing…' : 'Second opinion'}
          </button>
          {variant === 'sheet' && onClose && (
            <button className="ghost" onClick={onClose} aria-label="Close design document">
              Close
            </button>
          )}
        </div>
      </div>
      <div className="segmented design-tabs" role="group" aria-label="Design sheet mode">
        <button
          type="button"
          className={designTab === 'plan' ? 'seg on' : 'seg'}
          aria-pressed={designTab === 'plan'}
          onClick={() => selectDesignTab('plan')}
          disabled={designWorking}
        >
          Plan
        </button>
        <button
          type="button"
          className={designTab === 'design' ? 'seg on' : 'seg'}
          aria-pressed={designTab === 'design'}
          onClick={() => selectDesignTab('design')}
          disabled={designWorking}
        >
          Design
        </button>
        <button
          type="button"
          className={designTab === 'acceptance' ? 'seg on' : 'seg'}
          aria-pressed={designTab === 'acceptance'}
          onClick={() => selectDesignTab('acceptance')}
          disabled={designWorking}
        >
          Acceptance
        </button>
        <button type="button" className="seg" aria-haspopup="dialog" disabled={!projectRoot || designWorking} onClick={() => setFinalOpen(true)}>
          Final plan
        </button>
      </div>
      {finalOpen && projectRoot && createPortal(
        <FinalPlan root={projectRoot} prompt={taskPlan?.goal ?? planPrompt} teamMode={taskPlan?.mode}
          dirty={designDirty} startGuided={startGuided}
          onClose={() => { setFinalOpen(false); setStartGuided(false); setTaskPlan(null) }} />,
        document.body
      )}
      {!projectRoot ? (
        <p className="hint design-scope-empty">
          Open a project folder to use the design workspace for that project.
        </p>
      ) : designTab === 'plan' ? (
        <div className="design-plan">
          <label className="field">
            <span>What would you like to build?</span>
            <textarea
              className="design-plan-input"
              value={planPrompt}
              onChange={(event) => {
                setPlanPrompt(event.target.value)
                clearReview()
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault()
                  void generateDesign()
                }
              }}
              rows={5}
              spellCheck={false}
              placeholder="For example: I run a clinic. Patients should be able to book visits without calling us."
              aria-label="Plan prompt"
              disabled={designWorking}
            />
          </label>
          <button type="button" className="primary" aria-haspopup="dialog" disabled={designWorking || designSaving || designDirty}
            onClick={() => { setStartGuided(true); setFinalOpen(true) }}>Build with Maya</button>
          <p className="hint">{designDirty ? 'Save your design to get started.' : 'Maya uses your idea and saved design to choose a team. You review the plan before work starts.'}</p>
          <div className="design-sources">
            <div className="design-sources-head">
              <span>Source documents — BRD, emails, meeting notes, transcripts</span>
              <div className="design-sources-actions">
                {sources.length > 0 && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void clearSources()}
                    disabled={designWorking || sourcesBusy}
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void attachSources()}
                  disabled={designWorking || sourcesBusy}
                  title="Attach BRD, emails, notes, transcripts, PDFs, Word files or images (scanned pages are read on CPU with OCRia-nano-1.5)"
                >
                  {sourcesBusy ? 'Reading…' : 'Upload documents'}
                </button>
              </div>
            </div>
            {sources.length > 0 && (
              <ul className="design-source-list">
                {sources.map((source) => (
                  <li key={source.id} className="design-source">
                    <span className="design-source-name" title={source.name}>
                      {source.name}
                    </span>
                    <span className="design-source-meta">
                      {source.chars.toLocaleString()} chars
                      {source.truncated ? ' · truncated' : ''}
                      {source.ocr ? ' · OCR' : ''}
                    </span>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => void removeSource(source.id)}
                      disabled={designWorking || sourcesBusy}
                      aria-label={`Remove ${source.name}`}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {sourcesNotice && <p className="hint design-sources-note">{sourcesNotice}</p>}
          </div>
          <p className="hint">
            Optional: upload a BRD, emails, meeting notes or transcripts (PDF, Word, Markdown, TXT,
            EML, VTT, SRT; images and scanned PDFs are OCR'd on CPU with OCRia-nano-1.5). Fills the
            design template with a concrete working slice, mocks, run steps and only the
            architecture needed for this brief. Template-only enterprise additions (cloud hosting,
            Key Vault, WAF, SonarQube, load testing) are labelled as assumptions or optional
            hardening unless the brief requires production readiness. You can edit the result
            afterwards.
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
            {designBusy || activityBusy ? (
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
                disabled={(!planPrompt.trim() && sources.length === 0) || designDoc === null}
                title="Generate the design document from this prompt and uploaded documents (Ctrl+Enter)"
              >
                Generate design
              </button>
            )}
          </div>
        </div>
      ) : designTab === 'acceptance' ? (
        <div className="acceptance-panel">
          <div className="acceptance-head">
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
                onClick={openAcceptancePopup}
                disabled={designDoc === null || designWorking}
                title="Open the acceptance matrix in a large popup with editable requirement text and a chat assistant"
              >
                Open editor
              </button>
              <button
                className="ghost"
                onClick={() => void loadMatrix()}
                disabled={matrixLoading || matrixExporting || designDirty}
                title={
                  designDirty
                    ? 'Save or discard design changes first, then refresh.'
                    : 'Reload the acceptance matrix from the saved design, plans and runs'
                }
              >
                {matrixLoading ? 'Refreshing…' : 'Refresh'}
              </button>
              <button
                className="primary"
                onClick={() => void exportMatrixPdf()}
                disabled={!matrix || matrixExporting || matrixLoading || designDirty}
                title={
                  designDirty
                    ? 'Save or discard design changes first, then export.'
                    : 'Export the acceptance matrix as a PDF'
                }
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
              No numbered requirements found yet. Add FR-1 / NFR-1 items, security guardrails and
              evaluation points to the design document, save it, then generate a plan that declares
              which requirement IDs each step satisfies.
            </p>
          ) : matrix ? (
            <AcceptanceRows matrix={matrix} focusId={matrixLoading || matrixError ? null : focusRequirementId}
              onFocusHandled={() => setFocusRequirementId(null)} />
          ) : null}
        </div>
      ) : (
        <>
          <div className="design-editor-bar">
            <span className="hint">
              Need more room? Open a large editor with key requirements and required behaviors
              beside it.
            </span>
            <button
              type="button"
              className="ghost"
              onClick={() => setEditorOpen(true)}
              disabled={designDoc === null || designWorking}
              title="Open the design document in a large editor window"
            >
              Open editor
            </button>
          </div>
          <DesignAskPanels
            coverage={askCoverage}
            loading={askCoverageLoading}
            error={askCoverageError}
          />
          {designDoc ? (
            <textarea
              className="design-doc design-editor"
              value={designDraft}
              onChange={(event) => updateDesignDraft(event.target.value)}
              onKeyDown={onDesignEditorKey}
              readOnly={designWorking}
              spellCheck={false}
              placeholder="The design document is empty."
              aria-label="Design document"
            />
          ) : (
            <p className="hint">{designError ?? 'Loading…'}</p>
          )}
          <DesignChatSection
            chat={designChat}
            progress={designProgress}
            ask={designAsk}
            onAskChange={setDesignAsk}
            mode={designChatMode}
            onModeChange={setDesignChatMode}
            effectiveMode={effectiveChatMode}
            busy={designBusy}
            activityBusy={activityBusy}
            working={designWorking}
            hasDoc={designDoc !== null}
            onKeyDown={onDesignAskKey}
            onSubmit={() => void reviseDesign()}
            onCancel={() => void window.smartide.designReviseCancel()}
          />
        </>
      )}
      {editorOpen && designDoc
        ? createPortal(
            <div
              className="design-editor-scrim"
              onMouseDown={() => {
                setEditorOpen(false)
                setReviewOpen(false)
              }}
            >
              <section
                className="design-editor-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Edit design document"
                onMouseDown={(event) => event.stopPropagation()}
              >
                <header className="design-editor-dialog-head">
                  <div className="design-editor-dialog-title">
                    <h2>Edit design document</h2>
                    {projectRoot && (
                      <span className="design-scope" title={projectRoot}>
                        Project: {projectRoot.split(/[\\/]/).filter(Boolean).pop() ?? projectRoot}
                      </span>
                    )}
                  </div>
                  <div className="design-actions">
                    {(designDirty || designStatus) && (
                      <span className={`design-state ${designDirty ? 'dirty' : ''}`}>
                        {designDirty ? 'Unsaved changes' : designStatus}
                      </span>
                    )}
                    <button
                      type="button"
                      className={designDirty ? 'primary' : 'ghost'}
                      onClick={() => void saveDesign()}
                      disabled={!designDirty || designSaving || designWorking}
                      title="Save the design document (Ctrl+S)"
                    >
                      {designSaving ? 'Saving…' : 'Save'}
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={discardDesign}
                      disabled={!designDirty || designSaving || designWorking}
                      title="Discard unsaved edits and reload the saved document"
                    >
                      Discard
                    </button>
                    {!reviewOpen && (
                      <WebSearchFlag
                        webSearch={reviewWebSearch}
                        disabled={designWorking}
                        onChange={setReviewWebSearch}
                      />
                    )}
                    <button
                      type="button"
                      className="ghost"
                      onClick={showSecondOpinion}
                      disabled={designDoc === null || designWorking || !designDraft.trim()}
                      title="Ask an independent reviewer to check brief fidelity, scope, missing decisions and risks"
                    >
                      {reviewRunning ? 'Reviewing…' : 'Second opinion'}
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => {
                        setEditorOpen(false)
                        setReviewOpen(false)
                      }}
                      aria-label="Close editor"
                    >
                      Close
                    </button>
                  </div>
                </header>
                <div className="design-editor-dialog-body">
                  <aside className="design-editor-side" aria-label="Task coverage">
                    <DesignAskPanels
                      coverage={askCoverage}
                      loading={askCoverageLoading}
                      error={askCoverageError}
                      allowHide={false}
                    />
                  </aside>
                  <div className="design-editor-main">
                    <textarea
                      className="design-doc design-editor design-editor-large"
                      value={designDraft}
                      onChange={(event) => updateDesignDraft(event.target.value)}
                      onKeyDown={onDesignEditorKey}
                      readOnly={designWorking}
                      spellCheck={false}
                      placeholder="The design document is empty."
                      aria-label="Design document editor"
                      autoFocus
                    />
                    <div className="design-editor-dialog-foot">
                      <span className="hint">
                        Changes stay in your draft until saved. Ctrl+S saves; Esc closes.
                      </span>
                      <span className="hint">
                        {designDraft.length.toLocaleString()} characters
                      </span>
                    </div>
                    <DesignChatSection
                      chat={designChat}
                      progress={designProgress}
                      ask={designAsk}
                      onAskChange={setDesignAsk}
                      mode={designChatMode}
                      onModeChange={setDesignChatMode}
                      effectiveMode={effectiveChatMode}
                      busy={designBusy}
                      activityBusy={activityBusy}
                      working={designWorking}
                      hasDoc={designDoc !== null}
                      onKeyDown={onDesignAskKey}
                      onSubmit={() => void reviseDesign()}
                      onCancel={() => void window.smartide.designReviseCancel()}
                      large
                    />
                  </div>
                </div>
              </section>
            </div>,
            document.body
          )
        : null}
      {acceptanceOpen && designDoc
        ? createPortal(
            <div
              className="design-editor-scrim"
              onMouseDown={() => setAcceptanceOpen(false)}
            >
              <section
                className="design-editor-dialog acceptance-editor-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Acceptance criteria editor"
                onMouseDown={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                    event.preventDefault()
                    void saveDesign()
                  }
                }}
              >
                <header className="design-editor-dialog-head">
                  <div className="design-editor-dialog-title">
                    <h2>Acceptance criteria</h2>
                    {projectRoot && (
                      <span className="design-scope" title={projectRoot}>
                        Project: {projectRoot.split(/[\\/]/).filter(Boolean).pop() ?? projectRoot}
                      </span>
                    )}
                  </div>
                  <div className="design-actions">
                    {(designDirty || designStatus) && (
                      <span className={`design-state ${designDirty ? 'dirty' : ''}`}>
                        {designDirty ? 'Unsaved changes' : designStatus}
                      </span>
                    )}
                    <button
                      type="button"
                      className={designDirty ? 'primary' : 'ghost'}
                      onClick={() => void saveDesign()}
                      disabled={!designDirty || designSaving || designWorking}
                      title="Save the design document (Ctrl+S)"
                    >
                      {designSaving ? 'Saving…' : 'Save'}
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={discardDesign}
                      disabled={!designDirty || designSaving || designWorking}
                      title="Discard unsaved edits and reload the saved document"
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => void loadMatrix()}
                      disabled={matrixLoading || matrixExporting || designDirty}
                      title={
                        designDirty
                          ? 'Save or discard design changes first, then refresh.'
                          : 'Reload the acceptance matrix from the saved design, plans and runs'
                      }
                    >
                      {matrixLoading ? 'Refreshing…' : 'Refresh'}
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => void exportMatrixPdf()}
                      disabled={!matrix || matrixExporting || matrixLoading || designDirty}
                      title={
                        designDirty
                          ? 'Save or discard design changes first, then export.'
                          : 'Export the acceptance matrix as a PDF'
                      }
                    >
                      {matrixExporting ? 'Exporting…' : 'Export PDF'}
                    </button>
                    <button type="button" className="primary" aria-haspopup="dialog" disabled={designWorking || designSaving} onClick={() => setFinalOpen(true)}>
                      Final plan
                    </button>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => setAcceptanceOpen(false)}
                      aria-label="Close acceptance editor"
                    >
                      Close
                    </button>
                  </div>
                </header>
                <div className="design-editor-dialog-body">
                  <aside className="design-editor-side" aria-label="Task coverage">
                    <DesignAskPanels
                      coverage={askCoverage}
                      loading={askCoverageLoading}
                      error={askCoverageError}
                      allowHide={false}
                      onPickAskItem={addCriterionFromAsk}
                      pickDisabled={!matrix || criterionEditDisabled}
                    />
                  </aside>
                  <div className="design-editor-main acceptance-editor-main">
                    {matrixError && <p className="acceptance-error">{matrixError}</p>}
                    {matrixNotice && <p className="hint">{matrixNotice}</p>}
                    {matrix ? (
                      <div className="acceptance-add" aria-label="Add acceptance criterion">
                        <div className="acceptance-add-row">
                          <select
                            value={newCriterionKind}
                            onChange={(event) =>
                              setNewCriterionKind(event.target.value as RequirementKind)
                            }
                            aria-label="New criterion category"
                            disabled={criterionEditDisabled}
                          >
                            {NEW_CRITERION_KINDS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          <label
                            className="acceptance-add-deepen"
                            title="Expand short notes into a measurable criterion with functional, non-functional and business impact-if-omitted context"
                          >
                            <input
                              type="checkbox"
                              checked={newCriterionDeepen}
                              onChange={(event) => setNewCriterionDeepen(event.target.checked)}
                              disabled={criterionEditDisabled}
                            />
                            <span>Add impact guidance</span>
                          </label>
                          <button
                            type="button"
                            className="primary"
                            onClick={addManualCriterion}
                            disabled={!newCriterionText.trim() || criterionEditDisabled}
                          >
                            Add criterion
                          </button>
                        </div>
                        <textarea
                          value={newCriterionText}
                          onChange={(event) => setNewCriterionText(event.target.value)}
                          rows={2}
                          spellCheck={false}
                          placeholder={newCriterionPlaceholder}
                          aria-label="New acceptance criterion"
                          disabled={criterionEditDisabled}
                        />
                        <p className="acceptance-add-hint">
                          {criterionEditDisabled
                            ? 'Save or discard the unsaved design changes before adding criteria.'
                            : 'Write your own criterion, or click an uncovered ask on the left. With impact guidance on, short notes expand into functional, non-functional and business impact-if-omitted criteria.'}
                        </p>
                      </div>
                    ) : null}
                    {matrixLoading && !matrix ? (
                      <p className="hint">Building acceptance matrix…</p>
                    ) : matrix && matrix.requirements.length === 0 ? (
                      <p className="hint">
                        No criteria yet. Add your own above or click an ask on the left; Save writes
                        them into the design document so plans can reference their IDs.
                      </p>
                    ) : matrix ? (
                      <AcceptanceRows
                        matrix={matrix}
                        editable
                        editDisabled={criterionEditDisabled}
                        onChangeText={editAcceptanceText}
                        onDeleteRow={deleteAcceptanceRow}
                        focusId={focusRequirementId}
                        onFocusHandled={() => setFocusRequirementId(null)}
                        large
                      />
                    ) : null}
                    <div className="design-editor-dialog-foot">
                      <span className="hint">
                        {!matrixBaseValid
                          ? 'Save or discard the unsaved design changes before editing requirement text.'
                          : designDirty
                            ? 'Changes stay in your draft until saved. Ctrl+S saves; Esc closes.'
                            : 'Edit text in place, add criteria, or delete them; Save updates the design document.'}
                      </span>
                      <span className="hint">{matrix?.summary ?? ''}</span>
                    </div>
                    <DesignChatSection
                      chat={designChat}
                      progress={designProgress}
                      ask={designAsk}
                      onAskChange={setDesignAsk}
                      mode={designChatMode}
                      onModeChange={setDesignChatMode}
                      effectiveMode={effectiveChatMode}
                      busy={designBusy}
                      activityBusy={activityBusy}
                      working={designWorking}
                      hasDoc={designDoc !== null}
                      onKeyDown={onDesignAskKey}
                      onSubmit={() => void reviseDesign()}
                      onCancel={() => void window.smartide.designReviseCancel()}
                      large
                    />
                  </div>
                </div>
              </section>
            </div>,
            document.body
          )
        : null}
      {(review !== null || reviewRunning || reviewError !== null) &&
      createPortal(
        <DesignReviewPanel
          review={review}
          visible={reviewOpen}
          stale={reviewStale}
          running={reviewRunning}
          error={reviewError}
          webSearch={reviewWebSearch}
          onWebSearchChange={setReviewWebSearch}
          onRun={() => void runSecondOpinion()}
          onStop={() => void window.smartide.designReviseCancel()}
          onClose={() => setReviewOpen(false)}
          onCopyToDesign={appendDesignSnippet}
          onRemoveFromDesign={removeDesignSnippet}
        />,
        document.body
      )}
    </div>
  )
}
