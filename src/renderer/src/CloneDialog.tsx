import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { CloudProvider, CloudRepo, SettingsStatus } from '../../shared/types'
import { cleanError } from './errors'

interface Props {
  onClose: () => void
  onCloned: (path: string, name: string) => void
}

export function CloneDialog({ onClose, onCloned }: Props): ReactElement {
  const [provider, setProvider] = useState<CloudProvider>('github')
  const [status, setStatus] = useState<SettingsStatus | null>(null)
  const [repos, setRepos] = useState<CloudRepo[]>([])
  const [reposError, setReposError] = useState<string | null>(null)
  const [loadingRepos, setLoadingRepos] = useState(false)
  const [filter, setFilter] = useState('')
  const [url, setUrl] = useState('')
  const [baseDir, setBaseDir] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const hasToken =
    provider === 'github'
      ? Boolean(status && status.githubTokenSource !== 'none')
      : Boolean(status && status.gitlabTokenSource !== 'none')

  useEffect(() => {
    let cancelled = false
    void window.smartide.settings
      .status()
      .then((next) => {
        if (!cancelled) setStatus(next)
      })
      .catch(() => undefined)
    void window.smartide.cloud
      .defaultDirectory()
      .then((dir) => {
        if (!cancelled) setBaseDir(dir)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const loadRepos = useCallback(
    async (target: CloudProvider): Promise<void> => {
      setLoadingRepos(true)
      setReposError(null)
      try {
        setRepos(await window.smartide.cloud.listRepos(target, ''))
      } catch (loadError) {
        setRepos([])
        setReposError(cleanError(loadError))
      } finally {
        setLoadingRepos(false)
      }
    },
    []
  )

  useEffect(() => {
    setRepos([])
    setReposError(null)
    if (!status) return
    const available =
      provider === 'github'
        ? status.githubTokenSource !== 'none'
        : status.gitlabTokenSource !== 'none'
    if (available) void loadRepos(provider)
  }, [provider, status, loadRepos])

  const chooseDir = async (): Promise<void> => {
    try {
      const picked = await window.smartide.cloud.pickDirectory()
      if (picked) setBaseDir(picked)
    } catch (pickError) {
      setError(cleanError(pickError))
    }
  }

  const clone = async (): Promise<void> => {
    if (!url.trim()) {
      setError('Pick a repository or paste a URL.')
      return
    }
    if (!baseDir.trim()) {
      setError('Choose a folder to clone into.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await window.smartide.cloud.cloneRepo(provider, url.trim(), baseDir.trim())
      if (!result.ok || !result.path) {
        throw new Error(result.error ?? 'Clone failed.')
      }
      onCloned(result.path, result.name ?? result.path)
    } catch (cloneError) {
      setError(cleanError(cloneError))
    } finally {
      setBusy(false)
    }
  }

  const needle = filter.trim().toLowerCase()
  const shown = needle
    ? repos.filter(
        (repo) =>
          repo.fullName.toLowerCase().includes(needle) ||
          repo.description.toLowerCase().includes(needle)
      )
    : repos

  return (
    <div className="scrim" onMouseDown={() => (busy ? undefined : onClose())}>
      <div className="sheet ide-sheet" onMouseDown={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <h2>Clone a repository</h2>
          <button className="ghost" onClick={onClose} disabled={busy}>
            Close
          </button>
        </div>

        <div className="segmented" role="group" aria-label="Repository host">
          <button
            type="button"
            className={provider === 'github' ? 'seg on' : 'seg'}
            aria-pressed={provider === 'github'}
            onClick={() => setProvider('github')}
            disabled={busy}
          >
            GitHub
          </button>
          <button
            type="button"
            className={provider === 'gitlab' ? 'seg on' : 'seg'}
            aria-pressed={provider === 'gitlab'}
            onClick={() => setProvider('gitlab')}
            disabled={busy}
          >
            GitLab
          </button>
        </div>

        {!hasToken && status && (
          <p className="hint">
            No {provider === 'github' ? 'GitHub' : 'GitLab'} token saved. Add one in the
            assistant&apos;s Settings to browse repositories; public URLs still clone fine.
          </p>
        )}

        {hasToken && (
          <>
            <label className="field">
              <span>Find a repository</span>
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Filter by name"
                spellCheck={false}
              />
            </label>
            <div className="repo-list">
              {loadingRepos && <p className="hint">Loading repositories…</p>}
              {!loadingRepos && reposError && <p className="hint warn">{reposError}</p>}
              {!loadingRepos && !reposError && shown.length === 0 && (
                <p className="hint">No repositories match.</p>
              )}
              {shown.map((repo) => (
                <button
                  key={repo.id}
                  type="button"
                  className={url === repo.url ? 'repo-row on' : 'repo-row'}
                  onClick={() => setUrl(repo.url)}
                  disabled={busy}
                >
                  <span className="repo-name">
                    {repo.fullName}
                    {repo.private && <span className="repo-private">private</span>}
                  </span>
                  {repo.description && <span className="repo-desc">{repo.description}</span>}
                </button>
              ))}
            </div>
            <div className="model-row">
              <button
                className="ghost"
                onClick={() => void loadRepos(provider)}
                disabled={busy || loadingRepos}
              >
                {loadingRepos ? 'Loading…' : 'Refresh list'}
              </button>
              <span className="hint">{repos.length} repositories</span>
            </div>
          </>
        )}

        <label className="field">
          <span>Repository URL or path</span>
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder={
              provider === 'github' ? 'owner/repo or https://github.com/owner/repo' : 'group/project or https://gitlab.com/group/project'
            }
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        <label className="field">
          <span>Clone into</span>
          <div className="path-row">
            <input value={baseDir} readOnly placeholder="Choose a folder" />
            <button type="button" className="ghost" onClick={() => void chooseDir()} disabled={busy}>
              Choose…
            </button>
          </div>
        </label>

        {error && <p className="hint warn">{error}</p>}

        <div className="sheet-foot">
          <span className="hint">Uses the git installed on this PC.</span>
          <button className="primary" onClick={() => void clone()} disabled={busy}>
            {busy ? 'Cloning…' : 'Clone'}
          </button>
        </div>
      </div>
    </div>
  )
}
