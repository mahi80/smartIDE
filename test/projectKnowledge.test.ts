import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  formatProjectMemoryForPrompt,
  listProjectMemory,
  loadProjectRules,
  loadWorkspaceRulesPrompt,
  rememberProject,
  removeProjectMemory
} from '../src/main/projectKnowledge.ts'

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `smartide-${prefix}-`))
}

test('workspace rules load AGENTS.md and .agent/rules files', async () => {
  const root = await tempDir('rules')
  try {
    await writeFile(join(root, 'AGENTS.md'), '# Root rules\nUse npm test.\n', 'utf8')
    await mkdir(join(root, '.agent', 'rules'), { recursive: true })
    await writeFile(join(root, '.agent', 'rules', 'AGENTS.md'), 'Agent rules apply.\n', 'utf8')
    await writeFile(join(root, '.agent', 'rules', 'style.md'), 'Use two spaces.\n', 'utf8')
    await writeFile(join(root, '.agent', 'rules', 'notes.txt'), 'ignored\n', 'utf8')
    await writeFile(join(root, '.agent', 'rules', 'empty.md'), '   \n', 'utf8')

    const files = await loadProjectRules([root])
    assert.deepEqual(
      files.map((file) => file.label),
      ['AGENTS.md', '.agent/rules/AGENTS.md', '.agent/rules/style.md']
    )

    const prompt = await loadWorkspaceRulesPrompt([root])
    assert.match(prompt, /## Project rules/)
    assert.match(prompt, /### AGENTS\.md/)
    assert.match(prompt, /Use npm test\./)
    assert.match(prompt, /### \.agent\/rules\/AGENTS\.md/)
    assert.match(prompt, /Agent rules apply\./)
    assert.match(prompt, /### \.agent\/rules\/style\.md/)
    assert.match(prompt, /Use two spaces\./)
    assert.doesNotMatch(prompt, /ignored/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace rules truncate oversized files and label multi-root rules', async () => {
  const rootA = await tempDir('rules-a')
  const rootB = await tempDir('rules-b')
  try {
    await writeFile(join(rootA, 'AGENTS.md'), 'A'.repeat(20_000), 'utf8')
    await writeFile(join(rootB, 'AGENTS.md'), 'Short B rule', 'utf8')
    const files = await loadProjectRules([rootA, rootB])
    assert.equal(files.length, 2)
    assert.equal(files[0].text.length, 12_000)
    assert.ok(files.every((file) => file.label.includes('/AGENTS.md')))
    assert.ok(files[1].label.endsWith('/AGENTS.md'))
    const prompt = await loadWorkspaceRulesPrompt([rootA, rootB])
    assert.match(prompt, /Short B rule/)
  } finally {
    await rm(rootA, { recursive: true, force: true })
    await rm(rootB, { recursive: true, force: true })
  }
})

test('project memory persists, dedupes, removes and formats for prompts', async () => {
  const base = await tempDir('memory-base')
  const root = await tempDir('memory-root')
  const other = await tempDir('memory-other')
  try {
    assert.equal(await formatProjectMemoryForPrompt(base, [root]), '')
    const empty = await loadWorkspaceRulesPrompt([root])
    assert.equal(empty, '')

    const decision = await rememberProject(base, root, {
      kind: 'decision',
      text: 'Use SQLite for local persistence.',
      source: 'user'
    })
    assert.equal(decision.kind, 'decision')
    assert.equal(decision.source, 'user')

    const command = await rememberProject(base, root, {
      kind: 'command',
      text: 'Run npm test before committing.',
      source: 'agent'
    })
    assert.equal(command.source, 'agent')

    const duplicate = await rememberProject(base, root, {
      kind: 'command',
      text: '  RUN npm   test before committing. ',
      source: 'agent'
    })
    assert.equal(duplicate.id, command.id)
    let entries = await listProjectMemory(base, root)
    assert.equal(entries.length, 2)

    await rememberProject(base, root, {
      kind: 'gotcha',
      text: 'Electron capturePage fails on hidden views.',
      source: 'agent'
    })
    await rememberProject(base, other, {
      kind: 'convention',
      text: 'Other project keeps its own memory.'
    })

    assert.equal((await listProjectMemory(base, root)).length, 3)
    assert.equal((await listProjectMemory(base, other)).length, 1)
    assert.equal(
      (await listProjectMemory(base, other))[0].text,
      'Other project keeps its own memory.'
    )

    const prompt = await formatProjectMemoryForPrompt(base, [root])
    assert.match(prompt, /## Project memory/)
    assert.match(prompt, /\[decision\] \(.+\) Use SQLite for local persistence\./)
    assert.match(prompt, /\[command\] \(.+\) Run npm test before committing\./)
    assert.match(prompt, /\[gotcha\] \(.+\) Electron capturePage fails/)

    const reloadedBase = base
    const persisted = await listProjectMemory(reloadedBase, root)
    assert.equal(persisted.length, 3)

    assert.equal(await removeProjectMemory(base, root, decision.id), true)
    assert.equal(await removeProjectMemory(base, root, decision.id), false)
    entries = await listProjectMemory(base, root)
    assert.equal(entries.length, 2)

    await assert.rejects(
      rememberProject(base, root, { kind: 'unknown', text: 'x' }),
      /Memory kind must be one of/
    )
    await assert.rejects(rememberProject(base, root, { kind: 'decision', text: '   ' }), /required/i)
    await assert.rejects(rememberProject('', root, { kind: 'decision', text: 'x' }), /project folder/i)
  } finally {
    await rm(base, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
    await rm(other, { recursive: true, force: true })
  }
})

test('project memory prompt caps long entries', async () => {
  const base = await tempDir('memory-cap-base')
  const root = await tempDir('memory-cap-root')
  try {
    for (let index = 0; index < 12; index += 1) {
      await rememberProject(base, root, {
        kind: 'gotcha',
        text: `Entry ${index} ${'x'.repeat(1_500)}`
      })
    }
    const prompt = await formatProjectMemoryForPrompt(base, [root])
    assert.ok(prompt.length <= 6_200)
    assert.match(prompt, /more project memory omitted/)
  } finally {
    await rm(base, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})
