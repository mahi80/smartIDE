import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildClaudeCliArgs,
  buildClaudeCliImagePrompt,
  cleanClaudeEnv,
  claudeFailureMessage,
  listClaudeCliModels,
  resolveClaudeCli
} from '../src/main/claudeCli.ts'

test('args run print mode with streaming json and no session persistence', () => {
  const args = buildClaudeCliArgs('sonnet')
  assert.ok(args.includes('-p'))
  assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json')
  assert.ok(args.includes('--include-partial-messages'))
  assert.ok(args.includes('--verbose'))
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet')
  assert.ok(args.includes('--no-session-persistence'))
  assert.ok(args.includes('--strict-mcp-config'))
  assert.equal(args[args.indexOf('--permission-prompts') + 1], 'none')
})

test('mutation and network tools are denied for the overlay', () => {
  const denied = buildClaudeCliArgs('haiku')[buildClaudeCliArgs('haiku').indexOf('--disallowedTools') + 1]
  for (const tool of ['Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch']) {
    assert.ok(denied.split(',').includes(tool), `${tool} should be denied`)
  }
})

test('the Read tool is only allowed when a screenshot is attached', () => {
  assert.ok(!buildClaudeCliArgs('sonnet').includes('--allowedTools'))
  const withImage = buildClaudeCliArgs('sonnet', 'C:\\temp\\shot.jpg')
  assert.equal(withImage[withImage.indexOf('--allowedTools') + 1], 'Read')
})

test('buildClaudeCliImagePrompt lists multiple screenshots oldest first', () => {
  assert.equal(buildClaudeCliImagePrompt('answer me', []), 'answer me')
  assert.match(
    buildClaudeCliImagePrompt('answer me', ['C:\\temp\\one.jpg']),
    /^A screenshot is attached at C:\\temp\\one\.jpg\./
  )
  const multi = buildClaudeCliImagePrompt('answer me', ['C:\\temp\\one.jpg', 'C:\\temp\\two.jpg'])
  assert.match(multi, /^2 screenshots of the screen are attached oldest first at: C:\\temp\\one\.jpg, C:\\temp\\two\.jpg\./)
  assert.match(multi, /last one is the current screen/)
  assert.match(multi, /answer me$/)
})

test('child env drops provider, cloud and token credentials but keeps standard env', () => {
  const env = cleanClaudeEnv({
    ANTHROPIC_API_KEY: 'sk-ant-test',
    ANTHROPIC_AUTH_TOKEN: 'token',
    GITLAB_TOKEN: 'glpat-test',
    OPENROUTER_API_KEY: 'sk-or-test',
    AWS_SECRET_ACCESS_KEY: 'aws-test',
    PG_URL: 'postgres://user:pass@db/app',
    PATH: '/usr/bin',
    HOME: '/home/me'
  })
  assert.equal(env.ANTHROPIC_API_KEY, undefined)
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined)
  assert.equal(env.GITLAB_TOKEN, undefined)
  assert.equal(env.OPENROUTER_API_KEY, undefined)
  assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined)
  assert.equal(env.PG_URL, undefined)
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.HOME, '/home/me')
})

test('auth failures map to a sign-in instruction', () => {
  for (const detail of [
    'Invalid API key · Please run /login',
    'OAuth token has expired',
    'Not logged in'
  ]) {
    assert.match(claudeFailureMessage(detail), /Claude Code CLI is not signed in/)
  }
})

test('other failures pass through, capped to the last 500 characters', () => {
  assert.equal(claudeFailureMessage('model overloaded'), 'model overloaded')
  const long = 'x'.repeat(900) + 'tail'
  const mapped = claudeFailureMessage(long)
  assert.equal(mapped.length, 500)
  assert.ok(mapped.endsWith('tail'))
})

test('the CLI override is honoured and model aliases are listed', () => {
  const previous = process.env.SMARTIDE_CLAUDE_CLI
  process.env.SMARTIDE_CLAUDE_CLI = process.execPath
  try {
    assert.equal(resolveClaudeCli(), process.execPath)
    assert.deepEqual(
      listClaudeCliModels().map((model) => model.id),
      ['sonnet', 'opus', 'haiku', 'fable']
    )
  } finally {
    if (previous === undefined) delete process.env.SMARTIDE_CLAUDE_CLI
    else process.env.SMARTIDE_CLAUDE_CLI = previous
  }
})

test('every model alias is passed through untouched', () => {
  for (const model of ['sonnet', 'opus', 'haiku', 'fable']) {
    const args = buildClaudeCliArgs(model)
    assert.equal(args[args.indexOf('--model') + 1], model)
  }
})

test('mcp servers are passed through strict mcp config and allowed by name', () => {
  const args = buildClaudeCliArgs('sonnet', null, {
    fs: { command: 'npx', args: ['-y', 'server'], env: { ROOT: 'C:\\repo' } }
  })
  const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]) as {
    mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>
  }
  assert.deepEqual(config.mcpServers.fs, {
    command: 'npx',
    args: ['-y', 'server'],
    env: { ROOT: 'C:\\repo' }
  })
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__fs')
  const withImage = buildClaudeCliArgs('sonnet', 'C:\\temp\\shot.jpg', {
    fs: { command: 'npx', args: [] }
  })
  assert.equal(withImage[withImage.indexOf('--allowedTools') + 1], 'Read,mcp__fs')
})

test('cleaning the child env does not mutate the caller object', () => {
  const base = { ANTHROPIC_API_KEY: 'sk-ant-test', PATH: '/bin' }
  const cleaned = cleanClaudeEnv(base)
  assert.equal(base.ANTHROPIC_API_KEY, 'sk-ant-test')
  assert.equal(cleaned.ANTHROPIC_API_KEY, undefined)
  assert.notEqual(cleaned, base)
})

