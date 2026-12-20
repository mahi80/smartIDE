import type { QaUiAuditMetrics, VerifyCheck, VerifyReport } from '../shared/types'

export const VERIFY_REPAIR_LIMIT = 1

export interface VerifyPageResult {
  loaded: boolean
  title: string
  textLength: number
  elementCount: number
  interaction: string | null
  interactionError?: string | null
  loadError?: string | null
}

export interface VerifyReportInput {
  id: string
  url: string | null
  recipe: string | null
  startedAt: number
  finishedAt?: number
  page: VerifyPageResult
  consoleErrors: string[]
  failedRequests: string[]
  screenshots: string[]
  audit?: QaUiAuditMetrics | null
  error?: string | null
}

export function isRelevantVerifyRequest(url: string, baseUrl: string): boolean {
  try {
    const target = new URL(url)
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return false
    if (/\/favicon\.ico$/i.test(target.pathname)) return false
    const base = new URL(baseUrl)
    return target.origin === base.origin
  } catch {
    return false
  }
}

export function runningVerifyReport(id: string, startedAt = Date.now()): VerifyReport {
  return {
    id,
    status: 'running',
    url: null,
    recipe: null,
    startedAt,
    finishedAt: null,
    checks: [],
    consoleErrors: [],
    failedRequests: [],
    screenshots: [],
    summary: 'Verifying the app in a headless browser…',
    error: null
  }
}

export function skippedVerifyReport(id: string, reason: string): VerifyReport {
  const now = Date.now()
  return {
    id,
    status: 'skipped',
    url: null,
    recipe: null,
    startedAt: now,
    finishedAt: now,
    checks: [{ name: 'recipe', status: 'skipped', detail: reason }],
    consoleErrors: [],
    failedRequests: [],
    screenshots: [],
    summary: reason,
    error: null
  }
}

export function errorVerifyReport(
  id: string,
  startedAt: number,
  message: string,
  recipe: string | null = null
): VerifyReport {
  return {
    id,
    status: 'error',
    url: null,
    recipe,
    startedAt,
    finishedAt: Date.now(),
    checks: [],
    consoleErrors: [],
    failedRequests: [],
    screenshots: [],
    summary: `Verification could not run: ${message}`,
    error: message
  }
}

export function buildVerifyReport(input: VerifyReportInput): VerifyReport {
  const checks: VerifyCheck[] = []
  const page = input.page

  if (page.loaded && !page.loadError) {
    checks.push({
      name: 'load',
      status: 'passed',
      detail: `Loaded ${page.title ? `"${page.title}"` : input.url ?? 'the app'}`
    })
  } else {
    checks.push({
      name: 'load',
      status: 'failed',
      detail: page.loadError || 'The page did not finish loading.'
    })
  }

  if (page.textLength > 0) {
    checks.push({
      name: 'content',
      status: 'passed',
      detail: `Rendered ${page.textLength} characters of visible text (${page.elementCount} elements).`
    })
  } else {
    checks.push({
      name: 'content',
      status: 'failed',
      detail: 'The page rendered no visible text.'
    })
  }

  if (page.interactionError) {
    checks.push({
      name: 'interaction',
      status: 'failed',
      detail: page.interactionError
    })
  } else if (page.interaction) {
    checks.push({
      name: 'interaction',
      status: 'passed',
      detail: `Clicked "${page.interaction}" without a page error.`
    })
  } else {
    checks.push({
      name: 'interaction',
      status: 'skipped',
      detail: 'No safe primary button or link was found to click.'
    })
  }

  checks.push(
    input.consoleErrors.length
      ? {
          name: 'console',
          status: 'failed',
          detail: `${input.consoleErrors.length} console error(s) captured.`
        }
      : { name: 'console', status: 'passed', detail: 'No console errors.' }
  )

  checks.push(
    input.failedRequests.length
      ? {
          name: 'requests',
          status: 'failed',
          detail: `${input.failedRequests.length} failed request(s) on the app origin.`
        }
      : { name: 'requests', status: 'passed', detail: 'No failed requests on the app origin.' }
  )

  const failed = checks.some((check) => check.status === 'failed')
  const status = input.error ? 'error' : failed ? 'failed' : 'passed'
  const report: VerifyReport = {
    id: input.id,
    status,
    url: input.url,
    recipe: input.recipe,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt ?? Date.now(),
    checks,
    consoleErrors: [...input.consoleErrors],
    failedRequests: [...input.failedRequests],
    screenshots: [...input.screenshots],
    summary: '',
    error: input.error ?? null,
    ...(input.audit ? { audit: input.audit } : {})
  }
  report.summary = summarizeVerifyReport(report)
  return report
}

export function summarizeVerifyReport(report: VerifyReport): string {
  switch (report.status) {
    case 'running':
      return 'Verification is running.'
    case 'skipped':
      return report.summary || report.checks[0]?.detail || 'Verification skipped.'
    case 'passed':
      return `Verified ${report.url ?? 'the app'} in a headless browser (${report.checks.length} checks passed).`
    case 'failed': {
      const failed = report.checks.filter((check) => check.status === 'failed').map((check) => check.name)
      return `Verification failed${failed.length ? `: ${failed.join(', ')}` : ''}.`
    }
    case 'error':
      return `Verification could not run${report.error ? `: ${report.error}` : '.'}`
  }
}

function clip(text: string, cap: number): string {
  const clean = text.trim()
  if (clean.length <= cap) return clean
  return `${clean.slice(0, cap - 1).trimEnd()}…`
}

export function formatVerifyFeedback(report: VerifyReport, stepLabel = ''): string {
  const lines: string[] = []
  const prefix = stepLabel ? `Verification for step ${stepLabel}` : 'Browser verification'
  lines.push(
    `${prefix} failed. Fix these problems in your worktree, keep the checks that passed working, then finish with a short summary of what you changed.`
  )
  lines.push('')
  if (report.url) lines.push(`App URL: ${report.url}`)
  if (report.recipe) lines.push(`Started with: ${report.recipe}`)
  const failedChecks = report.checks.filter((check) => check.status === 'failed')
  if (failedChecks.length) {
    lines.push('', 'Failed checks:')
    for (const check of failedChecks) lines.push(`- ${check.name}: ${clip(check.detail, 300)}`)
  }
  if (report.consoleErrors.length) {
    lines.push('', 'Console errors:')
    for (const error of report.consoleErrors.slice(0, 10)) lines.push(`- ${clip(error, 300)}`)
  }
  if (report.failedRequests.length) {
    lines.push('', 'Failed requests:')
    for (const request of report.failedRequests.slice(0, 10)) lines.push(`- ${clip(request, 300)}`)
  }
  if (report.screenshots.length) {
    lines.push('', `Screenshots captured: ${report.screenshots.join(', ')}`)
  }
  if (report.error) lines.push('', `Error: ${clip(report.error, 300)}`)
  return clip(lines.join('\n'), 4_000)
}
