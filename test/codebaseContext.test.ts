import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildCodebaseContext, codeTokens, queryTerms } from '../src/main/codebaseContext.ts'

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `smartide-${prefix}-`))
}

test('tokenizes identifiers and filters question stopwords', () => {
  const tokens = codeTokens('calculateTotal designChatRevise file_name')
  assert.ok(tokens.includes('calculate'))
  assert.ok(tokens.includes('total'))
  assert.ok(tokens.includes('calculatetotal'))
  assert.ok(tokens.includes('design'))
  const terms = queryTerms('How does calculateTotal work in the complete codebase?')
  assert.deepEqual(terms, ['calculate', 'total', 'calculatetotal'])
})

test('indexes the workspace, skips generated/secret files and cites exact lines', async () => {
  const dir = await tempDir('codebase')
  try {
    await mkdir(join(dir, 'src'), { recursive: true })
    await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true })
    await mkdir(join(dir, 'dist'), { recursive: true })
    await mkdir(join(dir, 'data'), { recursive: true })
    await writeFile(
      join(dir, 'src', 'cart.ts'),
      [
        'export interface CartItem { price: number; qty: number }',
        'export function calculateTotal(items: CartItem[]): number {',
        '  return items.reduce((sum, item) => sum + item.price * item.qty, 0)',
        '}',
        ''
      ].join('\n'),
      'utf8'
    )
    await writeFile(
      join(dir, 'src', 'checkout.ts'),
      [
        "import { calculateTotal } from './cart'",
        'export function checkout(items) {',
        '  return calculateTotal(items)',
        '}',
        ''
      ].join('\n'),
      'utf8'
    )
    await writeFile(join(dir, 'README.md'), '# Shop\n\nCart checkout sample.\n', 'utf8')
    await writeFile(join(dir, '.env'), 'SECRET_TOKEN=should-never-appear\n', 'utf8')
    await writeFile(join(dir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n', 'utf8')
    await writeFile(join(dir, 'dist', 'bundle.js'), 'console.log("generated")\n', 'utf8')
    await writeFile(join(dir, 'data', 'large.jsonl'), '{"a":1}\n'.repeat(80_000), 'utf8')

    const result = await buildCodebaseContext(dir, 'How is calculateTotal used during checkout?')
    assert.equal(result.root, dir)
    assert.ok(result.filesIndexed >= 3)
    assert.ok(result.filesSkipped >= 1)
    assert.ok(result.selectedPaths.includes('src/cart.ts'))
    assert.ok(result.selectedPaths.includes('src/checkout.ts'))
    assert.match(result.prompt, /## Complete workspace index/)
    assert.match(result.prompt, /src\/cart\.ts/)
    assert.match(result.prompt, /src\/checkout\.ts/)
    assert.match(result.prompt, /@@ src\/cart\.ts:\d+-\d+/)
    assert.match(result.prompt, /calculateTotal/)
    assert.match(result.prompt, /Large or data files present but not loaded/)
    assert.match(result.prompt, /data\/large\.jsonl/)
    assert.doesNotMatch(result.prompt, /SECRET_TOKEN/)
    assert.doesNotMatch(result.prompt, /should-never-appear/)
    assert.doesNotMatch(result.prompt, /node_modules/)
    assert.doesNotMatch(result.prompt, /bundle\.js/)
    assert.doesNotMatch(result.prompt, /console\.log/)
    assert.doesNotMatch(result.prompt, /dist\//)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('falls back to project entry files when no query term matches', async () => {
  const dir = await tempDir('codebase-fallback')
  try {
    await writeFile(join(dir, 'README.md'), '# Project\n\nOverview text.\n', 'utf8')
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'main.ts'), 'export const answer = 42\n', 'utf8')
    const result = await buildCodebaseContext(dir, 'zzzznonexistentterm')
    assert.ok(result.selectedPaths.length > 0)
    assert.match(result.prompt, /README\.md/)
    assert.match(result.prompt, /Overview text/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('returns an empty context when no workspace root is supplied', async () => {
  const none = await buildCodebaseContext(null, 'anything')
  assert.equal(none.filesIndexed, 0)
  assert.equal(none.prompt, '')
  const missing = await buildCodebaseContext(join(tmpdir(), 'smartide-does-not-exist-xyz'), 'q')
  assert.equal(missing.prompt, '')
})
