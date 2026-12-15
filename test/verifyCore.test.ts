import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildVerifyReport,
  errorVerifyReport,
  formatVerifyFeedback,
  isRelevantVerifyRequest,
  runningVerifyReport,
  skippedVerifyReport
} from '../src/main/verifyCore.ts'

test('isRelevantVerifyRequest keeps same-origin http requests only', () => {
  assert.equal(isRelevantVerifyRequest('http://localhost:5173/api/loans', 'http://localhost:5173/'), true)
  assert.equal(isRelevantVerifyRequest('http://localhost:5173/favicon.ico', 'http://localhost:5173/'), false)
  assert.equal(isRelevantVerifyRequest('https://cdn.example.com/app.js', 'http://localhost:5173/'), false)
  assert.equal(isRelevantVerifyRequest('ws://localhost:5173/socket', 'http://localhost:5173/'), false)
  assert.equal(isRelevantVerifyRequest('not a url', 'http://localhost:5173/'), false)
  assert.equal(isRelevantVerifyRequest('http://localhost:5173/x', 'nope'), false)
})

test('buildVerifyReport passes a clean page and interaction', () => {
  const report = buildVerifyReport({
    id: 'abc',
    url: 'http://localhost:5173/',
    recipe: 'npm run dev',
    startedAt: 100,
    page: {
      loaded: true,
      title: 'Loan Copilot',
      textLength: 240,
      elementCount: 31,
      interaction: 'New application'
    },
    consoleErrors: [],
    failedRequests: [],
    screenshots: ['01-initial.png', '02-interaction.png']
  })
  assert.equal(report.status, 'passed')
  assert.equal(report.finishedAt !== null, true)
  assert.deepEqual(
    report.checks.map((check) => `${check.name}:${check.status}`),
    ['load:passed', 'content:passed', 'interaction:passed', 'console:passed', 'requests:passed']
  )
  assert.match(report.summary, /^Verified http:\/\/localhost:5173\//)
  assert.deepEqual(report.screenshots, ['01-initial.png', '02-interaction.png'])
})

test('buildVerifyReport fails on console errors, failed requests and interactions', () => {
  const report = buildVerifyReport({
    id: 'abc',
    url: 'http://localhost:5173/',
    recipe: 'npm run dev',
    startedAt: 100,
    page: {
      loaded: true,
      title: 'Loan Copilot',
      textLength: 12,
      elementCount: 3,
      interaction: null,
      interactionError: 'The smoke click failed: boom'
    },
    consoleErrors: ['TypeError: x is undefined'],
    failedRequests: ['GET /api/loans — HTTP 500'],
    screenshots: []
  })
  assert.equal(report.status, 'failed')
  assert.deepEqual(
    report.checks.map((check) => `${check.name}:${check.status}`),
    ['load:passed', 'content:passed', 'interaction:failed', 'console:failed', 'requests:failed']
  )
  assert.match(report.summary, /interaction, console, requests/)
})

test('buildVerifyReport handles load failures, skipped interactions and errors', () => {
  const loadFailed = buildVerifyReport({
    id: 'abc',
    url: 'http://localhost:5173/',
    recipe: 'npm run dev',
    startedAt: 100,
    page: {
      loaded: false,
      title: '',
      textLength: 0,
      elementCount: 0,
      interaction: null,
      loadError: 'ERR_CONNECTION_REFUSED'
    },
    consoleErrors: [],
    failedRequests: [],
    screenshots: []
  })
  assert.equal(loadFailed.status, 'failed')
  assert.equal(loadFailed.checks.find((check) => check.name === 'load')?.status, 'failed')
  assert.equal(loadFailed.checks.find((check) => check.name === 'content')?.status, 'failed')
  assert.equal(loadFailed.checks.find((check) => check.name === 'interaction')?.status, 'skipped')

  const errored = buildVerifyReport({
    id: 'abc',
    url: null,
    recipe: null,
    startedAt: 100,
    page: {
      loaded: false,
      title: '',
      textLength: 0,
      elementCount: 0,
      interaction: null,
      loadError: 'no recipe'
    },
    consoleErrors: [],
    failedRequests: [],
    screenshots: [],
    error: 'no recipe'
  })
  assert.equal(errored.status, 'error')
  assert.match(errored.summary, /could not run/)
  assert.equal(errorVerifyReport('abc', 1, 'boom').status, 'error')
  assert.equal(runningVerifyReport('abc', 1).status, 'running')
  assert.equal(skippedVerifyReport('abc', 'nothing runnable').status, 'skipped')
})

test('formatVerifyFeedback lists evidence and clips long output', () => {
  const report = buildVerifyReport({
    id: 'abc',
    url: 'http://localhost:5173/',
    recipe: 'npm run dev',
    startedAt: 100,
    page: {
      loaded: true,
      title: 'Loan Copilot',
      textLength: 10,
      elementCount: 2,
      interaction: 'Open',
      interactionError: null
    },
    consoleErrors: ['TypeError: boom'],
    failedRequests: ['GET /api/loans — HTTP 500'],
    screenshots: ['01-initial.png']
  })
  const feedback = formatVerifyFeedback(report, '#2')
  assert.match(feedback, /^Verification for step #2 failed/)
  assert.match(feedback, /App URL: http:\/\/localhost:5173\//)
  assert.match(feedback, /Console errors:\n- TypeError: boom/)
  assert.match(feedback, /Failed requests:\n- GET \/api\/loans — HTTP 500/)
  assert.match(feedback, /Screenshots captured: 01-initial.png/)

  const huge = formatVerifyFeedback({
    ...report,
    consoleErrors: Array.from({ length: 40 }, (_, index) => `error ${index} ${'x'.repeat(200)}`)
  })
  assert.ok(huge.length <= 4_000)
})
