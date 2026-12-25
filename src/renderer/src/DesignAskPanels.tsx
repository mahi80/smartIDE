import { useState } from 'react'
import type { ReactElement } from 'react'
import type { DesignAskCoverage, DesignAskItem } from '../../shared/types'

function askBadgeClass(covered: number, total: number): string {
  if (!total) return ''
  if (covered === total) return 'grounded'
  if (covered === 0) return 'weak'
  return 'partial'
}

function AskPanel({
  title,
  panelKey,
  items,
  emptyText,
  showSource
}: {
  title: string
  panelKey: string
  items: DesignAskItem[]
  emptyText: string
  showSource: boolean
}): ReactElement {
  const covered = items.filter((item) => item.covered).length
  return (
    <section
      className="design-ask-panel"
      aria-label={title}
      data-ask-panel={panelKey}
    >
      <div className="design-ask-panel-head">
        <strong>{title}</strong>
        <span className="design-ask-count">
          {items.length ? `${covered}/${items.length} covered` : '—'}
        </span>
      </div>
      {items.length ? (
        <ul className="design-ask-list">
          {items.map((item, index) => (
            <li
              key={`${item.source}:${index}:${item.text.slice(0, 40)}`}
              className={`design-ask-item ${item.covered ? 'covered' : 'missing'}`}
              data-coverage={item.covered ? 'covered' : 'missing'}
            >
              <div className="design-ask-item-head">
                <span className={`eval-label ${item.covered ? 'grounded' : 'weak'}`}>
                  {item.covered ? 'Covered' : 'Not covered'}
                </span>
                {showSource ? <span className="design-ask-source">{item.source}</span> : null}
              </div>
              <span className="design-ask-text">{item.text}</span>
              {item.covered && item.evidence ? (
                <span className="design-ask-evidence" title={item.evidence}>
                  Design: {item.evidence}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="design-ask-empty">{emptyText}</p>
      )}
    </section>
  )
}

export function DesignAskPanels({
  coverage,
  loading,
  error,
  allowHide = true
}: {
  coverage: DesignAskCoverage | null
  loading: boolean
  error: string | null
  allowHide?: boolean
}): ReactElement {
  const [hidden, setHidden] = useState(false)
  const isHidden = allowHide && hidden
  const keyRequirements = coverage?.keyRequirements ?? []
  const requiredBehaviors = coverage?.requiredBehaviors ?? []
  const total = keyRequirements.length + requiredBehaviors.length
  const covered =
    keyRequirements.filter((item) => item.covered).length +
    requiredBehaviors.filter((item) => item.covered).length
  const sources = coverage?.sources ?? []
  const showSource = sources.length > 1
  const sourceLabel = sources.length ? `From ${sources.join(', ')}` : 'From TASK.md or the plan prompt'
  const emptyHint = loading && !coverage ? 'Reading the task…' : 'No items found yet. Add TASK.md or write a plan prompt.'

  return (
    <div className="design-ask" aria-label="Task ask coverage">
      <div className="design-ask-head">
        <div className="design-ask-title">
          <strong>Task ask vs design</strong>
          <span className="design-ask-from" title={sourceLabel}>
            {sourceLabel}
          </span>
        </div>
        {loading ? <span className="design-ask-loading">Updating…</span> : null}
        {total > 0 ? (
          <span className={`eval-label ${askBadgeClass(covered, total)}`} data-ask-total>
            {covered}/{total} covered
          </span>
        ) : null}
        {allowHide ? (
          <button
            type="button"
            className="ghost design-ask-toggle"
            onClick={() => setHidden((value) => !value)}
            aria-expanded={!isHidden}
          >
            {isHidden ? 'Show' : 'Hide'}
          </button>
        ) : null}
      </div>
      {isHidden ? null : error ? (
        <p className="acceptance-error eval-error">{error}</p>
      ) : (
        <div className="design-ask-grid">
          <AskPanel
            title="Key requirements"
            panelKey="key-requirements"
            items={keyRequirements}
            emptyText={emptyHint}
            showSource={showSource}
          />
          <AskPanel
            title="Required behaviors and outcomes"
            panelKey="required-behaviors"
            items={requiredBehaviors}
            emptyText={emptyHint}
            showSource={showSource}
          />
        </div>
      )}
    </div>
  )
}
