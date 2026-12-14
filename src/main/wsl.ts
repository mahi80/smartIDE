import { execFile } from 'node:child_process'
import { join } from 'node:path'
import type { WslStatus } from '../shared/types'
import { resolveWslDistro } from './settings'
import { decodeWslOutput, parseWslDistroList, pickDistro } from './wslCore'

export const WSL_EXE = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe')

function isUserDistro(name: string): boolean {
  return !/^docker-desktop$|^docker-desktop-data$/i.test(name)
}

function cleanWslError(error: unknown): string {
  const stderr = (error as { stderr?: unknown } | null)?.stderr
  const raw = Buffer.isBuffer(stderr)
    ? decodeWslOutput(stderr)
    : error instanceof Error
      ? error.message
      : String(error)
  const cleaned = raw
    .replace(/[\u0000-\u001f]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return cleaned.split('\n')[0] || 'WSL is not available on this computer.'
}

export function listWslDistros(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      WSL_EXE,
      ['-l', '-q'],
      { timeout: 6000, windowsHide: true, encoding: 'buffer' },
      (error, stdout) => {
        if (error) {
          const partial = parseWslDistroList(stdout).filter(isUserDistro)
          if (partial.length) resolve(partial)
          else reject(error)
          return
        }
        resolve(parseWslDistroList(stdout).filter(isUserDistro))
      }
    )
  })
}

export async function getWslStatus(): Promise<WslStatus> {
  if (process.platform !== 'win32') {
    return { supported: false, available: false, distros: [], defaultDistro: null }
  }
  try {
    const distros = await listWslDistros()
    if (!distros.length) {
      return {
        supported: true,
        available: false,
        distros,
        defaultDistro: null,
        error: 'WSL is available but no distro is installed.'
      }
    }
    return {
      supported: true,
      available: true,
      distros,
      defaultDistro: pickDistro(distros, resolveWslDistro())
    }
  } catch (error) {
    return {
      supported: false,
      available: false,
      distros: [],
      defaultDistro: null,
      error: cleanWslError(error)
    }
  }
}

export function wslExecArgs(distro: string, argv: string[]): string[] {
  return ['-d', distro, '--exec', ...argv]
}

export function wslShellArgs(distro: string, script: string): string[] {
  return ['-d', distro, '--exec', 'bash', '-c', script]
}

export async function ensureWslPython(distro: string): Promise<string> {
  const script = [
    'if [ -x "$HOME/.smartide/venv/bin/python" ]; then printf "%s" "$HOME/.smartide/venv/bin/python"; exit 0; fi',
    'mkdir -p "$HOME/.smartide"',
    'if python3 -m venv "$HOME/.smartide/venv" >/dev/null 2>&1; then printf "%s" "$HOME/.smartide/venv/bin/python"; exit 0; fi',
    'if command -v python3 >/dev/null 2>&1; then printf "%s" "python3"; exit 0; fi',
    'echo "python3 is not installed in this distro. Run: sudo apt install python3 python3-venv" >&2',
    'exit 3'
  ].join('\n')

  return new Promise((resolve, reject) => {
    execFile(
      WSL_EXE,
      wslShellArgs(distro, script),
      { timeout: 180_000, windowsHide: true, encoding: 'utf8', maxBuffer: 256 * 1024 },
      (error, stdout, stderr) => {
        const python = stdout.trim()
        if (error || !python) {
          const detail = stderr.trim() || error?.message || 'Could not prepare Python inside WSL.'
          reject(new Error(detail))
          return
        }
        resolve(python)
      }
    )
  })
}
