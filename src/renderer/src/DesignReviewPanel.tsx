import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactElement
} from 'react'
import type {
  DesignReview,
  DesignReviewCategory,
  DesignReviewCheckStatus,
  DesignReviewSeverity,
  DesignReviewVerdict
} from '../../shared/types'

const VERDICT_TEXT: Record<DesignReviewVerdict, string> = {
  sound: 'Sound',
  needs_changes: 'Needs changes',
  major_gaps: 'Major gaps'
}

const STATUS_TEXT: Record<DesignReviewCheckStatus, string> = {
  pass: 'Pass',
  concern: 'Concern',
  fail: 'Gap'
}

const STATUS_CLASS: Record<DesignReviewCheckStatus, string> = {
  pass: 'grounded',
  concern: 'partial',
  fail: 'weak'
}

const SEVERITY_TEXT: Record<DesignReviewSeverity, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low'
}

const SEVERITY_CLASS: Record<DesignReviewSeverity, string> = {
  high: 'weak',
  medium: 'partial',
  low: ''
}

const CATEGORY_TEXT: Record<DesignReviewCategory, string> = {
  'brief-fidelity': 'Brief fidelity',
  'required-behaviors': 'Required behaviors',
  'over-scope': 'Scope discipline',
  'missing-decisions': 'Missing decisions',
  contradictions: 'Contradictions',
  'risks-unvalidated': 'Risks and numbers'
}

const WINDOW_MARGIN = 12
const WINDOW_VIEWPORT_GUTTER = 96
const WINDOW_DEFAULT_WIDTH = 1240
const WINDOW_DEFAULT_HEIGHT = 860

interface Position {
  x: number
  y: number
}

function clampWindowPosition(position: Position, width: number, height: number): Position {
  const viewportWidth = Math.max(320, window.innerWidth)
  const viewportHeight = Math.max(240, window.innerHeight)
  const visibleWidth = Math.min(
    width || WINDOW_DEFAULT_WIDTH,
    Math.max(280, viewportWidth - WINDOW_VIEWPORT_GUTTER)
  )
  const visibleHeight = Math.min(
    height || WINDOW_DEFAULT_HEIGHT,
    Math.max(220, viewportHeight - WINDOW_VIEWPORT_GUTTER)
  )
  const maxX = Math.max(WINDOW_MARGIN, viewportWidth - visibleWidth - WINDOW_MARGIN)
  const maxY = Math.max(WINDOW_MARGIN, viewportHeight - visibleHeight - WINDOW_MARGIN)
  return {
    x: Math.min(Math.max(WINDOW_MARGIN, position.x), maxX),
    y: Math.min(Math.max(WINDOW_MARGIN, position.y), maxY)
  }
}

function initialWindowPosition(): Position {
  const viewportWidth = Math.max(320, window.innerWidth)
  const viewportHeight = Math.max(240, window.innerHeight)
  const width = Math.min(
    WINDOW_DEFAULT_WIDTH,
    Math.max(280, viewportWidth - WINDOW_VIEWPORT_GUTTER)
  )
  const height = Math.min(
    WINDOW_DEFAULT_HEIGHT,
    Math.max(220, viewportHeight - WINDOW_VIEWPORT_GUTTER)
  )
  return clampWindowPosition(
    {
      x: Math.round((viewportWidth - width) / 2),
      y: Math.round((viewportHeight - height) / 2)
    },
    width,
    height
  )
}

interface Props {
  review: DesignReview | null
  visible: boolean
  stale: boolean
  running: boolean
  error: string | null
  webSearch: boolean
  onWebSearchChange: (enabled: boolean) => void
  onRun: () => void
  onStop: () => void
  onClose: () => void
  onCopyToDesign: (text: string) => string
  onRemoveFromDesign: (inserted: string) => void
}

function ApplyCheckbox({
  checked,
  disabled,
  onChange
}: {
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}): ReactElement {
  return (
    <label
      className={`design-review-apply${disabled ? ' disabled' : ''}`}
      title="Copy this text into the design document draft"
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>Copy to design document</span>
    </label>
  )
}

function ReviewTextArea({
  label,
  value,
  onChange,
  rows = 2,
  disabled,
  className,
  placeholder
}: {
  label: string
  value: string
  onChange: (value: string) => void
  rows?: number
  disabled: boolean
  className?: string
  placeholder?: string
}): ReactElement {
  return (
    <textarea
      className={`design-review-edit${className ? ` ${className}` : ''}`}
      aria-label={label}
      value={value}
      rows={rows}
      disabled={disabled}
      spellCheck={false}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
    />
  )
}

export function DesignReviewPanel({
  review,
  visible,
  stale,
  running,
  error,
  webSearch,
  onWebSearchChange,
  onRun,
  onStop,
  onClose,
  onCopyToDesign,
  onRemoveFromDesign
}: Props): ReactElement {
  const [draft, setDraft] = useState<DesignReview | null>(review)
  const [applied, setApplied] = useState<Record<string, string>>({})
  const [position, setPosition] = useState<Position>(initialWindowPosition)
  const [dragging, setDragging] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ pointerId: number; offsetX: number; offsetY: number } | null>(null)

  useEffect(() => {
    setDraft(review)
    setApplied({})
  }, [review])

  useEffect(() => {
    if (expanded) return
    const clamp = (): void => {
      const panel = panelRef.current
      setPosition((previous) =>
        clampWindowPosition(
          previous,
          panel?.offsetWidth ?? WINDOW_DEFAULT_WIDTH,
          panel?.offsetHeight ?? WINDOW_DEFAULT_HEIGHT
        )
      )
    }
    clamp()
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [visible, expanded])

  const current = draft ?? review
  const passed = current ? current.checks.filter((check) => check.status === 'pass').length : 0
  const high = current
    ? current.findings.filter((finding) => finding.severity === 'high').length
    : 0
  const webSources = current?.webSources ?? []
  const webQueries = current?.webQueries ?? []
  const created = current ? new Date(current.createdAt) : null
  const createdLabel =
    created && !Number.isNaN(created.getTime()) ? created.toLocaleString() : ''

  const updateReview = (updater: (previous: DesignReview) => DesignReview): void => {
    setDraft((previous) => {
      const base = previous ?? review
      return base ? updater(base) : previous
    })
  }

  const updateCheck = (
    id: DesignReviewCategory,
    changes: Partial<DesignReview['checks'][number]>
  ): void => {
    updateReview((previous) => ({
      ...previous,
      checks: previous.checks.map((check) =>
        check.id === id ? { ...check, ...changes } : check
      )
    }))
  }

  const updateFinding = (
    index: number,
    changes: Partial<DesignReview['findings'][number]>
  ): void => {
    updateReview((previous) => ({
      ...previous,
      findings: previous.findings.map((finding, findingIndex) =>
        findingIndex === index ? { ...finding, ...changes } : finding
      )
    }))
  }

  const updateStrength = (index: number, value: string): void => {
    updateReview((previous) => ({
      ...previous,
      strengths: previous.strengths.map((strength, strengthIndex) =>
        strengthIndex === index ? value : strength
      )
    }))
  }

  const toggleApplied = (key: string, checked: boolean, text: string): void => {
    if (checked) {
      const snippet = text.trim()
      if (!snippet) return
      const inserted = onCopyToDesign(snippet)
      if (!inserted) return
      setApplied((previous) => ({ ...previous, [key]: inserted }))
      return
    }
    const inserted = applied[key]
    if (inserted) onRemoveFromDesign(inserted)
    setApplied((previous) => {
      const next = { ...previous }
      delete next[key]
      return next
    })
  }

  const onDragPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || expanded) return
    if (event.target instanceof Element && event.target.closest('button')) return
    const rect = panelRef.current?.getBoundingClientRect()
    if (!rect) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top
    }
    setDragging(true)
  }

  const onDragPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const panel = panelRef.current
    setPosition(
      clampWindowPosition(
        { x: event.clientX - drag.offsetX, y: event.clientY - drag.offsetY },
        panel?.offsetWidth ?? WINDOW_DEFAULT_WIDTH,
        panel?.offsetHeight ?? WINDOW_DEFAULT_HEIGHT
      )
    )
  }

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    dragRef.current = null
    setDragging(false)
  }

  const style: CSSProperties = {
    ...(expanded ? {} : { left: position.x, top: position.y }),
    display: visible ? undefined : 'none'
  }

  return (
    <section
      ref={panelRef}
      className={`eval-panel design-review-panel floating${dragging ? ' dragging' : ''}${
        expanded ? ' expanded' : ''
      }`}
      aria-label="Second opinion window"
      style={style}
    >
      <div
        className="design-review-dragbar"
        title={expanded ? 'Full-screen review window' : 'Drag to move this window'}
        onPointerDown={onDragPointerDown}
        onPointerMove={onDragPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        <span className="design-review-drag-grip" aria-hidden="true">
          ⋮⋮
        </span>
        <strong>Second opinion</strong>
        <button
          type="button"
          className="ghost design-review-expand"
          onClick={() => setExpanded((previous) => !previous)}
          title={expanded ? 'Restore the floating review window' : 'Fill the screen with this review'}
        >
          {expanded ? 'Restore' : 'Expand'}
        </button>
        <span className="hint design-review-drag-hint">
          {expanded ? 'Full screen' : 'Drag to move'}
        </span>
      </div>
      <div className="design-review-body">
        <div className="eval-head">
          <div className="eval-summary">
            <span className="hint">
              An independent senior SME and strategy-consultant lens reviews the design against the
              brief, attached sources, data formats, scope, missing decisions, industry practice
              and unvalidated claims. It uses your configured secondary provider first when one is
              set. Drag this window by the bar above or click Expand for full screen; edit any
              review text below, and tick Copy to design document to add a suggestion to your
              draft.
            </span>
          </div>
          <div className="eval-actions">
            {running ? (
              <button className="stop" onClick={onStop}>
                Stop
              </button>
            ) : (
              <button
                className="primary"
                onClick={onRun}
                title="Run another independent review pass"
              >
                {current ? 'Run again' : 'Run review'}
              </button>
            )}
            <button className="ghost" onClick={onClose} disabled={running}>
              Back to design
            </button>
          </div>
        </div>
        <div className="design-review-options">
          <label
            className={`design-review-web-check${running ? ' disabled' : ''}`}
            title="Let the reviewer plan targeted web searches for current standards, regulations and industry practice, then cite what it used"
          >
            <input
              type="checkbox"
              checked={webSearch}
              disabled={running}
              onChange={(event) => onWebSearchChange(event.target.checked)}
            />
            <span>Web search</span>
          </label>
          <span className="hint">
            {webSearch
              ? 'On by default — searches current public sources and cites them as [S1], [S2], …'
              : 'Off — the reviewer uses its existing knowledge only.'}
          </span>
        </div>
        {running && (
          <p className="hint eval-progress">
            {webSearch
              ? 'Reviewer is planning targeted web searches, reading the brief, sources and design document…'
              : 'Reviewer is reading the brief, sources and design document…'}
          </p>
        )}
        {stale && current && !running && (
          <p className="hint design-review-stale">
            The design document changed after this review. Run again to refresh the review;
            suggestions below can still be copied.
          </p>
        )}
        {error && <p className="acceptance-error eval-error">{error}</p>}
        {current && (
          <>
            <div className="design-review-meta">
              <span
                className={`eval-label ${
                  current.verdict === 'sound'
                    ? 'grounded'
                    : current.verdict === 'needs_changes'
                      ? 'partial'
                      : 'weak'
                }`}
              >
                {VERDICT_TEXT[current.verdict]}
              </span>
              <span>
                Reviewer: {current.reviewer}
                {createdLabel ? ` · ${createdLabel}` : ''}
              </span>
            </div>
            <ReviewTextArea
              label="Review summary"
              value={current.summary}
              rows={2}
              disabled={running}
              className="design-review-summary"
              onChange={(value) =>
                updateReview((previous) => ({ ...previous, summary: value }))
              }
            />
            <p className="hint design-review-copy-hint">
              Edit any review text in place. Tick Copy to design document to append an example or
              fix to your draft; untick it to remove that snippet again. Changes stay in the draft
              until you Save.
            </p>
            <div className="design-review-lens">
              <span>Industry / SME lens</span>
              <ReviewTextArea
                label="Industry / SME lens"
                value={current.expertLens}
                rows={3}
                disabled={running}
                placeholder="No SME lens returned. Add notes here or run the review again."
                onChange={(value) =>
                  updateReview((previous) => ({ ...previous, expertLens: value }))
                }
              />
            </div>
            {(webQueries.length > 0 || webSources.length > 0) && (
              <div className="design-review-web">
                <strong className="design-review-heading">
                  Online sources {webSources.length > 0 ? `(${webSources.length})` : ''}
                </strong>
                {webQueries.length > 0 && (
                  <p className="hint design-review-web-queries">
                    Searched for: {webQueries.join(' · ')}
                  </p>
                )}
                {webSources.length > 0 ? (
                  <div className="design-review-sources">
                    {webSources.map((source) => (
                      <div key={source.id} className="design-review-source">
                        <span className="eval-id">{source.id}</span>
                        <div className="design-review-source-body">
                          <button
                            type="button"
                            className="design-review-source-link"
                            onClick={() => void window.smartide.cloud.openUrl(source.url)}
                            title={source.url}
                          >
                            {source.title || source.url}
                          </button>
                          <span className="hint design-review-source-url">{source.url}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="hint">
                    No usable public sources were fetched. The review falls back to the reviewer’s
                    existing knowledge.
                  </p>
                )}
              </div>
            )}
            <div className="eval-metrics">
              <div className="eval-metric">
                <span>Verdict</span>
                <strong>{VERDICT_TEXT[current.verdict]}</strong>
              </div>
              <div className="eval-metric">
                <span>Checks passed</span>
                <strong>
                  {passed}/{current.checks.length}
                </strong>
              </div>
              <div className="eval-metric">
                <span>Findings</span>
                <strong>{current.findings.length}</strong>
              </div>
              <div className="eval-metric">
                <span>High severity</span>
                <strong>{high}</strong>
              </div>
            </div>
            <strong className="design-review-heading">Checklist</strong>
            <div className="eval-list">
              {current.checks.map((check) => {
                const example = check.example ?? ''
                const applyKey = `check:${check.id}`
                const applyChecked = Object.prototype.hasOwnProperty.call(applied, applyKey)
                const applyDisabled = running || (!example.trim() && !applyChecked)
                return (
                  <div
                    key={check.id}
                    className={`eval-row ${STATUS_CLASS[check.status]}`}
                    data-review-check={check.id}
                  >
                    <div className="eval-row-head">
                      <span className="eval-id">{CATEGORY_TEXT[check.id]}</span>
                      <span className={`eval-label ${STATUS_CLASS[check.status]}`}>
                        {STATUS_TEXT[check.status]}
                      </span>
                    </div>
                    <ReviewTextArea
                      label={`${CATEGORY_TEXT[check.id]} note`}
                      value={check.note}
                      rows={2}
                      disabled={running}
                      className="design-review-note"
                      placeholder="No specific assessment was returned for this check. Re-run the review."
                      onChange={(value) => updateCheck(check.id, { note: value })}
                    />
                    <div className="design-review-example">
                      <div className="design-review-block-head">
                        <span>Example</span>
                        <ApplyCheckbox
                          checked={applyChecked}
                          disabled={applyDisabled}
                          onChange={(checked) => toggleApplied(applyKey, checked, example)}
                        />
                      </div>
                      <ReviewTextArea
                        label={`${CATEGORY_TEXT[check.id]} example`}
                        value={example}
                        rows={2}
                        disabled={running}
                        placeholder="Re-run the review to get a business-domain-specific example for this check."
                        onChange={(value) => updateCheck(check.id, { example: value })}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
            <strong className="design-review-heading">Strengths</strong>
            <div className="eval-answer design-review-strengths">
              {current.strengths.length > 0 ? (
                <ul>
                  {current.strengths.map((strength, index) => (
                    <li key={index}>
                      <ReviewTextArea
                        label={`Strength ${index + 1}`}
                        value={strength}
                        rows={1}
                        disabled={running}
                        onChange={(value) => updateStrength(index, value)}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="hint">No specific strengths were reported. Re-run the review.</p>
              )}
            </div>
            <strong className="design-review-heading">
              Findings {current.findings.length > 0 ? `(${current.findings.length})` : ''}
            </strong>
            {current.findings.length === 0 ? (
              <p className="hint">No material findings reported.</p>
            ) : (
              <div className="eval-list">
                {current.findings.map((finding, index) => {
                  const applyKey = `finding:${index}`
                  const applyChecked = Object.prototype.hasOwnProperty.call(applied, applyKey)
                  const applyDisabled = running || (!finding.fix.trim() && !applyChecked)
                  return (
                    <div
                      key={`${finding.category}:${index}`}
                      className={`eval-row ${SEVERITY_CLASS[finding.severity]}`}
                      data-review-finding={finding.category}
                    >
                      <div className="eval-row-head">
                        <span className="eval-id">{CATEGORY_TEXT[finding.category]}</span>
                        <span className={`eval-label ${SEVERITY_CLASS[finding.severity]}`}>
                          {SEVERITY_TEXT[finding.severity]}
                        </span>
                      </div>
                      <ReviewTextArea
                        label={`Finding ${index + 1} title`}
                        value={finding.title}
                        rows={1}
                        disabled={running}
                        className="design-review-finding-title"
                        onChange={(value) => updateFinding(index, { title: value })}
                      />
                      <div className="design-review-evidence">
                        <span>Evidence</span>
                        <ReviewTextArea
                          label={`Finding ${index + 1} evidence`}
                          value={finding.evidence}
                          rows={2}
                          disabled={running}
                          placeholder="Add the evidence for this finding."
                          onChange={(value) => updateFinding(index, { evidence: value })}
                        />
                      </div>
                      <div className="design-review-fix">
                        <div className="design-review-block-head">
                          <span>Fix</span>
                          <ApplyCheckbox
                            checked={applyChecked}
                            disabled={applyDisabled}
                            onChange={(checked) => toggleApplied(applyKey, checked, finding.fix)}
                          />
                        </div>
                        <ReviewTextArea
                          label={`Finding ${index + 1} fix`}
                          value={finding.fix}
                          rows={2}
                          disabled={running}
                          placeholder="Add a concrete fix for this finding."
                          onChange={(value) => updateFinding(index, { fix: value })}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
        {!current && !running && !error && (
          <p className="hint">Run a second opinion to get an independent review of this design.</p>
        )}
      </div>
    </section>
  )
}
