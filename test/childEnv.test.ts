import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanChildEnv, isSensitiveEnvKey } from '../src/main/childEnv.ts'

test('child env strips provider, cloud and API secrets but keeps system variables', () => {
  const base = {
    PATH: '/usr/bin',
    HOME: '/home/me',
    SSH_AUTH_SOCK: '/tmp/agent.sock',
    ANTHROPIC_API_KEY: 'sk-ant-test',
    OPENROUTER_API_KEY: 'sk-or-test',
    OPENCODE_API_KEY: 'oc-test',
    GEMINI_API_KEY: 'gem-test',
    AWS_ACCESS_KEY_ID: 'AKIATEST',
    AWS_SECRET_ACCESS_KEY: 'secret',
    AWS_SESSION_TOKEN: 'session',
    VERTEX_ACCESS_TOKEN: 'vertex-token',
    VERTEX_SERVICE_ACCOUNT_JSON: '{}',
    GOOGLE_APPLICATION_CREDENTIALS: '/tmp/creds.json',
    GITHUB_TOKEN: 'ghp_test',
    GH_TOKEN: 'ghp_test',
    GITLAB_TOKEN: 'glpat-test',
    SMARTIDE_PG_URL: 'postgres://user:pass@example/db',
    DATABASE_URL: 'postgres://user:pass@example/db',
    CI: '1',
    FORCE_COLOR: '0'
  }
  const env = cleanChildEnv(base, {
    SMARTIDE_HOOK_EVENT: 'preToolUse',
    SMARTIDE_HOOK_ID: 'hook-1',
    SERVER_OPTION: 'configured'
  })
  for (const key of [
    'ANTHROPIC_API_KEY',
    'OPENROUTER_API_KEY',
    'OPENCODE_API_KEY',
    'GEMINI_API_KEY',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'VERTEX_ACCESS_TOKEN',
    'VERTEX_SERVICE_ACCOUNT_JSON',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'GITHUB_TOKEN',
    'GH_TOKEN',
    'GITLAB_TOKEN',
    'SMARTIDE_PG_URL',
    'DATABASE_URL'
  ]) {
    assert.equal(env[key], undefined, `${key} should be stripped`)
  }
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.HOME, '/home/me')
  assert.equal(env.SSH_AUTH_SOCK, '/tmp/agent.sock')
  assert.equal(env.CI, '1')
  assert.equal(env.FORCE_COLOR, '0')
  assert.equal(env.SMARTIDE_HOOK_EVENT, 'preToolUse')
  assert.equal(env.SMARTIDE_HOOK_ID, 'hook-1')
  assert.equal(env.SERVER_OPTION, 'configured')
  assert.equal(base.ANTHROPIC_API_KEY, 'sk-ant-test')
})

test('sensitive env key detection covers common secret names', () => {
  for (const key of [
    'ANTHROPIC_API_KEY',
    'OPENAI_API_KEY',
    'GROQ_API_KEY',
    'NPM_TOKEN',
    'AZURE_CLIENT_SECRET',
    'MY_PASSWORD',
    'COMPOSER_AUTH',
    'OTEL_EXPORTER_OTLP_HEADERS'
  ]) {
    assert.equal(isSensitiveEnvKey(key), true, key)
  }
  for (const key of ['PATH', 'HOME', 'SSH_AUTH_SOCK', 'SMARTIDE_HOOK_EVENT', 'PYTHONPATH', 'CI']) {
    assert.equal(isSensitiveEnvKey(key), false, key)
  }
})
