import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expiredState, sealState } from '../src/main/licenseCore.ts'

const DAEMON = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'cloud', 'agentd.mjs')
const TOKEN = 'cloud-test-token-0123456789'
const ANTHROPIC_KEY = 'test-anthropic-key-0001'
const OPENAI_KEY = 'test-openai-key-0001'

function git(args: string[], cwd?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  }).trim()
}

function makeFixtureRepo(dir: string): string {
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'README.md'), '# Cloud fixture\n', 'utf8')
  writeFileSync(join(dir, 'src', 'app.txt'), 'before\n', 'utf8')
  git(['init', '-q'], dir)
  git(['-C', dir, 'checkout', '-q', '-b', 'main'])
  git(['-C', dir, 'add', '-A'])
  git(['-C', dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-q', '-m', 'Initial fixture'])
  return dir
}

interface FakeProvider {
  url: string
  anthropicRequests: Array<{ headers: Record<string, unknown>; body: Record<string, any> }>
  openaiRequests: Array<{ url: string; headers: Record<string, unknown>; body: Record<string, any> }>
  close: () => Promise<void>
}

async function startFakeProvider(): Promise<FakeProvider> {
  const anthropicRequests: FakeProvider['anthropicRequests'] = []
  const openaiRequests: FakeProvider['openaiRequests'] = []
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      let body: Record<string, any> = {}
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        body = {}
      }
      const url = req.url || '/'
      const headers = req.headers as Record<string, unknown>
      const send = (payload: unknown): void => {
        const text = JSON.stringify(payload)
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
        res.end(text)
      }
      const serialized = JSON.stringify(body)
      if (serialized.includes('HANG_MARKER')) {
        const timer = setTimeout(() => {
          if (!res.writableEnded) send({ content: [{ type: 'text', text: 'too late' }] })
        }, 30_000)
        res.on('close', () => clearTimeout(timer))
        return
      }
      if (url === '/v1/messages') {
        anthropicRequests.push({ headers, body })
        const text = serialized
        if (text.includes('Resume work')) {
          send({ content: [{ type: 'text', text: 'Resumed job complete.' }] })
          return
        }
        const hasToolResult = Array.isArray(body.messages)
          ? body.messages.some(
              (message: any) => message?.role === 'user' && Array.isArray(message?.content)
            )
          : false
        if (!hasToolResult) {
          send({
            content: [
              { type: 'text', text: 'Inspecting the repository first.' },
              { type: 'tool_use', id: 'toolu_list', name: 'list_files', input: {} },
              { type: 'tool_use', id: 'toolu_read', name: 'read_file', input: { path: 'README.md' } },
              {
                type: 'tool_use',
                id: 'toolu_write',
                name: 'write_file',
                input: { path: 'notes/cloud.txt', content: 'hello from the cloud agent\n' }
              },
              { type: 'tool_use', id: 'toolu_git', name: 'run_command', input: { command: 'git status' } },
              { type: 'tool_use', id: 'toolu_blocked', name: 'run_command', input: { command: 'rm -rf /' } },
              { type: 'tool_use', id: 'toolu_escape', name: 'read_file', input: { path: '../secret.txt' } },
              {
                type: 'tool_use',
                id: 'toolu_dotgit',
                name: 'write_file',
                input: { path: '.git/config', content: 'pwned' }
              }
            ]
          })
          return
        }
        send({
          content: [{ type: 'text', text: 'Updated notes/cloud.txt and verified the workspace.' }]
        })
        return
      }
      if (url === '/v1/chat/completions') {
        openaiRequests.push({ url, headers, body })
        const hasToolMessage = Array.isArray(body.messages)
          ? body.messages.some((message: any) => message?.role === 'tool')
          : false
        if (!hasToolMessage) {
          send({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_write',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({ path: 'hello.txt', content: 'hello openai loop\n' })
                      }
                    },
                    {
                      id: 'call_badjson',
                      type: 'function',
                      function: { name: 'read_file', arguments: '{not json' }
                    }
                  ]
                }
              }
            ]
          })
          return
        }
        send({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'OpenAI loop finished the hello.txt change.'
              }
            }
          ]
        })
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'not found' }))
    })
  })
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  return {
    url: `http://127.0.0.1:${port}`,
    anthropicRequests,
    openaiRequests,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()))
    }
  }
}

interface DaemonHandle {
  url: string
  output: () => string
  stop: () => Promise<void>
}

function baseEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of [
    'SMARTIDE_CLOUD_TOKEN',
    'SMARTIDE_LICENSE_KEY',
    'SMARTIDE_LICENSE_FILE',
    'SMARTIDE_CLOUD_DATA',
    'SMARTIDE_CLOUD_HOST',
    'SMARTIDE_CLOUD_PORT',
    'SMARTIDE_CLOUD_CONCURRENCY',
    'SMARTIDE_CLOUD_PROVIDER',
    'SMARTIDE_CLOUD_MODEL',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'OPENROUTER_API_KEY',
    'OPENROUTER_BASE_URL',
    'OPENCODE_API_KEY',
    'OPENCODE_BASE_URL'
  ]) {
    delete env[key]
  }
  return { ...env, ...extra }
}

function startDaemon(env: Record<string, string>): Promise<DaemonHandle> {
  return new Promise((resolvePromise, reject) => {
    const child: ChildProcess = spawn(
      process.execPath,
      ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', DAEMON],
      { env: baseEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    )
    let out = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error(`daemon did not start in time. Output:\n${out}`))
    }, 15_000)
    const onData = (chunk: Buffer): void => {
      out += chunk.toString('utf8')
      const match = /listening on (http:\/\/\S+)/.exec(out)
      if (match && !settled) {
        settled = true
        clearTimeout(timer)
        resolvePromise({
          url: match[1],
          output: () => out,
          stop: async () => {
            if (child.exitCode !== null || child.killed) return
            const exited = new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()))
            child.kill()
            await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 3000))])
          }
        })
      }
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('exit', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`daemon exited early with code ${code}. Output:\n${out}`))
    })
  })
}

async function api(
  base: string,
  path: string,
  options: { method?: string; token?: string | null; body?: unknown } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (options.token) headers.authorization = `Bearer ${options.token}`
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${base}${path}`, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
  })
  const text = await response.text()
  let data: any = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { status: response.status, data }
}

function runDaemonExpectExit(env: Record<string, string>): Promise<{ code: number | null; output: string }> {
  return new Promise((resolvePromise) => {
    const child: ChildProcess = spawn(
      process.execPath,
      ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', DAEMON],
      { env: baseEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    )
    let out = ''
    const timer = setTimeout(() => child.kill(), 15_000)
    const onData = (chunk: Buffer): void => {
      out += chunk.toString('utf8')
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolvePromise({ code, output: out })
    })
  })
}

async function waitForJob(
  base: string,
  id: string,
  predicate: (job: any) => boolean,
  timeoutMs = 25_000
): Promise<any> {
  const deadline = Date.now() + timeoutMs
  let last: any = null
  while (Date.now() < deadline) {
    const { status, data } = await api(base, `/v1/jobs/${id}`, { token: TOKEN })
    if (status === 200) {
      last = data.job
      if (predicate(last)) return last
    }
    await new Promise((r) => setTimeout(r, 120))
  }
  throw new Error(`job ${id} did not reach the expected state in time. Last: ${JSON.stringify(last, null, 2)}`)
}

test('cloud daemon runs confined coding jobs over HTTP with auth, provider loops, cancellation and persistence', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'smartide-cloud-test-'))
  const repo = makeFixtureRepo(join(workspace, 'source-repo'))
  const dataDir = join(workspace, 'data')
  const dataDir2 = join(workspace, 'data-restart')
  const licenceFile = join(workspace, 'licence-state.json')
  const licenceNow = Date.now()
  writeFileSync(
    licenceFile,
    sealState({
      firstRunAt: licenceNow - 1_000,
      lastSeenAt: licenceNow,
      highWaterAt: licenceNow,
      usedMs: 0
    }),
    'utf8'
  )
  const fake = await startFakeProvider()
  const initialHead = git(['-C', repo, 'rev-parse', 'HEAD'])
  let daemon: DaemonHandle | null = null

  try {
    daemon = await startDaemon({
      SMARTIDE_CLOUD_TOKEN: TOKEN,
      SMARTIDE_LICENSE_FILE: licenceFile,
      SMARTIDE_CLOUD_DATA: dataDir,
      SMARTIDE_CLOUD_HOST: '127.0.0.1',
      SMARTIDE_CLOUD_PORT: '0',
      SMARTIDE_CLOUD_CONCURRENCY: '1',
      ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      ANTHROPIC_BASE_URL: fake.url,
      OPENAI_API_KEY: OPENAI_KEY,
      OPENAI_BASE_URL: `${fake.url}/v1`
    })
    const base = daemon.url

    const health = await api(base, '/health')
    assert.equal(health.status, 200)
    assert.equal(health.data.ok, true)
    assert.equal(health.data.service, 'smartide-cloud-agent')
    assert.equal(health.data.version, '0.1.0')
    assert.equal(health.data.concurrency, 1)

    assert.equal((await api(base, '/v1/jobs')).status, 401)
    assert.equal((await api(base, '/v1/jobs', { token: 'wrong-token-abcdefgh' })).status, 401)
    assert.equal((await api(base, '/v1/jobs', { token: TOKEN })).status, 200)
    assert.equal((await api(base, '/v1/nope', { token: TOKEN })).status, 404)

    const invalid = await api(base, '/v1/jobs', {
      method: 'POST',
      token: TOKEN,
      body: { task: '   ', repo }
    })
    assert.equal(invalid.status, 400)
    assert.match(String(invalid.data.error), /Describe the task/)

    const creds = await api(base, '/v1/jobs', {
      method: 'POST',
      token: TOKEN,
      body: { task: 'Do work', repo: 'https://user:secret@github.com/o/r.git' }
    })
    assert.equal(creds.status, 400)
    assert.match(String(creds.data.error), /must not contain credentials/)

    // Anthropic loop
    const created = await api(base, '/v1/jobs', {
      method: 'POST',
      token: TOKEN,
      body: {
        title: 'Cloud smoke job',
        task: 'Create notes/cloud.txt and verify the workspace',
        repo,
        provider: 'anthropic',
        model: 'claude-test-1'
      }
    })
    assert.equal(created.status, 201)
    const jobId: string = created.data.job.id
    assert.match(jobId, /^job-[a-z0-9-]+$/)
    const job1 = await waitForJob(base, jobId, (job) => job.status === 'done' || job.status === 'failed')
    assert.equal(job1.status, 'done', `job failed: ${job1.error}`)
    assert.equal(job1.title, 'Cloud smoke job')
    assert.equal(job1.result, 'Updated notes/cloud.txt and verified the workspace.')
    assert.equal(job1.branch, `smartide-cloud/${jobId}`)
    assert.match(String(job1.commit), /^[0-9a-f]{40}$/)
    assert.deepEqual(job1.changedFiles, ['notes/cloud.txt'])
    assert.equal(job1.provider, 'anthropic')
    assert.equal(job1.model, 'claude-test-1')

    const events: Array<{ kind: string; text: string; tool?: string }> = job1.events
    assert.ok(events.some((e) => e.kind === 'assistant' && e.text.includes('Inspecting the repository')))
    assert.ok(events.some((e) => e.kind === 'assistant' && e.text.includes('Updated notes/cloud.txt')))
    assert.ok(events.some((e) => e.kind === 'tool' && e.tool === 'list_files' && e.text.includes('README.md')))
    assert.ok(events.some((e) => e.kind === 'tool' && e.tool === 'read_file' && e.text.includes('# Cloud fixture')))
    assert.ok(events.some((e) => e.kind === 'tool' && e.tool === 'write_file' && e.text.includes('Wrote 27 bytes')))
    assert.ok(events.some((e) => e.kind === 'tool' && e.tool === 'run_command' && e.text.includes('notes/')))
    assert.ok(
      events.some((e) => e.kind === 'tool' && e.text.includes('rm -rf /') && e.text.includes('not allowed'))
    )
    assert.ok(
      events.some((e) => e.kind === 'tool' && e.text.includes('../secret.txt') && e.text.includes('inside the repository'))
    )
    assert.ok(
      events.some((e) => e.kind === 'tool' && e.text.includes('.git/config') && e.text.includes('.git directory is off limits'))
    )
    assert.ok(events.some((e) => e.kind === 'log' && e.text.includes('not pushed')))
    const eventsText = JSON.stringify(events)
    assert.equal(eventsText.includes(TOKEN), false)
    assert.equal(eventsText.includes(ANTHROPIC_KEY), false)

    assert.equal(fake.anthropicRequests.length, 2)
    assert.equal(fake.anthropicRequests[0].headers['x-api-key'], ANTHROPIC_KEY)
    assert.equal(fake.anthropicRequests[0].headers['anthropic-version'], '2023-06-01')
    assert.equal(fake.anthropicRequests[0].body.model, 'claude-test-1')
    assert.deepEqual(
      fake.anthropicRequests[0].body.tools.map((tool: any) => tool.name).sort(),
      ['list_files', 'read_file', 'run_command', 'write_file']
    )

    // Workspace and commits stay local; the source repo is untouched.
    const workRepo = join(dataDir, 'workspaces', jobId, 'repo')
    assert.equal(readFileSync(join(workRepo, 'notes', 'cloud.txt'), 'utf8'), 'hello from the cloud agent\n')
    assert.equal(git(['-C', workRepo, 'rev-parse', '--abbrev-ref', 'HEAD']), `smartide-cloud/${jobId}`)
    assert.equal(git(['-C', workRepo, 'rev-parse', 'HEAD']), job1.commit)
    assert.match(git(['-C', workRepo, 'log', '-1', '--pretty=%s']), /SmartIDE cloud agent: Cloud smoke job/)
    assert.equal(git(['-C', repo, 'rev-parse', 'HEAD']), initialHead)
    assert.equal(git(['-C', repo, 'status', '--porcelain']), '')

    // OpenAI-compatible loop
    const created2 = await api(base, '/v1/jobs', {
      method: 'POST',
      token: TOKEN,
      body: {
        title: 'OpenAI loop job',
        task: 'Write hello.txt through the OpenAI-compatible loop',
        repo,
        provider: 'openai',
        model: 'gpt-test-1'
      }
    })
    assert.equal(created2.status, 201)
    const jobId2: string = created2.data.job.id
    const job2 = await waitForJob(base, jobId2, (job) => job.status === 'done' || job.status === 'failed')
    assert.equal(job2.status, 'done', `job failed: ${job2.error}`)
    assert.equal(job2.result, 'OpenAI loop finished the hello.txt change.')
    assert.deepEqual(job2.changedFiles, ['hello.txt'])
    assert.equal(
      readFileSync(join(dataDir, 'workspaces', jobId2, 'repo', 'hello.txt'), 'utf8'),
      'hello openai loop\n'
    )
    assert.ok(job2.events.some((e: any) => e.kind === 'tool' && e.text.includes('Wrote 18 bytes')))
    assert.equal(fake.openaiRequests.length, 2)
    assert.equal(fake.openaiRequests[0].url, '/v1/chat/completions')
    assert.equal(fake.openaiRequests[0].headers.authorization, `Bearer ${OPENAI_KEY}`)
    assert.equal(fake.openaiRequests[0].body.model, 'gpt-test-1')
    const badJsonTool = fake.openaiRequests[1].body.messages.find((m: any) => m.role === 'tool' && m.tool_call_id === 'call_badjson')
    assert.ok(badJsonTool)
    assert.match(String(badJsonTool.content), /not valid JSON/)

    // Delete a finished job removes it and its workspace.
    assert.equal(existsSync(join(dataDir, 'workspaces', jobId2)), true)
    const deletedFin = await api(base, `/v1/jobs/${jobId2}`, { method: 'DELETE', token: TOKEN })
    assert.equal(deletedFin.status, 200)
    assert.equal(existsSync(join(dataDir, 'workspaces', jobId2)), false)
    assert.equal((await api(base, `/v1/jobs/${jobId2}`, { token: TOKEN })).status, 404)

    // Running job cancellation + queued cancellation + active delete refusal.
    const hang = await api(base, '/v1/jobs', {
      method: 'POST',
      token: TOKEN,
      body: { title: 'Hanging job', task: 'HANG_MARKER please wait', repo, provider: 'anthropic' }
    })
    assert.equal(hang.status, 201)
    const hangId: string = hang.data.job.id
    await waitForJob(base, hangId, (job) => job.status === 'running')
    const queued = await api(base, '/v1/jobs', {
      method: 'POST',
      token: TOKEN,
      body: { title: 'Queued job', task: 'Queued work that never starts', repo, provider: 'anthropic' }
    })
    assert.equal(queued.status, 201)
    const queuedId: string = queued.data.job.id
    assert.equal(queued.data.job.status, 'queued')

    assert.equal((await api(base, `/v1/jobs/${hangId}`, { method: 'DELETE', token: TOKEN })).status, 409)
    assert.equal((await api(base, `/v1/jobs/${queuedId}`, { method: 'DELETE', token: TOKEN })).status, 409)

    const cancelledQueued = await api(base, `/v1/jobs/${queuedId}/cancel`, { method: 'POST', token: TOKEN })
    assert.equal(cancelledQueued.status, 200)
    assert.equal(cancelledQueued.data.job.status, 'cancelled')
    assert.equal((await api(base, `/v1/jobs/${queuedId}`, { method: 'DELETE', token: TOKEN })).status, 200)

    const cancelRunning = await api(base, `/v1/jobs/${hangId}/cancel`, { method: 'POST', token: TOKEN })
    assert.equal(cancelRunning.status, 200)
    assert.equal(cancelRunning.data.job.status, 'running')
    const cancelled = await waitForJob(base, hangId, (job) => job.status === 'cancelled' || job.status === 'failed')
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(cancelled.error, null)
    assert.ok(cancelled.events.some((e: any) => e.text === 'Job cancelled.'))
    assert.equal((await api(base, `/v1/jobs/${hangId}`, { method: 'DELETE', token: TOKEN })).status, 200)
    assert.equal(existsSync(join(dataDir, 'workspaces', hangId)), false)

    const listed = await api(base, '/v1/jobs', { token: TOKEN })
    assert.equal(listed.status, 200)
    assert.deepEqual(
      listed.data.jobs.map((job: any) => job.id),
      [jobId]
    )

    // jobs.json never stores secrets.
    const persisted = readFileSync(join(dataDir, 'jobs.json'), 'utf8')
    assert.equal(persisted.includes(TOKEN), false)
    assert.equal(persisted.includes(ANTHROPIC_KEY), false)
    assert.equal(persisted.includes(OPENAI_KEY), false)
    assert.equal(daemon.output().includes(TOKEN), false)
    assert.equal(daemon.output().includes(ANTHROPIC_KEY), false)
    await daemon.stop()
    daemon = null

    // Restart recovery: interrupted running job fails, queued job resumes and completes.
    mkdirSync(dataDir2, { recursive: true })
    const now = Date.now()
    const staleJob = {
      id: 'job-stale-1',
      title: 'Stale running job',
      task: 'Was running when the daemon stopped',
      repo,
      provider: null,
      model: null,
      status: 'running',
      createdAt: now - 5_000,
      startedAt: now - 4_000,
      endedAt: null,
      error: null,
      events: [],
      branch: null,
      commit: null,
      changedFiles: [],
      result: null
    }
    const resumeJob = {
      id: 'job-resume-1',
      title: 'Resumed queued job',
      task: 'Resume work after restart',
      repo,
      provider: null,
      model: null,
      status: 'queued',
      createdAt: now - 1_000,
      startedAt: null,
      endedAt: null,
      error: null,
      events: [],
      branch: null,
      commit: null,
      changedFiles: [],
      result: null
    }
    writeFileSync(join(dataDir2, 'jobs.json'), JSON.stringify([staleJob, resumeJob], null, 2), 'utf8')

    daemon = await startDaemon({
      SMARTIDE_CLOUD_TOKEN: TOKEN,
      SMARTIDE_LICENSE_FILE: licenceFile,
      SMARTIDE_CLOUD_DATA: dataDir2,
      SMARTIDE_CLOUD_HOST: '127.0.0.1',
      SMARTIDE_CLOUD_PORT: '0',
      SMARTIDE_CLOUD_CONCURRENCY: '1',
      ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      ANTHROPIC_BASE_URL: fake.url
    })
    const base2 = daemon.url
    const afterStale = await waitForJob(base2, 'job-stale-1', () => true)
    assert.equal(afterStale.status, 'failed')
    assert.equal(afterStale.error, 'The cloud agent daemon stopped while this job was running.')
    assert.ok(afterStale.events.some((e: any) => e.kind === 'error' && e.text.includes('stopped while')))
    const afterResume = await waitForJob(base2, 'job-resume-1', (job) => job.status === 'done' || job.status === 'failed')
    assert.equal(afterResume.status, 'done', `resumed job failed: ${afterResume.error}`)
    assert.equal(afterResume.result, 'Resumed job complete.')
    assert.equal(afterResume.commit, null)
    assert.deepEqual(afterResume.changedFiles, [])
    assert.ok(afterResume.events.some((e: any) => e.kind === 'log' && e.text.includes('Finished with no file changes')))
    assert.equal(afterResume.provider, 'anthropic')
    assert.equal(afterResume.model, 'claude-sonnet-4-5')
    const reloaded = JSON.parse(readFileSync(join(dataDir2, 'jobs.json'), 'utf8'))
    const staleReloaded = reloaded.find((job: any) => job.id === 'job-stale-1')
    assert.equal(staleReloaded.status, 'failed')
  } finally {
    if (daemon) await daemon.stop()
    await fake.close()
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('cloud daemon refuses to start without a valid licence state', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'smartide-cloud-licence-'))
  const base = {
    SMARTIDE_CLOUD_TOKEN: TOKEN,
    SMARTIDE_CLOUD_DATA: join(workspace, 'data')
  }
  try {
    const missing = await runDaemonExpectExit({
      ...base,
      SMARTIDE_LICENSE_FILE: join(workspace, 'missing.json')
    })
    assert.notEqual(missing.code, 0)
    assert.match(missing.output, /no SmartIDE licence or trial/i)

    const expiredFile = join(workspace, 'expired.json')
    writeFileSync(expiredFile, sealState(expiredState()), 'utf8')
    const expired = await runDaemonExpectExit({ ...base, SMARTIDE_LICENSE_FILE: expiredFile })
    assert.notEqual(expired.code, 0)
    assert.match(expired.output, /trial has ended/i)

    const tamperedFile = join(workspace, 'tampered.json')
    writeFileSync(
      tamperedFile,
      JSON.stringify({ v: 2, data: { firstRunAt: 1000, lastSeenAt: 1000, usedMs: 0 }, sig: 'forged' }),
      'utf8'
    )
    const tampered = await runDaemonExpectExit({ ...base, SMARTIDE_LICENSE_FILE: tamperedFile })
    assert.notEqual(tampered.code, 0)
    assert.match(tampered.output, /damaged or has been edited/i)

    const missingKey = await runDaemonExpectExit({
      ...base,
      SMARTIDE_LICENSE_FILE: expiredFile,
      SMARTIDE_LICENSE_KEY: ''
    })
    assert.notEqual(missingKey.code, 0)

    const badKey = await runDaemonExpectExit({
      ...base,
      SMARTIDE_LICENSE_KEY: 'SMARTIDE-not-a-real-key.signature'
    })
    assert.notEqual(badKey.code, 0)
    assert.match(badKey.output, /licence key/i)
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
})
