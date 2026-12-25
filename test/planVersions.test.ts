import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PlanHistory, PlanInfo } from '../src/shared/types.ts'
import { addDraft, createBuild, editTasks, findVersion, PlanVersionStore, publishDraft } from '../src/main/planVersions.ts'
import { sharesOwnership } from '../src/shared/planValidation.ts'

const design = '# Design\nFR-1: Retain reports\nSEC-2: Redact exports'
const sha = 'a'.repeat(40)
function fixture(root = 'demo'): PlanInfo {
  return {
    id: 'p1', root, title: 'Reports', goal: 'Display reports', status: 'draft', revision: 1,
    createdAt: 1, updatedAt: 1, merged: false, checkpoint: 'file', autoApprove: false, error: null,
    steps: [{ id: 'reports', label: '#1', task: 'Add reports', title: 'Reports', designRef: 'Design',
      requirements: ['FR-1'], owns: ['reports'], dependsOn: [], status: 'pending', runId: null,
      branch: null, worktree: null, baseSha: null }]
  }
}

test('history freezes inputs and refuses stale approvals and modified snapshots', () => {
  const history: PlanHistory = { versions: [], builds: [] }
  const draft = addDraft(history, fixture(), design, sha, 'main')
  assert.deepEqual(draft.validation.uncovered, ['SEC-2'])
  assert.throws(() => createBuild(history, draft.id, 'builds', true), /Publish/)
  assert.throws(() => publishDraft(history, draft.id, `${design}!`), /changed/)
  const version = publishDraft(history, draft.id, design)
  assert.throws(() => publishDraft(history, draft.id, design), /already/)
  const changes = [{ id: 'reports', task: 'Redact reports', requirements: ['FR-1', 'SEC-2'] }]
  const next = addDraft(history, editTasks(version.plan, changes), design, sha, 'main', version.id)
  assert.equal(next.version, 'v1.1')
  assert.equal(next.revision, 2)
  assert.equal(next.validation.uncovered.length, 0)
  assert.equal(next.acceptance.covered, 2)
  assert.equal(version.plan.steps[0].task, 'Add reports')
  assert.equal(version.state, 'published')
  version.design = 'changed'
  assert.throws(() => findVersion(history, version.id), /snapshot has changed/)
})

test('parallel publication is serialized and repeated builds are isolated, pinned and scoped', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'plan-history-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'alpha')
  const store = new PlanVersionStore(dir)
  const draft = await store.update(root, (history) => addDraft(history, fixture(root), design, sha, 'main'))
  const publish = () => store.update(root, (history) => publishDraft(history, draft.id, design))
  const [version, duplicate] = await Promise.allSettled([publish(), publish()])
  assert.equal(version.status, 'fulfilled')
  assert.equal(duplicate.status, 'rejected')
  const run = () => store.update(root, (history) => createBuild(history, version.value.id, dir, false))
  const first = await run()
  await assert.rejects(run(), /active build/)
  first.status = 'done'
  first.steps[0].status = 'done'
  first.revision++
  await store.saveBuild(first)
  const second = await run()
  assert.equal(second.steps[0].status, 'pending')
  assert.notEqual(first.delivery?.branch, second.delivery?.branch)
  assert.equal(second.delivery?.baseSha, sha)
  assert.equal(second.delivery?.buildNumber, 2)
  const reopened = new PlanVersionStore(dir)
  assert.equal((await reopened.history(root)).builds.length, 2)
  assert.deepEqual(await reopened.history(join(dir, 'beta')), { versions: [], builds: [] })
})

test('guided teams require full coverage and a fresh decision for each build', () => {
  const history: PlanHistory = { versions: [], builds: [] }
  const plan = fixture()
  plan.steps[0].id = 'fullstack'
  plan.steps.push({ ...plan.steps[0], id: 'qa', label: '#2', task: 'Review reports', owns: [], dependsOn: ['fullstack'], requirements: [] })
  plan.team = { mode: 'business', answers: [], brief: {
    summary: 'Reports', questions: [], roles: ['fullstack', 'qa'], outcomes: ['View reports'], risks: [],
    checkpoints: ['Confirm the scope'], parallel: 1
  } }
  const draft = addDraft(history, plan, design, sha, 'main')
  assert.throws(() => publishDraft(history, draft.id, design), /Match all saved requirements/)
  const changes = plan.steps.map(({ id, task, requirements }) => ({ id, task, requirements: requirements ?? [] }))
  changes[0].requirements = ['FR-1', 'SEC-2']
  const revised = addDraft(history, editTasks(plan, changes), design, sha, 'main', draft.id)
  const published = publishDraft(history, revised.id, design)
  changes[0].task = 'Add credit card payments'
  assert.throws(() => editTasks(published.plan, changes), /new team or approval/)
  const first = createBuild(history, published.id, 'local', false)
  first.delivery!.teamDecision = { approved: true, at: Date.now() }
  first.status = 'cancelled'
  const second = createBuild(history, published.id, 'local', false)
  assert.equal(second.delivery?.teamDecision, undefined)
  assert.deepEqual(second.team, plan.team)
  assert.equal(second.autoApprove, false)
  first.team!.brief.roles.pop()
  assert.deepEqual(second.team?.brief.roles, ['fullstack', 'qa'])
  findVersion(history, published.id).plan.team!.brief.checkpoints = []
  assert.throws(() => createBuild(history, published.id, 'local', false), /snapshot has changed/)
})

test('worker scheduling serializes uncertain and nested ownership', () => {
  const step = fixture().steps[0]
  assert.ok(sharesOwnership(step, { ...step, owns: ['Reports/api/**'] }))
  assert.ok(sharesOwnership(step, { ...step, owns: [] }))
  assert.ok(!sharesOwnership(step, { ...step, owns: ['reports-ui'] }))
})
