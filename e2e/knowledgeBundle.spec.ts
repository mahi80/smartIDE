import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { expect, makeProject, openProject, test } from './support/app'

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" rx="10" fill="#5f7cf7"/><path d="M14 24l7 7 13-14" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Knowledge bundle demo</title>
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
<header><h1>Knowledge bundle demo</h1></header>
<main>
  <img src="logo.svg" alt="Demo logo" />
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

function readZip(path: string): Map<string, Buffer> {
  const archive = readFileSync(path)
  const files = new Map<string, Buffer>()
  let offset = 0
  while (offset + 30 <= archive.length && archive.readUInt32LE(offset) === 0x04034b50) {
    const method = archive.readUInt16LE(offset + 8)
    const compressedSize = archive.readUInt32LE(offset + 18)
    const nameLength = archive.readUInt16LE(offset + 26)
    const extraLength = archive.readUInt16LE(offset + 28)
    const name = archive.subarray(offset + 30, offset + 30 + nameLength).toString('utf8')
    const start = offset + 30 + nameLength + extraLength
    const body = archive.subarray(start, start + compressedSize)
    files.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body))
    offset = start + compressedSize
  }
  return files
}

test.describe('Knowledge bundle export', () => {
  test('exports an OKF zip with graph, requirements, QA evidence and memory', async ({ smart }) => {
    const root = makeProject({
      'package.json': JSON.stringify(
        { name: 'kb-demo', version: '1.0.0', scripts: { test: 'node --test' } },
        null,
        2
      ),
      'app.test.mjs': [
        "import { test } from 'node:test'",
        "import assert from 'node:assert/strict'",
        "test('adds numbers', () => { assert.equal(1 + 1, 2) })",
        ''
      ].join('\n'),
      'index.html': PAGE,
      'logo.svg': LOGO,
      'design.md': [
        '# Knowledge bundle demo',
        '',
        '- FR-1: Users can create and submit a name and see confirmation.',
        ''
      ].join('\n'),
      'src/api/routes.ts': "import { answerQuery } from '../rag/answer'\nexport function createRoutes() { return answerQuery('hi') }\n",
      'src/rag/answer.ts': "import type { User } from '../shared/types'\nexport function answerQuery(input: string) { return input.length }\n",
      'src/shared/types.ts': 'export interface User { id: string }\n'
    })
    await openProject(smart, root)

    const designText = '# Knowledge bundle demo\n\n- FR-1: Users can create and submit a name and see confirmation.\n'
    await smart.ide.evaluate(
      ({ projectRoot, text }) => window.smartide.designSave(text, projectRoot),
      { projectRoot: root, text: designText }
    )

    const qaRun = await smart.ide.evaluate((projectRoot) => window.smartide.qa.start(projectRoot), root)
    await expect
      .poll(
        async () =>
          smart.ide.evaluate(async (runId) => {
            const runs = await window.smartide.qa.list()
            return runs.find((run) => run.id === runId)?.status ?? 'missing'
          }, qaRun.id),
        { timeout: 75_000 }
      )
      .toBe('passed')

    const memory = await smart.ide.evaluate(
      (projectRoot) =>
        window.smartide.projectMemory.add(projectRoot, {
          kind: 'decision',
          text: 'Use SQLite for local storage.'
        }),
      root
    )
    expect(memory.ok).toBe(true)

    await smart.ide.locator('.ide-top').getByRole('button', { name: 'Graph', exact: true }).click()
    const dialog = smart.ide.locator('.codegraph-sheet')
    await expect(dialog.getByRole('heading', { name: 'Code graph' })).toBeVisible()
    const exportButton = dialog.getByRole('button', { name: 'Export knowledge bundle' })
    await expect(exportButton).toBeEnabled()

    const outDir = mkdtempSync(join(tmpdir(), 'smartide-kb-'))
    try {
      const zipPath = join(outDir, 'bundle.zip')
      await smart.pickSave(zipPath)
      await exportButton.click()
      await expect(dialog.locator('.codegraph-export-note')).toHaveText(`Saved ${basename(zipPath)}`)
      expect(existsSync(zipPath)).toBe(true)

      const files = readZip(zipPath)
      const names = [...files.keys()]
      for (const required of ['index.md', 'log.md', 'project.md', 'code-graph.md']) {
        expect(names).toContain(required)
      }
      const text = (path: string): string => {
        const data = files.get(path)
        expect(data, `${path} missing from zip`).toBeTruthy()
        return data!.toString('utf8')
      }
      const index = text('index.md')
      expect(index).toContain('okf_version: "0.2"')
      expect(index).toContain('## QA evidence (1)')
      expect(index).toContain('## Project memory (1)')
      expect(index).toContain('FR-1: Users can create and submit a name and see confirmation.')
      expect(index).toContain('decision: Use SQLite for local storage.')
      expect(index).toContain('/project.md')
      expect(index).toContain('/code-graph.md')

      const project = text('project.md')
      expect(project).toContain('type: "Project Overview"')
      expect(project).toContain('Source modules:')
      expect(project).toContain('Requirements: 1')

      const graph = text('code-graph.md')
      expect(graph).toContain('type: "Code Graph"')
      expect(graph).toContain('src/api/routes.ts')

      const moduleFile = names.find(
        (name) => name.startsWith('code/') && text(name).includes('module_path: "src/api/routes.ts"')
      )
      expect(moduleFile).toBeTruthy()
      expect(text(moduleFile!)).toContain('type: "Code Module"')

      const requirementFile = names.find(
        (name) => name.startsWith('requirements/') && text(name).includes('requirement_id: "FR-1"')
      )
      expect(requirementFile).toBeTruthy()
      expect(text(requirementFile!)).toContain('type: "Requirement"')

      const qaFile = names.find(
        (name) => name.startsWith('qa/') && text(name).includes(`qa_run_id: "${qaRun.id}"`)
      )
      expect(qaFile).toBeTruthy()
      expect(text(qaFile!)).toContain('type: "QA Run"')
      expect(text(qaFile!)).toContain('qa_status: "passed"')

      const memoryFile = names.find(
        (name) => name.startsWith('memory/') && text(name).includes('Use SQLite for local storage.')
      )
      expect(memoryFile).toBeTruthy()
      expect(text(memoryFile!)).toContain('type: "Project Memory"')

      const all = names.map((name) => text(name)).join('\n')
      expect(all).not.toContain(root)
      expect(all).not.toContain(root.replace(/\\/g, '/'))

      await smart.pickSave(null)
      await exportButton.click()
      await expect(dialog.locator('.codegraph-export-note')).toHaveText('Export canceled.')
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
