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
      try {
        process.kill(-pid, 'SIGTERM')
      } catch {
        child.kill('SIGTERM')
      }
    }
  } catch {
    /* best effort: the process may already be gone */
  }
}
