import { useEffect, useState } from 'react'
import type { FormEvent, ReactElement } from 'react'
import type { ProjectMemoryEntry, ProjectMemoryKind } from '../../shared/types'
import { cleanError } from './errors'

interface ProjectMemoryDialogProps {
  root: string | null
  projectName: string
  onClose: () => void
}

const KINDS: ProjectMemoryKind[] = ['decision', 'convention', 'command', 'gotcha']

function formatWhen(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return ''
  const diff = Date.now() - at
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export function ProjectMemoryDialog({
  root,
  projectName,
  onClose
}: ProjectMemoryDialogProps): ReactElement {
  const [entries, setEntries] = useState<ProjectMemoryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<ProjectMemoryKind>('decision')
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)

  useEffect(() => {
    if (!root) {
      setEntries([])
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    window.smartide.projectMemory
      .list(root)
      .then((list) => {
        if (!cancelled) {
          setEntries(list)
          setError(null)
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(cleanError(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [root])

  const add = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!root || !text.trim() || saving) return
    setSaving(true)
    setError(null)
    try {
      const result = await window.smartide.projectMemory.add(root, { kind, text: text.trim() })
      if (!result.ok || !result.entry) {
        setError(result.error || 'Could not save project memory.')
        return
      }
      const entry = result.entry
      setEntries((current) => [
        entry,
        ...current.filter((item) => item.id !== entry.id && !(item.kind === entry.kind && item.text === entry.text))
      ])
      setText('')
    } catch (err: unknown) {
      setError(cleanError(err))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id: string): Promise<void> => {
    if (!root) return
    setRemovingId(id)
    setError(null)
    try {
      const ok = await window.smartide.projectMemory.remove(root, id)
      if (ok) setEntries((current) => current.filter((item) => item.id !== id))
      else setError('Could not remove that memory entry.')
    } catch (err: unknown) {
      setError(cleanError(err))
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div
        className="sheet ide-sheet memory-sheet"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sheet-head">
          <div className="artifacts-title">
            <h2>Project memory</h2>
            <span className="hint">
              Decisions, conventions, commands and gotchas remembered for {projectName || 'this project'}.
              They are injected into future chats together with AGENTS.md and .agent/rules files.
            </span>
          </div>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>

        {!root ? (
          <div className="artifacts-empty">Open a project folder to keep project memory.</div>
        ) : (
          <>
            <form className="memory-form" onSubmit={(event) => void add(event)}>
              <select
                value={kind}
                onChange={(event) => setKind(event.target.value as ProjectMemoryKind)}
                aria-label="Memory kind"
              >
                {KINDS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
              <input
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="e.g. Run npm test before committing; API errors use problem+json"
                aria-label="Remembered note"
                spellCheck={false}
              />
              <button type="submit" disabled={saving || !text.trim()}>
                {saving ? 'Saving…' : 'Add'}
              </button>
            </form>
            {error && <div className="artifacts-empty error">{error}</div>}
            <div className="memory-list">
              {loading && <div className="artifacts-empty">Loading memory…</div>}
              {!loading && entries.length === 0 && (
                <div className="artifacts-empty">
                  Nothing remembered yet. Add a note above, or the agent will store durable facts with
                  its remember_project tool when you ask it to remember something.
                </div>
              )}
              {entries.map((entry) => (
                <div key={entry.id} className="memory-row">
                  <div className="memory-row-main">
                    <span className={`memory-kind ${entry.kind}`}>{entry.kind}</span>
                    <span className="memory-text">{entry.text}</span>
                    <span className="memory-meta">
                      {entry.source === 'agent' ? 'agent' : 'you'}
                      {entry.createdAt ? ` · ${formatWhen(entry.createdAt)}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="memory-remove"
                    disabled={removingId === entry.id}
                    onClick={() => void remove(entry.id)}
                  >
                    {removingId === entry.id ? 'Removing…' : 'Remove'}
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
