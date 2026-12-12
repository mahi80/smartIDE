import { existsSync } from 'node:fs'
import { join } from 'node:path'

let cachedGit: string | null = null

export function gitBinary(): string {
  if (process.platform !== 'win32') return 'git'
  if (cachedGit) return cachedGit
  const programFiles = [process.env.ProgramFiles, process.env.ProgramW6432]
  const localAppData = process.env.LOCALAPPDATA
  const candidates = [
    ...programFiles.map((base) => (base ? join(base, 'Git', 'cmd', 'git.exe') : '')),
    localAppData ? join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe') : ''
  ].filter(Boolean)
  cachedGit = candidates.find((candidate) => existsSync(candidate)) ?? 'git'
  return cachedGit
}
