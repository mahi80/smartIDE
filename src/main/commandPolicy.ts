const SHELL_META = /[;&|`$<>()\n\r{}]/
const PYTHON_TOOLS = new Set(['pytest', 'ruff', 'pylint', 'mypy'])
const MANAGERS = new Set(['npm', 'pnpm', 'yarn'])
const MANIFEST_ACTIONS = new Set(['install', 'ci', 'i', 'add'])
const SCRIPTS = new Set([
  'test',
  'build',
  'lint',
  'typecheck',
  'type-check',
  'format',
  'fmt',
  'check',
  'prepare'
])
const GIT_READONLY = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'ls-files',
  'blame',
  'describe',
  'shortlog'
])
const UNSAFE_INSTALL_FLAGS = new Set([
  '-g',
  '--global',
  '--location=global',
  '--prefix',
  '--target',
  '-t',
  '--root'
])

export const AUTO_APPROVE_COVERS =
  'scaffold and dependency installs (npm/pnpm/yarn install/ci/add, pip and python -m pip install, python -m venv, uv/poetry/pipenv installs, mkdir/touch/chmod), read-only git, pytest/ruff/pylint/mypy, npm/pnpm/yarn test/build/lint/typecheck/format and docker build'

function tokenize(text: string): string[] | null {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let has = false
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      has = true
      continue
    }
    if (/\s/.test(ch)) {
      if (current || has) {
        tokens.push(current)
        current = ''
        has = false
      }
      continue
    }
    current += ch
  }
  if (quote) return null
  if (current || has) tokens.push(current)
  return tokens
}

function isVenvPath(path: string): boolean {
  return /(^|\/)(\.venv|venv|env)\//.test(path)
}

function baseName(token: string): string {
  const normalized = token.replace(/\\/g, '/').toLowerCase()
  const name = normalized.split('/').pop() ?? ''
  return name.replace(/\.(exe|cmd|bat)$/, '')
}

function pythonTool(rest: string[]): boolean {
  return rest[0] === '-m' && PYTHON_TOOLS.has((rest[1] ?? '').toLowerCase())
}

function unsafeInstallFlag(token: string): boolean {
  const lower = token.toLowerCase()
  return (
    UNSAFE_INSTALL_FLAGS.has(lower) ||
    lower.startsWith('--prefix=') ||
    lower.startsWith('--target=') ||
    lower.startsWith('--root=') ||
    lower.startsWith('--location=')
  )
}

function pipInstallAllowed(args: string[]): boolean {
  if ((args[0] ?? '').toLowerCase() !== 'install') return false
  return !args.some(unsafeInstallFlag)
}

function isUnsafeTarget(token: string): boolean {
  const normalized = token.replace(/\\/g, '/')
  if (!normalized) return false
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) return true
  return normalized.split('/').includes('..')
}

function onlyRelativeTargets(tokens: string[]): boolean {
  return tokens.every((token) => token.startsWith('-') || !isUnsafeTarget(token))
}

function venvAllowed(args: string[]): boolean {
  const allowedFlags = new Set([
    '--without-pip',
    '--system-site-packages',
    '--upgrade-deps',
    '--copies',
    '--symlinks'
  ])
  const targets: string[] = []
  for (const arg of args) {
    if (arg.startsWith('-')) {
      if (!allowedFlags.has(arg.toLowerCase())) return false
      continue
    }
    targets.push(arg)
  }
  if (!targets.length) return false
  return onlyRelativeTargets(targets)
}

function managerAllowed(manager: string, rest: string[]): boolean {
  const first = (rest[0] ?? '').toLowerCase()
  if (!first) return manager === 'yarn'
  if (first === 'test') return !rest.some(unsafeInstallFlag)
  if (first === 'run') {
    return SCRIPTS.has((rest[1] ?? '').toLowerCase()) && !rest.some(unsafeInstallFlag)
  }
  if (MANIFEST_ACTIONS.has(first)) return !rest.some(unsafeInstallFlag)
  if (manager !== 'npm') return SCRIPTS.has(first) && !rest.some(unsafeInstallFlag)
  return false
}

function fileCommandAllowed(base: string, rest: string[]): boolean {
  if (base === 'mkdir') {
    const flags = rest.filter((token) => token.startsWith('-'))
    const targets = rest.filter((token) => !token.startsWith('-'))
    if (!targets.length) return false
    if (flags.some((flag) => !['-p', '--parents', '-v', '--verbose'].includes(flag))) return false
    return onlyRelativeTargets(targets)
  }
  if (base === 'touch') {
    const targets = rest.filter((token) => !token.startsWith('-'))
    if (!targets.length) return false
    if (targets.length !== rest.length) return false
    return onlyRelativeTargets(targets)
  }
  if (base === 'chmod') {
    const [mode, ...targets] = rest
    if (!mode || !targets.length) return false
    if (!/^(\+[rwxX]+|[0-7]{3,4})$/.test(mode)) return false
    return onlyRelativeTargets(targets)
  }
  return false
}

// Allow-list for plan-run auto-approve: scaffold and dependency setup, local test,
// lint, typecheck, build, and read-only git. Shell chaining, destructive and network
// commands outside this list keep the normal approval prompt.
export function isCommandAutoApproved(command: string): boolean {
  const text = String(command ?? '').trim()
  if (!text || text.length > 2_000) return false
  if (SHELL_META.test(text)) return false
  const tokens = tokenize(text)
  if (!tokens || tokens.length === 0) return false
  const [rawCommand, ...rest] = tokens
  const base = baseName(rawCommand)
  const full = rawCommand.replace(/\\/g, '/').toLowerCase()
  if (PYTHON_TOOLS.has(base)) return true
  if (base === 'python' || base === 'python3' || /^python3\.\d+$/.test(base)) {
    if (pythonTool(rest)) return true
    if (rest[0] === '-m' && rest[1]?.toLowerCase() === 'pip') {
      return pipInstallAllowed(rest.slice(2))
    }
    if (rest[0] === '-m' && rest[1]?.toLowerCase() === 'venv') {
      return venvAllowed(rest.slice(2))
    }
    return (
      isVenvPath(full) &&
      rest[0] === '-m' &&
      rest[1]?.toLowerCase() === 'pip' &&
      rest[2]?.toLowerCase() === 'install'
    )
  }
  if (MANAGERS.has(base)) return managerAllowed(base, rest)
  if (base === 'pip' || base === 'pip3' || /^pip3\.\d+$/.test(base)) {
    return pipInstallAllowed(rest)
  }
  if (base === 'uv') {
    const first = (rest[0] ?? '').toLowerCase()
    if (first === 'venv') return venvAllowed(rest.slice(1))
    if (first === 'pip' && (rest[1] ?? '').toLowerCase() === 'install') {
      return pipInstallAllowed(rest.slice(1))
    }
    return first === 'sync' || first === 'lock'
  }
  if (base === 'poetry' || base === 'pipenv') {
    const first = (rest[0] ?? '').toLowerCase()
    if (base === 'poetry') return ['install', 'lock', 'add'].includes(first) && !rest.some(unsafeInstallFlag)
    return ['install', 'sync', 'lock'].includes(first) && !rest.some(unsafeInstallFlag)
  }
  if (base === 'git') {
    const sub = (rest[0] ?? '').toLowerCase()
    if (!GIT_READONLY.has(sub)) return false
    return !rest.some((token) => token.toLowerCase().startsWith('--output'))
  }
  if (fileCommandAllowed(base, rest)) return true
  if (base === 'docker') return rest[0]?.toLowerCase() === 'build'
  return false
}
