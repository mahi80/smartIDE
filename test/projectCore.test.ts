import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeNewProjectName, projectReadme } from '../src/main/projectCore.ts'

test('normalizeNewProjectName accepts simple names and trims whitespace', () => {
  assert.equal(normalizeNewProjectName('  my-app  '), 'my-app')
  assert.equal(normalizeNewProjectName('v1.2_beta'), 'v1.2_beta')
})

test('normalizeNewProjectName rejects empty and unsafe names', () => {
  assert.throws(() => normalizeNewProjectName('   '), /Enter a name/)
  assert.throws(() => normalizeNewProjectName('..'), /letters, numbers/)
  assert.throws(() => normalizeNewProjectName('../evil'), /letters, numbers/)
  assert.throws(() => normalizeNewProjectName('my app'), /letters, numbers/)
  assert.throws(() => normalizeNewProjectName('x'.repeat(101)), /100 characters/)
})

test('projectReadme writes a markdown heading with the project name', () => {
  assert.equal(projectReadme('my-app'), '# my-app\n')
})
