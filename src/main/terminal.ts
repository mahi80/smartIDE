import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { spawn, type IPty } from 'node-pty'
import type { TerminalExit, TerminalSessionInfo } from '../shared/types'
import { logError, logLine } from './log'
import { resolvePermissionPreset, resolveRuntime, resolveWslDistro } from './settings'
import { screenTerminalInput } from '../shared/sandboxCore'
import { toWslPath } from './wslCore'
import { WSL_EXE } from './wsl'

interface Session {
  pty: IPty
  emit: (id: string, data: string) => void
  line: string
}

interface ShellSpec {
  file: string
  args: string[]
  label: string
}

const sessions = new Map<string, Session>()
let counter = 0

function resolveCwd(cwd: unknown): string {
  if (typeof cwd === 'string' && cwd.trim()) {
    try {
      if (statSync(cwd).isDirectory()) return cwd
    } catch {
      /* fall back to home */
    }
  }
  return homedir()
}

function defaultShell(): string {
  if (process.platform === 'win32') return process.env.ComSpec || 'cmd.exe'
  return process.env.SHELL || '/bin/zsh'
}

function shellSpec(dir: string): ShellSpec {
  if (process.platform === 'win32' && resolveRuntime() === 'wsl') {
    const distro = resolveWslDistro()
    const wslDir = toWslPath(dir)
    return {
      file: WSL_EXE,
      args: ['-d', distro, ...(wslDir ? ['--cd', wslDir] : [])],
      label: `wsl:${distro}`
    }
  }
  const shell = defaultShell()
  return { file: shell, args: [], label: shell }
}

export function startTerminal(
  cwd: unknown,
  emitData: (id: string, data: string) => void,
  emitExit: (id: string, exit: TerminalExit) => void
): TerminalSessionInfo {
  const id = `term-${++counter}`
  const dir = resolveCwd(cwd)
  const spec = shellSpec(dir)
  const pty = spawn(spec.file, spec.args, {
    name: 'xterm-256color',
    cols: 80,
    rows: 24,
    cwd: dir,
    env: { ...process.env, TERM: 'xterm-256color', WSL_UTF8: '1' }
  })
  sessions.set(id, { pty, emit: emitData, line: '' })
  logLine('terminal', `start ${id} pid=${pty.pid} shell=${spec.label} cwd=${dir}`)
  pty.onData((data) => emitData(id, data))
  pty.onExit(({ exitCode, signal }) => {
    sessions.delete(id)
    logLine('terminal', `exit ${id} code=${exitCode}`)
    emitExit(id, { code: exitCode, signal })
  })
  return { id, pid: pty.pid }
}

export function writeTerminal(id: unknown, data: unknown): void {
  if (typeof id !== 'string' || typeof data !== 'string') return
  const session = sessions.get(id)
  if (!session) return
  try {
    const preset = resolvePermissionPreset()
    if (preset === 'read-only') {
      const screened = screenTerminalInput(preset, session.line, data.slice(0, 1_000_000))
      session.line = screened.buffer
      if (screened.blockedLine) {
        logLine('terminal', `read-only preset blocked: ${screened.blockedLine.slice(0, 120)}`)
        session.emit(id, `\r\n\x1b[33m[read-only permission preset] blocked: ${screened.blockedLine.slice(0, 160)}\x1b[0m\r\n`)
      }
      session.pty.write(screened.forward)
      return
    }
    session.line = ''
    session.pty.write(data.slice(0, 1_000_000))
  } catch (error) {
    logError('terminal', error)
  }
}

export function resizeTerminal(id: unknown, cols: unknown, rows: unknown): void {
  if (typeof id !== 'string') return
  const session = sessions.get(id)
  if (!session) return
  const width = Math.min(400, Math.max(2, Math.floor(Number(cols) || 80)))
  const height = Math.min(200, Math.max(2, Math.floor(Number(rows) || 24)))
  try {
    session.pty.resize(width, height)
  } catch {
    /* terminal may have exited between events */
  }
}

export function killTerminal(id: unknown): void {
  if (typeof id !== 'string') return
  const session = sessions.get(id)
  if (!session) return
  sessions.delete(id)
  try {
    session.pty.kill()
  } catch (error) {
    logError('terminal', error)
  }
  logLine('terminal', `killed ${id}`)
}

export function disposeTerminals(): void {
  for (const [id, session] of sessions) {
    try {
      session.pty.kill()
    } catch {
      /* shutting down */
    }
    logLine('terminal', `dispose ${id}`)
  }
  sessions.clear()
}
