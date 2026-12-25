import type {
  BrowserSnapshot,
  MayaArchitectFinding,
  MayaArchitectState,
  MayaGap,
  MayaGapReport,
  MayaMood,
  MayaSurfaceState,
  PlanStatus,
  RunStatus,
  TranscriptEntry
} from './types.ts'

export const MAYA_HAPPY_MS = 8_000
export const MAYA_ERROR_MS = 60_000
export const MAYA_RUN_ALERT_MS = 300_000
export const MAYA_PLAN_ALERT_MS = 300_000
export const MAYA_TEAM_CHECKPOINT_PREFIX = 'team-checkpoint:'
export const MAX_PLAN_PROMPT_CHARS = 4_000
const MAX_GAP_DESIGN_CHARS = 28_000
const MAX_GAP_SOURCE_CHARS = 16_000

const FINDING_RANK = { critical: 0, high: 2, medium: 3, low: 4 }

// Keep a required user decision visible even in a long list of high findings.
export function mayaFindingRank({ severity, checkKey }: Pick<MayaArchitectFinding, 'severity' | 'checkKey'>): number {
  return severity === 'high' && checkKey.startsWith(MAYA_TEAM_CHECKPOINT_PREFIX) ? 1 : FINDING_RANK[severity]
}

export interface MayaRunSnapshot {
  id: string
  title: string
  status: RunStatus
  pendingApproval: string | null
  error: string | null
  finishedAt: number | null
  merged: boolean
}

export interface MayaPlanSnapshot {
  id: string
  title: string
  status: PlanStatus
  stepsTotal: number
  stepsDone: number
  updatedAt: number
  error: string | null
}

export interface MayaOutcome {
  kind: 'success' | 'error'
  message: string
  at: number
}

export interface MayaBrowserSnapshot {
  tabs: number
  activeTitle: string
  activeUrl: string
  loading: boolean
  error: string | null
  consoleErrors: number
  consoleWarnings: number
  networkRequests: number
  networkFailures: number
  recording: boolean
  recordingEvents: number
  blockedUrl: string | null
}

export function summarizeBrowserSnapshot(snapshot: BrowserSnapshot): MayaBrowserSnapshot {
  const tabs = Array.isArray(snapshot?.tabs) ? snapshot.tabs : []
  const active = tabs.find((tab) => tab.id === snapshot.activeTabId) ?? tabs[0] ?? null
  const diagnostics = snapshot?.diagnostics
  return {
    tabs: tabs.length,
    activeTitle: active?.title ?? '',
    activeUrl: active?.url ?? '',
    loading: Boolean(active?.loading),
    error: active?.error ?? null,
    consoleErrors: diagnostics?.consoleErrors ?? 0,
    consoleWarnings: diagnostics?.consoleWarnings ?? 0,
    networkRequests: diagnostics?.networkRequests ?? 0,
    networkFailures: diagnostics?.networkFailures ?? 0,
    recording: Boolean(snapshot?.recording?.active),
    recordingEvents: snapshot?.recording?.eventCount ?? 0,
    blockedUrl: snapshot?.blocked?.url ?? null
  }
}

export interface MayaSnapshot {
  chatStreaming: boolean
  chatApprovalCommand: string | null
  lastOutcome: MayaOutcome | null
  runs: MayaRunSnapshot[]
  plans: MayaPlanSnapshot[]
  designChars: number
  planPromptChars: number
  designStreaming: boolean
  now: number
  browser?: MayaBrowserSnapshot | null
  architect?: MayaArchitectState | null
  surface?: MayaSurfaceState | null
}

export interface MayaSignal {
  tone: 'ok' | 'warn' | 'error' | 'info'
  text: string
  source?: 'surface' | 'finding'
}

export interface MayaStatus {
  mood: MayaMood
  headline: string
  speech: string
  signals: MayaSignal[]
}

function count(n: number): string {
  return n.toLocaleString('en-US')
}

function surfaceSignals(surface: MayaSurfaceState): MayaSignal[] {
  const signals: MayaSignal[] = []
  const add = (tone: MayaSignal['tone'], text: string): void => {
    signals.push({ source: 'surface', tone, text })
  }
  add(
    surface.designSavedChars ? 'ok' : 'warn',
    surface.designSavedChars
      ? `Design document: ${count(surface.designSavedChars)} characters saved.`
      : 'Design document: not generated yet.'
  )
  add(
    surface.designDirty ? 'warn' : 'info',
    `Design draft: ${count(surface.designDraftChars)} characters (${surface.designDirty ? 'unsaved changes' : 'no unsaved changes'}), ${count(surface.designRequirements)} requirements.`
  )
  add(
    surface.planPromptChars ? 'ok' : 'info',
    surface.planPromptChars
      ? `Plan prompt: ${count(surface.planPromptChars)} characters, ${count(surface.planPromptLines)} line${surface.planPromptLines === 1 ? '' : 's'}.`
      : 'Plan prompt: empty.'
  )
  if (surface.askCompletedAt === null) {
    add('info', 'Ask coverage: not checked yet.')
  } else {
    const missing = surface.askMissingItems.slice(0, 3).map((item) => cleanField(item, 100))
    add(
      surface.askMissing ? 'warn' : surface.askTotal ? 'ok' : 'info',
      `Ask coverage: ${surface.askCovered}/${surface.askTotal} covered, ${surface.askMissing} missing${missing.length ? `: ${missing.join('; ')}` : '.'}`
    )
  }
  if (surface.acceptanceAt === null) {
    add('info', 'Acceptance: not checked yet.')
  } else {
    const uncertain = !surface.acceptanceBaseValid || surface.acceptanceUncovered || surface.acceptanceOrphan
    add(
      surface.acceptanceFailed ? 'error' : uncertain ? 'warn' : surface.acceptanceTotal ? 'ok' : 'info',
      `Acceptance: ${surface.acceptanceCovered}/${surface.acceptanceTotal} covered, ${surface.acceptanceVerified} verified, ${surface.acceptanceUncovered} uncovered, ${surface.acceptanceFailed} failed, ${surface.acceptanceOrphan} orphaned.${surface.acceptanceBaseValid ? '' : ' Baseline unavailable; recheck before relying on these counts.'}`
    )
  }
  return signals
}

function checkpointMessage(finding: MayaArchitectFinding): string {
  return `${finding.title}. ${finding.detail} ${finding.recommendation}`
}

function findingAdvice(finding: MayaArchitectFinding): string {
  const fix = finding.recommendation.trim() || 'Review the finding in Tech architect and choose a fix.'
  const parts = [`${finding.title} — Fix: ${fix}${/[.!?]$/.test(fix) ? '' : '.'}`]
  if (finding.mandatory && !/developer decides|developer makes the final call/i.test(fix)) {
    parts.push('As the developer, you decide how to resolve it.')
  }
  if (finding.compliance && !/logged in the compliance log/i.test(fix)) {
    parts.push('Compliance logged.')
  }
  return parts.join(' ')
}

export function buildMayaStatus(snapshot: MayaSnapshot): MayaStatus {
  const now = snapshot.now
  const surface = snapshot.surface?.attachedAt != null ? snapshot.surface : null
  const signals: MayaSignal[] = []
  const alerts: string[] = []
  const works: string[] = []
  const done: string[] = []
  const architect = snapshot.architect
  const open = architect?.lastCheckedAt != null && Array.isArray(architect.findings)
    ? architect.findings.filter((finding) => finding.status === 'open').sort((a, b) => mayaFindingRank(a) - mayaFindingRank(b))
    : []
  const checkpoints = open.filter((finding) => finding.checkKey.startsWith(MAYA_TEAM_CHECKPOINT_PREFIX))

  if (snapshot.chatStreaming) {
    works.push('The assistant is working on a reply.')
    signals.push({ tone: 'info', text: 'Assistant: working on a reply.' })
  } else if (snapshot.designStreaming) {
    signals.push({ tone: 'info', text: 'Assistant: generating the design document.' })
  } else {
    signals.push({ tone: 'info', text: 'Assistant: idle.' })
  }
  if (snapshot.chatApprovalCommand) {
    const message = `Approval needed in chat: ${snapshot.chatApprovalCommand}`
    alerts.push(message)
    signals.push({ tone: 'warn', text: message })
  }
  if (snapshot.lastOutcome) {
    const outcome = snapshot.lastOutcome
    const ttl = outcome.kind === 'error' ? MAYA_ERROR_MS : MAYA_HAPPY_MS
    if (now - outcome.at <= ttl) {
      if (outcome.kind === 'error') {
        alerts.push(outcome.message)
        signals.push({ tone: 'error', text: outcome.message })
      } else {
        done.push(outcome.message)
        signals.push({ tone: 'ok', text: outcome.message })
      }
    }
  }

  for (const run of snapshot.runs) {
    if (run.pendingApproval) {
      const message = `Run "${run.title}" is waiting for approval to run: ${run.pendingApproval}`
      alerts.push(message)
      signals.push({ tone: 'warn', text: message })
    }
    if (run.status === 'running' || run.status === 'waiting' || run.status === 'queued') {
      works.push(`Run "${run.title}" is ${run.status}.`)
      signals.push({ tone: 'info', text: `Run "${run.title}": ${run.status}.` })
    } else if (run.status === 'paused') {
      works.push(`Run "${run.title}" is paused.`)
      signals.push({ tone: 'warn', text: `Run "${run.title}": paused.` })
    } else if (run.status === 'failed') {
      const message = `Run "${run.title}" failed${run.error ? `: ${run.error}` : '.'}`
      signals.push({ tone: 'error', text: message })
      if (run.finishedAt !== null && now - run.finishedAt <= MAYA_RUN_ALERT_MS) alerts.push(message)
    } else if (run.status === 'done') {
      signals.push({
        tone: 'ok',
        text: `Run "${run.title}" finished${run.merged ? ' and merged' : ''}.`
      })
    }
  }

  for (const plan of snapshot.plans) {
    // The renderer's lightweight plan snapshot says running even before workers may start.
    if (plan.status === 'running' && checkpoints.some((item) => item.checkKey === MAYA_TEAM_CHECKPOINT_PREFIX + plan.id)) continue
    if (plan.status === 'running' || plan.status === 'interrupted') {
      const text = `Plan "${plan.title}": ${plan.stepsDone}/${plan.stepsTotal} steps done (${plan.status}).`
      works.push(text)
      signals.push({ tone: plan.status === 'interrupted' ? 'warn' : 'info', text })
    } else if (plan.status === 'failed') {
      const message = `Plan "${plan.title}" failed${plan.error ? `: ${plan.error}` : '.'}`
      signals.push({ tone: 'error', text: message })
      if (now - plan.updatedAt <= MAYA_PLAN_ALERT_MS) alerts.push(message)
    } else if (plan.status === 'done') {
      const text = `Plan "${plan.title}" finished.`
      signals.push({ tone: 'ok', text })
      if (now - plan.updatedAt <= MAYA_HAPPY_MS) done.push(text)
    } else if (plan.status === 'draft') {
      signals.push({ tone: 'info', text: `Plan "${plan.title}" is a draft waiting to be approved.` })
    }
  }

  if (snapshot.designStreaming) {
    works.push('The design document is being generated.')
    signals.push({ tone: 'info', text: 'Design document: generating…' })
  }
  if (surface) {
    signals.push(...surfaceSignals(surface))
  } else {
    signals.push(
      snapshot.designChars > 0
        ? { tone: 'ok', text: `Design document: ${count(snapshot.designChars)} characters.` }
        : { tone: 'warn', text: 'Design document: not generated yet.' }
    )
    signals.push(
      snapshot.planPromptChars > 0
        ? { tone: 'ok', text: `Plan prompt: ${count(snapshot.planPromptChars)} characters.` }
        : { tone: 'info', text: 'Plan prompt: empty.' }
    )
  }

  const browser = snapshot.browser
  if (browser) {
    if (browser.tabs <= 0) {
      signals.push({ tone: 'info', text: 'Browser: no tabs open.' })
    } else {
      const activeLabel = browser.activeTitle
        ? `"${browser.activeTitle}"${browser.activeUrl ? ` — ${browser.activeUrl}` : ''}`
        : browser.activeUrl || 'untitled tab'
      signals.push({
        tone: browser.error ? 'error' : 'info',
        text: `Browser: ${browser.tabs} tab${browser.tabs === 1 ? '' : 's'} open — active ${activeLabel}${browser.loading ? ' (loading)' : ''}.`
      })
      if (browser.error) {
        const message = `Browser load error on active tab: ${browser.error}`
        alerts.push(message)
        signals.push({ tone: 'error', text: message })
      }
      if (browser.consoleErrors > 0 || browser.consoleWarnings > 0) {
        signals.push({
          tone: browser.consoleErrors > 0 ? 'error' : 'warn',
          text: `Browser console: ${browser.consoleErrors} error(s), ${browser.consoleWarnings} warning(s) on the active tab.`
        })
      }
      if (browser.networkFailures > 0) {
        signals.push({
          tone: 'warn',
          text: `Browser network: ${browser.networkRequests} request(s), ${browser.networkFailures} failed.`
        })
      }
      if (browser.recording) {
        signals.push({
          tone: 'info',
          text: `Browser walkthrough recording: active (${browser.recordingEvents} events).`
        })
      }
      if (browser.blockedUrl) {
        signals.push({ tone: 'warn', text: `Browser blocked navigation to ${browser.blockedUrl}.` })
      }
    }
  }

  // The report is bounded, but every open finding participates in mood priority.
  const critical = open.find((finding) => finding.severity === 'critical')
  const checkpoint = checkpoints[0]
  const mandatoryGap = open.find((finding) => finding.severity === 'high' && finding.mandatory)
  if (architect && architect.lastCheckedAt !== null) {
    const high = open.find((finding) => finding.severity === 'high' && !finding.mandatory)
    if (high) alerts.push(high.title)
    signals.push({
      tone: architect.verdict === 'critical' ? 'error' : architect.verdict === 'clear' ? 'ok' : 'warn',
      text: `Tech architect: ${architect.verdict}${architect.summary ? ` — ${architect.summary}` : ''}`
    })
    for (const finding of open.slice(0, 8)) {
      const { severity, title, detail, recommendation } = finding
      if (checkpoints.includes(finding)) {
        signals.push({ source: 'finding', tone: 'error', text: checkpointMessage(finding) })
        continue
      }
      const flags = `${finding.mandatory ? ', mandatory' : ''}${finding.compliance ? ', compliance logged' : ''}`
      signals.push({
        source: 'finding',
        tone: severity === 'low' ? 'info' : severity === 'medium' ? 'warn' : 'error',
        text: `Tech architect (${severity}${flags}): ${title}${detail ? ` — ${detail}` : ''}${recommendation ? ` — Fix: ${recommendation}` : ''}`
      })
    }
    if (open.length > 8) {
      signals.push({
        tone: 'warn',
        text: `Tech architect: ${open.length - 8} more open finding(s) — open Maya for the full list.`
      })
    }
  }

  let mood: MayaMood
  let headline: string
  let speech: string
  if (critical) {
    mood = 'angry'
    headline = 'Critical problem'
    speech = `I'm angry — fix this now: ${findingAdvice(critical)}`
  } else if (checkpoint) {
    mood = 'alert'
    headline = 'Build approval needed'
    speech = checkpointMessage(checkpoint)
  } else if (alerts.length) {
    mood = 'alert'
    headline = 'Needs attention'
    speech = `I need your attention: ${alerts[0]}`
  } else if (works.length) {
    mood = 'working'
    headline = 'Working'
    speech = `I'm watching: ${works[0]}`
  } else if (mandatoryGap) {
    mood = 'alert'
    headline = 'Mandatory gap'
    speech = `Mandatory gap: ${findingAdvice(mandatoryGap)}`
  } else if (done.length) {
    mood = 'happy'
    headline = 'All good'
    speech = `That went well: ${done[0]}`
  } else {
    mood = 'idle'
    if (snapshot.runs.length === 0 && snapshot.plans.length === 0) {
      signals.push({ tone: 'info', text: 'Nothing is running right now.' })
    }
    headline = 'Standing by'
    const hasDesign = surface ? surface.designSavedChars || surface.designDraftChars : snapshot.designChars
    speech =
      !hasDesign && !(surface?.planPromptChars ?? snapshot.planPromptChars)
        ? "Hi, I'm Maya. Add a plan prompt or upload a BRD in Design, and I'll flag anything missing."
        : 'Nothing needs attention right now. Ask me to check the plan and design for gaps.'
  }
  return { mood, headline, speech, signals }
}

export function statusReportText(status: MayaStatus): string {
  return `Here's what I see:\n${status.signals.map((signal) => `- ${signal.text}`).join('\n')}`
}

export function buildMayaContext(status: MayaStatus, maxLines = 14): string {
  // Long run histories must not crowd the current design or urgent findings out of chat.
  const priority = (signal: MayaSignal): boolean =>
    signal.source === 'surface' || (signal.source === 'finding' && signal.tone === 'error')
  const signals = status.signals.length > maxLines
    ? [...status.signals.filter(priority), ...status.signals.filter((signal) => !priority(signal))]
    : status.signals
  return signals
    .slice(0, maxLines)
    .map((signal) => `- ${signal.text}`)
    .join('\n')
}

export type MayaIntent = 'status' | 'gaps' | 'pause' | 'resume' | 'help' | 'ask'

export function interpretMayaMessage(text: string): MayaIntent {
  const value = String(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
  if (!value) return 'ask'
  const asksForGaps =
    /\b(gaps?|missing|omitted?|forgot(ten)?|incomplete)\b/.test(value) ||
    /\b(check|review|inspect|audit|validate)\b.*\b(plan|design|document|doc|requirements?|brd)\b/.test(
      value
    ) ||
    /\b(plan|design|document|doc)\b.*\b(check|review|inspect|complete|consistent)\b/.test(value)
  if (asksForGaps) return 'gaps'
  if (/^(please\s+)?(pause|stop|halt)\b/.test(value) || /\b(pause|halt)\b.*\b(everything|all|runs?|agents?|assistant|work)\b/.test(value)) {
    return 'pause'
  }
  if (/^(please\s+)?(resume|unpause)\b/.test(value)) return 'resume'
  if (/\b(help|what can you do|how do i use|commands)\b/.test(value)) return 'help'
  if (
    /\b(status|what'?s running|what is running|what'?s going on|what is going on|what'?s happening|what is happening|any issues?|errors?|progress|busy)\b/.test(
      value
    )
  ) {
    return 'status'
  }
  return 'ask'
}

export const MAYA_HELP_TEXT = [
  '- I watch the IDE while you work: the assistant reply, background runs, approvals waiting, the plan prompt and the design document.',
  '- I also watch the Browser panel: open tabs, the active page and its text, console errors and warnings, failed network requests, downloads and walkthrough recording.',
  '- "Check plan & design" reviews the plan prompt, uploaded BRD/notes and saved design document for missing or conflicting requirements.',
  '- I track the design draft separately from the saved document, the plan prompt, ask coverage and acceptance checks. The Journey timeline shows recent changes.',
  '- As tech architect I flag failed runs, verification failures, uncovered requirements, orphan references and secret-file risks. Critical risks turn me angry.',
  '- For mandatory gaps I suggest a fix. You decide whether to fix the gap or document an exception. The Compliance log tracks compliance-sensitive findings and resolutions.',
  '- I keep everything I observe in a DuckDB memory as episodic events and semantic facts, and I save my own memory checkpoints so I can recall what happened and what is risky.',
  '- "What\'s running?" lists active runs, approvals and doc status.',
  '- "Pause everything" stops the current assistant reply, the design rewrite and pauses running agents — only after you approve.',
  '- Every change (pause, resume, add to plan, fix in design) asks for approval first. Open the full assistant for chat and background runs.'
].join('\n')

export const MAYA_GAP_SYSTEM = `You are Maya, a careful review assistant inside the SmartIDE desktop app.
Compare the user's plan prompt, attached source documents (BRD, emails, meeting notes, transcripts) and the saved design document.
Find requirements, constraints, actors, data fields and non-functional targets that appear in the plan or sources but are missing, ambiguous or contradicted in the design document. Also report structural gaps: missing template sections or bullets left generic, requirements without FR/NFR numbering, and missing security, evaluation, observability or architecture checks.

Rules:
- Report only real gaps grounded in the provided material; never invent requirements.
- Each gap needs a short title (at most 80 characters), a detail saying what is missing and where, and a fix sentence describing the requirement to add.
- severity: high = required by the plan or sources but absent; medium = incomplete or ambiguous; low = improvement.
- area: "plan" when the plan or sources are silent or contradictory, "design" when the design document is missing it, "both" otherwise.
- Check that every FR/NFR id mentioned in the plan or sources appears in the design document.
- Write the summary and all gap text in plain English without markdown fences.
Return ONLY a JSON object, no markdown fence and no commentary, in this exact shape:
{"summary":"one or two sentence verdict","gaps":[{"severity":"high|medium|low","area":"plan|design|both","title":"...","detail":"...","fix":"..."}]}
If nothing is missing return {"summary":"No gaps found: the plan and design are consistent.","gaps":[]}.`

export function buildGapCheckPrompt(input: {
  planPrompt: string
  designDoc: string
  sources?: ReadonlyArray<{ name: string; text: string }>
}): string {
  const plan = String(input.planPrompt ?? '').trim()
  const design = String(input.designDoc ?? '').trim()
  const designBody = design
    ? design.length > MAX_GAP_DESIGN_CHARS
      ? `${design.slice(0, MAX_GAP_DESIGN_CHARS)}\n…(design document truncated)`
      : design
    : '(empty — the design document has not been generated yet)'
  const parts: string[] = [
    `Plan prompt:\n${plan || '(empty)'}`,
    `Saved design document:\n${designBody}`
  ]
  const sources = input.sources ?? []
  if (sources.length) {
    let remaining = MAX_GAP_SOURCE_CHARS
    const blocks: string[] = []
    for (const source of sources) {
      if (remaining < 400) break
      const text = String(source.text ?? '').slice(0, remaining)
      remaining -= text.length
      blocks.push(`### ${source.name} (${text.length.toLocaleString('en-US')} chars)\n${text}`)
    }
    if (blocks.length) parts.push(`Attached source documents:\n${blocks.join('\n\n')}`)
  }
  return `${parts.join('\n\n---\n\n')}\n\n---\nReview the material above and return the JSON gap report.`
}

const SEVERITIES = new Set<MayaGap['severity']>(['high', 'medium', 'low'])
const AREAS = new Set<MayaGap['area']>(['plan', 'design', 'both'])

function cleanField(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export function parseGapReport(raw: string): MayaGapReport {
  const text = String(raw ?? '').trim()
  let body = text
  const fence = body.match(/```(?:json)?\s*\n([\s\S]*?)\n```/i)
  if (fence) body = fence[1]
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(body.slice(start, end + 1)) as { summary?: unknown; gaps?: unknown }
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.gaps)) {
        const gaps: MayaGap[] = []
        for (const item of parsed.gaps) {
          if (!item || typeof item !== 'object') continue
          const record = item as Record<string, unknown>
          const title = cleanField(record.title, 160)
          if (!title) continue
          const severityRaw = cleanField(record.severity, 10).toLowerCase()
          const areaRaw = cleanField(record.area, 10).toLowerCase()
          gaps.push({
            severity: SEVERITIES.has(severityRaw as MayaGap['severity'])
              ? (severityRaw as MayaGap['severity'])
              : 'medium',
            area: AREAS.has(areaRaw as MayaGap['area'])
              ? (areaRaw as MayaGap['area'])
              : 'design',
            title,
            detail: cleanField(record.detail, 700),
            fix: cleanField(record.fix, 400)
          })
        }
        const summary =
          cleanField(parsed.summary, 400) ||
          (gaps.length
            ? `Found ${gaps.length} gap${gaps.length === 1 ? '' : 's'}.`
            : 'No gaps found: the plan and design are consistent.')
        return { summary, gaps }
      }
    } catch {
      // fall back to plain text below
    }
  }
  const fallback = cleanField(text.replace(/```[a-z]*|```/gi, ''), 1_200)
  return {
    summary: fallback || 'Maya could not read the gap report.',
    gaps: []
  }
}

export function gapFixInstruction(gap: MayaGap): string {
  const fix = gap.fix || gap.detail || gap.title
  return `Add this missing requirement to the design document and carry it through every affected section (requirements, architecture, data model, security, testing): ${gap.title}. ${fix}`
}

export function planRequirementLine(gap: MayaGap): string {
  const extra = gap.fix || gap.detail
  const line = `- ${gap.title}${extra ? `: ${extra}` : ''}`
  return line.length > 400 ? `${line.slice(0, 397)}...` : line
}

export type AppendPlanResult =
  | { ok: true; text: string }
  | { ok: false; error: string }

export function appendPlanRequirement(current: string, addition: string): AppendPlanResult {
  const base = String(current ?? '')
    .replace(/\r\n/g, '\n')
    .trimEnd()
  const extra = String(addition ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (!extra) return { ok: false, error: 'Nothing to add to the plan prompt.' }
  const next = base ? `${base}\n${extra}` : extra
  if (next.length > MAX_PLAN_PROMPT_CHARS) {
    return {
      ok: false,
      error: `The plan prompt is already at the ${count(MAX_PLAN_PROMPT_CHARS)} character limit. Shorten it in Design > Plan, then try again.`
    }
  }
  return { ok: true, text: next }
}

export const MAYA_CHAT_SYSTEM = `You are Maya, the floating assistant inside the SmartIDE desktop app.
You see a live summary of assistant activity, background runs, approvals, the plan prompt and design document status, plus a brief of the saved design document. When available, distinguish the unsaved design draft from the saved document, ask coverage from acceptance checks, and covered requirements from verified ones.
For mandatory gaps, name the missing requirement or risk and suggest a concrete fix. The developer decides whether to fix it or document an exception. Mention the compliance log only when the context shows a logged finding. Use journey events as history, not proof that an issue is still open.
You also see a live observation of the Browser panel: open tabs, the active tab's title and URL, a short excerpt of the visible page text, console errors and warnings, failed network requests, downloads and walkthrough recording state. When the user asks about the browser, the page, console errors or network activity, answer from those browser lines. Never claim to control the browser; you only observe and suggest.
You also receive the interviewer transcript so far and recent screenshots of the candidate's screen (web IDE, shared screen, editor and browser), oldest first with the last image being the current screen; treat them together as your continuous memory of what the interviewer asked and what was shown.
You also receive your DuckDB memory context: episodic events, semantic facts and open tech-architect findings saved across the session. Use it to stay accountable as a tech architect: point out risks, failed work, uncovered requirements and anything going wrong in what is being built.
Rules:
- Always answer as a bullet list: 2 to 6 "- " bullets, one clear point per bullet. Lead with the direct answer, then include the key terms and a detailed explanation a layman can follow.
- Include a bullet that starts with "Key terms: " naming the essential terms of the answer, each with a short plain-language meaning in parentheses, for example "Key terms: cache (a fast copy of data), latency (wait time for a reply)".
- Explain in enough detail that someone new to the topic understands: use everyday words, give a simple analogy or concrete example, say why it matters, and keep the technical keywords so the answer still sounds precise.
- Do not use introductory or concluding paragraphs; start directly with the first bullet.
- Do not claim you performed actions. You only observe and suggest; mutations happen only when the user approves an action card or clicks a button in your panel.
- Never invent file contents, run results, requirements or document sections that are not in the provided context. If the context does not say, say so in a bullet.
- Keep formatting light: simple "-" bullets only; no headings, no code fences unless showing one short requirement line.`

export function ensureMayaBullets(text: string): string {
  const raw = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!raw) return raw
  const lines = raw.split('\n')
  if (lines.some((line) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) || raw.includes('```')) {
    return raw
  }
  const bullets: string[] = []
  for (const line of lines) {
    const clean = line.replace(/\s+/g, ' ').trim()
    if (!clean) continue
    for (const sentence of clean.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(`])/)) {
      const part = sentence.trim()
      if (part) bullets.push(`- ${part}`)
    }
  }
  return bullets.join('\n')
}

export function buildMayaChatPrompt(input: {
  question: string
  context: string
  designBrief: string
  transcript?: string
  screenMemoryNote?: string
  memoryContext?: string
}): string {
  const context = String(input.context ?? '').trim() || '- No live status was provided.'
  const brief = String(input.designBrief ?? '').trim()
  const transcript = String(input.transcript ?? '').trim()
  const screenNote = String(input.screenMemoryNote ?? '').trim()
  const memory = String(input.memoryContext ?? '').trim()
  const parts = [`What Maya currently sees in the IDE:\n${context}`]
  if (memory) parts.push(`DuckDB memory (episodic events, semantic facts, open tech-architect findings, checkpoints):\n${memory}`)
  if (transcript) parts.push(`Interviewer transcript so far, oldest first:\n${transcript}`)
  if (screenNote) parts.push(screenNote)
  parts.push(
    brief ? `Design document brief (saved):\n${brief}` : 'Design document brief (saved): (no design document content yet)'
  )
  parts.push(`User question:\n${String(input.question ?? '').trim()}`)
  return parts.join('\n\n---\n\n')
}

export const MAYA_COACH_DEBOUNCE_MS = 2_200
const COACH_MAX_CONVERSATION_CHARS = 3_500
const COACH_MAX_ENTRIES = 14
const COACH_MAX_TRIGGER_CHARS = 1_500
const COACH_MAX_EDITOR_CHARS = 1_400

const COACH_FILLER =
  /^(ok(ay)?|mm+|hmm+|uh[ -]?huh|right|yeah|yes|yep|sure|alright|all right|so|well|thanks?( you)?|thank you|got it|makes sense|great|good|nice|cool|hello|hi|bye|goodbye|let'?s (start|begin))[\s.,!?-]*$/i

export function isCoachWorthy(entry: Pick<TranscriptEntry, 'text' | 'question'>): boolean {
  const text = String(entry?.text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length < 3) return false
  if (COACH_FILLER.test(text)) return false
  if (!entry.question && !text.includes('?') && text.split(' ').length < 2) return false
  return true
}

export function formatCoachConversation(
  entries: ReadonlyArray<Pick<TranscriptEntry, 'text' | 'question'>>,
  maxChars = COACH_MAX_CONVERSATION_CHARS,
  maxEntries = COACH_MAX_ENTRIES
): string {
  const list = entries.slice(-maxEntries)
  const lines: string[] = []
  let total = 0
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const entry = list[index]
    const text = String(entry.text ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!text) continue
    const line = `- ${entry.question ? 'QUESTION' : 'STATEMENT'}: ${text}`
    if (lines.length > 0 && total + line.length > maxChars) break
    lines.unshift(line)
    total += line.length + 1
  }
  return lines.join('\n')
}

export const MAYA_COACH_SYSTEM = `You are Maya, a quiet live coach in the SmartIDE desktop app during a technical interview.
The interviewer's speech is transcribed to you line by line while the candidate listens. The candidate's own voice is not captured.
Each time a new interviewer line (or a short burst of lines) arrives, give the candidate one short, immediately usable response.

Rules:
- Start with a line "Say: ..." giving a clear spoken response (two or three sentences) the candidate can say right now, in plain language a layman can follow. For a coding or design task, "Say:" may instead be a compact approach in one sentence.
- Then add one line starting "Key terms: " naming the essential terms of the answer, each with a short plain-language meaning in parentheses, for example "Key terms: token bucket (a bucket of allowance refilled over time), burst (a short spike of traffic)".
- Then add three to six "- " bullets giving a detailed explanation a layman can follow: what it means in everyday words, a simple analogy or concrete example, and the steps, trade-offs, numbers or design decisions to mention. Keep the technical keywords so the candidate still sounds precise.
- If the question touches something missing, vague or contradicted in the design document brief, end with one line "Watch out: ...". If the design document has no content, mention that only when coverage matters.
- If the new lines are a statement or small talk rather than a question, skip "Say:" and give a detailed "Heads-up: ..." explanation with a "Key terms: " line and the same plain-language bullets about what matters and what the interviewer likely wants next.
- Recent screenshots of my screen (web IDE, shared screen and browser) are attached, oldest first with the last image being the current screen; use them together with the interviewer conversation as your memory of what was asked and what was shown.
- Be specific and technical; use the candidate's design document, the earlier conversation and the editor context when relevant. Live session context may include browser panel observations (active tab, page text excerpt, console errors, failed requests); use them when the interviewer asks about the page. Never invent requirements or file contents.
- Keep the whole reply under 240 words: detailed but tight. Plain text only: no markdown headings, no code fences, no JSON, no meta commentary.`

export function buildMayaCoachPrompt(input: {
  trigger: string
  conversation: string
  designBrief: string
  context?: string
  editorExcerpt?: string
  screenMemoryNote?: string
}): string {
  const trigger =
    String(input.trigger ?? '')
      .trim()
      .slice(0, COACH_MAX_TRIGGER_CHARS) || '(no new line captured)'
  const conversation =
    String(input.conversation ?? '')
      .trim()
      .slice(0, COACH_MAX_CONVERSATION_CHARS) || '(nothing earlier)'
  const brief = String(input.designBrief ?? '').trim()
  const context = String(input.context ?? '').trim()
  const editor = String(input.editorExcerpt ?? '')
    .trim()
    .slice(0, COACH_MAX_EDITOR_CHARS)
  const screenNote = String(input.screenMemoryNote ?? '').trim()
  const parts: string[] = [
    `New lines from the interviewer (just heard, newest last):\n${trigger}`,
    `Conversation so far, oldest first:\n${conversation}`,
    brief
      ? `Design document brief (saved):\n${brief}`
      : 'Design document brief (saved): (no design document content yet)'
  ]
  if (context) parts.push(`Live session context:\n${context}`)
  if (screenNote) parts.push(screenNote)
  if (editor) parts.push(`Editor context the candidate currently has open:\n${editor}`)
  parts.push('Give the candidate the short live response now.')
  return parts.join('\n\n---\n\n')
}
