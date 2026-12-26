import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { MayaSessionStatus, MayaSurfaceSnapshot } from '../shared/types'
import { LEGACY_SESSION, MayaMemoryStore } from './mayaMemory.ts'
import { MayaMonitor, type MayaMonitorDeps } from './mayaMonitor.ts'
import { rootKey, sameRoot, scopeDirName } from './projectScope.ts'
import type { MayaArchive } from './mayaArchive.ts'

type SessionDeps = Omit<MayaMonitorDeps, 'memory' | 'getRoot' | 'sessionId'> & {
  archive: () => Pick<MayaArchive, 'save' | 'latest' | 'close'> | null
  warn: (message: string) => void
}

type ActiveSession = { root: string; sessionId: string; memory: MayaMemoryStore; monitor: MayaMonitor }

export class MayaSessions {
  private readonly dir: string
  private readonly catalog: MayaMemoryStore
  private readonly deps: SessionDeps
  private readonly open = new Map<string, string>()
  private active: ActiveSession | null = null
  private root: string | null = null
  private selection = 0
  private status: MayaSessionStatus | null = null
  private surface: MayaSurfaceSnapshot | null = null
  private pending: Promise<MayaSessionStatus | null> = Promise.resolve(null)

  constructor(dir: string, deps: SessionDeps) {
    this.dir = dir
    this.catalog = new MayaMemoryStore(dir)
    this.deps = deps
  }

  get monitor(): MayaMonitor | null {
    return this.active?.monitor ?? null
  }

  observeSurface(snapshot: MayaSurfaceSnapshot): void {
    if (!sameRoot(snapshot.root, this.root)) return
    if (this.monitor) this.monitor.observeSurface(snapshot)
    else this.surface = snapshot
  }

  private store(root: string, id: string): MayaMemoryStore {
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('Invalid Maya session.')
    return id === LEGACY_SESSION ? this.catalog : new MayaMemoryStore(join(this.dir, scopeDirName(root), id))
  }

  private async finish({ root, sessionId, memory, monitor }: ActiveSession): Promise<void> {
    await monitor.dispose()
    const savedAt = Date.now()
    await memory.saveCheckpoint({ root, sessionId, label: 'Workspace session saved', reason: 'project-close', now: savedAt })
    await this.catalog.indexSession(root, sessionId, savedAt)
    const archive = this.deps.archive()
    if (!archive) return
    try {
      await archive.save(scopeDirName(root), { sessionId, savedAt, data: await memory.exportSession(root) })
    } catch {
      this.deps.warn('Maya could not archive this session to PostgreSQL. The local checkpoint was saved.')
    } finally {
      await archive.close().catch(() => undefined)
    }
  }

  select(root: string | null, roots: string[]): Promise<MayaSessionStatus | null> {
    const retained = new Set(roots.map(rootKey))
    for (const key of this.open.keys()) if (!retained.has(key)) this.open.delete(key)
    if (sameRoot(this.root, root) || (!root && !this.root)) return this.pending

    // Detach synchronously; an A → B → A switch must invalidate even same-path results.
    const selection = ++this.selection
    const previous = this.active
    this.active = null
    this.root = root
    this.surface = null
    this.status = null
    const finished = previous ? this.finish(previous).catch(() => {
      this.deps.warn('Maya could not save the final workspace checkpoint.')
    }) : null
    this.pending = this.pending.catch(() => null).then(async () => {
      await finished
      if (!root || selection !== this.selection) return null
      const history = await this.catalog.sessionHistory(root)
      const status: MayaSessionStatus = { root, selection, sessionId: null, archive: 'local', history }
      const archive = this.deps.archive()
      if (archive) {
        try {
          const entry = await archive.latest(scopeDirName(root))
          if (entry && !history.some((item) => item.sessionId === entry.sessionId)) {
            await this.store(root, entry.sessionId).restoreSession(root, entry.data)
            await this.catalog.indexSession(root, entry.sessionId, entry.savedAt)
            history.push({ sessionId: entry.sessionId, savedAt: entry.savedAt })
            history.sort((a, b) => b.savedAt - a.savedAt)
          }
          status.archive = 'postgres'
        } catch {
          status.archive = 'offline'
        } finally {
          await archive.close().catch(() => undefined)
        }
      }
      if (selection !== this.selection) return null
      this.status = status
      const existing = this.open.get(rootKey(root)!)
      if (!existing && history.length) return status
      return this.activate(status, existing ?? randomUUID())
    })
    return this.pending
  }

  choose(selection: number, sessionId: string): Promise<MayaSessionStatus | null> {
    const status = this.status
    if (!status || selection !== this.selection ||
        (sessionId !== 'fresh' && !status.history.some((item) => item.sessionId === sessionId))) {
      return Promise.resolve(null)
    }
    this.pending = this.activate(status, sessionId === 'fresh' ? randomUUID() : sessionId)
    return this.pending
  }

  private async activate(status: MayaSessionStatus, sessionId: string): Promise<MayaSessionStatus | null> {
    const { root, selection } = status
    const memory = this.store(root, sessionId)
    this.status = null
    await this.catalog.indexSession(root, sessionId, Date.now())
    if (selection !== this.selection) return null
    const monitor = new MayaMonitor({
      ...this.deps, memory, sessionId,
      getRoot: () => selection === this.selection ? root : null,
      emit: (state) => { if (selection === this.selection) this.deps.emit(state) }
    })
    this.open.set(rootKey(root)!, sessionId)
    this.active = { root, sessionId, memory, monitor }
    if (this.surface) monitor.observeSurface(this.surface)
    this.surface = null
    monitor.start()
    return { ...status, sessionId }
  }
}
