import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { CheckpointRestoreResult, WorkspaceCheckpoint } from '../../shared/types'
import { cleanError } from './errors'

interface CheckpointsDialogProps {
  projects: Array<{ root: string; name: string }>
  onClose: () => void
}

function formatWhen(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function rootName(projects: Array<{ root: string; name: string }>, root: string): string {
  return projects.find((item) => item.root === root)?.name ?? root.split(/[\\/]/).pop() ?? root
}

export function CheckpointsDialog({ projects, onClose }: CheckpointsDialogProps): ReactElement {
  const [checkpoints, setCheckpoints] = useState<WorkspaceCheckpoint[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const roots = projects.map((project) => project.root)
  const rootsKey = roots.join('\n')

  const refresh = useCallback(() => {
    const current = rootsKey ? rootsKey.split('\n') : []
    if (current.length === 0) {
      setCheckpoints([])
      setLoading(false)
      return
    }
    window.smartide.checkpoints
      .list(current)
      .then((list) => {
        setCheckpoints(list)
        setError(null)
      })
      .catch((err: unknown) => setError(cleanError(err)))
      .finally(() => setLoading(false))
  }, [rootsKey])

  useEffect(() => {
    setLoading(true)
    refresh()
  }, [refresh])

  useEffect(() => {
    const off = window.smartide.checkpoints.onChanged(() => refresh())
    return () => off()
  }, [refresh])

  const restore = async (checkpoint: WorkspaceCheckpoint): Promise<void> => {
    setBusyId(checkpoint.id)
    setResult(null)
    try {
      const outcome: CheckpointRestoreResult = await window.smartide.checkpoints.restore(
        checkpoint.id,
        roots
      )
      setResult(
        outcome.ok
          ? {
              ok: true,
              text: `Restored ${outcome.restored} file${outcome.restored === 1 ? '' : 's'} and removed ${outcome.deleted} added file${outcome.deleted === 1 ? '' : 's'}.`
            }
          : { ok: false, text: outcome.error || outcome.message || 'Restore failed.' }
      )
      setConfirmId(null)
      refresh()
    } catch (err: unknown) {
      setResult({ ok: false, text: cleanError(err) })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div
        className="sheet ide-sheet checkpoints-sheet"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sheet-head">
          <div className="artifacts-title">
            <h2>Checkpoints</h2>
            <span className="hint">
              Workspace snapshots captured before each agent turn. Restore rewinds all project files
              to that point; untracked files skipped at capture time are left alone.
            </span>
          </div>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>

        {result && (
          <div
            className={`checkpoint-result ${result.ok ? 'ok' : 'error'}`}
            role="status"
          >
            {result.text}
          </div>
        )}

        <div className="checkpoints-list">
          {loading && <div className="artifacts-empty">Loading checkpoints…</div>}
          {!loading && error && <div className="artifacts-empty error">{error}</div>}
          {!loading && !error && roots.length === 0 && (
            <div className="artifacts-empty">Open a project folder to see workspace checkpoints.</div>
          )}
          {!loading && !error && roots.length > 0 && checkpoints.length === 0 && (
            <div className="artifacts-empty">
              No checkpoints yet. Send a message to the agent and the workspace is snapshotted before
              it starts editing.
            </div>
          )}
          {checkpoints.map((checkpoint) => {
            const confirming = confirmId === checkpoint.id
            const busy = busyId === checkpoint.id
            return (
              <div key={checkpoint.id} className="checkpoint-row">
                <div className="checkpoint-row-head">
                  <div className="checkpoint-row-title">
                    <strong>{checkpoint.label || 'Agent turn'}</strong>
                    <span className="checkpoint-meta">
                      {formatWhen(checkpoint.createdAt)} · {checkpoint.fileCount} file
                      {checkpoint.fileCount === 1 ? '' : 's'}
                      {checkpoint.finalizedAt ? '' : ' · capturing'}
                      {checkpoint.complete ? '' : ' · incomplete snapshot'}
                      {checkpoint.rolledBackAt ? ' · rolled back' : ''}
                    </span>
                  </div>
                  <div className="checkpoint-row-actions">
                    <button
                      type="button"
                      className="checkpoint-restore"
                      disabled={busy || !checkpoint.complete}
                      title={
                        checkpoint.complete
                          ? 'Restore the whole workspace to this checkpoint'
                          : 'This snapshot was truncated and cannot be restored safely'
                      }
                      onClick={() => setConfirmId(confirming ? null : checkpoint.id)}
                    >
                      Restore
                    </button>
                  </div>
                </div>
                {checkpoint.prompt && checkpoint.prompt !== checkpoint.label && (
                  <div className="checkpoint-prompt">{checkpoint.prompt}</div>
                )}
                {checkpoint.changes.length > 0 ? (
                  <div className="checkpoint-changes">
                    {checkpoint.changes.map((change) => (
                      <div key={`${change.root}:${change.path}`} className="checkpoint-change">
                        <span className={`checkpoint-change-status ${change.status}`}>
                          {change.status}
                        </span>
                        <code className="checkpoint-change-path">
                          {roots.length > 1 ? `${rootName(projects, change.root)}/` : ''}
                          {change.path}
                        </code>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="checkpoint-meta checkpoint-nochanges">
                    {checkpoint.finalizedAt ? 'No workspace changes' : 'Waiting for the turn to finish…'}
                  </div>
                )}
                {confirming && (
                  <div className="checkpoint-confirm">
                    <span>
                      Restore all workspace files to this checkpoint? Edits made after it will be
                      overwritten. This does not create a Git commit.
                    </span>
                    <div className="checkpoint-confirm-actions">
                      <button
                        type="button"
                        className="checkpoint-confirm-yes"
                        disabled={busy}
                        onClick={() => void restore(checkpoint)}
                      >
                        {busy ? 'Restoring…' : 'Confirm restore'}
                      </button>
                      <button type="button" disabled={busy} onClick={() => setConfirmId(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
