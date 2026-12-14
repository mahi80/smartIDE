// Pure rules shared by the chat tools and the live-session host. No Electron imports, so they unit test.

const CONTEXT_LINES = 3
const PREVIEW_LINES = 120

// Keys SmartIDE itself reads; approved commands and repo tools must not inherit them.
const PROVIDER_KEYS = new Set([
  'ANTHROPIC_API_KEY',
  'OPENROUTER_API_KEY',
  'GROQ_API_KEY',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITLAB_TOKEN',
  'GL_TOKEN',
  'SMARTIDE_PG_URL'
])

// A .git folder (or a worktree's .git pointer file) holds hooks and config that git executes.
// Segments are normalised the way Windows resolves them: "::$DATA"-style stream suffixes, trailing
// dots and spaces are dropped, and GIT~1 is the usual 8.3 short name of .git.
export function hasGitSegment(path: string): boolean {
  return path.split(/[\\/]+/).some((part) => {
    const name = part.split(':')[0].replace(/[. ]+$/, '').toLowerCase()
    return name === '.git' || /^git~\d+$/.test(name)
  })
}

export function commandEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(env)) {
    if (!PROVIDER_KEYS.has(key.toUpperCase())) result[key] = value
  }
  return result
}

// One hunk around the changed region: enough for a reviewer to see what an edit does.
export function editPreview(previous: string | null, next: string, maxLines = PREVIEW_LINES): string {
  const after = splitLines(next)
  if (previous === null) return cap(after.map((line) => `+ ${line}`), maxLines)

  const before = splitLines(previous)
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1
  let endBefore = before.length
  let endAfter = after.length
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore -= 1
    endAfter -= 1
  }
  if (start === endBefore && start === endAfter) return '(no changes)'

  const from = Math.max(0, start - CONTEXT_LINES)
  const to = Math.min(before.length, endBefore + CONTEXT_LINES)
  const lines: string[] = []
  if (from > 0) lines.push('  …')
  for (let i = from; i < start; i += 1) lines.push(`  ${before[i]}`)
  for (let i = start; i < endBefore; i += 1) lines.push(`- ${before[i]}`)
  for (let i = start; i < endAfter; i += 1) lines.push(`+ ${after[i]}`)
  for (let i = endBefore; i < to; i += 1) lines.push(`  ${before[i]}`)
  if (to < before.length) lines.push('  …')
  return cap(lines, maxLines)
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/)
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function cap(lines: string[], maxLines: number): string {
  if (lines.length <= maxLines) return lines.join('\n')
  return [...lines.slice(0, maxLines), `… ${lines.length - maxLines} more lines`].join('\n')
}
