import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { ModelOption, Provider, SettingsStatus } from '../../shared/types'
import { IS_MAC, MOD_ALT } from './platform'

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

const PROVIDER_HINTS: Record<Provider, string> = {
  anthropic:
    'Claude models are read from your Anthropic key. The key stays encrypted on this device.',
  qoder:
    'Runs through the Qoder CLI signed in on this device, using your Qoder plan. No Anthropic key is needed.'
}

export function SettingsPanel({ status, onClose, onStatus }: Props): ReactElement {
  const [keyDraft, setKeyDraft] = useState('')
  const [openRouterDraft, setOpenRouterDraft] = useState('')
  const [groqDraft, setGroqDraft] = useState('')
  const [githubDraft, setGithubDraft] = useState('')
  const [gitlabDraft, setGitlabDraft] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [provider, setProvider] = useState<Provider>('anthropic')
  const [models, setModels] = useState<ModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [selectedModel, setSelectedModel] = useState('')

  const activeProvider = status?.provider

  useEffect(() => {
    if (!status) return
    setProvider(status.provider)
    setSelectedModel(status.provider === 'qoder' ? status.qoderModel : status.model)
  }, [status])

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

  const chooseProvider = async (next: Provider): Promise<void> => {
    if (saving || next === provider) return
    setSaving(true)
    const result = await window.smartide.settings.saveProvider(next)
    setSaving(false)
    if (result.ok) {
      onStatus(result.status)
      setMessage(next === 'qoder' ? 'Using the Qoder CLI.' : 'Using the Claude API.')
    } else {
      setMessage(result.error ?? 'Could not switch providers.')
    }
  }

  const openLogs = async (): Promise<void> => {
    const error = await window.smartide.openLogs()
    if (error) setMessage(`Could not open the logs folder: ${error}`)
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
      if (status) setSelectedModel(provider === 'qoder' ? status.qoderModel : status.model)
    }
  }

  const options =
    selectedModel && !models.some((model) => model.id === selectedModel)
      ? [{ id: selectedModel, displayName: `${selectedModel} (current)` }, ...models]
      : models

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="sheet" onMouseDown={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <h2>Settings</h2>
          <button className="ghost" onClick={onClose} aria-label="Close settings">
            Close
          </button>
        </div>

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
        </div>
        <p className="hint">{PROVIDER_HINTS[provider]}</p>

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

        <button className="ghost wide" onClick={() => void openLogs()} disabled={saving}>
          Open logs
        </button>
        <p className="hint">
          {IS_MAC
            ? 'Opens ~/Library/Application Support/smartide/logs — main.log from the app.'
            : 'Opens %APPDATA%\\smartide\\logs — main.log from the app and setup.log from the installer.'}
        </p>

        <button
          className="ghost wide"
          onClick={() => void window.smartide.restartPython()}
          disabled={saving}
        >
          Restart Python kernel
        </button>
        <p className="hint">
          The IDE runs code in a persistent local Python process with your user account privileges.
          Install packages from a cell with <code>!pip install &lt;pkg&gt;</code>; they land in the
          same interpreter the kernel uses.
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
