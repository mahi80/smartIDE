import { spawn } from 'node:child_process'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { GateCheck, VerifyReport } from '../shared/types'
import { cleanChildEnv } from './childEnv'
import { detectGateCommands, type GateCommandSpec } from './gateCore'
import { logLine } from './log'
import { killProcessTree } from './processTree'
import { resolvePython } from './pythonPath'

export interface GateReport {
  status: 'passed' | 'failed'
  checks: GateCheck[]
}

export interface GateRunOptions {
  verify?: boolean
  reuseVerification?: VerifyReport | null
  artifactKey?: string
}

export type VerifyDirFn = (dir: string, artifactKey: string) => Promise<VerifyReport | null>

interface CommandResult {
  ok: boolean
  code: number | null
  output: string
  durationMs: number
}

const OUTPUT_CAP = 24_000

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

function clip(text: string, cap: number): string {
  const clean = text.trim()
  if (clean.length <= cap) return clean
  return `${clean.slice(0, cap - 1).trimEnd()}…`
}

function tail(text: string, cap: number): string {
  const clean = stripAnsi(text).trim()
  if (clean.length <= cap) return clean
  return `…${clean.slice(-(cap - 1)).trimStart()}`
}

function shellCommand(command: string): { file: string; args: string[] } {
  if (process.platform === 'win32') {
    return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', command] }
  }
  return { file: process.env.SHELL || '/bin/sh', args: ['-lc', command] }
}

function commandForPlatform(command: string): string {
  if (!command.startsWith('python ')) return command
  const python = resolvePython()
  const binary = /\s/.test(python) ? `"${python}"` : python
  return `${binary}${command.slice('python'.length)}`
}

function runCommand(dir: string, spec: GateCommandSpec): Promise<CommandResult> {
  return new Promise((resolve) => {
    const started = Date.now()
    const { file, args } = shellCommand(commandForPlatform(spec.command))
    let output = ''
    let settled = false
    const child = spawn(file, args, {
      cwd: dir,
      env: cleanChildEnv(process.env, { CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32'
    })
    const append = (chunk: Buffer): void => {
      output = `${output}${chunk.toString('utf8')}`.slice(-OUTPUT_CAP)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    const finish = (result: CommandResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      killProcessTree(child)
      finish({
        ok: false,
        code: null,
        output: `${output}\nTimed out after ${Math.round(spec.timeoutMs / 1000)}s.`,
        durationMs: Date.now() - started
      })
    }, spec.timeoutMs)
    timer.unref?.()
    child.on('error', (error) => {
      finish({ ok: false, code: null, output: error.message, durationMs: Date.now() - started })
    })
    child.on('close', (code) => {
      finish({
        ok: code === 0,
        code,
        output: code === 0 ? output : `${output}\nExited with code ${code ?? 'null'}.`,
        durationMs: Date.now() - started
      })
    })
  })
}

export function verifyCheckFromReport(report: VerifyReport): GateCheck {
  if (report.status === 'passed') {
    return { name: 'verify', status: 'passed', detail: report.summary }
  }
  if (report.status === 'skipped') {
    return { name: 'verify', status: 'skipped', detail: report.summary }
  }
  if (report.status === 'failed') {
    const details = [
      ...report.checks
        .filter((check) => check.status === 'failed')
        .map((check) => `${check.name}: ${check.detail}`),
      ...report.consoleErrors.slice(0, 3).map((error) => `console: ${error}`),
      ...report.failedRequests.slice(0, 3).map((request) => `request: ${request}`)
    ]
    return {
      name: 'verify',
      status: 'failed',
      detail: clip(details.join(' | ') || report.summary, 2_000)
    }
  }
  return {
    name: 'verify',
    status: 'failed',
    detail: clip(report.error || report.summary || 'Verification could not run.', 2_000)
  }
}

export class GateRunner {
  constructor(private readonly verifyDir?: VerifyDirFn) {}

  async run(dir: string, options: GateRunOptions = {}): Promise<GateReport> {
    const top = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const topLevel = top.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
    const packageJson = await readFile(join(dir, 'package.json'), 'utf8').catch(() => undefined)
    const pyproject = await readFile(join(dir, 'pyproject.toml'), 'utf8').catch(() => undefined)
    const commands = detectGateCommands({ topLevel, packageJson, pyproject })
    const checks: GateCheck[] = []
    let failed = false

    for (const spec of commands) {
      if (failed) {
        checks.push({
          name: spec.name,
          command: spec.command,
          status: 'skipped',
          detail: 'Skipped after an earlier check failed.'
        })
        continue
      }
      const result = await runCommand(dir, spec)
      checks.push({
        name: spec.name,
        command: spec.command,
        status: result.ok ? 'passed' : 'failed',
        detail: result.ok
          ? tail(result.output, 400) || 'Passed.'
          : tail(result.output, 2_000) || 'Command failed.',
        durationMs: result.durationMs
      })
      if (!result.ok) failed = true
    }

    if (options.verify) {
      checks.push(await this.verifyCheck(dir, options))
    }

    if (!checks.length) {
      checks.push({
        name: 'gate',
        status: 'skipped',
        detail: 'No build, typecheck, test or verify target was detected.'
      })
    }

    const status = checks.some((check) => check.status === 'failed') ? 'failed' : 'passed'
    logLine(
      'gate',
      `run dir=${dir} status=${status} checks=${checks
        .map((check) => `${check.name}:${check.status}`)
        .join(',')}`
    )
    return { status, checks }
  }

  private async verifyCheck(dir: string, options: GateRunOptions): Promise<GateCheck> {
    if (options.reuseVerification) {
      return verifyCheckFromReport(options.reuseVerification)
    }
    if (!this.verifyDir) {
      return { name: 'verify', status: 'skipped', detail: 'No browser verifier is configured.' }
    }
    const key = options.artifactKey ?? `gate-${Date.now().toString(36)}`
    try {
      const report = await this.verifyDir(dir, key)
      if (!report) {
        return {
          name: 'verify',
          status: 'skipped',
          detail: 'No runnable app recipe was detected in the worktree.'
        }
      }
      return verifyCheckFromReport(report)
    } catch (error) {
      return {
        name: 'verify',
        status: 'failed',
        detail: `Verification could not run: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }
}
