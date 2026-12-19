import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SESSION_MEMORY_LIMIT } from './sessionMemoryCore.ts'
import type { ScreenFrame } from './screenMemoryCore.ts'

interface StoredFrame {
  file: string
  at: number
  width: number
  height: number
  displayId: string
}

interface StoredIndex {
  frames: StoredFrame[]
}

export interface SessionMemoryStore {
  load(): Promise<ScreenFrame[]>
  persist(frame: ScreenFrame): void
  flush(): Promise<void>
  clear(): Promise<void>
}

function isStoredFrame(value: unknown): value is StoredFrame {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item.file === 'string' &&
    typeof item.at === 'number' &&
    typeof item.width === 'number' &&
    typeof item.height === 'number' &&
    typeof item.displayId === 'string'
  )
}

export function createSessionMemoryStore(directory: string): SessionMemoryStore {
  const indexPath = join(directory, 'index.json')
  let index: StoredFrame[] | null = null
  let tail: Promise<void> = Promise.resolve()

  const ensureIndex = async (): Promise<StoredFrame[]> => {
    if (index) return index
    try {
      const raw = JSON.parse(await readFile(indexPath, 'utf8')) as Partial<StoredIndex>
      index = Array.isArray(raw.frames) ? raw.frames.filter(isStoredFrame) : []
    } catch {
      index = []
    }
    return index
  }

  const writeIndex = async (): Promise<void> => {
    await mkdir(directory, { recursive: true })
    await writeFile(indexPath, JSON.stringify({ frames: index ?? [] }, null, 2), 'utf8')
  }

  return {
    async load(): Promise<ScreenFrame[]> {
      const list = await ensureIndex()
      const frames: ScreenFrame[] = []
      for (const item of list) {
        try {
          const bytes = await readFile(join(directory, item.file))
          frames.push({
            at: item.at,
            width: item.width,
            height: item.height,
            displayId: item.displayId,
            data: bytes.toString('base64')
          })
        } catch {
          // Skip frames deleted from disk.
        }
      }
      return frames.sort((a, b) => a.at - b.at)
    },

    persist(frame: ScreenFrame): void {
      tail = tail
        .then(async () => {
          const list = await ensureIndex()
          const file = `frame-${frame.at}-${Math.random().toString(36).slice(2, 8)}.jpg`
          await mkdir(directory, { recursive: true })
          await writeFile(join(directory, file), Buffer.from(frame.data, 'base64'))
          list.push({
            file,
            at: frame.at,
            width: frame.width,
            height: frame.height,
            displayId: frame.displayId
          })
          while (list.length > SESSION_MEMORY_LIMIT) {
            const removed = list.shift()
            if (removed) await unlink(join(directory, removed.file)).catch(() => undefined)
          }
          await writeIndex()
        })
        .catch(() => undefined)
    },

    flush(): Promise<void> {
      return tail
    },

    async clear(): Promise<void> {
      await tail
      index = []
      await mkdir(directory, { recursive: true })
      for (const file of await readdir(directory).catch(() => [])) {
        if (file === 'index.json' || file.endsWith('.jpg')) {
          await unlink(join(directory, file)).catch(() => undefined)
        }
      }
      await writeIndex()
    }
  }
}
