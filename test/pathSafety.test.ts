import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'
import { test } from 'node:test'
import { resolveRealPath } from '../src/main/pathSafety.ts'

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

test('real path resolution follows symlinks through missing nested segments', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'smartide-path-safety-'))
  try {
    const root = join(base, 'root')
    const outside = join(base, 'outside')
    await mkdir(root)
    await mkdir(outside)
    const link = join(root, 'link')
    try {
      await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      t.skip('symlinks are not available on this machine')
      return
    }

    const realRoot = await realpath(root)
    const realOutside = await realpath(outside)
    const nested = await resolveRealPath(join(link, 'newdir', 'file.txt'))
    assert.equal(nested, join(realOutside, 'newdir', 'file.txt'))
    assert.equal(isInside(nested, realRoot), false)

    const inside = await resolveRealPath(join(root, 'newdir', 'file.txt'))
    assert.equal(inside, join(realRoot, 'newdir', 'file.txt'))
    assert.equal(isInside(inside, realRoot), true)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
