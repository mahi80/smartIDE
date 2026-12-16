const PYTHON_TOOLS = new Set([
  'pytest',
  'py.test',
  'ruff',
  'pylint',
  'mypy',
  'flake8',
  'black',
  'isort',
  'bandit',
  'pyright',
  'basedpyright',
  'coverage',
  'tox',
  'nox'
])
const PYTHON_MODULES = new Set([...PYTHON_TOOLS, 'unittest', 'compileall', 'build'])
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
const SCRIPT_NAME = /^(test|lint|typecheck|type-check|format|fmt|build|check|compile|verify)(:[a-z0-9_-]+)*$/
const BLOCKED_SCRIPT_PARTS = new Set(['watch', 'dev', 'serve', 'start', 'deploy', 'publish', 'release'])
const JS_TOOLS = new Set([
  'eslint',
  'prettier',
  'tsc',
  'vitest',
  'jest',
  'mocha',
  'ava',
  'tap',
  'stylelint',
  'oxlint',
  'biome',
  'vue-tsc',
  'svelte-check',
  'ts-standard',
  'playwright',
  'cypress',
  'vite',
  'next',
  'webpack'
])
const GIT_READONLY = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'blame',
  'describe',
  'shortlog',
  'merge-base',
  'cat-file',
  'check-ignore',
  'name-rev',
  'for-each-ref'
])
const GIT_BRANCH_LIST_FLAGS = new Set([
  '-a',
  '--all',
  '-r',
  '--remotes',
  '-v',
  '-vv',
  '--verbose',
  '--show-current',
  '--list',
  '--no-color'
])
const OUTPUT_FILTERS = new Set(['head', 'tail', 'wc', 'sort', 'uniq', 'grep'])
const GREP_FLAGS = new Set(['-i', '-v', '-E', '-F', '-n', '-c', '-q', '--color=never'])
const UNSAFE_INSTALL_FLAGS = new Set([
  '-g',
  '--global',
  '--location=global',
  '--prefix',
  '--target',
  '-t',
  '--root'
])
const UNSAFE_ENV = new Set([
  'PATH',
  'PATHEXT',
  'COMSPEC',
  'SHELL',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'NODE_OPTIONS',
  'PYTHONHOME',
  'PYTHONSTARTUP',
  'PYTHONEXECUTABLE',
  'VIRTUAL_ENV'
])

export const AUTO_APPROVE_COVERS =
  'scaffold and dependency installs (npm/pnpm/yarn install/ci/add, pip and python -m pip install, python -m venv, uv/poetry/pipenv/pdm installs), mkdir/touch/chmod, read-only git, test/lint/format/typecheck/build tools (pytest, ruff, pylint, mypy, flake8, black, eslint, prettier, tsc, vitest, jest, also via python -m, uv/poetry/pipenv/pdm run or npx), npm/pnpm/yarn test/lint/build/typecheck/format scripts (including test:* and lint:* variants), safe cd && chains, output pipes and docker build'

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

interface CommandPart {
  op: '&&' | '|' | null
  text: string
}

/**
 * Splits a command on shell operators outside quotes. Only && and single-pipe
 * pipelines are accepted; semicolons, newlines, substitutions, grouping,
 * background jobs and output redirection (apart from a harmless 2>&1) are rejected.
 */
function splitCommandLine(text: string): CommandPart[] | null {
  const parts: CommandPart[] = []
  let current = ''
  let pending: CommandPart['op'] = null
  let quote: '"' | "'" | null = null

  const push = (): boolean => {
    const trimmed = current.trim()
    if (!trimmed) return false
    parts.push({ op: pending, text: trimmed })
    pending = null
    current = ''
    return true
  }

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = null
      else if (ch === '$' || ch === '`') return null
      current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '$' || ch === '`' || ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      return null
    }
    if (ch === '>') {
      // Allow the common stderr merge only as a standalone 2>&1 token.
      const before = current.length >= 1 ? current[current.length - 1] : ''
      const boundary = current.length === 1 || /\s/.test(current[current.length - 2] ?? '')
      const after = text[i + 3] ?? ''
      if (
        before === '2' &&
        boundary &&
        text[i + 1] === '&' &&
        text[i + 2] === '1' &&
        (after === '' || /\s/.test(after) || after === '|' || after === ';' || after === '&')
      ) {
        current = current.slice(0, -1)
        i += 2
        continue
      }
      return null
    }
    if (ch === '<') return null
    if (ch === '&') {
      if (text[i + 1] === '&') {
        if (!push()) return null
        pending = '&&'
        i += 1
        continue
      }
      return null
    }
    if (ch === '|') {
      if (text[i + 1] === '|') return null
      if (!push()) return null
      pending = '|'
      continue
    }
    if (ch === ';' || ch === '\n' || ch === '\r') return null
    current += ch
  }
  if (quote) return null
  if (!push()) return null
  return parts
}

function baseName(token: string): string {
  const normalized = token.replace(/\\/g, '/').toLowerCase()
  const name = normalized.split('/').pop() ?? ''
  return name.replace(/\.(exe|cmd|bat)$/, '')
}

function pythonTool(rest: string[]): boolean {
  return rest[0] === '-m' && PYTHON_MODULES.has((rest[1] ?? '').toLowerCase())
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

function pipAllowed(args: string[]): boolean {
  const first = (args[0] ?? '').toLowerCase()
  if (first === 'install') return !args.some(unsafeInstallFlag)
  return ['check', 'list', 'freeze', 'show'].includes(first)
}

function isUnsafeTarget(token: string): boolean {
  const normalized = token.replace(/\\/g, '/')
  if (!normalized) return false
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return true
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

function scriptAllowed(name: string): boolean {
  const lower = name.toLowerCase()
  if (SCRIPTS.has(lower)) return true
  if (!SCRIPT_NAME.test(lower)) return false
  return !lower.split(':').some((part) => BLOCKED_SCRIPT_PARTS.has(part))
}

function managerAllowed(manager: string, rest: string[]): boolean {
  const first = (rest[0] ?? '').toLowerCase()
  if (!first) return manager === 'yarn'
  if (first === 'test') return !rest.some(unsafeInstallFlag)
  if (first === 'run') {
    return scriptAllowed(rest[1] ?? '') && !rest.some(unsafeInstallFlag)
  }
  if (first === 'exec') {
    const inner = rest.slice(1)
    if (inner[0] === '--') inner.shift()
    return simpleCommandAllowed(inner)
  }
  if (MANIFEST_ACTIONS.has(first)) return !rest.some(unsafeInstallFlag)
  if (manager !== 'npm' && scriptAllowed(first) && !rest.some(unsafeInstallFlag)) return true
  if (manager !== 'npm' && JS_TOOLS.has(first)) return jsToolAllowed(first, rest.slice(1))
  return false
}

function jsToolAllowed(base: string, rest: string[]): boolean {
  const first = (rest[0] ?? '').toLowerCase()
  switch (base) {
    case 'playwright':
      return first === 'test'
    case 'cypress':
      return first === 'run'
    case 'next':
      return ['lint', 'build', 'typegen'].includes(first)
    case 'vite':
      return first === 'build'
    case 'biome':
      return ['check', 'lint', 'format', 'ci', '--version'].includes(first)
    default:
      return true
  }
}

function npxAllowed(rest: string[]): boolean {
  let args = [...rest]
  while (args.length && ['--no-install', '--no'].includes((args[0] ?? '').toLowerCase())) {
    args = args.slice(1)
  }
  if (!args.length) return false
  const base = baseName(args[0])
  return JS_TOOLS.has(base) && jsToolAllowed(base, args.slice(1))
}

function wrapperRun(rest: string[]): boolean {
  let args = [...rest]
  while (args.length && args[0]?.startsWith('--')) {
    const flag = args[0].toLowerCase()
    if (!['--frozen', '--offline', '--no-sync', '--no-project', '--locked'].includes(flag)) return false
    args = args.slice(1)
  }
  return simpleCommandAllowed(args)
}

function uvAllowed(rest: string[]): boolean {
  const first = (rest[0] ?? '').toLowerCase()
  if (first === 'venv') return venvAllowed(rest.slice(1))
  if (first === 'pip') {
    const sub = (rest[1] ?? '').toLowerCase()
    if (sub === 'install') return pipAllowed(rest.slice(1))
    return ['sync', 'check', 'list', 'freeze'].includes(sub)
  }
  if (['sync', 'lock', 'add', 'remove'].includes(first)) {
    return !rest.some(unsafeInstallFlag)
  }
  if (first === 'run') return wrapperRun(rest.slice(1))
  return false
}

function pythonProjectAllowed(base: string, rest: string[]): boolean {
  const first = (rest[0] ?? '').toLowerCase()
  if (first === 'run') return wrapperRun(rest.slice(1))
  if (base === 'poetry') {
    return ['install', 'lock', 'add', 'remove', 'update'].includes(first) && !rest.some(unsafeInstallFlag)
  }
  if (base === 'pipenv') {
    return ['install', 'sync', 'lock', 'update'].includes(first) && !rest.some(unsafeInstallFlag)
  }
  return ['install', 'lock', 'add', 'remove', 'sync', 'update'].includes(first) && !rest.some(unsafeInstallFlag)
}

function cdAllowed(rest: string[]): boolean {
  if (rest.length !== 1) return false
  const target = rest[0]
  if (!target || target.startsWith('-') || target.startsWith('~')) return false
  return !isUnsafeTarget(target)
}

function gitAllowed(rest: string[]): boolean {
  const sub = (rest[0] ?? '').toLowerCase()
  if (rest.some((token) => token.toLowerCase().startsWith('--output'))) return false
  if (sub === 'branch') {
    const args = rest.slice(1)
    if (!args.length) return true
    const hasList = args.some((arg) => arg.toLowerCase() === '--list')
    return args.every((arg) => {
      const lower = arg.toLowerCase()
      if (lower.startsWith('-')) return GIT_BRANCH_LIST_FLAGS.has(lower)
      return hasList
    })
  }
  return GIT_READONLY.has(sub)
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

function stripEnvAssignments(tokens: string[]): string[] | null {
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(token)
    if (!match) break
    if (UNSAFE_ENV.has(match[1].toUpperCase())) return null
    index += 1
  }
  return tokens.slice(index)
}

function simpleCommandAllowed(tokens: string[]): boolean {
  const cleaned = stripEnvAssignments(tokens)
  if (!cleaned || cleaned.length === 0) return false
  const [rawCommand, ...rest] = cleaned
  const base = baseName(rawCommand)
  if (PYTHON_TOOLS.has(base)) return true
  if (base === 'python' || base === 'python3' || /^python3\.\d+$/.test(base)) {
    if (pythonTool(rest)) return true
    if (rest[0] === '-m' && rest[1]?.toLowerCase() === 'pip') {
      return pipAllowed(rest.slice(2))
    }
    if (rest[0] === '-m' && rest[1]?.toLowerCase() === 'venv') {
      return venvAllowed(rest.slice(2))
    }
    return false
  }
  if (MANAGERS.has(base)) return managerAllowed(base, rest)
  if (base === 'pip' || base === 'pip3' || /^pip3\.\d+$/.test(base)) {
    return pipAllowed(rest)
  }
  if (base === 'uv') return uvAllowed(rest)
  if (base === 'poetry' || base === 'pipenv' || base === 'pdm') {
    return pythonProjectAllowed(base, rest)
  }
  if (JS_TOOLS.has(base)) return jsToolAllowed(base, rest)
  if (base === 'npx') return npxAllowed(rest)
  if (base === 'git') return gitAllowed(rest)
  if (base === 'cd') return cdAllowed(rest)
  if (fileCommandAllowed(base, rest)) return true
  if (base === 'docker') return rest[0]?.toLowerCase() === 'build'
  return false
}

function pipelineFilterAllowed(tokens: string[]): boolean {
  if (!tokens.length) return false
  const base = baseName(tokens[0])
  if (!OUTPUT_FILTERS.has(base)) return false
  const rest = tokens.slice(1)
  if (base === 'grep') {
    let patterns = 0
    for (const token of rest) {
      if (token.startsWith('-')) {
        if (!GREP_FLAGS.has(token) && !/^-[ivEFncq]+$/.test(token)) return false
        continue
      }
      patterns += 1
    }
    return patterns === 1
  }
  return rest.every(
    (token) =>
      !token.startsWith('-') ? /^\d+$/.test(token) : !/^-(o|output)/i.test(token)
  )
}

// Allow-list for plan-run auto-approve: scaffold and dependency setup, local test,
// lint, typecheck, build and read-only git. Shell chaining, destructive and network
// commands outside this list keep the normal approval prompt.
export function isCommandAutoApproved(command: string): boolean {
  const text = String(command ?? '').trim()
  if (!text || text.length > 2_000) return false
  const parts = splitCommandLine(text)
  if (!parts || parts.length === 0) return false
  const pipelines: string[][] = []
  let pipeline: string[] = []
  for (const part of parts) {
    if (part.op === '|') {
      if (!pipeline.length) return false
      pipeline.push(part.text)
    } else {
      if (pipeline.length) pipelines.push(pipeline)
      pipeline = [part.text]
    }
  }
  if (pipeline.length) pipelines.push(pipeline)
  return pipelines.every((stages) =>
    stages.every((stage, index) => {
      const tokens = tokenize(stage)
      if (!tokens || tokens.length === 0) return false
      if (index > 0 && pipelineFilterAllowed(tokens)) return true
      return simpleCommandAllowed(tokens)
    })
  )
}
