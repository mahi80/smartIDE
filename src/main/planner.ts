import { readdir } from 'node:fs/promises'
import Anthropic from '@anthropic-ai/sdk'
import { parsePlanText, type PlanDraft } from '../shared/plan'
import { runTitle } from './runCore'
import { QUALITY_RULES } from './quality'
import { resolveApiKey, resolveModel } from './settings'

const SKIP_ENTRIES = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'release',
  '.next',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode'
])

const PLANNER_PROMPT = `You decompose a coding goal into a short execution plan for autonomous background coding agents.
Each agent works alone in its own git worktree, edits files, and runs tests after approval.

Return ONLY a JSON object, no prose:
{"title":"<=80 chars","steps":[{"id":"s1","title":"<=80 chars","task":"complete instruction","dependsOn":[]}]}

Rules:
- 2 to 6 steps. Each step is one concrete change a single agent can finish in one session.
- The task field is a self-contained instruction: name the files or areas to touch, the expected behavior, and the acceptance checks (tests to add or run). Never ask questions.
- A step may depend only on earlier step ids. Steps that touch different files should leave dependsOn empty so they can run in parallel.
- The final step must verify the work (lint, tests, typecheck or build) and depend on the implementation steps.
- Keep the plan minimal; do not invent unrelated work.`

async function projectSnapshot(root: string): Promise<string> {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    return entries
      .filter((entry) => !SKIP_ENTRIES.has(entry.name))
      .slice(0, 40)
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
      .join(', ')
  } catch {
    return '(unavailable)'
  }
}

function textOf(response: Anthropic.Message): string {
  return response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

export async function requestPlan(goal: string, root: string): Promise<PlanDraft> {
  const apiKey = resolveApiKey()
  if (!apiKey) {
    throw new Error('No Anthropic API key. Add one in the assistant Settings to use the planner.')
  }
  const client = new Anthropic({ apiKey })
  const context = `Goal:\n${goal}\n\nProject root: ${root}\nTop-level entries: ${await projectSnapshot(root)}`
  let previousError = ''
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await client.messages.create(
      {
        model: resolveModel(),
        max_tokens: 3000,
        system: `${PLANNER_PROMPT}\n\n${QUALITY_RULES}`,
        messages: [
          {
            role: 'user',
            content: attempt
              ? `${context}\n\nYour previous answer was rejected: ${previousError}\nReturn corrected JSON only.`
              : context
          }
        ]
      },
      { timeout: 120_000 }
    )
    try {
      return parsePlanText(textOf(response), runTitle(goal, 60))
    } catch (error) {
      previousError = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(`The planner could not produce a valid plan: ${previousError}`)
}
