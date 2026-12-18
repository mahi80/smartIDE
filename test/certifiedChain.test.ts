import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  certifyChainForRoot,
  certifyChainFromPackageJson,
  createCertifiedChainStats,
  detectPackageManager,
  formatCertifiedChainStats,
  isCertifiedChainEnabled,
  isCertifiedScriptText,
  isChainStillCertified,
  isTestFilePath,
  selectQuickCheck,
  shouldRunFullChainAtTurnEnd,
  shouldTriggerCertifiedChain
} from '../src/main/certifiedChain.ts'

const packageJson = (scripts: Record<string, string>) =>
  JSON.stringify({ name: 'fixture', scripts }, null, 2)

test('certify chain picks typecheck then test from package.json scripts', () => {
  const text = packageJson({
    typecheck: 'tsc --noEmit',
    'type-check': 'other',
    test: 'node --test "test/**/*.test.ts"',
    lint: 'eslint .'
  })
  const chain = certifyChainFromPackageJson('C:/repo', text, 'npm')
  assert.ok(chain)
  assert.equal(chain.root, 'C:/repo')
  assert.deepEqual(
    chain.steps.map((step) => [step.name, step.script, step.command]),
    [
      ['typecheck', 'typecheck', 'npm run typecheck'],
      ['test', 'test', 'npm run test']
    ]
  )
  assert.equal(chain.steps[1].targetPrefix, 'node --test')
})

test('certify chain derives a targeted node --test prefix and only for supported runners', () => {
  const nodeChain = certifyChainFromPackageJson(
    'C:/repo',
    packageJson({
      test: 'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test "test/**/*.test.ts"'
    }),
    'npm'
  )
  assert.equal(
    nodeChain?.steps[0].targetPrefix,
    'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test'
  )
  const vitestChain = certifyChainFromPackageJson(
    'C:/repo',
    packageJson({ test: 'vitest run' }),
    'npm'
  )
  assert.equal(vitestChain?.steps[0].targetPrefix, undefined)
})

test('certify chain supports fallback script names and package managers', () => {
  const text = packageJson({ 'type-check': 'tsc --noEmit' })
  const chain = certifyChainFromPackageJson('C:/repo', text, 'pnpm')
  assert.ok(chain)
  assert.deepEqual(
    chain.steps.map((step) => step.command),
    ['pnpm run type-check']
  )
  const testOnly = certifyChainFromPackageJson('C:/repo', packageJson({ test: 'vitest run' }), 'yarn')
  assert.deepEqual(
    testOnly?.steps.map((step) => step.command),
    ['yarn run test']
  )
})

test('certify chain rejects unsafe scripts, missing scripts and invalid package.json', () => {
  assert.equal(isCertifiedScriptText('tsc --noEmit'), true)
  assert.equal(isCertifiedScriptText('node --test "test/**/*.test.ts"'), true)
  assert.equal(isCertifiedScriptText('rm -rf / ; echo owned'), false)
  assert.equal(isCertifiedScriptText('rm -rf /'), false)
  assert.equal(isCertifiedScriptText('tsc && curl https://example.com'), false)
  assert.equal(isCertifiedScriptText('echo $(whoami)'), false)
  assert.equal(isCertifiedScriptText('   '), false)
  assert.equal(certifyChainFromPackageJson('C:/repo', packageJson({ test: 'rm -rf /' }), 'npm'), null)
  assert.equal(certifyChainFromPackageJson('C:/repo', packageJson({ lint: 'eslint .' }), 'npm'), null)
  assert.equal(certifyChainFromPackageJson('C:/repo', 'not json', 'npm'), null)
  const skippedUnsafeTypecheck = certifyChainFromPackageJson(
    'C:/repo',
    packageJson({ typecheck: 'tsc || true', test: 'vitest run' }),
    'npm'
  )
  assert.deepEqual(
    skippedUnsafeTypecheck?.steps.map((step) => step.name),
    ['test']
  )
})

test('quick check picks targeted test for test-only edits and typecheck otherwise', () => {
  const chain = certifyChainFromPackageJson(
    'C:/repo',
    packageJson({
      typecheck: 'tsc --noEmit',
      test: 'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test "test/**/*.test.ts"'
    }),
    'npm'
  )
  assert.ok(chain)
  assert.equal(isTestFilePath('test/decisionReuse.test.ts'), true)
  assert.equal(isTestFilePath('src/app.spec.tsx'), true)
  assert.equal(isTestFilePath('test/helpers.ts'), false)
  assert.equal(isTestFilePath('src/main/ideChat.ts'), false)

  assert.deepEqual(selectQuickCheck(chain, ['test/decisionReuse.test.ts']), {
    name: 'targeted-test',
    command:
      'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test test/decisionReuse.test.ts'
  })
  assert.deepEqual(selectQuickCheck(chain, ['src/main/ideChat.ts']), {
    name: 'typecheck',
    command: 'npm run typecheck'
  })
  assert.deepEqual(selectQuickCheck(chain, ['src/main/ideChat.ts', 'test/decisionReuse.test.ts']), {
    name: 'typecheck',
    command: 'npm run typecheck'
  })

  const noTypecheck = certifyChainFromPackageJson(
    'C:/repo',
    packageJson({ test: 'node --test "test/**/*.test.ts"' }),
    'npm'
  )
  assert.deepEqual(selectQuickCheck(noTypecheck!, ['test/a test.ts']), {
    name: 'targeted-test',
    command: 'node --test "test/a test.ts"'
  })
  assert.equal(selectQuickCheck(noTypecheck!, ['src/app.ts']), null)

  const unsupported = certifyChainFromPackageJson(
    'C:/repo',
    packageJson({ test: 'vitest run' }),
    'npm'
  )
  assert.equal(selectQuickCheck(unsupported!, ['test/app.test.ts']), null)
})

test('certify chain guards package.json changes with a fingerprint', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smartide-chain-'))
  try {
    await writeFile(
      join(dir, 'package.json'),
      packageJson({ typecheck: 'tsc --noEmit', test: 'node --test' }),
      'utf8'
    )
    await writeFile(join(dir, 'package-lock.json'), '{}', 'utf8')
    assert.equal(await detectPackageManager(dir), 'npm')
    const chain = await certifyChainForRoot(dir)
    assert.ok(chain)
    assert.equal(await isChainStillCertified(chain), true)

    await writeFile(
      join(dir, 'package.json'),
      packageJson({ typecheck: 'tsc --noEmit', test: 'node --test --test-reporter=spec' }),
      'utf8'
    )
    assert.equal(await isChainStillCertified(chain), false)

    await writeFile(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n', 'utf8')
    assert.equal(await detectPackageManager(dir), 'pnpm')
    const recertified = await certifyChainForRoot(dir)
    assert.equal(recertified?.packageManager, 'pnpm')
    assert.equal(recertified?.steps[0].command, 'pnpm run typecheck')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('certify chain triggers quick checks and a single turn-end full chain', () => {
  const base = {
    enabled: true,
    allowedMode: true,
    cancelRequested: false,
    edited: true,
    ranCommand: false,
    chainRuns: 0,
    maxChainRuns: 3
  }
  assert.equal(shouldTriggerCertifiedChain(base), true)
  assert.equal(shouldTriggerCertifiedChain({ ...base, edited: false }), false)
  assert.equal(shouldTriggerCertifiedChain({ ...base, ranCommand: true }), false)
  assert.equal(shouldTriggerCertifiedChain({ ...base, enabled: false }), false)
  assert.equal(shouldTriggerCertifiedChain({ ...base, allowedMode: false }), false)
  assert.equal(shouldTriggerCertifiedChain({ ...base, cancelRequested: true }), false)
  assert.equal(shouldTriggerCertifiedChain({ ...base, chainRuns: 3 }), false)

  const turnEnd = {
    enabled: true,
    allowedMode: true,
    cancelRequested: false,
    hasPendingEdits: true,
    fullRuns: 0,
    maxFullRuns: 1
  }
  assert.equal(shouldRunFullChainAtTurnEnd(turnEnd), true)
  assert.equal(shouldRunFullChainAtTurnEnd({ ...turnEnd, hasPendingEdits: false }), false)
  assert.equal(shouldRunFullChainAtTurnEnd({ ...turnEnd, fullRuns: 1 }), false)
  assert.equal(shouldRunFullChainAtTurnEnd({ ...turnEnd, enabled: false }), false)
  assert.equal(shouldRunFullChainAtTurnEnd({ ...turnEnd, allowedMode: false }), false)
  assert.equal(shouldRunFullChainAtTurnEnd({ ...turnEnd, cancelRequested: true }), false)
})

test('certify chain env toggle and stats format', () => {
  assert.equal(isCertifiedChainEnabled({}), true)
  assert.equal(isCertifiedChainEnabled({ SMARTIDE_CERTIFIED_CHAIN: '0' }), false)
  assert.equal(isCertifiedChainEnabled({ SMARTIDE_CERTIFIED_CHAIN: 'off' }), false)
  assert.equal(isCertifiedChainEnabled({ SMARTIDE_CERTIFIED_CHAIN: 'yes' }), true)
  const stats = createCertifiedChainStats()
  stats.runs = 3
  stats.quickRuns = 2
  stats.fullRuns = 1
  stats.steps = 4
  stats.failedSteps = 1
  stats.guardFallbacks = 1
  stats.skippedModelCommands = 2
  const line = formatCertifiedChainStats(stats)
  assert.match(line, /3 run\(s\) \(2 quick, 1 full\)/)
  assert.match(line, /3\/4 steps passed/)
  assert.match(line, /1 guard fallback/)
  assert.match(line, /2 model-driven skip/)
})
