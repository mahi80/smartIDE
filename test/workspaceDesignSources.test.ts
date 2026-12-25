import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesignSource } from '../src/shared/types.ts'
import { workspaceDesignSources } from '../src/main/workspaceDesignSources.ts'

async function withTempDir(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'smartide-workspace-'))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('reads a referenced task file from the workspace case-insensitively', async () => {
  await withTempDir(async (root) => {
    await writeFile(
      join(root, 'TASK.md'),
      '# Claim investigator\n\nBuild an LLM system that retrieves evidence and cites abstracts.\n'
    )
    const sources = await workspaceDesignSources('can u check task.md from current', root)
    assert.equal(sources.length, 1)
    assert.equal(sources[0].name, 'TASK.md')
    assert.equal(sources[0].chars, sources[0].text.length)
    assert.match(sources[0].text, /retrieves evidence and cites abstracts/i)
  })
})

test('includes a root task brief automatically and referenced nested docs', async () => {
  await withTempDir(async (root) => {
    await writeFile(join(root, 'TASK.md'), '# Task brief\n\nActual requirements live here.\n')
    await mkdir(join(root, 'docs'))
    await writeFile(join(root, 'docs', 'notes.md'), 'Cite the abstract and passage.\n')
    const sources = await workspaceDesignSources('Follow docs/notes.md', root)
    assert.deepEqual(
      sources.map((source) => source.name),
      ['docs/notes.md', 'TASK.md']
    )
    const automatic = await workspaceDesignSources('Build the requested system.', root)
    assert.deepEqual(
      automatic.map((source) => source.name),
      ['TASK.md']
    )
  })
})

test('rejects paths outside the workspace and skips duplicates already attached', async () => {
  await withTempDir(async (root) => {
    await writeFile(join(root, 'task.md'), 'Task requirements.\n')
    const outsideDir = await mkdtemp(join(tmpdir(), 'smartide-outside-'))
    try {
      await writeFile(join(outsideDir, 'secret.md'), 'Do not read this.\n')
      const relative = join('..', outsideDir.split(/[\\/]/).pop() ?? 'outside', 'secret.md')
      const escape = await workspaceDesignSources(relative, root)
      assert.deepEqual(
        escape.map((source) => source.name),
        ['task.md']
      )
      const absolute = await workspaceDesignSources(join(outsideDir, 'secret.md'), root)
      assert.deepEqual(
        absolute.map((source) => source.name),
        ['task.md']
      )
    } finally {
      await rm(outsideDir, { recursive: true, force: true })
    }

    const attached: DesignSource = {
      id: 'src-1',
      name: 'task.md',
      text: 'Task requirements.',
      chars: 18,
      truncated: false,
      ocr: false
    }
    const deduped = await workspaceDesignSources('check task.md', root, [attached])
    assert.deepEqual(deduped, [])
  })
})

test('returns no workspace sources without a project root', async () => {
  assert.deepEqual(await workspaceDesignSources('check task.md', null), [])
  assert.deepEqual(await workspaceDesignSources('check task.md', undefined), [])
})
