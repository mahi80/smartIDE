import { lstat, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

const MAX_SYMLINK_DEPTH = 40

/**
 * Resolves a path to its real location, walking up through missing segments so
 * that a symlink in any existing ancestor is still detected (for example
 * `link/new-dir/file` or a dangling symlink).
 */
export async function resolveRealPath(path: string, depth = 0): Promise<string> {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new Error('Too many symbolic links while resolving the path.')
  }
  try {
    return await realpath(path)
  } catch {
    /* path does not exist yet or cannot be resolved directly */
  }
  const info = await lstat(path).catch(() => null)
  if (info?.isSymbolicLink()) {
    const link = await readlink(path).catch(() => null)
    if (link === null) return resolve(path)
    return resolveRealPath(resolve(dirname(path), link), depth + 1)
  }
  const parent = dirname(path)
  if (parent === path) return resolve(path)
  const realParent = await resolveRealPath(parent, depth + 1)
  return join(realParent, basename(path))
}
