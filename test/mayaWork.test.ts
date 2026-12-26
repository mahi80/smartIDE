import assert from 'node:assert/strict'
import { test } from 'node:test'
import { projectOverview, workRequest } from '../src/shared/mayaWork.ts'

test('Maya routes explicit work requests only to editable drafts', () => {
  assert.equal(workRequest('What is Jira?'), null)
  assert.equal(workRequest('How should we review code?'), null)
  assert.equal(workRequest('Please create a Jira task: Add reports')?.goal, 'Add reports')
  assert.equal(workRequest('Create a new Confluence page for the rollout')?.tracker, 'Confluence')
  assert.equal(workRequest('draft GitLab issue: Retry')?.tracker, 'Git')
  assert.equal(workRequest('review my changes')?.intent, 'Review changes')
  assert.equal(workRequest('review code: billing.py')?.goal, 'billing.py')
  assert.equal(workRequest('fetch Jira ticket app-7')?.key, 'APP-7')
  assert.equal(workRequest('pull GitHub issue #42')?.key, '42')
})

test('overview uses only project names, not absolute paths or secret names', () => {
  const entries = ['main.py', 'test_main.py', '.env', 'README.md'].map(name => ({ name, relative: name, path: `/private/${name}`, isDir: false, depth: 0 }))
  const result = projectOverview({ root: '/private', name: 'demo', entries })
  assert.match(result.summary, /Python.*1 possible test/)
  assert.deepEqual(result.hints, ['main.py', 'README.md'])
  assert.doesNotMatch(JSON.stringify(result), /private|\.env/)
})
