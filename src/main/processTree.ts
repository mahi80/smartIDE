import { execFile, type ChildProcess } from 'node:child_process'

export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {
        try {
          child.kill()
        } catch {
          /* already gone */
        }
      })
    } else {
      const signal = (sig: NodeJS.Signals): void => {
        try {
          process.kill(-pid, sig)
        } catch {
          try {
            child.kill(sig)
          } catch {
            /* already gone */
          }
        }
      }
      signal('SIGTERM')
      const timer = setTimeout(() => {
        if (child.exitCode !== null || child.signalCode !== null) return
        signal('SIGKILL')
      }, 1500)
      timer.unref?.()
      child.once('exit', () => clearTimeout(timer))
    }
  } catch {
    /* best effort: the process may already be gone */
  }
}
