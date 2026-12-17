import { execFile } from 'node:child_process'
import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  buildSshArgs,
  parseLsOutput,
  shellQuotePosix,
  validateRemoteHostInput,
  type RemoteCommandResult,
  type RemoteDirEntry,
  type RemoteHostInput,
  type RemoteHostRecord
} from '../shared/remoteCore'
import { logLine } from './log'

function storePath(): string {
  return join(app.getPath('userData'), 'remoteHosts.json')
}

function readHosts(): RemoteHostRecord[] {
  try {
    const parsed = JSON.parse(readFileSync(storePath(), 'utf8')) as unknown
    if (!Array.isArray(parsed)) return []
    const hosts: RemoteHostRecord[] = []
    for (const item of parsed) {
      try {
        const base = validateRemoteHostInput(item as RemoteHostInput)
        const record = item as Partial<RemoteHostRecord>
        hosts.push({
          ...base,
          id: typeof record.id === 'string' && record.id ? record.id : `h${Date.now().toString(36)}`,
          createdAt: Number(record.createdAt) || Date.now(),
          updatedAt: Number(record.updatedAt) || Date.now()
        })
      } catch {
        /* skip invalid entry */
      }
    }
    return hosts
  } catch {
    return []
  }
}

function writeHosts(hosts: RemoteHostRecord[]): void {
  const file = storePath()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(hosts, null, 2), 'utf8')
}

export function listRemoteHosts(): RemoteHostRecord[] {
  return readHosts().sort((left, right) => left.name.localeCompare(right.name))
}

export function saveRemoteHost(input: RemoteHostInput): RemoteHostRecord[] {
  const base = validateRemoteHostInput(input)
  const hosts = readHosts()
  const requestedId = typeof input?.id === 'string' ? input.id.trim() : ''
  const existing = requestedId ? hosts.find((host) => host.id === requestedId) : undefined
  const now = Date.now()
  if (existing) {
    Object.assign(existing, base, { updatedAt: now })
  } else {
    if (hosts.some((host) => host.name.toLowerCase() === base.name.toLowerCase())) {
      throw new Error(`A host named "${base.name}" already exists.`)
    }
    hosts.push({ ...base, id: `h${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`, createdAt: now, updatedAt: now })
  }
  writeHosts(hosts)
  logLine('remote', `saved host ${base.user}@${base.host}:${base.port}`)
  return listRemoteHosts()
}

export function removeRemoteHost(id: unknown): RemoteHostRecord[] {
  const clean = String(id ?? '').trim()
  const hosts = readHosts().filter((host) => host.id !== clean)
  writeHosts(hosts)
  return listRemoteHosts()
}

function requireHost(id: unknown): RemoteHostRecord {
  const clean = String(id ?? '').trim()
  const host = readHosts().find((candidate) => candidate.id === clean)
  if (!host) throw new Error('Remote host not found.')
  return host
}

function runSsh(
  host: RemoteHostRecord,
  remoteCommand: string,
  timeoutSeconds: number
): Promise<{ code: number | null; stdout: string; stderr: string; error?: string }> {
  return new Promise((resolvePromise) => {
    const args = buildSshArgs(host, remoteCommand, { connectTimeout: Math.min(15, timeoutSeconds) })
    execFile(
      'ssh',
      args,
      { timeout: timeoutSeconds * 1000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const failure = error as (Omit<NodeJS.ErrnoException, 'code'> & { code?: number | string; killed?: boolean }) | null
        let message: string | undefined
        if (failure) {
          if (failure.code === 'ENOENT') {
            message = 'OpenSSH client (ssh) was not found on this machine. Install OpenSSH and make sure ssh is on PATH.'
          } else if (failure.killed) {
            message = `The remote command timed out after ${timeoutSeconds}s.`
          } else if (failure.code === 255) {
            message = 'SSH could not connect or authenticate (exit 255). Check the host, user, port and key; password prompts are disabled.'
          } else {
            message = failure.message || 'The remote command failed.'
          }
        }
        resolvePromise({
          code: failure ? (typeof failure.code === 'number' ? failure.code : null) : 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          error: message
        })
      }
    )
  })
}

export async function testRemoteHost(id: unknown): Promise<RemoteCommandResult> {
  const host = requireHost(id)
  const started = Date.now()
  const result = await runSsh(host, 'echo smartide-ok; uname -a 2>/dev/null || ver', 15)
  const ms = Date.now() - started
  const output = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n').slice(0, 4000)
  const ok = result.code === 0 && result.stdout.includes('smartide-ok')
  logLine('remote', `test ${host.id} ok=${ok} ms=${ms}`)
  return { ok, output, error: ok ? undefined : result.error ?? (output || 'SSH connection failed.'), ms }
}

export async function browseRemoteHost(id: unknown, path: unknown): Promise<{ path: string; entries: RemoteDirEntry[]; error?: string }> {
  const host = requireHost(id)
  const target = typeof path === 'string' && path.trim() ? path.trim().slice(0, 500) : host.remoteRoot
  const result = await runSsh(host, `ls -1pa -- ${shellQuotePosix(target)}`, 20)
  if (result.code !== 0) {
    return { path: target, entries: [], error: result.error ?? (result.stderr.trim() || 'Could not list the remote folder.') }
  }
  return { path: target, entries: parseLsOutput(result.stdout).slice(0, 500) }
}

export async function runRemoteHostCommand(id: unknown, command: unknown): Promise<RemoteCommandResult> {
  const host = requireHost(id)
  const text = String(command ?? '').trim()
  if (!text) throw new Error('Enter a command to run on the remote host.')
  if (text.length > 4000) throw new Error('Keep remote commands under 4,000 characters.')
  const started = Date.now()
  const result = await runSsh(host, text, 60)
  const ms = Date.now() - started
  const output = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n').slice(0, 100_000)
  logLine('remote', `run ${host.id} code=${result.code ?? '-'} ms=${ms}`)
  return { ok: result.code === 0, output, error: result.error, ms }
}
