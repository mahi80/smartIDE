import type { PlanInfo, PlanStepInfo, PlanValidation, PlanValidationIssue } from './types.ts'
import { foundationStepIndex, normalizeRequirementId, normalizeRequirementIds, planLayers } from './plan.ts'

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '').toLowerCase()
}

function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

export function sharesOwnership(a: PlanStepInfo, b: PlanStepInfo): boolean {
  const paths = (step: PlanStepInfo) => step.owns.map((path) => normalizePath(path.split(/[?*]/)[0])).filter((path) => path !== '.')
  const left = paths(a)
  const right = paths(b)
  return !left.length || !right.length || left.some((x) => right.some((y) => !x || !y || pathsOverlap(x, y)))
}

function cleanHeading(raw: string): string {
  return raw.replace(/\*\*|__/g, '').replace(/`+/g, '').replace(/\s+/g, ' ').trim()
}

export function designHeadings(doc: string): string[] {
  const headings: string[] = []
  let inFence = false
  for (const line of String(doc ?? '').split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = line.match(/^#{1,3}\s+(.+?)\s*#*\s*$/)
    if (match) headings.push(cleanHeading(match[1]))
  }
  return headings
}

function designRefMatches(ref: string, headings: string[]): boolean {
  const needle = normalizePath(cleanHeading(ref).replace(/^§\s*/, ''))
  if (!needle) return false
  return headings.some((heading) => {
    const candidate = normalizePath(heading)
    if (!candidate) return false
    return candidate === needle || candidate.includes(needle) || needle.includes(candidate)
  })
}

function stepLabel(step: PlanStepInfo): string {
  return step.label || step.id
}

function ownershipConflicts(
  steps: PlanStepInfo[],
  layers: string[][]
): Array<{ steps: string[]; path: string }> {
  const layerOf = new Map<string, number>()
  layers.forEach((layer, index) => {
    for (const id of layer) layerOf.set(id, index)
  })
  const conflicts: Array<{ steps: string[]; path: string }> = []
  const seen = new Set<string>()
  for (let i = 0; i < steps.length; i += 1) {
    const left = steps[i]
    const layer = layerOf.get(left.id)
    if (layer === undefined) continue
    const leftOwns = left.owns.map(normalizePath).filter(Boolean)
    for (let j = i + 1; j < steps.length; j += 1) {
      const right = steps[j]
      if (layerOf.get(right.id) !== layer) continue
      const rightOwns = right.owns.map(normalizePath).filter(Boolean)
      for (const a of leftOwns) {
        const b = rightOwns.find((candidate) => pathsOverlap(a, candidate))
        if (b === undefined) continue
        const path = a.length <= b.length ? a : b
        const key = `${left.id}|${right.id}|${path}`
        if (seen.has(key)) continue
        seen.add(key)
        conflicts.push({ steps: [stepLabel(left), stepLabel(right)], path })
      }
    }
  }
  return conflicts
}

export function validatePlanDraft(
  plan: Pick<PlanInfo, 'steps'>,
  designDoc: string,
  requirementCatalog: string[]
): PlanValidation {
  const catalog = [...new Set(requirementCatalog.map(normalizeRequirementId).filter((id): id is string => id !== null))]
  const catalogSet = new Set(catalog)
  const hasDesign = String(designDoc ?? '').trim().length > 0
  const headings = hasDesign ? designHeadings(designDoc) : []

  const coveredSet = new Set<string>()
  const unknown: PlanValidation['unknown'] = []
  const missingDesignRef: string[] = []
  const unmatchedDesignRef: PlanValidation['unmatchedDesignRef'] = []

  for (const step of plan.steps) {
    const label = stepLabel(step)
    for (const id of normalizeRequirementIds(step.requirements)) {
      if (catalogSet.has(id)) coveredSet.add(id)
      else if (catalog.length > 0) unknown.push({ stepId: step.id, label, id })
    }
    if (!hasDesign) continue
    const ref = String(step.designRef ?? '').trim()
    if (!ref) {
      missingDesignRef.push(label)
    } else if (headings.length > 0 && !designRefMatches(ref, headings)) {
      unmatchedDesignRef.push({ stepId: step.id, label, ref })
    }
  }

  const covered = catalog.filter((id) => coveredSet.has(id))
  const uncovered = catalog.filter((id) => !coveredSet.has(id))
  const foundation = foundationStepIndex(plan.steps)
  const orphanSteps =
    foundation < 0
      ? []
      : plan.steps
          .filter((step, index) => index > foundation && step.dependsOn.length === 0)
          .map(stepLabel)
  const conflicts = ownershipConflicts(plan.steps, planLayers(plan.steps))

  const issues: PlanValidationIssue[] = []
  if (!hasDesign) {
    issues.push({
      severity: 'warn',
      message: 'No saved design document; requirement coverage and design references were not validated.'
    })
  } else if (catalog.length === 0) {
    issues.push({
      severity: 'warn',
      message: 'The saved design has no numbered requirements; requirement coverage was not validated.'
    })
  }
  if (uncovered.length > 0) {
    issues.push({
      severity: 'warn',
      message: `Uncovered design requirements: ${uncovered.join(', ')}`
    })
  }
  if (unknown.length > 0) {
    issues.push({
      severity: 'warn',
      message: `Unknown requirement IDs: ${unknown
        .map((item) => `${item.label} ${item.id}`)
        .join(', ')}`
    })
  }
  if (missingDesignRef.length > 0) {
    issues.push({
      severity: 'warn',
      message: `Steps without a design reference: ${missingDesignRef.join(', ')}`
    })
  }
  if (unmatchedDesignRef.length > 0) {
    issues.push({
      severity: 'warn',
      message: `Design references not found in the saved design: ${unmatchedDesignRef
        .map((item) => `${item.label} "${item.ref}"`)
        .join(', ')}`
    })
  }
  if (orphanSteps.length > 0) {
    issues.push({
      severity: 'warn',
      message: `Steps without dependencies: ${orphanSteps.join(', ')}`
    })
  }
  for (const conflict of conflicts) {
    issues.push({
      severity: 'warn',
      message: `Parallel steps ${conflict.steps.join(' and ')} both own or overlap ${conflict.path}`
    })
  }

  return {
    catalog,
    covered,
    uncovered,
    unknown,
    missingDesignRef,
    unmatchedDesignRef,
    orphanSteps,
    ownershipConflicts: conflicts,
    issues,
    ok: issues.length === 0
  }
}
