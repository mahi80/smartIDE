import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PlanHistory, PlanInfo, PlanTaskEdit, PlanVersion } from '../shared/types.ts'
import { normalizeRequirementIds, planOrder } from '../shared/plan.ts'
import { normalizeDiscovery } from '../shared/mayaTeam.ts'
import { validatePlanDraft } from '../shared/planValidation.ts'
import { buildAcceptanceMatrix, parseDesignRequirements } from './acceptanceCore.ts'
import { sameRoot, scopeDirName } from './projectScope.ts'

function fingerprint(version: PlanVersion): string {
  return createHash('sha256').update(JSON.stringify({ ...version, hash: '' })).digest('hex')
}

export function findVersion(history: PlanHistory, id: string): PlanVersion {
  const version = history.versions.find((item) => item.id === id)
  if (!version) throw new Error('Plan version not found in this workspace.')
  if (version.hash !== fingerprint(version)) throw new Error('The stored plan snapshot has changed. Build cancelled.')
  return version
}

export function editTasks(source: PlanInfo, changes: PlanTaskEdit[]): PlanInfo {
  if (!Array.isArray(changes) || changes.length !== source.steps.length) throw new Error('Supply all plan steps.')
  const plan = structuredClone(source)
  for (const step of plan.steps) {
    const edit = changes.find((item) => item?.id === step.id)
    if (!edit || typeof edit.task !== 'string' || edit.task.trim().length < 4 || edit.task.length > 20_000) {
      throw new Error(`Give ${step.label} a task of 4 to 20,000 characters.`)
    }
    if (!Array.isArray(edit.requirements) || edit.requirements.some((id) => typeof id !== 'string' || !normalizeRequirementIds([id]).length)) {
      throw new Error(`Check requirement IDs for ${step.label}.`)
    }
    step.task = edit.task.trim()
    step.requirements = normalizeRequirementIds(edit.requirements)
    if (new Set(edit.requirements.map((item) => item.trim().toUpperCase())).size > step.requirements.length) {
      throw new Error(`Split ${step.label} into smaller tasks. A step supports up to 24 requirement IDs.`)
    }
  }
  if (plan.team) {
    const changed = plan.steps.filter((step, i) => step.task !== source.steps[i].task)
    if (changed.length) {
      const { brief, mode, answers } = plan.team
      const revised = normalizeDiscovery(brief, [plan.goal, ...answers, ...changed.map((step) => step.task)].join('\n'), mode)
      if (revised.roles.some((role) => !brief.roles.includes(role)) || revised.checkpoints.some((item) => !brief.checkpoints.includes(item))) {
        throw new Error('This change needs a new team or approval. Add it to the goal and ask Maya to review it again.')
      }
    }
  }
  return plan
}

export function addDraft(history: PlanHistory, plan: PlanInfo, design: string, baseSha: string, target: string, parentId?: string): PlanVersion {
  const parent = parentId ? findVersion(history, parentId) : null
  const planId = parent?.planId ?? plan.id
  const family = history.versions.filter((item) => item.planId === planId)
  const ids = parseDesignRequirements(design).map((entry) => entry.id)
  const createdAt = Date.now()
  const draft: PlanVersion = {
    id: randomUUID(), planId, parentId: parent?.id ?? null,
    version: `v1.${family.filter((item) => item.state === 'published').length}`,
    state: 'draft', revision: 1 + (family.find((item) => item.state === 'draft')?.revision ?? 0),
    createdAt, baseSha, target, hash: '', design, plan,
    acceptance: buildAcceptanceMatrix(design, [plan], [], createdAt),
    validation: validatePlanDraft(plan, design, ids)
  }
  draft.hash = fingerprint(draft)
  history.versions.unshift(draft)
  return draft
}

export function publishDraft(history: PlanHistory, id: string, design: string): PlanVersion {
  const source = findVersion(history, id)
  if (source.state !== 'draft' || history.versions.some((v) => v.planId === source.planId && v.version === source.version && v.state === 'published')) {
    throw new Error('This version has already been published. Fork a new draft.')
  }
  if (source.design !== design) throw new Error('The saved design or acceptance criteria changed. Refresh the draft before approval.')
  if (source.plan.team && (source.validation.uncovered.length || source.validation.unknown.length)) {
    throw new Error('Match all saved requirements to tasks before approving Maya’s plan.')
  }
  const steps = source.plan.steps
  if (!steps.length || planOrder(steps).length !== steps.length || steps.some((step) => step.dependsOn.some((dep) => !steps.some((s) => s.id === dep)))) {
    throw new Error('Repair the plan dependencies before approval.')
  }
  const version: PlanVersion = { ...source, state: 'published', createdAt: Date.now(), id: randomUUID(), parentId: source.id }
  version.hash = fingerprint(version)
  history.versions.unshift(version)
  return version
}

export function createBuild(history: PlanHistory, id: string, buildRoot: string, leadReview: boolean): PlanInfo {
  const snapshot = findVersion(history, id)
  if (snapshot.state !== 'published') throw new Error('Publish the plan before starting a build.')
  const family = history.builds.filter((item) => item.delivery?.planId === snapshot.planId)
  if (family.some((item) => ['running', 'interrupted'].includes(item.status))) {
    throw new Error('Finish, resume or cancel the active build of this plan first.')
  }
  const buildNumber = 1 + family.filter((item) => item.delivery?.versionId === id).length
  const build = structuredClone(snapshot.plan)
  build.id = `b${randomUUID().replaceAll('-', '').slice(0, 16)}`
  build.title = `${snapshot.version} · Build ${buildNumber} — ${build.title}`
  build.createdAt = build.updatedAt = Date.now()
  build.status = 'running'
  build.delivery = {
    versionId: id, planId: snapshot.planId, version: snapshot.version, buildNumber,
    baseSha: snapshot.baseSha, target: snapshot.target, leadReview,
    branch: `smartide/plan/${snapshot.planId}/${snapshot.version}/build-${buildNumber}-${build.id.slice(-6)}`,
    directory: join(buildRoot, build.id)
  }
  history.builds.unshift(build)
  return build
}

export class PlanVersionStore {
  private readonly directory: string
  private queue: Promise<void> = Promise.resolve()

  constructor(directory: string) {
    this.directory = directory
  }

  private file(root: string): string {
    return join(this.directory, `${scopeDirName(root)}.json`)
  }

  async history(root: string): Promise<PlanHistory> {
    let data: string
    try {
      data = await readFile(this.file(root), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { versions: [], builds: [] }
      throw error
    }
    const history: PlanHistory = JSON.parse(data)
    if (history.versions.some((v) => !sameRoot(root, v.plan.root)) || history.builds.some((b) => !sameRoot(root, b.root))) {
      throw new Error('Plan history belongs to a different workspace.')
    }
    return history
  }

  update<T>(root: string, change: (history: PlanHistory) => T): Promise<T> {
    const next = this.queue.then(async () => {
      const history = await this.history(root)
      const result = change(history)
      await mkdir(this.directory, { recursive: true })
      const file = this.file(root)
      await writeFile(`${file}.tmp`, JSON.stringify(history), { mode: 0o600 })
      await rename(`${file}.tmp`, file)
      return result
    })
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }

  saveBuild(plan: PlanInfo): Promise<void> {
    const copy = structuredClone(plan)
    return this.update(plan.root, (history) => {
      const index = history.builds.findIndex((build) => build.id === copy.id)
      if (index < 0) throw new Error('Build record not found.')
      if (history.builds[index].revision <= copy.revision) history.builds[index] = copy
    })
  }
}
