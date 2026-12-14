import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  discoverSkills,
  formatSkillsForPrompt,
  matchSkills,
  parseSkillFile,
  tokenize,
  type SkillEntry
} from '../src/main/skills.ts'

function skill(name: string, description: string, body = `${name} body`): SkillEntry {
  return { name, description, body, source: `/fake/${name}/SKILL.md` }
}

const SKILLS: SkillEntry[] = [
  skill(
    'code-review-and-quality',
    'Conducts multi-axis code review before merging. Reviews diffs, pull requests, readability, architecture, correctness and quality gates.'
  ),
  skill(
    'test-driven-development',
    'Test-driven development. Write a failing test first, then red-green-refactor until the suite passes.'
  ),
  skill(
    'security-and-hardening',
    'Security hardening: threat modeling, authentication, secrets handling, input validation and abuse cases.'
  )
]

test('frontmatter name and description are parsed and stripped from the body', () => {
  const parsed = parseSkillFile(
    '---\nname: "code-review-and-quality"\ndescription: Reviews diffs before merge.\n---\n\n# Code Review\n\nFive axes.',
    'fallback'
  )
  assert.ok(parsed)
  assert.equal(parsed.name, 'code-review-and-quality')
  assert.equal(parsed.description, 'Reviews diffs before merge.')
  assert.ok(!parsed.body.includes('description:'))
  assert.match(parsed.body, /Five axes/)
})

test('a skill without frontmatter falls back to the directory name and first heading', () => {
  const parsed = parseSkillFile('# Migrations\n\nSteps to migrate safely.', 'migrations')
  assert.ok(parsed)
  assert.equal(parsed.name, 'migrations')
  assert.match(parsed.description, /Migrations/)
})

test('tokenizer splits hyphenated names and drops filler words', () => {
  assert.deepEqual(tokenize('API-and-interface-design').sort(), ['api', 'design', 'interface'])
})

test('tokenizer drops two-letter filler but keeps short technical terms', () => {
  assert.ok(!tokenize('is it of to be').some((token) => token.length <= 2))
  assert.deepEqual(tokenize('CI pipeline with UI and API').sort(), ['api', 'ci', 'pipeline', 'ui'])
})

const FILLERS = Array.from({ length: 4 }, (_, index) =>
  skill(`filler-${index}`, `Unrelated corpus entry ${index} about zorblax widgets ${index}.`)
)

test('a shared five-letter prefix counts as the same token', () => {
  const debug = skill('debugging-and-error-recovery', 'Find root causes when something breaks.')
  const corpus = [...FILLERS, ...SKILLS, debug]
  assert.equal(matchSkills(corpus, 'debug this failure')[0]?.name, 'debugging-and-error-recovery')
})

test('a lone token selects a skill when it names the skill, and never otherwise', () => {
  const corpus = [...FILLERS, ...SKILLS]
  assert.equal(matchSkills(corpus, 'review')[0]?.name, 'code-review-and-quality')
  assert.deepEqual(matchSkills(corpus, 'time'), [])
})

test('a review request selects the review skill, not TDD or security', () => {
  const picked = matchSkills(SKILLS, 'Can you review this diff before I merge it?')
  assert.equal(picked[0]?.name, 'code-review-and-quality')
})

test('a failing-test request selects TDD', () => {
  const picked = matchSkills(SKILLS, 'write a failing test first for this function, then make it pass')
  assert.equal(picked[0]?.name, 'test-driven-development')
})

test('a two-topic request attaches both skills, strongest first', () => {
  const corpus = [...FILLERS, ...SKILLS, skill('release-note-style', 'House style for release notes and changelogs.')]
  const picked = matchSkills(corpus, 'review this diff and draft release notes')
  assert.deepEqual(
    picked.map((entry) => entry.name),
    ['release-note-style', 'code-review-and-quality']
  )
})

test('an unrelated request attaches nothing', () => {
  assert.deepEqual(matchSkills(SKILLS, 'what time is it'), [])
})

test('an explicit /skill mention forces the skill in', () => {
  const picked = matchSkills(SKILLS, '/code-review-and-quality take a look at this file')
  assert.equal(picked[0]?.name, 'code-review-and-quality')
})

test('injected skills are capped and truncation is marked', () => {
  const huge = skill('huge', 'huge skill', 'x'.repeat(20_000))
  const prompt = formatSkillsForPrompt([huge])
  assert.match(prompt, /### Skill: huge/)
  assert.match(prompt, /skill truncated/)
  assert.ok(prompt.length < 13_000)
})

test('frontmatter survives a BOM and CRLF line endings', () => {
  const parsed = parseSkillFile(
    '\uFEFF---\r\nname: "crlf-skill"\r\ndescription: Handles CRLF.\r\n---\r\n\r\nBody line.\r\n',
    'fallback'
  )
  assert.ok(parsed)
  assert.equal(parsed.name, 'crlf-skill')
  assert.equal(parsed.description, 'Handles CRLF.')
  assert.match(parsed.body, /^Body line\./)
})

test('an @mention forces a skill just like a slash mention', () => {
  const picked = matchSkills(SKILLS, '@code-review-and-quality take a look')
  assert.equal(picked[0]?.name, 'code-review-and-quality')
})

test('explicit mentions are case-insensitive', () => {
  const picked = matchSkills(SKILLS, '/CODE-Review-And-Quality take a look')
  assert.equal(picked[0]?.name, 'code-review-and-quality')
})

test('at most two skills are selected even when three match equally', () => {
  const corpus = [
    skill('alpha-review', 'review code diffs'),
    skill('beta-review', 'review code diffs'),
    skill('gamma-review', 'review code diffs')
  ]
  assert.equal(matchSkills(corpus, 'review code diffs').length, 2)
})

test('the total prompt budget drops a skill that would overflow it', () => {
  const first = skill('first', 'first body', 'a'.repeat(8000))
  const second = skill('second', 'second body', 'b'.repeat(8000))
  const prompt = formatSkillsForPrompt([first, second])
  assert.match(prompt, /### Skill: first/)
  assert.ok(!prompt.includes('### Skill: second'))
})

test('plural folding leaves css and status alone but folds properties', () => {
  assert.deepEqual(tokenize('properties tests css status'), ['property', 'test', 'css', 'status'])
})

test('prefix matching is not applied to four-character query tokens', () => {
  assert.deepEqual(matchSkills([skill('testing-and-qa', 'Testing workflows.')], 'test'), [])
})

test('discovery reads the .agents variant and ignores folders without SKILL.md', async () => {
  const root = await mkdtemp(join(tmpdir(), 'smartide-skills-agents-'))
  try {
    const dir = join(root, '.agents', 'skills', 'agent-helper')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), '---\nname: agent-helper\ndescription: Helps agents.\n---\nHelp.\n')
    await mkdir(join(root, '.claude', 'skills', 'empty-dir'), { recursive: true })
    const found = await discoverSkills([root])
    assert.ok(found.some((entry) => entry.name === 'agent-helper'))
    assert.ok(!found.some((entry) => entry.name === 'empty-dir'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a skill name is only loaded once across roots, first root wins', async () => {
  const one = await mkdtemp(join(tmpdir(), 'smartide-skills-one-'))
  const two = await mkdtemp(join(tmpdir(), 'smartide-skills-two-'))
  try {
    for (const [root, body] of [
      [one, 'first copy'],
      [two, 'second copy']
    ]) {
      const dir = join(root, '.claude', 'skills', 'duplicate')
      await mkdir(dir, { recursive: true })
      await writeFile(
        join(dir, 'SKILL.md'),
        `---\nname: duplicate\ndescription: A duplicate.\n---\n${body}\n`
      )
    }
    const found = (await discoverSkills([one, two])).filter((entry) => entry.name === 'duplicate')
    assert.equal(found.length, 1)
    assert.match(found[0].body, /first copy/)
  } finally {
    await rm(one, { recursive: true, force: true })
    await rm(two, { recursive: true, force: true })
  }
})

test('discovery reads <root>/.claude/skills/<dir>/SKILL.md', async () => {
  const root = await mkdtemp(join(tmpdir(), 'smartide-skills-'))
  try {
    const dir = join(root, '.claude', 'skills', 'migration-helper')
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'SKILL.md'),
      '---\nname: migration-helper\ndescription: Safely migrate database schemas.\n---\nRun the migrator.\n'
    )
    const found = (await discoverSkills([root])).find((entry) => entry.name === 'migration-helper')
    assert.ok(found, 'skill should be discovered')
    assert.match(found.description, /migrate database schemas/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
