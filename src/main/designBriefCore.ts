import type { PlanInfo, RunInfo } from '../shared/types.ts'

interface DocSection {
  heading: string
  body: string[]
}

function splitSections(doc: string): { title: string; summary: string[]; sections: DocSection[] } {
  const lines = String(doc ?? '').replace(/\r\n/g, '\n').split('\n')
  let title = 'Design document'
  const summary: string[] = []
  const sections: DocSection[] = []
  let current: DocSection | null = null
  for (const raw of lines) {
    const line = raw.trimEnd()
    const h1 = line.match(/^#\s+(.+?)\s*$/)
    if (h1 && sections.length === 0 && !current) {
      title = h1[1].trim()
      continue
    }
    const heading = line.match(/^##\s+(.+?)\s*$/)
    if (heading) {
      if (current) sections.push(current)
      current = { heading: heading[1].trim(), body: [] }
      continue
    }
    if (!current) {
      if (/^>\s*/.test(line.trim())) summary.push(line.trim().replace(/^>\s*/, '').trim())
      continue
    }
    current.body.push(line)
  }
  if (current) sections.push(current)
  return { title, summary, sections }
}

function meaningfulLines(body: string[]): string[] {
  return body
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0 && !/^-\s*[^:]+:\s*$/.test(line))
}

function looksLikeRequirements(section: DocSection): boolean {
  return (
    /\b(FR|NFR|INF)-\d/i.test(section.heading) ||
    /functional requirements|non-functional requirements|inferred requirements/i.test(section.heading) ||
    section.body.some((line) => /\b(FR|NFR|INF)-\d/i.test(line))
  )
}

function looksLikeRationale(heading: string): boolean {
  return /decision|rationale|why/i.test(heading)
}

export function buildDesignBrief(doc: string, maxChars = 7_000): string {
  const { title, summary, sections } = splitSections(doc)
  if (!sections.length) return ''
  const parts: string[] = [`# ${title}`]
  const cleanSummary = summary.map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean)
  if (cleanSummary.length) parts.push(cleanSummary.slice(0, 3).join(' '))

  const rendered: string[] = []
  for (const section of sections) {
    const lines = meaningfulLines(section.body)
    if (!lines.length) continue
    const rationale = looksLikeRationale(section.heading)
    const requirements = looksLikeRequirements(section)
    if (rationale) {
      const body = section.body
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join('\n')
      rendered.push(`## ${section.heading}\n${body.slice(0, 3_500)}`)
      continue
    }
    if (requirements) {
      const body = lines
        .map((line) => line.slice(0, 260))
        .slice(0, 24)
        .join('\n')
      rendered.push(`## ${section.heading}\n${body.slice(0, 2_000)}`)
      continue
    }
    const first = lines[0].slice(0, 320)
    rendered.push(`## ${section.heading}\n${first}`)
  }

  const body = rendered.join('\n\n')
  const full = `${parts.join('\n')}\n\n${body}`.trim()
  if (full.length <= maxChars) return full
  return `${full.slice(0, maxChars).trimEnd()}\n…(design brief truncated)`
}

function describeStep(step: PlanInfo['steps'][number]): string {
  const requirements = step.requirements?.length ? ` [${step.requirements.join(', ')}]` : ''
  return `${step.label || step.id} ${step.status} — ${step.title}${requirements}`
}

export function buildBuildSummary(
  plans: PlanInfo[],
  runs: RunInfo[],
  maxLength = 3_000
): string {
  const lines: string[] = []
  const activePlan =
    plans.find((plan) => plan.status === 'running' || plan.status === 'interrupted') ??
    plans.find((plan) => plan.steps.some((step) => step.runId)) ??
    plans[0] ??
    null

  if (activePlan) {
    const steps = activePlan.steps.map(describeStep).join('; ')
    const progress = `${activePlan.steps.filter((step) => step.status === 'done').length}/${activePlan.steps.length} steps done`
    lines.push(
      `Plan "${activePlan.title}" (${activePlan.status}${activePlan.merged ? ', merged into main' : ''}, ${progress}): ${steps}.`
    )
    if (activePlan.error) lines.push(`Plan error: ${activePlan.error}`)
    const plannedRuns = new Set(
      activePlan.steps.map((step) => step.runId).filter((id): id is string => Boolean(id))
    )
    const otherRuns = runs.filter((run) => !plannedRuns.has(run.id))
    for (const run of otherRuns.slice(0, 6)) {
      lines.push(
        `Standalone run "${run.title}"${run.label ? ` (${run.label})` : ''}: ${run.status}.`
      )
    }
  } else if (runs.length) {
    for (const run of runs.slice(0, 8)) {
      lines.push(
        `Run "${run.title}"${run.label ? ` (${run.label})` : ''}: ${run.status}.`
      )
    }
  }

  if (!lines.length) return ''
  const text = lines.join('\n')
  return text.length <= maxLength ? text : `${text.slice(0, maxLength).trimEnd()}\n…(truncated)`
}

function runMemoryLine(run: RunInfo): string {
  const meta = [`${run.status}`]
  if (run.leadReview) meta.push('team lead review')
  if (run.label) meta.push(run.label)
  if (run.branch) meta.push(`branch ${run.branch}`)
  const parts = [`- Run "${run.title}" (${meta.join(', ')})`]
  const files = run.changedFiles.map((change) => change.path)
  if (files.length) {
    const head = files.slice(0, 6).join(', ')
    parts.push(`files: ${head}${files.length > 6 ? ` (+${files.length - 6} more)` : ''}`)
  }
  if (run.pendingApproval) parts.push(`waiting for approval: ${run.pendingApproval.command}`)
  if (run.error) parts.push(`error: ${run.error.replace(/\s+/g, ' ').slice(0, 220)}`)
  else if (run.summary) parts.push(`summary: ${run.summary.replace(/\s+/g, ' ').slice(0, 240)}`)
  return parts.join('; ')
}

export function buildRunMemory(
  plans: PlanInfo[],
  runs: RunInfo[],
  maxLength = 2_600
): string {
  const runsById = new Map(runs.map((run) => [run.id, run]))
  const plannedRunIds = new Set<string>()
  const lines: string[] = []
  const relevantPlans = plans
    .filter(
      (plan) =>
        plan.status === 'running' ||
        plan.status === 'interrupted' ||
        plan.steps.some((step) => Boolean(step.runId))
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 3)

  for (const plan of relevantPlans) {
    const done = plan.steps.filter((step) => step.status === 'done').length
    lines.push(
      `- Plan "${plan.title}" (${plan.status}, ${done}/${plan.steps.length} steps done${plan.merged ? ', merged' : ''})`
    )
    for (const step of plan.steps.slice(0, 8)) {
      if (step.runId) plannedRunIds.add(step.runId)
      const run = step.runId ? runsById.get(step.runId) : undefined
      let line = `  - ${step.label || step.id} [${step.status}] ${step.title}`
      if (run) {
        line += ` — run ${run.status}`
        const files = run.changedFiles.map((change) => change.path)
        if (files.length) line += `, files: ${files.slice(0, 4).join(', ')}`
        if (run.pendingApproval) line += `, waiting for approval: ${run.pendingApproval.command}`
        if (run.error) line += `, error: ${run.error.replace(/\s+/g, ' ').slice(0, 160)}`
      }
      lines.push(line)
    }
    if (plan.leadRunId) {
      const lead = runsById.get(plan.leadRunId)
      lines.push(`  - Team lead review: ${lead ? lead.status : 'queued'}`)
    }
    if (plan.error) lines.push(`  Plan error: ${plan.error.replace(/\s+/g, ' ').slice(0, 200)}`)
  }

  const standalone = runs.filter(
    (run) => !plannedRunIds.has(run.id) && (run.worktree || run.status === 'running')
  )
  for (const run of standalone.slice(0, 8)) lines.push(runMemoryLine(run))

  if (!lines.length) return ''
  const text = [
    'Background agent memory (shared orchestrator state for plans and runs; use it to answer what the agents are doing. It refreshes with each chat request and can lag a few seconds.)',
    ...lines
  ].join('\n')
  return text.length <= maxLength ? text : `${text.slice(0, maxLength).trimEnd()}\n…(truncated)`
}
