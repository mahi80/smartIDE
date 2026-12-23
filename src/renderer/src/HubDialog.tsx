import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  AutomationRecord,
  AutomationSaveInput,
  CloudAgentConnection,
  CloudAgentJob,
  CloudAgentJobInput,
  CloudAgentProvider,
  CloudAgentSnapshot,
  CloudAgentTestResult,
  PluginCatalogResult,
  Provider,
  RemoteBrowseResult,
  RemoteCommandResult,
  RemoteHostRecord,
  RemoteHostSaveInput,
  SubagentDef,
  SubagentInputPayload,
  WorkflowDef,
  WorkflowSaveInput,
  WorkflowsSnapshot
} from '../../shared/types'
import { describeSchedule } from '../../shared/automationCore'
import { searchPlugins, type PluginManifest } from '../../shared/pluginCore'
import { MAX_WORKFLOW_STEPS } from '../../shared/workflowCore'
import { OVERRIDE_PROVIDERS } from '../../shared/modelSpec'
import { cleanError } from './errors'

interface HubDialogProps {
  projects: { root: string; name: string }[]
  onClose: () => void
}

type HubTab = 'agents' | 'workflows' | 'automations' | 'plugins' | 'remote' | 'cloud'

const TABS: Array<{ id: HubTab; label: string; title: string }> = [
  { id: 'agents', label: 'Agents', title: 'Subagent roles available to chat, plans, workflows and automations' },
  { id: 'workflows', label: 'Workflows', title: 'Multi-step agent workflows with per-step model choice and dependencies' },
  { id: 'automations', label: 'Automations', title: 'Scheduled background runs on a project' },
  { id: 'plugins', label: 'Plugins', title: 'Plugin marketplace — installable skill bundles' },
  { id: 'remote', label: 'Remote', title: 'Remote SSH hosts — test, browse and run commands' },
  { id: 'cloud', label: 'Cloud', title: 'Always-on cloud agents — a standalone daemon runs jobs outside the desktop app' }
]

const PROVIDER_LABEL: Record<Provider, string> = {
  local: 'Local Qwen',
  anthropic: 'Anthropic',
  opencode: 'OpenCode',
  gemini: 'Gemini',
  qoder: 'Qoder',
  'claude-cli': 'Claude CLI',
  openai: 'OpenAI',
  copilot: 'GitHub Copilot',
  bedrock: 'Amazon Bedrock',
  vertex: 'Google Vertex AI'
}

function formatWhen(at: number | null | undefined): string {
  if (!at || !Number.isFinite(at)) return '—'
  const diff = at - Date.now()
  const abs = Math.abs(diff)
  if (abs < 45_000) return diff > 0 ? 'in under a minute' : 'just now'
  if (abs < 3_600_000) return diff > 0 ? `in ${Math.round(abs / 60_000)}m` : `${Math.floor(abs / 60_000)}m ago`
  if (abs < 86_400_000) return diff > 0 ? `in ${Math.round(abs / 3_600_000)}h` : `${Math.floor(abs / 3_600_000)}h ago`
  return new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function modelLabel(provider: Provider | null, model: string | null): string {
  if (provider && model) return `${provider}:${model}`
  if (provider) return `${provider} (default model)`
  if (model) return model
  return 'default model'
}

function rootOptions(projects: { root: string; name: string }[], current: string): Array<{ root: string; name: string }> {
  if (!current || projects.some((project) => project.root === current)) return projects
  return [...projects, { root: current, name: current }]
}

/* ------------------------------------------------------------------ */
/* Subagents                                                           */
/* ------------------------------------------------------------------ */

interface SubagentDraft {
  id: string
  name: string
  description: string
  instructions: string
  provider: string
  model: string
}

const EMPTY_AGENT: SubagentDraft = { id: '', name: '', description: '', instructions: '', provider: '', model: '' }

function AgentsTab(): ReactElement {
  const [agents, setAgents] = useState<SubagentDef[]>([])
  const [draft, setDraft] = useState<SubagentDraft>(EMPTY_AGENT)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function reload(): Promise<void> {
    try {
      setAgents(await window.smartide.subagents.list())
    } catch (err) {
      setError(cleanError(err))
    }
  }

  useEffect(() => {
    void reload()
  }, [])

  function startEdit(agent: SubagentDef): void {
    setEditing(true)
    setError(null)
    setDraft({
      id: agent.id,
      name: agent.name,
      description: agent.description,
      instructions: agent.instructions,
      provider: agent.provider ?? '',
      model: agent.model ?? ''
    })
  }

  async function save(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const payload: SubagentInputPayload = {
        name: draft.name,
        description: draft.description,
        instructions: draft.instructions,
        provider: draft.provider ? (draft.provider as Provider) : null,
        model: draft.model.trim() || null
      }
      if (draft.id && editing) payload.id = draft.id
      setAgents(await window.smartide.subagents.save(payload))
      setDraft(EMPTY_AGENT)
      setEditing(false)
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      setAgents(await window.smartide.subagents.remove(id))
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="hub-tab-body">
      <p className="hint">
        Specialists that can be assigned in chat, plan steps, workflows and automations. Built-in roles are read-only;
        custom roles are stored locally.
      </p>
      {error && <p className="hint warn">{error}</p>}
      <div className="hub-list">
        {agents.map((agent) => (
          <div className="hub-card" key={agent.id}>
            <div className="hub-card-head">
              <div>
                <strong>{agent.name}</strong>
                <span className="hub-tag">{agent.id}</span>
                <span className="hub-tag">{agent.builtin ? 'built-in' : 'custom'}</span>
              </div>
              <div className="hub-card-actions">
                {!agent.builtin && (
                  <>
                    <button className="ghost" disabled={busy} onClick={() => startEdit(agent)}>
                      Edit
                    </button>
                    <button className="ghost danger" disabled={busy} onClick={() => void remove(agent.id)}>
                      Delete
                    </button>
                  </>
                )}
              </div>
            </div>
            {agent.description && <p className="hint">{agent.description}</p>}
            <p className="hint">Model: {modelLabel(agent.provider, agent.model)}</p>
          </div>
        ))}
        {agents.length === 0 && <p className="hint">No subagents found.</p>}
      </div>

      <div className="hub-section">
        <h3>{editing ? `Edit ${draft.name || 'subagent'}` : 'New subagent'}</h3>
        <div className="hub-grid">
          <label className="field">
            <span className="field-label">Name</span>
            <input
              value={draft.name}
              maxLength={48}
              placeholder="Release notes editor"
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Description</span>
            <input
              value={draft.description}
              maxLength={300}
              placeholder="Short summary shown in pickers"
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Provider override</span>
            <select value={draft.provider} onChange={(event) => setDraft({ ...draft, provider: event.target.value })}>
              <option value="">Inherit provider</option>
              {OVERRIDE_PROVIDERS.map((provider) => (
                <option key={provider} value={provider}>
                  {PROVIDER_LABEL[provider]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Model override</span>
            <input
              value={draft.model}
              maxLength={120}
              placeholder="e.g. claude-sonnet-4-5 or provider:model"
              onChange={(event) => setDraft({ ...draft, model: event.target.value })}
            />
          </label>
        </div>
        <label className="field">
          <span className="field-label">Instructions</span>
          <textarea
            rows={4}
            value={draft.instructions}
            placeholder="Describe how this specialist should behave (at least 10 characters)…"
            onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
          />
        </label>
        <div className="hub-form-actions">
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {editing ? 'Save changes' : 'Add subagent'}
          </button>
          {editing && (
            <button
              className="ghost"
              disabled={busy}
              onClick={() => {
                setEditing(false)
                setDraft(EMPTY_AGENT)
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Workflows                                                           */
/* ------------------------------------------------------------------ */

interface StepDraft {
  key: string
  title: string
  task: string
  subagent: string
  model: string
  dependsOn: string[]
}

interface WorkflowDraft {
  id: string | null
  name: string
  description: string
  root: string
  autoApprove: boolean
  steps: StepDraft[]
}

function emptyWorkflow(root: string): WorkflowDraft {
  return {
    id: null,
    name: '',
    description: '',
    root,
    autoApprove: false,
    steps: [{ key: 'step-1', title: '', task: '', subagent: '', model: '', dependsOn: [] }]
  }
}

function nextStepKey(steps: StepDraft[]): string {
  let index = steps.length + 1
  const used = new Set(steps.map((step) => step.key))
  while (used.has(`step-${index}`)) index += 1
  return `step-${index}`
}

function workflowToDraft(workflow: WorkflowDef): WorkflowDraft {
  return {
    id: workflow.id,
    name: workflow.name,
    description: workflow.description,
    root: workflow.root,
    autoApprove: workflow.autoApprove,
    steps: workflow.steps.map((step) => ({
      key: step.id,
      title: step.title,
      task: step.task,
      subagent: step.subagent ?? '',
      model: step.model ? (step.provider ? `${step.provider}:${step.model}` : step.model) : '',
      dependsOn: [...step.dependsOn]
    }))
  }
}

function WorkflowsTab({ projects }: { projects: { root: string; name: string }[] }): ReactElement {
  const [snapshot, setSnapshot] = useState<WorkflowsSnapshot>({ workflows: [], runs: [] })
  const [agents, setAgents] = useState<SubagentDef[]>([])
  const [draft, setDraft] = useState<WorkflowDraft>(() => emptyWorkflow(projects[0]?.root ?? ''))
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void window.smartide.workflows
      .snapshot()
      .then((next) => {
        if (alive) setSnapshot(next)
      })
      .catch((err: unknown) => setError(cleanError(err)))
    void window.smartide.subagents
      .list()
      .then((list) => {
        if (alive) setAgents(list)
      })
      .catch(() => undefined)
    const off = window.smartide.workflows.onEvent((next) => setSnapshot(next))
    return () => {
      alive = false
      off()
    }
  }, [])

  const roots = useMemo(() => rootOptions(projects, draft.root), [projects, draft.root])
  const runningWorkflowIds = useMemo(
    () => new Set(snapshot.runs.filter((run) => run.status === 'running').map((run) => run.workflowId)),
    [snapshot.runs]
  )

  function updateStep(key: string, patch: Partial<StepDraft>): void {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((step) => (step.key === key ? { ...step, ...patch } : step))
    }))
  }

  function addStep(): void {
    setDraft((prev) => {
      if (prev.steps.length >= MAX_WORKFLOW_STEPS) return prev
      const key = nextStepKey(prev.steps)
      return { ...prev, steps: [...prev.steps, { key, title: '', task: '', subagent: '', model: '', dependsOn: [] }] }
    })
  }

  function removeStep(key: string): void {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps
        .filter((step) => step.key !== key)
        .map((step) => ({ ...step, dependsOn: step.dependsOn.filter((dep) => dep !== key) }))
    }))
  }

  function toggleDep(key: string, dep: string): void {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((step) =>
        step.key === key
          ? {
              ...step,
              dependsOn: step.dependsOn.includes(dep)
                ? step.dependsOn.filter((item) => item !== dep)
                : [...step.dependsOn, dep]
            }
          : step
      )
    }))
  }

  async function save(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const input: WorkflowSaveInput = {
        name: draft.name,
        description: draft.description,
        root: draft.root,
        autoApprove: draft.autoApprove,
        steps: draft.steps.map((step) => ({
          id: step.key,
          title: step.title,
          task: step.task,
          subagent: step.subagent || null,
          model: step.model,
          dependsOn: step.dependsOn
        }))
      }
      if (draft.id) input.id = draft.id
      setSnapshot(await window.smartide.workflows.save(input))
      setDraft(emptyWorkflow(projects[0]?.root ?? ''))
      setEditing(false)
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  async function run(id: string): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      setSnapshot(await window.smartide.workflows.run(id))
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  async function cancel(runId: string): Promise<void> {
    setError(null)
    try {
      setSnapshot(await window.smartide.workflows.cancelRun(runId))
    } catch (err) {
      setError(cleanError(err))
    }
  }

  async function remove(id: string): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      setSnapshot(await window.smartide.workflows.remove(id))
      if (draft.id === id) {
        setDraft(emptyWorkflow(projects[0]?.root ?? ''))
        setEditing(false)
      }
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="hub-tab-body">
      <p className="hint">
        Chain up to {MAX_WORKFLOW_STEPS} agent steps. Steps without dependencies run in parallel; later steps see the
        branches of the steps they depend on and can override the model per step.
      </p>
      {error && <p className="hint warn">{error}</p>}

      <div className="hub-section">
        <h3>Workflows</h3>
        <div className="hub-list">
          {snapshot.workflows.map((workflow) => (
            <div className="hub-card" key={workflow.id}>
              <div className="hub-card-head">
                <div>
                  <strong>{workflow.name}</strong>
                  <span className="hub-tag">{workflow.steps.length} step{workflow.steps.length === 1 ? '' : 's'}</span>
                </div>
                <div className="hub-card-actions">
                  <button
                    className="primary"
                    disabled={busy || runningWorkflowIds.has(workflow.id)}
                    onClick={() => void run(workflow.id)}
                    title="Start a run of this workflow"
                  >
                    {runningWorkflowIds.has(workflow.id) ? 'Running…' : 'Run'}
                  </button>
                  <button
                    className="ghost"
                    disabled={busy}
                    onClick={() => {
                      setDraft(workflowToDraft(workflow))
                      setEditing(true)
                      setError(null)
                    }}
                  >
                    Edit
                  </button>
                  <button
                    className="ghost danger"
                    disabled={busy || runningWorkflowIds.has(workflow.id)}
                    onClick={() => void remove(workflow.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>
              {workflow.description && <p className="hint">{workflow.description}</p>}
              <div className="hub-steps-summary">
                {workflow.steps.map((step, index) => (
                  <span className="hub-step-chip" key={step.id}>
                    {index + 1}. {step.title}
                    {step.subagent ? ` · ${step.subagent}` : ''}
                    {step.model ? ` · ${modelLabel(step.provider, step.model)}` : ''}
                    {step.dependsOn.length ? ` · after ${step.dependsOn.join(', ')}` : ''}
                  </span>
                ))}
              </div>
            </div>
          ))}
          {snapshot.workflows.length === 0 && <p className="hint">No workflows yet. Build one below.</p>}
        </div>
      </div>

      <div className="hub-section">
        <h3>{editing ? `Edit workflow` : 'New workflow'}</h3>
        <div className="hub-grid">
          <label className="field">
            <span className="field-label">Name</span>
            <input
              value={draft.name}
              maxLength={80}
              placeholder="Ship feature with review"
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Project</span>
            {roots.length > 0 ? (
              <select value={draft.root} onChange={(event) => setDraft({ ...draft, root: event.target.value })}>
                {roots.map((project) => (
                  <option key={project.root} value={project.root}>
                    {project.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={draft.root}
                placeholder="Open a project first"
                onChange={(event) => setDraft({ ...draft, root: event.target.value })}
              />
            )}
          </label>
          <label className="field hub-grid-wide">
            <span className="field-label">Description</span>
            <input
              value={draft.description}
              maxLength={500}
              placeholder="Optional summary"
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </label>
        </div>

        <div className="hub-steps-editor">
          {draft.steps.map((step, index) => (
            <div className="hub-step-card" key={step.key}>
              <div className="hub-card-head">
                <strong>
                  Step {index + 1} <span className="hub-tag">{step.key}</span>
                </strong>
                {draft.steps.length > 1 && (
                  <button className="ghost danger" onClick={() => removeStep(step.key)}>
                    Remove
                  </button>
                )}
              </div>
              <div className="hub-grid">
                <label className="field">
                  <span className="field-label">Title</span>
                  <input
                    value={step.title}
                    maxLength={80}
                    placeholder="Implement feature"
                    onChange={(event) => updateStep(step.key, { title: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span className="field-label">Subagent</span>
                  <select
                    value={step.subagent}
                    onChange={(event) => updateStep(step.key, { subagent: event.target.value })}
                  >
                    <option value="">None</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field hub-grid-wide">
                  <span className="field-label">Model (optional — provider:model, anthropic / opencode / gemini)</span>
                  <input
                    value={step.model}
                    maxLength={120}
                    placeholder="e.g. gemini:gemini-2.5-flash or leave empty to use the active provider"
                    onChange={(event) => updateStep(step.key, { model: event.target.value })}
                  />
                </label>
                <label className="field hub-grid-wide">
                  <span className="field-label">Task</span>
                  <textarea
                    rows={2}
                    value={step.task}
                    placeholder="What should this step deliver?"
                    onChange={(event) => updateStep(step.key, { task: event.target.value })}
                  />
                </label>
              </div>
              {index > 0 && (
                <div className="hub-deps">
                  <span className="field-label">Depends on</span>
                  {draft.steps.slice(0, index).map((earlier) => (
                    <label className="hub-dep-check" key={earlier.key}>
                      <input
                        type="checkbox"
                        checked={step.dependsOn.includes(earlier.key)}
                        onChange={() => toggleDep(step.key, earlier.key)}
                      />
                      <span>
                        {earlier.title || earlier.key}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="hub-form-actions">
          <button className="ghost" disabled={busy || draft.steps.length >= MAX_WORKFLOW_STEPS} onClick={addStep}>
            Add step
          </button>
          <label className="hub-dep-check">
            <input
              type="checkbox"
              checked={draft.autoApprove}
              onChange={(event) => setDraft({ ...draft, autoApprove: event.target.checked })}
            />
            <span>Auto-approve test, lint and build commands</span>
          </label>
          <span className="hub-spacer" />
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {editing ? 'Save workflow' : 'Create workflow'}
          </button>
          {editing && (
            <button
              className="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(emptyWorkflow(projects[0]?.root ?? ''))
                setEditing(false)
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      <div className="hub-section">
        <h3>Runs</h3>
        <div className="hub-list">
          {snapshot.runs.map((run) => (
            <div className="hub-card" key={run.id}>
              <div className="hub-card-head">
                <div>
                  <strong>{run.name}</strong>
                  <span className={`hub-pill hub-pill-${run.status}`}>{run.status}</span>
                  <span className="hub-tag">started {formatWhen(run.startedAt)}</span>
                </div>
                <div className="hub-card-actions">
                  {run.status === 'running' && (
                    <button className="ghost danger" onClick={() => void cancel(run.id)}>
                      Cancel run
                    </button>
                  )}
                </div>
              </div>
              {run.error && <p className="hint warn">{run.error}</p>}
              <div className="hub-run-steps">
                {run.steps.map((step) => (
                  <div className="hub-run-step" key={step.id}>
                    <span className={`hub-pill hub-pill-${step.status}`}>{step.status}</span>
                    <span>
                      {step.title}
                      {step.subagent ? ` · ${step.subagent}` : ''}
                      {step.model ? ` · ${modelLabel(step.provider, step.model)}` : ''}
                    </span>
                    {step.branch && <span className="hub-tag">{step.branch}</span>}
                    {step.error && <span className="hint warn">{step.error}</span>}
                  </div>
                ))}
              </div>
            </div>
          ))}
          {snapshot.runs.length === 0 && <p className="hint">No workflow runs yet.</p>}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Automations                                                         */
/* ------------------------------------------------------------------ */

interface AutomationDraft {
  id: string | null
  name: string
  prompt: string
  root: string
  kind: 'interval' | 'daily' | 'once'
  everyMinutes: string
  time: string
  at: string
  subagent: string
  model: string
}

function emptyAutomation(root: string): AutomationDraft {
  return {
    id: null,
    name: '',
    prompt: '',
    root,
    kind: 'interval',
    everyMinutes: '60',
    time: '09:00',
    at: '',
    subagent: '',
    model: ''
  }
}

function toDateTimeLocal(at: number): string {
  const date = new Date(at)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function automationToDraft(record: AutomationRecord): AutomationDraft {
  return {
    id: record.id,
    name: record.name,
    prompt: record.prompt,
    root: record.root,
    kind: record.schedule.kind,
    everyMinutes: record.schedule.kind === 'interval' ? String(record.schedule.everyMinutes) : '60',
    time: record.schedule.kind === 'daily' ? record.schedule.time : '09:00',
    at: record.schedule.kind === 'once' ? toDateTimeLocal(record.schedule.at) : '',
    subagent: record.subagent ?? '',
    model: record.model ?? ''
  }
}

function AutomationsTab({ projects }: { projects: { root: string; name: string }[] }): ReactElement {
  const [records, setRecords] = useState<AutomationRecord[]>([])
  const [agents, setAgents] = useState<SubagentDef[]>([])
  const [draft, setDraft] = useState<AutomationDraft>(() => emptyAutomation(projects[0]?.root ?? ''))
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void window.smartide.automations
      .list()
      .then((list) => {
        if (alive) setRecords(list)
      })
      .catch((err: unknown) => setError(cleanError(err)))
    void window.smartide.subagents
      .list()
      .then((list) => {
        if (alive) setAgents(list)
      })
      .catch(() => undefined)
    const off = window.smartide.automations.onEvent((list) => setRecords(list))
    return () => {
      alive = false
      off()
    }
  }, [])

  const roots = useMemo(() => rootOptions(projects, draft.root), [projects, draft.root])

  async function save(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const schedule: AutomationSaveInput['schedule'] =
        draft.kind === 'interval'
          ? { kind: 'interval', everyMinutes: Number(draft.everyMinutes) }
          : draft.kind === 'daily'
            ? { kind: 'daily', time: draft.time }
            : { kind: 'once', at: draft.at ? new Date(draft.at).getTime() : Number.NaN }
      const input: AutomationSaveInput = {
        name: draft.name,
        prompt: draft.prompt,
        root: draft.root,
        schedule,
        subagent: draft.subagent || null,
        model: draft.model.trim() || null
      }
      if (draft.id) input.id = draft.id
      setRecords(await window.smartide.automations.save(input))
      setDraft(emptyAutomation(projects[0]?.root ?? ''))
      setEditing(false)
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  async function act(action: () => Promise<AutomationRecord[]>): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      setRecords(await action())
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="hub-tab-body">
      <p className="hint">
        Background runs execute unattended while SmartIDE is open. Approvals are denied automatically, so prompts should
        stick to inspection and reporting.
      </p>
      {error && <p className="hint warn">{error}</p>}

      <div className="hub-section">
        <h3>Automations</h3>
        <div className="hub-list">
          {records.map((record) => (
            <div className="hub-card" key={record.id}>
              <div className="hub-card-head">
                <div>
                  <strong>{record.name}</strong>
                  <span className={`hub-pill hub-pill-${record.enabled ? (record.lastStatus === 'error' ? 'failed' : 'running') : 'blocked'}`}>
                    {record.enabled ? (record.lastStatus === 'running' ? 'running' : 'enabled') : 'paused'}
                  </span>
                  <span className="hub-tag">{describeSchedule(record.schedule)}</span>
                </div>
                <div className="hub-card-actions">
                  <button
                    className="ghost"
                    disabled={busy || record.enabled}
                    onClick={() => void act(() => window.smartide.automations.runNow(record.id))}
                    title={record.enabled ? 'Pause the schedule before running manually' : 'Run once now'}
                  >
                    Run now
                  </button>
                  <button
                    className="ghost"
                    disabled={busy}
                    onClick={() => void act(() => window.smartide.automations.setEnabled(record.id, !record.enabled))}
                  >
                    {record.enabled ? 'Pause' : 'Enable'}
                  </button>
                  <button
                    className="ghost"
                    disabled={busy || record.lastStatus === 'running'}
                    onClick={() => {
                      setDraft(automationToDraft(record))
                      setEditing(true)
                      setError(null)
                    }}
                  >
                    Edit
                  </button>
                  <button
                    className="ghost danger"
                    disabled={busy}
                    onClick={() => void act(() => window.smartide.automations.remove(record.id))}
                  >
                    Delete
                  </button>
                </div>
              </div>
              <p className="hint">
                Next: {record.enabled ? formatWhen(record.nextRunAt) : 'paused'} · Last run:{' '}
                {record.lastRunAt ? formatWhen(record.lastRunAt) : 'never'}
                {record.lastStatus !== 'idle' ? ` (${record.lastStatus})` : ''} · Runs: {record.runCount}
                {record.subagent ? ` · ${record.subagent}` : ''}
                {record.model ? ` · ${record.model}` : ''}
              </p>
              {record.lastError && <p className="hint warn">{record.lastError}</p>}
              {record.lastResult && <pre className="hub-output">{record.lastResult}</pre>}
            </div>
          ))}
          {records.length === 0 && <p className="hint">No automations yet.</p>}
        </div>
      </div>

      <div className="hub-section">
        <h3>{editing ? 'Edit automation' : 'New automation'}</h3>
        <div className="hub-grid">
          <label className="field">
            <span className="field-label">Name</span>
            <input
              value={draft.name}
              maxLength={80}
              placeholder="Nightly dependency audit"
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Project</span>
            {roots.length > 0 ? (
              <select value={draft.root} onChange={(event) => setDraft({ ...draft, root: event.target.value })}>
                {roots.map((project) => (
                  <option key={project.root} value={project.root}>
                    {project.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={draft.root}
                placeholder="Open a project first"
                onChange={(event) => setDraft({ ...draft, root: event.target.value })}
              />
            )}
          </label>
          <div className="field hub-grid-wide">
            <span className="field-label">Schedule</span>
            <div className="segmented">
              {(['interval', 'daily', 'once'] as const).map((kind) => (
                <button
                  key={kind}
                  className={`seg ${draft.kind === kind ? 'on' : ''}`}
                  onClick={() => setDraft({ ...draft, kind })}
                >
                  {kind === 'interval' ? 'Every N minutes' : kind === 'daily' ? 'Daily at' : 'Once at'}
                </button>
              ))}
            </div>
          </div>
          {draft.kind === 'interval' && (
            <label className="field">
              <span className="field-label">Every N minutes (1 = 1 min, 1440 = 1 day)</span>
              <input
                type="number"
                min={1}
                max={10080}
                value={draft.everyMinutes}
                onChange={(event) => setDraft({ ...draft, everyMinutes: event.target.value })}
              />
            </label>
          )}
          {draft.kind === 'daily' && (
            <label className="field">
              <span className="field-label">Time (24-hour)</span>
              <input type="time" value={draft.time} onChange={(event) => setDraft({ ...draft, time: event.target.value })} />
            </label>
          )}
          {draft.kind === 'once' && (
            <label className="field">
              <span className="field-label">Date and time</span>
              <input
                type="datetime-local"
                value={draft.at}
                onChange={(event) => setDraft({ ...draft, at: event.target.value })}
              />
            </label>
          )}
          <label className="field">
            <span className="field-label">Subagent</span>
            <select value={draft.subagent} onChange={(event) => setDraft({ ...draft, subagent: event.target.value })}>
              <option value="">None</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Model (optional, provider:model)</span>
            <input
              value={draft.model}
              maxLength={120}
              placeholder="e.g. anthropic:claude-sonnet-4-5"
              onChange={(event) => setDraft({ ...draft, model: event.target.value })}
            />
          </label>
          <label className="field hub-grid-wide">
            <span className="field-label">Prompt</span>
            <textarea
              rows={3}
              value={draft.prompt}
              placeholder="Audit package.json for outdated or vulnerable dependencies and report findings…"
              onChange={(event) => setDraft({ ...draft, prompt: event.target.value })}
            />
          </label>
        </div>
        <div className="hub-form-actions">
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {editing ? 'Save automation' : 'Schedule automation'}
          </button>
          {editing && (
            <button
              className="ghost"
              disabled={busy}
              onClick={() => {
                setDraft(emptyAutomation(projects[0]?.root ?? ''))
                setEditing(false)
              }}
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Plugins                                                             */
/* ------------------------------------------------------------------ */

function PluginsTab(): ReactElement {
  const [catalog, setCatalog] = useState<PluginCatalogResult | null>(null)
  const [query, setQuery] = useState('')
  const [registry, setRegistry] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function reload(): Promise<void> {
    try {
      setCatalog(await window.smartide.plugins.catalog())
    } catch (err) {
      setError(cleanError(err))
    }
  }

  useEffect(() => {
    void reload()
  }, [])

  const installedById = useMemo(() => {
    const map = new Map<string, PluginCatalogResult['installed'][number]>()
    for (const plugin of catalog?.installed ?? []) map.set(plugin.id, plugin)
    return map
  }, [catalog])

  const visible = useMemo(() => (catalog ? searchPlugins(catalog.plugins, query) : []), [catalog, query])

  async function refresh(): Promise<void> {
    setBusy('refresh')
    setError(null)
    try {
      setCatalog(await window.smartide.plugins.refresh(registry.trim()))
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  async function mutate(id: string, action: () => Promise<PluginCatalogResult['installed']>): Promise<void> {
    setBusy(id)
    setError(null)
    try {
      const installed = await action()
      setCatalog((prev) => (prev ? { ...prev, installed } : prev))
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  function install(plugin: PluginManifest): void {
    void mutate(plugin.id, () => window.smartide.plugins.install(plugin))
  }

  return (
    <div className="hub-tab-body">
      <p className="hint">
        Plugins bundle skills that SmartIDE adds to agent prompts (alongside workspace skills). The built-in catalog works
        offline; point to an allowlisted JSON registry to fetch more.
      </p>
      {error && <p className="hint warn">{error}</p>}

      <div className="hub-plugin-bar">
        <label className="field">
          <span className="field-label">Search plugins and skills</span>
          <input value={query} placeholder="e.g. changelog, sql, accessibility" onChange={(event) => setQuery(event.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Registry URL (optional, must be allowlisted)</span>
          <input
            value={registry}
            placeholder="https://example.com/smartide-plugins.json"
            onChange={(event) => setRegistry(event.target.value)}
          />
        </label>
        <button className="ghost" disabled={busy !== null} onClick={() => void refresh()}>
          {busy === 'refresh' ? 'Refreshing…' : 'Refresh catalog'}
        </button>
      </div>

      <p className="hint">
        Source: {catalog ? (catalog.source === 'registry' ? 'registry' : catalog.source === 'cache' ? 'cached registry' : 'built-in catalog') : 'loading…'}
        {catalog?.fetchedAt ? ` · fetched ${formatWhen(catalog.fetchedAt)}` : ''}
        {catalog && catalog.skipped > 0 ? ` · ${catalog.skipped} invalid entries skipped` : ''}
        {catalog ? ` · ${catalog.plugins.length} plugin${catalog.plugins.length === 1 ? '' : 's'}` : ''}
      </p>

      <div className="hub-list">
        {visible.map((plugin) => {
          const installed = installedById.get(plugin.id)
          return (
            <div className="hub-card" key={plugin.id}>
              <div className="hub-card-head">
                <div>
                  <strong>{plugin.name}</strong>
                  <span className="hub-tag">v{plugin.version}</span>
                  {plugin.author && <span className="hub-tag">{plugin.author}</span>}
                  {installed && (
                    <span className={`hub-pill hub-pill-${installed.enabled ? 'done' : 'blocked'}`}>
                      {installed.enabled ? 'installed' : 'disabled'}
                    </span>
                  )}
                </div>
                <div className="hub-card-actions">
                  {installed ? (
                    <>
                      <button
                        className="ghost"
                        disabled={busy !== null}
                        onClick={() => void mutate(plugin.id, () => window.smartide.plugins.setEnabled(plugin.id, !installed.enabled))}
                      >
                        {installed.enabled ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        className="ghost danger"
                        disabled={busy !== null}
                        onClick={() => void mutate(plugin.id, () => window.smartide.plugins.uninstall(plugin.id))}
                      >
                        Uninstall
                      </button>
                    </>
                  ) : (
                    <button className="primary" disabled={busy !== null} onClick={() => install(plugin)}>
                      {busy === plugin.id ? 'Installing…' : 'Install'}
                    </button>
                  )}
                </div>
              </div>
              {plugin.description && <p className="hint">{plugin.description}</p>}
              <div className="hub-steps-summary">
                {plugin.skills.map((skill) => (
                  <span className="hub-step-chip" key={skill.name} title={skill.description || skill.name}>
                    {skill.name}
                  </span>
                ))}
                {plugin.keywords.map((keyword) => (
                  <span className="hub-tag" key={keyword}>
                    #{keyword}
                  </span>
                ))}
              </div>
            </div>
          )
        })}
        {catalog && visible.length === 0 && <p className="hint">No plugins match this search.</p>}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Remote hosts                                                        */
/* ------------------------------------------------------------------ */

interface RemoteDraft {
  id: string
  name: string
  host: string
  port: string
  user: string
  identityPath: string
  remoteRoot: string
}

const EMPTY_REMOTE: RemoteDraft = {
  id: '',
  name: '',
  host: '',
  port: '22',
  user: '',
  identityPath: '',
  remoteRoot: '~'
}

function RemoteTab(): ReactElement {
  const [hosts, setHosts] = useState<RemoteHostRecord[]>([])
  const [draft, setDraft] = useState<RemoteDraft>(EMPTY_REMOTE)
  const [browse, setBrowse] = useState<Record<string, RemoteBrowseResult>>({})
  const [commands, setCommands] = useState<Record<string, string>>({})
  const [outputs, setOutputs] = useState<Record<string, RemoteCommandResult>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.smartide.remote
      .list()
      .then(setHosts)
      .catch((err: unknown) => setError(cleanError(err)))
  }, [])

  async function save(): Promise<void> {
    setBusy('save')
    setError(null)
    try {
      const input: RemoteHostSaveInput = {
        name: draft.name.trim() || undefined,
        host: draft.host.trim(),
        port: draft.port.trim() ? Number(draft.port) : 22,
        user: draft.user.trim(),
        identityPath: draft.identityPath.trim(),
        remoteRoot: draft.remoteRoot.trim() || '~'
      }
      if (draft.id) input.id = draft.id
      setHosts(await window.smartide.remote.save(input))
      setDraft(EMPTY_REMOTE)
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  async function remove(id: string): Promise<void> {
    setBusy(id)
    setError(null)
    try {
      setHosts(await window.smartide.remote.remove(id))
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  async function test(id: string): Promise<void> {
    setBusy(`${id}:test`)
    setError(null)
    try {
      const result = await window.smartide.remote.test(id)
      setOutputs((prev) => ({ ...prev, [id]: result }))
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  async function openBrowse(id: string, path?: string): Promise<void> {
    setBusy(`${id}:browse`)
    setError(null)
    try {
      const result = await window.smartide.remote.browse(id, path)
      setBrowse((prev) => ({ ...prev, [id]: result }))
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  async function runCommand(id: string): Promise<void> {
    const command = (commands[id] ?? '').trim()
    if (!command) return
    setBusy(`${id}:run`)
    setError(null)
    try {
      const result = await window.smartide.remote.run(id, command)
      setOutputs((prev) => ({ ...prev, [id]: result }))
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  function joinRemote(path: string, name: string): string {
    if (name === '..') {
      const trimmed = path.replace(/\/+$/, '')
      const index = trimmed.lastIndexOf('/')
      return index <= 0 ? '/' : trimmed.slice(0, index)
    }
    const cleanName = name.replace(/\/+$/, '')
    if (!path || path === '~') return `~/${cleanName}`
    return `${path.replace(/\/+$/, '')}/${cleanName}`
  }

  return (
    <div className="hub-tab-body">
      <p className="hint">
        SSH hosts are reached with the system OpenSSH client in batch mode (keys only, no password prompts). SmartIDE
        never stores credentials — only host, user, port, optional key path and remote folder.
      </p>
      {error && <p className="hint warn">{error}</p>}

      <div className="hub-list">
        {hosts.map((host) => {
          const listing = browse[host.id]
          const output = outputs[host.id]
          const isBusy = busy?.startsWith(`${host.id}:`) ?? false
          return (
            <div className="hub-card" key={host.id}>
              <div className="hub-card-head">
                <div>
                  <strong>{host.name}</strong>
                  <span className="hub-tag">
                    {host.user}@{host.host}:{host.port}
                  </span>
                  <span className="hub-tag">{host.remoteRoot}</span>
                </div>
                <div className="hub-card-actions">
                  <button className="ghost" disabled={isBusy} onClick={() => void test(host.id)}>
                    {busy === `${host.id}:test` ? 'Testing…' : 'Test'}
                  </button>
                  <button className="ghost" disabled={isBusy} onClick={() => void openBrowse(host.id)}>
                    {busy === `${host.id}:browse` ? 'Listing…' : 'Browse'}
                  </button>
                  <button
                    className="ghost"
                    disabled={isBusy}
                    onClick={() => {
                      setDraft({
                        id: host.id,
                        name: host.name,
                        host: host.host,
                        port: String(host.port),
                        user: host.user,
                        identityPath: host.identityPath,
                        remoteRoot: host.remoteRoot
                      })
                      setError(null)
                    }}
                  >
                    Edit
                  </button>
                  <button className="ghost danger" disabled={isBusy} onClick={() => void remove(host.id)}>
                    Remove
                  </button>
                </div>
              </div>

              <div className="hub-remote-run">
                <input
                  value={commands[host.id] ?? ''}
                  placeholder="Run a command on the host (e.g. ls -la, uname -a)…"
                  onChange={(event) => setCommands((prev) => ({ ...prev, [host.id]: event.target.value }))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void runCommand(host.id)
                  }}
                />
                <button className="ghost" disabled={isBusy || !(commands[host.id] ?? '').trim()} onClick={() => void runCommand(host.id)}>
                  {busy === `${host.id}:run` ? 'Running…' : 'Run'}
                </button>
              </div>

              {listing && (
                <div className="hub-browse">
                  <div className="hub-browse-head">
                    <span className="hub-tag">{listing.path}</span>
                    <button
                      className="ghost"
                      disabled={isBusy}
                      onClick={() => {
                        const parent = joinRemote(listing.path, '..')
                        void openBrowse(host.id, parent === listing.path ? undefined : parent)
                      }}
                    >
                      Up
                    </button>
                  </div>
                  {listing.error && <p className="hint warn">{listing.error}</p>}
                  <div className="hub-browse-list">
                    {listing.entries.map((entry) => (
                      <button
                        key={entry.name}
                        className="ghost hub-browse-entry"
                        disabled={!entry.dir || isBusy}
                        onClick={() => {
                          if (entry.dir) void openBrowse(host.id, joinRemote(listing.path, entry.name))
                        }}
                      >
                        {entry.dir ? `${entry.name}/` : entry.name}
                      </button>
                    ))}
                    {listing.entries.length === 0 && !listing.error && <span className="hint">Empty folder.</span>}
                  </div>
                </div>
              )}

              {output && (
                <div className="hub-remote-output">
                  <p className="hint">
                    {output.ok ? 'OK' : 'Failed'} · {output.ms}ms
                  </p>
                  {output.error && <p className="hint warn">{output.error}</p>}
                  {output.output && <pre className="hub-output">{output.output}</pre>}
                </div>
              )}
            </div>
          )
        })}
        {hosts.length === 0 && <p className="hint">No remote hosts yet.</p>}
      </div>

      <div className="hub-section">
        <h3>{draft.id ? 'Edit host' : 'Add SSH host'}</h3>
        <div className="hub-grid">
          <label className="field">
            <span className="field-label">Display name (optional)</span>
            <input value={draft.name} placeholder="Build server" onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Host</span>
            <input value={draft.host} placeholder="192.168.1.20 or build.example.com" onChange={(event) => setDraft({ ...draft, host: event.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">User</span>
            <input value={draft.user} placeholder="deploy" onChange={(event) => setDraft({ ...draft, user: event.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Port</span>
            <input type="number" min={1} max={65535} value={draft.port} onChange={(event) => setDraft({ ...draft, port: event.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Identity file (optional)</span>
            <input value={draft.identityPath} placeholder="~/.ssh/id_ed25519" onChange={(event) => setDraft({ ...draft, identityPath: event.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Remote folder</span>
            <input value={draft.remoteRoot} placeholder="~ or /srv/app" onChange={(event) => setDraft({ ...draft, remoteRoot: event.target.value })} />
          </label>
        </div>
        <div className="hub-form-actions">
          <button className="primary" disabled={busy === 'save'} onClick={() => void save()}>
            {draft.id ? 'Save host' : 'Add host'}
          </button>
          {draft.id && (
            <button className="ghost" onClick={() => setDraft(EMPTY_REMOTE)}>
              Cancel
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Cloud agents                                                        */
/* ------------------------------------------------------------------ */

interface CloudJobDraft {
  title: string
  repo: string
  provider: '' | CloudAgentProvider
  model: string
  task: string
}

const EMPTY_CLOUD_JOB: CloudJobDraft = { title: '', repo: '', provider: '', model: '', task: '' }

function CloudTab(): ReactElement {
  const [connection, setConnection] = useState<CloudAgentConnection | null>(null)
  const [endpointDraft, setEndpointDraft] = useState('')
  const [tokenDraft, setTokenDraft] = useState('')
  const [testing, setTesting] = useState(false)
  const [savingConn, setSavingConn] = useState(false)
  const [testResult, setTestResult] = useState<CloudAgentTestResult | null>(null)
  const [connNote, setConnNote] = useState<string | null>(null)
  const [snapshot, setSnapshot] = useState<CloudAgentSnapshot | null>(null)
  const [draft, setDraft] = useState<CloudJobDraft>(EMPTY_CLOUD_JOB)
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string | null>(null)

  async function refresh(): Promise<void> {
    try {
      setSnapshot(await window.smartide.cloudAgents.snapshot())
    } catch (err) {
      setSnapshot((prev) => (prev ? { ...prev, error: cleanError(err) } : prev))
    }
  }

  useEffect(() => {
    let cancelled = false
    void window.smartide.cloudAgents
      .status()
      .then((next) => {
        if (cancelled) return
        setConnection(next)
        setEndpointDraft(next.endpoint)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(cleanError(err))
      })
    void refresh()
    const timer = window.setInterval(() => {
      void refresh()
    }, 2500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [])

  async function testConnection(): Promise<void> {
    setTesting(true)
    setError(null)
    setTestResult(null)
    setConnNote(null)
    try {
      const result = await window.smartide.cloudAgents.test({
        endpoint: endpointDraft.trim(),
        token: tokenDraft.trim() || undefined
      })
      setTestResult(result)
      if (result.ok) await refresh()
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setTesting(false)
    }
  }

  async function saveConnection(): Promise<void> {
    setSavingConn(true)
    setError(null)
    setConnNote(null)
    try {
      const next = await window.smartide.cloudAgents.save({
        endpoint: endpointDraft.trim(),
        token: tokenDraft.trim() || undefined
      })
      setConnection(next)
      setEndpointDraft(next.endpoint)
      setTokenDraft('')
      setConnNote('Connection saved.')
      await refresh()
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setSavingConn(false)
    }
  }

  async function createJob(): Promise<void> {
    setCreating(true)
    setError(null)
    try {
      const input: CloudAgentJobInput = {
        title: draft.title.trim() || undefined,
        repo: draft.repo.trim(),
        task: draft.task.trim(),
        provider: draft.provider || undefined,
        model: draft.model.trim() || undefined
      }
      const job = await window.smartide.cloudAgents.create(input)
      setDraft((prev) => ({ ...prev, title: '', task: '' }))
      setExpanded((prev) => ({ ...prev, [job.id]: true }))
      await refresh()
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setCreating(false)
    }
  }

  async function cancelJob(id: string): Promise<void> {
    setBusy(`${id}:cancel`)
    setError(null)
    try {
      await window.smartide.cloudAgents.cancel(id)
      await refresh()
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  async function removeJob(id: string): Promise<void> {
    setBusy(`${id}:delete`)
    setError(null)
    try {
      await window.smartide.cloudAgents.remove(id)
      await refresh()
    } catch (err) {
      setError(cleanError(err))
    } finally {
      setBusy(null)
    }
  }

  const jobs = snapshot?.jobs ?? []

  return (
    <div className="hub-tab-body">
      <p className="hint">
        Cloud agents run on a standalone daemon (<code>npm run cloud:agentd</code>) that keeps working when SmartIDE is
        closed. Jobs clone a repository into the daemon workspace, edit it with a model, and leave a local commit on a
        <code> smartide-cloud/&lt;job&gt;</code> branch — nothing is pushed.
      </p>
      {error && <p className="hint warn">{error}</p>}

      <div className="hub-section">
        <h3>Daemon connection</h3>
        <p className="hint">
          Start the daemon with <code>SMARTIDE_CLOUD_TOKEN=&lt;your token&gt; npm run cloud:agentd</code>. The token is
          stored encrypted and never shown again.
        </p>
        <div className="hub-grid">
          <label className="field">
            <span className="field-label">Endpoint</span>
            <input
              value={endpointDraft}
              placeholder="http://127.0.0.1:8791"
              onChange={(event) => setEndpointDraft(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Daemon token</span>
            <input
              type="password"
              autoComplete="off"
              value={tokenDraft}
              placeholder={connection?.tokenSet ? 'Saved token — leave blank to keep' : 'Daemon token'}
              onChange={(event) => setTokenDraft(event.target.value)}
            />
          </label>
        </div>
        <div className="hub-form-actions">
          <button className="ghost" disabled={testing || savingConn} onClick={() => void testConnection()}>
            {testing ? 'Testing…' : 'Test connection'}
          </button>
          <button className="primary" disabled={testing || savingConn} onClick={() => void saveConnection()}>
            {savingConn ? 'Saving…' : 'Save connection'}
          </button>
          {connNote && <span className="hint">{connNote}</span>}
        </div>
        {testResult && (
          <p className={`hint ${testResult.ok ? '' : 'warn'}`}>
            {testResult.ok
              ? `Connection OK${testResult.version ? ` — daemon v${testResult.version}` : ''}, token accepted.`
              : testResult.error || 'Connection failed.'}
          </p>
        )}
        {snapshot && (
          <p className={`hint ${snapshot.error ? 'warn' : ''}`}>
            {snapshot.reachable
              ? `Daemon reachable${snapshot.version ? ` (v${snapshot.version})` : ''}.`
              : 'Daemon unreachable.'}{' '}
            {snapshot.tokenSet ? 'Token saved.' : 'No token saved yet.'}
            {snapshot.error ? ` ${snapshot.error}` : ''}
          </p>
        )}
      </div>

      <div className="hub-section">
        <h3>Jobs</h3>
        <div className="hub-list">
          {jobs.map((job: CloudAgentJob) => {
            const active = job.status === 'queued' || job.status === 'running'
            const open = expanded[job.id] ?? false
            const isBusy = busy?.startsWith(`${job.id}:`) ?? false
            const log = job.events
              .map((event) => `${new Date(event.at).toLocaleTimeString([], { hour12: false })} [${event.kind}] ${event.text}`)
              .join('\n')
            return (
              <div className="hub-card" key={job.id} data-job-id={job.id} data-job-status={job.status}>
                <div className="hub-card-head">
                  <div>
                    <strong>{job.title || job.id}</strong>
                    <span className={`hub-pill hub-pill-${job.status}`}>{job.status}</span>
                    <span className="hub-tag">
                      {job.provider && job.model
                        ? `${job.provider}:${job.model}`
                        : job.provider || job.model || 'auto provider'}
                    </span>
                    <span className="hub-tag">{job.repo}</span>
                    <span className="hub-tag">{formatWhen(job.createdAt)}</span>
                  </div>
                  <div className="hub-card-actions">
                    <button
                      className="ghost"
                      onClick={() => setExpanded((prev) => ({ ...prev, [job.id]: !open }))}
                    >
                      {open ? 'Hide events' : 'Show events'}
                    </button>
                    {active ? (
                      <button className="ghost danger" disabled={isBusy} onClick={() => void cancelJob(job.id)}>
                        {busy === `${job.id}:cancel` ? 'Cancelling…' : 'Cancel'}
                      </button>
                    ) : (
                      <button className="ghost danger" disabled={isBusy} onClick={() => void removeJob(job.id)}>
                        {busy === `${job.id}:delete` ? 'Deleting…' : 'Delete'}
                      </button>
                    )}
                  </div>
                </div>
                {job.status === 'queued' && <p className="hint">Waiting for a free daemon worker…</p>}
                {job.status === 'running' && <p className="hint">Running on the cloud daemon…</p>}
                {job.error && <p className="hint warn">{job.error}</p>}
                {job.result && (
                  <div className="hub-cloud-result">
                    <span className="field-label">Result</span>
                    <pre className="hub-output">{job.result}</pre>
                  </div>
                )}
                {(job.branch || job.commit || job.changedFiles.length > 0) && (
                  <div className="hub-cloud-meta">
                    {job.branch && <span className="hub-tag">branch {job.branch}</span>}
                    {job.commit && <span className="hub-tag">commit {job.commit.slice(0, 10)}</span>}
                    {job.changedFiles.map((file) => (
                      <span className="hub-tag" key={file}>
                        {file}
                      </span>
                    ))}
                  </div>
                )}
                {open && <pre className="hub-output">{log || '(no events yet)'}</pre>}
              </div>
            )
          })}
          {jobs.length === 0 && (
            <p className="hint">
              {snapshot?.reachable ? 'No cloud jobs yet.' : 'Connect to a daemon to see its jobs.'}
            </p>
          )}
        </div>
      </div>

      <div className="hub-section">
        <h3>Start a cloud job</h3>
        <div className="hub-grid">
          <label className="field">
            <span className="field-label">Title (optional)</span>
            <input
              value={draft.title}
              placeholder="Fix failing tests"
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Repository URL</span>
            <input
              value={draft.repo}
              placeholder="https://github.com/owner/repo.git"
              onChange={(event) => setDraft({ ...draft, repo: event.target.value })}
            />
          </label>
          <label className="field">
            <span className="field-label">Provider</span>
            <select
              value={draft.provider}
              onChange={(event) =>
                setDraft({ ...draft, provider: event.target.value as '' | CloudAgentProvider })
              }
            >
              <option value="">Auto (daemon environment)</option>
              <option value="anthropic">Anthropic</option>
              <option value="openai">OpenAI-compatible</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Model (optional)</span>
            <input
              value={draft.model}
              placeholder="Provider default"
              onChange={(event) => setDraft({ ...draft, model: event.target.value })}
            />
          </label>
          <label className="field hub-grid-wide">
            <span className="field-label">Task</span>
            <textarea
              rows={4}
              value={draft.task}
              placeholder="Describe the change the cloud agent should make…"
              onChange={(event) => setDraft({ ...draft, task: event.target.value })}
            />
          </label>
        </div>
        <div className="hub-form-actions">
          <button
            className="primary"
            disabled={creating || !draft.task.trim() || !draft.repo.trim()}
            onClick={() => void createJob()}
          >
            {creating ? 'Starting…' : 'Start job'}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Dialog shell                                                        */
/* ------------------------------------------------------------------ */

export function HubDialog({ projects, onClose }: HubDialogProps): ReactElement {
  const [tab, setTab] = useState<HubTab>('agents')

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="sheet ide-sheet hub-sheet" onMouseDown={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <div>
            <h2>Hub</h2>
            <span className="hint">{TABS.find((item) => item.id === tab)?.title}</span>
          </div>
          <div className="win-actions">
            <button className="ghost" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        <div className="tabs hub-tabs">
          {TABS.map((item) => (
            <button
              key={item.id}
              className={`tab ${tab === item.id ? 'on' : ''}`}
              onClick={() => setTab(item.id)}
              title={item.title}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="hub-body">
          {tab === 'agents' && <AgentsTab />}
          {tab === 'workflows' && <WorkflowsTab projects={projects} />}
          {tab === 'automations' && <AutomationsTab projects={projects} />}
          {tab === 'plugins' && <PluginsTab />}
          {tab === 'remote' && <RemoteTab />}
          {tab === 'cloud' && <CloudTab />}
        </div>
      </div>
    </div>
  )
}
