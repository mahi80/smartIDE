import type { ProjectTree } from './types'

export type TrackerAction = 'links' | 'lookup' | 'Git' | 'Jira' | 'Confluence'
export type WorkIntent = 'Explore' | 'Review code' | 'Review changes' | 'Fix a bug' | 'Add a feature' | 'Prepare delivery'
export type WorkRequest = { goal: string; intent: WorkIntent; tracker?: TrackerAction; key?: string }

export function workRequest(text: string): WorkRequest | null {
  const request = text.trim().replace(/^(?:maya[, ]+)?(?:(?:can|could|would) you )?(?:please )?/i, '')
  const create = request.match(/^(?:create|draft|make|write|publish) (?:an? )?(?:new )?(jira|confluence|github|gitlab|git) (?:issue|task|ticket|page)\b[\s:,-]*(?:(?:for|about|to) )?([\s\S]*)/i)
  if (create) {
    const tracker = /^jira$/i.test(create[1]) ? 'Jira' : /^confluence$/i.test(create[1]) ? 'Confluence' : 'Git'
    return { goal: create[2], tracker, intent: 'Add a feature' }
  }
  const pull = request.match(/^(?:pull|load|get|fetch|import|show|open|work on) (?:the )?(?:(?:jira|git|github|gitlab) )?(?:(?:issue|ticket|task) )?([a-z][\w]*-\d+|#\d+|\d+)[.?!]?$/i)
  if (pull) return { goal: '', intent: 'Add a feature', tracker: pull[1].includes('-') ? 'links' : 'lookup', key: pull[1].replace(/^#/, '').toUpperCase() }
  const review = request.match(/^review (?:the |my |this )?(changes|diff|code|repo(?:sitory)?)\b[\s:,-]*([\s\S]*)/i)
  if (review) return { intent: /^(changes|diff)$/i.test(review[1]) ? 'Review changes' : 'Review code', goal: review[2] }
  return null
}

export function projectOverview(tree: ProjectTree) {
  const files = tree.entries.filter((entry) => !entry.isDir)
  const labels: Record<string, string> = { ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', py: 'Python', java: 'Java', cs: 'C#', go: 'Go', rs: 'Rust', rb: 'Ruby', php: 'PHP', cpp: 'C++', kt: 'Kotlin' }
  const counts = new Map<string, number>()
  const starts: string[] = []
  let tests = 0
  for (const { name, relative } of files) {
    const lang = labels[name.match(/\.(\w+)$/)?.[1].toLowerCase() ?? '']
    if (typeof lang === 'string') counts.set(lang, (counts.get(lang) ?? 0) + 1)
    if (/(?:^|\/)(?:tests?\/|test_|__tests__\/)|[._](?:spec|test)\./i.test(relative)) tests++
    else if (/^(?:readme(?:\.md)?|package\.json|pyproject\.toml|go\.mod|cargo\.toml|pom\.xml|(?:main|app|index|server)\.\w+)$/i.test(name)) starts.push(relative)
  }
  const languages = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([label]) => label)
  const hints = starts.sort((a, b) => a.split('/').length - b.split('/').length).slice(0, 4)
  return { summary: [...languages, `${files.length} file${files.length === 1 ? '' : 's'} in view`, `${tests} possible test file${tests === 1 ? '' : 's'}`].join(' · '), hints }
}

export const workPrompts: Record<WorkIntent, string> = {
  Explore: 'Explain the entry points, architecture, data flow and how to run tests. Ask which outcome matters next.',
  'Review code': 'Review the sampled code for correctness, reliability, missed requirements and missing tests.',
  'Review changes': 'Review only the supplied diff for regressions and missing tests. Distinguish added lines from removed and context lines.',
  'Fix a bug': 'Trace likely causes. Ask for missing reproduction steps, expected versus actual behavior and suggest a failing regression test.',
  'Add a feature': 'Ask only unanswered questions about the user, outcome, constraints and acceptance checks. Identify affected modules and test cases.',
  'Prepare delivery': 'Identify visible gaps in testing, rollout and rollback. Separate unverified checks from failures. Do not certify release readiness.'
}
