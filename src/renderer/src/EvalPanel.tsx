import type { ReactElement } from 'react'
import type { EvalGradeLabel, EvalProgress, EvalReport } from '../../shared/types'

const LABEL_TEXT: Record<EvalGradeLabel, string> = {
  grounded: 'grounded',
  partial: 'partial',
  weak: 'weak',
  error: 'error'
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`
}

interface Props {
  report: EvalReport | null
  running: boolean
  progress: EvalProgress | null
  error: string | null
  notice: string | null
  onRun: () => void
  onStop: () => void
}

export function EvalPanel({
  report,
  running,
  progress,
  error,
  notice,
  onRun,
  onStop
}: Props): ReactElement {
  const summary = report?.summary
  return (
    <div className="eval-panel">
      <div className="eval-head">
        <div className="eval-summary">
          <strong>Interview answer quality</strong>
          <span className="hint">
            Golden interviewer questions from prep notes and the saved design, answered through
            the live E-mode pipeline and graded for grounding, fact recall, citations and latency.
            Sends the questions to your configured model.
          </span>
        </div>
        <div className="eval-actions">
          {running ? (
            <button className="stop" onClick={onStop}>
              Stop
            </button>
          ) : (
            <button className="primary" onClick={onRun} title="Run the interview eval">
              Run eval
            </button>
          )}
        </div>
      </div>
      {running && progress && (
        <p className="hint eval-progress">
          {progress.phase === 'start' ? 'Answering' : 'Scored'} {progress.index + 1}/
          {progress.total}: {progress.question.question}
        </p>
      )}
      {running && !progress && <p className="hint eval-progress">Preparing golden questions…</p>}
      {error && <p className="acceptance-error eval-error">{error}</p>}
      {notice && <p className="hint eval-notice">{notice}</p>}
      {report && summary && (
        <>
          <div className="eval-metrics">
            <div className="eval-metric">
              <span>From design/build</span>
              <strong>{pct(summary.fromDesignStateRate)}</strong>
            </div>
            <div className="eval-metric">
              <span>Avg grounding</span>
              <strong>{pct(summary.avgGrounding)}</strong>
            </div>
            <div className="eval-metric">
              <span>Avg fact recall</span>
              <strong>{pct(summary.avgFactRecall)}</strong>
            </div>
            <div className="eval-metric">
              <span>Grounded</span>
              <strong>
                {summary.groundedCount}/{summary.answered}
              </strong>
            </div>
            <div className="eval-metric">
              <span>First token p50</span>
              <strong>{summary.firstTokenP50Ms} ms</strong>
            </div>
            <div className="eval-metric">
              <span>First token p90</span>
              <strong>{summary.firstTokenP90Ms} ms</strong>
            </div>
            <div className="eval-metric">
              <span>Total p50</span>
              <strong>{summary.totalP50Ms} ms</strong>
            </div>
            <div className="eval-metric">
              <span>Invented citations</span>
              <strong>{summary.inventedCitations}</strong>
            </div>
          </div>
          {report.results.length === 0 ? (
            <p className="hint">The eval was stopped before any question was answered.</p>
          ) : (
            <div className="eval-list">
              {report.results.map((result) => (
                <div
                  key={result.question.id}
                  className={`eval-row ${result.grade.label}`}
                  data-question={result.question.id}
                >
                  <div className="eval-row-head">
                    <span className="eval-id">{result.question.id}</span>
                    <span className="eval-kind">{result.question.kind}</span>
                    <span className={`eval-label ${result.grade.label}`}>
                      {LABEL_TEXT[result.grade.label]}
                    </span>
                    <span className="eval-latency">
                      first {Math.round(result.firstTokenMs)} ms · total{' '}
                      {Math.round(result.totalMs)} ms
                    </span>
                  </div>
                  <div className="eval-question">{result.question.question}</div>
                  <div className="eval-scores">
                    grounding {pct(result.grade.grounding)} · facts{' '}
                    {pct(result.grade.factRecall)} ·{' '}
                    {result.grade.fromDesignState
                      ? 'from design/build state'
                      : 'no design/build grounding'}
                    {result.grade.citations.length > 0 && (
                      <span className="eval-citations">
                        {result.grade.citations.map((citation) => (
                          <span
                            key={citation.text}
                            className={`eval-citation ${citation.valid ? 'valid' : 'invalid'}`}
                          >
                            {citation.text}
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                  {result.answer.trim() && <div className="eval-answer">{result.answer}</div>}
                  {result.error && <div className="eval-row-error">{result.error}</div>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
