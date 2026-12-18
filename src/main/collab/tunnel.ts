import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync
} from 'node:fs'
import { once } from 'node:events'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { logError, logLine } from '../log'

export interface QuickTunnel {
  url: string
  stop(): void
}

const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/

const CLOUDFLARED_VERSION = '2026.12.0'
const RELEASE_BASE = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}`
const DOWNLOAD_TIMEOUT_MS = 300_000

interface AssetSpec {
  asset: string
  sha256: string
  kind: 'exe' | 'tgz' | 'bin'
}

const ASSETS: Record<string, AssetSpec> = {
  'win32-x64': {
    asset: 'cloudflared-windows-amd64.exe',
    sha256: 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
    kind: 'exe'
  },
  'darwin-arm64': {
    asset: 'cloudflared-darwin-arm64.tgz',
    sha256: '898c3fbb9660b56c1badc03e9cb978e9c503c206dc9ce611126da681de726d60',
    kind: 'tgz'
  },
  'darwin-x64': {
    asset: 'cloudflared-darwin-amd64.tgz',
    sha256: '09d1bf18ac1659e14d008e4111be2e312b0227173ace39f96219c8e1fa3bf5a7',
    kind: 'tgz'
  },
  'linux-x64': {
    asset: 'cloudflared-linux-amd64',
    sha256: '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef',
    kind: 'bin'
  }
}

function exeName(): string {
  return process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
}

function knownLocations(): string[] {
  const candidates: string[] = []
  if (process.platform === 'win32') {
    for (const base of [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.ProgramW6432,
      process.env.LOCALAPPDATA
    ]) {
      if (base) candidates.push(join(base, 'cloudflared', 'cloudflared.exe'))
    }
    const local = process.env.LOCALAPPDATA
    const user = process.env.USERPROFILE
    if (local) candidates.push(join(local, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'))
    if (user) candidates.push(join(user, 'scoop', 'shims', 'cloudflared.exe'))
    if (process.env.ProgramData) {
      candidates.push(join(process.env.ProgramData, 'chocolatey', 'bin', 'cloudflared.exe'))
    }
  } else {
    candidates.push('/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared')
  }
  return candidates
}

function findOnPath(): string | null {
  const raw = process.env.PATH ?? process.env.Path ?? ''
  const separator = process.platform === 'win32' ? ';' : ':'
  for (const dir of raw.split(separator)) {
    if (!dir) continue
    const candidate = join(dir, exeName())
    if (existsSync(candidate)) return candidate
  }
  return null
}

function cachePath(): string {
  return join(app.getPath('userData'), 'bin', `cloudflared-${CLOUDFLARED_VERSION}`, exeName())
}

function extractTgz(archive: string, dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', archive, '-C', dir], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`could not extract cloudflared archive (exit ${code}): ${stderr.trim()}`))
    })
  })
}

async function downloadCloudflared(spec: AssetSpec): Promise<string> {
  const dest = cachePath()
  if (existsSync(dest)) return dest
  const dir = dirname(dest)
  mkdirSync(dir, { recursive: true })

  logLine('collab', `downloading cloudflared ${CLOUDFLARED_VERSION} (${spec.asset})`)
  const response = await fetch(`${RELEASE_BASE}/${spec.asset}`, {
    redirect: 'follow',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  })
  if (!response.ok || !response.body) {
    throw new Error(`download failed with HTTP ${response.status}`)
  }

  const hash = createHash('sha256')
  const partial = join(dir, `cloudflared-${process.pid}.partial`)
  const output = createWriteStream(partial)
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      if (!output.write(value)) await once(output, 'drain')
    }
    const finished = new Promise<void>((resolve, reject) => {
      output.once('finish', () => resolve())
      output.once('error', reject)
    })
    output.end()
    await finished
    const digest = hash.digest('hex')
    if (digest !== spec.sha256) {
      throw new Error(`checksum mismatch (got ${digest})`)
    }
    if (spec.kind === 'tgz') {
      const extractDir = join(dir, `extract-${process.pid}`)
      mkdirSync(extractDir, { recursive: true })
      try {
        await extractTgz(partial, extractDir)
        renameSync(join(extractDir, 'cloudflared'), dest)
      } finally {
        rmSync(extractDir, { force: true, recursive: true })
      }
      chmodSync(dest, 0o755)
    } else {
      renameSync(partial, dest)
      if (spec.kind === 'bin') chmodSync(dest, 0o755)
    }
  } catch (error) {
    rmSync(partial, { force: true })
    throw error
  }
  logLine('collab', `cloudflared ${CLOUDFLARED_VERSION} ready at ${dest}`)
  return dest
}

async function ensureCloudflared(): Promise<string> {
  const fromEnv = process.env.SMARTIDE_CLOUDFLARED?.trim()
  if (fromEnv && existsSync(fromEnv)) return fromEnv

  const known = knownLocations().find((candidate) => existsSync(candidate))
  if (known) return known

  const onPath = findOnPath()
  if (onPath) return onPath

  const cached = cachePath()
  if (existsSync(cached)) return cached

  const spec = ASSETS[`${process.platform}-${process.arch}`]
  if (!spec) {
    throw new Error(
      `Cloudflare Tunnel cannot be downloaded automatically on ${process.platform}/${process.arch}. Install cloudflared and set SMARTIDE_CLOUDFLARED to its path.`
    )
  }
  try {
    return await downloadCloudflared(spec)
  } catch (error) {
    logError('collab', error)
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(
      `Could not download cloudflared: ${detail}. Install Cloudflare Tunnel and set SMARTIDE_CLOUDFLARED to its path, or check your internet connection.`
    )
  }
}

export async function startQuickTunnel(port: number, timeoutMs = 25_000): Promise<QuickTunnel> {
  const binary = await ensureCloudflared()
  const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binary)
  const command = useShell && /\s/.test(binary) ? `"${binary}"` : binary
  return new Promise((resolve, reject) => {
    const child = spawn(
      command,
      ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: useShell }
    )

    let output = ''
    let settled = false
    const timer = setTimeout(() => fail('cloudflared did not produce a public URL in time.'), timeoutMs)

    const cleanup = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.stdout?.removeAllListeners()
      child.stderr?.removeAllListeners()
      child.removeAllListeners()
    }

    function fail(message: string): void {
      if (settled) return
      const detail = output.trim().split(/\r?\n/).slice(-3).join(' ')
      cleanup()
      child.kill()
      reject(new Error(detail ? `${message} ${detail}` : message))
    }

    const onData = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-12_000)
      const match = output.match(URL_PATTERN)
      if (!match || settled) return
      cleanup()
      resolve({
        url: match[0],
        stop(): void {
          if (child.exitCode !== null || child.killed) return
          child.kill()
          const killTimer = setTimeout(() => {
            if (child.exitCode === null) child.kill('SIGKILL')
          }, 2500)
          killTimer.unref()
        }
      })
    }

    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('error', (error) => fail(`Could not start cloudflared: ${error.message}`))
    child.on('exit', (code) =>
      fail(`cloudflared exited before the tunnel was ready (code ${code ?? 'unknown'}).`)
    )
  })
}
