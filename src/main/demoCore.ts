import type { DemoRecipe } from '../shared/types.ts'

export interface DemoFile {
  name: string
  content?: string
}

const DEFAULT_DOCKER_PORT = 8000
const DEFAULT_NODE_PORT = 5173
const DEFAULT_PYTHON_PORT = 8000

function findFile(files: DemoFile[], pattern: RegExp): DemoFile | undefined {
  return files.find((file) => pattern.test(file.name))
}

function validPort(value: string | number | null | undefined): number | null {
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null
  return port
}

function portFromText(text: string): number | null {
  const patterns = [
    /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{4,5})/i,
    /(?:--port|PORT)[=\s]+(\d{4,5})/i,
    /(?:^|[\s"'\-])(\d{4,5}):\d{2,5}\b/m,
    /-p\s+(\d{4,5})(?::\d+)?/i,
    /\bport\s+(\d{4,5})\b/i,
    /EXPOSE\s+(\d{4,5})/i
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match) {
      const port = validPort(match[1])
      if (port) return port
    }
  }
  return null
}

function commandPort(command: string, fallback: number): number {
  return portFromText(command) ?? fallback
}

export function normalizeDemoUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/[.,;:)\]}>'"]+$/g, '')
  if (!trimmed) return null
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  if (host === '0.0.0.0' || host === '[::]' || host === '::') url.hostname = 'localhost'
  if (!/^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(url.hostname.toLowerCase())) return null
  return url.toString().replace(/\/$/, '')
}

export function extractDemoUrl(line: string, fallbackPort?: number | null): string | null {
  const text = String(line ?? '')
  const links = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? []
  for (const link of links) {
    const normalized = normalizeDemoUrl(link)
    if (normalized) return normalized
  }
  const listen = text.match(/(?:listening on|running on|local:)\s*(?:(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\*)?:?)?(?:port\s+)?(\d{4,5})/i)
  if (listen) {
    const port = validPort(listen[1])
    if (port) return `http://localhost:${port}`
  }
  const bare = text.match(/(?:localhost|127\.0\.0\.1):(\d{4,5})\b/i)
  if (bare) {
    const port = validPort(bare[1])
    if (port) return `http://localhost:${port}`
  }
  if (fallbackPort && /\b(ready|started|listening|running)\b/i.test(text)) {
    return `http://localhost:${fallbackPort}`
  }
  return null
}

export function detectDemoRecipe(files: DemoFile[], designDoc = ''): DemoRecipe | null {
  const compose = findFile(files, /^(docker-)?compose\.ya?ml$/i)
  if (compose) {
    const port =
      portFromText(compose.content ?? '') ?? portFromText(designDoc) ?? DEFAULT_DOCKER_PORT
    return {
      kind: 'compose',
      command: 'docker compose up --build',
      label: 'docker compose up --build',
      port,
      url: `http://localhost:${port}`
    }
  }

  const dockerfile = findFile(files, /^Dockerfile$/i)
  if (dockerfile) {
    const port =
      portFromText(dockerfile.content ?? '') ?? portFromText(designDoc) ?? DEFAULT_DOCKER_PORT
    const command = `docker build -t smartide-demo . && docker run --rm -p ${port}:${port} smartide-demo`
    return {
      kind: 'docker',
      command,
      label: 'docker build + docker run',
      port,
      url: `http://localhost:${port}`
    }
  }

  const pkg = findFile(files, /^package\.json$/i)
  if (pkg) {
    let scripts: Record<string, string> = {}
    let packageManager = 'npm'
    try {
      const parsed = JSON.parse(pkg.content ?? '{}') as {
        scripts?: Record<string, string>
        packageManager?: string
      }
      if (parsed.scripts && typeof parsed.scripts === 'object') scripts = parsed.scripts
      if (typeof parsed.packageManager === 'string' && /^pnpm@/i.test(parsed.packageManager)) {
        packageManager = 'pnpm'
      } else if (typeof parsed.packageManager === 'string' && /^yarn@/i.test(parsed.packageManager)) {
        packageManager = 'yarn'
      }
    } catch {
      scripts = {}
    }
    const scriptName = scripts.dev
      ? 'dev'
      : scripts.start
        ? 'start'
        : scripts.preview
          ? 'preview'
          : null
    if (scriptName) {
      const command =
        scriptName === 'start' && packageManager === 'npm'
          ? 'npm start'
          : `${packageManager} ${scriptName === 'start' ? 'start' : `run ${scriptName}`}`
      const scriptText = scripts[scriptName] ?? ''
      const fallback = /vite/i.test(scriptText) || /vite/i.test(JSON.stringify(scripts))
        ? DEFAULT_NODE_PORT
        : 3000
      const port = commandPort(`${command} ${scriptText} ${designDoc}`, fallback)
      return {
        kind: 'node',
        command,
        label: command,
        port,
        url: `http://localhost:${port}`
      }
    }
  }

  const pythonMarker = findFile(files, /^(pyproject\.toml|requirements.*\.txt|Pipfile)$/i)
  if (pythonMarker) {
    const entry = findFile(files, /^(app\/main\.py|src\/main\.py|main\.py|app\.py|server\.py)$/i)
    const name = entry?.name.replace(/\\/g, '/') ?? 'app/main.py'
    const module =
      name === 'app/main.py'
        ? 'app.main:app'
        : name === 'src/main.py'
          ? 'main:app'
          : name === 'main.py'
            ? 'main:app'
            : name === 'app.py'
              ? 'app:app'
              : 'server:app'
    const requirements = findFile(files, /^requirements.*\.txt$/i)
    const requirementsName = requirements?.name.replace(/\\/g, '/') ?? ''
    const safeRequirements = /^[A-Za-z0-9._-]+$/.test(requirementsName)
      ? requirementsName
      : requirementsName
        ? `"${requirementsName.replace(/["\r\n]/g, '')}"`
        : ''
    const prefix = safeRequirements ? `python -m pip install -r ${safeRequirements} && ` : ''
    const port = commandPort(designDoc, portFromText(requirements?.content ?? '') ?? DEFAULT_PYTHON_PORT)
    const command = `${prefix}python -m uvicorn ${module} --host 127.0.0.1 --port ${port}`
    return {
      kind: 'python',
      command,
      label: `python -m uvicorn ${module}`,
      port,
      url: `http://localhost:${port}`
    }
  }

  return null
}
