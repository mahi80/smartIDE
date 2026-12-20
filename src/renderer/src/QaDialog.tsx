import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type { QaCheck, QaCheckStatus, QaRun, QaStatus, QaUiAuditMetrics } from '../../shared/types'
import { evaluateUiAudit } from '../../shared/qaCore'
import { cleanError } from './errors'

interface QaDialogProps {
  projects: { root: string; name: string }[]
  initialRoot: string | null
  onClose: () => void
  onOpenFile: (path: string) => void
  onOpenRuns: (runId: string) => void
}

const STATUS_LABEL: Record<QaStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  error: 'Error'
}

const CHECK_LABEL: Record<QaCheckStatus, string> = {
  pending: 'Pending',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
  skipped: 'Skipped'
}

function captionFor(name: string): string {
  if (name.startsWith('01-')) return 'Initial load'
  if (name.startsWith('02-')) return 'After smoke interaction'
  if (name.startsWith('03-')) return 'Mobile 390px layout'
  return name.replace(/\.png$/i, '').replace(/[-_]+/g, ' ')
}

function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—'
  if (ms < 1_000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1_000)}s`
}

function formatWhen(at: number): string {
  if (!at || !Number.isFinite(at)) return '—'
  const diff = Date.now() - at
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function isolationLabel(run: QaRun): string {
  if (run.isolation === 'git-worktree') return 'Isolated Git worktree'
  if (run.isolation === 'copy') return 'Isolated snapshot copy'
  return 'Preparing isolation'
}

function auditSummary(audit: QaUiAuditMetrics): string {
  const parts = [
    `${audit.imagesMissingAlt} missing alt`,
    `${audit.unlabeledInputs} unlabeled inputs`,
    `${audit.unnamedButtons + audit.unnamedLinks} unnamed controls`,
    `${audit.h1Count} h1`,
    audit.mobileOverflow ? '390px overflow' : 'no 390px overflow'
  ]
  return parts.join(' · ')
}

function QaCheckCard({ check }: { check: QaCheck }): ReactElement {
  return (
    <article className={`qa-check ${check.status}`}>
      <div className="qa-check-head">
        <div>
          <strong>{check.title}</strong>
          <span className="qa-check-kind">{check.kind}</span>
        </div>
        <span className={`qa-pill ${check.status}`}>{CHECK_LABEL[check.status]}</span>
      </div>
      <div className="qa-check-meta">
        {check.command && <code>{check.command}</code>}
        <span>{formatDuration(check.durationMs)}</span>
      </div>
      <p className="qa-check-detail">{check.detail}</p>
      {check.output.trim() && (
        <details className="qa-output" open={check.status === 'failed'}>
          <summary>Output</summary>
          <pre>{check.output}</pre>
        </details>
      )}
    </article>
  )
}

function QaRunDetail({
  run,
  busyFix,
  cancelling,
  shotImages,
  onCancel,
  onFix,
  onOpenRuns,
  onOpenReport
}: {
  run: QaRun
  busyFix: boolean
  cancelling: boolean
  shotImages: Record<string, string>
  onCancel: () => void
  onFix: () => void
  onOpenRuns: () => void
  onOpenReport: () => void
}): ReactElement {
  const auditIssues = useMemo(() => evaluateUiAudit(run.audit), [run.audit])
  const active = run.status === 'queued' || run.status === 'running'
  const canFix = (run.status === 'failed' || run.status === 'error') && !run.fixRunId
  return (
    <div className="qa-detail">
      <div className="qa-detail-head">
        <div>
          <div className="qa-detail-title">
            <h3>{run.title}</h3>
            <span className={`qa-pill ${run.status}`}>{STATUS_LABEL[run.status]}</span>
          </div>
          <div className="qa-detail-path">{run.root}</div>
        </div>
        <div className="qa-detail-actions">
          {active && (
            <button type="button" onClick={onCancel} disabled={cancelling}>
              {cancelling ? 'Cancelling…' : 'Cancel run'}
            </button>
          )}
          {canFix && (
            <button type="button" className="primary" onClick={onFix} disabled={busyFix}>
              {busyFix ? 'Creating fix run…' : 'Fix failures'}
            </button>
          )}
          {run.fixRunId && (
            <button type="button" className="primary" onClick={onOpenRuns}>
              Open fix run
            </button>
          )}
          {run.reportPath && (
            <button type="button" onClick={onOpenReport}>
              Open report
            </button>
          )}
        </div>
      </div>

      <p className="qa-summary">{run.summary}</p>
      {run.error && <div className="qa-error">{run.error}</div>}

      <div className="qa-meta-grid">
        <div>
          <span>Isolation</span>
          <strong>{isolationLabel(run)}</strong>
        </div>
        <div>
          <span>Started</span>
          <strong>{formatWhen(run.startedAt ?? run.createdAt)}</strong>
        </div>
        <div>
          <span>Duration</span>
          <strong>
            {run.startedAt && run.finishedAt
              ? formatDuration(run.finishedAt - run.startedAt)
              : active
                ? 'in progress'
                : '—'}
          </strong>
        </div>
        <div>
          <span>Run ID</span>
          <strong>{run.id}</strong>
        </div>
      </div>

      {run.profile && (
        <section className="qa-section">
          <h4>Project profile</h4>
          <div className="qa-chips">
            {run.profile.stacks.length ? (
              run.profile.stacks.map((stack) => (
                <span key={stack} className="qa-chip">
                  {stack}
                </span>
              ))
            ) : (
              <span className="qa-chip none">No known stack detected</span>
            )}
            {run.profile.packageManager && (
              <span className="qa-chip">package manager: {run.profile.packageManager}</span>
            )}
            <span className="qa-chip">
              web: {run.profile.appRecipe ? run.profile.appRecipe.label : run.profile.uiCapable ? 'built-in static preview' : 'not detected'}
            </span>
          </div>
          {run.profile.notes.length > 0 && (
            <ul className="qa-notes">
              {run.profile.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
          {run.profile.commands.length > 0 && (
            <div className="qa-command-list">
              {run.profile.commands.map((command) => (
                <code key={command.id}>{command.command}</code>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="qa-section">
        <h4>Checks</h4>
        {run.checks.length ? (
          <div className="qa-check-list">
            {run.checks.map((check) => (
              <QaCheckCard key={check.id} check={check} />
            ))}
          </div>
        ) : (
          <p className="qa-muted">
            {active ? 'Profiling the project and preparing checks…' : 'No checks were recorded.'}
          </p>
        )}
      </section>

      {run.requirements.length > 0 && (
        <section className="qa-section">
          <h4>Requirement mapping</h4>
          <p className="qa-muted">
            Linked by keywords from the project design/PRD document. Treat this as QA guidance, not formal certification.
          </p>
          <div className="qa-req-table-wrap">
            <table className="qa-req-table">
              <thead>
                <tr>
                  <th>Requirement</th>
                  <th>Status</th>
                  <th>Text</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {run.requirements.map((item) => (
                  <tr key={item.requirementId}>
                    <td>
                      {item.section ? `${item.section} ` : ''}
                      {item.requirementId}
                    </td>
                    <td>
                      <span className={`qa-pill ${item.status}`}>{item.status}</span>
                    </td>
                    <td>{item.text}</td>
                    <td>
                      {item.evidence.length ? (
                        <ul className="qa-evidence">
                          {item.evidence.map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                      ) : (
                        <span className="qa-muted">No matching check</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {run.audit && (
        <section className="qa-section">
          <h4>UI &amp; UX audit</h4>
          <div className="qa-audit-grid">
            <div>
              <span>Missing alt</span>
              <strong>{run.audit.imagesMissingAlt}</strong>
            </div>
            <div>
              <span>Unlabeled inputs</span>
              <strong>{run.audit.unlabeledInputs}</strong>
            </div>
            <div>
              <span>Unnamed buttons</span>
              <strong>{run.audit.unnamedButtons}</strong>
            </div>
            <div>
              <span>Unnamed links</span>
              <strong>{run.audit.unnamedLinks}</strong>
            </div>
            <div>
              <span>H1 headings</span>
              <strong>{run.audit.h1Count}</strong>
            </div>
            <div>
              <span>Heading jumps</span>
              <strong>{run.audit.headingJumps}</strong>
            </div>
            <div>
              <span>Landmarks</span>
              <strong>{run.audit.landmarks}</strong>
            </div>
            <div>
              <span>Focusable</span>
              <strong>{run.audit.focusable}</strong>
            </div>
            <div>
              <span>390px overflow</span>
              <strong>{run.audit.mobileOverflow ? 'Yes' : 'No'}</strong>
            </div>
            <div>
              <span>Small tap targets</span>
              <strong>{run.audit.smallTapTargets}</strong>
            </div>
            <div>
              <span>Tiny text</span>
              <strong>{run.audit.tinyTextCount}</strong>
            </div>
            <div>
              <span>Language</span>
              <strong>{run.audit.lang || 'missing'}</strong>
            </div>
          </div>
          <p className="qa-muted">{auditSummary(run.audit)}</p>
          {auditIssues.length > 0 ? (
            <ul className="qa-issues">
              {auditIssues.map((issue) => (
                <li key={`${issue.group}:${issue.message}`} className={issue.severity}>
                  <span>{issue.severity}</span>
                  {issue.message}
                </li>
              ))}
            </ul>
          ) : (
            <p className="qa-muted">No automated accessibility or responsive issues found.</p>
          )}
        </section>
      )}

      {run.screenshots.length > 0 && (
        <section className="qa-section">
          <h4>Screenshots</h4>
          <div className="qa-shots">
            {run.screenshots.map((name) => (
              <figure key={name}>
                {shotImages[name] ? (
                  <img src={shotImages[name]} alt={captionFor(name)} />
                ) : (
                  <div className="qa-shot-loading">Loading {name}…</div>
                )}
                <figcaption>
                  {captionFor(name)} · <code>{name}</code>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      {(run.reportPath || run.reportHtmlPath) && (
        <section className="qa-section">
          <h4>Evidence files</h4>
          <div className="qa-paths">
            {run.reportPath && (
              <div>
                <span>Markdown report</span>
                <code>{run.reportPath}</code>
              </div>
            )}
            {run.reportHtmlPath && (
              <div>
                <span>Self-contained HTML report</span>
                <code>{run.reportHtmlPath}</code>
              </div>
            )}
          </div>
        </section>
      )}

      <p className="qa-footnote">
        QA executes project scripts and the browser check inside an isolated worktree or snapshot copy. Existing dependency
        folders (node_modules, .venv) are linked so packages do not need reinstalling. Reports are saved under
        .smartide/artifacts/qa in the project and in SmartIDE user data.
      </p>
    </div>
  )
}

export default function QaDialog({
  projects,
  initialRoot,
  onClose,
  onOpenFile,
  onOpenRuns
}: QaDialogProps): ReactElement {
  const [runs, setRuns] = useState<QaRun[]>([])
  const [root, setRoot] = useState(initialRoot ?? projects[0]?.root ?? '')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [fixing, setFixing] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [shotImages, setShotImages] = useState<Record<string, string>>({})

  useEffect(() => {
    let alive = true
    window.smartide.qa
      .list()
      .then((list) => {
        if (!alive) return
        setRuns(list)
        setSelectedId((current) =>
          current && list.some((run) => run.id === current) ? current : (list[0]?.id ?? null)
        )
      })
      .catch((err) => {
        if (alive) setError(cleanError(err))
      })
    const off = window.smartide.qa.onEvent((event) => {
      if (!alive) return
      if (event.type === 'removed') {
        setRuns((prev) => prev.filter((run) => run.id !== event.runId))
        return
      }
      setRuns((prev) => {
        const index = prev.findIndex((run) => run.id === event.run.id)
        if (index === -1) return [event.run, ...prev]
        const next = [...prev]
        next[index] = event.run
        return next
      })
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const selectedRun = useMemo(() => {
    if (selectedId) {
      const found = runs.find((run) => run.id === selectedId)
      if (found) return found
    }
    return runs[0] ?? null
  }, [runs, selectedId])

  const screenshotKey = selectedRun ? `${selectedRun.id}:${selectedRun.screenshots.join('|')}` : ''
  useEffect(() => {
    setShotImages({})
    if (!selectedRun || !selectedRun.screenshots.length) return
    let alive = true
    const load = async (): Promise<void> => {
      const next: Record<string, string> = {}
      for (const name of selectedRun.screenshots) {
        try {
          const url = await window.smartide.qa.image(selectedRun.id, name)
          if (url) next[name] = url
        } catch {
          /* screenshot unavailable */
        }
      }
      if (alive) setShotImages(next)
    }
    void load()
    return () => {
      alive = false
    }
  }, [selectedRun?.id, screenshotKey])

  const rootOptions = useMemo(() => {
    if (!root || projects.some((project) => project.root === root)) return projects
    return [...projects, { root, name: root }]
  }, [projects, root])

  async function startRun(): Promise<void> {
    if (!root) {
      setError('Open a project folder first.')
      return
    }
    setStarting(true)
    setError(null)
    try {
      const run = await window.smartide.qa.start(root)
      setRuns((prev) => [run, ...prev.filter((item) => item.id !== run.id)])
      setSelectedId(run.id)
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setStarting(false)
    }
  }

  async function cancelRun(): Promise<void> {
    if (!selectedRun) return
    setCancelling(true)
    setError(null)
    try {
      const updated = await window.smartide.qa.cancel(selectedRun.id)
      if (updated) {
        setRuns((prev) => prev.map((item) => (item.id === selectedRun.id ? updated : item)))
      }
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setCancelling(false)
    }
  }

  async function fixRun(): Promise<void> {
    if (!selectedRun) return
    setFixing(true)
    setError(null)
    try {
      const updated = await window.smartide.qa.fixHandoff(selectedRun.id)
      setRuns((prev) => prev.map((item) => (item.id === updated.id ? updated : item)))
      if (updated.fixRunId) onOpenRuns(updated.fixRunId)
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setFixing(false)
    }
  }

  return (    <div className="scrim" role="dialog" aria-modal="true" aria-label="QA mode">
      <div className="sheet ide-sheet qa-sheet">
        <div className="sheet-head">
          <div>
            <h2>QA mode</h2>
            <span className="qa-subtitle">
              Automated tests, build checks, browser smoke tests, UI/UX audit, evidence report and fix handoff
            </span>
          </div>
          <button type="button" className="qa-close" onClick={onClose} title="Close QA mode">
            Close
          </button>
        </div>

        <div className="qa-toolbar">
          <label className="qa-root">
            <span>Project</span>
            <select value={root} onChange={(event) => setRoot(event.target.value)}>
              {rootOptions.length === 0 && <option value="">No project open</option>}
              {rootOptions.map((project) => (
                <option key={project.root} value={project.root}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="primary qa-run-button"
            onClick={() => void startRun()}
            disabled={starting || !root}
            title="Run QA in an isolated worktree or snapshot copy of the selected project"
          >
            {starting ? 'Starting…' : 'Run QA'}
          </button>
          <span className="qa-toolbar-note">
            Generic for any web, Node, Python, static HTML, Docker or script-based project.
          </span>
        </div>

        {error && (
          <div className="qa-error qa-top-error" role="alert">
            {error}
          </div>
        )}

        <div className="qa-body">
          <aside className="qa-side">
            <div className="qa-side-head">
              <span>QA runs</span>
              <span>{runs.length}</span>
            </div>
            {runs.length === 0 ? (
              <p className="qa-muted qa-side-empty">No QA runs yet. Choose a project and click Run QA.</p>
            ) : (
              <div className="qa-run-list">
                {runs.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    className={`qa-run-item ${selectedRun?.id === run.id ? 'on' : ''}`}
                    onClick={() => setSelectedId(run.id)}
                  >
                    <span className="qa-run-item-top">
                      <strong>{run.title}</strong>
                      <span className={`qa-pill ${run.status}`}>{STATUS_LABEL[run.status]}</span>
                    </span>
                    <span className="qa-run-item-meta">
                      {formatWhen(run.createdAt)} · {run.checks.length} checks
                    </span>
                    <span className="qa-run-item-summary">{run.summary}</span>
                  </button>
                ))}
              </div>
            )}
          </aside>
          <main className="qa-main">
            {selectedRun ? (
              <QaRunDetail
                run={selectedRun}
                busyFix={fixing}
                cancelling={cancelling}
                shotImages={shotImages}
                onCancel={() => void cancelRun()}
                onFix={() => void fixRun()}
                onOpenRuns={() => {
                  if (selectedRun.fixRunId) onOpenRuns(selectedRun.fixRunId)
                }}
                onOpenReport={() => {
                  if (!selectedRun.reportPath) return
                  onOpenFile(selectedRun.reportPath)
                  onClose()
                }}
              />
            ) : (
              <div className="qa-empty-detail">
                <h3>Run end-to-end QA on any project</h3>
                <p>
                  SmartIDE profiles the project in an isolated copy or Git worktree, runs its tests, typecheck, lint and
                  build scripts plus a headless browser smoke test with accessibility and responsive checks, then saves a
                  markdown and HTML evidence report with screenshots.
                </p>
                <ul>
                  <li>No changes are made to your working files.</li>
                  <li>Uncommitted work in non-Git folders is tested from a snapshot copy.</li>
                  <li>Failed runs can be handed off as an approval-gated fix run.</li>
                </ul>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  )
}
