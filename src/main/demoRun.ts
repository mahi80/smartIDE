import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, dialog } from 'electron'
import { IPC } from '../shared/ipc'
import type {
  DemoEvent,
  DemoRecipe,
  DemoStartRequest,
  DemoStatus,
  DemoTarget
} from '../shared/types'
import { cleanChildEnv } from './childEnv'
import { buildProjectZip } from './collab/zip'
import { detectDemoRecipe, extractDemoUrl, type DemoFile } from './demoCore'
import { logError, logLine } from './log'
import { readDesignDoc } from './prep'
import { resolveWslDistro } from './settings'
import { getWslStatus, wslShellArgs, WSL_EXE } from './wsl'
import { shellQuote, toWslPath } from './wslCore'

const MAX_LINES = 200
const KEY_FILES = [
  'package.json',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'compose.yml',
  'compose.yaml',
  'requirements.txt',
  'requirements-dev.txt',
  'pyproject.toml',
  'Pipfile'
]
const PYTHON_ENTRIES = [
  'app/main.py',
  'src/main.py',
  'main.py',
  'app.py',
  'server.py'
]

function idleStatus(): DemoStatus {
  return {
    state: 'idle',
    target: 'local',
    kind: null,
    root: '',
    command: null,
    label: null,
    port: null,
    url: null,
    error: null,
    pid: null,
    lines: []
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
}

export class DemoRunner {
  private child: ChildProcess | null = null
  private statusDoc: DemoStatus = idleStatus()
  private urlTimer: ReturnType<typeof setTimeout> | null = null
  private recipe: DemoRecipe | null = null

  constructor(private readonly send: (channel: string, ...args: unknown[]) => void) {}

  status(): DemoStatus {
    return { ...this.statusDoc, lines: [...this.statusDoc.lines] }
  }

  async detect(root: string): Promise<DemoRecipe | null> {
    const dir = String(root ?? '').trim()
    if (!dir) return null
    try {
      if (!(await stat(dir)).isDirectory()) return null
    } catch {
      return null
    }
    const files = await readDemoFiles(dir)
    const design = await readDesignDoc(dir).catch(() => ({ path: '', text: '' }))
    return detectDemoRecipe(files, design.text)
  }

  async start(request: DemoStartRequest): Promise<DemoStatus> {
    const root = String(request?.root ?? '').trim()
    const target: DemoTarget = request?.target === 'wsl' ? 'wsl' : 'local'
    if (!root) throw new Error('Choose a project folder first.')
    try {
      if (!(await stat(root)).isDirectory()) throw new Error('The project folder does not exist.')
    } catch (error) {
      if (error instanceof Error && /does not exist/.test(error.message)) throw error
      throw new Error('The project folder does not exist.')
    }
    const recipe = await this.detect(root)
    if (!recipe) {
      throw new Error(
        'Could not detect how to run this project (no docker-compose.yml, Dockerfile, package.json dev/start script or Python project found).'
      )
    }

    let file: string
    let args: string[]
    if (target === 'wsl') {
      if (process.platform !== 'win32') {
        throw new Error('WSL is only available on Windows.')
      }
      const wsl = await getWslStatus()
      if (!wsl.available) {
        throw new Error(wsl.error ?? 'WSL is not available on this computer.')
      }
      const distro = wsl.defaultDistro ?? resolveWslDistro()
      if (!wsl.distros.includes(distro)) {
        throw new Error(`The WSL distro "${distro}" is not installed. Choose one in Settings.`)
      }
      const wslDir = toWslPath(root)
      if (!wslDir) {
        throw new Error('WSL can only run projects stored on a local Windows drive.')
      }
      file = WSL_EXE
      args = wslShellArgs(distro, `cd ${shellQuote(wslDir)} && ${recipe.command}`)
    } else if (process.platform === 'win32') {
      file = process.env.ComSpec || 'cmd.exe'
      args = ['/d', '/s', '/c', recipe.command]
    } else {
      file = process.env.SHELL || '/bin/bash'
      args = ['-lc', recipe.command]
    }

    this.stopChild()
    clearTimeout(this.urlTimer ?? undefined)
    this.urlTimer = null
    this.recipe = recipe
    this.statusDoc = {
      state: 'starting',
      target,
      kind: recipe.kind,
      root,
      command: recipe.command,
      label: recipe.label,
      port: recipe.port,
      url: null,
      error: null,
      pid: null,
      lines: []
    }

    let child: ChildProcess
    try {
      child = spawn(file, args, {
        cwd: root,
        env: cleanChildEnv(process.env, { FORCE_COLOR: '0', NO_COLOR: '1', WSL_UTF8: '1' }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32'
      })
    } catch (error) {
      this.statusDoc.state = 'error'
      this.statusDoc.error = messageOf(error)
      this.emitStatus()
      throw error
    }
    this.child = child
    this.statusDoc.pid = child.pid ?? null
    logLine('demo', `start kind=${recipe.kind} target=${target} port=${recipe.port ?? '-'}`)
    this.emitStatus()

    const buffers: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' }
    const onData = (kind: 'stdout' | 'stderr', chunk: Buffer): void => {
      if (this.child !== child) return
      buffers[kind] += chunk.toString('utf8')
      let newline = buffers[kind].indexOf('\n')
      while (newline >= 0) {
        const line = stripAnsi(buffers[kind].slice(0, newline)).replace(/\r$/, '')
        buffers[kind] = buffers[kind].slice(newline + 1)
        newline = buffers[kind].indexOf('\n')
        this.onLine(line)
      }
    }
    child.stdout?.on('data', (chunk: Buffer) => onData('stdout', chunk))
    child.stderr?.on('data', (chunk: Buffer) => onData('stderr', chunk))
    child.on('error', (error) => {
      if (this.child !== child) return
      this.child = null
      clearTimeout(this.urlTimer ?? undefined)
      this.urlTimer = null
      this.statusDoc.state = 'error'
      this.statusDoc.error = messageOf(error)
      this.statusDoc.pid = null
      logError('demo', error)
      this.emitStatus()
    })
    child.on('exit', (code, signal) => {
      if (this.child !== child) return
      this.child = null
      clearTimeout(this.urlTimer ?? undefined)
      this.urlTimer = null
      if (code === 0 || code === null) {
        this.statusDoc.state = 'stopped'
        this.statusDoc.url = null
      } else {
        this.statusDoc.state = 'error'
        this.statusDoc.error = `Demo exited with code ${code}${signal ? ` (${signal})` : ''}.`
      }
      this.statusDoc.pid = null
      logLine('demo', `exit code=${code ?? '-'} signal=${signal ?? '-'}`)
      this.emitStatus()
    })

    this.urlTimer = setTimeout(() => {
      if (this.child !== child || this.statusDoc.state !== 'starting') return
      this.statusDoc.state = 'running'
      this.statusDoc.url = recipe.url
      this.emitStatus()
    }, 1_500)
    this.urlTimer.unref?.()

    return this.status()
  }

  stop(): DemoStatus {
    const hadChild = Boolean(this.child)
    this.stopChild()
    clearTimeout(this.urlTimer ?? undefined)
    this.urlTimer = null
    if (
      hadChild ||
      this.statusDoc.state === 'starting' ||
      this.statusDoc.state === 'running'
    ) {
      this.statusDoc.state = 'stopped'
      this.statusDoc.url = null
      this.statusDoc.pid = null
      this.statusDoc.error = null
      logLine('demo', 'stopped')
      this.emitStatus()
    }
    return this.status()
  }

  async exportBundle(root: string): Promise<{ path: string; name: string } | null> {
    const dir = String(root ?? '').trim()
    if (!dir) throw new Error('Choose a project folder first.')
    try {
      if (!(await stat(dir)).isDirectory()) throw new Error('The project folder does not exist.')
    } catch {
      throw new Error('The project folder does not exist.')
    }
    const zip = await buildProjectZip([dir])
    const override = process.env.SMARTIDE_DEMO_DIR?.trim()
    let target: string
    if (override) {
      await mkdir(override, { recursive: true })
      target = join(override, zip.name)
    } else {
      const picked = await dialog.showSaveDialog({
        title: 'Save demo bundle',
        defaultPath: join(app.getPath('downloads'), zip.name),
        filters: [{ name: 'Zip archive', extensions: ['zip'] }]
      })
      if (picked.canceled || !picked.filePath) return null
      target = picked.filePath
    }
    await writeFile(target, zip.data)
    logLine('demo', `bundle saved files=${zip.files}`)
    return { path: target, name: basename(target) }
  }

  dispose(): void {
    this.stopChild()
    clearTimeout(this.urlTimer ?? undefined)
    this.urlTimer = null
  }

  private onLine(line: string): void {
    const trimmed = line.replace(/\s+$/g, '')
    if (trimmed.trim()) {
      this.statusDoc.lines = [...this.statusDoc.lines, trimmed].slice(-MAX_LINES)
      this.emit({ type: 'output', line: trimmed })
    }
    const url = extractDemoUrl(trimmed, this.recipe?.port ?? null)
    if (url && (url !== this.statusDoc.url || this.statusDoc.state !== 'running')) {
      this.statusDoc.url = url
      this.statusDoc.state = 'running'
      this.emitStatus()
    }
  }

  private stopChild(): void {
    const child = this.child
    this.child = null
    if (!child || !child.pid) return
    try {
      if (process.platform === 'win32') {
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
          try {
            child.kill()
          } catch {
            /* already gone */
          }
        })
      } else {
        try {
          process.kill(-child.pid, 'SIGTERM')
        } catch {
          child.kill('SIGTERM')
        }
      }
    } catch (error) {
      logError('demo', error)
    }
  }

  private emitStatus(): void {
    this.emit({ type: 'status', status: this.status() })
  }

  private emit(event: DemoEvent): void {
    this.send(IPC.demoEvent, event)
  }
}

export async function readDemoFiles(root: string): Promise<DemoFile[]> {
  const files: DemoFile[] = []
  const top = await readdir(root, { withFileTypes: true }).catch(() => [])
  const topNames = new Set(top.filter((entry) => entry.isFile()).map((entry) => entry.name))
  for (const name of KEY_FILES) {
    if (!topNames.has(name)) continue
    const content = await readFile(join(root, name), 'utf8').catch(() => '')
    files.push({ name, content: content.slice(0, 64_000) })
  }
  for (const entry of PYTHON_ENTRIES) {
    if (existsSync(join(root, entry))) files.push({ name: entry })
  }
  return files
}
