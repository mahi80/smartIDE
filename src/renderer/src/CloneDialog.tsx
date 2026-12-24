import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { CloudProvider, CloudRepo, SettingsStatus } from '../../shared/types'
import {
  CLOUD_PROVIDERS,
  cloudClonePlaceholder,
  cloudEnterpriseUrl,
  cloudLabel,
  cloudProviderReady,
  cloudTokenSource,
  isEnterpriseProvider
} from '../../shared/cloudHostCore'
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
  const [newOpen, setNewOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newPrivate, setNewPrivate] = useState(true)
  const [creating, setCreating] = useState(false)
  const locked = busy || creating

  const hasToken = cloudTokenSource(status, provider) !== 'none'
  const canBrowse = cloudProviderReady(status, provider)
  const enterpriseUrl = cloudEnterpriseUrl(status, provider)
  const label = cloudLabel(provider)
  const needsEnterpriseUrl = isEnterpriseProvider(provider) && !enterpriseUrl

  useEffect(() => {
    setNewOpen(false)
    setError(null)
  }, [provider])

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
      if (event.key === 'Escape' && !busy && !creating) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, creating, onClose])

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
    if (!status || !canBrowse) return
    void loadRepos(provider)
  }, [provider, status, canBrowse, loadRepos])

  const chooseDir = async (): Promise<void> => {
    try {
      const picked = await window.smartide.cloud.pickDirectory()
      if (picked) setBaseDir(picked)
    } catch (pickError) {
      setError(cleanError(pickError))
    }
  }

  const clone = async (targetUrl?: string): Promise<void> => {
    const repoUrl = (targetUrl ?? url).trim()
    if (!repoUrl) {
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
      const result = await window.smartide.cloud.cloneRepo(provider, repoUrl, baseDir.trim())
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

  const createRepo = async (): Promise<void> => {
    if (!newName.trim()) {
      setError('Enter a name for the new repository.')
      return
    }
    setCreating(true)
    setError(null)
    let repo: CloudRepo
    try {
      repo = await window.smartide.cloud.createRepo(provider, newName.trim(), newPrivate)
    } catch (createError) {
      setCreating(false)
      setError(cleanError(createError))
      return
    }
    setRepos((previous) => [repo, ...previous.filter((item) => item.id !== repo.id)])
    setFilter('')
    setUrl(repo.url)
    setNewOpen(false)
    setNewName('')
    setCreating(false)
    await clone(repo.url)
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
    <div className="scrim" onMouseDown={() => (locked ? undefined : onClose())}>
      <div className="sheet ide-sheet" onMouseDown={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <h2>Clone a repository</h2>
          <button className="ghost" onClick={onClose} disabled={locked}>
            Close
          </button>
        </div>

        <div className="segmented" role="group" aria-label="Repository host">
          {CLOUD_PROVIDERS.map((option) => (
            <button
              key={option}
              type="button"
              className={provider === option ? 'seg on' : 'seg'}
              aria-pressed={provider === option}
              onClick={() => setProvider(option)}
              disabled={locked}
            >
              {cloudLabel(option)}
            </button>
          ))}
        </div>

        {!canBrowse && status && (
          <p className="hint">
            {needsEnterpriseUrl
              ? hasToken
                ? `Set your ${label} server URL in Settings to browse or create repositories. Full repository URLs still clone with the git credentials saved on this PC.`
                : `Set your ${label} server URL and token in Settings to browse or create repositories. Full repository URLs still clone with the git credentials saved on this PC.`
              : `No ${label} token saved. Add one in Settings to browse repositories; public URLs still clone fine.`}
          </p>
        )}

        {canBrowse && (
          <>
            <label className="field">
              <span>Find a repository</span>
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Filter by name"
                spellCheck={false}
                disabled={locked}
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
                  disabled={locked}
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
                disabled={locked || loadingRepos}
              >
                {loadingRepos ? 'Loading…' : 'Refresh list'}
              </button>
              <button
                className="ghost"
                onClick={() => {
                  setNewOpen((value) => !value)
                  setError(null)
                }}
                disabled={locked}
              >
                {newOpen ? 'Close new repo' : 'New repository'}
              </button>
              <span className="hint">{repos.length} repositories</span>
            </div>
            {newOpen && (
              <div className="repo-create">
                <label className="field">
                  <span>New repository name</span>
                  <input
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                    placeholder={baseDir ? 'agentic-underwriting-demo' : 'new-repo-name'}
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="New repository name"
                    disabled={locked}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !locked && newName.trim()) {
                        event.preventDefault()
                        void createRepo()
                      }
                    }}
                  />
                </label>
                <label className="repo-create-private">
                  <input
                    type="checkbox"
                    checked={newPrivate}
                    onChange={(event) => setNewPrivate(event.target.checked)}
                    disabled={locked}
                  />
                  <span>Private</span>
                </label>
                <button
                  type="button"
                  className="primary"
                  onClick={() => void createRepo()}
                  disabled={locked || !newName.trim()}
                >
                  {creating ? 'Creating…' : 'Create & clone'}
                </button>
              </div>
            )}
          </>
        )}

        <label className="field">
          <span>Repository URL or path</span>
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder={cloudClonePlaceholder(provider)}
            autoComplete="off"
            spellCheck={false}
            disabled={locked}
          />
        </label>

        <label className="field">
          <span>Clone into</span>
          <div className="path-row">
            <input value={baseDir} readOnly placeholder="Choose a folder" />
            <button type="button" className="ghost" onClick={() => void chooseDir()} disabled={locked}>
              Choose…
            </button>
          </div>
        </label>

        {error && <p className="hint warn">{error}</p>}

        <div className="sheet-foot">
          <span className="hint">Uses the git installed on this PC.</span>
          <button className="primary" onClick={() => void clone()} disabled={locked}>
            {busy ? 'Cloning…' : creating ? 'Creating…' : 'Clone'}
          </button>
        </div>
      </div>
    </div>
  )
}
