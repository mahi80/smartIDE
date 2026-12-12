import { app } from 'electron'
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const MAX_BYTES = 1024 * 1024
const MAX_LINE = 8000

let dirReady = false

const SECRETS =
  /\b(sk-ant-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|glpat-[A-Za-z0-9_-]{8,})\b/g

function redact(text: string): string {
  return text.replace(SECRETS, '[redacted]')
}

export function logsDir(): string {
  const dir = join(app.getPath('userData'), 'logs')
  if (!dirReady) {
    try {
      mkdirSync(dir, { recursive: true })
      dirReady = true
    } catch {
      return dir
    }
  }
  return dir
}

export function logLine(scope: string, message: string): void {
  try {
    const dir = logsDir()
    const file = join(dir, 'main.log')
    if (existsSync(file) && statSync(file).size > MAX_BYTES) {
      renameSync(file, join(dir, 'main.log.1'))
    }
    const line = redact(`${new Date().toISOString()} [${scope}] ${message}`)
    appendFileSync(file, `${line.slice(0, MAX_LINE)}\n`, 'utf8')
  } catch {
    // logging must never break the app
  }
}

export function logError(scope: string, error: unknown): void {
  if (error instanceof Error) {
    logLine(scope, `${error.message}${error.stack ? `\n${error.stack}` : ''}`)
  } else {
    logLine(scope, String(error))
  }
}
