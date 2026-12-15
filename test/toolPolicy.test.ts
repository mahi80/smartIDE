import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandEnv, editPreview, hasGitSegment } from '../src/main/toolPolicy.ts'

test('paths inside a .git folder or naming a .git file are protected', () => {
  assert.equal(hasGitSegment('.git/config'), true)
  assert.equal(hasGitSegment('repo/.git/hooks/pre-commit'), true)
  assert.equal(hasGitSegment('C:\\work\\repo\\.GIT\\config'), true)
  assert.equal(hasGitSegment('/runs/abc/.git'), true)
})

test('Windows aliases of .git are protected too', () => {
  assert.equal(hasGitSegment('.git./config'), true)
  assert.equal(hasGitSegment('.git /hooks/pre-commit'), true)
  assert.equal(hasGitSegment('.git::$INDEX_ALLOCATION/config'), true)
  assert.equal(hasGitSegment('GIT~1\\config'), true)
})

test('ordinary paths and look-alike names are not protected', () => {
  assert.equal(hasGitSegment('src/app.ts'), false)
  assert.equal(hasGitSegment('.gitignore'), false)
  assert.equal(hasGitSegment('.github/workflows/test.yml'), false)
  assert.equal(hasGitSegment('docs/my.git.notes'), false)
})

test('the preview of a new file lists every line as added', () => {
  assert.equal(editPreview(null, 'a\nb\n'), '+ a\n+ b')
})

test('the preview shows only the changed lines with surrounding context', () => {
  const before = ['1', '2', '3', '4', '5', '6', '7', '8'].join('\n')
  const after = ['1', '2', '3', '4', 'five', '6', '7', '8'].join('\n')
  assert.equal(editPreview(before, after), ['  …', '  2', '  3', '  4', '- 5', '+ five', '  6', '  7', '  8'].join('\n'))
})

test('an unchanged file says so instead of an empty diff', () => {
  assert.equal(editPreview('same\n', 'same\n'), '(no changes)')
})

test('a long preview is cut and says how many lines were left out', () => {
  const after = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n')
  const preview = editPreview(null, after, 10)
  const lines = preview.split('\n')
  assert.equal(lines.length, 11)
  assert.equal(lines[10], '… 290 more lines')
})

test("approved commands do not inherit SmartIDE's provider keys", () => {
  const env = commandEnv({
    PATH: '/usr/bin',
    HOME: '/home/me',
    ANTHROPIC_API_KEY: 'a',
    OPENROUTER_API_KEY: 'o',
    GROQ_API_KEY: 'g',
    GITHUB_TOKEN: 'gh',
    GH_TOKEN: 'gh2',
    GITLAB_TOKEN: 'gl',
    GL_TOKEN: 'gl2',
    SMARTIDE_PG_URL: 'postgres://u:p@h/db',
    NPM_TOKEN: 'kept'
  })
  assert.deepEqual(env, { PATH: '/usr/bin', HOME: '/home/me', NPM_TOKEN: 'kept' })
})
