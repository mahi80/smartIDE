import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface QuickTunnel {
  url: string
  stop(): void
}

const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/

function candidateBinaries(): string[] {
  const fromEnv = process.env.SMARTIDE_CLOUDFLARED?.trim()
  const candidates: string[] = fromEnv ? [fromEnv] : []
  if (process.platform === 'win32') {
    for (const base of [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.ProgramW6432,
      process.env.LOCALAPPDATA
    ]) {
      if (base) candidates.push(join(base, 'cloudflared', 'cloudflared.exe'))
    }
  } else {
    candidates.push('/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', '/usr/bin/cloudflared')
  }
  candidates.push('cloudflared')
  return candidates
}

function findCloudflared(): string {
  for (const candidate of candidateBinaries()) {
    if (candidate.includes('/') || candidate.includes('\\')) {
      if (existsSync(candidate)) return candidate
    } else {
      return candidate
    }
  }
  throw new Error(
    'cloudflared was not found. Install Cloudflare Tunnel (cloudflared) to share over the internet, or set SMARTIDE_CLOUDFLARED to its path.'
  )
}

export function startQuickTunnel(port: number, timeoutMs = 25_000): Promise<QuickTunnel> {
  return new Promise((resolve, reject) => {
    let binary: string
    try {
      binary = findCloudflared()
    } catch (error) {
      reject(error)
      return
    }

    const child = spawn(
      binary,
      ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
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
