import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  githubCreateRepoPayload,
  gitlabCreateProjectPayload,
  normalizeNewRepoName
} from '../src/main/cloudCore.ts'

test('normalizes whitespace in a new repository name', () => {
  assert.equal(normalizeNewRepoName('  agentic  demo repo '), 'agentic-demo-repo')
  assert.equal(normalizeNewRepoName('smart-ide_2.0'), 'smart-ide_2.0')
})

test('rejects empty or invalid repository names', () => {
  assert.throws(() => normalizeNewRepoName('   '), /Enter a name/)
  assert.throws(() => normalizeNewRepoName('.'), /letters, numbers/)
  assert.throws(() => normalizeNewRepoName('..'), /letters, numbers/)
  assert.throws(() => normalizeNewRepoName('bad/name'), /letters, numbers/)
  assert.throws(() => normalizeNewRepoName('a'.repeat(101)), /100 characters/)
})

test('builds a GitHub create-repo payload with auto_init', () => {
  assert.deepEqual(githubCreateRepoPayload('test repo', true), {
    name: 'test-repo',
    private: true,
    auto_init: true
  })
  assert.deepEqual(githubCreateRepoPayload('public-demo', false), {
    name: 'public-demo',
    private: false,
    auto_init: true
  })
})

test('builds a GitHub create-repo payload without auto_init for an existing folder', () => {
  assert.deepEqual(githubCreateRepoPayload('existing folder', true, false), {
    name: 'existing-folder',
    private: true,
    auto_init: false
  })
})

test('builds a GitLab create-project payload', () => {
  assert.deepEqual(gitlabCreateProjectPayload('agentic underwriting', true), {
    name: 'agentic-underwriting',
    path: 'agentic-underwriting',
    visibility: 'private',
    initialize_with_readme: false
  })
  assert.deepEqual(gitlabCreateProjectPayload('public-demo', false, true), {
    name: 'public-demo',
    path: 'public-demo',
    visibility: 'public',
    initialize_with_readme: true
  })
})
