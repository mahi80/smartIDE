import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

export interface CertifiedChainStep {
  name: 'typecheck' | 'test'
  script: string
  command: string
  targetPrefix?: string
}

export interface QuickCheck {
  name: 'typecheck' | 'targeted-test'
  command: string
}

export interface CertifiedChain {
  root: string
  packageManager: PackageManager
  fingerprint: string
  steps: CertifiedChainStep[]
}

export interface CertifiedChainTrigger {
  enabled: boolean
  allowedMode: boolean
  cancelRequested: boolean
  edited: boolean
  ranCommand: boolean
  chainRuns: number
  maxChainRuns: number
}

export interface FullChainTurnEndState {
  enabled: boolean
  allowedMode: boolean
  cancelRequested: boolean
  hasPendingEdits: boolean
  fullRuns: number
  maxFullRuns: number
}

export interface CertifiedChainStats {
  runs: number
  quickRuns: number
  fullRuns: number
  steps: number
  failedSteps: number
  guardFallbacks: number
  skippedModelCommands: number
  skippedCap: number
  noChain: number
}

const UNSAFE_SCRIPT_TEXT = /[\u0000-\u001f\u007f;&|><`$()!%\\]/
const MAX_SCRIPT_TEXT = 400
const CERTIFIED_RUNNERS = new Set([
  'tsc',
  'vitest',
  'jest',
  'mocha',
  'ava',
  'tap',
  'eslint',
  'prettier',
  'biome',
  'oxlint',
  'vue-tsc',
  'svelte-check',
  'playwright',
  'cypress',
  'nyc',
  'c8'
])

export function isCertifiedChainEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env.SMARTIDE_CERTIFIED_CHAIN ?? '')
    .trim()
    .toLowerCase()
  return !(raw === '0' || raw === 'off' || raw === 'false' || raw === 'no')
}

export function shouldTriggerCertifiedChain(trigger: CertifiedChainTrigger): boolean {
  return (
    trigger.enabled &&
    trigger.allowedMode &&
    !trigger.cancelRequested &&
    trigger.edited &&
    !trigger.ranCommand &&
    trigger.chainRuns < trigger.maxChainRuns
  )
}

export function shouldRunFullChainAtTurnEnd(state: FullChainTurnEndState): boolean {
  return (
    state.enabled &&
    state.allowedMode &&
    !state.cancelRequested &&
    state.hasPendingEdits &&
    state.fullRuns < state.maxFullRuns
  )
}

function nodeTestPrefix(scriptText: string): string | null {
  const tokens = scriptText.trim().split(/\s+/)
  if ((tokens[0] ?? '').toLowerCase() !== 'node') return null
  const testIndex = tokens.findIndex((token) => token === '--test')
  if (testIndex <= 0) return null
  if (!tokens.slice(1, testIndex).every((token) => token.startsWith('-'))) return null
  return tokens.slice(0, testIndex + 1).join(' ')
}

export function isCertifiedScriptText(text: unknown): boolean {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > MAX_SCRIPT_TEXT) return false
  if (UNSAFE_SCRIPT_TEXT.test(trimmed)) return false
  const tokens = trimmed.toLowerCase().split(/\s+/)
  let index = 0
  while (index < tokens.length && /^[a-z_][a-z0-9_]*=\S*$/.test(tokens[index])) index += 1
  const runner = tokens[index]
  if (!runner) return false
  if (runner === 'node') return tokens.includes('--test')
  return CERTIFIED_RUNNERS.has(runner)
}

export function isTestFilePath(rel: string): boolean {
  const normalized = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  return /(?:^|[._\s-])(?:test|spec)\.[cm]?[jt]sx?$/i.test(normalized)
}

function quoteShellPath(raw: string): string | null {
  const rel = raw.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!rel || rel.startsWith('/') || rel.split('/').includes('..')) return null
  if (/[\u0000-\u001f"'`$;&|<>]/.test(rel)) return null
  return /\s/.test(rel) ? `"${rel}"` : rel
}

export function selectQuickCheck(
  chain: CertifiedChain,
  editedRelPaths: string[]
): QuickCheck | null {
  const typeStep = chain.steps.find((step) => step.name === 'typecheck')
  const testStep = chain.steps.find((step) => step.name === 'test')
  const testFiles = editedRelPaths
    .filter(isTestFilePath)
    .map(quoteShellPath)
    .filter((path): path is string => path !== null)
  const targeted: QuickCheck | null =
    testStep?.targetPrefix && testFiles.length
      ? { name: 'targeted-test', command: `${testStep.targetPrefix} ${testFiles[0]}` }
      : null
  const allTestFiles = editedRelPaths.length > 0 && editedRelPaths.every(isTestFilePath)
  if (allTestFiles && targeted) return targeted
  if (typeStep) return { name: 'typecheck', command: typeStep.command }
  return targeted
}

function parsePackageJson(text: string): { scripts: Record<string, string> } | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rawScripts = (parsed as { scripts?: unknown }).scripts
    const scripts: Record<string, string> = {}
    if (rawScripts && typeof rawScripts === 'object' && !Array.isArray(rawScripts)) {
      for (const [name, value] of Object.entries(rawScripts as Record<string, unknown>)) {
        if (typeof value === 'string') scripts[name] = value
      }
    }
    return { scripts }
  } catch {
    return null
  }
}

function fingerprint(packageManager: PackageManager, packageJsonText: string): string {
  return createHash('sha256').update(`${packageManager}\n${packageJsonText}`).digest('hex')
}

function firstCertifiedScript(
  scripts: Record<string, string>,
  names: string[]
): { script: string; text: string } | null {
  for (const name of names) {
    const text = scripts[name]
    if (text !== undefined && isCertifiedScriptText(text)) return { script: name, text }
  }
  return null
}

export function certifyChainFromPackageJson(
  root: string,
  packageJsonText: string,
  packageManager: PackageManager
): CertifiedChain | null {
  const parsed = parsePackageJson(packageJsonText)
  if (!parsed) return null
  const steps: CertifiedChainStep[] = []
  const typecheck = firstCertifiedScript(parsed.scripts, ['typecheck', 'type-check'])
  if (typecheck) {
    steps.push({
      name: 'typecheck',
      script: typecheck.script,
      command: `${packageManager} run ${typecheck.script}`
    })
  }
  const test = firstCertifiedScript(parsed.scripts, ['test'])
  if (test) {
    const prefix = nodeTestPrefix(test.text)
    steps.push({
      name: 'test',
      script: 'test',
      command: `${packageManager} run test`,
      ...(prefix ? { targetPrefix: prefix } : {})
    })
  }
  if (!steps.length) return null
  return {
    root,
    packageManager,
    fingerprint: fingerprint(packageManager, packageJsonText),
    steps
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const info = await stat(path)
    return info.isFile()
  } catch {
    return false
  }
}

export async function detectPackageManager(root: string): Promise<PackageManager> {
  if (await fileExists(join(root, 'pnpm-lock.yaml'))) return 'pnpm'
  if (await fileExists(join(root, 'yarn.lock'))) return 'yarn'
  if ((await fileExists(join(root, 'bun.lockb'))) || (await fileExists(join(root, 'bun.lock')))) {
    return 'bun'
  }
  return 'npm'
}

export async function certifyChainForRoot(root: string): Promise<CertifiedChain | null> {
  const text = await readFile(join(root, 'package.json'), 'utf8').catch(() => null)
  if (text === null) return null
  const packageManager = await detectPackageManager(root)
  return certifyChainFromPackageJson(root, text, packageManager)
}

export async function isChainStillCertified(chain: CertifiedChain): Promise<boolean> {
  const text = await readFile(join(chain.root, 'package.json'), 'utf8').catch(() => null)
  if (text === null) return false
  if (fingerprint(chain.packageManager, text) !== chain.fingerprint) return false
  const fresh = certifyChainFromPackageJson(chain.root, text, chain.packageManager)
  if (!fresh) return false
  if (fresh.steps.length !== chain.steps.length) return false
  return fresh.steps.every(
    (step, index) =>
      step.command === chain.steps[index].command &&
      step.name === chain.steps[index].name &&
      step.targetPrefix === chain.steps[index].targetPrefix
  )
}

export function createCertifiedChainStats(): CertifiedChainStats {
  return {
    runs: 0,
    quickRuns: 0,
    fullRuns: 0,
    steps: 0,
    failedSteps: 0,
    guardFallbacks: 0,
    skippedModelCommands: 0,
    skippedCap: 0,
    noChain: 0
  }
}

export function formatCertifiedChainStats(stats: CertifiedChainStats): string {
  const passed = stats.steps - stats.failedSteps
  return (
    `certified chain: ${stats.runs} run(s) (${stats.quickRuns} quick, ${stats.fullRuns} full), ` +
    `${passed}/${stats.steps} steps passed, ${stats.guardFallbacks} guard fallback(s), ` +
    `${stats.skippedModelCommands} model-driven skip(s), ${stats.skippedCap} cap skip(s), ` +
    `${stats.noChain} no-chain`
  )
}
