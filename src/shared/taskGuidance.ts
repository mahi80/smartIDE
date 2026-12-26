import type { AcceptanceMatrix, TaskPoint } from './types.ts'

export type TaskScope = 'PoC' | 'Enterprise' | 'Unclear'

export function inferTaskScope(brief: string): TaskScope {
  const text = brief.replace(/```[\s\S]*?```/g, '').replace(/\*\*/g, '')
  const limited = /\b(?:production(?:[- ]ready| readiness| deployment)?|enterprise(?: features)?)\b[^.;\n]{0,24}\b(?:not (?:expected|required|needed)|out of scope|outside scope)\b/i
  const intent = text.split(/[;\n]|\.(?!\d)/).filter((line) => !limited.test(line))
    .join('\n').replace(/\b(?:no|not|without|non)[ -](?:an? )?(?:enterprise|production|poc|proof[- ]of[- ]concept|prototype|demo)\b/gi, '')
  const small = /\b(?:poc|proof[- ]of[- ]concept|prototype|hackathon|time[- ]boxed|working slice|technical interview|take[- ]home|demo only)\b/i.test(intent)
  const today = intent.split(/[,\n]|\bthen\b/i).filter((clause) => !/\b(?:later|future phase|eventually)\b/i.test(clause)).join('\n')
  const operations = [/\b(?:sla\b|slo\b|99\.\d+%)/i, /24\/7|on[- ]call/i, /disaster recovery|failover/i, /audit trail|compliance/i]
  const live = /\b(?:enterprise(?! (?:client|customer|company))|production[- ]ready|production (?:deployment|system|service|traffic|release|app|application)|(?:for|to|in) production|go[- ]live|multi[- ]tenant|regulated (?:workload|system))\b/i.test(today)
    || operations.filter((signal) => signal.test(today)).length >= 2
  if (small && live) return 'Unclear'
  if (live) return 'Enterprise'
  if (small || limited.test(text) || /\b(?:demo|demonstration|mvp)\b/i.test(intent)) return 'PoC'
  return 'Unclear'
}

const sensitive = /\b(?:privacy|sensitive|personal data|pii|credentials?|secrets?|permissions?|authoriz\w*|authenticat\w*|access control|tenant\w*|security|encrypt\w*)\b/i
const operational = /\b(?:audit\w*|rollback|recovery|availability|sla|slo|latency|throughput|retention|compliance|failover|resilien\w*)\b/i

export function prioritizeTask(points: TaskPoint[], scope: TaskScope): TaskPoint[] {
  function rank(point: TaskPoint) {
    if (sensitive.test(point.text)) return 0
    if (scope === 'Enterprise' && operational.test(point.text)) return 1
    if (point.behavior) return 2
    if (/\b(?:must|shall|never|do not|required)\b/i.test(point.text)) return 3
    return 4
  }
  return [...points].sort((a, b) => Number(!!a.design) - Number(!!b.design) || rank(a) - rank(b))
}

export function decisionQuestion(text: string, scope: TaskScope): string {
  const live = scope === 'Enterprise'
  if (sensitive.test(text)) return live
    ? 'Who can access this data, and how will you test denial and audit access across roles?'
    : 'Can you use sample data, keep secrets out of logs and show one denied request?'
  if (/\b(?:uncertainty|insufficient|unsuccessful)\b/i.test(text)) return 'How will you distinguish too little evidence from a failed run, and show both outcomes?'
  if (/\b(?:qualifications?|qualifiers?|assess what)\b/i.test(text)) return 'When does an example support only part of a claim? Which limits must the answer explain?'
  if (/\b(?:critical\w*|counterevidence|unsupported|contradict\w*|conflicting)\b/i.test(text)) return live
    ? 'What blocks an unsupported result, and who reviews conflicting evidence before release?'
    : 'Which counterexample would force the first answer to change, and how will you demonstrate that?'
  if (/\b(?:citations?|cite|provenance)\b/i.test(text)) return 'How will a reader trace one result back to its exact source and spot an invalid reference?'
  if (/\b(?:retriev\w*|search|rank\w*)\b/i.test(text)) return live
    ? 'How will you measure missed results, enforce access limits and handle a search outage?'
    : 'Which sample input should find a known result, and what should happen if nothing matches?'
  if (/\b(?:latency|throughput|performance|sla|slo)\b/i.test(text)) return 'What load and response time will you measure, and what result would fail this check?'
  if (/\b(?:audit\w*|retention|compliance)\b/i.test(text)) return 'What must be recorded, who may inspect it and when should it be deleted?'
  if (/\b(?:must not|never|do not|outside scope|prohibited)\b/i.test(text)) return 'What guard prevents this from happening, and what negative test will prove it?'
  if (live) return 'Who owns this behavior, how will they detect failure, and how can they roll it back safely?'
  if (scope === 'PoC') return 'What is the smallest working example you can show, and which shortcut will you disclose?'
  return 'Is this a demo or a production commitment? What observable result would satisfy this line?'
}

export function nextAcceptanceRow(matrix: AcceptanceMatrix | null) {
  const rows = matrix?.requirements ?? []
  return rows.find((row) => row.status === 'failed') ?? rows.find((row) => row.orphan) ??
    rows.find((row) => row.status !== 'verified')
}

export function acceptanceStep(matrix: AcceptanceMatrix | null, dirty: boolean, scope: TaskScope) {
  if (dirty) return 'Save the design before checking acceptance.'
  if (!matrix) return 'Check acceptance against the saved design.'
  const rows = matrix.requirements
  if (!rows.length) return 'Add a numbered acceptance criterion and a repeatable check.'
  const next = nextAcceptanceRow(matrix)
  const count = `${rows.filter((row) => !row.orphan && row.status === 'verified').length}/${rows.length} verified`
  if (!next) return `${count} in Acceptance. ${scope === 'Enterprise' ? 'Confirm release approval and rollback readiness.' : 'Replay the working path and explain remaining limits.'}`
  const action = next.orphan ? 'Reconcile the missing design reference' : next.status === 'failed' ? 'Inspect the recorded failure and rerun the check' :
    next.status === 'uncovered' ? 'Link an implementation step' : ['pending', 'in_progress'].includes(next.status) ? 'Check build progress' : 'Review the evidence and verify the result'
  return `${count} in Acceptance. ${action} for ${next.requirementId}.`
}
