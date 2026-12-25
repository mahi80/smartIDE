import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  appendPlanRequirement,
  buildGapCheckPrompt,
  buildMayaChatPrompt,
  buildMayaCoachPrompt,
  buildMayaContext,
  buildMayaStatus,
  ensureMayaBullets,
  formatCoachConversation,
  gapFixInstruction,
  interpretMayaMessage,
  isCoachWorthy,
  MAYA_CHAT_SYSTEM,
  MAYA_COACH_SYSTEM,
  MAYA_HELP_TEXT,
  MAX_PLAN_PROMPT_CHARS,
  parseGapReport,
  planRequirementLine,
  statusReportText,
  summarizeBrowserSnapshot,
  type MayaBrowserSnapshot,
  type MayaSnapshot
} from '../src/shared/mayaCore.ts'

function snapshot(overrides: Partial<MayaSnapshot> = {}): MayaSnapshot {
  return {
    chatStreaming: false,
    chatApprovalCommand: null,
    lastOutcome: null,
    runs: [],
    plans: [],
    designChars: 0,
    planPromptChars: 0,
    designStreaming: false,
    now: 1_000_000,
    ...overrides
  }
}

function run(overrides: Partial<MayaSnapshot['runs'][number]> = {}) {
  return {
    id: 'r1',
    title: 'Step 1',
    status: 'running' as const,
    pendingApproval: null,
    error: null,
    finishedAt: null,
    merged: false,
    ...overrides
  }
}

function plan(overrides: Partial<MayaSnapshot['plans'][number]> = {}) {
  return {
    id: 'p1',
    title: 'Underwriting',
    status: 'running' as const,
    stepsTotal: 3,
    stepsDone: 1,
    updatedAt: 900_000,
    error: null,
    ...overrides
  }
}

test('idle with nothing running reports standing by and points to the plan prompt', () => {
  const status = buildMayaStatus(snapshot())
  assert.equal(status.mood, 'idle')
  assert.equal(status.headline, 'Standing by')
  assert.match(status.speech, /plan prompt or upload a BRD/i)
  assert.ok(status.signals.some((signal) => signal.text === 'Nothing is running right now.'))
  assert.ok(status.signals.some((signal) => signal.text === 'Design document: not generated yet.'))
  assert.ok(status.signals.some((signal) => signal.text === 'Plan prompt: empty.'))
})

test('idle with docs offers the gap check', () => {
  const status = buildMayaStatus(snapshot({ designChars: 1200, planPromptChars: 80 }))
  assert.equal(status.mood, 'idle')
  assert.match(status.speech, /check the plan and design for gaps/i)
  assert.ok(status.signals.some((signal) => signal.text === 'Design document: 1,200 characters.'))
  assert.ok(status.signals.some((signal) => signal.text === 'Nothing is running right now.'))
})

test('approval request beats working and happy states', () => {
  const status = buildMayaStatus(
    snapshot({
      chatStreaming: true,
      chatApprovalCommand: 'npm test',
      lastOutcome: { kind: 'success', message: 'Done.', at: 999_500 },
      runs: [run()]
    })
  )
  assert.equal(status.mood, 'alert')
  assert.match(status.speech, /npm test/)
  assert.ok(status.signals.some((signal) => signal.tone === 'warn' && /npm test/.test(signal.text)))
})

test('streaming replies and design rewrites show working', () => {
  const chatting = buildMayaStatus(snapshot({ chatStreaming: true }))
  assert.equal(chatting.mood, 'working')
  assert.match(chatting.speech, /assistant is working/i)

  const designing = buildMayaStatus(snapshot({ designStreaming: true }))
  assert.equal(designing.mood, 'working')
  assert.match(designing.speech, /design document is being generated/i)
  assert.ok(
    designing.signals.some((signal) => signal.text === 'Assistant: generating the design document.')
  )
  assert.ok(!designing.signals.some((signal) => signal.text === 'Assistant: idle.'))
  assert.ok(!designing.signals.some((signal) => signal.text === 'Nothing is running right now.'))
})

test('fresh success is happy and expires back to idle', () => {
  const fresh = buildMayaStatus(
    snapshot({ lastOutcome: { kind: 'success', message: 'The assistant finished its reply.', at: 997_000 } })
  )
  assert.equal(fresh.mood, 'happy')
  assert.match(fresh.speech, /assistant finished its reply/i)

  const stale = buildMayaStatus(
    snapshot({ lastOutcome: { kind: 'success', message: 'The assistant finished its reply.', at: 990_000 } })
  )
  assert.equal(stale.mood, 'idle')
})

test('fresh error is alert and expires after a minute', () => {
  const fresh = buildMayaStatus(
    snapshot({ lastOutcome: { kind: 'error', message: 'Assistant error: The API key was rejected (401).', at: 950_000 } })
  )
  assert.equal(fresh.mood, 'alert')
  assert.ok(fresh.signals.some((signal) => signal.tone === 'error' && /401/.test(signal.text)))

  const stale = buildMayaStatus(
    snapshot({ lastOutcome: { kind: 'error', message: 'Assistant error: boom', at: 900_000 } })
  )
  assert.equal(stale.mood, 'idle')
})

test('runs: pending approval, paused, failed and done surface as signals', () => {
  const approval = buildMayaStatus(
    snapshot({ runs: [run({ pendingApproval: 'git push' })] })
  )
  assert.equal(approval.mood, 'alert')
  assert.match(approval.speech, /git push/)

  const paused = buildMayaStatus(snapshot({ runs: [run({ status: 'paused' })] }))
  assert.equal(paused.mood, 'working')
  assert.ok(paused.signals.some((signal) => signal.tone === 'warn' && /paused/.test(signal.text)))

  const recentFail = buildMayaStatus(
    snapshot({ runs: [run({ status: 'failed', error: 'tests failed', finishedAt: 800_000 })] })
  )
  assert.equal(recentFail.mood, 'alert')
  assert.match(recentFail.speech, /tests failed/)

  const oldFail = buildMayaStatus(
    snapshot({ runs: [run({ status: 'failed', error: 'tests failed', finishedAt: 100_000 })] })
  )
  assert.equal(oldFail.mood, 'idle')
  assert.ok(oldFail.signals.some((signal) => signal.tone === 'error'))

  const done = buildMayaStatus(snapshot({ runs: [run({ status: 'done', merged: true })] }))
  assert.equal(done.mood, 'idle')
  assert.ok(done.signals.some((signal) => /finished and merged/.test(signal.text)))
})

test('plans report step progress and recent completion', () => {
  const running = buildMayaStatus(snapshot({ plans: [plan()] }))
  assert.equal(running.mood, 'working')
  assert.match(running.speech, /1\/3 steps done/)
  assert.ok(running.signals.some((signal) => signal.text.includes('1/3 steps done (running)')))

  const done = buildMayaStatus(snapshot({ plans: [plan({ status: 'done', stepsDone: 3, updatedAt: 995_000 })] }))
  assert.equal(done.mood, 'happy')

  const oldDone = buildMayaStatus(snapshot({ plans: [plan({ status: 'done', stepsDone: 3, updatedAt: 900_000 })] }))
  assert.equal(oldDone.mood, 'idle')

  const failed = buildMayaStatus(
    snapshot({ plans: [plan({ status: 'failed', error: 'gate failed', updatedAt: 990_000 })] })
  )
  assert.equal(failed.mood, 'alert')

  const draft = buildMayaStatus(snapshot({ plans: [plan({ status: 'draft' })] }))
  assert.equal(draft.mood, 'idle')
  assert.ok(draft.signals.some((signal) => /draft waiting to be approved/.test(signal.text)))
})

test('status report and context include the signals', () => {
  const status = buildMayaStatus(snapshot({ chatStreaming: true, designChars: 50 }))
  const report = statusReportText(status)
  assert.match(report, /^Here's what I see:\n- /)
  assert.match(report, /Assistant: working on a reply\./)
  const context = buildMayaContext(status, 2)
  assert.equal(context.split('\n').length, 2)
})

test('interpretMayaMessage routes typed commands', () => {
  assert.equal(interpretMayaMessage('check plan and design for gaps'), 'gaps')
  assert.equal(interpretMayaMessage('is something missing in the design?'), 'gaps')
  assert.equal(interpretMayaMessage('is the design complete?'), 'gaps')
  assert.equal(interpretMayaMessage('pause everything'), 'pause')
  assert.equal(interpretMayaMessage('Pause'), 'pause')
  assert.equal(interpretMayaMessage('stop all runs'), 'pause')
  assert.equal(interpretMayaMessage('resume'), 'resume')
  assert.equal(interpretMayaMessage('unpause runs'), 'resume')
  assert.equal(interpretMayaMessage('help'), 'help')
  assert.equal(interpretMayaMessage('what is running?'), 'status')
  assert.equal(interpretMayaMessage('any issues?'), 'status')
  assert.equal(interpretMayaMessage('what is going on'), 'status')
  assert.equal(interpretMayaMessage('Why did we pick Postgres?'), 'ask')
  assert.equal(interpretMayaMessage(''), 'ask')
})

test('parseGapReport reads fenced JSON and cleans fields', () => {
  const raw = [
    'Here you go:',
    '```json',
    JSON.stringify({
      summary: 'Two gaps found.',
      gaps: [
        {
          severity: 'HIGH',
          area: 'design',
          title: '  Missing NFR-8  ',
          detail: 'Plan requires\n  audit logs.',
          fix: 'Add audit log retention.'
        },
        { severity: 'unknown', area: 'weird', title: 'Empty area', detail: '', fix: '' },
        { severity: 'low', area: 'plan', title: '   ' },
        'not an object'
      ]
    }),
    '```'
  ].join('\n')
  const report = parseGapReport(raw)
  assert.equal(report.summary, 'Two gaps found.')
  assert.equal(report.gaps.length, 2)
  assert.deepEqual(report.gaps[0], {
    severity: 'high',
    area: 'design',
    title: 'Missing NFR-8',
    detail: 'Plan requires audit logs.',
    fix: 'Add audit log retention.'
  })
  assert.equal(report.gaps[1].severity, 'medium')
  assert.equal(report.gaps[1].area, 'design')
})

test('parseGapReport accepts bare JSON and falls back to plain text', () => {
  const bare = parseGapReport('{"summary":"No gaps found.","gaps":[]}')
  assert.equal(bare.summary, 'No gaps found.')
  assert.deepEqual(bare.gaps, [])

  const fallback = parseGapReport('I could not compare the documents.')
  assert.equal(fallback.summary, 'I could not compare the documents.')
  assert.deepEqual(fallback.gaps, [])
  assert.equal(parseGapReport('   ').summary, 'Maya could not read the gap report.')
})

test('buildGapCheckPrompt includes plan, design and source documents', () => {
  const prompt = buildGapCheckPrompt({
    planPrompt: 'Credit card underwriting app with FR-1 to FR-5.',
    designDoc: '# Design\nNFR-1 latency.',
    sources: [{ name: 'BRD.md', text: 'NFR-8: audit logs kept 180 days.' }]
  })
  assert.match(prompt, /Credit card underwriting app with FR-1 to FR-5\./)
  assert.match(prompt, /# Design\nNFR-1 latency\./)
  assert.match(prompt, /### BRD\.md/)
  assert.match(prompt, /NFR-8: audit logs kept 180 days\./)
  const empty = buildGapCheckPrompt({ planPrompt: '', designDoc: '' })
  assert.match(empty, /Plan prompt:\n\(empty\)/)
  assert.match(empty, /\(empty — the design document has not been generated yet\)/)
  const huge = buildGapCheckPrompt({ planPrompt: 'p', designDoc: 'x'.repeat(40_000) })
  assert.match(huge, /design document truncated/)
  assert.ok(huge.length < 40_000)
})

test('appendPlanRequirement respects the 4,000 character cap', () => {
  const first = appendPlanRequirement('', '- NFR-8: Keep audit logs 180 days.')
  assert.deepEqual(first, { ok: true, text: '- NFR-8: Keep audit logs 180 days.' })
  const second = appendPlanRequirement('- FR-1: apply\n\n', '- NFR-8: logs')
  assert.deepEqual(second, { ok: true, text: '- FR-1: apply\n- NFR-8: logs' })
  const empty = appendPlanRequirement('- FR-1: apply', '   ')
  assert.equal(empty.ok, false)
  const full = appendPlanRequirement('x'.repeat(MAX_PLAN_PROMPT_CHARS), '- extra')
  assert.equal(full.ok, false)
  if (!full.ok) assert.match(full.error, /4,000 character limit/)
})

test('gapFixInstruction and planRequirementLine describe the gap', () => {
  const gap = {
    severity: 'high' as const,
    area: 'both' as const,
    title: 'Audit log retention',
    detail: 'NFR-8 is missing.',
    fix: 'Keep audit logs for 180 days.'
  }
  assert.match(gapFixInstruction(gap), /Audit log retention/)
  assert.match(gapFixInstruction(gap), /Keep audit logs for 180 days\./)
  assert.equal(planRequirementLine(gap), '- Audit log retention: Keep audit logs for 180 days.')
  const long = planRequirementLine({ ...gap, title: 'T'.repeat(50), fix: 'F'.repeat(400) })
  assert.ok(long.length <= 400)
  assert.ok(long.endsWith('...'))
})

test('buildMayaChatPrompt embeds context, brief and question', () => {
  const prompt = buildMayaChatPrompt({
    question: 'What is running?',
    context: '- Assistant: idle.',
    designBrief: '## Requirements\nFR-1 apply.'
  })
  assert.match(prompt, /What Maya currently sees in the IDE:\n- Assistant: idle\./)
  assert.match(prompt, /FR-1 apply\./)
  assert.match(prompt, /User question:\nWhat is running\?/)
})

test('buildMayaChatPrompt adds interviewer transcript and screen memory note', () => {
  const prompt = buildMayaChatPrompt({
    question: 'Summarize where we are.',
    context: '- Assistant: idle.',
    designBrief: '',
    transcript: '- QUESTION: Explain the CAP theorem.\n- STATEMENT: Use Postgres.',
    screenMemoryNote: 'Screen memory: 2 earlier screen snapshot(s) attached.'
  })
  assert.match(prompt, /Interviewer transcript so far, oldest first:\n- QUESTION: Explain the CAP theorem\./)
  assert.match(prompt, /Screen memory: 2 earlier screen snapshot\(s\) attached\./)
  const plain = buildMayaChatPrompt({ question: 'Hi', context: '', designBrief: '' })
  assert.doesNotMatch(plain, /Interviewer transcript/)
  assert.match(MAYA_CHAT_SYSTEM, /interviewer transcript/i)
  assert.match(MAYA_CHAT_SYSTEM, /screenshots/i)
})

test('buildMayaCoachPrompt adds the screen memory note when earlier snapshots exist', () => {
  const prompt = buildMayaCoachPrompt({
    trigger: '- QUESTION: Why use a queue?',
    conversation: '',
    designBrief: '',
    screenMemoryNote: 'Screen memory: 1 earlier screen snapshot(s) attached.'
  })
  assert.match(prompt, /Screen memory: 1 earlier screen snapshot\(s\) attached\./)
  assert.match(MAYA_COACH_SYSTEM, /screenshots/i)
  assert.match(MAYA_COACH_SYSTEM, /memory/i)
})

test('Maya chat answers are instructed and normalized to bullet points', () => {
  assert.match(MAYA_CHAT_SYSTEM, /Always answer as a bullet list/i)
  assert.match(MAYA_CHAT_SYSTEM, /start directly with the first bullet/i)
  assert.match(MAYA_CHAT_SYSTEM, /Key terms: /)
  assert.match(MAYA_CHAT_SYSTEM, /layman/i)
  assert.match(MAYA_HELP_TEXT, /^- I watch the IDE/m)
  assert.equal(
    ensureMayaBullets('The assistant is idle. No runs are active.'),
    '- The assistant is idle.\n- No runs are active.'
  )
  assert.equal(
    ensureMayaBullets('- Already a bullet\n- Second point'),
    '- Already a bullet\n- Second point'
  )
  assert.equal(ensureMayaBullets('```\ncode one. code two.\n```'), '```\ncode one. code two.\n```')
  assert.equal(ensureMayaBullets('   '), '')
})

test('isCoachWorthy skips filler and keeps real interviewer lines', () => {
  for (const filler of ['Okay.', 'right', 'Thanks!', 'Hmm', 'mm-hmm', 'Yes', 'Got it.', 'Sure', '  ', 'a', '?', '...']) {
    assert.equal(isCoachWorthy({ text: filler, question: false }), false, `filler: ${filler}`)
  }
  assert.equal(isCoachWorthy({ text: 'Why?', question: true }), true)
  assert.equal(isCoachWorthy({ text: 'Explain the CAP theorem.', question: true }), true)
  assert.equal(isCoachWorthy({ text: 'We need PCI DSS compliance.', question: false }), true)
})

test('formatCoachConversation labels entries and keeps the newest within limits', () => {
  const entries = [
    { text: 'Explain the CAP theorem.', question: true },
    { text: 'We need PCI DSS compliance.', question: false },
    { text: 'How would you design tokenization?', question: true }
  ]
  assert.equal(
    formatCoachConversation(entries),
    [
      '- QUESTION: Explain the CAP theorem.',
      '- STATEMENT: We need PCI DSS compliance.',
      '- QUESTION: How would you design tokenization?'
    ].join('\n')
  )
  assert.equal(formatCoachConversation([]), '')
  assert.equal(
    formatCoachConversation(entries, 3_500, 2),
    ['- STATEMENT: We need PCI DSS compliance.', '- QUESTION: How would you design tokenization?'].join('\n')
  )
  const tight = formatCoachConversation(entries, 30)
  assert.match(tight, /How would you design tokenization\?$/)
  assert.doesNotMatch(tight, /CAP theorem/)
})

test('buildMayaCoachPrompt embeds trigger, conversation, brief, context and editor', () => {
  const prompt = buildMayaCoachPrompt({
    trigger: '- QUESTION: Explain the CAP theorem.',
    conversation: '- STATEMENT: We need PCI DSS compliance.',
    designBrief: '## Requirements\nFR-1 apply.',
    context: '- E is listening.',
    editorExcerpt: 'cache.py:\ndef get(key):'
  })
  assert.match(prompt, /New lines from the interviewer \(just heard, newest last\):\n- QUESTION: Explain the CAP theorem\./)
  assert.match(prompt, /Conversation so far, oldest first:\n- STATEMENT: We need PCI DSS compliance\./)
  assert.match(prompt, /Design document brief \(saved\):\n## Requirements\nFR-1 apply\./)
  assert.match(prompt, /Live session context:\n- E is listening\./)
  assert.match(prompt, /Editor context the candidate currently has open:\ncache\.py:\ndef get\(key\):/)
  assert.match(prompt, /Give the candidate the short live response now\.$/)

  const bare = buildMayaCoachPrompt({ trigger: '', conversation: '', designBrief: '' })
  assert.match(bare, /\(no new line captured\)/)
  assert.match(bare, /\(nothing earlier\)/)
  assert.match(bare, /no design document content yet/)
  assert.doesNotMatch(bare, /Live session context/)
  assert.doesNotMatch(bare, /Editor context/)

  const huge = buildMayaCoachPrompt({
    trigger: 'q'.repeat(4_000),
    conversation: 'c'.repeat(9_000),
    designBrief: 'b'.repeat(7_000),
    editorExcerpt: 'e'.repeat(5_000)
  })
  assert.ok(!huge.includes('q'.repeat(1_600)))
  assert.ok(!huge.includes('c'.repeat(3_600)))
  assert.ok(!huge.includes('e'.repeat(1_500)))
  assert.ok(huge.length < 14_000)
})

test('MAYA_COACH_SYSTEM asks for a spoken line, key terms and plain text only', () => {
  assert.match(MAYA_COACH_SYSTEM, /Say:/)
  assert.match(MAYA_COACH_SYSTEM, /Plain text only/)
  assert.match(MAYA_COACH_SYSTEM, /design document/i)
  assert.match(MAYA_COACH_SYSTEM, /Key terms: /)
  assert.match(MAYA_COACH_SYSTEM, /detailed explanation a layman can follow/i)
})

function browser(overrides: Partial<MayaBrowserSnapshot> = {}): MayaBrowserSnapshot {
  return {
    tabs: 1,
    activeTitle: 'Example Domain',
    activeUrl: 'https://example.com/',
    loading: false,
    error: null,
    consoleErrors: 0,
    consoleWarnings: 0,
    networkRequests: 2,
    networkFailures: 0,
    recording: false,
    recordingEvents: 0,
    blockedUrl: null,
    ...overrides
  }
}

test('summarizeBrowserSnapshot picks the active tab and diagnostics', () => {
  const summary = summarizeBrowserSnapshot({
    tabs: [
      {
        id: 't1',
        url: 'https://a.test/',
        title: 'A',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        muted: false,
        zoom: 1
      },
      {
        id: 't2',
        url: 'https://b.test/',
        title: 'B',
        loading: true,
        canGoBack: true,
        canGoForward: false,
        muted: false,
        zoom: 1,
        error: 'ERR_CONNECTION_REFUSED'
      }
    ],
    activeTabId: 't2',
    downloads: [],
    recording: { active: true, startedAt: 1, eventCount: 4 },
    rules: { allow: [], deny: [] },
    blocked: { url: 'https://blocked.test/', reason: 'denied', at: 1 },
    enterpriseAllowlist: [],
    diagnostics: {
      consoleErrors: 2,
      consoleWarnings: 1,
      networkRequests: 5,
      networkFailures: 3
    }
  })
  assert.deepEqual(summary, {
    tabs: 2,
    activeTitle: 'B',
    activeUrl: 'https://b.test/',
    loading: true,
    error: 'ERR_CONNECTION_REFUSED',
    consoleErrors: 2,
    consoleWarnings: 1,
    networkRequests: 5,
    networkFailures: 3,
    recording: true,
    recordingEvents: 4,
    blockedUrl: 'https://blocked.test/'
  })
  const empty = summarizeBrowserSnapshot({
    tabs: [],
    activeTabId: null,
    downloads: [],
    recording: { active: false, startedAt: null, eventCount: 0 },
    rules: { allow: [], deny: [] },
    blocked: null,
    enterpriseAllowlist: []
  })
  assert.equal(empty.tabs, 0)
  assert.equal(empty.activeUrl, '')
})

test('buildMayaStatus surfaces browser tabs, console errors and recording', () => {
  const browsing = buildMayaStatus(snapshot({ browser: browser() }))
  assert.equal(browsing.mood, 'idle')
  assert.ok(
    browsing.signals.some(
      (signal) => signal.text === 'Browser: 1 tab open — active "Example Domain" — https://example.com/.'
    )
  )
  assert.match(buildMayaContext(browsing, 40), /Browser: 1 tab open/)

  const issues = buildMayaStatus(
    snapshot({
      browser: browser({
        loading: true,
        consoleErrors: 2,
        consoleWarnings: 1,
        networkRequests: 5,
        networkFailures: 1,
        recording: true,
        recordingEvents: 3,
        blockedUrl: 'https://blocked.test/'
      })
    })
  )
  assert.equal(issues.mood, 'idle')
  assert.ok(issues.signals.some((signal) => /\(loading\)/.test(signal.text)))
  assert.ok(issues.signals.some((signal) => signal.tone === 'error' && /Browser console: 2 error\(s\), 1 warning\(s\)/.test(signal.text)))
  assert.ok(issues.signals.some((signal) => signal.tone === 'warn' && /Browser network: 5 request\(s\), 1 failed\./.test(signal.text)))
  assert.ok(issues.signals.some((signal) => /walkthrough recording: active \(3 events\)/.test(signal.text)))
  assert.ok(issues.signals.some((signal) => /blocked navigation to https:\/\/blocked\.test\//.test(signal.text)))

  const empty = buildMayaStatus(snapshot({ browser: browser({ tabs: 0 }) }))
  assert.ok(empty.signals.some((signal) => signal.text === 'Browser: no tabs open.'))

  const loadError = buildMayaStatus(snapshot({ browser: browser({ error: 'ERR_NAME_NOT_RESOLVED' }) }))
  assert.equal(loadError.mood, 'alert')
  assert.match(loadError.speech, /ERR_NAME_NOT_RESOLVED/)
})

test('Maya chat and help copy cover browser observation', () => {
  assert.match(MAYA_CHAT_SYSTEM, /Browser panel/i)
  assert.match(MAYA_CHAT_SYSTEM, /console errors/i)
  assert.match(MAYA_HELP_TEXT, /Browser panel/i)
})

function architect(
  findings: Array<{
    severity: 'critical' | 'high' | 'medium' | 'low'
    title: string
    checkKey?: string
    status?: 'open' | 'resolved'
    mandatory?: boolean
    compliance?: boolean
    recommendation?: string
  }>,
  lastCheckedAt: number | null = 999_000
) {
  return {
    verdict: findings.some((item) => item.severity === 'critical')
      ? ('critical' as const)
      : findings.some((item) => item.severity === 'high')
        ? ('concern' as const)
        : findings.length
          ? ('watch' as const)
          : ('clear' as const),
    summary: findings.length ? `Open: ${findings[0].title}` : 'No architect issues found.',
    findings: findings.map((item, index) => ({
      id: `f${index}`,
      checkKey: item.checkKey ?? `check:${index}`,
      severity: item.severity,
      title: item.title,
      detail: 'Detail text',
      recommendation: item.recommendation ?? 'Fix it',
      mandatory: item.mandatory,
      compliance: item.compliance,
      status: item.status ?? ('open' as const),
      evidence: [],
      createdAt: 1,
      updatedAt: 2
    })),
    openCount: findings.length,
    lastCheckedAt
  }
}

const surface: NonNullable<MayaSnapshot['surface']> = {
  attachedAt: 990_000,
  updatedAt: 999_000,
  designSavedChars: 1200,
  designDraftChars: 1450,
  designDirty: true,
  designRequirements: 3,
  designRequirementIds: ['FR-1', 'FR-2', 'SEC-1'],
  planPromptChars: 80,
  planPromptLines: 2,
  askCompletedAt: 995_000,
  askSources: ['BRD.md'],
  askKeyRequirements: 2,
  askRequiredBehaviors: 1,
  askCovered: 2,
  askTotal: 3,
  askMissing: 1,
  askMissingItems: ['Record audit events'],
  acceptanceAt: 998_000,
  acceptanceBaseValid: true,
  acceptanceTotal: 3,
  acceptanceCovered: 2,
  acceptanceVerified: 1,
  acceptanceUncovered: 1,
  acceptanceFailed: 1,
  acceptanceOrphan: 1,
  activeView: 'design'
}

test('live surface distinguishes saved and draft design, asks and acceptance even with many runs', () => {
  const status = buildMayaStatus(snapshot({
    surface,
    runs: Array.from({ length: 18 }, () => run({ status: 'done' }))
  }))
  const context = buildMayaContext(status)
  assert.match(context, /Design document: 1,200 characters saved/)
  assert.match(context, /Design draft: 1,450 characters .*unsaved.*3 requirements/)
  assert.match(context, /Plan prompt: 80 characters, 2 lines/)
  assert.match(context, /Ask coverage: 2\/3 covered, 1 missing: Record audit events/)
  assert.match(context, /Acceptance: 2\/3 covered, 1 verified, 1 uncovered, 1 failed, 1 orphan/)
  assert.ok(status.signals.some((signal) => signal.tone === 'error' && signal.text.startsWith('Acceptance:')))
  assert.ok(status.signals.some((signal) => signal.tone === 'warn' && signal.text.startsWith('Ask coverage:')))
  assert.doesNotMatch(status.speech, /upload a BRD/)
})

test('detached surface falls back to local counts; unknown checks never imply success', () => {
  const detached = buildMayaStatus(snapshot({
    designChars: 100, planPromptChars: 20, surface: { ...surface, attachedAt: null }
  }))
  assert.match(statusReportText(detached), /Design document: 100 characters/)
  assert.match(statusReportText(detached), /Plan prompt: 20 characters/)
  assert.doesNotMatch(statusReportText(detached), /Design draft|Ask coverage|Acceptance/)
  const pending = buildMayaStatus(snapshot({
    surface: { ...surface, askCompletedAt: null, acceptanceAt: null }
  }))
  assert.match(statusReportText(pending), /Ask coverage: not checked/)
  assert.match(statusReportText(pending), /Acceptance: not checked/)
  const invalid = buildMayaStatus(snapshot({
    surface: { ...surface, acceptanceBaseValid: false, acceptanceFailed: 0, acceptanceUncovered: 0, acceptanceOrphan: 0 }
  }))
  assert.ok(invalid.signals.some((signal) => signal.tone === 'warn' && /Baseline unavailable/.test(signal.text)))
})

test('seeded mandatory watch remains idle even with uncovered requirements', () => {
  const status = buildMayaStatus(snapshot({
    surface: { ...surface, acceptanceFailed: 0, acceptanceOrphan: 0, askCompletedAt: null },
    architect: architect([{
      checkKey: 'design-not-planned', severity: 'medium', mandatory: true,
      title: 'Design requirements are not planned yet'
    }])
  }))
  assert.equal(status.mood, 'idle')
  assert.match(statusReportText(status), /Tech architect: watch/)
  assert.match(statusReportText(status), /medium, mandatory/)
})

const mandatoryGap = {
  severity: 'high' as const,
  mandatory: true,
  title: 'SEC-1 missing from the design',
  recommendation: 'Add SEC-1 to the design.'
}

test('mandatory gaps offer a fix and leave the decision to the developer; only flagged gaps claim logging', () => {
  const status = buildMayaStatus(snapshot({
    architect: architect([{ ...mandatoryGap, compliance: true }]),
    lastOutcome: { kind: 'success', message: 'Done.', at: 999_000 }
  }))
  assert.equal(status.mood, 'alert')
  assert.match(status.headline, /mandatory gap/i)
  assert.match(status.speech, /SEC-1 missing.*Add SEC-1 to the design.*you decide/i)
  assert.match(status.speech, /compliance logged/i)
  assert.match(buildMayaContext(status), /mandatory, compliance logged/i)
  const ordinary = buildMayaStatus(snapshot({ architect: architect([mandatoryGap]) }))
  assert.doesNotMatch(ordinary.speech + statusReportText(ordinary), /compliance/i)
  const resolved = architect([{ ...mandatoryGap, status: 'resolved' }])
  assert.equal(buildMayaStatus(snapshot({ architect: resolved })).mood, 'idle')
  assert.match(MAYA_HELP_TEXT, /journey timeline/i)
  assert.match(MAYA_CHAT_SYSTEM, /developer decides/i)
})

test('active work outranks soft mandatory alerts, but approvals and critical risks still interrupt', () => {
  const review = architect([mandatoryGap])
  for (const work of [{ chatStreaming: true }, { designStreaming: true }, { runs: [run()] }]) {
    const status = buildMayaStatus(snapshot({ architect: review, ...work }))
    assert.equal(status.mood, 'working')
    assert.match(buildMayaContext(status), /SEC-1 missing/)
  }
  const approval = { designStreaming: true, chatApprovalCommand: 'npm test' }
  assert.match(buildMayaStatus(snapshot({ architect: review, ...approval })).speech, /npm test/)
  const critical = architect([
    ...Array.from({ length: 8 }, () => mandatoryGap),
    { severity: 'critical', title: 'Critical change', mandatory: true, compliance: true }
  ])
  const status = buildMayaStatus(snapshot({ architect: critical, ...approval }))
  assert.equal(status.mood, 'angry')
  assert.match(status.speech, /Critical change.*compliance logged/i)
  assert.match(buildMayaContext(status), /Critical change/)
})

test('a mandatory build checkpoint interrupts other activity outside Design until resolved, below critical risks', () => {
  const checkpoint = { severity: 'high' as const, mandatory: true, checkKey: 'team-checkpoint:p1',
    title: 'Build 2 needs your approval', recommendation: 'Open Design → Final plan → Builds to approve or request changes.' }
  const activity = snapshot({ plans: [plan({ updatedAt: 1 })], chatStreaming: true, chatApprovalCommand: 'npm test',
    runs: Array.from({ length: 15 }, () => run()), surface: { ...surface, activeView: 'editor' } })
  const findings = [...Array.from({ length: 10 }, () => mandatoryGap), checkpoint]
  const waiting = buildMayaStatus({ ...activity, architect: architect(findings) })
  assert.equal(waiting.mood, 'alert')
  assert.match(waiting.headline, /build approval/i)
  assert.match(waiting.speech, /Build 2.*Design → Final plan → Builds.*approve or request changes/)
  assert.doesNotMatch(statusReportText(waiting), /steps done \(running\)/)
  assert.match(buildMayaContext(waiting), /approve or request changes/)
  const critical = buildMayaStatus({ ...activity, architect: architect([...findings, { severity: 'critical', title: 'Key changed' }]) })
  assert.equal(critical.mood, 'angry')
  assert.match(critical.speech, /Key changed/)
  assert.match(buildMayaContext(critical), /approve or request changes/)
  const resumed = buildMayaStatus(snapshot({ plans: [plan()], architect: architect([{ ...checkpoint, status: 'resolved' }]) }))
  assert.equal(resumed.mood, 'working')
  assert.match(resumed.speech, /steps done/)
})

test('critical architect finding makes Maya angry and explains the fix', () => {
  const status = buildMayaStatus(
    snapshot({
      lastOutcome: { kind: 'success', message: 'The assistant finished its reply.', at: 997_000 },
      architect: architect([{ severity: 'critical', title: 'Credential or key file changed' }])
    })
  )
  assert.equal(status.mood, 'angry')
  assert.equal(status.headline, 'Critical problem')
  assert.match(status.speech, /I'm angry — fix this now: Credential or key file changed/i)
  assert.ok(
    status.signals.some((signal) => signal.tone === 'error' && /Credential or key file changed/.test(signal.text))
  )
  assert.ok(status.signals.some((signal) => signal.tone === 'error' && /Fix it/.test(signal.text)))
})

test('high architect finding alerts, lower findings stay watchful without raising mood', () => {
  const high = buildMayaStatus(
    snapshot({ architect: architect([{ severity: 'high', title: 'Run failed' }]) })
  )
  assert.equal(high.mood, 'alert')
  assert.equal(high.headline, 'Needs attention')
  assert.match(high.speech, /I need your attention: Run failed/)

  const medium = buildMayaStatus(
    snapshot({ architect: architect([{ severity: 'medium', title: 'Add tests' }]) })
  )
  assert.equal(medium.mood, 'idle')
  assert.ok(medium.signals.some((signal) => signal.tone === 'warn' && /Add tests/.test(signal.text)))
  assert.ok(medium.signals.some((signal) => /Tech architect: watch/.test(signal.text)))

  const low = buildMayaStatus(
    snapshot({ architect: architect([{ severity: 'low', title: 'Tidy docs' }]) })
  )
  assert.equal(low.mood, 'idle')

  const resolvedOnly = buildMayaStatus(
    snapshot({ architect: architect([{ severity: 'critical', title: 'Old issue', status: 'resolved' }]) })
  )
  assert.equal(resolvedOnly.mood, 'idle')

  const unaudited = buildMayaStatus(
    snapshot({ architect: architect([{ severity: 'critical', title: 'Old issue' }], null) })
  )
  assert.equal(unaudited.mood, 'idle')
})

test('clean audit reports clear signals and leaves mood alone', () => {
  const status = buildMayaStatus(snapshot({ architect: architect([]) }))
  assert.equal(status.mood, 'idle')
  assert.ok(status.signals.some((signal) => /Tech architect: clear — No architect issues found\./.test(signal.text)))
})

test('buildMayaChatPrompt includes DuckDB memory and architect role guidance', () => {
  const prompt = buildMayaChatPrompt({
    question: 'What is going wrong?',
    context: '- Assistant: idle.',
    designBrief: '',
    memoryContext: 'Open tech-architect findings:\n- (high) Run failed — Fix tests'
  })
  assert.match(prompt, /DuckDB memory \(episodic events, semantic facts, open tech-architect findings, checkpoints\):/)
  assert.match(prompt, /- \(high\) Run failed — Fix tests/)
  const plain = buildMayaChatPrompt({ question: 'Hi', context: '', designBrief: '' })
  assert.doesNotMatch(plain, /DuckDB memory/)
  assert.match(MAYA_CHAT_SYSTEM, /DuckDB memory/i)
  assert.match(MAYA_CHAT_SYSTEM, /accountable/i)
  assert.match(MAYA_HELP_TEXT, /DuckDB/i)
  assert.match(MAYA_HELP_TEXT, /architect/i)
})
