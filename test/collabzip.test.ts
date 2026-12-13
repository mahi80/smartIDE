import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { inflateRawSync } from 'node:zlib'
import { buildProjectZip } from '../src/main/collab/zip.ts'

function readZip(archive: Buffer): Map<string, Buffer> {
  let end = archive.length - 22
  while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) end -= 1
  assert.ok(end >= 0, 'end of central directory not found')
  const count = archive.readUInt16LE(end + 10)
  let offset = archive.readUInt32LE(end + 16)
  const files = new Map<string, Buffer>()
  for (let i = 0; i < count; i += 1) {
    assert.equal(archive.readUInt32LE(offset), 0x02014b50)
    const method = archive.readUInt16LE(offset + 10)
    const compressed = archive.readUInt32LE(offset + 20)
    const nameLength = archive.readUInt16LE(offset + 28)
    const extraLength = archive.readUInt16LE(offset + 30)
    const commentLength = archive.readUInt16LE(offset + 32)
    const localOffset = archive.readUInt32LE(offset + 42)
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString('utf8')
    const localName = archive.readUInt16LE(localOffset + 26)
    const localExtra = archive.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localName + localExtra
    const body = archive.subarray(start, start + compressed)
    files.set(name, method === 8 ? inflateRawSync(body) : Buffer.from(body))
    offset += 46 + nameLength + extraLength + commentLength
  }
  return files
}

async function fixture(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'smartide-zip-'))
  await mkdir(join(root, 'src', 'nested'), { recursive: true })
  await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true })
  await mkdir(join(root, '.git'), { recursive: true })
  await writeFile(join(root, 'README.md'), '# demo\n')
  await writeFile(join(root, 'src', 'app.ts'), 'export const answer = 42\n')
  await writeFile(join(root, 'src', 'nested', 'data.bin'), Buffer.from([0, 1, 2, 3, 255]))
  await writeFile(join(root, '.env'), 'SECRET=do-not-share\n')
  await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
  await writeFile(join(root, '.git', 'config'), '[core]\n')
  return { root, cleanup: () => rm(root, { recursive: true, force: true }) }
}

test('buildProjectZip writes text and binary files and skips build folders and secrets', async () => {
  const { root, cleanup } = await fixture()
  try {
    const zip = await buildProjectZip([root])
    assert.equal(zip.name, `${basename(root)}.zip`)
    assert.equal(zip.files, 3)
    assert.equal(zip.data.readUInt32LE(0), 0x04034b50)

    const files = readZip(zip.data)
    const top = basename(root)
    assert.deepEqual(
      [...files.keys()].sort(),
      [`${top}/README.md`, `${top}/src/app.ts`, `${top}/src/nested/data.bin`].sort()
    )
    assert.equal(files.get(`${top}/src/app.ts`)?.toString('utf8'), 'export const answer = 42\n')
    assert.deepEqual([...(files.get(`${top}/src/nested/data.bin`) ?? [])], [0, 1, 2, 3, 255])
  } finally {
    await cleanup()
  }
})

test('buildProjectZip merges several roots under their folder names', async () => {
  const first = await fixture()
  const second = await mkdtemp(join(tmpdir(), 'smartide-zip-two-'))
  await writeFile(join(second, 'notes.txt'), 'hello\n')
  try {
    const zip = await buildProjectZip([first.root, second])
    assert.equal(zip.name, 'workspace.zip')
    const names = [...readZip(zip.data).keys()]
    assert.ok(names.some((name) => name === `${basename(first.root)}/README.md`))
    assert.ok(names.some((name) => name === `${basename(second)}/notes.txt`))
  } finally {
    await first.cleanup()
    await rm(second, { recursive: true, force: true })
  }
})
