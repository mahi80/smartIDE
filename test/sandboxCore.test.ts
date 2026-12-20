import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  decideAgentAccess,
  describePermissionPreset,
  isReadOnlyCommand,
  parsePermissionPreset,
  screenTerminalInput
} from '../src/shared/sandboxCore.ts'

test('read-only command detection allows inspection commands and pipelines', () => {
  for (const command of [
    'ls -la',
    'git status',
    'git log --oneline -5',
    'git diff --stat && git status',
    'cat package.json | grep name',
    'rg "TODO" src',
    "find . -name '*.ts'",
    'wc -l src/main/index.ts',
    'node --version',
    'git branch',
    'git remote -v',
    'echo READONLY_OK',
    'cat src/main/index.ts',
    'git diff --no-ext-diff --stat',
    'cat .env.example'
  ]) {
    assert.equal(isReadOnlyCommand(command), true, command)
  }
})

test('read-only command detection rejects mutations, redirects and substitutions', () => {
  for (const command of [
    'rm -rf build',
    'npm install',
    'git commit -m test',
    'git branch -D feature',
    'git push',
    'git tag -d v1',
    'echo hi > file.txt',
    'ls && rm x',
    'cat $(whoami)',
    'ls `pwd`',
    'find . -delete',
    'find . -exec rm {} ;',
    'sudo ls',
    'env rm -rf /tmp/x',
    'node script.js',
    'python -c "import os"',
    'ls &',
    'git diff --output=patch.diff',
    'printenv',
    'cat ~/.ssh/id_rsa',
    'diff ~/.aws/credentials README.md',
    'cat /etc/passwd',
    'cat ../secret.txt',
    'type C:\Users\me\.ssh\id_rsa',
    'cat %USERPROFILE%\.ssh\id_rsa',
    'echo $HOME',
    'git diff --no-index -- ~/.ssh/id_rsa /dev/null',
    'git --no-pager diff --ext-diff',
    'git -c core.fsmonitor=touch status',
    'git --git-dir=/tmp/other status',
    'find .. -name id_rsa',
    'PATH=. ls',
    'cd .. && ls',
    'cat --file=/etc/passwd',
    'cat .env',
    'cat .env.local',
    'cat credentials.json',
    'cat id_rsa',
    'cat certs/server.key'
  ]) {
    assert.equal(isReadOnlyCommand(command), false, command)
  }
})

test('agent access decisions follow the preset', () => {
  assert.deepEqual(decideAgentAccess('read-only', 'read'), { mode: 'allow' })
  assert.equal(decideAgentAccess('read-only', 'write').mode, 'deny')
  assert.equal(decideAgentAccess('read-only', 'command', 'ls -la').mode, 'allow')
  assert.equal(decideAgentAccess('read-only', 'command', 'rm -rf .').mode, 'deny')
  assert.equal(decideAgentAccess('read-only', 'mcp').mode, 'ask')
  assert.equal(decideAgentAccess('workspace', 'write').mode, 'allow')
  assert.equal(decideAgentAccess('workspace', 'command', 'npm test').mode, 'ask')
  assert.equal(decideAgentAccess('workspace', 'mcp').mode, 'ask')
  assert.equal(decideAgentAccess('unrestricted', 'command', 'npm test').mode, 'allow')
  assert.equal(decideAgentAccess('unrestricted', 'mcp').mode, 'allow')
  assert.equal(decideAgentAccess('unrestricted', 'write').mode, 'allow')
  assert.equal(parsePermissionPreset('bogus'), 'workspace')
  assert.equal(parsePermissionPreset('read-only'), 'read-only')
  assert.match(describePermissionPreset('read-only'), /terminal/)
})

test('terminal screening blocks mutating lines in read-only preset only', () => {
  const unrestricted = screenTerminalInput('workspace', '', 'rm -rf x\r')
  assert.equal(unrestricted.blockedLine, null)
  assert.equal(unrestricted.forward, 'rm -rf x\r')

  let state = { buffer: '', forward: '', blockedLine: null as string | null }
  for (const char of 'ls -la') {
    state = screenTerminalInput('read-only', state.buffer, char)
  }
  assert.equal(state.buffer, 'ls -la')
  state = screenTerminalInput('read-only', state.buffer, '\r')
  assert.equal(state.blockedLine, null)
  assert.equal(state.buffer, '')

  let blocked = { buffer: '', forward: '', blockedLine: null as string | null }
  for (const char of 'touch hack.txt') {
    blocked = screenTerminalInput('read-only', blocked.buffer, char)
  }
  blocked = screenTerminalInput('read-only', blocked.buffer, '\r')
  assert.equal(blocked.blockedLine, 'touch hack.txt')
  assert.equal(blocked.forward, '\x03')
  assert.equal(blocked.buffer, '')

  const paste = screenTerminalInput('read-only', '', 'echo a > b\r')
  assert.equal(paste.blockedLine, 'echo a > b')
  const backspaced = screenTerminalInput('read-only', 'rm x', '\x7f\x7f\x7f\x7fls')
  assert.equal(backspaced.buffer, 'ls')
})
