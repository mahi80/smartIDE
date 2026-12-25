import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyDesignChatMode } from '../src/shared/designChatIntent.ts'

test('classifies questions as codebase answers', () => {
  const questions = [
    'How does the design chat work?',
    'Where is the table row cap implemented?',
    'What loads TASK.md into the design prompt?',
    'Explain the retry flow in designChat.ts',
    'Show me the files that parse JSONL',
    'List the IPC handlers for design',
    'Trace how a change request is saved',
    'Does the editor stream deltas?',
    'review the design chat implementation',
    'Please explain how caching works',
    'Could you describe the auth flow?'
  ]
  for (const question of questions) {
    assert.equal(classifyDesignChatMode(question), 'answer', question)
  }
})

test('classifies change requests as design revisions', () => {
  const changes = [
    'Add retries for failed Design chat calls',
    'Update the design to include audit logging',
    'Please add a section on caching',
    'Could you change the retry limit to 3?',
    'We need to tighten the validation rules',
    "Let's rewrite the data model section",
    'Make the retry timeout explicit',
    'Review the doc and add a rollback section'
  ]
  for (const change of changes) {
    assert.equal(classifyDesignChatMode(change, 'auto'), 'revise', change)
  }
})

test('honors explicit ask and revise modes and defaults safely', () => {
  assert.equal(classifyDesignChatMode('Add retries', 'ask'), 'answer')
  assert.equal(classifyDesignChatMode('What does retry do?', 'revise'), 'revise')
  assert.equal(classifyDesignChatMode('', 'auto'), 'revise')
  assert.equal(classifyDesignChatMode('What does retry do?', 'ask'), 'answer')
  assert.equal(classifyDesignChatMode('Add a retry section', 'revise'), 'revise')
})

test('a question without a trailing question mark or an unknown request stays safe', () => {
  assert.equal(classifyDesignChatMode('How many retries are configured'), 'answer')
  assert.equal(classifyDesignChatMode('retry timeout'), 'revise')
  assert.equal(classifyDesignChatMode('What is the retry limit?'), 'answer')
})
