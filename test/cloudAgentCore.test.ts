import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CLOUD_AGENT_TOOLS,
  CLOUD_DEFAULT_ANTHROPIC_MODEL,
  CLOUD_DEFAULT_OPENAI_MODEL,
  MAX_CLOUD_EVENT_TEXT,
  MAX_CLOUD_EVENTS,
  appendCloudEvent,
  cloudAnthropicMessagesUrl,
  cloudJobBranch,
  cloudJobIsActive,
  cloudOpenAiChatUrl,
  isCloudCommandAllowed,
  isCloudRepoUrl,
  isCloudToolName,
  isSafeCloudJobId,
  normalizeCloudEndpoint,
  normalizeStoredCloudJob,
  normalizeWorkspaceRelative,
  redactCloudText,
  resolveCloudProviderConfig,
  resolveWorkspacePath,
  validateCloudJobInput,
  validateCloudRepo
} from '../src/shared/cloudAgentCore.ts'

test('normalizeCloudEndpoint adds scheme, strips trailing slash and /v1, rejects credentials', () => {
  assert.equal(normalizeCloudEndpoint('127.0.0.1:8791'), 'http://127.0.0.1:8791')
  assert.equal(normalizeCloudEndpoint('https://cloud.example.com/'), 'https://cloud.example.com')
  assert.equal(normalizeCloudEndpoint('https://cloud.example.com/v1/'), 'https://cloud.example.com')
  assert.equal(normalizeCloudEndpoint('http://localhost:9000/base/v1'), 'http://localhost:9000/base')
  assert.throws(() => normalizeCloudEndpoint(''), /Enter the cloud agent endpoint/)
  assert.throws(() => normalizeCloudEndpoint('ftp://host'), /http:\/\/ or https:\/\//)
  assert.throws(() => normalizeCloudEndpoint('http://user:pass@host:8791'), /credentials/)
  assert.throws(() => normalizeCloudEndpoint('http://host:8791/?x=1'), /query string or fragment/)
  assert.throws(() => normalizeCloudEndpoint('http://host:8791/#frag'), /query string or fragment/)
})

test('validateCloudRepo accepts https and absolute local paths, rejects embedded credentials and ssh', () => {
  assert.equal(validateCloudRepo(' https://github.com/owner/repo.git '), 'https://github.com/owner/repo.git')
  assert.equal(validateCloudRepo('C:\\work\\repo'), 'C:\\work\\repo')
  assert.equal(validateCloudRepo('/srv/repo'), '/srv/repo')
  assert.equal(isCloudRepoUrl('https://github.com/owner/repo.git'), true)
  assert.equal(isCloudRepoUrl('C:\\work\\repo'), false)
  assert.throws(() => validateCloudRepo(''), /Enter a Git repository/)
  assert.throws(() => validateCloudRepo('https://user:secret@github.com/o/r.git'), /must not contain credentials/)
  assert.throws(() => validateCloudRepo('https://token@github.com/o/r.git'), /must not contain credentials/)
  assert.throws(() => validateCloudRepo('http://github.com/o/r.git'), /https:\/\/ URL or a local path/)
  assert.throws(() => validateCloudRepo('git@github.com:owner/repo.git'), /SSH repository addresses/)
  assert.throws(() => validateCloudRepo('relative/repo'), /must be absolute/)
  assert.throws(() => validateCloudRepo('https://github.com/o/r\ngit'), /invalid characters/)
})

test('validateCloudJobInput trims fields, derives title, validates provider and model', () => {
  const clean = validateCloudJobInput({
    task: '  Fix the failing test\nsecond line  ',
    repo: 'https://github.com/owner/repo.git',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5'
  })
  assert.equal(clean.title, 'Fix the failing test')
  assert.equal(clean.task, 'Fix the failing test\nsecond line')
  assert.equal(clean.provider, 'anthropic')
  assert.equal(clean.model, 'claude-sonnet-4-5')

  const auto = validateCloudJobInput({ title: '  ', task: 'Do something', repo: 'C:\\repo' })
  assert.equal(auto.title, 'Do something')
  assert.equal(auto.provider, undefined)
  assert.equal(auto.model, undefined)

  const longTitle = validateCloudJobInput({ title: 'x'.repeat(300), task: 't', repo: 'C:\\repo' })
  assert.equal(longTitle.title?.length, 120)

  assert.throws(() => validateCloudJobInput({ task: '   ', repo: 'C:\\repo' }), /Describe the task/)
  assert.throws(
    () => validateCloudJobInput({ task: 'x'.repeat(12_001), repo: 'C:\\repo' }),
    /limited to 12000 characters/
  )
  assert.throws(() => validateCloudJobInput({ task: 'a', repo: 'C:\\repo', provider: 'gemini' }), /"anthropic" or "openai"/)
  assert.throws(() => validateCloudJobInput({ task: 'a', repo: 'C:\\repo', model: 'bad model' }), /unsupported characters/)
  assert.throws(() => validateCloudJobInput({ task: 'a\0b', repo: 'C:\\repo' }), /invalid characters/)
})

test('job ids and branches are validated before use', () => {
  assert.equal(isSafeCloudJobId('job-abc-123'), true)
  assert.equal(isSafeCloudJobId('job-ABC'), false)
  assert.equal(isSafeCloudJobId('../job-x'), false)
  assert.equal(isSafeCloudJobId(''), false)
  assert.equal(isSafeCloudJobId('job-' + 'a'.repeat(100)), false)
  assert.equal(cloudJobBranch('job-abc-123'), 'smartide-cloud/job-abc-123')
  assert.throws(() => cloudJobBranch('bad id'), /Invalid cloud agent job id/)
})

test('provider config resolves env provider, model defaults and base url overrides', () => {
  const anthropic = resolveCloudProviderConfig({ ANTHROPIC_API_KEY: 'sk-ant-test' })
  assert.equal(anthropic.provider, 'anthropic')
  assert.equal(anthropic.model, CLOUD_DEFAULT_ANTHROPIC_MODEL)
  assert.equal(anthropic.baseUrl, 'https://api.anthropic.com')

  const openai = resolveCloudProviderConfig(
    { OPENAI_API_KEY: 'sk-openai-test', ANTHROPIC_API_KEY: 'sk-ant-test' },
    'openai',
    'custom-model'
  )
  assert.equal(openai.provider, 'openai')
  assert.equal(openai.model, 'custom-model')
  assert.equal(openai.baseUrl, 'https://api.openai.com/v1')

  const openrouter = resolveCloudProviderConfig({ OPENROUTER_API_KEY: 'sk-or-test' })
  assert.equal(openrouter.baseUrl, 'https://openrouter.ai/api/v1')
  assert.equal(openrouter.model, 'openai/gpt-4o-mini')

  const opencode = resolveCloudProviderConfig({ OPENCODE_API_KEY: 'sk-oc-test' })
  assert.equal(opencode.baseUrl, 'https://opencode.ai/zen/v1')

  const override = resolveCloudProviderConfig(
    { ANTHROPIC_API_KEY: 'sk-ant-test', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999/', SMARTIDE_CLOUD_MODEL: 'm1' },
    undefined,
    undefined
  )
  assert.equal(override.baseUrl, 'http://127.0.0.1:9999')
  assert.equal(override.model, 'm1')

  assert.throws(() => resolveCloudProviderConfig({}), /No model provider is configured/)
  assert.throws(
    () => resolveCloudProviderConfig({ OPENAI_API_KEY: 'k' }, 'anthropic'),
    /ANTHROPIC_API_KEY is not configured/
  )
  assert.throws(
    () => resolveCloudProviderConfig({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'http://u:p@host' }),
    /must not contain credentials/
  )
  const openaiDefault = resolveCloudProviderConfig({ OPENAI_API_KEY: 'k' })
  assert.equal(openaiDefault.model, CLOUD_DEFAULT_OPENAI_MODEL)
})

test('provider URL builders handle /v1 suffixes', () => {
  assert.equal(cloudAnthropicMessagesUrl('https://api.anthropic.com'), 'https://api.anthropic.com/v1/messages')
  assert.equal(cloudAnthropicMessagesUrl('https://proxy.example/v1'), 'https://proxy.example/v1/messages')
  assert.equal(cloudOpenAiChatUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions')
  assert.equal(cloudOpenAiChatUrl('https://proxy.example'), 'https://proxy.example/v1/chat/completions')
  assert.equal(
    cloudOpenAiChatUrl('https://proxy.example/v1/chat/completions'),
    'https://proxy.example/v1/chat/completions'
  )
})

test('workspace paths stay confined: no absolute, parent, tilde or .git segments', () => {
  assert.equal(normalizeWorkspaceRelative('src/app.ts'), 'src/app.ts')
  assert.equal(normalizeWorkspaceRelative('./src//app.ts'), 'src/app.ts')
  assert.equal(normalizeWorkspaceRelative(''), '')
  assert.equal(normalizeWorkspaceRelative('.'), '')
  assert.throws(() => normalizeWorkspaceRelative('../outside.txt'), /inside the repository/)
  assert.throws(() => normalizeWorkspaceRelative('src/../../outside.txt'), /inside the repository/)
  assert.throws(() => normalizeWorkspaceRelative('/etc/passwd'), /relative to the repository/)
  assert.throws(() => normalizeWorkspaceRelative('C:\\Windows\\win.ini'), /relative to the repository/)
  assert.throws(() => normalizeWorkspaceRelative('~/secret'), /relative to the repository/)
  assert.throws(() => normalizeWorkspaceRelative('.git/config'), /\.git directory is off limits/)
  assert.throws(() => normalizeWorkspaceRelative('sub/.GIT/HEAD'), /\.git directory is off limits/)
  assert.equal(normalizeWorkspaceRelative('src\\.gitignore'), 'src/.gitignore')

  const resolved = resolveWorkspacePath('/repo', 'src/index.ts')
  assert.equal(resolved.relative, 'src/index.ts')
  assert.equal(resolved.absolute, '/repo/src/index.ts')
  assert.equal(resolveWorkspacePath('/repo/', '.').absolute, '/repo')
})

test('command policy reuses the vetted allowlist and rejects shell injection', () => {
  assert.equal(isCloudCommandAllowed('npm test'), true)
  assert.equal(isCloudCommandAllowed('git status'), true)
  assert.equal(isCloudCommandAllowed('python -m pytest -q'), true)
  assert.equal(isCloudCommandAllowed('rm -rf /'), false)
  assert.equal(isCloudCommandAllowed('git push origin main'), false)
  assert.equal(isCloudCommandAllowed('npm test; rm -rf /'), false)
  assert.equal(isCloudCommandAllowed('echo $(whoami)'), false)
  assert.equal(isCloudCommandAllowed('curl https://example.com'), false)
  assert.equal(isCloudCommandAllowed(''), false)
  assert.equal(isCloudCommandAllowed('a'.repeat(2001)), false)
})

test('redactCloudText hides secrets, URL credentials and bearer tokens', () => {
  const token = 'daemon-secret-token-123456'
  const text = `clone https://user:ghp_abc@github.com/o/r.git failed for ${token} with Authorization: Bearer abc.def-ghi`
  const redacted = redactCloudText(text, [token, null, undefined])
  assert.equal(redacted.includes(token), false)
  assert.equal(redacted.includes('ghp_abc'), false)
  assert.equal(redacted.includes('abc.def-ghi'), false)
  assert.match(redacted, /https:\/\/\[redacted\]@github\.com/)
  assert.match(redacted, /Bearer \[redacted\]/)
  assert.equal(redactCloudText('plain text', ['ab']), 'plain text')
})

test('stored job normalization validates shape and caps events and files', () => {
  assert.equal(normalizeStoredCloudJob(null), null)
  assert.equal(normalizeStoredCloudJob({ id: 'bad', task: 't', repo: 'r', status: 'done' }), null)
  assert.equal(normalizeStoredCloudJob({ id: 'job-1', task: '', repo: 'r', status: 'done' }), null)
  assert.equal(normalizeStoredCloudJob({ id: 'job-1', task: 't', repo: 'r', status: 'weird' }), null)
  const events = Array.from({ length: MAX_CLOUD_EVENTS + 20 }, (_, index) => ({
    at: index,
    kind: index % 2 ? 'log' : 'tool',
    text: `event-${index}`
  }))
  events.push({ at: 1, kind: 'bogus', text: 'skip' }, { at: 1, kind: 'log', text: '' })
  const job = normalizeStoredCloudJob({
    id: 'job-abc',
    title: '  My job  ',
    task: 'Do it',
    repo: 'https://github.com/o/r.git',
    provider: 'openai',
    model: 'gpt-4o-mini',
    status: 'done',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    error: null,
    events,
    branch: 'smartide-cloud/job-abc',
    commit: 'abc123',
    changedFiles: Array.from({ length: 250 }, (_, index) => `f${index}.txt`),
    result: 'All good'
  })
  assert.ok(job)
  assert.equal(job.title, 'My job')
  assert.equal(job.events.length, MAX_CLOUD_EVENTS)
  assert.equal(job.events[0].text, `event-${20}`)
  assert.equal(job.changedFiles.length, 200)
  assert.equal(job.provider, 'openai')
  assert.equal(cloudJobIsActive(job), false)
  assert.equal(cloudJobIsActive({ status: 'queued' }), true)
  assert.equal(cloudJobIsActive({ status: 'running' }), true)
})

test('appendCloudEvent caps text length and keeps the newest events', () => {
  const job = normalizeStoredCloudJob({
    id: 'job-abc',
    task: 't',
    repo: 'r',
    status: 'queued',
    createdAt: 1,
    events: []
  })
  assert.ok(job)
  appendCloudEvent(job, { at: 1, kind: 'log', text: 'x'.repeat(MAX_CLOUD_EVENT_TEXT + 500) })
  assert.equal(job.events[0].text.length, MAX_CLOUD_EVENT_TEXT)
  appendCloudEvent(job, { at: 2, kind: 'log', text: '' })
  assert.equal(job.events.length, 1)
  for (let index = 0; index < MAX_CLOUD_EVENTS + 5; index += 1) {
    appendCloudEvent(job, { at: index, kind: 'assistant', text: `m${index}`, tool: 't'.repeat(80) })
  }
  assert.equal(job.events.length, MAX_CLOUD_EVENTS)
  assert.equal(job.events[job.events.length - 1].text, `m${MAX_CLOUD_EVENTS + 4}`)
  assert.equal(job.events[0].tool?.length, 60)
})

test('tool specs expose confined tool schemas', () => {
  assert.deepEqual(
    CLOUD_AGENT_TOOLS.map((tool) => tool.name),
    ['list_files', 'read_file', 'write_file', 'run_command']
  )
  for (const tool of CLOUD_AGENT_TOOLS) {
    assert.equal(isCloudToolName(tool.name), true)
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(tool.inputSchema.additionalProperties, false)
  }
  assert.equal(isCloudToolName('delete_repo'), false)
  assert.equal(isCloudToolName(42), false)
})
