import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  CloudProvider,
  GitActionResult,
  GitStatusInfo,
  SettingsStatus
} from '../../shared/types'
import {
  CLOUD_PROVIDERS,
  cloudEnterpriseUrl,
  cloudLabel,
  cloudProviderReady,
  cloudRequestLabel,
  cloudTokenSource
} from '../../shared/cloudHostCore'
import { cleanError } from './errors'

interface Props {
  projects: { root: string; name: string }[]
  initialRoot: string
  onClose: () => void
}

export function GitPanel({ projects, initialRoot, onClose }: Props): ReactElement {
  const [root, setRoot] = useState(initialRoot)
  const [status, setStatus] = useState<GitStatusInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [commitMessage, setCommitMessage] = useState('')
  const [branchDraft, setBranchDraft] = useState('')
  const [switchTo, setSwitchTo] = useState('')
  const [mergeTarget, setMergeTarget] = useState('main')
  const [prTitle, setPrTitle] = useState('')
  const [prBase, setPrBase] = useState('main')
  const [prUrl, setPrUrl] = useState<string | null>(null)
  const [cloud, setCloud] = useState<SettingsStatus | null>(null)
  const [repoProvider, setRepoProvider] = useState<CloudProvider>('github')
  const [repoName, setRepoName] = useState('')
  const [repoPrivate, setRepoPrivate] = useState(true)

  const anyCloudReady = CLOUD_PROVIDERS.some((provider) => cloudProviderReady(cloud, provider))
  const providerReady = cloudProviderReady(cloud, repoProvider)
  const providerLabel = cloudLabel(repoProvider)
  const providerTokenSource = cloudTokenSource(cloud, repoProvider)
  const hasEnterpriseHostConfigured = Boolean(
    cloud?.githubEnterpriseUrl || cloud?.gitlabEnterpriseUrl
  )

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setStatus(await window.smartide.git.status(root))
    } catch (statusError) {
      setError(cleanError(statusError))
    } finally {
      setLoading(false)
    }
  }, [root])

  useEffect(() => {
    setStatus(null)
    setLoading(true)
    void refresh()
  }, [refresh])

  useEffect(() => {
    let alive = true
    void window.smartide.settings
      .status()
      .then((next) => {
        if (alive) setCloud(next)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!cloud) return
    const readyProviders = CLOUD_PROVIDERS.filter((provider) =>
      cloudProviderReady(cloud, provider)
    )
    setRepoProvider((current) =>
      readyProviders.includes(current) ? current : (readyProviders[0] ?? 'github')
    )
  }, [cloud])

  useEffect(() => {
    const folder = root.split(/[\\/]/).filter(Boolean).pop()
    setRepoName(folder || 'new-repository')
  }, [root])

  useEffect(() => {
    if (!status?.isRepo) return
    setSwitchTo((current) => (status.branches.includes(current) ? current : status.branch))
  }, [status])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  const run = async (
    label: string,
    action: () => Promise<GitActionResult>
  ): Promise<void> => {
    if (busy) return
    setBusy(label)
    setError(null)
    setMessage(null)
    setPrUrl(null)
    try {
      const result = await action()
      setMessage(result.message)
    } catch (actionError) {
      setError(cleanError(actionError))
    } finally {
      setBusy(null)
      void refresh()
    }
  }

  const doCommit = (): Promise<void> =>
    run('commit', async () => {
      const result = await window.smartide.git.commit(root, commitMessage)
      setCommitMessage('')
      return result
    })

  const doCreateBranch = (): Promise<void> =>
    run('create', async () => {
      const result = await window.smartide.git.createBranch(root, branchDraft)
      setBranchDraft('')
      return result
    })

  const doMerge = (): Promise<void> => {
    if (!mergeTarget.trim()) return Promise.resolve()
    if (!window.confirm(`Merge ${mergeTarget.trim()} into the current branch?`)) {
      return Promise.resolve()
    }
    return run('merge', () => window.smartide.git.merge(root, mergeTarget.trim()))
  }

  const doRebase = (): Promise<void> => {
    if (!mergeTarget.trim()) return Promise.resolve()
    if (
      !window.confirm(
        `Rebase the current branch onto ${mergeTarget.trim()}? This rewrites local commits.`
      )
    ) {
      return Promise.resolve()
    }
    return run('rebase', () => window.smartide.git.rebase(root, mergeTarget.trim()))
  }

  const doPr = async (): Promise<void> => {
    if (!prTitle.trim()) {
      setError('Give the change a title first.')
      return
    }
    if (busy) return
    setBusy('pr')
    setError(null)
    setMessage(null)
    setPrUrl(null)
    try {
      const result = await window.smartide.git.createPullRequest(
        root,
        prTitle.trim(),
        prBase.trim() || 'main'
      )
      if (!result.ok) {
        setError(result.error ?? 'Could not open the request.')
      } else {
        setPrUrl(result.url ?? null)
        setMessage(`Opened ${result.url ?? 'the request'}.`)
      }
    } catch (prError) {
      setError(cleanError(prError))
    } finally {
      setBusy(null)
      void refresh()
    }
  }

  const doCreateRepo = async (): Promise<void> => {
    if (busy) return
    if (!repoName.trim()) {
      setError('Enter a name for the new repository.')
      return
    }
    setBusy('create-repo')
    setError(null)
    setMessage(null)
    setPrUrl(null)
    try {
      const result = await window.smartide.cloud.createRepoFromFolder(
        root,
        repoProvider,
        repoName.trim(),
        repoPrivate
      )
      setMessage(result.message)
    } catch (createError) {
      setError(cleanError(createError))
    } finally {
      setBusy(null)
      void refresh()
    }
  }

  const createRepoSection = (): ReactElement => {
    if (!anyCloudReady) {
      return (
        <p className="hint">
          Add a GitHub or GitLab token in Settings to create a new repository directly from this
          folder.
        </p>
      )
    }
    return (
      <div className="git-section">
        <span className="field-label">Create a new repository</span>
        <div className="segmented" role="group" aria-label="Repository host">
          {CLOUD_PROVIDERS.map((option) => (
            <button
              key={option}
              type="button"
              className={repoProvider === option ? 'seg on' : 'seg'}
              aria-pressed={repoProvider === option}
              onClick={() => setRepoProvider(option)}
              disabled={Boolean(busy)}
            >
              {cloudLabel(option)}
            </button>
          ))}
        </div>
        <label className="field">
          <span>Repository name</span>
          <input
            value={repoName}
            onChange={(event) => setRepoName(event.target.value)}
            placeholder="new-repo-name"
            autoComplete="off"
            spellCheck={false}
            aria-label="New repository name"
            disabled={Boolean(busy)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !busy && repoName.trim() && providerReady) {
                event.preventDefault()
                void doCreateRepo()
              }
            }}
          />
        </label>
        <div className="git-publish">
          <label className="repo-create-private">
            <input
              type="checkbox"
              checked={repoPrivate}
              onChange={(event) => setRepoPrivate(event.target.checked)}
              disabled={Boolean(busy)}
            />
            <span>Private</span>
          </label>
          <button
            type="button"
            className="primary"
            onClick={() => void doCreateRepo()}
            disabled={Boolean(busy) || !providerReady || !repoName.trim()}
          >
            {busy === 'create-repo' ? 'Creating…' : 'Create repo & push'}
          </button>
        </div>
        {!providerReady && cloud && (
          <p className="hint warn">
            {providerTokenSource === 'none'
              ? `Add a ${providerLabel} token in Settings to create on ${providerLabel}.`
              : `Set your ${providerLabel} server URL in Settings to create on ${providerLabel}.`}
          </p>
        )}
        <p className="hint">
          Creates it on {providerLabel}, initializes Git if needed, commits all files, sets origin
          and pushes. Uses your saved token.
        </p>
      </div>
    )
  }

  const requestLabel = cloudRequestLabel(status?.host ?? null)
  const copyPrUrl = prUrl ? (): void => void window.smartide.copy(prUrl) : undefined

  return (
    <div className="scrim" onMouseDown={() => (busy ? undefined : onClose())}>
      <div className="sheet ide-sheet" onMouseDown={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <h2>Git</h2>
          <button className="ghost" onClick={onClose} disabled={Boolean(busy)}>
            Close
          </button>
        </div>

        {projects.length > 1 && (
          <label className="field">
            <span>Project</span>
            <select
              value={root}
              onChange={(event) => setRoot(event.target.value)}
              disabled={Boolean(busy)}
            >
              {projects.map((project) => (
                <option key={project.root} value={project.root}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {loading && !status ? (
          <p className="hint">Reading repository…</p>
        ) : !status?.isRepo ? (
          <>
            <p className="hint warn">
              This folder is not a Git repository. Clone one from GitHub, GitHub Enterprise,
              GitLab or GitLab Enterprise, or run <code>git init</code> in it.
            </p>
            {createRepoSection()}
          </>
        ) : (
          <>
            <div className="git-branch-line">
              <span className="git-branch">{status.branch || 'unknown'}</span>
              {status.ahead > 0 && <span className="git-chip">↑ {status.ahead}</span>}
              {status.behind > 0 && <span className="git-chip">↓ {status.behind}</span>}
              <span className="hint git-remote" title={status.remote ?? undefined}>
                {status.remote ?? 'No origin remote'}
              </span>
              <button className="ghost" onClick={() => void refresh()} disabled={Boolean(busy)}>
                Refresh
              </button>
            </div>
            {!status.remote && createRepoSection()}

            <label className="field">
              <span>Commit message</span>
              <input
                value={commitMessage}
                onChange={(event) => setCommitMessage(event.target.value)}
                placeholder="Describe the change"
                disabled={Boolean(busy)}
              />
            </label>
            <p className="hint">Commit all stages every change in this folder.</p>

            <div className="git-sync">
              <button
                onClick={() => void doCommit()}
                disabled={Boolean(busy) || !commitMessage.trim()}
              >
                {busy === 'commit' ? 'Committing…' : 'Commit all'}
              </button>
              <button
                onClick={() => void run('push', () => window.smartide.git.push(root))}
                disabled={Boolean(busy) || !status.remote}
              >
                {busy === 'push' ? 'Pushing…' : 'Push'}
              </button>
              <button
                onClick={() => void run('pull', () => window.smartide.git.pull(root))}
                disabled={Boolean(busy) || !status.remote}
              >
                {busy === 'pull' ? 'Pulling…' : 'Pull'}
              </button>
            </div>

            <div className="git-changes">
              <div className="git-changes-head">
                <span>Changes</span>
                <span>{status.changes.length}</span>
              </div>
              {status.changes.length === 0 ? (
                <p className="hint">Working tree clean.</p>
              ) : (
                <div className="git-changes-list">
                  {status.changes.map((change) => (
                    <div key={`${change.status}:${change.path}`} className="git-change">
                      <span className={`git-kind ${change.status}`}>{change.status}</span>
                      <span className="git-file" title={change.path}>
                        {change.path}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="git-section">
              <span className="field-label">Branches</span>
              <div className="git-row">
                <select
                  value={switchTo}
                  onChange={(event) => setSwitchTo(event.target.value)}
                  disabled={Boolean(busy)}
                >
                  {status.branches.map((branch) => (
                    <option key={branch} value={branch}>
                      {branch}
                    </option>
                  ))}
                </select>
                <button
                  className="ghost"
                  onClick={() =>
                    void run('switch', () => window.smartide.git.checkout(root, switchTo))
                  }
                  disabled={Boolean(busy) || !switchTo || switchTo === status.branch}
                >
                  {busy === 'switch' ? 'Switching…' : 'Switch'}
                </button>
              </div>
              <div className="git-row">
                <input
                  value={branchDraft}
                  onChange={(event) => setBranchDraft(event.target.value)}
                  placeholder="new-branch-name"
                  disabled={Boolean(busy)}
                />
                <button
                  className="ghost"
                  onClick={() => void doCreateBranch()}
                  disabled={Boolean(busy) || !branchDraft.trim()}
                >
                  {busy === 'create' ? 'Creating…' : 'Create branch'}
                </button>
              </div>
            </div>

            <div className="git-section">
              <span className="field-label">Merge or rebase</span>
              <div className="git-row">
                <input
                  value={mergeTarget}
                  onChange={(event) => setMergeTarget(event.target.value)}
                  placeholder="branch to bring in"
                  list="git-branch-options"
                  disabled={Boolean(busy)}
                />
                <button
                  onClick={() => void doMerge()}
                  disabled={Boolean(busy) || !mergeTarget.trim()}
                >
                  {busy === 'merge' ? 'Merging…' : 'Merge'}
                </button>
                <button
                  className="ghost"
                  onClick={() => void doRebase()}
                  disabled={Boolean(busy) || !mergeTarget.trim()}
                >
                  {busy === 'rebase' ? 'Rebasing…' : 'Rebase'}
                </button>
              </div>
              <datalist id="git-branch-options">
                {status.branches.map((branch) => (
                  <option key={branch} value={branch} />
                ))}
              </datalist>
              <p className="hint">Merge brings the branch into the current one; rebase replays current commits on top of it.</p>
            </div>

            {status.host ? (
              <div className="git-section">
                <span className="field-label">Open a {requestLabel}</span>
                <div className="git-row">
                  <input
                    value={prTitle}
                    onChange={(event) => setPrTitle(event.target.value)}
                    placeholder="Title"
                    disabled={Boolean(busy)}
                  />
                  <input
                    className="git-base"
                    value={prBase}
                    onChange={(event) => setPrBase(event.target.value)}
                    placeholder="base"
                    disabled={Boolean(busy)}
                  />
                  <button
                    className="primary"
                    onClick={() => void doPr()}
                    disabled={Boolean(busy) || !prTitle.trim()}
                  >
                    {busy === 'pr' ? 'Opening…' : `Open ${requestLabel}`}
                  </button>
                </div>
                <p className="hint">
                  Pushes nothing itself: the branch must be pushed first. Target defaults to{' '}
                  {prBase.trim() || 'main'} on {cloudLabel(status.host)}.
                </p>
                {prUrl && (
                  <div className="git-row">
                    <button className="ghost" onClick={() => void window.smartide.cloud.openUrl(prUrl)}>
                      Open in browser
                    </button>
                    <button className="ghost" onClick={copyPrUrl}>
                      Copy link
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <p className="hint">
                Set origin to a GitHub or GitLab repository to open {requestLabel}s here.
              </p>
            )}

            {status.remote && !status.host && (
              <p className="hint">
                {hasEnterpriseHostConfigured
                  ? 'Only github.com, gitlab.com and your configured enterprise host get API actions.'
                  : 'Only github.com and gitlab.com remotes get API actions.'}
              </p>
            )}
          </>
        )}

        {error && <p className="hint warn">{error}</p>}
        {message && <p className="hint">{message}</p>}
      </div>
    </div>
  )
}
