import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { expect, makeProject, openProject, test, type SmartIde } from './support/app'

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="#5f7cf7"/><path d="M14 24l7 7 13-14" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`

function demoHtml(options: { logoAlt?: string } = {}): string {
  const alt = options.logoAlt === undefined ? 'QA logo' : options.logoAlt
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>QA demo</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; font-size: 16px; }
  header, main { padding: 16px; max-width: 100%; box-sizing: border-box; }
  label { display: block; margin-bottom: 6px; font-size: 16px; }
  input, button { font-size: 16px; min-height: 36px; box-sizing: border-box; }
  input { width: 100%; max-width: 320px; padding: 4px 8px; }
  button { margin-top: 10px; padding: 6px 14px; }
  img { width: 48px; height: 48px; display: block; }
</style>
</head>
<body>
<header><h1>QA demo</h1></header>
<main>
  <img src="logo.svg"${alt ? ` alt="${alt}"` : ''} />
  <label for="name">Name</label>
  <input id="name" type="text" />
  <button type="button" id="check">Run check</button>
  <p id="result">Ready</p>
</main>
<script>
  document.getElementById('check').addEventListener('click', () => {
    document.getElementById('result').textContent = 'Checked';
  });
</script>
</body>
</html>
`
}

async function openQa(smart: SmartIde) {
  await smart.ide.locator('.ide-actions').getByRole('button', { name: 'QA', exact: true }).click()
  const dialog = smart.ide.getByRole('dialog', { name: 'QA mode' })
  await expect(dialog.getByRole('heading', { name: 'QA mode' })).toBeVisible()
  return dialog
}

test.describe('QA mode', () => {
  test('runs tests and browser audit in isolation and saves evidence with screenshots', async ({ smart }) => {
    const root = makeProject({
      'package.json': JSON.stringify(
        { name: 'qa-demo', version: '1.0.0', scripts: { test: 'node --test' } },
        null,
        2
      ),
      'app.test.mjs': [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('adds numbers', () => { assert.equal(1 + 1, 2) })",
        ''
      ].join('\n'),
      'index.html': demoHtml(),
      'logo.svg': LOGO,
      'design.md': [
        '# QA demo requirements',
        '',
        '- FR-1: Users can create and submit a name and see confirmation.',
        '- FR-2: The dashboard UI is accessible and responsive on mobile screens.',
        ''
      ].join('\n')
    })
    await openProject(smart, root)
    const dialog = await openQa(smart)
    await dialog.getByRole('button', { name: 'Run QA' }).click()

    await expect(dialog.locator('.qa-detail-title .qa-pill')).toHaveText('Passed', { timeout: 75_000 })
    await expect(dialog.locator('.qa-check.passed')).toHaveCount(4)
    await expect(dialog.locator('.qa-check').filter({ hasText: 'Project tests' })).toContainText('Passed')
    await expect(dialog.locator('.qa-check').filter({ hasText: 'Browser smoke flow' })).toContainText('Run check')
    await expect(dialog.locator('.qa-chips')).toContainText('Static HTML')
    await expect(dialog.locator('.qa-chips')).toContainText('static preview')
    await expect(dialog.locator('.qa-summary')).toContainText('passed')
    await expect(dialog.locator('.qa-notes')).toContainText('snapshot copy')
    await expect(dialog.locator('.qa-meta-grid')).toContainText('Isolated snapshot copy')

    const rows = dialog.locator('.qa-req-table tbody tr')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText('FR-1')
    await expect(rows.nth(0).locator('.qa-pill')).toHaveText('passed')
    await expect(rows.nth(1)).toContainText('FR-2')
    await expect(rows.nth(1).locator('.qa-pill')).toHaveText('passed')
    await expect(dialog.locator('.qa-section').filter({ hasText: 'Requirement mapping' })).toContainText(
      'not formal certification'
    )

    const shots = dialog.locator('.qa-shots img')
    await expect(shots).toHaveCount(3)
    await expect
      .poll(() =>
        shots.evaluateAll((imgs) =>
          imgs.map((img) => {
            const el = img as HTMLImageElement
            return el.complete && el.naturalWidth > 0
          })
        )
      )
      .toEqual([true, true, true])
    await expect(dialog.locator('.qa-shots')).toContainText('Initial load')
    await expect(dialog.locator('.qa-shots')).toContainText('After smoke interaction')
    await expect(dialog.locator('.qa-shots')).toContainText('Mobile 390px layout')
    await expect(dialog.locator('.qa-shots figcaption').filter({ hasText: '03-mobile.png' })).toHaveCount(1)

    const reportPath = (
      await dialog.locator('.qa-paths > div').filter({ hasText: 'Markdown report' }).locator('code').textContent()
    )!.trim()
    expect(reportPath.startsWith(join(root, '.smartide', 'artifacts', 'qa'))).toBe(true)
    expect(existsSync(reportPath)).toBe(true)
    const markdown = readFileSync(reportPath, 'utf8')
    expect(markdown).toContain('# QA evidence report')
    expect(markdown).toContain('Project tests')
    expect(markdown).toContain('Browser smoke flow')
    expect(markdown).toContain('## UI & UX audit')
    expect(markdown).toContain('## Screenshots')
    expect(markdown).toContain('01-initial.png')
    expect(markdown).toContain('03-mobile.png')
    expect(markdown).toContain('FR-1')
    expect(markdown).toContain('not formal certification')
    expect(existsSync(join(root, '.smartide', 'artifacts', 'qa'))).toBe(true)

    const htmlPath = (
      await dialog.locator('.qa-paths > div').filter({ hasText: 'HTML report' }).locator('code').textContent()
    )!.trim()
    expect(existsSync(htmlPath)).toBe(true)
    const html = readFileSync(htmlPath, 'utf8')
    expect(html).toContain('data:image/png;base64,')
    expect(html).toContain('QA evidence report')

    const runId = (await dialog.locator('.qa-meta-grid > div').filter({ hasText: 'Run ID' }).locator('strong').textContent())!.trim()
    expect(existsSync(join(smart.home, 'userData', 'qa', runId, 'work'))).toBe(false)
    expect(existsSync(join(smart.home, 'userData', 'qa', runId, 'run.json'))).toBe(true)

    await dialog.getByRole('button', { name: 'Open report' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(smart.ide.locator('.editor-bar')).toContainText('report.md')
  })

  test('audit failures are reported and hand off to an approval-gated fix run', async ({ smart, fake }) => {
    const root = makeProject(
      {
        'index.html': demoHtml({ logoAlt: '' }),
        'logo.svg': LOGO,
        'design.md': '# Demo\n\n- FR-1: The dashboard UI is accessible and responsive on mobile screens.\n'
      },
      { git: true }
    )
    await openProject(smart, root)
    const dialog = await openQa(smart)
    await dialog.getByRole('button', { name: 'Run QA' }).click()

    await expect(dialog.locator('.qa-detail-title .qa-pill')).toHaveText('Failed', { timeout: 75_000 })
    await expect(dialog.locator('.qa-meta-grid')).toContainText('Isolated Git worktree')
    await expect(dialog.locator('.qa-audit-grid')).toContainText('Missing alt')
    await expect(dialog.locator('.qa-issues')).toContainText('1 image(s) are missing alt text.')
    await expect(dialog.locator('.qa-req-table tbody tr').first().locator('.qa-pill')).toHaveText('failed')
    await expect(dialog.locator('.qa-shots img')).toHaveCount(3)
    const reportPath = (
      await dialog.locator('.qa-paths > div').filter({ hasText: 'Markdown report' }).locator('code').textContent()
    )!.trim()
    expect(readFileSync(reportPath, 'utf8')).toContain('FAILED')

    fake.enqueue(
      {
        blocks: [
          { type: 'tool_use', name: 'write_file', input: { path: 'index.html', content: demoHtml() } }
        ]
      },
      { blocks: [{ type: 'text', text: 'Added alt text to the logo image.' }] }
    )
    await dialog.getByRole('button', { name: 'Fix failures' }).click()

    await expect(dialog).toHaveCount(0)
    const panel = smart.ide.locator('.ide-runs')
    await expect(panel).not.toHaveClass(/closed/)
    await expect(panel).toContainText(`Fix QA failures: ${basename(root)}`)
    await expect.poll(() => readFileSync(reportPath, 'utf8')).toContain('Fix handoff run:')
    expect(readFileSync(join(root, 'index.html'), 'utf8')).not.toContain('alt=')
  })
})
