const SHELL_META = /[;&|`$<>()\n\r{}]/
const PYTHON_TOOLS = new Set(['pytest', 'ruff', 'pylint', 'mypy'])
const MANAGERS = new Set(['npm', 'pnpm', 'yarn'])
const SCRIPTS = new Set(['test', 'build', 'lint', 'typecheck', 'type-check'])

export const AUTO_APPROVE_COVERS =
  'pytest, ruff, pylint, mypy, npm/pnpm/yarn test/build/lint/typecheck, venv pip install and docker build'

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

function managerAllowed(manager: string, rest: string[]): boolean {
  const first = (rest[0] ?? '').toLowerCase()
  if (!first) return false
  if (first === 'test') return true
  if (first === 'run') return SCRIPTS.has((rest[1] ?? '').toLowerCase())
  if (manager === 'npm') return false
  return SCRIPTS.has(first)
}

// Strict allow-list for plan-run auto-approve: only local test, lint, typecheck, build,
// venv-scoped dependency install and docker build. Anything else keeps the normal prompt.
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
    return (
      isVenvPath(full) &&
      rest[0] === '-m' &&
      rest[1]?.toLowerCase() === 'pip' &&
      rest[2]?.toLowerCase() === 'install'
    )
  }
  if (MANAGERS.has(base)) return managerAllowed(base, rest)
  if (base === 'pip' || base === 'pip3' || /^pip3\.\d+$/.test(base)) {
    return isVenvPath(full) && rest[0]?.toLowerCase() === 'install'
  }
  if (base === 'docker') return rest[0]?.toLowerCase() === 'build'
  return false
}
