import assert from 'node:assert/strict'
import test from 'node:test'
import { INTERVIEW_PROTOCOL_PROMPT } from '../src/main/interviewProtocol.ts'

const COMMANDS = [
  '/baseline',
  '/explain',
  '/map',
  '/flow',
  '/diagram',
  '/callers',
  '/where',
  '/feature',
  '/given-tests',
  '/impact',
  '/fanout',
  '/build',
  '/debug',
  '/edge',
  '/test',
  '/quality',
  '/change',
  '/status',
  '/whatif',
  '/review',
  '/pr',
  '/state',
  '/handoff',
  '/summary',
  '/revert'
]

test('interview protocol prompt carries the full PART 1 rule set and commands', () => {
  const prompt = INTERVIEW_PROTOCOL_PROMPT
  assert.ok(prompt.startsWith('## Standing working agreement: pair-programming protocol'))
  for (const marker of [
    'ROLE: Senior backend pair-programmer in a live coding interview.',
    '## TOKEN RULES (strict)',
    '## WORKING RULES',
    '## EVERY CHANGE MUST COVER',
    '## ERROR POLICY',
    '## LANGUAGE RULES',
    '## QUALITY GATE',
    '## COMMANDS',
    'Apply ONLY after I say "go"',
    'Never edit, skip, delete or loosen a test to make it pass'
  ]) {
    assert.ok(prompt.includes(marker), `missing marker: ${marker}`)
  }
  for (const command of COMMANDS) {
    assert.ok(prompt.includes(`### ${command}`), `missing command section: ${command}`)
  }
})

test('interview protocol prompt drops paste-only instructions and adapts to SmartIDE tools', () => {
  const prompt = INTERVIEW_PROTOCOL_PROMPT
  assert.ok(prompt.includes('IDE assistant inside SmartIDE with file read/search/edit and terminal tools available'))
  assert.ok(prompt.includes('tools are available when the protocol asks you to inspect code'))
  for (const excluded of [
    'Paste from here down',
    'More coming, don\'t reply yet',
    '# PART 1: PAIR-PROGRAMMER PROTOCOL',
    '# PART 2: INDEPENDENT REVIEWER',
    '# PART 3: TECH LEAD AGENT',
    '# PART 4: LITE PROTOCOL',
    '# PART 5: MY CHEAT SHEET',
    'do NOT paste',
    'Reply "Ready. Run /baseline first." and wait.',
    'Web IDE, limited/no terminal'
  ]) {
    assert.ok(!prompt.includes(excluded), `unexpected paste-only text: ${excluded}`)
  }
  assert.ok(!prompt.includes('${'), 'template must not contain interpolation placeholders')
})

test('interview protocol prompt is complete and ends at /revert', () => {
  assert.ok(INTERVIEW_PROTOCOL_PROMPT.length > 25_000)
  assert.ok(
    INTERVIEW_PROTOCOL_PROMPT.trimEnd().endsWith(
      'Show the original lines you noted for the last change and restore them after I say "go".'
    )
  )
})
