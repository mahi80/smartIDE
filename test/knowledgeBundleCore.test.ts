import test from 'node:test'
import assert from 'node:assert/strict'
import { OKF_VERSION, generateKnowledgeBundle } from '../src/shared/knowledgeBundleCore.ts'
import type {
  AcceptanceMatrix,
  AcceptanceRow,
  CodeGraph,
  CodeGraphNode,
  ProjectMemoryEntry,
  QaRun
} from '../src/shared/types.ts'

const ROOT = 'C:\\Users\\tester\\Work\\Demo App'
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)

function node(id: string, overrides: Partial<CodeGraphNode> = {}): CodeGraphNode {
  return {
    id,
    label: id.split('/').pop() ?? id,
    language: 'typescript',
    dir: id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '.',
    loc: 12,
    symbols: ['run'],
    imports: [],
    importedBy: [],
    requirements: [],
    steps: [],
    status: 'none',
    changed: false,
    ...overrides
  }
}

function graph(overrides: Partial<CodeGraph> = {}): CodeGraph {
  return {
    root: ROOT,
    name: 'Demo App',
    generatedAt: NOW - 60_000,
    nodes: [
      node('src/api/routes.ts', {
        symbols: ['createRoutes', 'start'],
        imports: ['src/rag/answer.ts'],
        importedBy: [],
        requirements: ['FR-1'],
        steps: ['#1 API'],
        status: 'verified',
        changed: true
      }),
      node('src/rag/answer.ts', {
        imports: [],
        importedBy: ['src/api/routes.ts'],
        requirements: ['NFR-1'],
        status: 'pending'
      }),
      node('src/shared/types.ts', { language: 'typescript', loc: 4, symbols: ['User'] })
    ],
    edges: [
      { from: 'src/api/routes.ts', to: 'src/rag/answer.ts' },
      { from: 'src/unused.ts', to: 'src/shared/types.ts' }
    ],
    requirements: [
      {
        id: 'FR-1',
        kind: 'functional',
        text: 'Users can list records from the API.',
        status: 'verified',
        files: ['src/api/routes.ts'],
        steps: ['#1 API'],
        matchedBy: 'run'
      },
      {
        id: 'NFR-1',
        kind: 'non-functional',
        text: 'Answer latency stays under 2s.',
        status: 'pending',
        files: ['src/rag/answer.ts'],
        steps: [],
        matchedBy: 'inferred'
      }
    ],
    stats: {
      files: 3,
      edges: 2,
      mappedRequirements: 2,
      languages: { typescript: 3 }
    },
    truncated: false,
    notes: ['Small graph.'],
    ...overrides
  }
}

function matrixRow(overrides: Partial<AcceptanceRow> = {}): AcceptanceRow {
  return {
    requirementId: 'FR-1',
    kind: 'functional',
    text: 'Users can list records from the API.',
    section: '§1',
    sectionTitle: 'API',
    status: 'verified',
    steps: [
      {
        planId: 'p1',
        planTitle: 'Plan A',
        stepId: '1',
        stepLabel: '#1 API',
        stepTitle: 'Build API',
        stepStatus: 'done',
        runId: 'run-1',
        verifyId: 'verify-1',
        runStatus: 'done',
        gateStatus: 'passed',
        checks: [
          { name: 'tests', command: 'npm test', status: 'passed', detail: 'ok secret sk-abcdefghijklmnopqrstuvwx' }
        ],
        files: ['src\\api\\routes.ts'],
        verificationStatus: 'passed',
        verificationSummary: 'Home page works',
        screenshots: ['01-home.png']
      }
    ],
    walkthroughs: [
      {
        id: 'wt-1',
        title: 'Happy path',
        root: ROOT,
        startedAt: NOW - 120_000,
        endedAt: NOW - 110_000,
        eventCount: 3,
        urlCount: 1,
        requirements: ['FR-1'],
        artifact: `${ROOT}\\.smartide\\artifacts\\walkthroughs\\wt-1\\recording.webm`,
        frames: [
          {
            index: 1,
            name: 'frame-01.png',
            at: NOW - 115_000,
            kind: 'screenshot',
            url: 'http://127.0.0.1:4321/home',
            title: 'Home',
            detail: 'first frame',
            artifact: `${ROOT}\\.smartide\\artifacts\\walkthroughs\\wt-1\\frame-01.png`
          }
        ]
      }
    ],
    citation: 'FR-1 (see Design doc)',
    ...overrides
  }
}

function matrix(rows: AcceptanceRow[] = [matrixRow()]): AcceptanceMatrix {
  return {
    generatedAt: NOW - 30_000,
    requirements: rows,
    total: rows.length,
    covered: rows.length,
    verified: rows.filter((row) => row.status === 'verified').length,
    summary: '1/1 covered'
  }
}

function qaRun(overrides: Partial<QaRun> = {}): QaRun {
  return {
    id: 'qa-abc123',
    title: 'Nightly QA',
    root: ROOT,
    status: 'passed',
    isolation: 'copy',
    profile: {
      root: ROOT,
      name: 'Demo QA',
      stacks: ['node'],
      packageManager: 'npm',
      commands: [{ id: 'test', kind: 'test', title: 'Unit tests', command: 'npm test' }],
      appRecipe: null,
      uiCapable: true,
      notes: ['Runs locally from C:\\Users\\tester\\Work\\Demo App']
    },
    requirements: [
      {
        requirementId: 'FR-1',
        kind: 'functional',
        text: 'Users can list records from the API.',
        section: '§1',
        status: 'passed',
        checks: ['test'],
        evidence: ['tests passed at C:\\Users\\tester\\Work\\Demo App/src']
      }
    ],
    checks: [
      {
        id: 'test',
        kind: 'test',
        title: 'Unit tests',
        command: 'npm test --token=sk-abcdefghijklmnopqrstuvwx',
        status: 'passed',
        detail: 'All good',
        output: 'raw secret output should never be exported',
        durationMs: 1200
      }
    ],
    audit: {
      lang: 'en',
      images: 2,
      imagesMissingAlt: 0,
      unlabeledInputs: 0,
      unnamedButtons: 1,
      unnamedLinks: 0,
      h1Count: 1,
      headingJumps: 0,
      landmarks: 3,
      focusable: 14,
      desktopOverflow: false,
      mobileOverflow: true,
      smallTapTargets: 2,
      tinyTextCount: 0
    },
    screenshots: ['01-home.png', 'C:\\Users\\tester\\Work\\Demo App\\.smartide\\artifacts\\qa\\qa-abc123\\02-cart.png'],
    verifyId: 'verify-1',
    reportPath: `${ROOT}\\.smartide\\artifacts\\qa\\qa-abc123\\report.md`,
    reportHtmlPath: `${ROOT}\\.smartide\\artifacts\\qa\\qa-abc123\\report.html`,
    summary: 'Passed 1 test check. Served from C:\\Users\\tester\\Work\\Demo App and token sk-abcdefghijklmnopqrstuvwx.',
    error: null,
    createdAt: NOW - 100_000,
    startedAt: NOW - 90_000,
    finishedAt: NOW - 80_000,
    fixRunId: null,
    ...overrides
  }
}

function memoryEntry(overrides: Partial<ProjectMemoryEntry> = {}): ProjectMemoryEntry {
  return {
    id: 'mem-1',
    kind: 'decision',
    text: 'Use SQLite for local storage.',
    createdAt: NOW - 200_000,
    source: 'user',
    ...overrides
  }
}

test('generateKnowledgeBundle emits an OKF bundle with index, log and linked concepts', () => {
  const bundle = generateKnowledgeBundle({
    graph: graph(),
    matrix: matrix(),
    qaRuns: [qaRun()],
    memory: [memoryEntry()],
    designPath: 'docs/design.md',
    appVersion: '0.1.64',
    generatedAt: NOW
  })

  const byPath = new Map(bundle.files.map((file) => [file.path, file.content]))
  assert.equal(bundle.generatedAt, new Date(NOW).toISOString())
  assert.equal(bundle.project, 'Demo App')
  assert.equal(bundle.stats.modules, 3)
  assert.equal(bundle.stats.requirements, 2)
  assert.equal(bundle.stats.qaRuns, 1)
  assert.equal(bundle.stats.memory, 1)
  assert.equal(bundle.stats.files, bundle.files.length)
  assert.equal(bundle.stats.concepts, bundle.files.length - 2)

  for (const reserved of ['index.md', 'log.md']) assert.ok(byPath.has(reserved))
  for (const required of ['project.md', 'code-graph.md']) assert.ok(byPath.has(required))
  assert.ok([...byPath.keys()].some((path) => path.startsWith('code/') && path.endsWith('.md')))
  assert.ok([...byPath.keys()].some((path) => path.startsWith('requirements/') && path.endsWith('.md')))
  assert.ok([...byPath.keys()].some((path) => path.startsWith('qa/') && path.endsWith('.md')))
  assert.ok([...byPath.keys()].some((path) => path.startsWith('memory/') && path.endsWith('.md')))

  const index = byPath.get('index.md')!
  assert.match(index, /^---\nokf_version: "0\.2"\n---/)
  assert.equal(OKF_VERSION, '0.2')
  assert.match(index, /## Modules \(3\)/)
  assert.match(index, /## Requirements \(2\)/)
  assert.match(index, /## QA evidence \(1\)/)
  assert.match(index, /## Project memory \(1\)/)
  assert.match(index, /\[Code graph\]\(\/code-graph\.md\)/)
  assert.match(index, /\[FR-1: Users can list records from the API\.\]\(\/requirements\/fr-1\.md\)/)

  const project = byPath.get('project.md')!
  assert.match(project, /^---\ntype: "Project Overview"/)
  assert.match(project, /generated:\n  by: "smartide\/0\.1\.64"\n  at: "2026-12-20T12:00:00\.000Z"/)
  assert.match(project, /sources:\n  - resource: "docs\/design\.md"\n    title: "Design document"/)
  assert.match(project, /Source modules: 3/)

  const log = byPath.get('log.md')!
  assert.match(log, /^# Knowledge bundle log\n\n## 2026-12-20\n/)
  assert.match(log, /\*\*Bundle\*\*: Exported knowledge bundle/)
  assert.match(log, /\*\*QA run\*\*: \[Nightly QA\]\(\/qa\/qa-abc123\.md\) — passed\./)
  assert.match(log, /\*\*Memory\*\*: \[decision: Use SQLite for local storage\.\]\(\/memory\/decision-mem-1\.md\)\./)
})

test('module, requirement and QA concepts link together and preserve evidence metadata', () => {
  const bundle = generateKnowledgeBundle({
    graph: graph(),
    matrix: matrix(),
    qaRuns: [qaRun()],
    memory: [],
    appVersion: '0.1.64',
    generatedAt: NOW
  })
  const byPath = new Map(bundle.files.map((file) => [file.path, file.content]))

  const routesPath = [...byPath.keys()].find((path) => path.startsWith('code/') && byPath.get(path)!.includes('module_path: "src/api/routes.ts"'))!
  const routes = byPath.get(routesPath)!
  assert.match(routes, /^---\ntype: "Code Module"/)
  assert.match(routes, /language: "typescript"/)
  assert.match(routes, /acceptance_status: "verified"/)
  assert.match(routes, /changed: true/)
  assert.match(routes, /## Imports\n\n\* \[`src\/rag\/answer\.ts`\]\(\/code\/src-rag-answer-ts\.md\)/)
  assert.match(routes, /## Requirements\n\n\* \[`FR-1`\]\(\/requirements\/fr-1\.md\)/)
  assert.match(routes, /## Plan steps\n\n- #1 API/)

  const answerPath = [...byPath.keys()].find((path) => path.startsWith('code/') && byPath.get(path)!.includes('module_path: "src/rag/answer.ts"'))!
  const answer = byPath.get(answerPath)!
  assert.match(answer, /## Imported by\n\n\* \[`src\/api\/routes\.ts`\]/)
  assert.match(answer, /acceptance_status: "pending"/)

  const fr1 = byPath.get('requirements/fr-1.md')!
  assert.match(fr1, /^---\ntype: "Requirement"/)
  assert.match(fr1, /requirement_id: "FR-1"/)
  assert.match(fr1, /files:\n  - "src\/api\/routes\.ts"/)
  assert.match(fr1, /## Implementing files\n\n\* \[`src\/api\/routes\.ts`\]/)
  assert.match(fr1, /### Plan A \/ #1 API \/ Build API/)
  assert.match(fr1, /- Checks: tests \(passed\)/)
  assert.match(fr1, /- Screenshots: `01-home\.png`/)
  assert.match(fr1, /## Walkthroughs/)
  assert.match(fr1, /- Artifact: `\.smartide\/artifacts\/walkthroughs\/wt-1\/recording\.webm`/)
  assert.match(fr1, /Frame 1: http:\/\/127\.0\.0\.1:4321\/home — Home — first frame/)

  const nfr1 = byPath.get('requirements/nfr-1.md')!
  assert.match(nfr1, /matched_by: "inferred"/)
  assert.match(nfr1, /## Implementing files\n\n\* \[`src\/rag\/answer\.ts`\]/)
  assert.doesNotMatch(nfr1, /## Evidence/)
  assert.match(nfr1, /steps: \[\]/)

  const qa = byPath.get('qa/qa-abc123.md')!
  assert.match(qa, /^---\ntype: "QA Run"/)
  assert.match(qa, /qa_status: "passed"/)
  assert.match(qa, /verified:\n  - by: "process:smartide-qa"\n    at: "2026-12-20T11:58:40\.000Z"/)
  assert.match(qa, /\* \[`FR-1`\]\(\/requirements\/fr-1\.md\) — passed/)
  assert.match(qa, /- Overflow: desktop no · mobile yes/)
  assert.match(qa, /- Markdown report: `\.smartide\/artifacts\/qa\/qa-abc123\/report\.md`/)
  assert.match(qa, /- HTML report: `\.smartide\/artifacts\/qa\/qa-abc123\/report\.html`/)
  assert.match(qa, /`01-home\.png`/)
  assert.match(qa, /`02-cart\.png`/)
  assert.doesNotMatch(qa, /raw secret output/)
})

test('bundles redact secrets and local absolute paths and exclude other projects', () => {
  const bundle = generateKnowledgeBundle({
    graph: graph(),
    matrix: matrix(),
    qaRuns: [
      qaRun(),
      qaRun({
        id: 'qa-other',
        root: 'C:\\Users\\tester\\Other Project',
        title: 'Other project run',
        reportPath: 'C:\\Users\\tester\\Other Project\\.smartide\\artifacts\\qa\\report.md'
      }),
      qaRun({
        id: 'qa-outside',
        reportPath: 'D:\\private\\reports\\report.md',
        title: 'Edge <script>alert(1)</script> run'
      })
    ],
    memory: [
      memoryEntry({ id: 'mem-secret', kind: 'gotcha', text: 'Token sk-zzzzzzzzzzzzzzzzzzzzzzzz and C:/Users/tester/Work/Demo App/.env' })
    ],
    generatedAt: NOW
  })
  assert.equal(bundle.stats.qaRuns, 2)
  const all = bundle.files.map((file) => file.content).join('\n')
  assert.ok(!all.includes('sk-abcdefghijklmnopqrstuvwx'))
  assert.ok(!all.includes('sk-zzzzzzzzzzzzzzzzzzzzzzzz'))
  assert.ok(!all.includes(ROOT))
  assert.ok(!all.includes('C:\\Users\\tester'))
  assert.ok(!all.includes('C:/Users/tester'))
  assert.ok(!all.includes('D:\\private'))
  assert.ok(!all.includes('Other project run'))
  assert.ok(!all.includes('<script>alert(1)</script>'))
  assert.match(all, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)

  const edge = bundle.files.find((file) => file.path.startsWith('qa/') && file.content.includes('qa-outside'))!
  assert.ok(edge)
  assert.doesNotMatch(edge.content, /D:\\private|reports\\report\.md/)
  assert.match(edge.content, /verified:/)
  assert.match(edge.content, /\\\[project\\\]/)
  assert.match(edge.content, /\\\[redacted-secret\\\]/)

  const gotcha = bundle.files.find((file) => file.path.startsWith('memory/') && file.content.includes('mem-secret'))!
  assert.ok(gotcha)
  assert.match(gotcha.content, /\[redacted-secret\]/)
  assert.match(gotcha.content, /\\\[project\\\]/)
  assert.match(gotcha.content, /memory_kind: "gotcha"/)
})

test('frontmatter scalars are quoted safely and slugs avoid collisions', () => {
  const weird = graph({
    name: 'Demo: "alpha" #1',
    nodes: [
      node('a/b.ts', { requirements: ['FR-1', 'fr-1'] }),
      node('a-b.ts'),
      node('a_b.ts')
    ],
    edges: [],
    requirements: [
      {
        id: 'FR-1',
        kind: 'functional',
        text: 'Line one\nLine two: "quoted" [link](http://example.invalid)',
        status: 'pending',
        files: ['a/b.ts'],
        steps: [],
        matchedBy: 'owns'
      },
      {
        id: 'fr-1',
        kind: 'functional',
        text: 'Second requirement with same slug.',
        status: 'pending',
        files: ['a/b.ts'],
        steps: [],
        matchedBy: 'owns'
      }
    ],
    stats: { files: 3, edges: 0, mappedRequirements: 2, languages: { typescript: 3 } }
  })
  const bundle = generateKnowledgeBundle({ graph: weird, generatedAt: NOW })
  assert.equal(bundle.project, 'Demo: "alpha" #1')
  const byPath = new Map(bundle.files.map((file) => [file.path, file.content]))
  const project = byPath.get('project.md')!
  assert.match(project, /title: "Demo: \\"alpha\\" #1"/)
  assert.match(project, /description: "SmartIDE knowledge bundle/)
  const modulePaths = [...byPath.keys()].filter((path) => path.startsWith('code/'))
  assert.equal(new Set(modulePaths).size, 3)
  const reqPaths = [...byPath.keys()].filter((path) => path.startsWith('requirements/'))
  assert.equal(new Set(reqPaths).size, 2)
  const firstReq = [...byPath.values()].find((content) => content.includes('requirement_id: "FR-1"'))!
  assert.match(firstReq, /Line one\nLine two: "quoted" \\\[link\\\]\(http:\/\/example\.invalid\)/)
  assert.match(firstReq, /title: "FR-1: Line one Line two: \\"quoted\\" \[link\]\(http:\/\/example\.invalid\)"/)
  const secondReq = [...byPath.values()].find((content) => content.includes('requirement_id: "fr-1"'))!
  assert.match(secondReq, /Second requirement with same slug\./)
  const index = byPath.get('index.md')!
  assert.match(index, /\[FR-1: Line one Line two: "quoted" \\\[link\\\]\(http:\/\/example\.invalid\)\]/)
  assert.match(index, /\[fr-1: Second requirement with same slug\.\]/)
  assert.match(index, /\(\/requirements\/fr-1\.md\)/)
  assert.match(index, /\(\/requirements\/fr-1-2\.md\)/)
})

test('generator handles empty projects and caps large QA and memory inputs with notes', () => {
  const empty = generateKnowledgeBundle({
    graph: graph({ nodes: [], edges: [], requirements: [], stats: { files: 0, edges: 0, mappedRequirements: 0, languages: {} } }),
    generatedAt: NOW
  })
  const emptyIndex = empty.files.find((file) => file.path === 'index.md')!.content
  assert.match(emptyIndex, /No source modules were captured\./)
  assert.match(emptyIndex, /No requirements were captured\./)
  assert.match(emptyIndex, /No QA runs were recorded for this project\./)
  assert.match(emptyIndex, /No project memory entries were recorded\./)

  const runs = Array.from({ length: 55 }, (_, index) =>
    qaRun({ id: `qa-${index}`, title: `Run ${index}`, createdAt: NOW - index * 1000 })
  )
  const memories = Array.from({ length: 205 }, (_, index) =>
    memoryEntry({ id: `mem-${index}`, text: `Memory ${index}`, createdAt: NOW - index * 1000 })
  )
  const capped = generateKnowledgeBundle({
    graph: graph(),
    matrix: matrix(),
    qaRuns: runs,
    memory: memories,
    generatedAt: NOW
  })
  assert.equal(capped.stats.qaRuns, 50)
  assert.equal(capped.stats.memory, 200)
  assert.ok(capped.notes.some((note) => note.includes('most recent of 55')))
  assert.ok(capped.notes.some((note) => note.includes('newest of 205')))
  const paths = capped.files.map((file) => file.path)
  assert.ok(paths.includes('qa/qa-0.md'))
  assert.ok(paths.includes('qa/qa-49.md'))
  assert.ok(!paths.includes('qa/qa-54.md'))
  assert.ok(paths.includes('memory/decision-mem-0.md'))
  assert.ok(paths.includes('memory/decision-mem-199.md'))
  assert.ok(!paths.includes('memory/decision-mem-204.md'))
})
