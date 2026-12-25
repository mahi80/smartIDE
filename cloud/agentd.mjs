import { exec, execFile } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  CLOUD_AGENT_TOOLS,
  DEFAULT_CLOUD_PORT,
  MAX_CLOUD_EVENT_TEXT,
  MAX_CLOUD_FILE_READ_BYTES,
  MAX_CLOUD_FILE_WRITE_BYTES,
  MAX_CLOUD_RESULT_CHARS,
  appendCloudEvent,
  cloudAnthropicMessagesUrl,
  cloudJobBranch,
  cloudOpenAiChatUrl,
  isCloudCommandAllowed,
  isCloudRepoUrl,
  isCloudToolName,
  isSafeCloudJobId,
  normalizeStoredCloudJob,
  redactCloudText,
  resolveCloudProviderConfig,
  resolveWorkspacePath,
  validateCloudJobInput
} from '../src/shared/cloudAgentCore.ts'
import {
  computeStatus,
  mergeLicenseData,
  readStoredState,
  verifyLicenseKey
} from '../src/main/licenseCore.ts'
import { daemonAnchorPaths, machineHex } from '../src/main/licenseMachine.ts'

const execFileAsync = promisify(execFile)

const VERSION = '0.1.0'
const STARTED_AT = Date.now()
const MAX_AGENT_TURNS = 16
const PROVIDER_TIMEOUT_MS = 120_000
const GIT_TIMEOUT_MS = 120_000
const COMMAND_TIMEOUT_MS = 60_000
const MAX_REQUEST_BYTES = 64 * 1024
const MAX_LIST_ENTRIES = 300
const SECRET_ENV_KEYS = [
  'SMARTIDE_CLOUD_TOKEN',
  'SMARTIDE_LICENSE_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'OPENCODE_API_KEY'
]

const TOKEN = String(process.env.SMARTIDE_CLOUD_TOKEN ?? '').trim()
if (TOKEN.length < 12) {
  console.error('smartide-cloud-agent: set SMARTIDE_CLOUD_TOKEN to a secret of at least 12 characters.')
  process.exit(1)
}
if (/\s/.test(TOKEN) || TOKEN.length > 500) {
  console.error('smartide-cloud-agent: SMARTIDE_CLOUD_TOKEN must not contain whitespace and is limited to 500 characters.')
  process.exit(1)
}

const DATA_DIR = resolve(process.env.SMARTIDE_CLOUD_DATA?.trim() || join(homedir(), '.smartide-cloud'))
const HOST = process.env.SMARTIDE_CLOUD_HOST?.trim() || '127.0.0.1'
const RAW_PORT = process.env.SMARTIDE_CLOUD_PORT?.trim()
const PORT = RAW_PORT === undefined || RAW_PORT === '' ? DEFAULT_CLOUD_PORT : Number(RAW_PORT)
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  console.error('smartide-cloud-agent: SMARTIDE_CLOUD_PORT must be an integer between 0 and 65535.')
  process.exit(1)
}
const RAW_CONCURRENCY = Number(process.env.SMARTIDE_CLOUD_CONCURRENCY)
const MAX_CONCURRENCY = Number.isFinite(RAW_CONCURRENCY)
  ? Math.max(1, Math.min(4, Math.floor(RAW_CONCURRENCY)))
  : 1

const JOBS_FILE = join(DATA_DIR, 'jobs.json')
const WORKSPACES_DIR = join(DATA_DIR, 'workspaces')

/** @type {Map<string, any>} */
const jobs = new Map()
/** @type {string[]} */
const queue = []
/** @type {Map<string, { controller: AbortController, child: any }>} */
const active = new Map()
/** @type {Set<string>} */
const cancelRequested = new Set()

class CloudCancelled extends Error {
  constructor() {
    super('Cloud agent job cancelled.')
    this.name = 'CloudCancelled'
    this.code = 'CLOUD_CANCELLED'
  }
}

function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function redact(text, extra = []) {
  return redactCloudText(String(text ?? ''), [
    TOKEN,
    ...extra,
    ...SECRET_ENV_KEYS.map((key) => process.env[key])
  ])
}

function licenseFatal(message) {
  console.error(`smartide-cloud-agent: ${message}`)
  process.exit(1)
}

function requireLicense() {
  const hex = machineHex()
  const envKey = String(process.env.SMARTIDE_LICENSE_KEY ?? '').trim()
  if (envKey) {
    const result = verifyLicenseKey(envKey, hex)
    if (!result.ok) {
      licenseFatal(`${result.error} Set SMARTIDE_LICENSE_KEY to a key issued for this machine.`)
    }
    return
  }
  const states = []
  let damaged = 0
  for (const path of daemonAnchorPaths()) {
    let text
    try {
      text = readFileSync(path, 'utf8')
    } catch {
      continue
    }
    const read = readStoredState(text, () => null)
    if (read.ok) states.push(read.data)
    else damaged += 1
  }
  if (!states.length) {
    licenseFatal(
      damaged
        ? 'the SmartIDE licence state on this machine is damaged or has been edited. Open SmartIDE to reactivate, or set SMARTIDE_LICENSE_KEY.'
        : 'no SmartIDE licence or trial was found on this machine. Run SmartIDE here to start the trial or activate a key, or set SMARTIDE_LICENSE_KEY.'
    )
  }
  const status = computeStatus(mergeLicenseData(states), hex)
  if (status.state === 'expired') {
    licenseFatal('the SmartIDE trial has ended on this machine and no valid licence key is active. Activate a key in SmartIDE or set SMARTIDE_LICENSE_KEY.')
  }
  console.log(`[cloud-agent] licence ${status.state} (machine ${status.machineId})`)
}

function log(message) {
  console.log(`[cloud-agent] ${redact(message)}`)
}

function childEnv() {
  const env = {}
  const keep = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'SYSTEMROOT',
    'ComSpec',
    'COMSPEC',
    'WINDIR',
    'windir',
    'HOME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'USER',
    'LOGNAME'
  ]
  for (const key of keep) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key]
  }
  env.GIT_TERMINAL_PROMPT = '0'
  return env
}

function workspaceDirFor(id) {
  if (!isSafeCloudJobId(id)) throw httpError(400, 'Invalid job id.')
  const dir = resolve(join(WORKSPACES_DIR, id))
  const base = resolve(WORKSPACES_DIR)
  if (!isInsideRoot(base, dir)) throw httpError(400, 'Invalid job workspace.')
  return dir
}

function isInsideRoot(rootPath, candidatePath) {
  const root = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath
  const candidate = process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath
  return candidate === root || candidate.startsWith(root + sep)
}

function loadJobs() {
  let raw
  try {
    raw = readFileSync(JOBS_FILE, 'utf8')
  } catch {
    return
  }
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return
    const now = Date.now()
    for (const item of parsed) {
      const job = normalizeStoredCloudJob(item)
      if (!job || jobs.has(job.id)) continue
      if (job.status === 'running') {
        job.status = 'failed'
        job.endedAt = now
        job.error = 'The cloud agent daemon stopped while this job was running.'
        appendCloudEvent(job, {
          at: now,
          kind: 'error',
          text: job.error
        })
      }
      jobs.set(job.id, job)
      if (job.status === 'queued') queue.push(job.id)
    }
    if (queue.length || parsed.length) {
      log(`loaded ${jobs.size} job(s) from ${JOBS_FILE}; ${queue.length} queued`)
    }
  } catch (error) {
    log(`could not read jobs file: ${error?.message || String(error)}`)
  }
}

function persistNow() {
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    const list = [...jobs.values()].sort((left, right) => right.createdAt - left.createdAt)
    const temp = `${JOBS_FILE}.${process.pid}.tmp`
    writeFileSync(temp, JSON.stringify(list, null, 2), 'utf8')
    renameSync(temp, JOBS_FILE)
  } catch (error) {
    log(`could not persist jobs: ${error?.message || String(error)}`)
  }
}

function addEvent(job, kind, text, tool) {
  appendCloudEvent(job, {
    at: Date.now(),
    kind,
    text: redact(text),
    ...(tool ? { tool } : {})
  })
}

/* ------------------------------------------------------------------ */
/* Git and workspace helpers                                           */
/* ------------------------------------------------------------------ */

async function runGit(args, runtime, timeoutMs = GIT_TIMEOUT_MS) {
  try {
    const result = await execFileAsync('git', args, {
      env: childEnv(),
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      signal: runtime.controller.signal
    })
    return result.stdout || ''
  } catch (error) {
    if (runtime.controller.signal.aborted) throw new CloudCancelled()
    throw error
  }
}

function commandErrorText(error) {
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
  const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : ''
  return (stderr || stdout || error?.message || String(error)).slice(0, 1200)
}

async function prepareWorkspace(job, runtime) {
  const dir = workspaceDirFor(job.id)
  const repoDir = join(dir, 'repo')
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  addEvent(
    job,
    'log',
    isCloudRepoUrl(job.repo)
      ? 'Cloning repository URL into a managed workspace.'
      : 'Cloning local repository into a managed workspace.'
  )
  try {
    await runGit(['clone', '--quiet', '--', job.repo, repoDir], runtime)
  } catch (error) {
    if (error instanceof CloudCancelled) throw error
    throw new Error(`Could not clone the repository: ${redact(commandErrorText(error))}`)
  }
  return repoDir
}

async function commitChanges(job, repoDir, runtime) {
  await runGit(['-C', repoDir, 'add', '-A'], runtime)
  const status = (await runGit(['-C', repoDir, 'status', '--porcelain'], runtime)).trim()
  if (!status) return { changedFiles: [], commit: null }
  const changedFiles = status
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      let file = line.slice(3).trim()
      if (file.includes(' -> ')) file = file.split(' -> ').pop() || file
      return file.replace(/^"|"$/g, '')
    })
    .slice(0, 200)
  await runGit(['-C', repoDir, 'add', '-A'], runtime)
  const message = `SmartIDE cloud agent: ${job.title}`.slice(0, 240)
  await runGit(
    [
      '-C',
      repoDir,
      '-c',
      'user.name=SmartIDE Cloud Agent',
      '-c',
      'user.email=cloud-agent@smartide.local',
      'commit',
      '-q',
      '-m',
      message
    ],
    runtime
  )
  const commit = (await runGit(['-C', repoDir, 'rev-parse', 'HEAD'], runtime)).trim()
  return { changedFiles, commit }
}

/* ------------------------------------------------------------------ */
/* Confined tools                                                      */
/* ------------------------------------------------------------------ */

function workspacePath(repoDir, input) {
  const resolvedRoot = resolve(repoDir)
  const { relative, absolute } = resolveWorkspacePath(resolvedRoot, input)
  const normalized = resolve(absolute)
  if (!isInsideRoot(resolvedRoot, normalized)) {
    throw new Error('Path must stay inside the repository.')
  }
  return { relative, absolute: normalized }
}

async function realContained(repoDir, target) {
  const rootReal = await realpath(resolve(repoDir))
  let current = resolve(target)
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const currentReal = await realpath(current)
      if (!isInsideRoot(rootReal, currentReal)) {
        throw new Error('Path must stay inside the repository.')
      }
      return
    } catch (error) {
      if (error?.code === 'ENOENT') {
        const parent = dirname(current)
        if (parent === current) break
        current = parent
        continue
      }
      throw error
    }
  }
  throw new Error('Path must stay inside the repository.')
}

async function toolListFiles(repoDir, input) {
  const { relative, absolute } = workspacePath(repoDir, input?.path ?? '.')
  await realContained(repoDir, absolute)
  const info = await lstat(absolute)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error('Not a directory inside the repository.')
  }
  const skip = new Set(['.git', 'node_modules', '__pycache__', '.venv'])
  const results = []
  const walk = async (dir, prefix, depth) => {
    if (results.length >= MAX_LIST_ENTRIES || depth > 3) return
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (results.length >= MAX_LIST_ENTRIES) break
      if (skip.has(entry.name) || entry.isSymbolicLink()) continue
      const childPrefix = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        results.push(`${childPrefix}/`)
        await walk(join(dir, entry.name), childPrefix, depth + 1)
      } else if (entry.isFile()) {
        results.push(childPrefix)
      }
    }
  }
  await walk(absolute, relative, 0)
  return results.length ? results.join('\n') : '(empty directory)'
}

async function toolReadFile(repoDir, input) {
  if (typeof input?.path !== 'string' || !input.path.trim()) {
    throw new Error('read_file requires a relative file path.')
  }
  const { relative, absolute } = workspacePath(repoDir, input.path)
  if (!relative) throw new Error('read_file requires a relative file path.')
  await realContained(repoDir, absolute)
  const info = await lstat(absolute)
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error('read_file can only read regular files inside the repository.')
  }
  if (info.size > 2 * 1024 * 1024) {
    throw new Error(`File is too large to read (${info.size} bytes; limit 2 MB).`)
  }
  const length = Math.min(info.size, MAX_CLOUD_FILE_READ_BYTES)
  const buffer = Buffer.alloc(length)
  const handle = await open(absolute, 'r')
  let bytesRead = 0
  try {
    const result = await handle.read(buffer, 0, length, 0)
    bytesRead = result.bytesRead
  } finally {
    await handle.close()
  }
  let text = buffer.subarray(0, bytesRead).toString('utf8')
  if (info.size > MAX_CLOUD_FILE_READ_BYTES) {
    text += `\n… (truncated at ${MAX_CLOUD_FILE_READ_BYTES} bytes of ${info.size} bytes)`
  }
  return text || '(empty file)'
}

async function toolWriteFile(repoDir, input) {
  if (typeof input?.path !== 'string' || !input.path.trim()) {
    throw new Error('write_file requires a relative file path.')
  }
  if (typeof input.content !== 'string') {
    throw new Error('write_file requires string content.')
  }
  const bytes = Buffer.byteLength(input.content, 'utf8')
  if (bytes > MAX_CLOUD_FILE_WRITE_BYTES) {
    throw new Error(
      `File content is too large (${bytes} bytes; limit ${MAX_CLOUD_FILE_WRITE_BYTES} bytes).`
    )
  }
  const { relative, absolute } = workspacePath(repoDir, input.path)
  if (!relative) throw new Error('write_file requires a relative file path.')
  await realContained(repoDir, dirname(absolute))
  const existing = await lstat(absolute).catch(() => null)
  if (existing?.isSymbolicLink()) {
    throw new Error('Refusing to write through a symbolic link.')
  }
  if (existing && !existing.isFile()) {
    throw new Error('write_file target is not a regular file.')
  }
  await mkdir(dirname(absolute), { recursive: true })
  await realContained(repoDir, absolute)
  await writeFile(absolute, input.content, 'utf8')
  return `Wrote ${bytes} bytes to ${relative}.`
}

function toolRunCommand(job, repoDir, input, runtime) {
  const command = typeof input?.command === 'string' ? input.command.trim() : ''
  if (!isCloudCommandAllowed(command)) {
    return Promise.reject(
      new Error(
        'Command is not allowed by the cloud agent policy. Only tests, linters, builds, read-only git and simple relative file commands are permitted.'
      )
    )
  }
  return new Promise((resolvePromise, reject) => {
    let settled = false
    const child = exec(
      command,
      {
        cwd: resolve(repoDir),
        env: childEnv(),
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: 256 * 1024,
        windowsHide: true,
        signal: runtime.controller.signal
      },
      (error, stdout, stderr) => {
        if (settled) return
        settled = true
        if (runtime.child === child) runtime.child = null
        if (runtime.controller.signal.aborted || cancelRequested.has(job.id)) {
          reject(new CloudCancelled())
          return
        }
        const combined = [stdout || '', stderr || ''].filter(Boolean).join('\n').trim()
        if (error) {
          const code = typeof error.code === 'number' ? error.code : null
          const reason =
            code !== null
              ? `exit code ${code}`
              : error.killed
                ? 'timed out or killed'
                : error.message || 'command failed'
          const detail = combined ? `: ${combined.slice(0, 2000)}` : ''
          reject(new Error(`Command failed (${reason})${detail}`))
          return
        }
        resolvePromise((combined || '(no output)').slice(0, 8000))
      }
    )
    runtime.child = child
  })
}

function summarizeToolInput(name, input) {
  if (name === 'list_files') return typeof input?.path === 'string' ? input.path.slice(0, 120) : '.'
  if (name === 'read_file' || name === 'write_file') {
    return typeof input?.path === 'string' ? input.path.slice(0, 120) : ''
  }
  if (name === 'run_command') {
    return typeof input?.command === 'string' ? input.command.slice(0, 160) : ''
  }
  return ''
}

function firstLine(text, limit = 400) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

async function executeCloudTool(job, repoDir, rawName, rawInput, runtime) {
  const name = typeof rawName === 'string' ? rawName.trim() : ''
  const input = rawInput && typeof rawInput === 'object' ? rawInput : {}
  const summary = summarizeToolInput(name, input)
  const started = Date.now()
  try {
    if (!isCloudToolName(name)) {
      const message = `Unknown tool "${name.slice(0, 60)}". Available tools: ${CLOUD_AGENT_TOOLS.map((tool) => tool.name).join(', ')}.`
      addEvent(job, 'tool', `${name.slice(0, 60) || 'unknown'} → ${message}`, 'unknown')
      return { text: message, isError: true }
    }
    let output
    if (name === 'list_files') output = await toolListFiles(repoDir, input)
    else if (name === 'read_file') output = await toolReadFile(repoDir, input)
    else if (name === 'write_file') output = await toolWriteFile(repoDir, input)
    else if (name === 'run_command') output = await toolRunCommand(job, repoDir, input, runtime)
    const capped = output.length > 12_000 ? `${output.slice(0, 12_000)}\n… (truncated)` : output
    addEvent(
      job,
      'tool',
      `${name}(${summary}) → ${firstLine(capped, 500)} [${Date.now() - started}ms]`,
      name
    )
    return { text: capped, isError: false }
  } catch (error) {
    if (error instanceof CloudCancelled || runtime.controller.signal.aborted) {
      throw new CloudCancelled()
    }
    const message = redact(error?.message || String(error) || 'Tool failed.').slice(
      0,
      MAX_CLOUD_EVENT_TEXT
    )
    addEvent(job, 'tool', `${name || 'tool'}(${summary}) failed: ${message}`, name || 'tool')
    return { text: message, isError: true }
  }
}

/* ------------------------------------------------------------------ */
/* Model provider loops                                                */
/* ------------------------------------------------------------------ */

function buildSystemPrompt(job) {
  return [
    'You are SmartIDE Cloud Agent, an autonomous coding agent running on a managed cloud worker.',
    `You are working in a Git checkout on branch ${job.branch || 'smartide-cloud'}. All tool paths are relative to the repository root.`,
    'Inspect the repository, make minimal focused changes, and run relevant tests when possible.',
    'Never try to access files outside the repository or use the network. Do not create git commits or push; the daemon commits workspace changes when you finish.',
    'When done, reply with a concise summary of what you changed and how you verified it.'
  ].join('\n')
}

async function providerRequest(config, url, payload, runtime) {
  const signal = AbortSignal.any([
    runtime.controller.signal,
    AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
  ])
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers:
        config.provider === 'anthropic'
          ? {
              'content-type': 'application/json',
              'x-api-key': config.apiKey,
              'anthropic-version': '2023-06-01'
            }
          : {
              'content-type': 'application/json',
              authorization: `Bearer ${config.apiKey}`
            },
      body: JSON.stringify(payload),
      signal
    })
  } catch (error) {
    if (runtime.controller.signal.aborted) throw new CloudCancelled()
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Error('The model provider request timed out.')
    }
    throw new Error(
      `Could not reach the model provider: ${redact(error?.message || String(error), [config.apiKey])}`
    )
  }
  let text = ''
  try {
    text = await response.text()
  } catch {
    if (runtime.controller.signal.aborted) throw new CloudCancelled()
    throw new Error('Could not read the model provider response.')
  }
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  if (!response.ok) {
    const errorField = data?.error
    const detail =
      (errorField && typeof errorField === 'object' && typeof errorField.message === 'string'
        ? errorField.message
        : typeof errorField === 'string'
          ? errorField
          : typeof data?.message === 'string'
            ? data.message
            : '') ||
      text.slice(0, 300) ||
      `HTTP ${response.status}`
    throw new Error(
      `The model provider returned HTTP ${response.status}: ${redact(String(detail), [config.apiKey]).slice(0, 500)}`
    )
  }
  if (!data || typeof data !== 'object') {
    throw new Error('The model provider returned an invalid response.')
  }
  return data
}

async function runAnthropicLoop(job, repoDir, config, runtime) {
  const messages = [{ role: 'user', content: job.task }]
  const tools = CLOUD_AGENT_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema
  }))
  const url = cloudAnthropicMessagesUrl(config.baseUrl)
  let finalText = ''
  for (let turn = 0; turn < MAX_AGENT_TURNS; turn += 1) {
    if (runtime.controller.signal.aborted) throw new CloudCancelled()
    const data = await providerRequest(
      config,
      url,
      {
        model: config.model,
        max_tokens: 2048,
        system: buildSystemPrompt(job),
        messages,
        tools
      },
      runtime
    )
    const blocks = Array.isArray(data.content) ? data.content : []
    const textBlocks = blocks.filter(
      (block) => block?.type === 'text' && typeof block.text === 'string'
    )
    const toolUses = blocks.filter(
      (block) => block?.type === 'tool_use' && typeof block.name === 'string'
    )
    for (const block of textBlocks) {
      const text = block.text.trim()
      if (!text) continue
      finalText = text
      addEvent(job, 'assistant', text)
    }
    if (!toolUses.length) return finalText
    messages.push({ role: 'assistant', content: blocks })
    const results = []
    for (const block of toolUses) {
      if (runtime.controller.signal.aborted) throw new CloudCancelled()
      const input =
        block.input && typeof block.input === 'object' && !Array.isArray(block.input)
          ? block.input
          : {}
      const outcome = await executeCloudTool(job, repoDir, block.name, input, runtime)
      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: outcome.text,
        ...(outcome.isError ? { is_error: true } : {})
      })
    }
    messages.push({ role: 'user', content: results })
  }
  throw new Error('The cloud agent reached the maximum number of model turns without finishing.')
}

async function runOpenAiLoop(job, repoDir, config, runtime) {
  const messages = [
    { role: 'system', content: buildSystemPrompt(job) },
    { role: 'user', content: job.task }
  ]
  const tools = CLOUD_AGENT_TOOLS.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema
    }
  }))
  const url = cloudOpenAiChatUrl(config.baseUrl)
  let finalText = ''
  for (let turn = 0; turn < MAX_AGENT_TURNS; turn += 1) {
    if (runtime.controller.signal.aborted) throw new CloudCancelled()
    const data = await providerRequest(
      config,
      url,
      {
        model: config.model,
        messages,
        tools,
        tool_choice: 'auto'
      },
      runtime
    )
    const message = data.choices?.[0]?.message
    if (!message || typeof message !== 'object') {
      throw new Error('The model provider returned an empty response.')
    }
    const content =
      typeof message.content === 'string'
        ? message.content.trim()
        : Array.isArray(message.content)
          ? message.content
              .map((part) => (typeof part?.text === 'string' ? part.text : ''))
              .join('')
              .trim()
          : ''
    if (content) {
      finalText = content
      addEvent(job, 'assistant', content)
    }
    const toolCalls = Array.isArray(message.tool_calls)
      ? message.tool_calls.filter((call) => call?.function?.name)
      : []
    if (!toolCalls.length) return finalText
    messages.push({
      role: 'assistant',
      content: message.content ?? null,
      tool_calls: toolCalls
    })
    for (const call of toolCalls) {
      if (runtime.controller.signal.aborted) throw new CloudCancelled()
      let args = {}
      let parseFailed = false
      const rawArgs = call.function.arguments
      if (typeof rawArgs === 'string' && rawArgs.trim()) {
        try {
          args = JSON.parse(rawArgs)
          if (!args || typeof args !== 'object' || Array.isArray(args)) parseFailed = true
        } catch {
          parseFailed = true
        }
      }
      const outcome = parseFailed
        ? { text: 'Tool arguments were not valid JSON.', isError: true }
        : await executeCloudTool(job, repoDir, call.function.name, args, runtime)
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: outcome.text
      })
    }
  }
  throw new Error('The cloud agent reached the maximum number of model turns without finishing.')
}

async function runAgentLoop(job, repoDir, config, runtime) {
  addEvent(job, 'log', `Using ${config.provider} provider with model ${config.model}.`)
  if (config.provider === 'anthropic') return runAnthropicLoop(job, repoDir, config, runtime)
  return runOpenAiLoop(job, repoDir, config, runtime)
}

/* ------------------------------------------------------------------ */
/* Job lifecycle                                                       */
/* ------------------------------------------------------------------ */

function startJob(job) {
  const runtime = { controller: new AbortController(), child: null }
  active.set(job.id, runtime)
  runJob(job, runtime)
    .catch((error) => {
      log(`unexpected job error ${job.id}: ${error?.message || String(error)}`)
    })
    .finally(() => {
      active.delete(job.id)
      cancelRequested.delete(job.id)
      persistNow()
      pump()
    })
}

async function runJob(job, runtime) {
  const { signal } = runtime.controller
  job.status = 'running'
  job.startedAt = Date.now()
  job.endedAt = null
  job.error = null
  job.result = null
  job.commit = null
  job.branch = null
  job.changedFiles = []
  addEvent(job, 'log', 'Starting cloud agent job.')
  persistNow()
  log(`job ${job.id} running`)
  try {
    const config = resolveCloudProviderConfig(process.env, job.provider, job.model)
    job.provider = config.provider
    job.model = config.model
    const repoDir = await prepareWorkspace(job, runtime)
    job.branch = cloudJobBranch(job.id)
    await runGit(['-C', repoDir, 'checkout', '-q', '-b', job.branch], runtime)
    addEvent(job, 'log', `Prepared workspace on branch ${job.branch}.`)
    persistNow()
    const result = await runAgentLoop(job, repoDir, config, runtime)
    if (signal.aborted || cancelRequested.has(job.id)) throw new CloudCancelled()
    const committed = await commitChanges(job, repoDir, runtime)
    if (signal.aborted || cancelRequested.has(job.id)) throw new CloudCancelled()
    job.changedFiles = committed.changedFiles
    job.commit = committed.commit
    job.result = result ? result.slice(0, MAX_CLOUD_RESULT_CHARS) : null
    job.status = 'done'
    job.endedAt = Date.now()
    addEvent(
      job,
      'log',
      committed.commit
        ? `Committed ${committed.commit.slice(0, 10)} on ${job.branch} (${committed.changedFiles.length} file(s)); not pushed.`
        : 'Finished with no file changes.'
    )
    persistNow()
    log(`job ${job.id} done${committed.commit ? ` commit ${committed.commit.slice(0, 10)}` : ''}`)
  } catch (error) {
    const cancelled =
      cancelRequested.has(job.id) ||
      signal.aborted ||
      error instanceof CloudCancelled ||
      error?.name === 'AbortError'
    if (cancelled) {
      job.status = 'cancelled'
      job.endedAt = Date.now()
      job.error = null
      addEvent(job, 'log', 'Job cancelled.')
      log(`job ${job.id} cancelled`)
    } else {
      job.status = 'failed'
      job.endedAt = Date.now()
      const message = redact(error?.message || String(error) || 'Cloud agent job failed.')
      job.error = message.slice(0, 2000)
      addEvent(job, 'error', message)
      log(`job ${job.id} failed: ${message.slice(0, 300)}`)
    }
    persistNow()
  }
}

function pump() {
  while (active.size < MAX_CONCURRENCY && queue.length) {
    const id = queue.shift()
    if (!id) break
    const job = jobs.get(id)
    if (!job || job.status !== 'queued') continue
    startJob(job)
  }
}

function createJob(rawInput) {
  const input = validateCloudJobInput(rawInput)
  const now = Date.now()
  let id = ''
  do {
    id = `job-${now.toString(36)}-${randomBytes(3).toString('hex')}`
  } while (jobs.has(id))
  /** @type {any} */
  const job = {
    id,
    title: input.title || 'Cloud agent task',
    task: input.task,
    repo: input.repo,
    provider: input.provider ?? null,
    model: input.model ?? null,
    status: 'queued',
    createdAt: now,
    startedAt: null,
    endedAt: null,
    error: null,
    events: [],
    branch: null,
    commit: null,
    changedFiles: [],
    result: null
  }
  addEvent(job, 'log', 'Queued for a cloud agent worker.')
  jobs.set(id, job)
  queue.push(id)
  persistNow()
  log(`job ${id} queued`)
  pump()
  return job
}

function cancelJob(id) {
  const job = jobs.get(id)
  if (!job) throw httpError(404, 'Job not found.')
  if (job.status === 'queued') {
    const index = queue.indexOf(id)
    if (index >= 0) queue.splice(index, 1)
    job.status = 'cancelled'
    job.endedAt = Date.now()
    addEvent(job, 'log', 'Job cancelled before it started.')
    persistNow()
    log(`job ${job.id} cancelled`)
    return job
  }
  if (job.status === 'running') {
    cancelRequested.add(id)
    const runtime = active.get(id)
    if (runtime) {
      try {
        runtime.controller.abort()
      } catch {
        // ignore
      }
      if (runtime.child) {
        try {
          runtime.child.kill()
        } catch {
          // ignore
        }
      }
    }
    addEvent(job, 'log', 'Cancellation requested.')
    persistNow()
    return job
  }
  return job
}

async function deleteJob(id) {
  const job = jobs.get(id)
  if (!job) throw httpError(404, 'Job not found.')
  if (job.status === 'queued' || job.status === 'running') {
    throw httpError(409, 'Cancel the job before deleting it.')
  }
  jobs.delete(id)
  await rm(workspaceDirFor(id), { recursive: true, force: true }).catch(() => undefined)
  persistNow()
  log(`job ${id} deleted`)
}

/* ------------------------------------------------------------------ */
/* HTTP server                                                         */
/* ------------------------------------------------------------------ */

function tokenMatches(header) {
  if (typeof header !== 'string') return false
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match) return false
  const given = createHash('sha256').update(match[1], 'utf8').digest()
  const expected = createHash('sha256').update(TOKEN, 'utf8').digest()
  return timingSafeEqual(given, expected)
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store'
  })
  res.end(body)
}

function readJsonBody(req, limit = MAX_REQUEST_BYTES) {
  return new Promise((resolvePromise, reject) => {
    let settled = false
    let size = 0
    const chunks = []
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        fail(httpError(413, 'Request body is too large.'))
        return
      }
      chunks.push(chunk)
    })
    req.on('error', (error) => fail(error))
    req.on('end', () => {
      if (settled) return
      settled = true
      if (!chunks.length) {
        resolvePromise({})
        return
      }
      try {
        resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(httpError(400, 'Request body must be valid JSON.'))
      }
    })
  })
}

function sortedJobs() {
  return [...jobs.values()].sort((left, right) => right.createdAt - left.createdAt)
}

async function handleRequest(req, res) {
  const url = new URL(req.url || '/', 'http://localhost')
  const method = (req.method || 'GET').toUpperCase()
  if (method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      service: 'smartide-cloud-agent',
      version: VERSION,
      running: active.size,
      queued: queue.length,
      concurrency: MAX_CONCURRENCY,
      uptimeMs: Date.now() - STARTED_AT
    })
  }
  const jobRoute = /^\/v1\/jobs(?:\/([^/]+))?(?:\/(cancel))?$/.exec(url.pathname)
  if (!jobRoute) return sendJson(res, 404, { error: 'Not found.' })
  if (!tokenMatches(req.headers.authorization)) {
    res.setHeader('www-authenticate', 'Bearer')
    return sendJson(res, 401, { error: 'Unauthorized.' })
  }
  const rawId = jobRoute[1]
  const action = jobRoute[2]
  if (rawId !== undefined) {
    let id
    try {
      id = decodeURIComponent(rawId)
    } catch {
      throw httpError(400, 'Invalid job id.')
    }
    if (!isSafeCloudJobId(id)) throw httpError(400, 'Invalid job id.')
    if (!action) {
      if (method === 'GET') {
        const job = jobs.get(id)
        if (!job) throw httpError(404, 'Job not found.')
        return sendJson(res, 200, { job })
      }
      if (method === 'DELETE') {
        await deleteJob(id)
        return sendJson(res, 200, { ok: true })
      }
      return sendJson(res, 405, { error: 'Method not allowed.' })
    }
    if (action === 'cancel') {
      if (method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' })
      const job = cancelJob(id)
      return sendJson(res, 200, { job })
    }
  }
  if (method === 'GET') {
    return sendJson(res, 200, { jobs: sortedJobs() })
  }
  if (method === 'POST') {
    const body = await readJsonBody(req)
    let job
    try {
      job = createJob(body)
    } catch (error) {
      if (typeof error?.status === 'number') throw error
      throw httpError(400, error?.message || 'Invalid job request.')
    }
    return sendJson(res, 201, { job })
  }
  return sendJson(res, 405, { error: 'Method not allowed.' })
}

const server = createServer((req, res) => {
  void handleRequest(req, res).catch((error) => {
    const status = typeof error?.status === 'number' ? error.status : 500
    const message = redact(error?.message || 'Request failed.')
    if (status >= 500) log(`request error: ${message}`)
    if (!res.headersSent) {
      sendJson(res, status, { error: status >= 500 ? 'Internal error.' : message })
    } else {
      try {
        res.end()
      } catch {
        // ignore
      }
    }
  })
})

let closing = false
function shutdown(signal) {
  if (closing) return
  closing = true
  log(`received ${signal}; shutting down`)
  for (const [id, runtime] of active) {
    cancelRequested.add(id)
    try {
      runtime.controller.abort()
    } catch {
      // ignore
    }
    if (runtime.child) {
      try {
        runtime.child.kill()
      } catch {
        // ignore
      }
    }
  }
  persistNow()
  try {
    server.close()
  } catch {
    // ignore
  }
  setTimeout(() => process.exit(0), 100).unref()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

requireLicense()
loadJobs()
server.on('error', (error) => {
  console.error(`smartide-cloud-agent: server error: ${redact(error?.message || String(error))}`)
  process.exit(1)
})
server.listen(PORT, HOST, () => {
  const address = server.address()
  const actualPort = address && typeof address === 'object' ? address.port : PORT
  const displayHost = HOST.includes(':') ? `[${HOST}]` : HOST
  console.log(`smartide-cloud-agent ${VERSION} listening on http://${displayHost}:${actualPort}`)
  log(`data dir ${DATA_DIR}`)
  pump()
})
