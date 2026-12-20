import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  formatSubagentPrompt,
  readyWorkflowSteps,
  slugifyName,
  validateSubagent,
  validateWorkflowInput
} from '../src/shared/workflowCore.ts'
import { normalizeModelOption, parseModelSpec } from '../src/shared/modelSpec.ts'
import { chunkForSpeech, plainTextForSpeech } from '../src/shared/voiceCore.ts'

test('parseModelSpec splits provider prefixes only for supported providers', () => {
  assert.deepEqual(parseModelSpec('anthropic:claude-sonnet-5-5'), { provider: 'anthropic', model: 'claude-sonnet-5-5' })
  assert.deepEqual(parseModelSpec('gemini/gemini-2.5-flash'), { provider: 'gemini', model: 'gemini-2.5-flash' })
  assert.deepEqual(parseModelSpec('opencode:big-pickle'), { provider: 'opencode', model: 'big-pickle' })
  assert.deepEqual(parseModelSpec('openrouter/anthropic/claude-3.5'), { provider: null, model: 'openrouter/anthropic/claude-3.5' })
  assert.deepEqual(parseModelSpec('claude-haiku-4-5'), { provider: null, model: 'claude-haiku-4-5' })
  assert.deepEqual(parseModelSpec('  '), { provider: null, model: null })
  assert.deepEqual(normalizeModelOption('qoder', 'x'), { provider: null, model: 'x' })
  assert.deepEqual(normalizeModelOption('opencode', '  big-pickle '), { provider: 'opencode', model: 'big-pickle' })
})

test('validateSubagent normalizes custom subagents', () => {
  const agent = validateSubagent({
    name: 'Security Reviewer',
    description: 'Reviews changes for security risks',
    instructions: 'Check for injection, secrets and authz gaps before approving.',
    provider: 'anthropic',
    model: 'claude-sonnet-5-5'
  })
  assert.equal(agent.id, 'security-reviewer')
  assert.equal(agent.provider, 'anthropic')
  assert.match(formatSubagentPrompt(agent), /## Subagent role: Security Reviewer[\s\S]*injection/)
  assert.throws(() => validateSubagent({ name: 'a', instructions: 'long enough text here' }), /Name/)
  assert.throws(() => validateSubagent({ name: '##', instructions: 'long enough text here' }), /two letters/)
  assert.throws(() => validateSubagent({ name: 'Tester', instructions: 'short' }), /at least 10/)
  assert.equal(slugifyName('  My Agent!! '), 'my-agent')
})

test('validateWorkflowInput validates steps, deps and cycles', () => {
  const wf = validateWorkflowInput({
    name: 'Feature swarm',
    root: '/repo',
    steps: [
      { title: 'Plan', task: 'Write the implementation plan for the feature.' },
      { title: 'Build API', task: 'Implement the API endpoints and tests.', dependsOn: ['step-1'], subagent: 'reviewer', model: 'gemini:gemini-2.5-flash' },
      { title: 'Docs', task: 'Document the new endpoints with examples.', dependsOn: ['step-1'] }
    ]
  })
  assert.equal(wf.steps.length, 3)
  assert.equal(wf.steps[0].id, 'step-1')
  assert.deepEqual(wf.steps[1].dependsOn, ['step-1'])
  assert.equal(wf.steps[1].subagent, 'reviewer')
  assert.equal(wf.steps[1].provider, 'gemini')
  assert.equal(wf.steps[1].model, 'gemini-2.5-flash')
  assert.equal(wf.autoApprove, false)

  assert.throws(() => validateWorkflowInput({ name: 'WF', root: '/r', steps: [] }), /at least one step/)
  assert.throws(() => validateWorkflowInput({ name: 'WF', root: '/r', steps: [{ title: 'T', task: 'tiny' }] }), /at least 8/)
  assert.throws(
    () => validateWorkflowInput({ name: 'WF', root: '/r', steps: [{ title: 'A', task: 'first task long enough', id: 'a' }, { title: 'B', task: 'second task long enough', id: 'b', dependsOn: ['missing'] }] }),
    /earlier step/
  )
  assert.throws(
    () =>
      validateWorkflowInput({
        name: 'WF',
        root: '/r',
        steps: [
          { title: 'A', task: 'first task long enough', id: 'a', dependsOn: ['b'] },
          { title: 'B', task: 'second task long enough', id: 'b' }
        ]
      }),
    /earlier step/
  )
  assert.throws(
    () => validateWorkflowInput({ name: 'WF', root: '/r', steps: [{ title: 'A', task: 'first task long enough', id: 'a', dependsOn: ['a'] }] }),
    /itself/
  )
  const tooMany = Array.from({ length: 13 }, (_, index) => ({ title: `S${index}`, task: 'a task long enough' }))
  assert.throws(() => validateWorkflowInput({ name: 'WF', root: '/r', steps: tooMany }), /12 steps/)
})

test('readyWorkflowSteps returns pending steps', () => {
  const steps = [
    { id: 'a', status: 'pending' as const },
    { id: 'b', status: 'running' as const },
    { id: 'c', status: 'pending' as const }
  ]
  assert.deepEqual(readyWorkflowSteps(steps, new Map([['a', 'pending'], ['c', 'pending']])), ['a', 'c'])
})

test('speech helpers strip markdown and chunk long replies', () => {
  const plain = plainTextForSpeech('# Title\n\nUse `npm test` now.\n\n```ts\nconst a = 1\n```\n\n- item one\n- [link](https://example.com)')
  assert.ok(!plain.includes('```'))
  assert.ok(!plain.includes('#'))
  assert.ok(plain.includes('Code block omitted.'))
  assert.ok(plain.includes('npm test'))
  assert.ok(plain.includes('link'))
  const chunks = chunkForSpeech('First sentence here. Second sentence follows it! Third one is a bit longer than the others?', 45)
  assert.ok(chunks.length >= 2)
  assert.ok(chunks.every((chunk) => chunk.length <= 45))
  assert.deepEqual(chunkForSpeech('   '), [])
})
