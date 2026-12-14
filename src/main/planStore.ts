import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Pool } from 'pg'
import type { PlanInfo } from '../shared/types'
import { logError, logLine } from './log'

const MAX_PLANS = 50
const MAX_REVISIONS = 80

export interface CheckpointStore {
  readonly kind: 'postgres' | 'file'
  loadAll(): Promise<PlanInfo[]>
  save(plan: PlanInfo): Promise<void>
  delete(id: string): Promise<void>
  close(): Promise<void>
}

export function redactPgUrl(text: string, url: string): string {
  let clean = text
  if (url) clean = clean.split(url).join('postgres://…')
  return clean.replace(/(postgres(?:ql)?:\/\/[^:@/\s]+:)[^@/\s]+@/gi, '$1…@')
}

function isPlanInfo(value: unknown): value is PlanInfo {
  if (!value || typeof value !== 'object') return false
  const plan = value as Record<string, unknown>
  return typeof plan.id === 'string' && Array.isArray(plan.steps)
}

export class FileCheckpointStore implements CheckpointStore {
  readonly kind = 'file' as const
  private readonly file: string
  private chain: Promise<unknown> = Promise.resolve()

  constructor(dir: string) {
    this.file = join(dir, 'plan-checkpoints.json')
  }

  async loadAll(): Promise<PlanInfo[]> {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed
        .filter(isPlanInfo)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_PLANS)
    } catch {
      return []
    }
  }

  save(plan: PlanInfo): Promise<void> {
    return this.serialize(async () => {
      const plans = await this.loadAll()
      const next = [plan, ...plans.filter((item) => item.id !== plan.id)]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_PLANS)
      await mkdir(dirname(this.file), { recursive: true })
      const temp = `${this.file}.tmp`
      await writeFile(temp, JSON.stringify(next, null, 1), 'utf8')
      await rename(temp, this.file)
    })
  }

  delete(id: string): Promise<void> {
    return this.serialize(async () => {
      const plans = await this.loadAll()
      const next = plans.filter((plan) => plan.id !== id)
      if (next.length === plans.length) return
      await writeFile(this.file, JSON.stringify(next, null, 1), 'utf8')
    })
  }

  async close(): Promise<void> {
    await this.chain.catch(() => undefined)
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work)
    this.chain = next.catch(() => undefined)
    return next
  }
}

export class PgCheckpointStore implements CheckpointStore {
  readonly kind = 'postgres' as const
  private readonly pool: Pool
  private readonly url: string

  constructor(url: string) {
    this.url = url
    this.pool = new Pool({
      connectionString: url,
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 3_000,
      application_name: 'smartide'
    })
  }

  async init(): Promise<void> {
    try {
      await this.pool.query('SELECT 1')
      await this.pool.query(
        `CREATE TABLE IF NOT EXISTS smartide_plan_checkpoints (
           plan_id text NOT NULL,
           revision integer NOT NULL,
           created_at timestamptz NOT NULL DEFAULT now(),
           doc jsonb NOT NULL,
           PRIMARY KEY (plan_id, revision)
         )`
      )
      logLine('plans', 'postgres checkpoint store ready')
    } catch (error) {
      throw new Error(redactPgUrl(messageOf(error), this.url))
    }
  }

  async loadAll(): Promise<PlanInfo[]> {
    try {
      const result = await this.pool.query<{ doc: PlanInfo }>(
        `SELECT DISTINCT ON (plan_id) doc
           FROM smartide_plan_checkpoints
          ORDER BY plan_id, revision DESC`
      )
      return result.rows
        .map((row) => row.doc)
        .filter(isPlanInfo)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_PLANS)
    } catch (error) {
      throw new Error(redactPgUrl(messageOf(error), this.url))
    }
  }

  async save(plan: PlanInfo): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO smartide_plan_checkpoints (plan_id, revision, doc)
         VALUES ($1, $2, $3)
         ON CONFLICT (plan_id, revision) DO NOTHING`,
        [plan.id, plan.revision, JSON.stringify(plan)]
      )
      if (plan.revision > MAX_REVISIONS) {
        await this.pool.query(
          `DELETE FROM smartide_plan_checkpoints WHERE plan_id = $1 AND revision <= $2`,
          [plan.id, plan.revision - MAX_REVISIONS]
        )
      }
    } catch (error) {
      throw new Error(redactPgUrl(messageOf(error), this.url))
    }
  }

  async delete(id: string): Promise<void> {
    await this.pool.query('DELETE FROM smartide_plan_checkpoints WHERE plan_id = $1', [id])
  }

  async close(): Promise<void> {
    await this.pool.end().catch(() => undefined)
  }
}

export async function createCheckpointStore(
  dir: string,
  pgUrl: string | null
): Promise<{ store: CheckpointStore; error?: string }> {
  if (!pgUrl) return { store: new FileCheckpointStore(dir) }
  const pg = new PgCheckpointStore(pgUrl)
  try {
    await pg.init()
    return { store: pg }
  } catch (error) {
    const message = redactPgUrl(messageOf(error), pgUrl)
    logError('plans', `postgres unavailable, using file checkpoints: ${message}`)
    await pg.close()
    return { store: new FileCheckpointStore(dir), error: message }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
