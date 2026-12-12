import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface, type Interface } from 'node:readline'
import { app } from 'electron'
import type { PythonResult } from '../shared/types'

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
    return new Promise<void>((resolve, reject) => {
      const python = resolvePython()

      const proc = spawn(python, ['-u', runnerPath()], {
        cwd: app.getPath('home'),
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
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
              `Could not start Python with "${python}": ${error.message}. Set SMARTIDE_PYTHON to your interpreter path.`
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

function resolvePython(): string {
  const override = process.env.SMARTIDE_PYTHON?.trim()
  if (override) return override
  if (process.platform !== 'win32') return 'python3'

  const localAppData = process.env.LOCALAPPDATA
  const roots = localAppData
    ? [join(localAppData, 'Python'), join(localAppData, 'Programs', 'Python')]
    : []
  const candidates: string[] = []

  for (const root of roots) {
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const executable = join(root, entry.name, 'python.exe')
        if (existsSync(executable)) candidates.push(executable)
      }
    } catch {
      // directory does not exist
    }
  }

  candidates.sort((a, b) => {
    const uv = Number(b.includes('pythoncore-')) - Number(a.includes('pythoncore-'))
    return uv || b.localeCompare(a)
  })
  if (candidates.length) return candidates[0]

  const launcher = join(process.env.SystemRoot ?? 'C:\\Windows', 'py.exe')
  if (existsSync(launcher)) return launcher

  return 'python'
}
