export type PermissionPreset = 'read-only' | 'workspace' | 'unrestricted'

export type AgentAccessKind = 'read' | 'write' | 'command' | 'mcp'

export interface AccessDecision {
  mode: 'allow' | 'ask' | 'deny'
  reason?: string
}

const PRESETS: PermissionPreset[] = ['read-only', 'workspace', 'unrestricted']

export function isPermissionPreset(value: unknown): value is PermissionPreset {
  return typeof value === 'string' && (PRESETS as string[]).includes(value)
}

export function parsePermissionPreset(
  value: unknown,
  fallback: PermissionPreset = 'workspace'
): PermissionPreset {
  return isPermissionPreset(value) ? value : fallback
}

export function describePermissionPreset(preset: PermissionPreset): string {
  if (preset === 'read-only') {
    return 'Agents can read, search and draft plans, but file edits and commands that change anything are blocked in both agent tools and the terminal. Shell inspection commands may only use workspace-relative paths.'
  }
  if (preset === 'unrestricted') {
    return 'Agents edit files, run commands and call MCP tools without asking for approval.'
  }
  return 'Agents edit files freely; commands and MCP tools ask for approval unless covered by auto-approve.'
}

const READ_ONLY_COMMANDS = new Set([
  'ls', 'dir', 'pwd', 'echo', 'cat', 'type', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep',
  'rg', 'findstr', 'find', 'tree', 'stat', 'file', 'du', 'df', 'which', 'where', 'whereis',
  'whoami', 'hostname', 'uname', 'date', 'sort', 'uniq', 'cut', 'tr',
  'diff', 'cmp', 'basename', 'dirname', 'realpath', 'readlink', 'md5sum', 'sha1sum',
  'sha256sum', 'cd', 'true', 'false'
])

const SHELL_KEYWORDS = new Set(['cd', 'if', 'then', 'else', 'fi', 'for', 'in', 'do', 'done', 'while', 'test', '[', '[[', 'true', 'false'])

const GIT_READ_SUBCOMMANDS = new Set([
  'status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'ls-remote', 'describe',
  'blame', 'shortlog', 'grep', 'cat-file', 'rev-list', 'name-rev', 'whatchanged', 'check-ignore'
])

const WRITE_FLAGS = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'])
const GIT_GLOBAL_FLAGS = new Set(['--no-pager', '-P', '--no-optional-locks'])
const GIT_UNSAFE_FLAGS = new Set([
  '--output',
  '--no-index',
  '--ext-diff',
  '--textconv',
  '--git-dir',
  '--work-tree',
  '--exec-path',
  '--open-files-in-pager',
  '--upload-pack',
  '--receive-pack',
  '--paginate'
])

function unquote(token: string): string {
  return token.replace(/^['"]|['"]$/g, '')
}

function isSecretReadToken(value: string): boolean {
  const name = value.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? ''
  if (!name) return false
  if (name === '.env') return true
  if (name.startsWith('.env.') && !/\.(example|sample|template)$/.test(name)) return true
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/.test(name)) return true
  if (/\.(pem|key|pfx|p12)$/.test(name)) return true
  return /^credentials(\..+)?$/.test(name)
}

function hasUnsafeReadOnlyToken(token: string): boolean {
  if (/[$`]/.test(token)) return true
  if (/%[A-Za-z_][A-Za-z0-9_]*%/.test(token) || /![A-Za-z_][A-Za-z0-9_]*!/.test(token)) return true
  const value =
    token.startsWith('-') && token.includes('=') ? token.slice(token.indexOf('=') + 1) : token
  const normalized = value.replace(/\\/g, '/')
  if (!normalized) return false
  if (isSecretReadToken(normalized)) return true
  if (normalized.startsWith('/') || normalized.startsWith('~') || /^[A-Za-z]:/.test(normalized)) {
    return true
  }
  return normalized.split('/').includes('..')
}

function isReadOnlySegment(rawSegment: string): boolean {
  const segment = rawSegment.trim()
  if (!segment) return true
  if (/[`$]/.test(segment) || /[<>]/.test(segment)) return false
  const tokens = segment.split(/\s+/).map(unquote).filter(Boolean)
  if (!tokens.length) return true
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) return false
  const command = tokens[0].toLowerCase().replace(/\.exe$/, '')
  if (command === 'sudo' || command === 'su' || command === 'env') return false
  if (tokens.slice(1).some(hasUnsafeReadOnlyToken)) return false
  if (command === 'git') {
    let args = tokens.slice(1)
    while (args.length && args[0].startsWith('-')) {
      if (!GIT_GLOBAL_FLAGS.has(args[0].toLowerCase())) return false
      args = args.slice(1)
    }
    const sub = (args[0] ?? '').toLowerCase()
    const rest = args.slice(1).map((token) => token.toLowerCase())
    if (
      rest.some((token) => {
        const flag = token.includes('=') ? token.slice(0, token.indexOf('=')) : token
        return GIT_UNSAFE_FLAGS.has(flag)
      })
    ) {
      return false
    }
    if (GIT_READ_SUBCOMMANDS.has(sub)) return true
    if (sub === 'branch') {
      return rest.every(
        (token) =>
          token === '--list' ||
          token === '-a' ||
          token === '-r' ||
          token === '-v' ||
          token === '-vv' ||
          token === '--all' ||
          token === '--remotes' ||
          token === '--show-current' ||
          token === '-l' ||
          token.startsWith('--format')
      )
    }
    if (sub === 'remote') return rest.length === 0 || rest.every((token) => token === '-v' || token === '--verbose' || token === 'show' || token === 'get-url')
    if (sub === 'tag') return rest.every((token) => token === '-l' || token === '--list' || token.startsWith('--sort') || token.startsWith('--contains') || token === '--merged')
    return false
  }
  if (!SHELL_KEYWORDS.has(command) && !READ_ONLY_COMMANDS.has(command)) {
    if ((command === 'node' || command === 'npm' || command === 'python' || command === 'python3' || command === 'tsc') && tokens.slice(1).some((token) => token === '--version' || token === '-v' || token === '-V')) {
      return tokens.slice(1).every((token) => token === '--version' || token === '-v' || token === '-V')
    }
    return false
  }
  if (command === 'find' && tokens.slice(1).some((token) => WRITE_FLAGS.has(token.toLowerCase()))) return false
  return true
}

export function isReadOnlyCommand(command: string): boolean {
  const text = String(command ?? '').trim()
  if (!text) return true
  if (/[`]|\$\(|>/.test(text)) return false
  if (/(^|[^&])&($|[^&])/.test(text)) return false
  const segments = text.split(/&&|\|\||[;|\n]/)
  return segments.every((segment) => isReadOnlySegment(segment))
}

export function decideAgentAccess(
  preset: PermissionPreset,
  kind: AgentAccessKind,
  command?: string
): AccessDecision {
  if (preset === 'read-only') {
    if (kind === 'read') return { mode: 'allow' }
    if (kind === 'write') {
      return { mode: 'deny', reason: 'The read-only permission preset blocks file edits. Ask the user to switch the preset in Settings to allow writes.' }
    }
    if (kind === 'command') {
      if (isReadOnlyCommand(command ?? '')) return { mode: 'allow' }
      return { mode: 'deny', reason: `The read-only permission preset blocks "${String(command ?? '').trim().slice(0, 80)}" because it can change files or run code.` }
    }
    return { mode: 'ask' }
  }
  if (preset === 'unrestricted') return { mode: 'allow' }
  if (kind === 'read' || kind === 'write') return { mode: 'allow' }
  return { mode: 'ask' }
}

export interface TerminalScreenResult {
  buffer: string
  forward: string
  blockedLine: string | null
}

const ANSI_CSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g

// Tracks what the user typed so the read-only preset can stop a mutating command
// before Enter reaches the shell. Interactive full-screen apps are left alone.
export function screenTerminalInput(
  preset: PermissionPreset,
  buffer: string,
  data: string
): TerminalScreenResult {
  if (preset !== 'read-only') return { buffer: '', forward: data, blockedLine: null }
  const cleaned = data.replace(ANSI_CSI, '')
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(cleaned.replace(/[\r\n]/g, ''))) {
    return { buffer: '', forward: data, blockedLine: null }
  }
  let line = buffer
  let index = 0
  while (index < cleaned.length) {
    const char = cleaned[index]
    if (char === '\x7f' || char === '\b') {
      line = line.slice(0, -1)
    } else if (char === '\x15' || char === '\x03') {
      line = ''
    } else if (char === '\r' || char === '\n') {
      const trimmed = line.trim()
      line = ''
      if (trimmed && !isReadOnlyCommand(trimmed)) {
        return {
          buffer: '',
          forward: '\x03',
          blockedLine: trimmed
        }
      }
    } else {
      line += char
    }
    index += 1
  }
  return { buffer: line.slice(-2000), forward: data, blockedLine: null }
}
