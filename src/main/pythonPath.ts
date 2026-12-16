import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export function resolvePython(): string {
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
  // python.org's install manager keeps only a shim in <LocalAppData>\Python\bin.
  if (localAppData) {
    const shim = join(localAppData, 'Python', 'bin', 'python.exe')
    if (existsSync(shim)) candidates.push(shim)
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
