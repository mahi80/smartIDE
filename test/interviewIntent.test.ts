import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isCodeQuestion, isCodingTask } from '../src/shared/interviewIntent.ts'

test('detects coding tasks asked in an interview', () => {
  assert.equal(isCodingTask('Write a recursive function to count a word in a list of strings.'), true)
  assert.equal(isCodingTask('Can you implement a stack in Python?'), true)
  assert.equal(isCodingTask('How would you reverse a linked list?'), true)
  assert.equal(isCodingTask('Given a list of strings, return the duplicate words'), true)
  assert.equal(isCodingTask('Reverse a linked list'), true)
  assert.equal(isCodingTask('write unit tests for this method'), true)
})

test('does not mistake explanation asks for coding tasks', () => {
  assert.equal(isCodingTask('Explain this function to me.'), false)
  assert.equal(isCodingTask('What does this class do?'), false)
  assert.equal(isCodingTask('Walk me through the architecture.'), false)
  assert.equal(isCodingTask('Tell me about your last project.'), false)
  assert.equal(isCodingTask(''), false)
})

test('detects questions about code', () => {
  assert.equal(isCodeQuestion('What does this function do?'), true)
  assert.equal(isCodeQuestion('Explain me this function class'), true)
  assert.equal(isCodeQuestion('How does the retry logic work in this file?'), true)
  assert.equal(isCodeQuestion('What did you do last week?'), false)
  assert.equal(isCodeQuestion('Tell me about yourself.'), false)
})
