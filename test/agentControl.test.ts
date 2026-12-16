import test from 'node:test'
import assert from 'node:assert/strict'
import { controlAgents } from '../src/main/agentControl.ts'
import type { PlanInfo, RunInfo } from '../src/shared/types.ts'

function run(overrides: Partial<RunInfo> & { id: string }): RunInfo {
  return {
    title: 'Step',
    task: 'task',
    root: '/repo',
    worktree: null,
    branch: null,
    status: 'running',
    createdAt: 1,
    startedAt: 1,
    finishedAt: null,
    error: null,
    changedFiles: [],
    summary: null,
    baseSha: null,
    planId: 'p1',
    stepId: null,
    label: null,
    lastSteer: null,
    merged: false,
    leadReview: false,
    reviewOf: null,
    pendingApproval: null,
    ...overrides
  }
}

function plan(overrides: Partial<PlanInfo> & { steps: PlanInfo['steps'] }): PlanInfo {
  return {
    id: 'p1',
    title: 'RAG platform',
    goal: 'goal',
    root: '/repo',
    status: 'running',
    createdAt: 1,
    updatedAt: 1,
    revision: 1,
    checkpoint: 'file',
    autoApprove: true,
    error: null,
    merged: false,
    ...overrides
  }
}

function step(id: string, label: string, runId: string | null, status: PlanInfo['steps'][number]['status']) {
  return {
    id,
    label,
    title: label.replace('#', 'Agent '),
    task: 'task',
    designRef: '',
    owns: [],
    dependsOn: [],
    status,
    runId,
    worktree: null,
    branch: null,
    baseSha: null
  }
}

function fakeWorld(list: RunInfo[]) {
  const calls: string[] = []
  const byId = (id: string): RunInfo => {
    const found = list.find((item) => item.id === id)
    if (!found) throw new Error('Run not found.')
    return found
  }
  const runs = {
    list: () => list.map((item) => ({ ...item })),
    info: (id: string) => {
      try {
        return { ...byId(id) }
      } catch {
        return null
      }
    },
    steer: (id: string, text: string) => {
      calls.push(`steer:${id}:${text}`)
      const target = byId(id)
      if (['done', 'failed', 'cancelled'].includes(target.status)) {
        throw new Error(`Agent ${target.label} has finished and cannot take new instructions.`)
      }
      target.lastSteer = text
      return { ...target }
    },
    pause: (id: string) => {
      calls.push(`pause:${id}`)
      byId(id).status = 'paused'
      return { ...byId(id) }
    },
    resume: (id: string) => {
      calls.push(`resume:${id}`)
      byId(id).status = 'running'
      return { ...byId(id) }
    },
    cancel: (id: string) => {
      calls.push(`cancel:${id}`)
      byId(id).status = 'cancelled'
      return { ...byId(id) }
    }
  }
  const plans = { list: () => Promise.resolve([] as PlanInfo[]) }
  return { runs, plans, calls, list }
}

test('controlAgents steers a running agent and never grants permissions', async () => {
  const world = fakeWorld([run({ id: 'r3', label: '#3', title: 'LangGraph', stepId: 's3' })])
  world.plans.list = () => Promise.resolve([plan({ steps: [step('s3', '#3', 'r3', 'running')] })])
  const outcome = await controlAgents(world.runs, world.plans, {
    action: 'steer',
    agent: '#agent3',
    message: '  use FastAPI instead of Flask  '
  })
  assert.equal(outcome.isError, undefined)
  assert.equal(outcome.text.split('\n')[0], 'Steered #3 (LangGraph): the note reaches it at its next step.')
  assert.match(outcome.text, /never grant new command permissions/)
  assert.deepEqual(world.calls, ['steer:r3:use FastAPI instead of Flask'])
})

test('controlAgents validates action, reference and steer message', async () => {
  const world = fakeWorld([run({ id: 'r1', label: '#1' })])
  assert.equal(
    (await controlAgents(world.runs, world.plans, { action: 'stop' as never, agent: '#1', message: '' })).isError,
    true
  )
  const badRef = await controlAgents(world.runs, world.plans, { action: 'status', agent: '#x', message: '' })
  assert.equal(badRef.isError, true)
  assert.match(badRef.text, /Unrecognized agent reference/)
  const noMessage = await controlAgents(world.runs, world.plans, { action: 'steer', agent: '#1', message: '  ' })
  assert.equal(noMessage.isError, true)
  assert.match(noMessage.text, /needs a message/)
  assert.equal(world.calls.length, 0)
})

test('controlAgents reports when no numbered agents have started', async () => {
  const world = fakeWorld([])
  const outcome = await controlAgents(world.runs, world.plans, { action: 'pause', agent: 'all', message: '' })
  assert.equal(outcome.isError, true)
  assert.match(outcome.text, /No numbered agents have started yet/)
})

test('controlAgents reports a missing label in a range while steering the rest', async () => {
  const world = fakeWorld([
    run({ id: 'r1', label: '#1', title: 'Scaffold' }),
    run({ id: 'r2', label: '#2', title: 'RAG' })
  ])
  world.plans.list = () =>
    Promise.resolve([
      plan({
        steps: [
          step('s1', '#1', 'r1', 'running'),
          step('s2', '#2', 'r2', 'running'),
          step('s4', '#4', null, 'pending')
        ]
      })
    ])
  const outcome = await controlAgents(world.runs, world.plans, {
    action: 'steer',
    agent: '#1-4',
    message: 'keep it small'
  })
  assert.equal(outcome.isError, undefined)
  assert.match(outcome.text, /No run found for agent #4 in plan "RAG platform"/)
  assert.match(outcome.text, /Steered #1 \(Scaffold\)/)
  assert.match(outcome.text, /Steered #2 \(RAG\)/)
  assert.deepEqual(world.calls, ['steer:r1:keep it small', 'steer:r2:keep it small'])
})

test('controlAgents pauses, resumes and cancels with state checks', async () => {
  const world = fakeWorld([
    run({ id: 'r1', label: '#1', title: 'Scaffold', status: 'running' }),
    run({ id: 'r2', label: '#2', title: 'RAG', status: 'paused' }),
    run({ id: 'r3', label: '#3', title: 'Verify', status: 'done' })
  ])

  const paused = await controlAgents(world.runs, world.plans, { action: 'pause', agent: '#1', message: '' })
  assert.equal(paused.text, 'Paused #1 (Scaffold).')
  const alreadyPaused = await controlAgents(world.runs, world.plans, { action: 'pause', agent: '#2', message: '' })
  assert.equal(alreadyPaused.isError, true)
  assert.match(alreadyPaused.text, /already paused/)

  const resumed = await controlAgents(world.runs, world.plans, { action: 'resume', agent: '#2', message: '' })
  assert.equal(resumed.text, 'Resumed #2 (RAG).')
  const notPaused = await controlAgents(world.runs, world.plans, { action: 'resume', agent: '#3', message: '' })
  assert.equal(notPaused.isError, true)
  assert.match(notPaused.text, /is not paused/)

  const stopped = await controlAgents(world.runs, world.plans, { action: 'cancel', agent: '#1', message: '' })
  assert.equal(stopped.text, 'Stopped #1 (Scaffold).')
  const finished = await controlAgents(world.runs, world.plans, { action: 'cancel', agent: '#3', message: '' })
  assert.equal(finished.isError, true)
  assert.match(finished.text, /already finished/)
  assert.deepEqual(world.calls, ['pause:r1', 'resume:r2', 'cancel:r1'])
})

test('controlAgents status summarises approval, files and last steer', async () => {
  const world = fakeWorld([
    run({
      id: 'r2',
      label: '#2',
      title: 'RAG',
      status: 'waiting',
      pendingApproval: { id: 'a1', command: 'rm -rf build', cwd: '/repo' },
      changedFiles: [{ path: 'a.py', status: 'M', staged: false }],
      lastSteer: 'use FastAPI'
    })
  ])
  const outcome = await controlAgents(world.runs, world.plans, { action: 'status', agent: 'agent 2', message: '' })
  assert.equal(outcome.isError, undefined)
  assert.equal(
    outcome.text,
    '#2 RAG — status waiting, waiting to run "rm -rf build", 1 file(s) changed, last steer: use FastAPI'
  )
})

test('controlAgents all targets active agents first and reports finished steer failures', async () => {
  const world = fakeWorld([
    run({ id: 'r2', label: '#2', title: 'RAG', status: 'done' }),
    run({ id: 'r1', label: '#1', title: 'Scaffold', status: 'running' })
  ])
  const outcome = await controlAgents(world.runs, world.plans, {
    action: 'steer',
    agent: 'all',
    message: 'tighten interfaces'
  })
  assert.equal(outcome.isError, undefined)
  assert.match(outcome.text, /Steered #1 \(Scaffold\)/)
  assert.match(outcome.text, /#2: Agent #2 has finished/)
  assert.deepEqual(world.calls, ['steer:r1:tighten interfaces', 'steer:r2:tighten interfaces'])

  const onlyFinished = await controlAgents(
    fakeWorld([run({ id: 'r3', label: '#3', title: 'Verify', status: 'failed' })]).runs,
    world.plans,
    { action: 'steer', agent: '#3', message: 'retry' }
  )
  assert.equal(onlyFinished.isError, true)
})

test('controlAgents scopes to the running plan over older plans', async () => {
  const oldPlan = plan({
    id: 'old',
    title: 'Old plan',
    status: 'done',
    steps: [step('s1', '#1', 'old-r1', 'done')]
  })
  const activePlan = plan({
    id: 'new',
    title: 'New plan',
    status: 'running',
    steps: [step('s1', '#1', 'new-r1', 'running')]
  })
  const world = fakeWorld([
    run({ id: 'old-r1', label: '#1', planId: 'old', status: 'done', title: 'Old step' }),
    run({ id: 'new-r1', label: '#1', planId: 'new', status: 'running', title: 'New step' })
  ])
  world.plans.list = () => Promise.resolve([oldPlan, activePlan])
  const outcome = await controlAgents(world.runs, world.plans, {
    action: 'steer',
    agent: '#1',
    message: 'focus'
  })
  assert.match(outcome.text, /Steered #1 \(New step\)/)
  assert.deepEqual(world.calls, ['steer:new-r1:focus'])
})
