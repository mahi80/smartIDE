import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  CollabState,
  LicenseStatus,
  ModelOption,
  PhonePairing,
  PhoneStatus,
  Provider,
  RuntimeKind,
  SettingsStatus,
  UpdateStatus,
  WslStatus
} from '../../shared/types'
import { cleanError } from './errors'
import { IS_MAC, IS_WIN, MOD_ALT } from './platform'

interface Props {
  status: SettingsStatus | null
  onClose: () => void
  onStatus: (status: SettingsStatus) => void
}

const KEY_HINTS: Record<SettingsStatus['keySource'], string> = {
  env: 'Using ANTHROPIC_API_KEY from the environment. It overrides any saved key.',
  stored: 'A key is saved and encrypted for this user account.',
  none: 'No key set yet.'
}

const GROQ_HINTS: Record<SettingsStatus['groqKeySource'], string> = {
  env: 'Using GROQ_API_KEY from the environment. It overrides any saved key.',
  stored: 'Groq fallback is saved and encrypted for this user account.',
  none: 'Optional. Local Whisper runs first; Groq transcribes only if the local model fails.'
}

const OPENROUTER_HINTS: Record<SettingsStatus['openRouterKeySource'], string> = {
  env: 'Using OPENROUTER_API_KEY from the environment. It overrides any saved key.',
  stored: 'OpenRouter fallback is saved and encrypted for this user account.',
  none:
    'Optional. If a Claude request fails — or no Anthropic key is set — answers are retried through OpenRouter (openrouter/auto).'
}

const GITHUB_HINTS: Record<SettingsStatus['githubTokenSource'], string> = {
  env: 'Using GITHUB_TOKEN from the environment. It overrides any saved token.',
  stored: 'A GitHub token is saved and encrypted for this user account.',
  none: 'Optional. Needed to browse and clone private repos, push, and open pull requests.'
}

const GITLAB_HINTS: Record<SettingsStatus['gitlabTokenSource'], string> = {
  env: 'Using GITLAB_TOKEN from the environment. It overrides any saved token.',
  stored: 'A GitLab token is saved and encrypted for this user account.',
  none: 'Optional. Needed to browse and clone private projects, push, and open merge requests.'
}

const PG_HINTS: Record<SettingsStatus['pgUrlSource'], string> = {
  env: 'Using SMARTIDE_PG_URL from the environment. It overrides any saved URL.',
  stored:
    'A PostgreSQL URL is saved and encrypted on this device. Plans checkpoint to it when it is reachable, with a local file as fallback.',
  none: 'Optional. Without PostgreSQL, plan checkpoints are kept in a local file under the app data folder.'
}

const PROVIDER_HINTS: Record<Provider, string> = {
  anthropic:
    'Claude models are read from your Anthropic key. The key stays encrypted on this device.',
  qoder:
    'Runs through the Qoder CLI signed in on this device, using your Qoder plan. No Anthropic key is needed.',
  'claude-cli':
    'Runs through the Claude Code CLI signed in with your Claude subscription seat. No Anthropic key is needed.'
}

function readStoredRoots(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem('smartide.projects') ?? '[]') as unknown
    return Array.isArray(parsed)
      ? parsed.filter((root): root is string => typeof root === 'string' && root.length > 0)
      : []
  } catch {
    return []
  }
}

function formatExpiry(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export function SettingsPanel({ status, onClose, onStatus }: Props): ReactElement {
  const [keyDraft, setKeyDraft] = useState('')
  const [openRouterDraft, setOpenRouterDraft] = useState('')
  const [groqDraft, setGroqDraft] = useState('')
  const [githubDraft, setGithubDraft] = useState('')
  const [gitlabDraft, setGitlabDraft] = useState('')
  const [pgDraft, setPgDraft] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [provider, setProvider] = useState<Provider>('anthropic')
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [selectedModel, setSelectedModel] = useState('')
  const [phone, setPhone] = useState<PhoneStatus | null>(null)
  const [pairing, setPairing] = useState<PhonePairing | null>(null)
  const [pairingBusy, setPairingBusy] = useState(false)
  const [collab, setCollab] = useState<CollabState>({ role: 'none' })
  const [collabBusy, setCollabBusy] = useState(false)
  const [collabError, setCollabError] = useState<string | null>(null)
  const [collabCopied, setCollabCopied] = useState(false)
  const [inviteDraft, setInviteDraft] = useState('')
  const [nameDraft, setNameDraft] = useState('Guest')
  const [roots, setRoots] = useState<string[]>(readStoredRoots)
  const [license, setLicense] = useState<LicenseStatus | null>(null)
  const [licenseKey, setLicenseKey] = useState('')
  const [licenseBusy, setLicenseBusy] = useState(false)
  const [licenseMessage, setLicenseMessage] = useState<string | null>(null)
  const [licenseCopied, setLicenseCopied] = useState(false)
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updateMessage, setUpdateMessage] = useState<string | null>(null)
  const [runtime, setRuntime] = useState<RuntimeKind>('host')
  const [distro, setDistro] = useState('')
  const [wsl, setWsl] = useState<WslStatus | null>(null)
  const [wslBusy, setWslBusy] = useState(false)
  const [clickThrough, setClickThrough] = useState(false)
  const [teamLead, setTeamLead] = useState(true)
  const copiedTimer = useRef<number | null>(null)

  useEffect(() => {
    let alive = true
    void window.smartide
      .updateStatus()
      .then((next) => {
        if (alive) setUpdate(next)
      })
      .catch(() => undefined)
    const off = window.smartide.onUpdateStatus((next) => setUpdate(next))
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.smartide
      .licenseStatus()
      .then((next) => {
        if (alive) setLicense(next)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    let alive = true
    void window.smartide.collab
      .status()
      .then((state) => {
        if (alive) setCollab(state)
      })
      .catch(() => undefined)
    const off = window.smartide.collab.onUpdate((update) => setCollab(update.state))
    return () => {
      alive = false
      off()
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current)
    }
  }, [])

  useEffect(() => {
    let alive = true
    const refresh = async (): Promise<void> => {
      try {
        const next = await window.smartide.phone.status()
        if (alive) setPhone(next)
      } catch {
        // the bridge is optional; keep the rest of Settings usable
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])

  const activeProvider = status?.provider

  useEffect(() => {
    if (!status) return
    setProvider(status.provider)
    setSelectedModel(
      status.provider === 'qoder'
        ? status.qoderModel
        : status.provider === 'claude-cli'
          ? status.claudeModel
          : status.model
    )
    setRuntime(status.runtime)
    setDistro(status.wslDistro)
    setClickThrough(status.overlayClickThrough)
    setTeamLead(status.teamLeadReview)
  }, [status])

  useEffect(() => window.smartide.onIgnoreMouse((ignored) => setClickThrough(ignored)), [])

  const chooseClickThrough = async (next: boolean): Promise<void> => {
    if (next === clickThrough) return
    try {
      const applied = await window.smartide.toggleClickThrough()
      setClickThrough(applied)
      if (status) onStatus({ ...status, overlayClickThrough: applied })
    } catch (error) {
      setMessage(cleanError(error))
    }
  }

  const chooseTeamLead = async (next: boolean): Promise<void> => {
    if (next === teamLead) return
    try {
      const result = await window.smartide.settings.saveTeamLead(next)
      if (!result.ok) {
        setMessage(result.error ?? 'Could not save the team lead setting.')
        return
      }
      setTeamLead(result.status.teamLeadReview)
      onStatus(result.status)
    } catch (error) {
      setMessage(cleanError(error))
    }
  }

  const refreshWsl = useCallback(async (): Promise<void> => {
    setWslBusy(true)
    try {
      const next = await window.smartide.wslStatus()
      setWsl(next)
      if (next.defaultDistro) {
        setDistro((current) => current || next.defaultDistro || '')
      }
    } catch (error) {
      setWsl({
        supported: false,
        available: false,
        distros: [],
        defaultDistro: null,
        error: cleanError(error)
      })
    } finally {
      setWslBusy(false)
    }
  }, [])

  useEffect(() => {
    if (!IS_WIN) return
    void refreshWsl()
  }, [refreshWsl])

  const loadModels = useCallback(async (target: Provider, refresh = false): Promise<void> => {
    setModelsLoading(true)
    setModelsError(null)
    try {
      const result = await window.smartide.settings.listModels(target, refresh)
      setModels(result.models)
      if (!result.ok) setModelsError(result.error ?? 'Could not load models.')
    } catch (error) {
      setModelsError(error instanceof Error ? error.message : String(error))
    } finally {
      setModelsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!activeProvider) return
    void loadModels(activeProvider)
  }, [activeProvider, loadModels])

  const saveKey = async (): Promise<void> => {
    if (!keyDraft.trim()) {
      setMessage('Paste a key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveKey(keyDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setKeyDraft('')
      setMessage('Key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the key.')
    }
  }

  const saveOpenRouter = async (): Promise<void> => {
    if (!openRouterDraft.trim()) {
      setMessage('Paste an OpenRouter key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveOpenRouterKey(openRouterDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setOpenRouterDraft('')
      setMessage('OpenRouter fallback key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the OpenRouter key.')
    }
  }

  const saveGroq = async (): Promise<void> => {
    if (!groqDraft.trim()) {
      setMessage('Paste a Groq key first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveGroqKey(groqDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setGroqDraft('')
      setMessage('Groq fallback key encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the Groq key.')
    }
  }

  const saveGithub = async (): Promise<void> => {
    if (!githubDraft.trim()) {
      setMessage('Paste a GitHub token first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveGithubToken(githubDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setGithubDraft('')
      setMessage('GitHub token encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the GitHub token.')
    }
  }

  const saveGitlab = async (): Promise<void> => {
    if (!gitlabDraft.trim()) {
      setMessage('Paste a GitLab token first.')
      return
    }
    setSaving(true)
    const result = await window.smartide.settings.saveGitlabToken(gitlabDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setGitlabDraft('')
      setMessage('GitLab token encrypted and saved.')
    } else {
      setMessage(result.error ?? 'Could not save the GitLab token.')
    }
  }

  const savePg = async (): Promise<void> => {
    setSaving(true)
    const result = await window.smartide.settings.savePgUrl(pgDraft)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setPgDraft('')
      setMessage(
        result.status.pgUrlSource === 'none'
          ? 'PostgreSQL URL cleared. Plans use local file checkpoints.'
          : 'PostgreSQL URL encrypted and saved.'
      )
    } else {
      setMessage(result.error ?? 'Could not save the PostgreSQL URL.')
    }
  }

  const chooseProvider = async (next: Provider): Promise<void> => {
    if (saving || next === provider) return
    setSaving(true)
    const result = await window.smartide.settings.saveProvider(next)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setMessage(
        next === 'qoder'
          ? 'Using the Qoder CLI.'
          : next === 'claude-cli'
            ? 'Using the Claude Code CLI.'
            : 'Using the Claude API.'
      )
    } else {
      setMessage(result.error ?? 'Could not switch providers.')
    }
  }

  const openLogs = async (): Promise<void> => {
    const error = await window.smartide.openLogs()
    if (error) setMessage(`Could not open the logs folder: ${error}`)
  }

  const showPairing = async (): Promise<void> => {
    setPairingBusy(true)
    try {
      setPairing(await window.smartide.phone.pairing())
    } catch (error) {
      setPairing({
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setPairingBusy(false)
    }
  }

  const startShare = async (): Promise<void> => {
    const current = readStoredRoots()
    setRoots(current)
    if (!current.length) {
      setCollabError('Open a project folder in the IDE first.')
      return
    }
    setCollabBusy(true)
    setCollabError(null)
    try {
      const result = await window.smartide.collab.startShare(current)
      setCollab(result.state)
      if (!result.ok) setCollabError(result.error ?? 'Could not start sharing.')
    } catch (error) {
      setCollabError(cleanError(error))
    } finally {
      setCollabBusy(false)
    }
  }

  const stopShare = async (): Promise<void> => {
    setCollabBusy(true)
    setCollabError(null)
    try {
      const result = await window.smartide.collab.stopShare()
      setCollab(result.state)
      if (!result.ok) setCollabError(result.error ?? 'Could not stop sharing.')
    } catch (error) {
      setCollabError(cleanError(error))
    } finally {
      setCollabBusy(false)
    }
  }

  const joinSession = async (): Promise<void> => {
    if (!inviteDraft.trim()) {
      setCollabError('Paste the invite link first.')
      return
    }
    setCollabBusy(true)
    setCollabError(null)
    try {
      const result = await window.smartide.collab.join(inviteDraft.trim(), nameDraft.trim() || 'Guest')
      setCollab(result.state)
      if (!result.ok) setCollabError(result.error ?? 'Could not join the session.')
    } catch (error) {
      setCollabError(cleanError(error))
    } finally {
      setCollabBusy(false)
    }
  }

  const leaveSession = async (): Promise<void> => {
    setCollabBusy(true)
    setCollabError(null)
    try {
      const result = await window.smartide.collab.leave()
      setCollab(result.state)
      if (!result.ok) setCollabError(result.error ?? 'Could not leave the session.')
    } catch (error) {
      setCollabError(cleanError(error))
    } finally {
      setCollabBusy(false)
    }
  }

  const copyInvite = (invite: string): void => {
    void window.smartide.copy(invite)
    setCollabCopied(true)
    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current)
    copiedTimer.current = window.setTimeout(() => setCollabCopied(false), 1800)
  }

  const chooseModel = async (modelId: string): Promise<void> => {
    if (!modelId || saving) return
    setSelectedModel(modelId)
    setSaving(true)
    const result = await window.smartide.settings.saveModel(modelId, provider)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setMessage('Model saved.')
    } else {
      setMessage(result.error ?? 'Could not save the model.')
      if (status) {
        setSelectedModel(
          provider === 'qoder'
            ? status.qoderModel
            : provider === 'claude-cli'
              ? status.claudeModel
              : status.model
        )
      }
    }
  }

  const chooseRuntime = async (next: RuntimeKind, nextDistro?: string): Promise<void> => {
    if (saving) return
    const targetDistro = nextDistro ?? distro ?? wsl?.defaultDistro ?? ''
    if (next === runtime && targetDistro === (status?.wslDistro ?? '')) return
    setSaving(true)
    const result = await window.smartide.settings.saveRuntime(next, targetDistro)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setRuntime(result.status.runtime)
      setDistro(result.status.wslDistro)
      setMessage(
        next === 'wsl'
          ? `Terminal and Python now run in WSL (${result.status.wslDistro}); the kernel was restarted. Reopen the terminal to apply.`
          : 'Terminal and Python run on Windows again; the kernel was restarted. Reopen the terminal to apply.'
      )
    } else {
      setMessage(result.error ?? 'Could not switch runtimes.')
    }
  }

  const options =
    selectedModel && !models.some((model) => model.id === selectedModel)
      ? [{ id: selectedModel, displayName: `${selectedModel} (current)` }, ...models]
      : models

  const activateLicence = async (): Promise<void> => {
    setLicenseBusy(true)
    setLicenseMessage(null)
    try {
      const result = await window.smartide.activateLicense(licenseKey)
      setLicense(result.status)
      if (result.ok) {
        setLicenseKey('')
        setLicenseMessage('Licence activated on this machine.')
      } else {
        setLicenseMessage(result.error ?? 'That licence key could not be activated.')
      }
    } catch (error) {
      setLicenseMessage(cleanError(error))
    } finally {
      setLicenseBusy(false)
    }
  }

  const copyLicenceId = async (): Promise<void> => {
    if (!license) return
    try {
      await window.smartide.copy(license.machineId)
      setLicenseCopied(true)
      window.setTimeout(() => setLicenseCopied(false), 1500)
    } catch {
      setLicenseMessage('Could not copy the Machine ID.')
    }
  }

  const checkUpdates = async (): Promise<void> => {
    setUpdateBusy(true)
    setUpdateMessage(null)
    try {
      setUpdate(await window.smartide.checkForUpdates())
    } catch (error) {
      setUpdateMessage(cleanError(error))
    } finally {
      setUpdateBusy(false)
    }
  }

  const applyUpdate = async (): Promise<void> => {
    try {
      setUpdate(await window.smartide.installUpdate())
    } catch (error) {
      setUpdateMessage(cleanError(error))
    }
  }

  const updateLine = (state: UpdateStatus | null): string => {
    if (!state) return 'Checking…'
    if (state.state === 'checking') return 'Checking for updates…'
    if (state.state === 'current') return `You are on the latest version (v${state.currentVersion}).`
    if (state.state === 'available') return `Version ${state.latestVersion} is available.`
    if (state.state === 'downloading') {
      return `Downloading v${state.latestVersion ?? ''}… ${state.percent ?? 0}%`
    }
    if (state.state === 'ready') return `Version ${state.latestVersion} is ready.`
    if (state.state === 'error') return `Update check failed: ${state.error ?? 'unknown error'}`
    if (state.state === 'unsupported') return 'In-app updates run in the installed app.'
    return `Current version v${state.currentVersion}.`
  }

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="sheet" onMouseDown={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <h2>Settings</h2>
          <button className="ghost" onClick={onClose} aria-label="Close settings">
            Close
          </button>
        </div>

        <span className="field-label">Licence</span>
        {!license ? (
          <p className="hint">Checking…</p>
        ) : (
          <>
            <p className={`license-status ${license.state}`}>
              {license.state === 'licensed'
                ? 'Licensed on this machine.'
                : license.state === 'expired'
                  ? 'The 3-month free trial has ended.'
                  : `Free trial · ${license.daysLeft} day${license.daysLeft === 1 ? '' : 's'} left`}
            </p>
            <div className="license-id-row">
              <code className="license-id">{license.machineId}</code>
              <button className="ghost" onClick={() => void copyLicenceId()} disabled={licenseBusy}>
                {licenseCopied ? 'Copied' : 'Copy ID'}
              </button>
            </div>
            {license.state !== 'licensed' && (
              <>
                <label className="field">
                  <span>Licence key</span>
                  <input
                    value={licenseKey}
                    onChange={(event) => setLicenseKey(event.target.value)}
                    placeholder="SMARTIDE-…"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <button
                  className="primary wide"
                  onClick={() => void activateLicence()}
                  disabled={licenseBusy || !licenseKey.trim()}
                >
                  {licenseBusy ? 'Activating…' : 'Activate licence'}
                </button>
                {license.buyUrl && (
                  <button
                    className="ghost wide"
                    onClick={() => void window.smartide.cloud.openUrl(license.buyUrl!)}
                    disabled={licenseBusy}
                  >
                    Buy a licence — $20
                  </button>
                )}
                <p className="hint">
                  One key per machine. Send the Machine ID above to the seller; the $20 key is
                  bound to it.
                </p>
              </>
            )}
            {licenseMessage && <p className="hint">{licenseMessage}</p>}
          </>
        )}

        <span className="field-label">Updates</span>
        <p className="hint">{updateLine(update)}</p>
        {update?.state === 'ready' ? (
          <button className="primary wide" onClick={() => void applyUpdate()}>
            Restart and install v{update.latestVersion}
          </button>
        ) : update?.state === 'available' && !update.canAutoInstall ? (
          <button className="primary wide" onClick={() => void applyUpdate()}>
            Download v{update.latestVersion}
          </button>
        ) : update?.state === 'downloading' ? (
          <button className="ghost wide" disabled>
            {`Downloading ${update.percent ?? 0}%…`}
          </button>
        ) : (
          <button
            className="ghost wide"
            onClick={() => void checkUpdates()}
            disabled={updateBusy || update?.state === 'checking'}
          >
            {updateBusy || update?.state === 'checking' ? 'Checking…' : 'Check for updates'}
          </button>
        )}
        {updateMessage && <p className="hint">{updateMessage}</p>}

        <span className="field-label">Overlay window</span>
        <div className="segmented" role="group" aria-label="Overlay mouse mode">
          <button
            type="button"
            className={clickThrough ? 'seg' : 'seg on'}
            aria-pressed={!clickThrough}
            onClick={() => void chooseClickThrough(false)}
          >
            Interactive
          </button>
          <button
            type="button"
            className={clickThrough ? 'seg on' : 'seg'}
            aria-pressed={clickThrough}
            onClick={() => void chooseClickThrough(true)}
          >
            Click-through
          </button>
        </div>
        <p className="hint">
          {`Click-through lets clicks reach the editor under the floating overlay and is saved across restarts; ${MOD_ALT}+M toggles it anywhere. The overlay is hidden from screen recording on Windows and macOS, and stays visible in Remote Desktop sessions so remote operators can see it.`}
        </p>

        <span className="field-label">Team lead review</span>
        <div className="segmented" role="group" aria-label="Team lead review">
          <button
            type="button"
            className={teamLead ? 'seg on' : 'seg'}
            aria-pressed={teamLead}
            onClick={() => void chooseTeamLead(true)}
          >
            On (default)
          </button>
          <button
            type="button"
            className={teamLead ? 'seg' : 'seg on'}
            aria-pressed={!teamLead}
            onClick={() => void chooseTeamLead(false)}
          >
            Off
          </button>
        </div>
        <p className="hint">
          After every finished run and completed plan, a team lead agent reviews the diff by
          default: it checks the project's ADRs and conventions, blast radius across callers,
          configs and tests, and impact on other code, fixes what breaks the rules, and re-runs
          the checks. It appears as a “lead” run in the runs dock; merge the reviewed run and its
          fixes come along.
        </p>

        <span className="field-label">Backend</span>
        <div className="segmented" role="group" aria-label="Backend">
          <button
            type="button"
            className={provider === 'anthropic' ? 'seg on' : 'seg'}
            aria-pressed={provider === 'anthropic'}
            onClick={() => void chooseProvider('anthropic')}
            disabled={saving}
          >
            Claude API
          </button>
          <button
            type="button"
            className={provider === 'qoder' ? 'seg on' : 'seg'}
            aria-pressed={provider === 'qoder'}
            onClick={() => void chooseProvider('qoder')}
            disabled={saving}
          >
            Qoder CLI
          </button>
          <button
            type="button"
            className={provider === 'claude-cli' ? 'seg on' : 'seg'}
            aria-pressed={provider === 'claude-cli'}
            onClick={() => void chooseProvider('claude-cli')}
            disabled={saving}
          >
            Claude CLI
          </button>
        </div>
        <p className="hint">{PROVIDER_HINTS[provider]}</p>
        {provider === 'claude-cli' && status && !status.claudeCliAvailable && (
          <p className="hint warn">
            Claude Code CLI not found on this machine. Install it, run "claude" once to sign in
            with the subscription seat, then reopen Settings.
          </p>
        )}

        <label className="field">
          <span>Model</span>
          <select
            value={selectedModel}
            onChange={(event) => void chooseModel(event.target.value)}
            disabled={saving || modelsLoading || options.length === 0}
          >
            {options.length === 0 && <option value="">{modelsLoading ? 'Loading…' : 'No models'}</option>}
            {options.map((model) => (
              <option key={model.id} value={model.id}>
                {model.displayName}
              </option>
            ))}
          </select>
        </label>
        <div className="model-row">
          <button
            className="ghost"
            onClick={() => void loadModels(provider, true)}
            disabled={saving || modelsLoading}
          >
            {modelsLoading ? 'Loading models…' : 'Refresh models'}
          </button>
          <span className="hint">
            {modelsLoading
              ? provider === 'qoder'
                ? 'Reading your Qoder account…'
                : provider === 'claude-cli'
                  ? 'Using Claude Code model aliases…'
                  : 'Reading your Anthropic account…'
              : `${models.length} available`}
          </span>
        </div>
        {modelsError && <p className="hint warn">{modelsError}</p>}

        <label className="field">
          <span>Anthropic API key</span>
          <input
            type="password"
            value={keyDraft}
            onChange={(event) => setKeyDraft(event.target.value)}
            placeholder={status?.hasKey ? 'Paste a new key to replace the saved one' : 'sk-ant-...'}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="hint">{status ? KEY_HINTS[status.keySource] : 'Checking…'}</p>
        <button className="primary wide" onClick={saveKey} disabled={saving}>
          Save key
        </button>

        <label className="field">
          <span>OpenRouter API key — answer fallback</span>
          <input
            type="password"
            value={openRouterDraft}
            onChange={(event) => setOpenRouterDraft(event.target.value)}
            placeholder={
              status && status.openRouterKeySource !== 'none'
                ? 'Paste a new key to replace the saved one'
                : 'sk-or-...'
            }
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="hint">{status ? OPENROUTER_HINTS[status.openRouterKeySource] : 'Checking…'}</p>
        <button className="ghost wide" onClick={saveOpenRouter} disabled={saving}>
          Save OpenRouter key
        </button>

        <label className="field">
          <span>Groq API key — speech-to-text fallback</span>
          <input
            type="password"
            value={groqDraft}
            onChange={(event) => setGroqDraft(event.target.value)}
            placeholder={
              status && status.groqKeySource !== 'none'
                ? 'Paste a new key to replace the saved one'
                : 'gsk_...'
            }
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="hint">{status ? GROQ_HINTS[status.groqKeySource] : 'Checking…'}</p>
        <button className="ghost wide" onClick={saveGroq} disabled={saving}>
          Save Groq key
        </button>

        <label className="field">
          <span>GitHub token — repos, push and pull requests</span>
          <input
            type="password"
            value={githubDraft}
            onChange={(event) => setGithubDraft(event.target.value)}
            placeholder={
              status && status.githubTokenSource !== 'none'
                ? 'Paste a new token to replace the saved one'
                : 'ghp_… or github_pat_…'
            }
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="hint">{status ? GITHUB_HINTS[status.githubTokenSource] : 'Checking…'}</p>
        <button className="ghost wide" onClick={saveGithub} disabled={saving}>
          Save GitHub token
        </button>

        <label className="field">
          <span>GitLab token — projects, push and merge requests</span>
          <input
            type="password"
            value={gitlabDraft}
            onChange={(event) => setGitlabDraft(event.target.value)}
            placeholder={
              status && status.gitlabTokenSource !== 'none'
                ? 'Paste a new token to replace the saved one'
                : 'glpat-…'
            }
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="hint">{status ? GITLAB_HINTS[status.gitlabTokenSource] : 'Checking…'}</p>
        <button className="ghost wide" onClick={saveGitlab} disabled={saving}>
          Save GitLab token
        </button>

        <label className="field">
          <span>PostgreSQL URL — plan checkpoints for the orchestrator</span>
          <input
            type="password"
            value={pgDraft}
            onChange={(event) => setPgDraft(event.target.value)}
            placeholder={
              status && status.pgUrlSource !== 'none'
                ? 'Paste a new URL to replace the saved one, or clear to use file checkpoints'
                : 'postgres://user:pass@localhost:5432/smartide'
            }
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <p className="hint">{status ? PG_HINTS[status.pgUrlSource] : 'Checking…'}</p>
        <button className="ghost wide" onClick={() => void savePg()} disabled={saving}>
          Save PostgreSQL URL
        </button>

        <span className="field-label">Live sharing — internet workspace</span>
        {collab.role === 'host' && collab.host ? (
          <>
            <label className="field">
              <span>Invite link for other developers</span>
              <div className="path-row">
                <input
                  value={collab.host.invite}
                  readOnly
                  spellCheck={false}
                  onFocus={(event) => event.target.select()}
                />
                <button
                  type="button"
                  className="ghost"
                  onClick={() => copyInvite(collab.host?.invite ?? '')}
                  disabled={collabBusy}
                >
                  {collabCopied ? 'Copied' : 'Copy'}
                </button>
              </div>
            </label>
            <p className="hint">
              {`Public address: ${collab.host.url} · invite expires at ${formatExpiry(collab.host.expiresAt)}. Guests paste it in their own SmartIDE.`}
            </p>
            <div className="collab-guests">
              <span className="collab-guests-title">
                {collab.host.guests.length
                  ? `${collab.host.guests.length} connected`
                  : 'No one connected yet'}
              </span>
              {collab.host.guests.map((person) => (
                <span key={person.id} className="collab-guest">
                  {person.name}
                </span>
              ))}
            </div>
            {collabError && <p className="hint warn">{collabError}</p>}
            <button className="ghost wide" onClick={() => void stopShare()} disabled={collabBusy}>
              {collabBusy ? 'Stopping…' : 'Stop sharing'}
            </button>
          </>
        ) : collab.role === 'guest' && collab.guest ? (
          <>
            <p className="hint">
              {collab.guest.reconnecting
                ? `Connection lost. Reconnecting to ${collab.guest.url} — retries continue automatically for about a minute.`
                : `Connected to ${collab.guest.url}. Opened files read and save straight to the host's workspace. The repository chat also runs on the host with its API key; the terminal and git panel stay host-only.`}
            </p>
            {collabError && <p className="hint warn">{collabError}</p>}
            <button className="ghost wide" onClick={() => void leaveSession()} disabled={collabBusy}>
              {collabBusy ? 'Leaving…' : 'Leave session'}
            </button>
          </>
        ) : (
          <>
            <p className="hint">
              Shares the folders open in the IDE through a Cloudflare tunnel so another developer
              can edit them live. API keys, the terminal and the git panel stay on this machine;
              guests can use the repository chat, which runs here with your key.
            </p>
            {roots.length ? (
              <ul className="collab-roots">
                {roots.map((root) => (
                  <li key={root}>{root}</li>
                ))}
              </ul>
            ) : (
              <p className="hint warn">Open a project folder in the IDE first.</p>
            )}
            {collabError && <p className="hint warn">{collabError}</p>}
            <button
              className="primary wide"
              onClick={() => void startShare()}
              disabled={collabBusy || roots.length === 0}
            >
              {collabBusy ? 'Starting…' : 'Start sharing'}
            </button>
            <label className="field">
              <span>Join a shared workspace</span>
              <input
                value={inviteDraft}
                onChange={(event) => setInviteDraft(event.target.value)}
                placeholder="https://….trycloudflare.com/#…"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field">
              <span>Your name for the host</span>
              <input
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                placeholder="Guest"
                maxLength={48}
                spellCheck={false}
              />
            </label>
            <button
              className="ghost wide"
              onClick={() => void joinSession()}
              disabled={collabBusy || !inviteDraft.trim()}
            >
              {collabBusy ? 'Joining…' : 'Join session'}
            </button>
          </>
        )}

        <span className="field-label">Phone mirror — LAN prototype</span>
        {!phone ? (
          <p className="hint">Checking the LAN bridge…</p>
        ) : !phone.enabled ? (
          <p className="hint">
            Off. Launch SmartIDE with <code>SMARTIDE_PHONE=1</code> to mirror answers to a
            phone on this Wi-Fi.
          </p>
        ) : !phone.running ? (
          <p className="hint warn">{phone.error ?? 'Starting the LAN bridge…'}</p>
        ) : (
          <>
            <p className="hint">
              {`Listening on ${
                phone.addresses.filter((address) => address !== '127.0.0.1').join(', ') ||
                'this computer'
              }:${phone.port}. ${
                phone.paired === 0
                  ? 'No phones paired yet.'
                  : `${phone.paired} paired, ${phone.clients} connected.`
              }`}
            </p>
            <button
              className="ghost wide"
              onClick={() => void showPairing()}
              disabled={saving || pairingBusy}
            >
              {pairingBusy ? 'Preparing code…' : 'Show pairing code'}
            </button>
            {pairing?.ok && pairing.qrDataUrl && (
              <div className="pair-card">
                {pairing.caQrDataUrl && (
                  <>
                    <span className="pair-step">1 · Install the certificate (first time only)</span>
                    <img
                      className="qr"
                      src={pairing.caQrDataUrl}
                      alt="Certificate install QR code"
                    />
                    <p className="hint">
                      Scan to open <code>{pairing.caUrl}</code>, then trust “SmartIDE Local CA”.
                      Android: install as a CA certificate. iPhone: install the profile, then
                      enable it in Certificate Trust Settings.
                    </p>
                  </>
                )}
                <span className="pair-step">
                  {pairing.caQrDataUrl ? '2 · Pair this phone' : 'Pair this phone'}
                </span>
                <img className="qr" src={pairing.qrDataUrl} alt="Phone pairing QR code" />
                <p className="hint">
                  Scan within two minutes. If it expires while installing the certificate, press
                  Show pairing code again.
                </p>
                <p className="hint pair-url">{pairing.url}</p>
              </div>
            )}
            {pairing && !pairing.ok && <p className="hint warn">{pairing.error}</p>}
            <p className="hint">
              Mirrors answers only. The phone cannot ask questions, capture audio, or see your
              screen. Traffic stays on this Wi-Fi.
            </p>
          </>
        )}

        <button className="ghost wide" onClick={() => void openLogs()} disabled={saving}>
          Open logs
        </button>
        <p className="hint">
          {IS_MAC
            ? 'Opens ~/Library/Application Support/smartide/logs — main.log from the app.'
            : 'Opens %APPDATA%\\smartide\\logs — main.log from the app and setup.log from the installer.'}
        </p>

        {IS_WIN && (
          <>
            <span className="field-label">Runtime</span>
            <div className="segmented" role="group" aria-label="Runtime">
              <button
                type="button"
                className={runtime === 'host' ? 'seg on' : 'seg'}
                aria-pressed={runtime === 'host'}
                onClick={() => void chooseRuntime('host')}
                disabled={saving}
              >
                Local Windows
              </button>
              <button
                type="button"
                className={runtime === 'wsl' ? 'seg on' : 'seg'}
                aria-pressed={runtime === 'wsl'}
                onClick={() => void chooseRuntime('wsl')}
                disabled={saving || (wsl ? !wsl.available : false)}
              >
                WSL (Linux)
              </button>
            </div>
            {!wsl && wslBusy && <p className="hint">Checking for WSL…</p>}
            {wsl && !wsl.available && (
              <p className="hint warn">
                {wsl.supported
                  ? wsl.error ?? 'No WSL distro was found.'
                  : 'WSL is not available here. In an administrator PowerShell run: wsl --install -d Ubuntu, then reboot.'}
              </p>
            )}
            {runtime === 'wsl' && wsl?.available && (
              <>
                <label className="field">
                  <span>Distro</span>
                  <select
                    value={distro || wsl.defaultDistro || ''}
                    onChange={(event) => void chooseRuntime('wsl', event.target.value)}
                    disabled={saving}
                  >
                    {wsl.distros.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="ghost wide"
                  onClick={() => void refreshWsl()}
                  disabled={saving || wslBusy}
                >
                  {wslBusy ? 'Checking…' : 'Detect distros again'}
                </button>
              </>
            )}
            <p className="hint">
              {runtime === 'wsl'
                ? 'Terminal, cells and Docker probe run inside the selected distro. Python comes from uv (or the distro python3), with no venv; !pip install targets that interpreter — separate from Windows Python. Restart the terminal after switching.'
                : 'Terminal and Python cells run on Windows with your user account. Switch to WSL to install Linux packages without touching Windows.'}
            </p>
          </>
        )}

        <button
          className="ghost wide"
          onClick={() => void window.smartide.restartPython()}
          disabled={saving}
        >
          Restart Python kernel
        </button>
        <p className="hint">
          {runtime === 'wsl'
            ? `The IDE runs code in a persistent Linux Python inside ${distro || status?.wslDistro || 'WSL'}, using uv's managed interpreter when available and the distro python3 otherwise. No venv is created. Restart the kernel after installing uv or python3.`
            : 'The IDE runs code in a persistent local Python process with your user account privileges. Install packages from a cell with !pip install <pkg>; they land in the same interpreter the kernel uses.'}
        </p>

        {message && <p className="hint">{message}</p>}

        <div className="sheet-foot">
          <span className="hint">
            {`${MOD_ALT}+Shift+Space summon · ${MOD_ALT}+Enter capture · ${MOD_ALT}+M click-through`}
          </span>
          <button className="danger" onClick={() => void window.smartide.quit()}>
            Quit SmartIDE
          </button>
        </div>
      </div>
    </div>
  )
}
