import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { validateSubagent, type SubagentDef, type SubagentInput } from '../shared/workflowCore'

const BUILTIN_SUBAGENTS: SubagentDef[] = [
  {
    id: 'code-reviewer',
    name: 'Code Reviewer',
    description: 'Reviews changes for correctness, blast radius and guideline compliance.',
    instructions:
      'Act as a strict code reviewer. Inspect the diff and its callers before approving. Check correctness, blast radius on other modules, error handling, tests and repository conventions. Report findings ordered by severity with file paths and concrete fixes; do not rewrite working code unless asked.',
    provider: null,
    model: null,
    builtin: true
  },
  {
    id: 'test-engineer',
    name: 'Test Engineer',
    description: 'Writes and repairs automated tests for changed behavior.',
    instructions:
      'Act as a test engineer. Derive tests from the requirements and public behavior, cover edge cases and regressions, reuse the existing test framework and style, and run the test suite until it passes. Never weaken assertions to make a test green.',
    provider: null,
    model: null,
    builtin: true
  },
  {
    id: 'security-auditor',
    name: 'Security Auditor',
    description: 'Checks for injection, secret handling and authorization gaps.',
    instructions:
      'Act as a security auditor. Look for injection, unsafe command or path handling, secrets in code or logs, missing authorization and insecure defaults. Verify fixes with tests where practical and cite the exact lines you audited.',
    provider: null,
    model: null,
    builtin: true
  },
  {
    id: 'docs-writer',
    name: 'Docs Writer',
    description: 'Writes concise README, run instructions and API documentation.',
    instructions:
      'Act as a technical writer. Document only what exists in the repository: setup, run and test commands, configuration, and public APIs. Keep sections short, copy-pasteable and free of secrets.',
    provider: null,
    model: null,
    builtin: true
  },
  {
    id: 'debugger',
    name: 'Debugger',
    description: 'Finds root causes and applies minimal, verified fixes.',
    instructions:
      'Act as a debugger. Reproduce the problem first, form a hypothesis, inspect logs and code to confirm the root cause, then apply the smallest fix and verify it with the relevant test or command. Explain the cause and the fix briefly.',
    provider: null,
    model: null,
    builtin: true
  }
]

function storePath(): string {
  return join(app.getPath('userData'), 'subagents.json')
}

function readCustom(): SubagentDef[] {
  try {
    const parsed = JSON.parse(readFileSync(storePath(), 'utf8')) as unknown
    if (!Array.isArray(parsed)) return []
    const result: SubagentDef[] = []
    for (const item of parsed) {
      try {
        const def = validateSubagent(item as SubagentInput)
        if (!BUILTIN_SUBAGENTS.some((builtin) => builtin.id === def.id)) result.push(def)
      } catch {
        /* skip broken entry */
      }
    }
    return result
  } catch {
    return []
  }
}

function writeCustom(list: SubagentDef[]): void {
  const file = storePath()
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(list, null, 2), 'utf8')
}

export function listSubagents(): SubagentDef[] {
  return [...BUILTIN_SUBAGENTS.map((def) => ({ ...def })), ...readCustom()]
}

export function saveSubagent(input: SubagentInput): SubagentDef[] {
  const def = validateSubagent(input)
  const existing = readCustom()
  const index = existing.findIndex((item) => item.id === def.id)
  if (index >= 0) existing[index] = def
  else existing.push(def)
  writeCustom(existing)
  return listSubagents()
}

export function removeSubagent(id: string): SubagentDef[] {
  const clean = String(id ?? '').trim()
  if (BUILTIN_SUBAGENTS.some((def) => def.id === clean)) {
    throw new Error('Built-in subagents cannot be removed.')
  }
  const existing = readCustom()
  writeCustom(existing.filter((item) => item.id !== clean))
  return listSubagents()
}

export function findSubagent(nameOrId: string): SubagentDef | null {
  const wanted = String(nameOrId ?? '').trim().toLowerCase()
  if (!wanted) return null
  return (
    listSubagents().find(
      (def) => def.id === wanted || def.name.toLowerCase() === wanted
    ) ?? null
  )
}
