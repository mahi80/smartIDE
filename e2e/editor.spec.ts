import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  editor,
  editorText,
  expect,
  makeProject,
  openProject,
  setEditorText,
  test,
  treeRow,
  MOD
} from './support/app'

test.describe('editor', () => {
  test('editing marks the tab dirty and Ctrl+S writes the file', async ({ smart }) => {
    const root = makeProject({ 'app.py': 'x = 1\n' })
    await openProject(smart, root)
    await treeRow(smart, 'app.py').click()
    const { ide } = smart
    await setEditorText(smart, 'x = 42\n')
    await expect(ide.locator('.editor-tab.active')).toHaveClass(/dirty/)
    await expect(ide.locator('.ide-tab')).toContainText('•')
    await ide.keyboard.press(`${MOD}+S`)
    await expect(ide.locator('.editor-tab.active')).not.toHaveClass(/dirty/)
    await expect(ide.locator('.editor-status')).toContainText('Saved app.py')
    expect(readFileSync(join(root, 'app.py'), 'utf8')).toBe('x = 42\n')
  })

  test('the Save button writes the file too', async ({ smart }) => {
    const root = makeProject({ 'notes.txt': 'old\n' })
    await openProject(smart, root)
    await treeRow(smart, 'notes.txt').click()
    await setEditorText(smart, 'new text')
    await smart.ide.locator('.editor-bar').getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => readFileSync(join(root, 'notes.txt'), 'utf8')).toBe('new text')
  })

  test('saving a scratch buffer asks where to save it (Save As)', async ({ smart }) => {
    const root = makeProject({})
    const target = join(root, 'scratch_saved.py')
    await smart.pickSave(target)
    await setEditorText(smart, 'print("saved")\n')
    await smart.ide.keyboard.press(`${MOD}+S`)
    await expect(smart.ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('scratch_saved.py')
    await expect(smart.ide.locator('.ide-tab-path')).toHaveText(target)
    expect(readFileSync(target, 'utf8')).toBe('print("saved")\n')
  })

  test('cancelling Save As keeps the buffer dirty', async ({ smart }) => {
    await smart.pickSave(null)
    await setEditorText(smart, 'y = 2')
    await smart.ide.keyboard.press(`${MOD}+S`)
    await expect(smart.ide.locator('.editor-tab.active')).toHaveClass(/dirty/)
    await expect(smart.ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('untitled.py')
  })

  test('the Open button opens a file through the file picker', async ({ smart }) => {
    const root = makeProject({ 'picked.py': 'value = "picked"\n' })
    await smart.pickOpen([join(root, 'picked.py')])
    await smart.ide.locator('.editor-bar').getByRole('button', { name: 'Open', exact: true }).click()
    await expect(smart.ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('picked.py')
    await expect(editor(smart)).toContainText('value = "picked"')
  })

  test('opening a file that is already open switches to its tab', async ({ smart }) => {
    const root = makeProject({ 'one.py': '1\n', 'two.py': '2\n' })
    await openProject(smart, root)
    await treeRow(smart, 'one.py').click()
    await treeRow(smart, 'two.py').click()
    await treeRow(smart, 'one.py').click()
    const names = await smart.ide.locator('.editor-tab .editor-tab-name').allTextContents()
    expect(names.filter((name) => name === 'one.py')).toHaveLength(1)
    await expect(smart.ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('one.py')
  })

  test('new tabs open with + and close with ×', async ({ smart }) => {
    const { ide } = smart
    await ide.locator('.editor-tab-add').click()
    await expect(ide.locator('.editor-tab')).toHaveCount(2)
    await expect(ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('untitled-2.py')
    await ide.getByRole('button', { name: 'Close untitled-2.py' }).click()
    await expect(ide.locator('.editor-tab')).toHaveCount(1)
    await expect(ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('untitled.py')
  })

  test('closing the last tab leaves a fresh scratch buffer', async ({ smart }) => {
    const { ide } = smart
    await ide.getByRole('button', { name: 'Close untitled.py' }).click()
    await expect(ide.locator('.editor-tab')).toHaveCount(1)
    await expect(ide.locator('.editor-tab.active .editor-tab-name')).toHaveText('untitled.py')
  })

  test('closing a dirty tab asks for confirmation', async ({ smart }) => {
    const { ide } = smart
    await ide.locator('.editor-tab-add').click()
    await setEditorText(smart, 'unsaved work')
    let asked = ''
    ide.once('dialog', (dialog) => {
      asked = dialog.message()
      void dialog.dismiss()
    })
    await ide.keyboard.press(`${MOD}+W`)
    await expect.poll(() => asked).toContain('without saving')
    await expect(ide.locator('.editor-tab')).toHaveCount(2)

    ide.once('dialog', (dialog) => void dialog.accept())
    await ide.locator('.editor-tab.active').getByRole('button', { name: /^Close / }).click()
    await expect(ide.locator('.editor-tab')).toHaveCount(1)
  })

  test('switching tabs keeps each buffer', async ({ smart }) => {
    const { ide } = smart
    await setEditorText(smart, 'first = 1')
    await ide.locator('.editor-tab-add').click()
    await setEditorText(smart, 'second = 2')
    await ide.locator('.editor-tab').first().click()
    await expect.poll(() => editorText(smart)).toBe('first = 1')
    await ide.locator('.editor-tab').nth(1).click()
    await expect.poll(() => editorText(smart)).toBe('second = 2')
  })

  test('a file changed on disk reloads in a clean tab', async ({ smart }) => {
    const root = makeProject({ 'live.py': 'before = True\n' })
    await openProject(smart, root)
    await treeRow(smart, 'live.py').click()
    await expect(editor(smart)).toContainText('before = True')
    // Give the watcher a moment to attach before changing the file.
    await smart.ide.waitForTimeout(1500)
    writeFileSync(join(root, 'live.py'), 'after = True\n')
    await expect(editor(smart)).toContainText('after = True', { timeout: 20_000 })
  })

  test('CSV files open as a table with a Raw toggle', async ({ smart }) => {
    const root = makeProject({ 'data.csv': 'name,score\nada,10\nlin,7\n' })
    await openProject(smart, root)
    await treeRow(smart, 'data.csv').click()
    const { ide } = smart
    const table = ide.locator('table.csv-table')
    await expect(table).toBeVisible()
    await expect(table.locator('th')).toContainText(['#', 'name', 'score'])
    await expect(table.locator('tbody tr')).toHaveCount(2)
    await expect(table.locator('tbody tr').first()).toContainText('ada')
    await ide.getByRole('button', { name: 'Raw' }).click()
    await expect(table).toHaveCount(0)
    await expect(editor(smart)).toContainText('name,score')
    await ide.getByRole('button', { name: 'Table' }).click()
    await expect(table).toBeVisible()
  })

  test('Markdown files toggle a rendered preview', async ({ smart }) => {
    const root = makeProject({ 'doc.md': '# Title here\n\nSome **bold** text.\n\n- first item\n- second item\n' })
    await openProject(smart, root)
    await treeRow(smart, 'doc.md').click()
    const { ide } = smart
    const preview = ide.locator('.editor-preview')
    // Markdown opens in preview mode by default or after toggling; normalise to edit first.
    if (await preview.isVisible()) await ide.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(preview).toHaveCount(0)
    await ide.getByRole('button', { name: 'Preview' }).click()
    await expect(preview.locator('h1, h2, h3').first()).toHaveText('Title here')
    await expect(preview.locator('strong')).toHaveText('bold')
    await expect(preview.locator('li')).toHaveText(['first item', 'second item'])
    await expect(preview).not.toContainText('# Title')
    await ide.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(preview).toHaveCount(0)
  })

  test('the Markdown preview handles CRLF, continued bullets, ordered starts and fenced headings', async ({ smart }) => {
    const doc = [
      '# Notes',
      '',
      '- first item',
      '  continued on the next line',
      '- second item',
      '',
      '3. third step',
      '4. fourth step',
      '',
      '```python',
      '# not a heading',
      'print(1)',
      '```',
      ''
    ].join('\r\n')
    const root = makeProject({ 'doc.md': doc })
    await openProject(smart, root)
    await treeRow(smart, 'doc.md').click()
    const { ide } = smart
    const preview = ide.locator('.editor-preview')
    if (!(await preview.isVisible())) await ide.getByRole('button', { name: 'Preview' }).click()
    await expect(preview.locator('h1, h2, h3')).toHaveText(['Notes'])
    // One bullet list of two items: the indented line continues the first item.
    await expect(preview.locator('ul')).toHaveCount(1)
    await expect(preview.locator('ul > li')).toHaveText(['first item continued on the next line', 'second item'])
    // The ordered list keeps its starting number.
    await expect(preview.locator('ol')).toHaveAttribute('start', '3')
    await expect(preview.locator('ol > li')).toHaveText(['third step', 'fourth step'])
    // "# not a heading" stays inside the code block.
    await expect(preview.locator('.code pre code')).toContainText('# not a heading')
    await expect(preview.locator('.code pre code')).toContainText('print(1)')
    expect(await preview.evaluate((el) => el.textContent?.includes('\r'))).toBe(false)
  })

  test('JSONL files open as a table and Raw edits save back', async ({ smart }) => {
    const root = makeProject({
      'claims.jsonl': '{"id": 1, "claim": "first"}\n{"id": 2, "claim": "second", "extra": true}\n'
    })
    await openProject(smart, root)
    await treeRow(smart, 'claims.jsonl').click()
    const { ide } = smart
    const table = ide.locator('table.jsonl-table')
    await expect(table).toBeVisible()
    await expect(table.locator('th')).toContainText(['#', 'id', 'claim', 'extra'])
    await expect(table.locator('tbody tr')).toHaveCount(2)
    await expect(table.locator('tbody tr').first()).toContainText('first')
    await ide.getByRole('button', { name: 'Raw' }).click()
    await expect(table).toHaveCount(0)
    await expect(editor(smart)).toContainText('"claim": "first"')
    await setEditorText(smart, '{"id": 3, "claim": "edited"}\n')
    await ide.keyboard.press(`${MOD}+S`)
    await expect.poll(() => readFileSync(join(root, 'claims.jsonl'), 'utf8')).toBe(
      '{"id": 3, "claim": "edited"}\n'
    )
    await ide.getByRole('button', { name: 'Table' }).click()
    await expect(table).toBeVisible()
    await expect(table.locator('tbody tr')).toHaveCount(1)
    await expect(table.locator('tbody tr').first()).toContainText('edited')
  })

  test('long JSONL claim and corpus values wrap instead of being clipped', async ({ smart }) => {
    const claim =
      'I-800 genomic projects require an atlas of sequence variation covering rare variants with documented population frequencies.'
    const corpus =
      'Activation of AMPK promotes AMPK response in PDSC-derived neurons and increases alpha-synuclein production while preserving tau phosphorylation.'
    const root = makeProject({
      'claims.jsonl': `${JSON.stringify({ id: 1, claim, corpus })}\n`
    })
    await openProject(smart, root)
    await treeRow(smart, 'claims.jsonl').click()
    const table = smart.ide.locator('table.jsonl-table')
    await expect(table).toBeVisible()
    for (const [index, expected] of [
      [2, claim],
      [3, corpus]
    ] as const) {
      const cell = table.locator('tbody tr').first().locator('td').nth(index)
      await expect(cell).toHaveText(expected)
      const metrics = await cell.evaluate((element) => {
        const style = getComputedStyle(element)
        return {
          height: element.clientHeight,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          whiteSpace: style.whiteSpace
        }
      })
      expect(metrics.whiteSpace).toBe('pre-wrap')
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1)
      expect(metrics.height).toBeGreaterThan(30)
    }
  })

  test('CSV files over 2,000 rows page through every row', async ({ smart }) => {
    const lines = ['id,name,score']
    for (let i = 1; i <= 2500; i += 1) lines.push(`${i},user-${i},${i % 100}`)
    const root = makeProject({ 'data.csv': `${lines.join('\n')}\n` })
    await openProject(smart, root)
    await treeRow(smart, 'data.csv').click()
    const { ide } = smart
    const table = ide.locator('table.csv-table')
    await expect(table).toBeVisible()
    await expect(ide.locator('.data-table-range')).toHaveText('Rows 1–200 of 2,500')
    await expect(table.locator('tbody tr')).toHaveCount(200)
    await expect(table.locator('tbody tr').first()).toContainText('user-1')
    await ide.getByRole('button', { name: 'Last page' }).click()
    await expect(ide.locator('.data-table-range')).toHaveText('Rows 2,401–2,500 of 2,500')
    await expect(table.locator('tbody tr')).toHaveCount(100)
    await expect(table.locator('tbody tr').last()).toContainText('user-2500')
    await expect(table.locator('tbody tr').last().locator('.csv-rownum')).toHaveText('2501')
  })

  test('large JSONL files over 2 MB open as a paged table', async ({ smart }) => {
    const payload = 'x'.repeat(1000)
    const lines: string[] = []
    for (let i = 0; i < 5813; i += 1) {
      lines.push(JSON.stringify({ doc_id: i, title: `Doc ${i}`, abstract: [payload] }))
    }
    const root = makeProject({ 'corpus.jsonl': `${lines.join('\n')}\n` })
    await openProject(smart, root)
    await treeRow(smart, 'corpus.jsonl').click()
    const { ide } = smart
    const table = ide.locator('table.jsonl-table')
    await expect(table).toBeVisible({ timeout: 30_000 })
    await expect(table.locator('th')).toContainText(['#', 'doc_id', 'title', 'abstract'])
    await expect(ide.locator('.data-table-range')).toHaveText('Rows 1–200 of 5,813')
    await expect(table.locator('tbody tr')).toHaveCount(200)
    await expect(ide.getByRole('button', { name: 'Raw' })).toHaveCount(0)
    await expect(ide.locator('.editor-badge')).toHaveText('Paged')
    await ide.getByRole('button', { name: 'Next page' }).click()
    await expect(ide.locator('.data-table-range')).toHaveText('Rows 201–400 of 5,813')
    await expect(table.locator('tbody tr').first()).toContainText('Doc 200')
    await ide.getByRole('button', { name: 'Last page' }).click()
    await expect(ide.locator('.data-table-range')).toHaveText('Rows 5,801–5,813 of 5,813')
    await expect(table.locator('tbody tr')).toHaveCount(13)
    await expect(table.locator('tbody tr').last()).toContainText('Doc 5812')
    await expect(table.locator('tbody tr').last().locator('.csv-rownum')).toHaveText('5813')
  })

  test('Dockerfiles get a Docker Build action', async ({ smart }) => {
    const root = makeProject({ Dockerfile: 'FROM python:3.12\n', 'compose.yml': 'services: {}\n' })
    await openProject(smart, root)
    await treeRow(smart, 'Dockerfile').click()
    await expect(smart.ide.getByRole('button', { name: 'Docker Build' })).toBeVisible()
    await treeRow(smart, 'compose.yml').click()
    await expect(smart.ide.getByRole('button', { name: 'Compose Up' })).toBeVisible()
  })

  test('the status bar tracks the cursor line', async ({ smart }) => {
    await setEditorText(smart, 'a = 1\nb = 2\nc = 3')
    await expect(smart.ide.locator('.editor-status')).toContainText('Ln 3')
  })
})
