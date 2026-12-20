import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildQaFixTask,
  buildUiQaChecks,
  deriveQaStatus,
  detectQaProfile,
  evaluateUiAudit,
  mapQaRequirements,
  redactQaText,
  renderQaReportHtml,
  renderQaReportMarkdown,
  stripAnsiText,
  summarizeQaRun,
  truncateQaOutput,
  withIsolatedPort
} from '../src/shared/qaCore.ts'
import type { DemoRecipe, DesignRequirement, QaRun, QaUiAuditMetrics } from '../src/shared/types.ts'

const viteRecipe: DemoRecipe = {
  kind: 'node',
  command: 'npm run dev',
  label: 'npm run dev',
  port: 5173,
  url: 'http://localhost:5173'
}

function audit(overrides: Partial<QaUiAuditMetrics> = {}): QaUiAuditMetrics {
  return {
    lang: 'en',
    images: 2,
    imagesMissingAlt: 0,
    unlabeledInputs: 0,
    unnamedButtons: 0,
    unnamedLinks: 0,
    h1Count: 1,
    headingJumps: 0,
    landmarks: 2,
    focusable: 5,
    desktopOverflow: false,
    mobileOverflow: false,
    smallTapTargets: 0,
    tinyTextCount: 0,
    ...overrides
  }
}

test('detectQaProfile profiles a generic Node app with common scripts', () => {
  const profile = detectQaProfile({
    root: '/tmp/launchpad',
    name: 'launchpad',
    recipe: viteRecipe,
    files: [
      {
        name: 'package.json',
        content: JSON.stringify({
          scripts: {
            dev: 'vite',
            test: 'vitest run',
            typecheck: 'tsc --noEmit',
            lint: 'eslint .',
            build: 'vite build',
            'test:e2e': 'playwright test'
          },
          devDependencies: { vite: '^6.0.0', vitest: '^2.0.0', typescript: '^5.0.0', react: '^19.0.0' },
          dependencies: { react: '^19.0.0' }
        })
      },
      { name: 'pnpm-lock.yaml' },
      { name: 'tsconfig.json' },
      { name: 'index.html' }
    ]
  })
  assert.equal(profile.packageManager, 'pnpm')
  assert.ok(profile.stacks.includes('Node.js'))
  assert.ok(profile.stacks.includes('React'))
  assert.ok(profile.stacks.includes('Vite'))
  assert.equal(profile.uiCapable, true)
  assert.deepEqual(profile.appRecipe, viteRecipe)
  assert.deepEqual(
    profile.commands.map((command) => `${command.kind}:${command.command}`),
    [
      'test:pnpm run test',
      'test:pnpm run test:e2e',
      'typecheck:pnpm run typecheck',
      'lint:pnpm run lint',
      'build:pnpm run build'
    ]
  )
})

test('detectQaProfile falls back to tsc and skips placeholder tests', () => {
  const profile = detectQaProfile({
    root: '/tmp/idea',
    name: 'idea',
    recipe: null,
    files: [
      {
        name: 'package.json',
        content: JSON.stringify({
          scripts: { test: 'echo "Error: no test specified" && exit 1' },
          devDependencies: { typescript: '^5.0.0' }
        })
      },
      { name: 'package-lock.json' },
      { name: 'tsconfig.json' }
    ]
  })
  assert.equal(profile.packageManager, 'npm')
  assert.equal(profile.uiCapable, false)
  assert.deepEqual(profile.commands.map((command) => command.command), ['npx --no-install tsc --noEmit'])
  assert.ok(profile.notes.some((note) => /No test script/.test(note)))
})

test('detectQaProfile profiles Python, static HTML, and Docker projects', () => {
  const python = detectQaProfile({
    root: '/tmp/api',
    name: 'api',
    recipe: null,
    files: [
      { name: 'pyproject.toml', content: '[tool.pytest.ini_options]\n[tool.ruff]\n[tool.mypy]\n' },
      { name: 'requirements.txt', content: 'fastapi\nuvicorn\n' },
      { name: 'main.py', content: 'print("hi")' },
      { name: 'tests/test_api.py', content: 'def test_ok(): pass' }
    ]
  })
  assert.ok(python.stacks.includes('Python'))
  assert.deepEqual(
    python.commands.map((command) => `${command.kind}:${command.command}`),
    ['test:python -m pytest -q', 'lint:python -m ruff check .', 'typecheck:python -m mypy .']
  )

  const staticSite = detectQaProfile({
    root: '/tmp/site',
    name: 'site',
    recipe: null,
    files: [{ name: 'index.html', content: '<h1>Hello</h1>' }]
  })
  assert.ok(staticSite.stacks.includes('Static HTML'))
  assert.equal(staticSite.uiCapable, true)
  assert.equal(staticSite.commands.length, 0)
  assert.ok(staticSite.notes.some((note) => /static preview server/.test(note)))

  const docker = detectQaProfile({
    root: '/tmp/box',
    name: 'box',
    recipe: { kind: 'docker', command: 'docker build -t app . && docker run -p 3000:3000 app', label: 'docker', port: 3000, url: 'http://localhost:3000' },
    files: [{ name: 'Dockerfile', content: 'FROM node:22\nEXPOSE 3000\n' }]
  })
  assert.ok(docker.stacks.includes('Docker'))
  assert.equal(docker.uiCapable, true)

  const none = detectQaProfile({ root: '/tmp/readme', name: 'readme', recipe: null, files: [{ name: 'README.md' }] })
  assert.deepEqual(none.stacks, [])
  assert.ok(none.notes.some((note) => /No runnable tests/.test(note)))
})

test('withIsolatedPort rewrites supported app recipes without touching compose', () => {
  const pkg = [{ name: 'package.json', content: JSON.stringify({ scripts: { dev: 'vite --host 127.0.0.1' } }) }]
  assert.equal(withIsolatedPort(viteRecipe, pkg, 6100)?.command, 'npm run dev -- --port 6100')
  assert.equal(withIsolatedPort(viteRecipe, pkg, 6100)?.port, 6100)
  assert.equal(withIsolatedPort(viteRecipe, pkg, 6100)?.url, 'http://127.0.0.1:6100')

  const staticServerPkg = [{ name: 'package.json', content: JSON.stringify({ scripts: { dev: 'node server.js' } }) }]
  assert.equal(withIsolatedPort(viteRecipe, staticServerPkg, 6100)?.command, 'npm run dev')

  const pnpmRecipe = { ...viteRecipe, command: 'pnpm run dev' }
  assert.equal(withIsolatedPort(pnpmRecipe, pkg, 6100)?.command, 'pnpm run dev --port 6100')

  const pythonRecipe: DemoRecipe = {
    kind: 'python',
    command: 'python -m uvicorn main:app --host 127.0.0.1 --port 8000',
    label: '',
    port: 8000,
    url: 'http://localhost:8000'
  }
  assert.equal(
    withIsolatedPort(pythonRecipe, [], 6200)?.command,
    'python -m uvicorn main:app --host 127.0.0.1 --port 6200'
  )

  const dockerRecipe: DemoRecipe = {
    kind: 'docker',
    command: 'docker build -t app . && docker run --rm -p 3000:8080 app',
    label: '',
    port: 3000,
    url: 'http://localhost:3000'
  }
  assert.equal(withIsolatedPort(dockerRecipe, [], 6300)?.command, 'docker build -t app . && docker run --rm -p 6300:8080 app')

  const composeRecipe: DemoRecipe = {
    kind: 'compose',
    command: 'docker compose up',
    label: '',
    port: 8080,
    url: 'http://localhost:8080'
  }
  assert.equal(withIsolatedPort(composeRecipe, [], 6400), composeRecipe)
  assert.equal(withIsolatedPort(null, [], 6400), null)
  assert.equal(withIsolatedPort(viteRecipe, pkg, 80)?.port, 5173)
})

test('output helpers strip ANSI, redact secrets and truncate with head and tail', () => {
  assert.equal(stripAnsiText('\u001b[31mred\u001b[0m'), 'red')
  const redacted = redactQaText('token sk-abcdefghijklmnopqrstuvwxyz Bearer abcdefghijklmnopqrstuvwxyz123456')
  assert.ok(!redacted.includes('sk-abcdefghijklmnopqrstuvwxyz'))
  assert.ok(!redacted.includes('abcdefghijklmnopqrstuvwxyz123456'))
  assert.ok(redacted.includes('[redacted-secret]'))
  const big = 'a'.repeat(5000) + 'MIDDLE' + 'b'.repeat(5000)
  const short = truncateQaOutput(big, 1000)
  assert.ok(short.length < 1200)
  assert.ok(short.includes('characters omitted'))
  assert.ok(short.startsWith('aaa'))
  assert.ok(short.endsWith('bbb'))
})

test('evaluateUiAudit distinguishes blocking errors from advisories', () => {
  assert.deepEqual(evaluateUiAudit(audit()), [])
  const issues = evaluateUiAudit(
    audit({
      lang: '',
      imagesMissingAlt: 2,
      unlabeledInputs: 1,
      h1Count: 2,
      mobileOverflow: true,
      smallTapTargets: 3,
      tinyTextCount: 1
    })
  )
  assert.deepEqual(
    issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message),
    [
      '2 image(s) are missing alt text.',
      '1 form control(s) have no accessible label.',
      'The page overflows horizontally at 390px mobile width.'
    ]
  )
  assert.ok(issues.some((issue) => issue.severity === 'warning' && /language/.test(issue.message)))
  assert.ok(issues.some((issue) => issue.severity === 'warning' && /h1/.test(issue.message)))
  assert.ok(issues.some((issue) => issue.severity === 'warning' && /smaller than 24px/.test(issue.message)))
})

test('buildUiQaChecks turns verify output and audit into checks', () => {
  const base = {
    id: 'q1',
    status: 'passed' as const,
    url: 'http://127.0.0.1:6100',
    recipe: 'npm run dev -- --port 6100',
    startedAt: 100,
    finishedAt: 400,
    checks: [{ name: 'load', status: 'passed' as const, detail: 'Loaded "Demo"' }],
    consoleErrors: [],
    failedRequests: [],
    screenshots: ['01-initial.png', '02-interaction.png', '03-mobile.png'],
    summary: 'Verified http://127.0.0.1:6100'
  }
  const passing = buildUiQaChecks({ ...base, audit: audit() })
  assert.deepEqual(
    passing.map((check) => `${check.id}:${check.status}`),
    ['ui:passed', 'a11y:passed', 'responsive:passed']
  )
  assert.equal(passing[0].durationMs, 300)

  const failing = buildUiQaChecks({
    ...base,
    status: 'failed',
    consoleErrors: ['TypeError: broken'],
    audit: audit({ imagesMissingAlt: 1, mobileOverflow: true, h1Count: 0 })
  })
  assert.equal(failing[0].status, 'failed')
  assert.match(failing[0].output, /console error: TypeError: broken/)
  assert.equal(failing[1].status, 'failed')
  assert.equal(failing[2].status, 'failed')
  assert.match(failing[1].output, /\[error\] 1 image\(s\) are missing alt text\./)
  assert.match(failing[1].output, /\[warning\] The page has no h1 heading\./)
  assert.match(failing[2].output, /\[error\] The page overflows horizontally at 390px mobile width\./)

  const noAudit = buildUiQaChecks({ ...base, audit: null })
  assert.equal(noAudit[1].status, 'skipped')
  assert.equal(noAudit[2].status, 'skipped')
})

test('mapQaRequirements links design requirements to relevant checks', () => {
  const requirements: DesignRequirement[] = [
    {
      id: 'FR-1',
      kind: 'functional',
      text: 'Users can add expenses and the total updates.',
      section: 'F1',
      sectionTitle: 'Core features'
    },
    {
      id: 'FR-2',
      kind: 'functional',
      text: 'The dashboard layout and responsive UI display on mobile screens.',
      section: 'F1',
      sectionTitle: 'Core features'
    },
    {
      id: 'NFR-1',
      kind: 'non-functional',
      text: 'The build must compile and pass lint with no errors.',
      section: 'N1',
      sectionTitle: 'Quality'
    },
    {
      id: 'NFR-2',
      kind: 'non-functional',
      text: 'The app must feel premium and trustworthy.',
      section: 'N1',
      sectionTitle: 'Quality'
    }
  ]
  const checks = [
    { id: 'test', kind: 'test' as const, title: 'Tests', command: null, status: 'passed' as const, detail: 'ok', output: '', durationMs: 1 },
    { id: 'build', kind: 'build' as const, title: 'Build', command: null, status: 'failed' as const, detail: 'boom', output: '', durationMs: 1 },
    { id: 'ui', kind: 'ui' as const, title: 'Browser', command: null, status: 'passed' as const, detail: 'ok', output: '', durationMs: 1 },
    { id: 'a11y', kind: 'accessibility' as const, title: 'A11y', command: null, status: 'failed' as const, detail: 'bad', output: '', durationMs: 1 }
  ]
  const mapped = mapQaRequirements(requirements, checks)
  assert.deepEqual(mapped.map((item) => `${item.requirementId}:${item.status}`), [
    'FR-1:passed',
    'FR-2:failed',
    'NFR-1:failed',
    'NFR-2:not-tested'
  ])
  assert.deepEqual(mapped[0].checks, ['test'])
  assert.deepEqual(mapped[1].checks, ['ui', 'a11y'])
  assert.deepEqual(mapped[2].checks, ['build'])
  assert.deepEqual(mapped[3].checks, [])
})

test('deriveQaStatus and summarizeQaRun explain outcomes', () => {
  const check = (id: string, status: 'passed' | 'failed' | 'skipped') => ({
    id,
    kind: 'test' as const,
    title: id,
    command: null,
    status,
    detail: id,
    output: '',
    durationMs: null
  })
  assert.equal(deriveQaStatus([check('a', 'passed')]), 'passed')
  assert.equal(deriveQaStatus([check('a', 'passed'), check('b', 'failed')]), 'failed')
  assert.equal(deriveQaStatus([check('a', 'skipped')]), 'error')
  assert.equal(deriveQaStatus([check('a', 'failed')], { cancelled: true }), 'cancelled')
  assert.equal(deriveQaStatus([check('a', 'passed')], { error: 'nope' }), 'error')
  assert.equal(deriveQaStatus([]), 'error')

  const summary = summarizeQaRun({
    status: 'failed',
    checks: [check('a', 'passed'), check('b', 'failed'), check('c', 'skipped')],
    requirements: [
      { requirementId: 'FR-1', kind: 'functional', text: 'x', section: 'F', status: 'passed', checks: ['a'], evidence: [] },
      { requirementId: 'FR-2', kind: 'functional', text: 'y', section: 'F', status: 'failed', checks: ['b'], evidence: [] }
    ],
    error: null
  })
  assert.match(summary, /QA found failures/)
  assert.match(summary, /1\/3 checks passed/)
  assert.match(summary, /1\/2 linked requirements passed, 1 failing/)
})

test('report renderers and fix task include evidence', () => {
  const failingAudit = audit({ imagesMissingAlt: 1, mobileOverflow: true })
  const checks = buildUiQaChecks({
    id: 'q4',
    status: 'failed',
    url: 'http://127.0.0.1:6100',
    recipe: 'npm run dev -- --port 6100',
    startedAt: 100,
    finishedAt: 400,
    checks: [{ name: 'load', status: 'passed', detail: 'Loaded "Demo"' }],
    consoleErrors: [],
    failedRequests: [],
    screenshots: ['01-initial.png', '03-mobile.png'],
    summary: 'Verified http://127.0.0.1:6100',
    audit: failingAudit
  })
  const run: QaRun = {
    id: 'q4',
    title: 'Launchpad',
    root: '/tmp/launchpad',
    status: 'failed',
    isolation: 'copy',
    profile: {
      root: '/tmp/launchpad',
      name: 'Launchpad',
      stacks: ['Node.js', 'Vite'],
      packageManager: 'npm',
      commands: [{ id: 'test', kind: 'test', title: 'Project tests', command: 'npm test' }],
      appRecipe: viteRecipe,
      uiCapable: true,
      notes: []
    },
    requirements: [
      {
        requirementId: 'FR-1',
        kind: 'functional',
        text: 'Show the dashboard | with cards',
        section: 'F1',
        status: 'failed',
        checks: ['a11y', 'responsive'],
        evidence: ['Accessibility basics: failed — issues']
      }
    ],
    checks: [
      {
        id: 'test',
        kind: 'test',
        title: 'Project tests',
        command: 'npm test',
        status: 'passed',
        detail: '3 passing',
        output: 'ok sk-abcdefghijklmnopqrstuvwxyz',
        durationMs: 1200
      },
      ...checks
    ],
    audit: failingAudit,
    screenshots: ['01-initial.png', '03-mobile.png'],
    verifyId: 'q4',
    reportPath: '.smartide/artifacts/qa/q4/report.md',
    reportHtmlPath: 'report.html',
    summary: 'QA found failures — 1/4 checks passed, 3 failed.',
    error: null,
    createdAt: 50,
    startedAt: 100,
    finishedAt: 500,
    fixRunId: null
  }
  const md = renderQaReportMarkdown(run, 1_700_000_000_000)
  assert.match(md, /QA evidence report — Launchpad/)
  assert.match(md, /isolated project snapshot copy/)
  assert.match(md, /Project tests/)
  assert.match(md, /Show the dashboard \\\| with cards/)
  assert.match(md, /!\[Initial load\]\(\.\/01-initial\.png\)/)
  assert.match(md, /keyword-based QA guidance/)
  assert.ok(!md.includes('sk-abcdefghijklmnopqrstuvwxyz'))
  assert.ok(md.includes('[redacted-secret]'))

  const html = renderQaReportHtml(run, { '01-initial.png': 'data:image/png;base64,AAAA' }, 1_700_000_000_000)
  assert.match(html, /<!doctype html>/)
  assert.match(html, /data:image\/png;base64,AAAA/)
  assert.match(html, /QA evidence report — Launchpad/)
  assert.match(html, /Show the dashboard \| with cards/)
  assert.ok(!html.includes('sk-abcdefghijklmnopqrstuvwxyz'))

  const task = buildQaFixTask(run)
  assert.match(task, /Do not weaken, skip or delete tests/)
  assert.match(task, /Accessibility basics/)
  assert.match(task, /Blocking UI audit findings/)
  assert.match(task, /image\(s\) are missing alt text/)
  assert.match(task, /FR-1 \(failed\)/)
  assert.match(task, /01-initial\.png/)
  assert.ok(!task.includes('sk-abcdefghijklmnopqrstuvwxyz'))
  assert.ok(task.length <= 14_000)
})
