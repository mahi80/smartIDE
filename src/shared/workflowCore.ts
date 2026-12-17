import type { Provider } from './types'
import { isOverrideProvider, normalizeModelOption, parseModelSpec } from './modelSpec.ts'

export interface SubagentDef {
  id: string
  name: string
  description: string
  instructions: string
  provider: Provider | null
  model: string | null
  builtin?: boolean
}

export interface SubagentInput {
  id?: unknown
  name?: unknown
  description?: unknown
  instructions?: unknown
  provider?: unknown
  model?: unknown
}

export function slugifyName(input: unknown): string {
  return String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

export function validateSubagent(raw: SubagentInput | null | undefined): SubagentDef {
  if (!raw || typeof raw !== 'object') throw new Error('Describe the subagent.')
  const name = String(raw.name ?? '').trim().slice(0, 48)
  const id = slugifyName(raw.id || raw.name)
  if (name.length < 2) throw new Error('Name the subagent (2-48 characters).')
  if (id.length < 2) throw new Error('Subagent name needs at least two letters or digits.')
  const instructions = String(raw.instructions ?? '').replace(/\r\n/g, '\n').trim()
  if (instructions.length < 10) throw new Error('Write at least 10 characters of instructions.')
  if (instructions.length > 20_000) throw new Error('Keep instructions under 20,000 characters.')
  const description = String(raw.description ?? '').trim().slice(0, 300)
  const options = normalizeModelOption(raw.provider, raw.model)
  return { id, name, description, instructions, provider: options.provider, model: options.model }
}

export function formatSubagentPrompt(def: Pick<SubagentDef, 'name' | 'description' | 'instructions'>): string {
  const lines = [`## Subagent role: ${def.name}`]
  if (def.description) lines.push(def.description)
  lines.push(`Follow these role instructions while still obeying the project rules above:\n${def.instructions}`)
  return lines.join('\n\n')
}

export interface WorkflowStep {
  id: string
  title: string
  task: string
  subagent: string | null
  provider: Provider | null
  model: string | null
  dependsOn: string[]
}

export interface WorkflowStepInput {
  id?: unknown
  title?: unknown
  task?: unknown
  subagent?: unknown
  provider?: unknown
  model?: unknown
  dependsOn?: unknown
}

export interface WorkflowDef {
  id: string
  name: string
  description: string
  root: string
  steps: WorkflowStep[]
  autoApprove: boolean
  createdAt: number
  updatedAt: number
}

export interface WorkflowInput {
  id?: unknown
  name?: unknown
  description?: unknown
  root?: unknown
  steps?: unknown
  autoApprove?: unknown
}

export interface ValidWorkflowInput {
  name: string
  description: string
  root: string
  steps: WorkflowStep[]
  autoApprove: boolean
}

export const MAX_WORKFLOW_STEPS = 12

function cleanStepText(value: unknown, cap: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, cap) : ''
}

export function validateWorkflowInput(raw: WorkflowInput | null | undefined): ValidWorkflowInput {
  if (!raw || typeof raw !== 'object') throw new Error('Describe the workflow.')
  const name = cleanStepText(raw.name, 80)
  if (name.length < 2) throw new Error('Name the workflow (2-80 characters).')
  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 500) : ''
  const root = String(raw.root ?? '').trim()
  if (!root) throw new Error('Choose a project folder for the workflow.')
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) throw new Error('Add at least one step.')
  if (raw.steps.length > MAX_WORKFLOW_STEPS) throw new Error(`Keep workflows to ${MAX_WORKFLOW_STEPS} steps or fewer.`)
  const steps: WorkflowStep[] = []
  const ids = new Set<string>()
  for (let index = 0; index < raw.steps.length; index += 1) {
    const item = raw.steps[index] as WorkflowStepInput | null
    if (!item || typeof item !== 'object') throw new Error(`Step ${index + 1} is empty.`)
    let id = slugifyName(item.id || `step-${index + 1}`) || `step-${index + 1}`
    while (ids.has(id)) id = `${id}-${index + 1}`
    const title = cleanStepText(item.title, 80) || `Step ${index + 1}`
    const task = typeof item.task === 'string' ? item.task.replace(/\r\n/g, '\n').trim() : ''
    if (task.length < 8) throw new Error(`Step ${index + 1} ("${title}") needs a task of at least 8 characters.`)
    if (task.length > 20_000) throw new Error(`Step ${index + 1} task is too long.`)
    const spec = parseModelSpec(typeof item.model === 'string' ? item.model : null)
    const options = normalizeModelOption(isOverrideProvider(item.provider) ? item.provider : spec.provider, spec.model)
    const dependsOn: string[] = []
    for (const rawDep of Array.isArray(item.dependsOn) ? item.dependsOn : []) {
      const dep = slugifyName(rawDep)
      if (!dep) continue
      if (dep === id) throw new Error(`Step "${title}" cannot depend on itself.`)
      if (!ids.has(dep)) {
        throw new Error(`Step "${title}" depends on "${dep}", which is not an earlier step.`)
      }
      if (!dependsOn.includes(dep)) dependsOn.push(dep)
    }
    ids.add(id)
    steps.push({
      id,
      title,
      task,
      subagent: typeof item.subagent === 'string' && item.subagent.trim() ? item.subagent.trim().slice(0, 60) : null,
      provider: options.provider,
      model: options.model,
      dependsOn
    })
  }
  return {
    name,
    description,
    root,
    steps,
    autoApprove: raw.autoApprove !== false
  }
}

export type WorkflowStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'blocked'

export type WorkflowRunStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled' | 'blocked'

export interface WorkflowRunStep {
  id: string
  title: string
  task: string
  subagent: string | null
  provider: Provider | null
  model: string | null
  dependsOn: string[]
  status: WorkflowRunStepStatus
  runId: string | null
  branch: string | null
  error: string | null
}

export interface WorkflowRunState {
  id: string
  workflowId: string
  name: string
  root: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  steps: WorkflowRunStep[]
  startedAt: number
  finishedAt: number | null
  error: string | null
}

export interface WorkflowsSnapshot {
  workflows: WorkflowDef[]
  runs: WorkflowRunState[]
}

export interface WorkflowSaveInput {
  id?: string
  name?: unknown
  description?: unknown
  root?: unknown
  steps?: unknown
  autoApprove?: unknown
}

export function readyWorkflowSteps(
  steps: Array<{ id: string; status: WorkflowStepStatus }>,
  statuses: Map<string, WorkflowStepStatus>
): string[] {
  const ready: string[] = []
  for (const step of steps) {
    if (step.status !== 'pending') continue
    if (statuses.get(step.id) !== 'pending') continue
    ready.push(step.id)
  }
  return ready
}

export function isWorkflowProvider(value: unknown): value is Provider {
  return isOverrideProvider(value)
}
