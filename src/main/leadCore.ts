import type { RunInfo } from '../shared/types'

export const LEAD_REVIEW_DIRECTIVE = `Mode for this request: you are the team lead reviewing another agent's finished change inside the same Git worktree.
- Work only inside this worktree, exactly like a normal run: keep dependency and cache folders out of Git, never commit secrets, and run read-only git, tests, lint, typecheck and build commands directly.
- Start with the changed file list plus git diff against the base commit, then read enough surrounding code to judge the change properly.

Review checklist:
- ADRs and conventions: read the project's decision records and guides before judging — look in docs/adr/, adr/, docs/decisions/, architecture/, ARCHITECTURE.md, CONTRIBUTING.md, AGENTS.md and README. Follow accepted decisions exactly and flag anything that contradicts them.
- Blast radius: for every changed exported symbol, type, CLI flag, config key, event, IPC channel or database column, search the whole repo for callers, importers, tests, docs and serialized or persisted forms. Check API payloads, schemas and migrations, file formats, settings keys and environment variables the change could break.
- Impact on other code: shared helpers used elsewhere, error messages other code matches on, ordering or timing guarantees, and parallel agents' files that the change touches.
- Correctness and security: edge cases, error paths, concurrency, resource cleanup, injection, permissions and secrets.
- Tests and checks: touched behavior must stay covered; run the project's lint, typecheck and test commands and fix failures.

Then act as the lead: fix what you find directly in this worktree. Keep fixes minimal and in the project's style — do not restyle unrelated code, add speculative features or rewrite working code. If the change is already sound, leave it untouched.

Do not ask questions. Finish with this review summary (required format):
1. Verdict: approve — no changes / fixed — changes made / blocked — needs the author.
2. ADR and convention compliance: what you checked and any conflicts.
3. Blast radius: callers, configs, contracts and tests you checked and their state.
4. Fixes applied: file and one line each.
5. Residual risks or follow-ups.`

export interface LeadSubject {
  title: string
  task?: string | null
  goal?: string | null
  steps?: string[]
  changedFiles?: string[]
}

export function buildLeadReviewTask(subject: LeadSubject): string {
  const lines: string[] = [`Team lead review: ${subject.title}`, '']
  if (subject.goal) lines.push(`Goal: ${subject.goal}`, '')
  if (subject.task) lines.push(`The authoring agent was asked: ${subject.task}`, '')
  if (subject.steps?.length) {
    lines.push('Plan steps that produced this change:')
    for (const step of subject.steps.slice(0, 12)) lines.push(`- ${step}`)
    lines.push('')
  }
  if (subject.changedFiles?.length) {
    const head = subject.changedFiles.slice(0, 40)
    lines.push(`Changed files (${subject.changedFiles.length}):`)
    for (const file of head) lines.push(`- ${file}`)
    if (subject.changedFiles.length > head.length) {
      lines.push(`- … ${subject.changedFiles.length - head.length} more`)
    }
    lines.push('')
  }
  lines.push(
    'Review the change now. Read the ADRs and conventions first, check blast radius and the impact on the rest of the code, fix what violates the project rules, rerun the checks, and finish with the required review summary.'
  )
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function shouldAutoLeadReview(run: RunInfo): boolean {
  return run.status === 'done' && !run.leadReview && !run.planId && run.changedFiles.length > 0
}

export function leadRunTitle(title: string, max = 52): string {
  const text = `Team lead review — ${title}`.replace(/\s+/g, ' ').trim()
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}
