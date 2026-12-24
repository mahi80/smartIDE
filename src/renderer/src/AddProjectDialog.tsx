import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { CloudProvider, ProjectTree, SettingsStatus } from '../../shared/types'
import {
  CLOUD_PROVIDERS,
  cloudLabel,
  cloudProviderReady,
  cloudTokenSource
} from '../../shared/cloudHostCore'
import { cleanError } from './errors'

interface Props {
  onClose: () => void
  onOpened: (tree: ProjectTree, note: string) => void
}

type Mode = 'open' | 'new'

export function AddProjectDialog({ onClose, onOpened }: Props): ReactElement {
  const [mode, setMode] = useState<Mode>('open')
  const [status, setStatus] = useState<SettingsStatus | null>(null)
  const [parentDir, setParentDir] = useState('')
  const [name, setName] = useState('')
  const [initGit, setInitGit] = useState(true)
  const [copyOpen, setCopyOpen] = useState(false)
  const [openRepoName, setOpenRepoName] = useState('')
  const [openPrivate, setOpenPrivate] = useState(true)
  const [copyNew, setCopyNew] = useState(false)
  const [newRepoName, setNewRepoName] = useState('')
  const [newPrivate, setNewPrivate] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [publishProvider, setPublishProvider] = useState<CloudProvider>('github')
  const locked = busy
  const publishReady = cloudProviderReady(status, publishProvider)
  const publishLabel = cloudLabel(publishProvider)
  const publishTokenSource = cloudTokenSource(status, publishProvider)

  useEffect(() => {
    if (!status) return
    setPublishProvider((current) => {
      if (cloudProviderReady(status, current)) return current
      return CLOUD_PROVIDERS.find((provider) => cloudProviderReady(status, provider)) ?? current
    })
  }, [status])

  const publishUnavailableMessage = (what: string): string =>
    publishTokenSource === 'none'
      ? `Add a ${publishLabel} token in Settings to copy ${what} to ${publishLabel}.`
      : `Set your ${publishLabel} server URL in Settings to copy ${what} to ${publishLabel}.`

  useEffect(() => {
    let cancelled = false
    void window.smartide.settings
      .status()
      .then((next) => {
        if (!cancelled) setStatus(next)
      })
      .catch(() => undefined)
    void window.smartide
      .projectDefaultDir()
      .then((dir) => {
        if (!cancelled) setParentDir(dir)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !locked) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [locked, onClose])

  const chooseParent = async (): Promise<void> => {
    try {
      const picked = await window.smartide.cloud.pickDirectory()
      if (picked) setParentDir(picked)
    } catch (pickError) {
      setError(cleanError(pickError))
    }
  }

  const openExisting = async (): Promise<void> => {
    if (busy) return
    setError(null)
    if (copyOpen && !publishReady) {
      setError(publishUnavailableMessage('a folder'))
      return
    }
    setBusy(true)
    try {
      const tree = await window.smartide.openFolder()
      if (!tree) {
        setBusy(false)
        return
      }
      let note =
        tree.entries.length >= 3000
          ? `${tree.name} opened (list truncated at 3000 entries).`
          : `${tree.name} opened.`
      if (copyOpen) {
        try {
          const result = await window.smartide.cloud.createRepoFromFolder(
            tree.root,
            publishProvider,
            openRepoName.trim() || tree.name,
            openPrivate
          )
          note = `${note} ${result.message}`
        } catch (copyError) {
          note = `${note.replace(/\.$/, '')}, but copying to ${publishLabel} failed: ${cleanError(copyError)}`
        }
      }
      onOpened(tree, note)
    } catch (openError) {
      setError(cleanError(openError))
      setBusy(false)
    }
  }

  const createNew = async (): Promise<void> => {
    if (busy) return
    const projectName = name.trim()
    if (!projectName) {
      setError('Enter a name for the new project.')
      return
    }
    if (!parentDir.trim()) {
      setError('Choose a folder for the new project.')
      return
    }
    if (copyNew && !publishReady) {
      setError(publishUnavailableMessage('the new project'))
      return
    }
    setError(null)
    setBusy(true)
    try {
      const result = await window.smartide.createProject({
        parentDir: parentDir.trim(),
        name: projectName,
        initGit: initGit || copyNew,
        publish: copyNew
          ? {
              provider: publishProvider,
              repoName: newRepoName.trim() || projectName,
              isPrivate: newPrivate
            }
          : undefined
      })
      onOpened(result.tree, result.message)
    } catch (createError) {
      setError(cleanError(createError))
      setBusy(false)
    }
  }

  const switchMode = (next: Mode): void => {
    if (locked) return
    setMode(next)
    setError(null)
  }

  return (
    <div className="scrim" onMouseDown={() => (locked ? undefined : onClose())}>
      <div className="sheet ide-sheet" onMouseDown={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <h2>Add project</h2>
          <button className="ghost" onClick={onClose} disabled={locked}>
            Close
          </button>
        </div>

        <div className="segmented" role="tablist" aria-label="Add project mode">
          <button
            type="button"
            role="tab"
            className={mode === 'open' ? 'seg on' : 'seg'}
            aria-selected={mode === 'open'}
            onClick={() => switchMode('open')}
            disabled={locked}
          >
            Open folder
          </button>
          <button
            type="button"
            role="tab"
            className={mode === 'new' ? 'seg on' : 'seg'}
            aria-selected={mode === 'new'}
            onClick={() => switchMode('new')}
            disabled={locked}
          >
            New project
          </button>
        </div>

        {mode === 'open' ? (
          <>
            <p className="hint">
              Load an existing folder from this computer. Tick Copy to a Git host to create a new
              repository from its files and push them after loading.
            </p>
            <label className="repo-create-private">
              <input
                type="checkbox"
                checked={copyOpen}
                onChange={(event) => setCopyOpen(event.target.checked)}
                disabled={locked || !publishReady}
              />
              <span>Copy to {publishLabel}</span>
            </label>
            {status && !publishReady && (
              <p className="hint">
                {publishUnavailableMessage('folders')} Opening a local folder works without a
                token.
              </p>
            )}
            {status && (copyOpen || !publishReady) && (
              <div className="segmented" role="group" aria-label="Repository host">
                {CLOUD_PROVIDERS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={publishProvider === option ? 'seg on' : 'seg'}
                    aria-pressed={publishProvider === option}
                    onClick={() => setPublishProvider(option)}
                    disabled={locked}
                  >
                    {cloudLabel(option)}
                  </button>
                ))}
              </div>
            )}
            {copyOpen && (
              <>
                <label className="field">
                  <span>{publishLabel} repository name</span>
                  <input
                    value={openRepoName}
                    onChange={(event) => setOpenRepoName(event.target.value)}
                    placeholder="Same as the project folder"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={`${publishLabel} repository name`}
                    disabled={locked}
                  />
                </label>
                <label className="repo-create-private">
                  <input
                    type="checkbox"
                    checked={openPrivate}
                    onChange={(event) => setOpenPrivate(event.target.checked)}
                    disabled={locked}
                  />
                  <span>Private repository</span>
                </label>
              </>
            )}
            {error && <p className="hint warn">{error}</p>}
            <div className="sheet-foot">
              <span className="hint">
                {copyOpen
                  ? `Creates the ${publishLabel} repository, initializes Git if needed, commits all files and pushes. Uses the git installed on this PC and your saved token.`
                  : 'Loads the folder into SmartIDE. Uses the folder picker on this PC.'}
              </span>
              <button className="primary" onClick={() => void openExisting()} disabled={locked}>
                {busy ? 'Working…' : 'Choose folder & open'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="hint">
              Create a new project folder with a README, initialize Git and optionally copy it to
              a Git host.
            </p>
            <label className="field">
              <span>Project name</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="my-new-project"
                autoComplete="off"
                spellCheck={false}
                aria-label="Project name"
                disabled={locked}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !locked && name.trim() && parentDir.trim()) {
                    event.preventDefault()
                    void createNew()
                  }
                }}
              />
            </label>
            <label className="field">
              <span>Location</span>
              <div className="path-row">
                <input
                  value={parentDir}
                  readOnly
                  placeholder="Choose a folder"
                  aria-label="Project location"
                />
                <button
                  type="button"
                  className="ghost"
                  onClick={() => void chooseParent()}
                  disabled={locked}
                >
                  Choose…
                </button>
              </div>
            </label>
            <label className="repo-create-private">
              <input
                type="checkbox"
                checked={initGit || copyNew}
                onChange={(event) => setInitGit(event.target.checked)}
                disabled={locked || copyNew}
              />
              <span>Initialize Git repository</span>
            </label>
            <label className="repo-create-private">
              <input
                type="checkbox"
                checked={copyNew}
                onChange={(event) => setCopyNew(event.target.checked)}
                disabled={locked || !publishReady}
              />
              <span>Copy to {publishLabel}</span>
            </label>
            {status && !publishReady && (
              <p className="hint">
                {publishUnavailableMessage('the new project')} Local Git setup works without a
                token.
              </p>
            )}
            {status && (copyNew || !publishReady) && (
              <div className="segmented" role="group" aria-label="Repository host">
                {CLOUD_PROVIDERS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={publishProvider === option ? 'seg on' : 'seg'}
                    aria-pressed={publishProvider === option}
                    onClick={() => setPublishProvider(option)}
                    disabled={locked}
                  >
                    {cloudLabel(option)}
                  </button>
                ))}
              </div>
            )}
            {copyNew && (
              <>
                <label className="field">
                  <span>{publishLabel} repository name</span>
                  <input
                    value={newRepoName}
                    onChange={(event) => setNewRepoName(event.target.value)}
                    placeholder={name.trim() || 'Same as the project name'}
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={`${publishLabel} repository name`}
                    disabled={locked}
                  />
                </label>
                <label className="repo-create-private">
                  <input
                    type="checkbox"
                    checked={newPrivate}
                    onChange={(event) => setNewPrivate(event.target.checked)}
                    disabled={locked}
                  />
                  <span>Private repository</span>
                </label>
              </>
            )}
            {error && <p className="hint warn">{error}</p>}
            <div className="sheet-foot">
              <span className="hint">
                Creates {parentDir ? `${parentDir}/` : 'the folder '}
                {name.trim() || 'my-new-project'} with a README.md
                {initGit || copyNew ? ', initializes Git on main and makes the first commit' : ''}
                {copyNew ? `, then creates the ${publishLabel} repository and pushes it` : ''}.
              </span>
              <button
                className="primary"
                onClick={() => void createNew()}
                disabled={locked || !name.trim() || !parentDir.trim()}
              >
                {busy
                  ? 'Creating…'
                  : copyNew
                    ? `Create & copy to ${publishLabel}`
                    : 'Create project'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
