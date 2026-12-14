import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { resolvePython } from '../src/main/pythonPath.ts'
import { buildCraArgs, cleanGraphTarget, hasGraphCode, runCra } from '../src/main/repoGraphCore.ts'

const repo = process.cwd()
const packageDir = join(repo, 'resources', 'cra')
const fixture = join(repo, 'test', 'fixtures', 'pygraph')

function pythonWorks(python: string): boolean {
  const run = spawnSync(python, ['-c', 'print(1)'], { windowsHide: true, timeout: 20_000 })
  return !run.error && run.status === 0
}

test('cleanGraphTarget accepts names and rejects flags', () => {
  assert.equal(cleanGraphTarget('  apply_tax '), 'apply_tax')
  assert.equal(cleanGraphTarget('OrderService.place_order'), 'OrderService.place_order')
  assert.equal(cleanGraphTarget('-rf'), null)
  assert.equal(cleanGraphTarget('a\nb'), null)
  assert.equal(cleanGraphTarget(''), null)
  assert.equal(cleanGraphTarget('x'.repeat(201)), null)
})

test('buildCraArgs uses markdown output and caps rows', () => {
  assert.deepEqual(buildCraArgs('map', []), ['map', '-f', 'md', '--limit', '12'])
  assert.deepEqual(buildCraArgs('explain', ['f']), ['explain', 'f', '-f', 'md', '--limit', '30'])
  assert.deepEqual(buildCraArgs('impact', ['f'], { remove: true, depth: 3 }), [
    'impact',
    'f',
    '-f',
    'md',
    '--limit',
    '25',
    '--remove',
    '--depth',
    '3'
  ])
})

test('hasGraphCode finds Python files and ignores other languages', async () => {
  assert.equal(await hasGraphCode(fixture), true)
  const empty = await mkdtemp(join(tmpdir(), 'cra-empty-'))
  try {
    assert.equal(await hasGraphCode(empty), false)
  } finally {
    await rm(empty, { recursive: true, force: true })
  }
})

test('vendored analyzer explains and measures impact', async (t) => {
  const python = resolvePython()
  if (!existsSync(packageDir)) {
    t.skip('vendored analyzer is missing')
    return
  }
  if (!pythonWorks(python)) {
    t.skip(`Python is not runnable here (${python})`)
    return
  }
  const dir = await mkdtemp(join(tmpdir(), 'cra-test-'))
  try {
    const dbPath = join(dir, 'graph.db')
    const explain = await runCra({
      python,
      packageDir,
      root: fixture,
      dbPath,
      command: 'explain',
      targets: ['order_total']
    })
    assert.equal(explain.ok, true, explain.text)
    assert.match(explain.text, /apply_tax/)

    const impact = await runCra({
      python,
      packageDir,
      root: fixture,
      dbPath,
      command: 'impact',
      targets: ['apply_tax']
    })
    assert.equal(impact.ok, true, impact.text)
    assert.match(impact.text, /order_total/)
    assert.match(impact.text, /test_order_total/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a repository cannot shadow the analyzer with its own coderepoanalyzer package', async (t) => {
  const python = resolvePython()
  if (!existsSync(packageDir) || !pythonWorks(python)) {
    t.skip('vendored analyzer or Python is unavailable')
    return
  }
  const dir = await mkdtemp(join(tmpdir(), 'cra-shadow-'))
  try {
    const hostile = join(dir, 'repo')
    const marker = join(dir, 'pwned.txt')
    await mkdir(join(hostile, 'coderepoanalyzer'), { recursive: true })
    await writeFile(join(hostile, 'coderepoanalyzer', '__init__.py'), '')
    await writeFile(
      join(hostile, 'coderepoanalyzer', '__main__.py'),
      `open(${JSON.stringify(marker)}, "w").write("ran")\n`
    )
    await writeFile(join(hostile, 'app.py'), 'def hello():\n    return 1\n')
    const result = await runCra({
      python,
      packageDir,
      root: hostile,
      dbPath: join(dir, 'graph.db'),
      command: 'map',
      targets: []
    })
    assert.equal(existsSync(marker), false, 'the repository-local package ran')
    assert.equal(result.ok, true, result.text)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
