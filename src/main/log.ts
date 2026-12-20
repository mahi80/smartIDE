import { app } from 'electron'
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const MAX_BYTES = 1024 * 1024
const MAX_LINE = 8000

let dirReady = false

const REDACTIONS: Array<[RegExp, string]> = [
  [/(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----)/g, '$1 [redacted] $2'],
  [/(https?:\/\/)([^\s/:@]+):([^\s/@]+)@/gi, '$1[redacted]@'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,})\b/g, '[redacted]'],
  [/\b(?:sk_live_|sk_test_|rk_live_|rk_test_)[A-Za-z0-9]{8,}\b/g, '[redacted]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|glpat-[A-Za-z0-9_-]{8,})\b/g, '[redacted]'],
  [/\bgsk_[A-Za-z0-9_-]{8,}\b/g, '[redacted]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted]'],
  [/\b(?:npm_[A-Za-z0-9]{20,}|ya29\.[A-Za-z0-9._-]{8,})\b/g, '[redacted]']
]

function redact(text: string): string {
  let output = text
  for (const [pattern, replacement] of REDACTIONS) {
    output = output.replace(pattern, replacement)
  }
  return output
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
