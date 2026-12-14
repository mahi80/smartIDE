import type { PlanStatus, PlanStepInfo } from './types'

export interface PlanDraftStep {
  id: string
  title: string
  task: string
  dependsOn: string[]
}

export interface PlanDraft {
  title: string
  steps: PlanDraftStep[]
}

export const MAX_PLAN_STEPS = 8

function cleanText(value: unknown, cap: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, cap) : ''
}

function cleanTask(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 4000) : ''
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) {
    throw new Error('The planner did not return a JSON object.')
  }
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    throw new Error('The planner returned invalid JSON.')
  }
}

export function parsePlanText(text: string, fallbackTitle: string): PlanDraft {
  const raw = extractJson(text) as { title?: unknown; steps?: unknown }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.steps)) {
    throw new Error('The planner response has no steps array.')
  }
  const steps: PlanDraftStep[] = []
  const seen = new Set<string>()
  for (const item of raw.steps.slice(0, MAX_PLAN_STEPS)) {
    if (!item || typeof item !== 'object') continue
    const step = item as Record<string, unknown>
    let id = cleanText(step.id, 16).toLowerCase().replace(/[^a-z0-9_-]/g, '')
    if (!id || seen.has(id)) id = `s${steps.length + 1}`
    while (seen.has(id)) id = `${id}x`
    const title = cleanText(step.title ?? step.name, 120)
    const task = cleanTask(step.task ?? step.description ?? step.instructions)
    if (!title || !task) continue
    const rawDeps = Array.isArray(step.dependsOn)
      ? step.dependsOn
      : Array.isArray(step.depends_on)
        ? step.depends_on
        : []
    const dependsOn: string[] = []
    for (const dep of rawDeps) {
      const clean = cleanText(dep, 16).toLowerCase()
      if (!clean || clean === id || !seen.has(clean)) continue
      if (!dependsOn.includes(clean)) dependsOn.push(clean)
    }
    seen.add(id)
    steps.push({ id, title, task, dependsOn })
  }
  if (steps.length < 2) {
    throw new Error('The planner produced fewer than two usable steps.')
  }
  if (planLayers(steps).flat().length !== steps.length) {
    throw new Error('The planner produced a cyclic dependency graph.')
  }
  const title = cleanText(raw.title, 120) || fallbackTitle
  return { title, steps }
}

export function planLayers(steps: Pick<PlanDraftStep, 'id' | 'dependsOn'>[]): string[][] {
  const remaining = new Map(steps.map((step) => [step.id, new Set(step.dependsOn)]))
  const done = new Set<string>()
  const layers: string[][] = []
  while (remaining.size) {
    const layer = [...remaining.entries()]
      .filter(([, deps]) => [...deps].every((dep) => done.has(dep) || !remaining.has(dep)))
      .map(([id]) => id)
    if (!layer.length) {
      break
    }
    layers.push(layer)
    for (const id of layer) {
      done.add(id)
      remaining.delete(id)
    }
  }
  return layers
}

export function derivePlanStatus(steps: PlanStepInfo[], started: boolean): PlanStatus {
  if (!started) return 'draft'
  if (steps.some((step) => step.status === 'running')) return 'running'
  if (steps.some((step) => step.status === 'interrupted')) return 'interrupted'
  if (steps.every((step) => step.status === 'done')) return 'done'
  if (steps.some((step) => step.status === 'failed')) return 'failed'
  if (steps.every((step) => step.status === 'cancelled')) return 'cancelled'
  return 'running'
}

export function planProgress(steps: PlanStepInfo[]): { done: number; total: number } {
  return { done: steps.filter((step) => step.status === 'done').length, total: steps.length }
}
