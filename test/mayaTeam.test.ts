import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeDiscovery, teamRoles, type TeamRole } from '../src/shared/mayaTeam.ts'

const brief = { summary: 'A booking tool', outcomes: ['Visitors can book a slot.'] }

test('requires a decoded object, text summary and at least one usable outcome without echoing input', () => {
  const ask = 'Private project description'
  for (const raw of [
    null, [], JSON.stringify(brief), {}, { ...brief, summary: { ask } }, { ...brief, summary: '\t\u0000' },
    { summary: ask }, { ...brief, outcomes: ask }, { ...brief, outcomes: [null, 1, {}, '  '] }
  ]) {
    assert.throws(() => normalizeDiscovery(raw, ask, 'business'), (error: unknown) =>
      error instanceof Error && /discovery/i.test(error.message) && !error.message.includes(ask))
  }
})

test('keeps editable examples paired with surviving business questions only', () => {
  const result = normalizeDiscovery({ ...brief, questions: [
    { question: 'Which database?', suggestion: 'SQL' },
    { question: '  Who books?', suggestion: ' Guests\n only. ' },
    { question: 'Who books?', suggestion: 'Duplicate' },
    'When?', null, { question: 'Where?', suggestion: 123 },
    { question: 'How?', suggestion: 'x'.repeat(300) }, { question: 'Extra?', suggestion: 'Extra' }
  ] }, 'Local calendar', 'business')
  assert.deepEqual(result.questions, ['Who books?', 'When?', 'Where?', 'How?'])
  assert.deepEqual(result.suggestedAnswers, ['Guests only.', '', '', 'x'.repeat(240)])
  assert.deepEqual(result.checkpoints, [])
})

test('returns only bounded discovery fields and keeps business questions ahead of technical choices', () => {
  const long = 'x'.repeat(1000)
  const result = normalizeDiscovery({
    summary: long,
    questions: ['Which framework?', null, '  Who\n books? ', 'Who books?', 'When?', 'Where?', long, 'Extra?'],
    outcomes: [false, ' One ', 'One', 'Two', 'Three', 'Four', long, 'Extra'],
    risks: [long], checkpoints: [long], plan: 'ignore', approved: true
  }, 'Local calendar', 'business')
  assert.deepEqual(result, {
    summary: long.slice(0, 600),
    questions: ['Who books?', 'When?', 'Where?', long.slice(0, 200)],
    outcomes: ['One', 'Two', 'Three', 'Four', long.slice(0, 240)],
    risks: [long.slice(0, 200)], checkpoints: [long.slice(0, 160)],
    roles: ['fullstack', 'qa'], parallel: 1
  })
})

test('keeps a simple static website small, with no approval gate or parallel QA', () => {
  const result = normalizeDiscovery({ ...brief, parallel: 4 }, 'A simple static website for a local bakery, no login, no payments, no hosting', 'business')
  assert.deepEqual(result.roles, ['frontend', 'qa'])
  assert.deepEqual(result.risks, [])
  assert.deepEqual(result.checkpoints, [])
  assert.equal(result.parallel, 1)
})

test('keeps specialist order and explicit model approvals, rejects unknown roles and inserts a builder', () => {
  const result = normalizeDiscovery({
    ...brief, roles: ['qa', ' UX ', 'constructor', 'ux', 'docs', '__proto__', 'qa', {}, 'manager'],
    checkpoints: ['Approve the wording.', 'Approve the wording.'], parallel: 8
  }, 'A local prototype', 'business')
  assert.deepEqual(result.roles, ['ux', 'docs', 'fullstack', 'qa'])
  assert.deepEqual(result.checkpoints, ['Approve the wording.'])
  assert.equal(result.parallel, 3)
})

test('hospital payments keep privacy, identity and money protections even with full model lists', () => {
  const extras = Array.from({ length: 20 }, (_, i) => `Extra ${i}`)
  const result = normalizeDiscovery({
    ...brief, roles: ['qa'], risks: extras, checkpoints: extras, parallel: 9
  }, 'Hospital portal with patient sign-in and payments', 'business')
  for (const role of ['fullstack', 'database', 'security', 'integration', 'qa'] as const) {
    assert.ok(result.roles.includes(role))
  }
  assert.equal(result.parallel, 2)
  assert.equal(result.risks.length, 8)
  assert.equal(result.checkpoints.length, 8)
  for (const pattern of [/data/i, /sign in/i, /payment/i]) assert.match(result.checkpoints.join(' '), pattern)
  for (const pattern of [/data/i, /access/i, /payment/i]) assert.match(result.risks.join(' '), pattern)
})

test('business risks independently require approval and conservative concurrency, as does enterprise mode', () => {
  const model = { ...brief, roles: ['frontend', 'ux', 'docs'], parallel: 4 }
  for (const [ask, mode] of [
    ['Process regulated records', 'business'], ['Add SSO', 'business'], ['Support refunds', 'business'],
    ['Set a spending cap', 'business'], ['A local calendar', 'enterprise']
  ] as const) {
    const result = normalizeDiscovery(model, ask, mode)
    assert.ok(result.risks.length > 0, ask)
    assert.ok(result.checkpoints.length > 0, ask)
    assert.ok(result.parallel <= 2, ask)
  }
})

test('local AI and hosted workloads get different specialists and approvals', () => {
  const local = normalizeDiscovery(brief, 'Local AI assistant', 'business')
  assert.deepEqual(local.roles, ['ai', 'fullstack', 'qa'])
  assert.deepEqual(local.checkpoints, [])
  const cloud = normalizeDiscovery(brief, 'Deploy a service to AWS', 'business')
  assert.ok(cloud.roles.includes('platform') && cloud.roles.includes('operations'))
  assert.ok(!cloud.roles.includes('ai'))
  assert.match(cloud.checkpoints.join(' '), /spending/i)
})

test('fills a missing service role without duplicating the proposed web worker', () => {
  const result = normalizeDiscovery({ ...brief, roles: ['ux', 'frontend', 'qa'] }, 'A web portal with an API', 'business')
  assert.deepEqual(result.roles, ['ux', 'frontend', 'backend', 'qa'])
})

test('crowded teams combine web and service duties without dropping mandatory specialists or final QA', () => {
  const roles = Object.keys(teamRoles).reverse().filter(role => role !== 'fullstack')
  const result = normalizeDiscovery({ ...brief, roles, parallel: 4 },
    'Hospital web portal and iOS app with payments, analytics and AI hosted in the cloud', 'enterprise')
  const expected: TeamRole[] = ['mobile', 'fullstack', 'database', 'integration', 'security', 'ai', 'data', 'platform', 'operations', 'qa']
  assert.equal(result.roles.length, 10)
  assert.deepEqual(new Set(result.roles), new Set(expected))
  assert.equal(result.roles.at(-1), 'qa')
  assert.equal(result.parallel, 2)
})

test('parallelism is an integer bounded by the available non-QA workers and four', () => {
  const roles = ['fullstack', 'docs', 'ux', 'data', 'mobile', 'qa']
  for (const [parallel, expected] of [[100, 4], [3.9, 3], [0, 1], [-5, 1], [NaN, 1], [Infinity, 1], ['3', 1]] as const) {
    const result = normalizeDiscovery({ ...brief, roles, parallel }, 'Local prototype', 'business')
    assert.equal(result.parallel, expected)
    assert.deepEqual(result.roles, roles)
  }
})
