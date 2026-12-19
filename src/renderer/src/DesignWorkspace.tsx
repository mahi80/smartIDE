import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import type {
  AcceptanceEvidence,
  AcceptanceMatrix,
  AcceptanceStatus,
  AcceptanceWalkthrough,
  DesignDoc,
  DesignSourceInfo,
  EvalProgress,
  EvalReport
} from '../../shared/types'
import { EvalPanel } from './EvalPanel'
import { readPlanPrompt, writePlanPrompt } from './designScope'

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
  walked: 'walkthrough',
  implemented: 'implemented',
  in_progress: 'in progress',
  pending: 'pending',
  failed: 'failed',
  uncovered: 'uncovered'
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
    .map((walkthrough) => `${walkthrough.id}:${walkthrough.frames.map((frame) => frame.artifact).join(',')}`)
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
                previous[frame.artifact] === data ? previous : { ...previous, [frame.artifact]: data }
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

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function timeLabel(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function DesignWorkspace({
  variant = 'sheet',
  onClose,
  projectRoot
}: {
  variant?: 'sheet' | 'embedded'
  onClose?: () => void
  projectRoot: string | null
}): ReactElement {
  const [designDoc, setDesignDoc] = useState<DesignDoc | null>(null)
  const [designDraft, setDesignDraft] = useState('')
  const [designError, setDesignError] = useState<string | null>(null)
  const [designSaving, setDesignSaving] = useState(false)
  const [designStatus, setDesignStatus] = useState<string | null>(null)
  const [designChat, setDesignChat] = useState<DesignChatItem[]>([])
  const [designAsk, setDesignAsk] = useState('')
  const [designBusy, setDesignBusy] = useState(false)
  const [designTab, setDesignTab] = useState<'design' | 'plan' | 'acceptance' | 'eval'>('plan')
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
  const [planPrompt, setPlanPrompt] = useState(() => readPlanPrompt(projectRoot))
  const [sources, setSources] = useState<DesignSourceInfo[]>([])
  const [sourcesBusy, setSourcesBusy] = useState(false)
  const [sourcesNotice, setSourcesNotice] = useState<string | null>(null)
  const [designProgress, setDesignProgress] = useState(0)
  const designDeltaRef = useRef(0)
  const designProgressAtRef = useRef(0)
  const designChatRef = useRef<HTMLDivElement>(null)
  const designDocRef = useRef<DesignDoc | null>(null)
  const designDraftRef = useRef('')
  const designBusyRef = useRef(false)
  const designDirty = designDoc !== null && designDraft !== designDoc.text
  designDocRef.current = designDoc
  designDraftRef.current = designDraft
  designBusyRef.current = designBusy

  useEffect(() => {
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
    const log = designChatRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [designChat, designProgress])

  useEffect(() => {
    if (!projectRoot) return
    writePlanPrompt(planPrompt, projectRoot)
    window.dispatchEvent(new Event('smartide:plan-prompt-changed'))
  }, [planPrompt, projectRoot])

  useEffect(() => {
    const adopt = (): void => setPlanPrompt(projectRoot ? readPlanPrompt(projectRoot) : '')
    window.addEventListener('smartide:plan-prompt', adopt)
    return () => window.removeEventListener('smartide:plan-prompt', adopt)
  }, [projectRoot])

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
      if (now - designProgressAtRef.current >= 150) {
        designProgressAtRef.current = now
        setDesignProgress(designDeltaRef.current)
      }
    })
    const offEval = window.smartide.eval.onInterviewProgress((progress: EvalProgress) => {
      setEvalProgress(progress)
    })
    return () => {
      offDelta()
      offEval()
    }
  }, [])

  const loadMatrix = async (): Promise<void> => {
    if (!projectRoot) return
    setMatrixLoading(true)
    setMatrixError(null)
    try {
      setMatrix(await window.smartide.acceptance.matrix(projectRoot))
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
    if (evalRunning || !projectRoot) return
    setEvalRunning(true)
    setEvalError(null)
    setEvalNotice(null)
    setEvalProgress(null)
    try {
      const report = await window.smartide.eval.runInterview(undefined, projectRoot)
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
    if (designSaving || designDoc === null || designBusy || !projectRoot) return
    setDesignSaving(true)
    setDesignStatus(null)
    try {
      const saved = await window.smartide.designSave(designDraft, projectRoot)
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
    if (!instruction || designBusy || designDoc === null || !projectRoot) return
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
          const saved = await window.smartide.designSave(result.doc, projectRoot)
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

  const attachSources = async (): Promise<void> => {
    if (sourcesBusy || designBusy || !projectRoot) return
    setSourcesBusy(true)
    setSourcesNotice(null)
    try {
      const result = await window.smartide.designAttachSources(projectRoot)
      setSources(result.sources)
      if (result.errors.length) setSourcesNotice(result.errors.join(' '))
    } catch (error) {
      setSourcesNotice(cleanError(error))
    } finally {
      setSourcesBusy(false)
    }
  }

  const removeSource = async (id: string): Promise<void> => {
    if (sourcesBusy || designBusy || !projectRoot) return
    setSourcesBusy(true)
    setSourcesNotice(null)
    try {
      setSources(await window.smartide.designRemoveSource(id, projectRoot))
    } catch (error) {
      setSourcesNotice(cleanError(error))
    } finally {
      setSourcesBusy(false)
    }
  }

  const clearSources = async (): Promise<void> => {
    if (sourcesBusy || designBusy || !projectRoot) return
    setSourcesBusy(true)
    setSourcesNotice(null)
    try {
      setSources(await window.smartide.designClearSources(projectRoot))
    } catch (error) {
      setSourcesNotice(cleanError(error))
    } finally {
      setSourcesBusy(false)
    }
  }

  const generateDesign = async (): Promise<void> => {
    const prompt = planPrompt.trim()
    if ((!prompt && sources.length === 0) || designBusy || designDoc === null || !projectRoot) return
    setDesignBusy(true)
    setDesignStatus(null)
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
        setDesignDraft(result.doc)
        setDesignTab('design')
        try {
          const saved = await window.smartide.designSave(result.doc, projectRoot)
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

  return (
    <div className={`design-workspace ${variant === 'sheet' ? 'in-sheet' : 'embedded'}`}>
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
          disabled={designBusy}
        >
          Plan
        </button>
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
      {!projectRoot ? (
        <p className="hint design-scope-empty">Open a project folder to use the design workspace for that project.</p>
      ) : designTab === 'plan' ? (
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
          <div className="design-sources">
            <div className="design-sources-head">
              <span>Source documents — BRD, emails, meeting notes, transcripts</span>
              <div className="design-sources-actions">
                {sources.length > 0 && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => void clearSources()}
                    disabled={designBusy || sourcesBusy}
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void attachSources()}
                  disabled={designBusy || sourcesBusy}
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
                      disabled={designBusy || sourcesBusy}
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
            full design template — RAG, LangGraph router, security guardrails, MCP server policy,
            agent tool-call authorization via Key Vault, DeepEval and custom evaluation,
            observability, cloud hosting (Azure Container Apps by default), CI/CD, performance
            testing, SonarQube, coverage, ruff/pylint, requirements, decisions and milestones.
            Default architecture checks are filled for every cloud. You can edit the result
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
                  ) : row.walkthroughs?.length ? null : (
                    <div className="hint">No plan step declares this requirement yet.</div>
                  )}
                  {row.walkthroughs?.length ? (
                    <AcceptanceWalkthroughs walkthroughs={row.walkthroughs} />
                  ) : null}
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
  )
}
