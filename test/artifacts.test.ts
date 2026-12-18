import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageDataUrlForPath, listArtifacts } from '../src/main/artifacts.ts'

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `smartide-${prefix}-`))
}

test('artifacts include browser screenshots with captions and data URLs', async () => {
  const root = await tempDir('artifacts')
  const project = await tempDir('artifacts-project')
  try {
    const shots = join(root, '.smartide', 'artifacts', 'screenshots')
    await mkdir(shots, { recursive: true })
    const shot = join(shots, 'abc-shot.png')
    await writeFile(shot, PNG_BYTES)
    await writeFile(
      join(shots, 'abc-shot.json'),
      JSON.stringify({
        caption: 'Home page after clicking Sign in',
        title: 'Home',
        url: 'http://127.0.0.1:4321/home'
      }),
      'utf8'
    )
    const bare = join(shots, 'bare.png')
    await writeFile(bare, PNG_BYTES)
    await writeFile(join(root, '.smartide', 'artifacts', 'notes.md'), '# Notes\nhello', 'utf8')

    const list = await listArtifacts([root], [], [])
    const image = list.find((item) => item.kind === 'image' && item.source === shot)
    assert.ok(image)
    assert.equal(image.title, 'Home page after clicking Sign in')
    assert.ok(image.image?.startsWith('data:image/png;base64,'))
    assert.match(image.text, /Home page after clicking Sign in/)
    assert.match(image.text, /http:\/\/127\.0\.0\.1:4321\/home/)

    const bareImage = list.find((item) => item.kind === 'image' && item.source === bare)
    assert.ok(bareImage)
    assert.equal(bareImage.title, 'bare.png')
    assert.ok(bareImage.image?.startsWith('data:image/png;base64,'))

    const notes = list.find((item) => item.kind === 'markdown')
    assert.ok(notes)
    assert.equal(notes.title, 'Notes')

    const dataUrl = await imageDataUrlForPath(shot)
    assert.equal(dataUrl, `data:image/png;base64,${PNG_BYTES.toString('base64')}`)
    assert.equal(await imageDataUrlForPath(join(shots, 'missing.png')), null)
    assert.equal(await imageDataUrlForPath(join(root, '.smartide', 'artifacts', 'notes.md')), null)
    assert.equal(await listArtifacts([project], [], []).then((items) => items.length), 0)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(project, { recursive: true, force: true })
  }
})
