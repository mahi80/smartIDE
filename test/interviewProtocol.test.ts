import assert from 'node:assert/strict'
import test from 'node:test'
import { INTERVIEW_PROTOCOL_PROMPT } from '../src/main/interviewProtocol.ts'

const COMMANDS = [
  '/platform',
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
  '/revert',
  '/defend',
  '/challenge',
  '/narrate',
  '/smoke'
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
    '## QUALITY GATE (RUN THE MOST VALUABLE CHECKS THAT FIT THE INTERVIEW CLOCK)',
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

test('interview protocol prompt includes the PART 1B live defence protocol', () => {
  const prompt = INTERVIEW_PROTOCOL_PROMPT
  for (const marker of [
    '## PART 1B: LIVE AI INTERVIEW DEFENCE PROTOCOL (part of PART 1)',
    '### LIVE COMMUNICATION RULES',
    '### AI CHANGE OWNERSHIP CHECKLIST',
    '### INTERVIEW CLOCK — 60-MINUTE DEFAULT',
    '### STACK-SPECIFIC DEFENCE CHECKS',
    '### FINAL OWNERSHIP GATE',
    'Never declare completion merely because the AI assistant says the task is finished.'
  ]) {
    assert.ok(prompt.includes(marker), `missing marker: ${marker}`)
  }
})

test('interview protocol prompt drops paste-only instructions and keeps SmartIDE tool guidance', () => {
  const prompt = INTERVIEW_PROTOCOL_PROMPT
  assert.ok(prompt.includes('ENV: HackerRank-style repository interview. Do NOT assume the interface or permissions.'))
  assert.ok(prompt.includes('tools are available when the protocol asks you to inspect code'))
  for (const excluded of [
    'PRACTICE RUNS: paste from here down',
    'LIVE ROUND: paste PART 4A instead',
    'More coming, don\'t reply yet',
    '# PART 1: PAIR-PROGRAMMER PROTOCOL',
    '# PART 2: INDEPENDENT REVIEWER',
    '# PART 3: TECH LEAD AGENT',
    '# PART 4A: MICRO WORKING AGREEMENT',
    '# PART 4B: LITE PROTOCOL',
    '# PART 5: MY CHEAT SHEET',
    'do NOT paste',
    'Reply "Ready. Run /platform first." and wait.'
  ]) {
    assert.ok(!prompt.includes(excluded), `unexpected paste-only text: ${excluded}`)
  }
  assert.ok(!prompt.includes('${'), 'template must not contain interpolation placeholders')
})

test('interview protocol prompt is complete and ends at the final ownership gate', () => {
  assert.ok(INTERVIEW_PROTOCOL_PROMPT.length > 35_000)
  assert.ok(
    INTERVIEW_PROTOCOL_PROMPT.trimEnd().endsWith(
      'Never declare completion merely because the AI assistant says the task is finished.'
    )
  )
})
