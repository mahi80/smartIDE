import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseCatalog,
  parsePluginManifest,
  renderSkillMarkdown,
  searchPlugins
} from '../src/shared/pluginCore.ts'

const sample = {
  id: 'changelog-writer',
  name: 'Changelog Writer',
  version: '1.0.0',
  description: 'Keeps a CHANGELOG.md updated from Conventional Commits.',
  author: 'SmartIDE',
  homepage: 'https://example.com/changelog-writer',
  keywords: ['Changelog', 'release'],
  skills: [
    {
      name: 'changelog',
      description: 'Update the changelog after user-facing changes',
      body: 'When the user asks for release notes, group commits into Added, Changed and Fixed.'
    }
  ]
}

test('parsePluginManifest accepts a valid manifest and normalizes fields', () => {
  const manifest = parsePluginManifest(sample)
  assert.equal(manifest.id, 'changelog-writer')
  assert.deepEqual(manifest.keywords, ['changelog', 'release'])
  assert.equal(manifest.skills.length, 1)
  assert.equal(manifest.skills[0].name, 'changelog')
})

test('parsePluginManifest rejects malformed manifests', () => {
  assert.throws(() => parsePluginManifest(null), /JSON object/)
  assert.throws(() => parsePluginManifest({ ...sample, id: 'Bad Id!' }), /lowercase/)
  assert.throws(() => parsePluginManifest({ ...sample, name: '' }), /name is required/)
  assert.throws(() => parsePluginManifest({ ...sample, version: 'v1' }), /version/)
  assert.throws(() => parsePluginManifest({ ...sample, homepage: 'javascript:alert(1)' }), /http/)
  assert.throws(
    () => parsePluginManifest({ ...sample, skills: [{ name: 'x', description: '', body: 'short' }] }),
    /lowercase/
  )
  assert.throws(
    () => parsePluginManifest({ ...sample, skills: [{ name: 'ok-name', description: '', body: 'tiny' }] }),
    /at least 10/
  )
})

test('parseCatalog accepts arrays and {plugins} and skips broken entries', () => {
  const parsed = parseCatalog({ plugins: [sample, { id: 'broken' }, { ...sample, id: 'other-plugin' }] })
  assert.equal(parsed.plugins.length, 2)
  assert.equal(parsed.skipped, 1)
  const fromArray = parseCatalog([sample, sample])
  assert.equal(fromArray.plugins.length, 1)
  assert.throws(() => parseCatalog({ nope: true }), /plugins/)
})

test('renderSkillMarkdown emits frontmatter that the skill parser understands', () => {
  const markdown = renderSkillMarkdown(sample.skills[0])
  assert.match(markdown, /^---\nname: changelog\ndescription: Update the changelog/)
  assert.match(markdown, /\n---\n\nWhen the user asks/)
})

test('searchPlugins matches keywords and skill text', () => {
  const other = parsePluginManifest({ ...sample, id: 'sql-reviewer', name: 'SQL Reviewer', description: 'Reviews SQL migrations', keywords: ['database'], skills: [] })
  const list = [parsePluginManifest(sample), other]
  assert.equal(searchPlugins(list, '').length, 2)
  assert.deepEqual(searchPlugins(list, 'release').map((plugin) => plugin.id), ['changelog-writer'])
  assert.deepEqual(searchPlugins(list, 'migrations').map((plugin) => plugin.id), ['sql-reviewer'])
  assert.deepEqual(searchPlugins(list, 'database sql').map((plugin) => plugin.id), ['sql-reviewer'])
})
