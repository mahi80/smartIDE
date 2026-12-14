import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { ChatApprovalRequest, RunEvent, RunInfo } from '../../shared/types'

const ACTIVE = new Set<RunInfo['status']>(['queued', 'running', 'waiting'])

function upsert(list: RunInfo[], run: RunInfo): RunInfo[] {
  const next = list.filter((candidate) => candidate.id !== run.id)
  return [...next, run]
}

function stateLabel(run: RunInfo): string {
  if (run.status === 'waiting') return 'waiting for approval'
  if (run.status === 'running') return 'working'
  return run.status
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function RunsMonitor(): ReactElement {
  const [runs, setRuns] = useState<RunInfo[]>([])
  const [approvals, setApprovals] = useState<Record<string, ChatApprovalRequest>>({})
  const [tail, setTail] = useState<Record<string, string[]>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<Set<string>>(new Set())

  useEffect(() => {
    let alive = true
    window.smartide.runs
      .list()
      .then((list) => {
        if (alive) setRuns(list)
      })
      .catch((reason) => {
        if (alive) setError(messageOf(reason))
      })

    const push = (runId: string, text: string): void => {
      const line = text.replace(/\s+/g, ' ').trim()
      if (!line) return
      setTail((previous) => ({
        ...previous,
        [runId]: [...(previous[runId] ?? []), line].slice(-5)
      }))
    }

    const off = window.smartide.runs.onEvent((event: RunEvent) => {
      if (event.type === 'status' || event.type === 'done') {
        setRuns((previous) => upsert(previous, event.run))
        if (event.run.status !== 'waiting') {
          setApprovals((previous) => {
            if (!previous[event.run.id]) return previous
            const next = { ...previous }
            delete next[event.run.id]
            return next
          })
        }
        return
      }
      if (event.type === 'removed') {
        setRuns((previous) => previous.filter((run) => run.id !== event.runId))
        return
      }
      if (event.type === 'approval') {
        setApprovals((previous) => ({ ...previous, [event.runId]: event.request }))
        push(event.runId, `Approval needed: ${event.request.command}`)
        return
      }
      if (event.type === 'delta') {
        const last = event.text.split('\n').filter((line) => line.trim()).pop()
        if (last) push(event.runId, last)
        return
      }
      if (event.type === 'note') {
        push(event.runId, event.text)
        return
      }
      if (event.type === 'error') {
        push(event.runId, `Error: ${event.message}`)
        return
      }
      if (event.type === 'tool') {
        push(event.runId, `${event.event.label}${event.event.detail ? ` — ${event.event.detail}` : ''}`)
      }
    })

    return () => {
      alive = false
      off()
    }
  }, [])

  const withBusy = async (key: string, work: () => Promise<unknown>): Promise<void> => {
    setBusy((previous) => new Set(previous).add(key))
    try {
      await work()
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy((previous) => {
        const next = new Set(previous)
        next.delete(key)
        return next
      })
    }
  }

  const stop = (run: RunInfo): void => {
    void withBusy(run.id, () => window.smartide.runs.cancel(run.id))
  }

  const stopPlan = (planId: string): void => {
    void withBusy(planId, () => window.smartide.plans.cancel(planId))
  }

  const decide = (runId: string, request: ChatApprovalRequest, allow: boolean): void => {
    void withBusy(request.id, async () => {
      await window.smartide.runs.approve(runId, request.id, allow)
      setApprovals((previous) => {
        if (!previous[runId]) return previous
        const next = { ...previous }
        delete next[runId]
        return next
      })
    })
  }

  const active = runs
    .filter((run) => ACTIVE.has(run.status))
    .sort((a, b) => (a.startedAt ?? a.createdAt) - (b.startedAt ?? b.createdAt))
  const finished = runs
    .filter((run) => !ACTIVE.has(run.status))
    .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
    .slice(0, 4)

  return (
    <div className="monitor">
      <header className="monitor-head">
        <span className="monitor-title">Runs</span>
        <span className="monitor-count">
          {active.length} active · max 2 · Ctrl+Alt+R
        </span>
        <button className="ghost" onClick={() => void window.smartide.showIde()} title="Open the IDE">
          IDE
        </button>
      </header>

      {error && <div className="monitor-error">{error}</div>}

      <div className="monitor-note">
        ponytail mode: least code that works; agents report what they skipped
      </div>

      <div className="monitor-body">
        {active.length === 0 && (
          <div className="monitor-empty">
            No active runs. Start a plan from chat and each step appears here with Stop and approval
            controls.
          </div>
        )}

        {active.map((run) => {
          const approval = approvals[run.id]
          return (
            <article key={run.id} className={`monitor-card ${run.status}`}>
              <div className="monitor-card-top">
                <span className={`runs-dot ${run.status}`} />
                <span className="monitor-card-title" title={`${run.title}\n${run.branch ?? ''}`}>
                  {run.title}
                </span>
                <span className="monitor-state">{stateLabel(run)}</span>
              </div>
              <div className="monitor-meta">
                {run.stepId ? `${run.stepId} · ` : ''}
                {run.branch ?? run.root}
              </div>
              {(tail[run.id] ?? []).map((line, index) => (
                <div key={index} className="monitor-line" title={line}>
                  {line}
                </div>
              ))}
              {approval && (
                <div className="monitor-approval">
                  <code className="monitor-command">{approval.command}</code>
                  <div className="monitor-actions">
                    <button
                      className="primary"
                      disabled={busy.has(approval.id)}
                      onClick={() => decide(run.id, approval, true)}
                    >
                      Allow
                    </button>
                    <button
                      className="ghost"
                      disabled={busy.has(approval.id)}
                      onClick={() => decide(run.id, approval, false)}
                    >
                      Deny
                    </button>
                  </div>
                </div>
              )}
              <div className="monitor-actions">
                <button
                  className="ghost monitor-stop"
                  disabled={busy.has(run.id)}
                  onClick={() => stop(run)}
                  title="Stop this step"
                >
                  Stop
                </button>
                {run.planId && (
                  <button
                    className="ghost"
                    disabled={busy.has(run.planId)}
                    onClick={() => stopPlan(run.planId!)}
                    title="Stop every queued and running step in this plan"
                  >
                    Stop plan
                  </button>
                )}
              </div>
            </article>
          )
        })}

        {finished.length > 0 && (
          <>
            <div className="monitor-section">Recently finished</div>
            {finished.map((run) => (
              <article key={run.id} className={`monitor-card finished ${run.status}`}>
                <div className="monitor-card-top">
                  <span className={`runs-dot ${run.status}`} />
                  <span className="monitor-card-title">{run.title}</span>
                  <span className="monitor-state">{run.status}</span>
                </div>
                {run.error && <div className="monitor-line error">{run.error}</div>}
              </article>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
