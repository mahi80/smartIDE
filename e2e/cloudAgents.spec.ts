import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  ensureSafeStorage,
  expect,
  launchSmartIde,
  makeProject,
  test,
  userDataDir
} from './support/app'

const REPO_ROOT = resolve(__dirname, '..')
const DAEMON = join(REPO_ROOT, 'cloud', 'agentd.mjs')
const TOKEN = 'e2e-cloud-daemon-token-123456'
const MODEL_KEY = 'e2e-fake-model-key'

function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (
      /^(ANTHROPIC_|OPENAI_|OPENROUTER_|OPENCODE_|SMARTIDE_CLOUD_)/.test(key) ||
      /^(SMARTIDE_|GITHUB_TOKEN|GH_TOKEN|GEMINI_|GOOGLE_|AWS_)/.test(key)
    ) {
      delete env[key]
    }
  }
  return { ...env, ...extra }
}

async function startCloudFake(): Promise<{
  url: string
  requests: Array<Record<string, any>>
  close: () => Promise<void>
}> {
  const requests: Array<Record<string, any>> = []
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      res.setHeader('content-type', 'application/json')
      if ((req.url || '') !== '/v1/messages') {
        res.statusCode = 404
        res.end(JSON.stringify({ error: { message: 'not found' } }))
        return
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any>
      requests.push(body)
      const hasToolResult =
        Array.isArray(body.messages) &&
        body.messages.some((message: any) => message?.role === 'user' && Array.isArray(message?.content))
      const payload = hasToolResult
        ? { content: [{ type: 'text', text: 'Created notes/e2e.txt on the cloud daemon.' }] }
        : {
            content: [
              { type: 'tool_use', id: 'toolu_list', name: 'list_files', input: {} },
              {
                type: 'tool_use',
                id: 'toolu_write',
                name: 'write_file',
                input: { path: 'notes/e2e.txt', content: 'cloud e2e\n' }
              }
            ]
          }
      const text = JSON.stringify(payload)
      res.statusCode = 200
      res.setHeader('content-length', Buffer.byteLength(text))
      res.end(text)
    })
  })
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
    }
  }
}

function startCloudDaemon(env: Record<string, string>): Promise<{ url: string; output: () => string; stop: () => Promise<void> }> {
  return new Promise((resolvePromise, reject) => {
    const child: ChildProcess = spawn(
      process.execPath,
      ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', DAEMON],
      { env: cleanEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    )
    let out = ''
    const timer = setTimeout(() => reject(new Error(`cloud daemon did not start:\n${out}`)), 15_000)
    const onData = (chunk: Buffer): void => {
      out += chunk.toString('utf8')
      const match = /listening on (http:\/\/\S+)/.exec(out)
      if (match) {
        clearTimeout(timer)
        resolvePromise({
          url: match[1],
          output: () => out,
          stop: async () => {
            if (child.exitCode !== null) return
            const exited = new Promise<void>((r) => child.once('exit', () => r()))
            child.kill()
            await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 3000))])
          }
        })
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`cloud daemon exited early (${code}):\n${out}`))
    })
  })
}

function closedPort(): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = address && typeof address === 'object' ? address.port : 0
      server.close(() => resolvePromise(port))
    })
  })
}

test.describe('Hub — cloud agents', () => {
  test('connects to a standalone daemon, runs a job, shows the result and deletes it', async () => {
    const fake = await startCloudFake()
    const tempRoot = mkdtempSync(join(tmpdir(), 'smartide-cloud-e2e-'))
    const dataDir = join(tempRoot, 'data')
    const repo = makeProject({ 'README.md': '# Cloud E2E\n', 'notes/keep.txt': 'keep\n' }, { git: true })
    let daemon: Awaited<ReturnType<typeof startCloudDaemon>> | null = null
    const smart = await launchSmartIde(null, { withKey: false })
    try {
      const unreachablePort = await closedPort()
      daemon = await startCloudDaemon({
        SMARTIDE_CLOUD_TOKEN: TOKEN,
        SMARTIDE_CLOUD_DATA: dataDir,
        SMARTIDE_CLOUD_HOST: '127.0.0.1',
        SMARTIDE_CLOUD_PORT: '0',
        SMARTIDE_CLOUD_CONCURRENCY: '1',
        ANTHROPIC_API_KEY: MODEL_KEY,
        ANTHROPIC_BASE_URL: fake.url
      })
      await ensureSafeStorage(smart)

      await smart.ide.locator('.ide-actions').getByRole('button', { name: 'Hub', exact: true }).click()
      const hub = smart.ide.locator('.hub-sheet')
      await expect(hub).toBeVisible()
      await hub.locator('.hub-tabs').getByRole('button', { name: 'Cloud', exact: true }).click()
      await expect(hub).toContainText('Daemon connection')
      await expect(hub).toContainText('Start a cloud job')

      const endpoint = hub.getByLabel('Endpoint')
      const token = hub.getByLabel('Daemon token')
      await endpoint.fill(daemon.url)
      await token.fill(TOKEN)
      await expect(token).toHaveAttribute('type', 'password')

      await hub.getByRole('button', { name: 'Test connection', exact: true }).click()
      await expect(hub.locator('.hint').filter({ hasText: 'Connection OK' })).toContainText(
        'daemon v0.1.0, token accepted.'
      )

      // Before saving, the connection file does not exist yet.
      const storeFile = join(userDataDir(smart.home), 'cloudAgents.json')
      expect(existsSync(storeFile)).toBe(false)

      await hub.getByRole('button', { name: 'Save connection', exact: true }).click()
      await expect(hub.locator('.hint').filter({ hasText: 'Connection saved.' })).toBeVisible()
      await expect(hub.getByLabel('Daemon token')).toHaveValue('')
      await expect(hub.getByLabel('Daemon token')).toHaveAttribute('placeholder', 'Saved token — leave blank to keep')
      await expect(
        hub.locator('.hint').filter({ hasText: 'Daemon reachable (v0.1.0). Token saved.' })
      ).toBeVisible()

      // The token is encrypted at rest and never rendered in the UI.
      const stored = JSON.parse(readFileSync(storeFile, 'utf8'))
      expect(stored.endpoint).toBe(daemon.url)
      expect(typeof stored.tokenEnc).toBe('string')
      expect(readFileSync(storeFile, 'utf8')).not.toContain(TOKEN)
      expect(await hub.innerText()).not.toContain(TOKEN)
      await expect(hub.locator('input[type="password"]')).toHaveValue('')

      // Start a job against a local repository fixture.
      await hub.getByLabel('Title (optional)').fill('E2E cloud job')
      await hub.getByLabel('Repository URL').fill(repo)
      await hub.getByLabel('Task').fill('Create notes/e2e.txt in the repository')
      await hub.getByRole('button', { name: 'Start job', exact: true }).click()

      const card = hub.locator('.hub-card').filter({ hasText: 'E2E cloud job' })
      await expect(card).toBeVisible({ timeout: 15_000 })
      const jobId = await card.getAttribute('data-job-id')
      expect(jobId).toMatch(/^job-[a-z0-9-]+$/)
      await expect(card).toHaveAttribute('data-job-status', 'done', { timeout: 30_000 })
      await expect(card.locator('.hub-pill')).toHaveText('done')
      await expect(card).toContainText('anthropic:claude-sonnet-4-5')
      await expect(card).toContainText('Result')
      await expect(card).toContainText('Created notes/e2e.txt on the cloud daemon.')
      await expect(card).toContainText('notes/e2e.txt')
      await expect(card).toContainText(`branch smartide-cloud/${jobId}`)
      await expect(card).toContainText('commit ')
      const log = card.locator('pre.hub-output').last()
      await expect(log).toContainText('list_files(.)')
      await expect(log).toContainText('write_file(notes/e2e.txt)')
      await expect(log).toContainText('not pushed')

      // The daemon wrote and committed inside its own managed workspace.
      const workRepo = join(dataDir, 'workspaces', jobId as string, 'repo')
      expect(readFileSync(join(workRepo, 'notes', 'e2e.txt'), 'utf8')).toBe('cloud e2e\n')
      const commit = await card.locator('.hub-tag').filter({ hasText: 'commit ' }).innerText()
      expect(commit.trim().replace(/^commit\s+/, '')).toMatch(/^[0-9a-f]{10}$/)
      expect(fake.requests.length).toBeGreaterThanOrEqual(2)
      expect(fake.requests[0].model).toBe('claude-sonnet-4-5')
      // The source fixture repository is untouched.
      expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# Cloud E2E\n')
      expect(existsSync(join(repo, 'notes', 'e2e.txt'))).toBe(false)

      // Delete the finished job from the UI.
      await card.getByRole('button', { name: 'Delete', exact: true }).click()
      await expect(hub.locator('.hub-card')).toHaveCount(0)
      await expect(hub.locator('.hint').filter({ hasText: 'No cloud jobs yet.' })).toBeVisible()
      expect(existsSync(join(dataDir, 'workspaces', jobId as string))).toBe(false)

      // An unreachable endpoint reports a clear error and does not save.
      await endpoint.fill(`http://127.0.0.1:${unreachablePort}`)
      await hub.getByRole('button', { name: 'Test connection', exact: true }).click()
      await expect(hub.locator('.hint.warn').filter({ hasText: /Could not reach the cloud agent/ })).toBeVisible()
      expect(JSON.parse(readFileSync(storeFile, 'utf8')).endpoint).toBe(daemon.url)
      expect(daemon.output()).not.toContain(TOKEN)
    } finally {
      await smart.close()
      if (daemon) await daemon.stop()
      await fake.close()
      rmSync(tempRoot, { recursive: true, force: true })
      rmSync(repo, { recursive: true, force: true })
    }
  })
})
