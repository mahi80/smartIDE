import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PlanStepInfo } from '../src/shared/types.ts'
import { designHeadings, validatePlanDraft } from '../src/shared/planValidation.ts'
import { parseDesignRequirements } from '../src/main/acceptanceCore.ts'

function step(id: string, label: string, patch: Partial<PlanStepInfo> = {}): PlanStepInfo {
  return {
    id,
    label,
    title: id,
    task: `do ${id}`,
    designRef: '',
    requirements: [],
    owns: [],
    dependsOn: [],
    status: 'pending',
    runId: null,
    worktree: null,
    branch: null,
    baseSha: null,
    ...patch
  }
}

const DESIGN = [
  '# Demo design',
  '## 1. Overview',
  '## 2. API',
  'FR-1: expose the API',
  'FR-2: persist records',
  'NFR-1: respond under 200ms',
  '```',
  '## 9. Not a heading',
  '```'
].join('\n')

test('designHeadings lists markdown headings outside code fences', () => {
  assert.deepEqual(designHeadings(DESIGN), ['Demo design', '1. Overview', '2. API'])
})

test('the 24-ID assignment limit does not truncate coverage across workers', () => {
  const catalog = Array.from({ length: 26 }, (_, index) => `FR-${index + 1}`)
  const validation = validatePlanDraft({ steps: [
    step('first', '#1', { requirements: catalog.slice(0, 24) }),
    step('second', '#2', { requirements: ['FR-25'] })
  ] }, DESIGN, catalog)
  assert.deepEqual(validation.uncovered, ['FR-26'])
  assert.deepEqual(validation.unknown, [])
  assert.equal(validation.covered.length, 25)
})

test('validatePlanDraft passes a plan that covers requirements and references', () => {
  const catalog = parseDesignRequirements(DESIGN).map((item) => item.id)
  assert.deepEqual(catalog, ['FR-1', 'FR-2', 'NFR-1'])
  const validation = validatePlanDraft(
    {
      steps: [
        step('base', '#1', {
          owns: ['package.json', '.smartide/contracts/api.yaml'],
          designRef: '1. Overview'
        }),
        step('api', '#2', {
          owns: ['api/'],
          dependsOn: ['base'],
          requirements: ['FR-1', 'NFR-1'],
          designRef: '2. API'
        }),
        step('store', '#3', {
          owns: ['db/'],
          dependsOn: ['base'],
          requirements: ['FR-2'],
          designRef: '2. API'
        })
      ]
    },
    DESIGN,
    catalog
  )
  assert.equal(validation.ok, true)
  assert.deepEqual(validation.covered, ['FR-1', 'FR-2', 'NFR-1'])
  assert.deepEqual(validation.issues, [])
})

test('validatePlanDraft reports coverage, reference, dependency and ownership issues', () => {
  const catalog = parseDesignRequirements(DESIGN).map((item) => item.id)
  const validation = validatePlanDraft(
    {
      steps: [
        step('base', '#1', { owns: ['src/', 'package.json'], designRef: '1. Overview' }),
        step('api', '#2', {
          owns: ['src/api/'],
          dependsOn: [],
          requirements: ['FR-1', 'FR-9'],
          designRef: '2. API'
        }),
        step('ui', '#3', { owns: ['ui/'], dependsOn: ['base'], designRef: '9. Missing' }),
        step('docs', '#4', { owns: ['docs/'], dependsOn: ['base'] })
      ]
    },
    DESIGN,
    catalog
  )
  assert.equal(validation.ok, false)
  assert.deepEqual(validation.uncovered, ['FR-2', 'NFR-1'])
  assert.deepEqual(validation.unknown, [{ stepId: 'api', label: '#2', id: 'FR-9' }])
  assert.deepEqual(validation.unmatchedDesignRef, [{ stepId: 'ui', label: '#3', ref: '9. Missing' }])
  assert.deepEqual(validation.orphanSteps, ['#2'])
  assert.deepEqual(validation.missingDesignRef, ['#4'])
  assert.equal(validation.ownershipConflicts.length, 1)
  assert.deepEqual(validation.ownershipConflicts[0].steps, ['#1', '#2'])
  const messages = validation.issues.map((issue) => issue.message).join('\n')
  assert.match(messages, /Uncovered design requirements: FR-2, NFR-1/)
  assert.match(messages, /Unknown requirement IDs: #2 FR-9/)
  assert.match(messages, /Parallel steps #1 and #2/)
  assert.match(messages, /Steps without a design reference: #4/)
})

test('validatePlanDraft flags two parallel runners editing the same fixed file', () => {
  const catalog = parseDesignRequirements(DESIGN).map((item) => item.id)
  const validation = validatePlanDraft(
    {
      steps: [
        step('base', '#1', { owns: ['package.json'], designRef: '1. Overview' }),
        step('a', '#2', {
          owns: ['src/shared/ledger.ts'],
          dependsOn: ['base'],
          requirements: ['FR-1'],
          designRef: '2. API'
        }),
        step('b', '#3', {
          owns: ['SRC\\Shared\\Ledger.ts'],
          dependsOn: ['base'],
          requirements: ['FR-2', 'NFR-1'],
          designRef: '2. API'
        })
      ]
    },
    DESIGN,
    catalog
  )
  assert.equal(validation.ok, false)
  assert.deepEqual(validation.ownershipConflicts, [
    { steps: ['#2', '#3'], path: 'src/shared/ledger.ts' }
  ])
  assert.ok(
    validation.issues.some((issue) =>
      /Parallel steps #2 and #3 both own or overlap src\/shared\/ledger\.ts/.test(issue.message)
    )
  )
})

test('validatePlanDraft allows the same fixed file when runners are serialized by dependsOn', () => {
  const catalog = parseDesignRequirements(DESIGN).map((item) => item.id)
  const validation = validatePlanDraft(
    {
      steps: [
        step('base', '#1', { owns: ['package.json'], designRef: '1. Overview' }),
        step('a', '#2', {
          owns: ['src/shared/ledger.ts'],
          dependsOn: ['base'],
          requirements: ['FR-1', 'NFR-1'],
          designRef: '2. API'
        }),
        step('b', '#3', {
          owns: ['src/shared/ledger.ts'],
          dependsOn: ['base', 'a'],
          requirements: ['FR-2'],
          designRef: '2. API'
        })
      ]
    },
    DESIGN,
    catalog
  )
  assert.deepEqual(validation.ownershipConflicts, [])
  assert.equal(validation.ok, true)
})

test('validatePlanDraft does not flag sibling files that only share a name prefix', () => {
  const catalog = parseDesignRequirements(DESIGN).map((item) => item.id)
  const validation = validatePlanDraft(
    {
      steps: [
        step('base', '#1', { owns: ['package.json'], designRef: '1. Overview' }),
        step('a', '#2', {
          owns: ['src/ledger.ts'],
          dependsOn: ['base'],
          requirements: ['FR-1'],
          designRef: '2. API'
        }),
        step('b', '#3', {
          owns: ['src/ledger.tsx'],
          dependsOn: ['base'],
          requirements: ['FR-2', 'NFR-1'],
          designRef: '2. API'
        })
      ]
    },
    DESIGN,
    catalog
  )
  assert.deepEqual(validation.ownershipConflicts, [])
  assert.equal(validation.ok, true)
})

test('validatePlanDraft warns when no design document exists', () => {
  const validation = validatePlanDraft(
    { steps: [step('base', '#1'), step('api', '#2', { dependsOn: ['base'], requirements: ['FR-1'] })] },
    '',
    []
  )
  assert.equal(validation.ok, false)
  assert.match(validation.issues[0].message, /No saved design document/)
})
