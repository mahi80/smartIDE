export type TeamMode = 'business' | 'enterprise'
export type TeamRole =
  | 'fullstack' | 'ux' | 'frontend' | 'mobile' | 'backend' | 'database' | 'integration'
  | 'data' | 'ai' | 'security' | 'platform' | 'operations' | 'docs' | 'qa'

export const teamRoles: Record<TeamRole, { name: string; responsibility: string }> = {
  fullstack: {
    name: 'Application developer',
    responsibility: 'Build the complete user journey, from accessible screens to business rules, storage and error handling.'
  },
  ux: {
    name: 'Experience designer',
    responsibility: 'Map user journeys, simplify the wording and define accessibility, empty states and recovery steps.'
  },
  frontend: {
    name: 'Web developer',
    responsibility: 'Build responsive screens and check accessibility with keyboard navigation, readable contrast and clear feedback.'
  },
  mobile: {
    name: 'Mobile developer',
    responsibility: 'Build accessible phone and tablet flows and handle device permissions, interruptions and lost connections.'
  },
  backend: {
    name: 'Service developer',
    responsibility: 'Implement business rules and service interfaces, validate requests and enforce access and transaction boundaries.'
  },
  database: {
    name: 'Database specialist',
    responsibility: 'Design records, enforce integrity and retention rules, and plan safe migrations, backups and restores.'
  },
  integration: {
    name: 'Connected services specialist',
    responsibility: 'Connect external services, reconcile payments and handle failures and retries without duplicating actions.'
  },
  data: {
    name: 'Data specialist',
    responsibility: 'Trace sources, transform records and check data quality, completeness and reporting accuracy.'
  },
  ai: {
    name: 'AI specialist',
    responsibility: 'Build the AI workflow and run AI evaluation on representative cases for accuracy, bias, cost and safe fallback.'
  },
  security: {
    name: 'Privacy and access specialist',
    responsibility: 'Minimize sensitive data, define identity and access management (IAM) rules and verify least privilege and audit trails.'
  },
  platform: {
    name: 'Infrastructure and cost specialist',
    responsibility: 'Plan repeatable deployments and rollback, estimate running costs and set spending limits and alerts (FinOps).'
  },
  operations: {
    name: 'Reliability specialist',
    responsibility: 'Set service reliability targets (SRE), define monitoring and alerts, and document incident response and recovery.'
  },
  docs: {
    name: 'Documentation writer',
    responsibility: 'Explain setup, everyday tasks, troubleshooting and handover in plain language with worked examples.'
  },
  qa: {
    name: 'Independent quality reviewer',
    responsibility: 'Independently test the completed work against each outcome, including accessibility, failure paths and regressions. Report evidence and blockers without implementing fixes.'
  }
}

export interface DiscoveryBrief {
  summary: string
  questions: string[]
  suggestedAnswers?: string[]
  outcomes: string[]
  risks: string[]
  roles: TeamRole[]
  /** Present all items together for ONE explicit go/no-go after plan approval, before any worker runs. Empty skips this gate. */
  checkpoints: string[]
  parallel: number
}

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, limit).trimEnd()
}

function lines(value: unknown, count: number, length: number, required: string[] = []): string[] {
  const result = new Set(required)
  if (Array.isArray(value)) {
    for (const item of value) {
      if (result.size >= count) break
      const line = text(item, length)
      if (line) result.add(line)
    }
  }
  return [...result]
}

// Leave implementation choices to the team, not the business owner.
const technicalQuestion = /\b(stack|frameworks?|programming languages?|databases?|sql|nosql|react|vue|angular|node\.js|typescript|python|apis?|sdks?|kubernetes|docker|ci\/cd)\b/i
const maxBeforeQA = 9

function workers(value: unknown, required: Set<TeamRole>, web: boolean, server: boolean): TeamRole[] {
  const proposed = new Set<TeamRole>()
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string') continue
      const role = item.trim().toLowerCase() as TeamRole
      if (role !== 'qa' && Object.hasOwn(teamRoles, role)) proposed.add(role)
    }
  }

  // There are at most eight mandatory specialists. One fullstack worker can cover both surfaces.
  if (web && server) {
    const split = !proposed.has('fullstack') && (proposed.has('frontend') || proposed.has('backend'))
    if (split && required.size + 2 <= maxBeforeQA) required.add('frontend').add('backend')
    else required.add('fullstack')
  } else if (web || server) {
    required.add(proposed.has('fullstack') ? 'fullstack' : web ? 'frontend' : 'backend')
  } else if (!required.has('mobile')) {
    const builder = [...proposed].find(role => ['fullstack', 'frontend', 'backend', 'mobile'].includes(role))
    required.add(builder ?? 'fullstack')
  }

  // Reserve mandatory seats first. When crowded, prefer distinct skills over overlapping developers.
  const ordered = [...new Set([...proposed, ...required])]
  const selected = new Set(required)
  const combined = ordered.length > maxBeforeQA && required.has('fullstack')
  for (const role of proposed) {
    if (selected.size >= maxBeforeQA) break
    if (combined && (role === 'frontend' || role === 'backend')) continue
    selected.add(role)
  }
  return [...ordered.filter(role => selected.has(role)), 'qa']
}

export function normalizeDiscovery(raw: unknown, ask: string, mode: TeamMode): DiscoveryBrief {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid discovery brief.')
  const model = raw as Record<string, unknown>
  const summary = text(model.summary, 600)
  const outcomes = lines(model.outcomes, 5, 240)
  if (!summary) throw new Error('Discovery requires a summary.')
  if (!outcomes.length) throw new Error('Discovery requires at least one outcome.')

  const required = new Set<TeamRole>()
  const risks: string[] = []
  const checkpoints: string[] = []
  function safeguard(risk: string, approval: string, ...roles: TeamRole[]): void {
    risks.push(risk)
    checkpoints.push(approval)
    for (const role of roles) required.add(role)
  }

  // Do not staff explicitly excluded features such as “no login, no payments” on a local site.
  const scope = ask.replace(/\b(?:no|without)\s+(?:log[ -]?ins?|sign[ -]?in|payments?|hosting|cloud|backend|database)\b/gi, '')
  const sensitive = /\b(hospitals?|clinics?|clinical|health[ -]?care|medical|patients?|ehr|emr|hipaa|phi|pii|gdpr|regulated|sensitive|confidential|biometrics?)\b/i.test(scope)
    || /\b(personal|private|customer|health|financial|student|employee) (data|details|information|records?)\b/i.test(scope)
  const identity = /\b(identity|iam|log[ -]?ins?|sign[ -]?(?:in|up)|auth(?:entication|ori[sz]ation)?|oauth2?|sso|mfa|rbac|permissions?|access control|user accounts?|role[ -]based)\b/i.test(scope)
  const money = /\b(money|payments?|payroll|pay|billing|invoices?|checkout|stripe|paypal|refunds?|bank(?:s|ing)?|credit cards?|debit cards?|e-?commerce|financial transactions?)\b/i.test(scope)
  const infrastructure = /\b(cloud|aws|azure|gcp|infrastructure|hosting|deploy(?:ments?|ing)?|production|kubernetes|terraform|finops|spend(?:ing)?|paid services?|running costs?|budget cap)\b/i.test(scope)

  if (sensitive) safeguard(
    'Sensitive data could be exposed or kept too long.',
    'Approve what data may be used, who can see it and how long it is kept.', 'security', 'database'
  )
  if (identity) safeguard(
    'People could gain access beyond their duties.',
    'Approve who can sign in and what each group may do.', 'security'
  )
  if (money) safeguard(
    'Payment errors could cause incorrect or duplicate charges.',
    'Approve payment limits, refunds and who may authorize charges.', 'security', 'integration'
  )
  if (infrastructure) safeguard(
    'Hosting could exceed the budget or disrupt service.',
    'Approve the hosting location, spending cap and recovery plan.', 'platform', 'operations'
  )
  if (mode === 'enterprise') safeguard(
    'Unclear ownership could leave company requirements unmet.',
    'Confirm the accountable owner and company compliance requirements.', 'security', 'operations'
  )

  if (/\b(ai|artificial intelligence|machine learning|llms?|rag|gpt|chatbots?|embeddings?|generative models?)\b/i.test(scope)) required.add('ai')
  if (/\b(analytics|etl|data (?:quality|pipelines?|warehouse|engineering)|reporting)\b/i.test(scope)) required.add('data')
  if (/\b(databases?|sql|postgres(?:ql)?|mysql|sqlite)\b/i.test(scope)) required.add('database')
  if (/\b(integrations?|webhooks?|third[ -]party services?)\b/i.test(scope)) required.add('integration')
  if (/\b(ios|android|mobile apps?|mobile applications?|react native|flutter)\b/i.test(scope)) required.add('mobile')
  const web = /\b(web(?:sites?)?|landing page|static site|front[ -]?end|html|portal|dashboard)\b/i.test(scope)
  const server = sensitive || identity || money || /\b(apis?|back[ -]?end|server)\b/i.test(scope)
  const roles = workers(model.roles, required, web, server)
  const requested = typeof model.parallel === 'number' && Number.isFinite(model.parallel) ? Math.floor(model.parallel) : 1

  const questions: string[] = []
  const suggestedAnswers: string[] = []
  if (Array.isArray(model.questions)) {
    for (const item of model.questions) {
      const pair = item && typeof item === 'object' ? item as Record<string, unknown> : null
      const question = text(pair ? pair.question : item, 200)
      if (!question || technicalQuestion.test(question) || questions.includes(question)) continue
      questions.push(question)
      suggestedAnswers.push(text(pair?.suggestion, 240))
      if (questions.length === 4) break
    }
  }
  return {
    summary,
    questions,
    ...(suggestedAnswers.some(Boolean) ? { suggestedAnswers } : {}),
    outcomes,
    risks: lines(model.risks, 8, 200, risks),
    roles,
    checkpoints: lines(model.checkpoints, 8, 160, checkpoints),
    parallel: Math.max(1, Math.min(requested, roles.length - 1, checkpoints.length ? 2 : 4))
  }
}
