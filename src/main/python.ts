import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import { app } from 'electron'
import type { PythonResult } from '../shared/types'
import { cleanChildEnv } from './childEnv'
import { resolvePython } from './pythonPath'
import { resolveRuntime, resolveWslDistro } from './settings'
import { ensureWslPython, wslExecArgs, WSL_EXE } from './wsl'
import { shellQuote, toWslPath } from './wslCore'

const TIMEOUT_MS = 60_000
const PIP_TIMEOUT_MS = 300_000
const PIP_COMMAND = /^\s*(?:[!%]\s*)(?:pip3?\b|python3?\s+-m\s+pip\b|py(?:\s+-\S+)?\s+-m\s+pip\b)/m

interface Pending {
  resolve: (result: PythonResult) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface PendingCompletion {
  resolve: (items: string[]) => void
  timer: NodeJS.Timeout
}

export class PythonKernel {
  private proc: ChildProcess | null = null
  private rl: Interface | null = null
  private starting: Promise<void> | null = null
  private pending = new Map<number, Pending>()
  private completions = new Map<number, PendingCompletion>()
  private nextId = 1
  private lastError = ''

  async execute(code: string): Promise<PythonResult> {
    await this.ensureStarted()
    const proc = this.proc
    if (!proc) throw new Error('Python kernel is not running.')

    const id = this.nextId++
    const timeoutMs = PIP_COMMAND.test(code) ? PIP_TIMEOUT_MS : TIMEOUT_MS
    return new Promise<PythonResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        const seconds = Math.round(timeoutMs / 1000)
        const reason = `Python cell timed out after ${seconds} seconds; the kernel restarted.`
        this.stop(reason)
        reject(new Error(reason))
      }, timeoutMs)

      this.pending.set(id, { resolve, reject, timer })
      proc.stdin?.write(`${JSON.stringify({ id, code })}\n`, (error) => {
        if (!error) return
        this.pending.delete(id)
        clearTimeout(timer)
        reject(error)
      })
    })
  }

  async complete(expr: string): Promise<string[]> {
    if (!expr.trim()) return []
    try {
      await this.ensureStarted()
    } catch {
      return []
    }
    const proc = this.proc
    if (!proc) return []

    const id = this.nextId++
    return new Promise<string[]>((resolve) => {
      const timer = setTimeout(() => {
        this.completions.delete(id)
        resolve([])
      }, 4000)

      this.completions.set(id, { resolve, timer })
      proc.stdin?.write(`${JSON.stringify({ type: 'complete', id, expr })}\n`, () => undefined)
    })
  }

  restart(): void {
    this.stop('Python kernel restarted.')
  }

  dispose(): void {
    this.stop('Python kernel stopped.')
  }

  private async ensureStarted(): Promise<void> {
    if (this.proc) return
    if (!this.starting) this.starting = this.startProcess()
    try {
      await this.starting
    } finally {
      this.starting = null
    }
  }

  private startProcess(): Promise<void> {
    return this.launchSpec().then(
      (spec) =>
        new Promise<void>((resolve, reject) => {
          const proc = spawn(spec.file, spec.args, {
            cwd: app.getPath('home'),
            windowsHide: true,
            env: cleanChildEnv(process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' }),
            stdio: ['pipe', 'pipe', 'pipe']
          })
          this.proc = proc
          this.lastError = ''
          let settled = false

          proc.stdout?.setEncoding('utf8')
          proc.stderr?.setEncoding('utf8')
          proc.stderr?.on('data', (chunk: string) => {
            this.lastError = chunk
          })

          const reader = createInterface({ input: proc.stdout! })
          this.rl = reader
          reader.on('line', (line) => this.handleLine(line))

          proc.once('spawn', () => {
            settled = true
            resolve()
          })

          proc.on('error', (error) => {
            this.lastError = error.message
            if (!settled) {
              settled = true
              reject(
                new Error(
                  `Could not start Python with "${spec.label}": ${error.message}. ${spec.hint}`
                )
              )
            }
            if (this.proc === proc) this.proc = null
            this.failAll(`Python failed: ${error.message}`)
          })

          proc.on('exit', (code) => {
            if (this.proc === proc) this.proc = null
            this.rl = null
            const detail = this.lastError.trim()
            this.failAll(
              detail
                ? `Python kernel exited (${code ?? 'unknown'}): ${detail}`
                : `Python kernel exited (${code ?? 'unknown'}).`
            )
          })
        })
    )
  }

  private async launchSpec(): Promise<{
    file: string
    args: string[]
    label: string
    hint: string
  }> {
    if (process.platform === 'win32' && resolveRuntime() === 'wsl') {
      const distro = resolveWslDistro()
      const runner = toWslPath(runnerPath())
      if (!runner) {
        throw new Error(
          'The SmartIDE install folder is on a network path that WSL cannot reach. Install SmartIDE on a local drive or switch the runtime to Local Windows.'
        )
      }
      let python: string
      try {
        python = await ensureWslPython(distro)
      } catch (error) {
        throw new Error(
          `WSL Python is not ready in ${distro}: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
      return {
        file: WSL_EXE,
        args: wslExecArgs(distro, [
          'bash',
          '-c',
          `exec ${shellQuote(python)} -u ${shellQuote(runner)}`
        ]),
        label: `wsl:${distro}`,
        hint: 'Check that WSL and the distro are installed (wsl --install -d Ubuntu), then retry.'
      }
    }
    const python = resolvePython()
    return {
      file: python,
      args: ['-u', runnerPath()],
      label: python,
      hint: 'Set SMARTIDE_PYTHON to your interpreter path.'
    }
  }

  private handleLine(line: string): void {
    let message: {
      type?: unknown
      id?: unknown
      items?: unknown
      ok?: unknown
      stdout?: unknown
      stderr?: unknown
      images?: unknown
    }
    try {
      message = JSON.parse(line)
    } catch {
      return
    }

    if (typeof message.id !== 'number') return

    if (message.type === 'complete') {
      const pending = this.completions.get(message.id)
      if (!pending) return
      clearTimeout(pending.timer)
      this.completions.delete(message.id)
      pending.resolve(
        Array.isArray(message.items)
          ? message.items.filter((item): item is string => typeof item === 'string')
          : []
      )
      return
    }

    const pending = this.pending.get(message.id)
    if (!pending) return

    clearTimeout(pending.timer)
    this.pending.delete(message.id)
    pending.resolve({
      ok: Boolean(message.ok),
      stdout: typeof message.stdout === 'string' ? message.stdout : '',
      stderr: typeof message.stderr === 'string' ? message.stderr : '',
      images: Array.isArray(message.images)
        ? message.images.filter((item): item is string => typeof item === 'string')
        : []
    })
  }

  private stop(reason: string): void {
    const proc = this.proc
    this.proc = null
    this.rl?.close()
    this.rl = null
    if (proc) proc.kill()
    this.failAll(reason)
  }

  private failAll(reason: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(reason))
    }
    this.pending.clear()
    for (const pending of this.completions.values()) {
      clearTimeout(pending.timer)
      pending.resolve([])
    }
    this.completions.clear()
  }
}

function runnerPath(): string {
  const candidates = [
    join(app.getAppPath(), 'python', 'runner.py'),
    join(process.resourcesPath, 'python', 'runner.py')
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]
}
