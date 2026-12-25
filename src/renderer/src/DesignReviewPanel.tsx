import { useEffect, useRef, useState, type ReactElement } from 'react'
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

interface Props {
  review: DesignReview | null
  running: boolean
  error: string | null
  webSearch: boolean
  onRun: () => void
  onStop: () => void
  onClose: () => void
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }): ReactElement {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    []
  )
  return (
    <button
      type="button"
      className="ghost design-review-copy"
      disabled={!text.trim()}
      onClick={() => {
        void window.smartide.copy(text)
        setCopied(true)
        if (timer.current !== null) window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), 1400)
      }}
      title="Copy to the clipboard so you can paste and adapt it in the design editor"
    >
      {copied ? 'Copied' : label}
    </button>
  )
}

export function DesignReviewPanel({
  review,
  running,
  error,
  webSearch,
  onRun,
  onStop,
  onClose
}: Props): ReactElement {
  const passed = review ? review.checks.filter((check) => check.status === 'pass').length : 0
  const high = review ? review.findings.filter((finding) => finding.severity === 'high').length : 0
  const webSources = review?.webSources ?? []
  const webQueries = review?.webQueries ?? []
  const created = review ? new Date(review.createdAt) : null
  const createdLabel =
    created && !Number.isNaN(created.getTime()) ? created.toLocaleString() : ''
  return (
    <div className="eval-panel design-review-panel">
      <div className="eval-head">
        <div className="eval-summary">
          <strong>Second opinion</strong>
          <span className="hint">
            An independent senior SME and strategy-consultant lens reviews the design against the
            brief, attached sources, data formats, scope, missing decisions, industry practice and
            unvalidated claims. It uses your configured secondary provider first when one is set.
            Use the Web search: ON/OFF flag next to Second opinion to include or skip live online
            sources.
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
              {review ? 'Run again' : 'Run review'}
            </button>
          )}
          <button className="ghost" onClick={onClose} disabled={running}>
            Back to design
          </button>
        </div>
      </div>
      {running && (
        <p className="hint eval-progress">
          {webSearch
            ? 'Reviewer is planning targeted web searches, reading the brief, sources and design document…'
            : 'Reviewer is reading the brief, sources and design document…'}
        </p>
      )}
      {error && <p className="acceptance-error eval-error">{error}</p>}
      {review && (
        <>
          <div className="design-review-meta">
            <span
              className={`eval-label ${
                review.verdict === 'sound'
                  ? 'grounded'
                  : review.verdict === 'needs_changes'
                    ? 'partial'
                    : 'weak'
              }`}
            >
              {VERDICT_TEXT[review.verdict]}
            </span>
            <span>
              Reviewer: {review.reviewer}
              {createdLabel ? ` · ${createdLabel}` : ''}
            </span>
          </div>
          <p className="design-review-summary">{review.summary}</p>
          <p className="hint design-review-copy-hint">
            Copy any checklist example or fix, paste it into the design editor, adapt it to your
            understanding, then Save to update the plan.
          </p>
          {review.expertLens && (
            <div className="design-review-lens">
              <span>Industry / SME lens</span>
              <p>{review.expertLens}</p>
            </div>
          )}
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
              <strong>{VERDICT_TEXT[review.verdict]}</strong>
            </div>
            <div className="eval-metric">
              <span>Checks passed</span>
              <strong>
                {passed}/{review.checks.length}
              </strong>
            </div>
            <div className="eval-metric">
              <span>Findings</span>
              <strong>{review.findings.length}</strong>
            </div>
            <div className="eval-metric">
              <span>High severity</span>
              <strong>{high}</strong>
            </div>
          </div>
          <strong className="design-review-heading">Checklist</strong>
          <div className="eval-list">
            {review.checks.map((check) => (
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
                <div className="design-review-note">
                  {check.note || 'No specific assessment was returned for this check. Re-run the review.'}
                </div>
                <div className="design-review-example">
                  <div className="design-review-block-head">
                    <span>Example</span>
                    {check.example && <CopyButton text={check.example} />}
                  </div>
                  {check.example ||
                    'Re-run the review to get a business-domain-specific example for this check.'}
                </div>
              </div>
            ))}
          </div>
          <strong className="design-review-heading">Strengths</strong>
          <div className="eval-answer design-review-strengths">
            {review.strengths.length > 0 ? (
              <ul>
                {review.strengths.map((strength) => (
                  <li key={strength}>{strength}</li>
                ))}
              </ul>
            ) : (
              <p className="hint">No specific strengths were reported. Re-run the review.</p>
            )}
          </div>
          <strong className="design-review-heading">
            Findings {review.findings.length > 0 ? `(${review.findings.length})` : ''}
          </strong>
          {review.findings.length === 0 ? (
            <p className="hint">No material findings reported.</p>
          ) : (
            <div className="eval-list">
              {review.findings.map((finding, index) => (
                <div
                  key={`${finding.category}:${index}:${finding.title}`}
                  className={`eval-row ${SEVERITY_CLASS[finding.severity]}`}
                  data-review-finding={finding.category}
                >
                  <div className="eval-row-head">
                    <span className="eval-id">{CATEGORY_TEXT[finding.category]}</span>
                    <span className={`eval-label ${SEVERITY_CLASS[finding.severity]}`}>
                      {SEVERITY_TEXT[finding.severity]}
                    </span>
                  </div>
                  <strong className="design-review-finding-title">{finding.title}</strong>
                  {finding.evidence && (
                    <div className="design-review-evidence">
                      <span>Evidence</span>
                      {finding.evidence}
                    </div>
                  )}
                  {finding.fix && (
                    <div className="design-review-fix">
                      <div className="design-review-block-head">
                        <span>Fix</span>
                        <CopyButton text={finding.fix} />
                      </div>
                      {finding.fix}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {!review && !running && !error && (
        <p className="hint">Run a second opinion to get an independent review of this design.</p>
      )}
    </div>
  )
}
