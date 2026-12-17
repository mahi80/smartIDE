export interface RemoteHostRecord {
  id: string
  name: string
  host: string
  port: number
  user: string
  identityPath: string
  remoteRoot: string
  createdAt: number
  updatedAt: number
}

export interface RemoteHostInput {
  id?: unknown
  name?: unknown
  host?: unknown
  port?: unknown
  user?: unknown
  identityPath?: unknown
  remoteRoot?: unknown
}

export interface RemoteDirEntry {
  name: string
  dir: boolean
}

export type RemoteCommandResult = { ok: boolean; output: string; error?: string; ms: number }

const HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._:-]*[A-Za-z0-9])?$/
const USER_PATTERN = /^[A-Za-z0-9._-]+$/

function optionalText(value: unknown, cap: number): string {
  return typeof value === 'string' ? value.trim().slice(0, cap) : ''
}

export function validateRemoteHostInput(raw: RemoteHostInput | null | undefined): Omit<RemoteHostRecord, 'id' | 'createdAt' | 'updatedAt'> {
  if (!raw || typeof raw !== 'object') throw new Error('Describe the SSH host.')
  const host = String(raw.host ?? '').trim()
  if (!host || !HOST_PATTERN.test(host)) throw new Error('Host must be a hostname or IP address without spaces or leading dashes.')
  const user = String(raw.user ?? '').trim()
  if (!user || !USER_PATTERN.test(user)) throw new Error('SSH user is required (letters, digits, dot, dash, underscore).')
  const port = raw.port === undefined || raw.port === null || raw.port === '' ? 22 : Math.floor(Number(raw.port))
  if (!Number.isFinite(port) || port < 1 || port > 65535) throw new Error('Port must be between 1 and 65535.')
  const name = optionalText(raw.name, 80) || `${user}@${host}`
  const identityPath = optionalText(raw.identityPath, 500)
  if (identityPath && /[\r\n]/.test(identityPath)) throw new Error('Identity file path is invalid.')
  const remoteRoot = optionalText(raw.remoteRoot, 500) || '~'
  if (/[\r\n]/.test(remoteRoot)) throw new Error('Remote folder is invalid.')
  return { name, host, port, user, identityPath, remoteRoot }
}

export function shellQuotePosix(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

export function buildSshArgs(
  host: Pick<RemoteHostRecord, 'host' | 'port' | 'user' | 'identityPath'>,
  remoteCommand: string,
  options?: { connectTimeout?: number }
): string[] {
  const timeout = Math.max(3, Math.min(60, Math.floor(options?.connectTimeout ?? 10)))
  const args = [
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${timeout}`,
    '-o', 'StrictHostKeyChecking=accept-new',
    '-p', String(host.port || 22)
  ]
  if (host.identityPath) args.push('-i', host.identityPath)
  args.push(`${host.user}@${host.host}`, remoteCommand)
  return args
}

export function parseLsOutput(stdout: string): RemoteDirEntry[] {
  const entries: RemoteDirEntry[] = []
  for (const rawLine of String(stdout ?? '').split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line || line === './' || line === '../') continue
    const dir = line.endsWith('/')
    const name = dir ? line.slice(0, -1) : line
    if (!name || /[\u0000-\u001f]/.test(name)) continue
    entries.push({ name, dir })
  }
  entries.sort((left, right) => Number(right.dir) - Number(left.dir) || left.name.localeCompare(right.name))
  return entries
}

export function describeRemoteHost(host: Pick<RemoteHostRecord, 'name' | 'host' | 'user' | 'port'>): string {
  return `${host.name} (${host.user}@${host.host}:${host.port})`
}
