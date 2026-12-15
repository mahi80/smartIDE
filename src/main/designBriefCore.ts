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
    /\b(FR|NFR)-\d/i.test(section.heading) ||
    /functional requirements|non-functional requirements/i.test(section.heading) ||
    section.body.some((line) => /\b(FR|NFR)-\d/i.test(line))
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
