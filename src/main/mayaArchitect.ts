import type {
  AcceptanceWalkthrough,
  MayaArchitectFinding,
  MayaArchitectState,
  MayaArchitectVerdict,
  MayaFindingSeverity,
  PlanInfo,
  RunInfo
} from '../shared/types'
import { buildAcceptanceMatrix, parseDesignRequirements } from './acceptanceCore.ts'

export interface MayaFindingDraft {
  checkKey: string
  severity: MayaFindingSeverity
  title: string
  detail: string
  recommendation: string
  evidence?: string[]
}

export interface MayaAuditBrowser {
  consoleErrors?: number
  networkFailures?: number
}

export interface MayaAuditInput {
  root: string
  now: number
  designText: string
  plans: PlanInfo[]
  runs: RunInfo[]
  walkthroughs?: AcceptanceWalkthrough[]
  browser?: MayaAuditBrowser | null
}

const SEVERITY_RANK: Record<MayaFindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3
}

const SECRET_NAMES = new Set([
  '.env',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  'credentials.json',
  'service-account.json',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'license.json'
])
const SECRET_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'])
const SECRET_SAFE_SUFFIXES = ['.example', '.sample', '.template', '.dist', '.defaults']

export function isSecretPath(value: string): boolean {
  const path = String(value ?? '').replace(/\\/g, '/').trim()
  if (!path) return false
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (!name) return false
  if (SECRET_SAFE_SUFFIXES.some((suffix) => name.endsWith(suffix))) return false
  if (SECRET_NAMES.has(name)) return true
  if (name.startsWith('.env.')) return true
  if (name.startsWith('id_rsa.') && !name.endsWith('.pub')) return true
  const dot = name.lastIndexOf('.')
  return dot >= 0 && SECRET_EXTENSIONS.has(name.slice(dot))
}

const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/@]+)@/gi
const TOKEN_PATTERN =
  /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-or-v1-[A-Za-z0-9]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[0-9A-Z]{12,}|ASIA[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|AIza[0-9A-Za-z_-]{20,})\b/g
const BEARER_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi
const ASSIGNMENT_PATTERN =
  /\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|client[_-]?secret|password|passwd|pwd|authorization|private[_-]?key)\b(\s*["']?\s*[:=]\s*)(["'][^"']*["']|[^\s,;]+)/gi

export function sanitizeMemoryText(value: unknown, max = 600): string {
  let text = String(value ?? '')
  text = text.replace(URL_CREDENTIALS, '$1[redacted]@')
  text = text.replace(TOKEN_PATTERN, '[redacted]')
  text = text.replace(BEARER_PATTERN, '$1[redacted]')
  text = text.replace(ASSIGNMENT_PATTERN, '$1$2[redacted]')
  text = text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.java',
  '.kt',
  '.kts',
  '.scala',
  '.go',
  '.rs',
  '.rb',
  '.cs',
  '.php',
  '.swift',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.vue',
  '.svelte',
  '.dart',
  '.lua',
  '.m'
])

function isTestPath(value: string): boolean {
  const path = String(value ?? '').replace(/\\/g, '/').toLowerCase()
  if (!path) return false
  return (
    /(^|\/)(__tests__?|tests?|e2e|spec|specs)(\/|$)/.test(path) ||
    /\.(test|spec)\.[a-z0-9]+$/.test(path) ||
    /(^|\/)_test\.[a-z0-9]+$/.test(path) ||
    /(^|\/)test_[^/]+\.[a-z0-9]+$/.test(path) ||
    /(^|\/)[^/]+_test\.(go|rb|py)$/.test(path)
  )
}

function isCodePath(value: string): boolean {
  const path = String(value ?? '').replace(/\\/g, '/').toLowerCase()
  if (!path || isTestPath(path)) return false
  const dot = path.lastIndexOf('.')
  return dot >= 0 && CODE_EXTENSIONS.has(path.slice(dot))
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function clip(value: string, max: number): string {
  const clean = sanitizeMemoryText(value, 10_000)
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

export function auditWorkspace(input: MayaAuditInput): MayaFindingDraft[] {
  const drafts: MayaFindingDraft[] = []
  const plans = Array.isArray(input.plans) ? input.plans : []
  const runs = Array.isArray(input.runs) ? input.runs : []
  const walkthroughs = Array.isArray(input.walkthroughs) ? input.walkthroughs : []
  const designText = String(input.designText ?? '')
  const hasDesign = designText.trim().length > 0

  const secretHits: string[] = []
  for (const run of runs) {
    for (const file of run.changedFiles ?? []) {
      const path = String(file?.path ?? '').trim()
      if (path && isSecretPath(path)) {
        secretHits.push(`Run "${clip(run.title, 80)}" changed ${clip(path, 160)}`)
      }
    }
  }
  if (secretHits.length) {
    drafts.push({
      checkKey: 'secret-file-risk',
      severity: 'critical',
      title: 'Credential or key file changed by an agent run',
      detail: `${plural(secretHits.length, 'secret-risk file change')} detected: ${secretHits.slice(0, 6).join('; ')}${secretHits.length > 6 ? '; …' : ''}. File contents were not read.`,
      recommendation:
        'Stop and inspect the change immediately, revert it if a secret was written, and rotate any exposed key or token before continuing.',
      evidence: secretHits.slice(0, 12)
    })
  }

  for (const run of runs) {
    const title = clip(run.title || run.id, 120)
    if (run.status === 'failed') {
      drafts.push({
        checkKey: `run-failed:${run.id}`,
        severity: 'high',
        title: `Run "${title}" failed`,
        detail: clip(run.error || run.summary || 'The agent run ended in a failed state without an error message.', 500),
        recommendation: 'Read the failure output, fix the root cause, rerun the step and verify the result before moving on.',
        evidence: [run.id]
      })
    }
    const verification = run.verification
    if (verification && (verification.status === 'failed' || verification.status === 'error')) {
      drafts.push({
        checkKey: `run-verify:${run.id}`,
        severity: 'high',
        title: `Demo verification ${verification.status} for run "${title}"`,
        detail: clip(verification.summary || verification.error || 'The verification report ended in a failing state.', 500),
        recommendation: 'Fix the failing demo checks and rerun verification until the run is verified.',
        evidence: [run.id, ...(verification.checks ?? []).filter((check) => check.status === 'failed').map((check) => `${check.name}: ${check.detail ?? ''}`).slice(0, 6)]
      })
    }
  }

  for (const plan of plans) {
    const title = clip(plan.title || plan.id, 120)
    if (plan.status === 'failed') {
      drafts.push({
        checkKey: `plan-failed:${plan.id}`,
        severity: 'high',
        title: `Plan "${title}" failed`,
        detail: clip(plan.error || 'The plan ended in a failed state.', 500),
        recommendation: 'Review which step failed, fix the underlying issue and resume or rerun the plan.',
        evidence: [plan.id]
      })
    } else if (plan.status === 'interrupted') {
      drafts.push({
        checkKey: `plan-interrupted:${plan.id}`,
        severity: 'medium',
        title: `Plan "${title}" is interrupted`,
        detail: 'The plan stopped before completing every step.',
        recommendation: 'Inspect the interrupted step and resume or rerun the plan.',
        evidence: [plan.id]
      })
    }
    for (const step of plan.steps ?? []) {
      const label = clip(step.label || step.title || step.id, 100)
      if (step.gate?.status === 'failed') {
        const failedChecks = (step.gate.checks ?? []).filter((check) => check.status === 'failed')
        drafts.push({
          checkKey: `step-gate:${plan.id}:${step.id}`,
          severity: 'high',
          title: `Gate checks failed for step "${label}"`,
          detail: clip(
            failedChecks.length
              ? failedChecks.map((check) => `${check.name}: ${check.detail || 'failed'}`).join('; ')
              : step.gate.error || 'The step gate reported failure.',
            500
          ),
          recommendation: 'Fix the failing gate checks and rerun the step before marking it done.',
          evidence: [plan.id, step.id, ...failedChecks.map((check) => check.name).slice(0, 6)]
        })
      }
      if (step.status === 'failed') {
        drafts.push({
          checkKey: `step-failed:${plan.id}:${step.id}`,
          severity: 'high',
          title: `Plan step "${label}" failed`,
          detail: 'The step ended in a failed state.',
          recommendation: 'Open the step output, fix the cause and rerun the step.',
          evidence: [plan.id, step.id]
        })
      }
    }
  }

  const activePlans = plans.filter((plan) => plan.status !== 'cancelled')
  const activeRuns = runs.filter((run) => run.status !== 'cancelled')

  if (!hasDesign) {
    if (activePlans.length > 0 || activeRuns.length > 0) {
      drafts.push({
        checkKey: 'design-missing',
        severity: 'high',
        title: 'Work exists without a saved design document',
        detail: `${plural(activePlans.length, 'plan')} and ${plural(activeRuns.length, 'run')} exist, but the design document is empty.`,
        recommendation: 'Generate and save the design document so implementation can be traced back to requirements.',
        evidence: activePlans.slice(0, 4).map((plan) => clip(plan.title || plan.id, 100))
      })
    }
  } else {
    const requirements = parseDesignRequirements(designText)
    const matrix = buildAcceptanceMatrix(designText, activePlans, activeRuns, input.now, walkthroughs)
    const openRows = matrix.requirements.filter((row) => !row.orphan)

    if (requirements.length === 0 && designText.trim().length >= 120) {
      drafts.push({
        checkKey: 'design-no-requirements',
        severity: 'medium',
        title: 'Design document has no traceable requirements',
        detail: 'The saved design is substantial but contains no FR/NFR/SEC/EVAL requirement ids or requirement bullets.',
        recommendation: 'Add numbered requirements so plan steps and verification can be traced to them.',
        evidence: [clip(designText.trim().slice(0, 160), 160)]
      })
    }

    if (requirements.length > 0 && activePlans.length === 0 && activeRuns.length === 0) {
      drafts.push({
        checkKey: 'design-not-planned',
        severity: 'medium',
        title: 'Design requirements are not planned yet',
        detail: `The design defines ${plural(requirements.length, 'requirement')} but no plan or run covers them yet.`,
        recommendation: 'Generate a plan that maps every requirement to an implementation step.',
        evidence: requirements.slice(0, 6).map((requirement) => requirement.id)
      })
    }

    const stepsWithRequirements = activePlans.flatMap((plan) =>
      (plan.steps ?? []).filter((step) => (step.requirements ?? []).length > 0)
    )
    if (stepsWithRequirements.length > 0 && activePlans.some((plan) => (plan.steps ?? []).length > 0) && requirements.length > 0) {
      const uncovered = openRows.filter((row) => row.status === 'uncovered')
      if (uncovered.length) {
        drafts.push({
          checkKey: 'requirements-uncovered',
          severity: 'high',
          title:
            uncovered.length === requirements.length
              ? 'No design requirements are covered by plan steps'
              : `${plural(uncovered.length, 'design requirement')} not covered by plan steps`,
          detail: `Uncovered: ${uncovered.slice(0, 10).map((row) => row.requirementId).join(', ')}${uncovered.length > 10 ? ', …' : ''}.`,
          recommendation: 'Map every design requirement to at least one plan step and implementation run.',
          evidence: uncovered.slice(0, 20).map((row) => row.requirementId)
        })
      }
    }

    const orphans = matrix.requirements.filter((row) => row.orphan)
    if (orphans.length) {
      drafts.push({
        checkKey: 'orphan-requirements',
        severity: 'medium',
        title: 'Plan steps reference requirements missing from the design',
        detail: `Plan steps cite ${orphans.slice(0, 10).map((row) => row.requirementId).join(', ')}${orphans.length > 10 ? ', …' : ''}, but those ids are not in the saved design document.`,
        recommendation: 'Add the missing requirements to the design or correct the plan step references.',
        evidence: orphans.slice(0, 20).map((row) => row.requirementId)
      })
    }

    const failing = matrix.requirements.filter((row) => row.status === 'failed')
    if (failing.length) {
      drafts.push({
        checkKey: 'requirements-failing',
        severity: 'high',
        title: `${plural(failing.length, 'requirement')} failing implementation or verification`,
        detail: failing.slice(0, 8).map((row) => `${row.requirementId}: ${clip(row.citation, 120)}`).join(' | '),
        recommendation: 'Fix the failing steps, gates or verification checks until these requirements pass.',
        evidence: failing.slice(0, 20).map((row) => row.requirementId)
      })
    }
  }

  for (const run of runs) {
    if (run.status !== 'done') continue
    const changed = (run.changedFiles ?? []).map((file) => String(file?.path ?? '').trim()).filter(Boolean)
    if (!changed.length) continue
    if (changed.some((path) => isTestPath(path))) continue
    const codeFiles = changed.filter((path) => isCodePath(path))
    if (!codeFiles.length) continue
    drafts.push({
      checkKey: `tests-not-updated:${run.id}`,
      severity: 'medium',
      title: `Run "${clip(run.title || run.id, 100)}" changed code without tests`,
      detail: `Changed ${plural(codeFiles.length, 'code file')} (${codeFiles.slice(0, 5).join(', ')}${codeFiles.length > 5 ? ', …' : ''}) and no test file.`,
      recommendation: 'Add or update automated tests for the changed behavior and rerun verification.',
      evidence: codeFiles.slice(0, 12)
    })
  }

  const browser = input.browser
  if (browser && ((browser.consoleErrors ?? 0) > 0 || (browser.networkFailures ?? 0) > 0)) {
    const errors = browser.consoleErrors ?? 0
    const failures = browser.networkFailures ?? 0
    drafts.push({
      checkKey: 'browser-errors',
      severity: 'medium',
      title: 'Browser shows console errors or failed network requests',
      detail: `The active browser tab reports ${plural(errors, 'console error')} and ${plural(failures, 'failed network request')}.`,
      recommendation: 'Inspect the browser console and network panel, fix the underlying errors and retest the page.',
      evidence: [`consoleErrors=${errors}`, `networkFailures=${failures}`]
    })
  }

  return drafts.sort((a, b) => {
    const rank = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    return rank !== 0 ? rank : a.checkKey.localeCompare(b.checkKey)
  })
}

export function sortFindings(findings: ReadonlyArray<MayaArchitectFinding>): MayaArchitectFinding[] {
  return [...findings].sort((a, b) => {
    const rank = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    return rank !== 0 ? rank : b.updatedAt - a.updatedAt
  })
}

export function summarizeArchitect(
  findings: ReadonlyArray<MayaArchitectFinding>,
  lastCheckedAt: number | null
): MayaArchitectState {
  const open = sortFindings(findings.filter((finding) => finding.status === 'open'))
  const critical = open.filter((finding) => finding.severity === 'critical')
  const high = open.filter((finding) => finding.severity === 'high')
  let verdict: MayaArchitectVerdict = 'clear'
  let summary = 'No architect issues found. Build is aligned with the plan and design.'
  if (critical.length) {
    verdict = 'critical'
    summary = `${plural(critical.length, 'critical issue')} need immediate action: ${critical[0].title}.`
  } else if (high.length) {
    verdict = 'concern'
    summary = `${plural(high.length, 'high-priority issue')}: ${high[0].title}.`
  } else if (open.length) {
    verdict = 'watch'
    summary = `${plural(open.length, 'issue')} to watch: ${open[0].title}.`
  }
  return {
    verdict,
    summary,
    findings: open,
    openCount: open.length,
    lastCheckedAt
  }
}

export function emptyArchitectState(): MayaArchitectState {
  return {
    verdict: 'clear',
    summary: 'Maya has not audited this workspace yet.',
    findings: [],
    openCount: 0,
    lastCheckedAt: null
  }
}
