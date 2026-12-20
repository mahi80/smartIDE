import type {
  DemoRecipe,
  DesignRequirement,
  QaCheck,
  QaCommand,
  QaProfile,
  QaRequirementResult,
  QaRun,
  QaStatus,
  QaUiAuditMetrics,
  VerifyReport
} from './types.ts'

export interface QaFile {
  name: string
  content?: string
}

export interface QaAuditIssue {
  group: 'accessibility' | 'responsive'
  severity: 'error' | 'warning'
  message: string
}

export interface QaProfileInput {
  root: string
  name: string
  files: QaFile[]
  recipe: DemoRecipe | null
}

const SKIP_SCRIPT = /^echo\s+["']?Error: no test specified/i
const NODE_DEV_SERVER = /(?:^|[\s/])(vite|next|astro|nuxt|ng\s+serve|webpack-dev-server|remix|svelte-kit|expo)(?:\s|$)/i

function normalizeName(name: string): string {
  return String(name ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
}

function rootFile(files: QaFile[], name: string): QaFile | undefined {
  const lower = name.toLowerCase()
  return files.find((file) => {
    const normalized = normalizeName(file.name).toLowerCase()
    return normalized === lower
  })
}

function hasFile(files: QaFile[], pattern: RegExp): boolean {
  return files.some((file) => pattern.test(normalizeName(file.name)))
}

function usableScript(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const text = value.trim()
  return text.length > 0 && !SKIP_SCRIPT.test(text)
}

function addStack(stacks: string[], stack: string): void {
  if (!stacks.includes(stack)) stacks.push(stack)
}

function scriptCommand(packageManager: string, name: string): string {
  if (packageManager === 'npm' && name === 'test') return 'npm test'
  return `${packageManager} run ${name}`
}

function detectPackageManager(
  files: QaFile[],
  declared: unknown
): string | null {
  if (typeof declared === 'string') {
    const name = declared.trim().toLowerCase().split('@')[0]
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) return name
  }
  if (hasFile(files, /^pnpm-lock\.yaml$/i)) return 'pnpm'
  if (hasFile(files, /^yarn\.lock$/i)) return 'yarn'
  if (hasFile(files, /^bun\.lockb?$/i)) return 'bun'
  if (hasFile(files, /^package-lock\.json$/i)) return 'npm'
  return null
}

function parsePackage(files: QaFile[]): {
  scripts: Record<string, unknown>
  dependencies: Set<string>
  declaredPackageManager: unknown
  hasPackage: boolean
  nestedPackage: string | null
} {
  const pkg = rootFile(files, 'package.json')
  const nested = files.find((file) => /(^|\/)package\.json$/i.test(normalizeName(file.name)) && normalizeName(file.name).includes('/'))
  if (!pkg) {
    return {
      scripts: {},
      dependencies: new Set(),
      declaredPackageManager: null,
      hasPackage: false,
      nestedPackage: nested ? normalizeName(nested.name).replace(/\/?package\.json$/i, '') : null
    }
  }
  try {
    const parsed = JSON.parse(pkg.content ?? '{}') as Record<string, unknown>
    const scripts =
      parsed.scripts && typeof parsed.scripts === 'object' && !Array.isArray(parsed.scripts)
        ? (parsed.scripts as Record<string, unknown>)
        : {}
    const dependencies = new Set<string>()
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const block = parsed[field]
      if (!block || typeof block !== 'object' || Array.isArray(block)) continue
      for (const key of Object.keys(block as Record<string, unknown>)) dependencies.add(key)
    }
    return {
      scripts,
      dependencies,
      declaredPackageManager: parsed.packageManager,
      hasPackage: true,
      nestedPackage: null
    }
  } catch {
    return {
      scripts: {},
      dependencies: new Set(),
      declaredPackageManager: null,
      hasPackage: true,
      nestedPackage: null
    }
  }
}

function detectNodeCommands(
  files: QaFile[],
  packageManager: string,
  scripts: Record<string, unknown>,
  dependencies: Set<string>
): QaCommand[] {
  const commands: QaCommand[] = []
  const has = (name: string): boolean => usableScript(scripts[name])
  const textOf = (name: string): string => (has(name) ? String(scripts[name]) : '')

  let primaryTest: string | null = null
  if (has('test')) primaryTest = 'test'
  else if (has('test:unit')) primaryTest = 'test:unit'
  else if (has('test:integration')) primaryTest = 'test:integration'
  if (primaryTest) {
    const titles: Record<string, string> = {
      test: 'Project tests',
      'test:unit': 'Unit tests',
      'test:integration': 'Integration tests'
    }
    commands.push({
      id: `node:${primaryTest}`,
      kind: 'test',
      title: titles[primaryTest] ?? 'Project tests',
      command: scriptCommand(packageManager, primaryTest)
    })
  }
  const primaryText = primaryTest ? textOf(primaryTest) : ''
  if (
    has('test:e2e') &&
    primaryTest !== 'test:e2e' &&
    !/\b(e2e|end-to-end)\b|playwright|cypress/i.test(primaryText)
  ) {
    commands.push({
      id: 'node:test:e2e',
      kind: 'test',
      title: 'End-to-end tests',
      command: scriptCommand(packageManager, 'test:e2e')
    })
  } else if (!primaryTest && has('test:e2e')) {
    commands.push({
      id: 'node:test:e2e',
      kind: 'test',
      title: 'End-to-end tests',
      command: scriptCommand(packageManager, 'test:e2e')
    })
  }

  const typecheck = ['typecheck', 'type-check', 'check-types', 'tsc'].find(has)
  if (typecheck) {
    commands.push({
      id: `node:${typecheck}`,
      kind: 'typecheck',
      title: 'Type check',
      command: scriptCommand(packageManager, typecheck)
    })
  } else if (
    (rootFile(files, 'tsconfig.json') || dependencies.has('typescript')) &&
    dependencies.has('typescript')
  ) {
    commands.push({
      id: 'node:tsc',
      kind: 'typecheck',
      title: 'TypeScript check',
      command: 'npx --no-install tsc --noEmit'
    })
  }

  const lint = ['lint', 'lint:check'].find(has)
  if (lint) {
    commands.push({
      id: `node:${lint}`,
      kind: 'lint',
      title: 'Lint',
      command: scriptCommand(packageManager, lint)
    })
  }

  if (has('build')) {
    commands.push({
      id: 'node:build',
      kind: 'build',
      title: 'Build',
      command: scriptCommand(packageManager, 'build')
    })
  }
  return commands
}

function detectNodeStacks(dependencies: Set<string>, files: QaFile[], stacks: string[]): void {
  addStack(stacks, 'Node.js')
  if (rootFile(files, 'tsconfig.json') || dependencies.has('typescript')) addStack(stacks, 'TypeScript')
  const named: Array<[string, string[]]> = [
    ['React', ['react']],
    ['Next.js', ['next']],
    ['Vite', ['vite']],
    ['Vue', ['vue']],
    ['Svelte', ['svelte']],
    ['Angular', ['@angular/core']],
    ['Electron', ['electron']],
    ['Express', ['express']],
    ['Fastify', ['fastify']],
    ['Playwright', ['playwright', '@playwright/test']],
    ['Cypress', ['cypress']],
    ['Jest', ['jest']],
    ['Vitest', ['vitest']],
    ['Tailwind CSS', ['tailwindcss']]
  ]
  for (const [label, names] of named) {
    if (names.some((name) => dependencies.has(name))) addStack(stacks, label)
  }
}

function detectPythonCommands(files: QaFile[]): { commands: QaCommand[]; stacks: string[] } {
  const commands: QaCommand[] = []
  const stacks: string[] = []
  const pythonMarkers = files.some((file) => {
    const name = normalizeName(file.name)
    return /(^|\/)(pyproject\.toml|requirements[^/]*\.txt|Pipfile|setup\.py|pytest\.ini|conftest\.py)$/i.test(name) ||
      /\.py$/i.test(name)
  })
  if (!pythonMarkers) return { commands, stacks }
  addStack(stacks, 'Python')

  const configText = files
    .filter((file) => /(^|\/)(pyproject\.toml|requirements[^/]*\.txt|Pipfile|setup\.cfg|pytest\.ini)$/i.test(normalizeName(file.name)))
    .map((file) => file.content ?? '')
    .join('\n')
  const hasPyTestFiles = files.some((file) =>
    /(^|\/)(test_[^/]+\.py|[^/]+_test\.py)$/i.test(normalizeName(file.name))
  )
  const hasTestsDir = files.some((file) => /(^|\/)(tests|test)\/$/i.test(normalizeName(file.name)))
  const hasPytestConfig =
    hasFile(files, /(^|\/)(pytest\.ini|conftest\.py)$/i) ||
    /\[tool\.pytest|(^|\n)\s*\[pytest\]/i.test(configText)
  const pytestDependency =
    /(^|\n)\s*pytest(?:[<>=~!\[ ]|$)/i.test(configText) || /["']pytest["']/i.test(configText)
  const testsPresent = hasPyTestFiles || hasTestsDir || hasPytestConfig
  const usePytest = hasPytestConfig || (pytestDependency && (hasPyTestFiles || hasTestsDir))
  if (testsPresent) {
    commands.push({
      id: 'python:test',
      kind: 'test',
      title: 'Python tests',
      command: usePytest ? 'python -m pytest -q' : 'python -m unittest discover -v'
    })
  }

  if (/(^|\n)\s*ruff\b|\[tool\.ruff|ruff\.toml|\.ruff\.toml/i.test(configText) || hasFile(files, /(^|\/)(ruff\.toml|\.ruff\.toml)$/i)) {
    commands.push({
      id: 'python:ruff',
      kind: 'lint',
      title: 'Python lint (ruff)',
      command: 'python -m ruff check .'
    })
  }
  if (/(^|\n)\s*mypy\b|\[tool\.mypy|mypy\.ini/i.test(configText) || hasFile(files, /(^|\/)mypy\.ini$/i)) {
    commands.push({
      id: 'python:mypy',
      kind: 'typecheck',
      title: 'Python type check (mypy)',
      command: 'python -m mypy .'
    })
  }
  return { commands, stacks }
}

export function detectQaProfile(input: QaProfileInput): QaProfile {
  const files = input.files
  const stacks: string[] = []
  const notes: string[] = []
  const commands: QaCommand[] = []
  const pkg = parsePackage(files)
  let packageManager: string | null = null

  if (pkg.hasPackage) {
    packageManager = detectPackageManager(files, pkg.declaredPackageManager) ?? 'npm'
    detectNodeStacks(pkg.dependencies, files, stacks)
    commands.push(...detectNodeCommands(files, packageManager, pkg.scripts, pkg.dependencies))
    if (!commands.some((command) => command.kind === 'test')) {
      notes.push('No test script was detected in package.json; automated tests are not included unless the browser checks catch issues.')
    }
  } else if (pkg.nestedPackage) {
    notes.push(
      `Found package.json inside "${pkg.nestedPackage || 'a subfolder'}". Open that folder as the project in SmartIDE to profile and run its tests.`
    )
  }

  const python = detectPythonCommands(files)
  if (python.commands.length || python.stacks.length) {
    commands.push(...python.commands)
    for (const stack of python.stacks) addStack(stacks, stack)
  }

  const hasStaticIndex = Boolean(rootFile(files, 'index.html'))
  if (hasStaticIndex) addStack(stacks, 'Static HTML')
  if (hasFile(files, /^Dockerfile$/i) || hasFile(files, /^(docker-)?compose\.ya?ml$/i)) addStack(stacks, 'Docker')

  const uiCapable = Boolean(input.recipe) || hasStaticIndex
  if (uiCapable && !input.recipe && hasStaticIndex) {
    notes.push('No app start script was detected; QA will serve index.html with its built-in static preview server.')
  }
  if (!commands.length && !uiCapable) {
    notes.push('No runnable tests, build/typecheck/lint script, or web entry point were detected in this folder.')
  }
  if (stacks.length === 0) notes.push('No known project stack was detected.')

  return {
    root: input.root,
    name: input.name,
    stacks,
    packageManager,
    commands,
    appRecipe: input.recipe,
    uiCapable,
    notes
  }
}

function packagesScriptForRecipe(files: QaFile[], recipe: DemoRecipe): string {
  const pkg = parsePackage(files)
  if (!pkg.hasPackage) return ''
  const match = recipe.command.match(/\b(dev|start|preview)\b/)
  if (!match) return ''
  const script = pkg.scripts[match[1]]
  return typeof script === 'string' ? script : ''
}

/**
 * Re-targets an app start recipe to a free port so QA never collides with a
 * dev server already running from the user's project folder.
 */
export function withIsolatedPort(
  recipe: DemoRecipe | null,
  files: QaFile[],
  port: number
): DemoRecipe | null {
  if (!recipe || !Number.isInteger(port) || port < 1024 || port > 65535) return recipe
  const url = `http://127.0.0.1:${port}`
  if (recipe.kind === 'python') {
    const command = /--port\s+\d+/.test(recipe.command)
      ? recipe.command.replace(/--port\s+\d+/, `--port ${port}`)
      : `${recipe.command} --port ${port}`
    return { ...recipe, command, label: command, port, url }
  }
  if (recipe.kind === 'node') {
    const scriptText = packagesScriptForRecipe(files, recipe)
    let command = recipe.command
    if (NODE_DEV_SERVER.test(scriptText)) {
      command += /^(npm|npx)\s/i.test(command) ? ` -- --port ${port}` : ` --port ${port}`
    }
    return { ...recipe, command, label: command, port, url }
  }
  if (recipe.kind === 'docker') {
    const command = recipe.command.replace(/-p\s+\d+:(\d+)/, `-p ${port}:$1`)
    return { ...recipe, command, label: command, port, url }
  }
  // Compose port mappings live in YAML; keep the original recipe and URL.
  return recipe
}

export function stripAnsiText(text: string): string {
  return String(text ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

export function redactQaText(text: string): string {
  return String(text ?? '')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[redacted-secret]')
    .replace(/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/g, '[redacted-secret]')
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[redacted-secret]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[redacted-secret]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[redacted-secret]')
    .replace(/\bglpat-[A-Za-z0-9_-]{20,}\b/g, '[redacted-secret]')
    .replace(/\bnpm_[A-Za-z0-9]{20,}\b/g, '[redacted-secret]')
    .replace(/\bya29\.[A-Za-z0-9_-]{20,}\b/g, '[redacted-secret]')
    .replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, '[redacted-secret]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, '[redacted-secret]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi, '$1[redacted-secret]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@]+@/gi, '$1[redacted-secret]@')
    .replace(/(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g, '$1[redacted-secret]$2')
}

export function truncateQaOutput(text: string, limit = 12_000): string {
  const clean = stripAnsiText(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (clean.length <= limit) return redactQaText(clean)
  const head = Math.min(4_000, Math.floor(limit / 3))
  const tail = Math.max(0, limit - head - 48)
  const omitted = clean.length - head - tail
  const combined = `${clean.slice(0, head)}\n…[${omitted} characters omitted]…\n${clean.slice(-tail)}`
  return redactQaText(combined)
}

export function evaluateUiAudit(audit: QaUiAuditMetrics | null | undefined): QaAuditIssue[] {
  if (!audit) return []
  const issues: QaAuditIssue[] = []
  if (!audit.lang.trim()) {
    issues.push({ group: 'accessibility', severity: 'warning', message: 'The page does not declare a language.' })
  }
  if (audit.imagesMissingAlt > 0) {
    issues.push({
      group: 'accessibility',
      severity: 'error',
      message: `${audit.imagesMissingAlt} image(s) are missing alt text.`
    })
  }
  if (audit.unlabeledInputs > 0) {
    issues.push({
      group: 'accessibility',
      severity: 'error',
      message: `${audit.unlabeledInputs} form control(s) have no accessible label.`
    })
  }
  if (audit.unnamedButtons > 0) {
    issues.push({
      group: 'accessibility',
      severity: 'error',
      message: `${audit.unnamedButtons} button(s) have no accessible name.`
    })
  }
  if (audit.unnamedLinks > 0) {
    issues.push({
      group: 'accessibility',
      severity: 'error',
      message: `${audit.unnamedLinks} link(s) have no accessible name.`
    })
  }
  if (audit.h1Count === 0) {
    issues.push({ group: 'accessibility', severity: 'warning', message: 'The page has no h1 heading.' })
  } else if (audit.h1Count > 1) {
    issues.push({
      group: 'accessibility',
      severity: 'warning',
      message: `The page has ${audit.h1Count} h1 headings; use one primary heading.`
    })
  }
  if (audit.headingJumps > 0) {
    issues.push({
      group: 'accessibility',
      severity: 'warning',
      message: `${audit.headingJumps} heading level jump(s) skip levels.`
    })
  }
  if (audit.landmarks === 0) {
    issues.push({
      group: 'accessibility',
      severity: 'warning',
      message: 'No landmark regions (main, nav, header or footer) were found.'
    })
  }
  if (audit.focusable === 0) {
    issues.push({
      group: 'accessibility',
      severity: 'warning',
      message: 'No keyboard-focusable controls were found on the page.'
    })
  }
  if (audit.desktopOverflow) {
    issues.push({
      group: 'responsive',
      severity: 'warning',
      message: 'The page overflows horizontally at desktop width.'
    })
  }
  if (audit.mobileOverflow) {
    issues.push({
      group: 'responsive',
      severity: 'error',
      message: 'The page overflows horizontally at 390px mobile width.'
    })
  }
  if (audit.smallTapTargets > 0) {
    issues.push({
      group: 'responsive',
      severity: 'warning',
      message: `${audit.smallTapTargets} interactive target(s) are smaller than 24px.`
    })
  }
  if (audit.tinyTextCount > 0) {
    issues.push({
      group: 'responsive',
      severity: 'warning',
      message: `${audit.tinyTextCount} text element(s) use a font smaller than 12px.`
    })
  }
  return issues
}

function metricsLine(audit: QaUiAuditMetrics): string {
  return [
    `images=${audit.images} missingAlt=${audit.imagesMissingAlt}`,
    `inputs=${audit.unlabeledInputs} unlabeled`,
    `buttons=${audit.unnamedButtons} unnamed`,
    `links=${audit.unnamedLinks} unnamed`,
    `h1=${audit.h1Count} headingJumps=${audit.headingJumps}`,
    `landmarks=${audit.landmarks} focusable=${audit.focusable}`,
    `mobileOverflow=${audit.mobileOverflow}`,
    `smallTapTargets=${audit.smallTapTargets} tinyText=${audit.tinyTextCount}`
  ].join(' · ')
}

export function buildUiQaChecks(report: VerifyReport): QaCheck[] {
  const durationMs =
    report.finishedAt !== null && Number.isFinite(report.startedAt)
      ? Math.max(0, report.finishedAt - report.startedAt)
      : null
  const status = report.status === 'passed' ? 'passed' : report.status === 'skipped' ? 'skipped' : 'failed'
  const uiOutput: string[] = []
  for (const check of report.checks) {
    uiOutput.push(`${check.name}: ${check.status} — ${check.detail}`)
  }
  for (const error of report.consoleErrors) uiOutput.push(`console error: ${error}`)
  for (const request of report.failedRequests) uiOutput.push(`failed request: ${request}`)
  if (report.error) uiOutput.push(`error: ${report.error}`)
  const uiCheck: QaCheck = {
    id: 'ui',
    kind: 'ui',
    title: 'Browser smoke flow',
    command: report.recipe,
    status,
    detail: report.summary,
    output: truncateQaOutput(uiOutput.join('\n'), 8_000),
    durationMs
  }

  const audit = report.audit
  if (!audit) {
    return [
      uiCheck,
      {
        id: 'a11y',
        kind: 'accessibility',
        title: 'Accessibility basics',
        command: null,
        status: 'skipped',
        detail: 'Accessibility audit metrics were not captured.',
        output: '',
        durationMs: null
      },
      {
        id: 'responsive',
        kind: 'responsive',
        title: 'Responsive layout',
        command: null,
        status: 'skipped',
        detail: 'Responsive audit metrics were not captured.',
        output: '',
        durationMs: null
      }
    ]
  }

  const issues = evaluateUiAudit(audit)
  const accessibility = issues.filter((issue) => issue.group === 'accessibility')
  const responsive = issues.filter((issue) => issue.group === 'responsive')
  const describe = (groupIssues: QaAuditIssue[], title: string, id: string, kind: QaCheck['kind']): QaCheck => {
    const errors = groupIssues.filter((issue) => issue.severity === 'error')
    const warnings = groupIssues.filter((issue) => issue.severity === 'warning')
    const detail =
      errors.length > 0
        ? `${errors.length} blocking ${title.toLowerCase()} issue(s)${warnings.length ? ` and ${warnings.length} advisory issue(s)` : ''}.`
        : warnings.length > 0
          ? `No blocking issues; ${warnings.length} advisory issue(s).`
          : `No automated ${title.toLowerCase()} issues found.`
    const output = [
      ...groupIssues.map((issue) => `[${issue.severity}] ${issue.message}`),
      `Metrics: ${metricsLine(audit)}`
    ].join('\n')
    return {
      id,
      kind,
      title,
      command: null,
      status: errors.length > 0 ? 'failed' : 'passed',
      detail,
      output: truncateQaOutput(output, 6_000),
      durationMs: null
    }
  }
  return [
    uiCheck,
    describe(accessibility, 'Accessibility basics', 'a11y', 'accessibility'),
    describe(responsive, 'Responsive layout', 'responsive', 'responsive')
  ]
}

const UI_REQUIREMENT =
  /\b(ui|ux|screen|page|view|layout|theme|mobile|responsive|accessib\w*|wcag|visual|browser|frontend|front-end|button|form|click|navigation|menu|dashboard|landing|display|render\w*)\b/i
const TEST_REQUIREMENT =
  /\b(test\w*|unit|integration|api|endpoint|route|logic|function\w*|calculat\w*|comput\w*|validat\w*|data|database|storage|auth\w*|login|signin|sign-in|security|role|permission|encrypt\w*|token|sanitiz\w*|guard\w*|eval\w*|metric\w*|accuracy|fidelity|crud|create|add|update|delete|edit|save|submit|upload|download|search|query|payment|order|cart|report\w*)\b/i
const STATIC_REQUIREMENT =
  /\b(build|compile|bundle|typecheck|type-check|lint|typescript|type-safe|deploy\w*|install\w*|startup)\b/i

export function mapQaRequirements(
  requirements: DesignRequirement[],
  checks: QaCheck[]
): QaRequirementResult[] {
  const testChecks = checks.filter((check) => check.kind === 'test')
  const staticChecks = checks.filter(
    (check) => check.kind === 'typecheck' || check.kind === 'lint' || check.kind === 'build'
  )
  const uiChecks = checks.filter(
    (check) => check.kind === 'ui' || check.kind === 'accessibility' || check.kind === 'responsive'
  )
  return requirements.map((requirement) => {
    const haystack = `${requirement.sectionTitle} ${requirement.text}`
    const selected: QaCheck[] = []
    const add = (list: QaCheck[]): void => {
      for (const check of list) {
        if (!selected.some((item) => item.id === check.id)) selected.push(check)
      }
    }
    const wantsUi = UI_REQUIREMENT.test(haystack)
    const wantsStatic = STATIC_REQUIREMENT.test(haystack)
    const wantsTests = TEST_REQUIREMENT.test(haystack)
    if (wantsUi) add(uiChecks)
    if (wantsStatic) add(staticChecks)
    if (wantsTests) add(testChecks)

    const failed = selected.some((check) => check.status === 'failed')
    const passed = selected.some((check) => check.status === 'passed')
    const status: QaRequirementResult['status'] = failed
      ? 'failed'
      : !selected.length
        ? 'not-tested'
        : selected.every((check) => check.status === 'passed')
          ? 'passed'
          : passed
            ? 'partial'
            : 'not-tested'
    return {
      requirementId: requirement.id,
      kind: requirement.kind,
      text: requirement.text,
      section: requirement.section,
      status,
      checks: selected.map((check) => check.id),
      evidence: selected.map((check) => `${check.title}: ${check.status} — ${clipText(check.detail, 180)}`)
    }
  })
}

function clipText(text: string, cap: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length <= cap ? clean : `${clean.slice(0, cap - 1).trimEnd()}…`
}

export function deriveQaStatus(
  checks: QaCheck[],
  options: { error?: string | null; cancelled?: boolean } = {}
): QaStatus {
  if (options.cancelled) return 'cancelled'
  if (options.error) return 'error'
  if (!checks.length) return 'error'
  if (checks.some((check) => check.status === 'failed')) return 'failed'
  if (checks.every((check) => check.status === 'skipped' || check.status === 'pending')) return 'error'
  return 'passed'
}

export function summarizeQaRun(
  run: Pick<QaRun, 'status' | 'checks' | 'requirements' | 'error'>
): string {
  const total = run.checks.length
  const passed = run.checks.filter((check) => check.status === 'passed').length
  const failed = run.checks.filter((check) => check.status === 'failed').length
  const skipped = run.checks.filter((check) => check.status === 'skipped').length
  const finished = run.checks.filter(
    (check) => check.status === 'passed' || check.status === 'failed' || check.status === 'skipped'
  ).length
  if (run.status === 'queued') return 'Queued…'
  if (run.status === 'running') {
    return total
      ? `Running QA checks: ${finished} of ${total} finished, ${failed} failing.`
      : 'Preparing the isolated QA workspace…'
  }
  if (run.status === 'cancelled') {
    return `QA run cancelled (${passed}/${total} checks passed${failed ? `, ${failed} failed` : ''}).`
  }
  if (run.status === 'error') {
    return run.error ? `QA could not complete: ${clipText(run.error, 240)}` : 'QA could not complete.'
  }
  const parts: string[] = []
  if (total) {
    parts.push(`${passed}/${total} checks passed`)
    if (failed) parts.push(`${failed} failed`)
    if (skipped) parts.push(`${skipped} skipped`)
  } else {
    parts.push('no checks ran')
  }
  const testedRequirements = run.requirements.filter((item) => item.status !== 'not-tested')
  if (testedRequirements.length) {
    const reqPassed = run.requirements.filter((item) => item.status === 'passed').length
    const reqFailed = run.requirements.filter((item) => item.status === 'failed').length
    parts.push(
      `${reqPassed}/${run.requirements.length} linked requirements passed${reqFailed ? `, ${reqFailed} failing` : ''}`
    )
  }
  return `${run.status === 'passed' ? 'QA passed' : 'QA found failures'} — ${parts.join(' · ')}`
}

function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—'
  if (ms < 1_000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1_000)}s`
}

function formatTimestamp(at: number | null): string {
  if (!at || !Number.isFinite(at)) return '—'
  return new Date(at).toISOString()
}

function screenshotLabel(name: string): string {
  if (name.startsWith('01-')) return 'Initial load'
  if (name.startsWith('02-')) return 'After smoke interaction'
  if (name.startsWith('03-')) return 'Mobile 390px layout'
  return name.replace(/\.png$/i, '').replace(/[-_]+/g, ' ')
}

export function screenshotCaption(name: string): string {
  return screenshotLabel(name)
}

function markdownCell(text: string): string {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function statusBadge(status: string): string {
  return `**${status.toUpperCase()}**`
}

export function renderQaReportMarkdown(run: QaRun, generatedAt = Date.now()): string {
  const lines: string[] = []
  lines.push(`# QA evidence report — ${clipText(run.title, 120)}`)
  lines.push('')
  lines.push(`- Status: ${statusBadge(run.status)}`)
  lines.push(`- QA run: \`${run.id}\``)
  lines.push(`- Project: \`${run.root}\``)
  lines.push(`- Isolation: ${run.isolation === 'git-worktree' ? 'isolated Git worktree' : run.isolation === 'copy' ? 'isolated project snapshot copy' : '—'}`)
  lines.push(`- Generated: ${new Date(generatedAt).toISOString()}`)
  lines.push(`- Started: ${formatTimestamp(run.startedAt)}`)
  lines.push(`- Finished: ${formatTimestamp(run.finishedAt)}`)
  if (run.fixRunId) lines.push(`- Fix handoff run: \`${run.fixRunId}\``)
  lines.push('')
  lines.push(run.summary)
  if (run.error) lines.push('', `Error: ${redactQaText(run.error)}`)

  if (run.profile) {
    lines.push('', '## Project profile', '')
    lines.push(`- Stacks: ${run.profile.stacks.length ? run.profile.stacks.join(', ') : 'not detected'}`)
    if (run.profile.packageManager) lines.push(`- Package manager: ${run.profile.packageManager}`)
    if (run.profile.appRecipe) {
      lines.push(`- Web start command: \`${run.profile.appRecipe.command}\``)
    } else if (run.profile.uiCapable) {
      lines.push('- Web start: built-in static preview server (index.html)')
    } else {
      lines.push('- Web start: not detected')
    }
    for (const note of run.profile.notes) lines.push(`- Note: ${note}`)
  }

  lines.push('', '## Checks', '')
  if (!run.checks.length) lines.push('No checks were recorded.')
  for (const check of run.checks) {
    lines.push(`### ${statusBadge(check.status)} ${check.title}`, '')
    lines.push(`- Kind: ${check.kind}`)
    if (check.command) lines.push(`- Command: \`${check.command}\``)
    lines.push(`- Duration: ${formatDuration(check.durationMs)}`)
    lines.push(`- Detail: ${redactQaText(check.detail)}`)
    if (check.output.trim()) {
      lines.push('', '```text', redactQaText(check.output), '```')
    }
    lines.push('')
  }

  if (run.requirements.length) {
    lines.push('## Requirement mapping', '')
    lines.push('Requirement links are keyword-based QA guidance, not formal certification.')
    lines.push('')
    lines.push('| Requirement | Status | Requirement text | Evidence |')
    lines.push('| --- | --- | --- | --- |')
    for (const item of run.requirements) {
      const evidence = item.evidence.length ? item.evidence.join('; ') : 'No matching check'
      lines.push(
        `| ${markdownCell(`${item.section ? `${item.section} ` : ''}${item.requirementId}`)} | ${item.status} | ${markdownCell(item.text)} | ${markdownCell(evidence)} |`
      )
    }
    lines.push('')
  }

  if (run.audit) {
    lines.push('## UI & UX audit', '')
    lines.push('| Metric | Value |')
    lines.push('| --- | --- |')
    lines.push(`| Document language | ${markdownCell(run.audit.lang || 'not declared')} |`)
    lines.push(`| Images missing alt text | ${run.audit.imagesMissingAlt} of ${run.audit.images} |`)
    lines.push(`| Form controls without labels | ${run.audit.unlabeledInputs} |`)
    lines.push(`| Unnamed buttons | ${run.audit.unnamedButtons} |`)
    lines.push(`| Unnamed links | ${run.audit.unnamedLinks} |`)
    lines.push(`| h1 headings | ${run.audit.h1Count} |`)
    lines.push(`| Heading level jumps | ${run.audit.headingJumps} |`)
    lines.push(`| Landmark regions | ${run.audit.landmarks} |`)
    lines.push(`| Keyboard-focusable controls | ${run.audit.focusable} |`)
    lines.push(`| Horizontal overflow at desktop width | ${run.audit.desktopOverflow ? 'yes' : 'no'} |`)
    lines.push(`| Horizontal overflow at 390px | ${run.audit.mobileOverflow ? 'yes' : 'no'} |`)
    lines.push(`| Tap targets under 24px | ${run.audit.smallTapTargets} |`)
    lines.push(`| Text elements under 12px | ${run.audit.tinyTextCount} |`)
    lines.push('')
    const issues = evaluateUiAudit(run.audit)
    if (issues.length) {
      lines.push('### Audit findings', '')
      for (const issue of issues) lines.push(`- ${issue.severity.toUpperCase()} (${issue.group}): ${issue.message}`)
      lines.push('')
    }
  }

  if (run.screenshots.length) {
    lines.push('## Screenshots', '')
    for (const name of run.screenshots) {
      lines.push(`### ${screenshotLabel(name)}`, '')
      lines.push(`![${screenshotLabel(name)}](./${name})`, '')
    }
  }

  lines.push('## Scope and limits', '')
  lines.push('- Executed in an isolated snapshot without modifying the main project files.')
  lines.push('- Reports project test/build/lint scripts plus automated browser, accessibility heuristics and responsive checks.')
  lines.push('- Does not prove security, load performance, or every user journey; no production systems were intentionally tested.')
  lines.push('')
  return lines.join('\n')
}

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function renderQaReportHtml(
  run: QaRun,
  images: Record<string, string> = {},
  generatedAt = Date.now()
): string {
  const checksHtml = run.checks.length
    ? run.checks
        .map((check) => {
          const output = check.output.trim()
            ? `<details${check.status === 'failed' ? ' open' : ''}><summary>Output</summary><pre>${escapeHtml(redactQaText(check.output))}</pre></details>`
            : ''
          return `<section class="card ${escapeHtml(check.status)}">
  <div class="row"><h3>${escapeHtml(check.title)}</h3><span class="badge ${escapeHtml(check.status)}">${escapeHtml(check.status)}</span></div>
  <div class="meta">${escapeHtml(check.kind)}${check.command ? ` · <code>${escapeHtml(check.command)}</code>` : ''} · ${escapeHtml(formatDuration(check.durationMs))}</div>
  <p>${escapeHtml(redactQaText(check.detail))}</p>
  ${output}
</section>`
        })
        .join('\n')
    : '<p class="muted">No checks were recorded.</p>'

  const requirementsHtml = run.requirements.length
    ? `<h2>Requirement mapping</h2>
<p class="muted">Requirement links are keyword-based QA guidance, not formal certification.</p>
<table><thead><tr><th>Requirement</th><th>Status</th><th>Text</th><th>Evidence</th></tr></thead><tbody>
${run.requirements
  .map(
    (item) =>
      `<tr><td>${escapeHtml(`${item.section ? `${item.section} ` : ''}${item.requirementId}`)}</td><td><span class="badge ${escapeHtml(item.status)}">${escapeHtml(item.status)}</span></td><td>${escapeHtml(item.text)}</td><td>${escapeHtml(item.evidence.join('; ') || 'No matching check')}</td></tr>`
  )
  .join('\n')}
</tbody></table>`
    : ''

  const audit = run.audit
  const auditHtml = audit
    ? `<h2>UI &amp; UX audit</h2>
<div class="metrics">
  <div><strong>${audit.imagesMissingAlt}</strong><span>images missing alt</span></div>
  <div><strong>${audit.unlabeledInputs}</strong><span>unlabeled inputs</span></div>
  <div><strong>${audit.unnamedButtons + audit.unnamedLinks}</strong><span>unnamed controls</span></div>
  <div><strong>${audit.h1Count}</strong><span>h1 headings</span></div>
  <div><strong>${audit.mobileOverflow ? 'Yes' : 'No'}</strong><span>390px overflow</span></div>
  <div><strong>${audit.smallTapTargets}</strong><span>small tap targets</span></div>
  <div><strong>${audit.tinyTextCount}</strong><span>tiny text elements</span></div>
  <div><strong>${audit.focusable}</strong><span>focusable controls</span></div>
</div>
<ul>${evaluateUiAudit(audit)
      .map((issue) => `<li><strong>${escapeHtml(issue.severity)}</strong> (${escapeHtml(issue.group)}): ${escapeHtml(issue.message)}</li>`)
      .join('')}</ul>`
    : ''

  const screenshotsHtml = run.screenshots.length
    ? `<h2>Screenshots</h2><div class="shots">${run.screenshots
        .map((name) => {
          const src = images[name]
          return `<figure>${src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(screenshotLabel(name))}">` : `<div class="missing">${escapeHtml(name)}</div>`}<figcaption>${escapeHtml(screenshotLabel(name))} · <code>${escapeHtml(name)}</code></figcaption></figure>`
        })
        .join('')}</div>`
    : ''

  const profile = run.profile
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>QA evidence report — ${escapeHtml(run.title)}</title>
<style>
  :root { color-scheme: light; font-family: Segoe UI, system-ui, sans-serif; }
  body { margin: 0; background: #f4f6fa; color: #172033; }
  main { max-width: 1040px; margin: 0 auto; padding: 28px 22px 60px; }
  header { padding: 20px 24px; border-radius: 14px; background: #101827; color: #edf2ff; }
  h1 { margin: 0 0 8px; font-size: 22px; }
  h2 { margin: 28px 0 10px; font-size: 17px; }
  h3 { margin: 0; font-size: 15px; }
  code { font-family: Consolas, monospace; font-size: 12px; }
  .summary { font-size: 14px; margin: 12px 0 0; color: #cbd5e1; }
  .meta { color: #5d6878; font-size: 12px; margin: 6px 0; }
  .muted { color: #667085; }
  .card { background: #fff; border: 1px solid #dce2ec; border-left: 4px solid #94a3b8; border-radius: 10px; padding: 12px 14px; margin: 10px 0; }
  .card.passed { border-left-color: #239b62; }
  .card.failed { border-left-color: #d14343; }
  .card.skipped { border-left-color: #c48a17; }
  .row { display: flex; justify-content: space-between; gap: 10px; align-items: center; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; text-transform: uppercase; background: #e2e8f0; }
  .badge.passed { background: #dff5e9; color: #176a43; }
  .badge.failed { background: #fde5e5; color: #a32121; }
  .badge.skipped { background: #fbf0d9; color: #875b0d; }
  pre { overflow: auto; max-height: 340px; padding: 10px; border-radius: 8px; background: #0f172a; color: #e2e8f0; font-size: 12px; white-space: pre-wrap; word-break: break-word; }
  table { width: 100%; border-collapse: collapse; background: #fff; font-size: 13px; }
  th, td { text-align: left; vertical-align: top; padding: 8px 10px; border: 1px solid #dce2ec; }
  th { background: #eef2f8; }
  .metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .metrics div { background: #fff; border: 1px solid #dce2ec; border-radius: 10px; padding: 10px 12px; }
  .metrics strong { display: block; font-size: 20px; }
  .metrics span { color: #667085; font-size: 12px; }
  .shots { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
  figure { margin: 0; background: #fff; border: 1px solid #dce2ec; border-radius: 10px; padding: 8px; }
  figure img { display: block; width: 100%; height: auto; border-radius: 6px; border: 1px solid #e2e8f0; }
  figcaption { margin-top: 6px; font-size: 12px; color: #667085; }
  .missing { padding: 30px; text-align: center; background: #eef2f8; border-radius: 6px; color: #667085; }
</style>
</head>
<body>
<main>
<header>
  <h1>QA evidence report — ${escapeHtml(run.title)}</h1>
  <div>Status: <strong>${escapeHtml(run.status.toUpperCase())}</strong> · QA run <code>${escapeHtml(run.id)}</code> · generated ${escapeHtml(new Date(generatedAt).toISOString())}</div>
  <div class="summary">${escapeHtml(run.summary)}</div>
  ${run.error ? `<div class="summary">Error: ${escapeHtml(redactQaText(run.error))}</div>` : ''}
</header>
${profile ? `<p class="meta">Project: <code>${escapeHtml(run.root)}</code> · Isolation: ${escapeHtml(run.isolation ?? '—')} · Stacks: ${escapeHtml(profile.stacks.join(', ') || 'not detected')}${profile.appRecipe ? ` · Start: <code>${escapeHtml(profile.appRecipe.command)}</code>` : ''}</p>` : ''}
<h2>Checks</h2>
${checksHtml}
${requirementsHtml}
${auditHtml}
${screenshotsHtml}
<h2>Scope and limits</h2>
<ul>
  <li>Executed in an isolated snapshot without modifying the main project files.</li>
  <li>Reports project test/build/lint scripts plus automated browser, accessibility heuristics and responsive checks.</li>
  <li>Does not prove security, load performance, or every user journey; no production systems were intentionally tested.</li>
</ul>
</main>
</body>
</html>`
}

export function buildQaFixTask(run: QaRun, maxLength = 14_000): string {
  const lines: string[] = []
  lines.push(`QA run ${run.id} found failures in "${run.title}" (${run.root}).`)
  lines.push(
    'Fix the root causes in this isolated worktree. Do not weaken, skip or delete tests to make checks pass. Add or update regression tests for each defect, rerun the failing checks, and finish with a concise summary of changed files and commands run.'
  )
  lines.push('')
  lines.push(`QA summary: ${run.summary}`)
  if (run.isolation === 'copy') {
    lines.push(
      'Note: QA ran on an isolated snapshot of the current project folder, which may include uncommitted or untracked files. This fix run branches from Git HEAD, so carry over any uncommitted files the fix depends on.'
    )
  }
  const failedChecks = run.checks.filter((check) => check.status === 'failed')
  if (failedChecks.length) {
    lines.push('', '## Failing checks')
    for (const check of failedChecks) {
      lines.push('')
      lines.push(`### ${check.title} (${check.kind})`)
      if (check.command) lines.push(`Command: ${check.command}`)
      lines.push(`Detail: ${clipText(redactQaText(check.detail), 500)}`)
      if (check.output.trim()) {
        lines.push('Output:', '```text', truncateQaOutput(check.output, 2_400), '```')
      }
    }
  } else if (run.error) {
    lines.push('', '## QA error', redactQaText(run.error))
  }
  const failedRequirements = run.requirements.filter(
    (item) => item.status === 'failed' || item.status === 'partial'
  )
  if (failedRequirements.length) {
    lines.push('', '## Requirements needing attention')
    for (const item of failedRequirements) {
      lines.push(
        `- ${item.section ? `${item.section} ` : ''}${item.requirementId} (${item.status}): ${clipText(item.text, 320)}`
      )
      for (const evidence of item.evidence) lines.push(`  - ${clipText(evidence, 240)}`)
    }
  }
  const issues = evaluateUiAudit(run.audit).filter((issue) => issue.severity === 'error')
  if (issues.length) {
    lines.push('', '## Blocking UI audit findings')
    for (const issue of issues) lines.push(`- (${issue.group}) ${issue.message}`)
  }
  lines.push('', '## Evidence')
  if (run.reportPath) lines.push(`- Report: ${run.reportPath}`)
  if (run.reportHtmlPath) lines.push(`- HTML report: ${run.reportHtmlPath}`)
  if (run.screenshots.length) lines.push(`- Screenshots: ${run.screenshots.join(', ')}`)
  if (run.profile) {
    const commands = run.profile.commands.map((command) => command.command)
    if (commands.length) lines.push(`- QA commands to rerun: ${commands.join(' ; ')}`)
    if (run.profile.appRecipe) lines.push(`- App start recipe: ${run.profile.appRecipe.command}`)
  }
  lines.push(
    '',
    'After fixing, verify with the failing commands above (or the browser verification), keep already-passing checks green, and do not edit the saved QA evidence report.'
  )
  return clipText(lines.join('\n'), maxLength)
}
