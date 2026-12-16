import type { GateCheck, StepGateInfo } from '../shared/types'

export interface GateCommandSpec {
  name: string
  command: string
  timeoutMs: number
}

export interface GateProjectInput {
  topLevel: string[]
  packageJson?: string
  pyproject?: string
}

const SCRIPT_TIMEOUTS: Record<string, number> = {
  typecheck: 180_000,
  lint: 120_000,
  test: 300_000,
  build: 300_000,
  ruff: 120_000,
  mypy: 180_000,
  pytest: 300_000
}

function packageManager(topLevel: string[]): 'npm' | 'pnpm' | 'yarn' {
  if (topLevel.includes('pnpm-lock.yaml')) return 'pnpm'
  if (topLevel.includes('yarn.lock')) return 'yarn'
  return 'npm'
}

function nodeCommands(input: GateProjectInput): GateCommandSpec[] {
  if (typeof input.packageJson !== 'string') return []
  let scripts: Record<string, string> = {}
  try {
    const parsed = JSON.parse(input.packageJson) as { scripts?: Record<string, unknown> }
    if (parsed.scripts && typeof parsed.scripts === 'object') {
      for (const [key, value] of Object.entries(parsed.scripts)) {
        if (typeof value === 'string') scripts[key] = value
      }
    }
  } catch {
    return []
  }
  const pm = packageManager(input.topLevel)
  const commands: GateCommandSpec[] = []
  for (const name of ['typecheck', 'test', 'build'] as const) {
    const script = scripts[name]
    if (!script) continue
    if (name === 'test' && /no test specified/i.test(script)) continue
    commands.push({
      name,
      command: `${pm} run ${name}`,
      timeoutMs: SCRIPT_TIMEOUTS[name] ?? 180_000
    })
  }
  return commands
}

function pythonCommands(input: GateProjectInput): GateCommandSpec[] {
  const top = input.topLevel
  const hasPython = top.some(
    (name) =>
      name === 'pyproject.toml' ||
      name === 'Pipfile' ||
      /^requirements.*\.txt$/i.test(name) ||
      name === 'setup.cfg' ||
      name === 'setup.py'
  )
  if (!hasPython) return []
  const pyproject = input.pyproject ?? ''
  const commands: GateCommandSpec[] = []
  const hasRuff =
    top.includes('ruff.toml') ||
    top.includes('.ruff.toml') ||
    /\[tool\.ruff/i.test(pyproject)
  if (hasRuff) {
    commands.push({ name: 'ruff', command: 'python -m ruff check .', timeoutMs: SCRIPT_TIMEOUTS.ruff })
  }
  const hasMypy =
    top.includes('mypy.ini') ||
    top.includes('.mypy.ini') ||
    /\[tool\.mypy/i.test(pyproject)
  if (hasMypy) {
    commands.push({ name: 'mypy', command: 'python -m mypy .', timeoutMs: SCRIPT_TIMEOUTS.mypy })
  }
  const hasTests =
    top.includes('tests/') ||
    top.includes('test/') ||
    top.some((name) => /^(test_.+|.+_test)\.py$/i.test(name))
  if (hasTests) {
    commands.push({
      name: 'pytest',
      command: 'python -m pytest -q',
      timeoutMs: SCRIPT_TIMEOUTS.pytest
    })
  }
  return commands
}

export function detectGateCommands(input: GateProjectInput): GateCommandSpec[] {
  const node = nodeCommands(input)
  if (node.length) return node
  return pythonCommands(input)
}

export function initialGate(): StepGateInfo {
  return { status: 'pending', checks: [], attempts: 0, error: null }
}

export function legacyGate(): StepGateInfo {
  return {
    status: 'passed',
    checks: [
      {
        name: 'gate',
        status: 'skipped',
        detail: 'Plan was created before step gates were added.'
      }
    ],
    attempts: 0,
    error: null
  }
}

export function normalizeGate(gate: StepGateInfo | undefined): StepGateInfo {
  if (!gate || typeof gate !== 'object') return legacyGate()
  return {
    status: gate.status ?? 'pending',
    checks: Array.isArray(gate.checks) ? gate.checks : [],
    attempts: Number.isFinite(gate.attempts) ? gate.attempts : 0,
    error: typeof gate.error === 'string' ? gate.error : null
  }
}

export function gateFailureSummary(gate: Pick<StepGateInfo, 'checks' | 'error'>): string {
  if (gate.error) return gate.error
  const failed = gate.checks.filter((check) => check.status === 'failed')
  if (!failed.length) return 'No detailed failure output was captured.'
  return failed
    .map((check) => `${check.name}: ${check.detail}`)
    .join(' | ')
    .slice(0, 600)
}

function clip(text: string, cap: number): string {
  const clean = text.trim()
  if (clean.length <= cap) return clean
  return `${clean.slice(0, cap - 1).trimEnd()}…`
}

export function formatGateFeedback(input: {
  label: string
  title: string
  checks: GateCheck[]
}): string {
  const lines: string[] = []
  lines.push(
    `The automated gate for step ${input.label} (${input.title}) failed. Fix the failures below in your worktree, keep what already passes working, and finish with a short summary of the changes.`
  )
  lines.push('')
  const failed = input.checks.filter((check) => check.status === 'failed')
  if (failed.length) {
    lines.push('Failed gate checks:')
    for (const check of failed) {
      const command = check.command ? ` (${check.command})` : ''
      lines.push(`- ${check.name}${command}: ${clip(check.detail, 1200)}`)
    }
  }
  const skipped = input.checks.filter((check) => check.status === 'skipped')
  if (skipped.length) {
    lines.push('', `Skipped checks: ${skipped.map((check) => check.name).join(', ')}`)
  }
  return clip(lines.join('\n'), 3_800)
}
