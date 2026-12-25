import type {
  AcceptanceWalkthrough,
  DesignAskCoverage,
  DesignAskItem,
  MayaArchitectFinding,
  MayaArchitectState,
  MayaArchitectVerdict,
  MayaFindingSeverity,
  MayaSurfaceSnapshot,
  PlanInfo,
  RunInfo
} from '../shared/types'
import { MAYA_TEAM_CHECKPOINT_PREFIX, mayaFindingRank } from '../shared/mayaCore.ts'
import { buildAcceptanceMatrix, parseDesignRequirements } from './acceptanceCore.ts'
import { sameRoot } from './projectScope.ts'

export interface MayaFindingDraft {
  checkKey: string
  severity: MayaFindingSeverity
  title: string
  detail: string
  recommendation: string
  evidence?: string[]
  mandatory?: boolean
  compliance?: boolean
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
  planPrompt?: string
  askCoverage?: DesignAskCoverage | null
  surface?: MayaSurfaceSnapshot | null
}

export const TEAM_CHECKPOINT_ACTION = 'Open Design → Final plan → Builds to approve or request changes.'

export function teamCheckpointState(plan: PlanInfo): 'waiting' | 'approved' | 'changes-requested' | null {
  if (!plan.delivery || !plan.team?.brief.checkpoints.length) return null
  // A request for changes can arrive on the same update that cancels the build.
  const decision = plan.delivery.teamDecision
  if (decision) return decision.approved ? 'approved' : 'changes-requested'
  return plan.status === 'running' ? 'waiting' : null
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
  /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-or-v1-[A-Za-z0-9]{8,}|sk-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AKIA[0-9A-Z]{12,}|ASIA[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|AIza[0-9A-Za-z_-]{20,})\b/g
const BEARER_PATTERN = /\b(Bearer\s+|Authorization\s*:\s*Basic\s+)[A-Za-z0-9._~+/-]+=*/gi
const ASSIGNMENT_PATTERN =
  /\b((?:[\w-]+[_-])?(?:api[_-]?key|(?:access|refresh|auth)?token|(?:client)?secret|password|passwd|pwd|authorization|private[_-]?key))\b(\s*["']?\s*[:=]\s*)("[^"]*"?|'[^']*'?|[^\s,;]+)/gi

export function sanitizeMemoryText(value: unknown, max = 600): string {
  let text = String(value ?? '')
  text = text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
  text = text.replace(/(--(?:password|token|api[-_]key|secret)\s+)("[^"]*"?|'[^']*'?|\S+)/gi, '$1[redacted]')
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

const REQUIREMENT_ID_PATTERN = /\b(?:FR|NFR|SEC|EVAL|REQ|INF)-\d+(?:\.\d+)*\b/gi

export function extractRequirementIds(text: string): string[] {
  const matches = String(text ?? '').match(REQUIREMENT_ID_PATTERN) ?? []
  return [...new Set(matches.map((id) => id.toUpperCase()))]
}

export const COMPLIANCE_SENSITIVE_PATTERN =
  /\b(?:security|secure|privacy|pii|phi|pci|gdpr|hipaa|soc\s?2|iso\s?27001|compliance|compliant|audit(?:ing|ed)?|audit\s+logs?|encrypt(?:ion|ed)?|redact(?:ion|ed)?|mask(?:ing|ed)?|secrets?|credentials?|passwords?|tokens?|auth(?:entication|orization)?|access\s+control|least\s+privilege|rbac|consent|retention|tamper(?:proof)?|fraud|kyc|aml|sanction|golden\s+(?:data\s?set|dataset)|held[- ]out|eval(?:uation|s)?|precision|recall|f1(?:\s+score)?|threshold|benchmark|calibration)\b/i

export function isComplianceSensitiveText(value: string): boolean {
  return COMPLIANCE_SENSITIVE_PATTERN.test(String(value ?? ''))
}

function isComplianceSensitiveId(id: string): boolean {
  return /^(?:SEC|EVAL)-/i.test(String(id ?? ''))
}

function isComplianceSensitiveAsk(item: DesignAskItem): boolean {
  const text = `${item.text} ${item.source}`
  return isComplianceSensitiveText(text) || extractRequirementIds(text).some(isComplianceSensitiveId)
}

// An absent renderer result isn't evidence that a previously reported gap was fixed.
export function surfaceCheckUnknown(key: string, surface?: MayaSurfaceSnapshot | null): boolean {
  switch (key) {
    case 'asks-missing': return !surface?.askCoverage
    case 'plan-prompt-requirements-missing': return typeof surface?.planPrompt !== 'string'
    case 'draft-removes-requirements': return typeof surface?.designDraft !== 'string'
    case 'draft-acceptance-gaps': return !surface?.acceptance?.baseValid
    default: return false
  }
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
      evidence: secretHits.slice(0, 12),
      mandatory: true,
      compliance: true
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
        evidence: [run.id],
        mandatory: true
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
        evidence: [run.id, ...(verification.checks ?? []).filter((check) => check.status === 'failed').map((check) => `${check.name}: ${check.detail ?? ''}`).slice(0, 6)],
        mandatory: true
      })
    }
  }

  for (const plan of plans) {
    const title = clip(plan.title || plan.id, 120)
    if (teamCheckpointState(plan) === 'waiting') {
      drafts.push({
        checkKey: MAYA_TEAM_CHECKPOINT_PREFIX + plan.id,
        severity: 'high',
        title: `Build ${plan.delivery!.buildNumber} needs your approval`,
        detail: 'Local setup is complete. No workers will start until you approve.',
        recommendation: TEAM_CHECKPOINT_ACTION,
        evidence: [plan.id],
        mandatory: true
      })
    }
    if (plan.status === 'failed') {
      drafts.push({
        checkKey: `plan-failed:${plan.id}`,
        severity: 'high',
        title: `Plan "${title}" failed`,
        detail: clip(plan.error || 'The plan ended in a failed state.', 500),
        recommendation: 'Review which step failed, fix the underlying issue and resume or rerun the plan.',
        evidence: [plan.id],
        mandatory: true
      })
    } else if (plan.status === 'interrupted') {
      drafts.push({
        checkKey: `plan-interrupted:${plan.id}`,
        severity: 'medium',
        title: `Plan "${title}" is interrupted`,
        detail: 'The plan stopped before completing every step.',
        recommendation: 'Inspect the interrupted step and resume or rerun the plan.',
        evidence: [plan.id],
        mandatory: true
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
          evidence: [plan.id, step.id, ...failedChecks.map((check) => check.name).slice(0, 6)],
          mandatory: true
        })
      }
      if (step.status === 'failed') {
        drafts.push({
          checkKey: `step-failed:${plan.id}:${step.id}`,
          severity: 'high',
          title: `Plan step "${label}" failed`,
          detail: 'The step ended in a failed state.',
          recommendation: 'Open the step output, fix the cause and rerun the step.',
          evidence: [plan.id, step.id],
          mandatory: true
        })
      }
    }
  }

  const activePlans = plans.filter((plan) => plan.status !== 'cancelled')
  const activeRuns = runs.filter((run) => run.status !== 'cancelled')
  const savedRequirements = hasDesign ? parseDesignRequirements(designText) : []
  const savedRequirementIds = new Set(savedRequirements.map((requirement) => requirement.id))
  const failedIds = new Set<string>()
  const uncoveredIds = new Set<string>()

  if (!hasDesign) {
    if (activePlans.length > 0 || activeRuns.length > 0) {
      drafts.push({
        checkKey: 'design-missing',
        severity: 'high',
        title: 'Work exists without a saved design document',
        detail: `${plural(activePlans.length, 'plan')} and ${plural(activeRuns.length, 'run')} exist, but the design document is empty.`,
        recommendation: 'Generate and save the design document so implementation can be traced back to requirements.',
        evidence: activePlans.slice(0, 4).map((plan) => clip(plan.title || plan.id, 100)),
        mandatory: true,
        compliance: true
      })
    }
  } else {
    const requirements = savedRequirements
    const matrix = buildAcceptanceMatrix(designText, activePlans, activeRuns, input.now, walkthroughs)
    const openRows = matrix.requirements.filter((row) => !row.orphan)
    for (const row of openRows) {
      if (row.status === 'failed') failedIds.add(row.requirementId)
      if (row.status === 'uncovered') uncoveredIds.add(row.requirementId)
    }

    if (requirements.length === 0 && designText.trim().length >= 120) {
      drafts.push({
        checkKey: 'design-no-requirements',
        severity: 'medium',
        title: 'Design document has no traceable requirements',
        detail: 'The saved design is substantial but contains no FR/NFR/SEC/EVAL requirement ids or requirement bullets.',
        recommendation: 'Add numbered requirements so plan steps and verification can be traced to them.',
        evidence: [`${designText.length} characters`],
        mandatory: true
      })
    }

    if (requirements.length > 0 && activePlans.length === 0 && activeRuns.length === 0) {
      drafts.push({
        checkKey: 'design-not-planned',
        severity: 'medium',
        title: 'Design requirements are not planned yet',
        detail: `The design defines ${plural(requirements.length, 'requirement')} but no plan or run covers them yet.`,
        recommendation: 'Generate a plan that maps every requirement to an implementation step.',
        evidence: requirements.slice(0, 6).map((requirement) => requirement.id),
        mandatory: true,
        compliance: requirements.some(({ id, text }) => isComplianceSensitiveId(id) || isComplianceSensitiveText(text))
      })
    }

    if ((activePlans.length || activeRuns.length) && requirements.length > 0) {
      const uncovered = openRows.filter((row) => row.status === 'uncovered')
      if (uncovered.length) {
        drafts.push({
          checkKey: 'requirements-uncovered',
          severity: 'high',
          title:
            uncovered.length === requirements.length
              ? 'No design requirements are covered by plan steps'
              : `${plural(uncovered.length, 'design requirement')} not covered by plan steps`,
          detail: `Uncovered: ${uncovered.slice(0, 10).map((row) => row.requirementId).join(', ')}${uncovered.length > 10 ? ', …' : ''}. Every design requirement is mandatory traceability; add plan steps or record an explicit descope decision.`,
          recommendation: 'Map every design requirement to at least one plan step and implementation run, or record why a requirement is intentionally out of scope (the developer decides).',
          evidence: uncovered.slice(0, 20).map((row) => row.requirementId),
          mandatory: true,
          compliance: true
        })
      }
    }

    const orphans = matrix.requirements.filter((row) => row.orphan)
    if (orphans.length) {
      drafts.push({
        checkKey: 'orphan-requirements',
        severity: 'high',
        title: 'Plan steps reference requirements missing from the design',
        detail: `Plan steps cite ${orphans.slice(0, 10).map((row) => row.requirementId).join(', ')}${orphans.length > 10 ? ', …' : ''}, but those ids are not in the saved design document. This is a mandatory traceability gap.`,
        recommendation: 'Add the missing requirements to the design or correct the plan step references; the developer decides which path to take.',
        evidence: orphans.slice(0, 20).map((row) => row.requirementId),
        mandatory: true,
        compliance: true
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
        evidence: failing.slice(0, 20).map((row) => row.requirementId),
        mandatory: true,
        compliance: true
      })
    }
  }

  const snapshot = input.surface
  const surface = snapshot && snapshot.ready !== false && !snapshot.busy &&
    (snapshot.root === undefined || sameRoot(snapshot.root, input.root)) ? snapshot : null
  const planPrompt = String(input.planPrompt ?? surface?.planPrompt ?? '')
  const askCoverage = input.askCoverage ?? surface?.askCoverage ?? null
  const missingAsks = [
    ...(askCoverage?.keyRequirements ?? []),
    ...(askCoverage?.requiredBehaviors ?? [])
  ].filter((item) => item && !item.covered)
  if (missingAsks.length) {
    const sensitiveAsks = missingAsks.filter((item) => isComplianceSensitiveAsk(item))
    const compliance = sensitiveAsks.length > 0
    drafts.push({
      checkKey: 'asks-missing',
      severity: 'high',
      title: `${plural(missingAsks.length, 'mandatory requirement')} missing from the design`,
      detail: `Missing from the design: ${missingAsks
        .slice(0, 8)
        .map((item) => {
          const flag = isComplianceSensitiveAsk(item) ? ' [compliance-sensitive]' : ''
          return `"${clip(item.text, 140)}" (from ${clip(item.source || 'plan', 80)})${flag}`
        })
        .join('; ')}${missingAsks.length > 8 ? '; …' : ''}.`,
      recommendation:
        'Add these missing asks to the design document, or record an explicit out-of-scope decision with a rationale in the plan prompt. This is mandatory; the developer decides whether to accept the gap.' +
        (compliance ? ' Compliance-sensitive items are logged in the compliance log.' : ''),
      evidence: missingAsks.slice(0, 12).map((item) => clip(item.text, 200)),
      mandatory: true,
      compliance
    })
  }
  const promptIds = extractRequirementIds(planPrompt)
  const missingPromptIds = promptIds.filter((id) => !savedRequirementIds.has(id))
  if (missingPromptIds.length) {
    const promptCompliance =
      missingPromptIds.some((id) => isComplianceSensitiveId(id)) ||
      isComplianceSensitiveText(planPrompt)
    drafts.push({
      checkKey: 'plan-prompt-requirements-missing',
      severity: 'high',
      title: `Plan prompt references ${missingPromptIds.slice(0, 6).join(', ')} missing from the design`,
      detail: `The plan prompt names ${plural(missingPromptIds.length, 'requirement id')} (${missingPromptIds.slice(0, 12).join(', ')}${missingPromptIds.length > 12 ? ', …' : ''}), but ${hasDesign ? 'the saved design document does not define them' : 'no design document is saved yet'}.`,
      recommendation:
        'Add these requirements to the design or correct the plan prompt before planning and building. This is mandatory; the developer decides how to resolve it.',
      evidence: missingPromptIds.slice(0, 20),
      mandatory: true,
      compliance: promptCompliance
    })
  }

  if (surface) {
    const draftText = surface.designDirty !== false && typeof surface.designDraft === 'string' ? surface.designDraft : null
    if (hasDesign && draftText !== null && draftText !== designText) {
      const draftIds = new Set(parseDesignRequirements(draftText).map((requirement) => requirement.id))
      const removed = savedRequirements
        .map((requirement) => requirement.id)
        .filter((id) => !draftIds.has(id))
      if (removed.length) {
        drafts.push({
          checkKey: 'draft-removes-requirements',
          severity: 'high',
          title: `Design draft drops ${removed.slice(0, 6).join(', ')} from the approved design`,
          detail: `The saved design defines ${removed.slice(0, 12).join(', ')}${removed.length > 12 ? ', …' : ''}, but the current unsaved draft no longer contains ${removed.length === 1 ? 'it' : 'them'}. The draft has digressed from the approved design.`,
          recommendation:
            'Restore the removed requirements in the draft, or explicitly descope them in the plan prompt with a rationale and save the design deliberately. This is mandatory; the developer makes the final call.',
          evidence: removed.slice(0, 20),
          mandatory: true,
          compliance: true
        })
      }
    }
    const surfaceAcceptance = surface.acceptance ?? null
    if (surfaceAcceptance?.baseValid && Array.isArray(surfaceAcceptance.rows)) {
      // Don't report a second alert for gaps already covered by the saved matrix.
      const draftRows = surfaceAcceptance.rows.filter((row) => {
        if (!row || row.orphan) return false
        if (row.status === 'failed') return !failedIds.has(row.requirementId)
        return row.status === 'uncovered' && !uncoveredIds.has(row.requirementId)
      })
      if (draftRows.length) {
        const compliance = draftRows.some(
          (row) =>
            row.kind === 'security' ||
            row.kind === 'evaluation' ||
            isComplianceSensitiveId(row.requirementId) ||
            isComplianceSensitiveText(row.text)
        )
        drafts.push({
          checkKey: 'draft-acceptance-gaps',
          severity: 'high',
          title: `${draftRows.length} draft acceptance ${draftRows.length === 1 ? 'criterion' : 'criteria'} uncovered or failing`,
          detail: `Draft criteria: ${draftRows
            .slice(0, 8)
            .map((row) => `${clip(row.requirementId, 60)} (${row.status})`)
            .join(' | ')}${draftRows.length > 8 ? ' | …' : ''}.`,
          recommendation:
            'Save the criteria and map each one to a plan step with verification, or remove criteria that are out of scope. This is mandatory; the developer decides.',
          evidence: draftRows.slice(0, 20).map((row) => `${row.requirementId}:${row.status}`),
          mandatory: true,
          compliance
        })
      }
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
      evidence: codeFiles.slice(0, 12),
      mandatory: true,
      compliance: true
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

  // Audit callers can consume these directly, before the memory store's redaction.
  for (const draft of drafts) {
    draft.checkKey = sanitizeMemoryText(draft.checkKey, 160)
    draft.detail = sanitizeMemoryText(draft.detail, 600)
    draft.evidence = draft.evidence?.map((item) => sanitizeMemoryText(item, 200))
  }
  return drafts.sort((a, b) => {
    const rank = mayaFindingRank(a) - mayaFindingRank(b)
    return rank !== 0 ? rank : a.checkKey.localeCompare(b.checkKey)
  })
}

export function sortFindings(findings: ReadonlyArray<MayaArchitectFinding>): MayaArchitectFinding[] {
  return [...findings].sort((a, b) => {
    const rank = mayaFindingRank(a) - mayaFindingRank(b)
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
    summary = high[0].checkKey.startsWith(MAYA_TEAM_CHECKPOINT_PREFIX)
      ? `${high[0].title}. ${high[0].recommendation}`
      : `${plural(high.length, 'high-priority issue')}: ${high[0].title}.`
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
