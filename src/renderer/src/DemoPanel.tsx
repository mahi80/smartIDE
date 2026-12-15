import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { DemoRecipe, DemoStatus, PlanStatus } from '../../shared/types'

interface Props {
  root: string
  planId?: string | null
  planStatus?: PlanStatus | null
  planMerged?: boolean
  compact?: boolean
}

function cleanError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function DemoPanel({
  root,
  planId = null,
  planStatus = null,
  planMerged = false,
  compact = false
}: Props): ReactElement {
  const [recipe, setRecipe] = useState<DemoRecipe | null>(null)
  const [status, setStatus] = useState<DemoStatus | null>(null)
  const [lines, setLines] = useState<string[]>([])
  const [target, setTarget] = useState<'local' | 'wsl'>('local')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    if (!root) {
      setRecipe(null)
      return
    }
    void window.smartide.demo
      .detect(root)
      .then((found) => {
        if (alive) setRecipe(found)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [root, planStatus, planMerged])

  useEffect(() => {
    let alive = true
    setStatus(null)
    setLines([])
    setError(null)
    setNotice(null)
    if (!root) return
    void window.smartide.demo
      .status()
      .then((current) => {
        if (alive && current.root === root) {
          setStatus(current)
          setLines(current.lines.slice(-80))
        }
      })
      .catch(() => undefined)
    const off = window.smartide.demo.onEvent((event) => {
      if (!alive) return
      if (event.type === 'status') {
        if (event.status.root && event.status.root !== root) return
        setStatus(event.status)
        setLines(event.status.lines.slice(-80))
        return
      }
      setLines((previous) => [...previous, event.line].slice(-80))
    })
    return () => {
      alive = false
      off()
    }
  }, [root])

  const blocked = Boolean(planId) && (planStatus !== 'done' || !planMerged)
  const active =
    status?.root === root && (status?.state === 'starting' || status?.state === 'running')

  const start = async (): Promise<void> => {
    if (!root || busy || blocked) return
    setBusy(true)
    setError(null)
    setNotice(null)
    setLines([])
    try {
      const next = await window.smartide.demo.start({ root, target, planId })
      setStatus(next)
      setLines(next.lines.slice(-80))
    } catch (reason) {
      setError(cleanError(reason))
    } finally {
      setBusy(false)
    }
  }

  const stop = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const next = await window.smartide.demo.stop()
      if (next) setStatus(next)
    } catch (reason) {
      setError(cleanError(reason))
    } finally {
      setBusy(false)
    }
  }

  const open = async (): Promise<void> => {
    if (!status?.url) return
    setError(null)
    try {
      await window.smartide.demo.openUrl(status.url)
    } catch (reason) {
      setError(cleanError(reason))
    }
  }

  const exportBundle = async (): Promise<void> => {
    if (!root || busy || blocked) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const saved = await window.smartide.demo.exportBundle(root)
      if (saved) setNotice(`Saved ${saved.name}`)
    } catch (reason) {
      setError(cleanError(reason))
    } finally {
      setBusy(false)
    }
  }

  const current = status?.root === root ? status : null

  return (
    <div className={`demo-panel ${compact ? 'compact' : ''} ${active ? 'active' : ''}`}>
      <div className="demo-head">
        <span className="demo-title">Run demo</span>
        {recipe ? (
          <span className="demo-recipe" title={recipe.command}>
            {recipe.label}
            {recipe.port ? ` · port ${recipe.port}` : ''}
          </span>
        ) : root ? (
          <span className="demo-none">
            No docker-compose, Dockerfile, npm dev/start script or Python project detected
          </span>
        ) : null}
      </div>
      {blocked && (
        <div className="demo-hint">
          {planStatus !== 'done'
            ? 'Finish the plan before running the demo.'
            : 'Merge the plan into the main branch before running the demo.'}
        </div>
      )}
      <div className="demo-controls">
        <select
          value={target}
          onChange={(event) => setTarget(event.target.value === 'wsl' ? 'wsl' : 'local')}
          disabled={Boolean(active) || busy}
          aria-label="Demo runtime"
          title="Where to run the built app"
        >
          <option value="local">Local</option>
          <option value="wsl">WSL</option>
        </select>
        {active ? (
          <button className="ide-mini" onClick={() => void stop()} disabled={busy}>
            Stop demo
          </button>
        ) : (
          <button
            className="ide-mini primary"
            onClick={() => void start()}
            disabled={busy || !recipe || blocked}
            title={
              blocked
                ? 'Merge the completed plan first'
                : recipe
                  ? `${target === 'wsl' ? 'WSL' : 'Local'}: ${recipe.command}`
                  : 'Nothing runnable detected'
            }
          >
            {busy ? 'Starting…' : 'Run demo'}
          </button>
        )}
        {current?.url && (
          <button
            className="ide-mini"
            onClick={() => void open()}
            title={`Open ${current.url}`}
          >
            Open {current.url.replace(/^https?:\/\//, '')}
          </button>
        )}
        <button
          className="ide-mini"
          onClick={() => void exportBundle()}
          disabled={busy || blocked || !root}
          title="Save the merged tree as a zip (no .git, node_modules, .env secrets) for another laptop"
        >
          Save demo bundle
        </button>
      </div>
      {current && current.state !== 'idle' && (
        <div className={`demo-status ${current.state}`}>
          <span className="demo-state-dot" />
          {current.state === 'error'
            ? current.error || 'Demo failed.'
            : current.state === 'running'
              ? `Running (${current.target})${current.url ? ` — ${current.url}` : ''}`
              : current.state === 'starting'
                ? `Starting (${current.target})…`
                : current.state === 'stopped'
                  ? 'Stopped'
                  : current.state}
        </div>
      )}
      {error && <div className="demo-error">{error}</div>}
      {notice && <div className="demo-notice">{notice}</div>}
      {lines.length > 0 && (
        <pre className="demo-log">
          {lines.slice(compact ? -5 : -10).join('\n')}
        </pre>
      )}
    </div>
  )
}
