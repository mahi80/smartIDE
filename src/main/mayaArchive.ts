import pg from 'pg'

export interface MayaArchiveEntry {
  sessionId: string
  savedAt: number
  data: string
}

const MAX_BYTES = 16 * 1024 * 1024
const UNAVAILABLE = 'Maya archive unavailable'

function checkSnapshot(savedAt: number, data: string): void {
  if (!Number.isSafeInteger(savedAt) || typeof data !== 'string' || Buffer.byteLength(data, 'utf8') > MAX_BYTES) {
    throw new Error('Invalid Maya archive snapshot')
  }
}

async function initialize(pool: pg.Pool): Promise<void> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS smartide_maya_sessions (
       project_key text COLLATE "C" NOT NULL,
       session_id uuid NOT NULL,
       saved_at bigint NOT NULL,
       data text NOT NULL CHECK (octet_length(data) <= ${MAX_BYTES}),
       PRIMARY KEY (project_key, session_id)
     )`
  )
  await pool.query(
    `CREATE INDEX IF NOT EXISTS smartide_maya_sessions_latest
       ON smartide_maya_sessions (project_key, saved_at DESC, session_id)`
  )
}

export class MayaArchive {
  readonly #url: string
  #pool?: pg.Pool
  private ready?: Promise<void>
  private closed = false

  constructor(url: string) {
    this.#url = url.trim()
  }

  private async query<Row extends pg.QueryResultRow>(sql: string, values: (string | number)[]): Promise<Row[]> {
    if (this.closed || !this.#url) throw new Error(UNAVAILABLE)
    let ready: Promise<void> | undefined
    try {
      if (!this.#pool) {
        const pool = new pg.Pool({
          connectionString: this.#url,
          application_name: 'smartide',
          max: 2,
          connectionTimeoutMillis: 3_000,
          idleTimeoutMillis: 10_000,
          statement_timeout: 5_000,
          query_timeout: 6_000
        })
        // pg discards failed idle clients. Never log the driver's connection details.
        pool.on('error', () => undefined)
        this.#pool = pool
      }
      ready = this.ready ??= initialize(this.#pool)
      await ready
      return (await this.#pool.query<Row>(sql, values)).rows
    } catch {
      // Retry setup on the next call, without invalidating a concurrent retry.
      if (this.ready === ready) this.ready = undefined
      throw new Error(UNAVAILABLE)
    }
  }

  async save(projectKey: string, entry: MayaArchiveEntry): Promise<void> {
    const { sessionId, savedAt, data } = entry
    checkSnapshot(savedAt, data)
    await this.query(
      `INSERT INTO smartide_maya_sessions (project_key, session_id, saved_at, data)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (project_key, session_id) DO UPDATE
         SET saved_at = EXCLUDED.saved_at, data = EXCLUDED.data
       WHERE EXCLUDED.saved_at > smartide_maya_sessions.saved_at`,
      [projectKey, sessionId, savedAt, data]
    )
  }

  async latest(projectKey: string): Promise<MayaArchiveEntry | null> {
    const [row] = await this.query<{ session_id: string; saved_at: string; data: string }>(
      `SELECT session_id, saved_at, data FROM smartide_maya_sessions
       WHERE project_key = $1 ORDER BY saved_at DESC, session_id LIMIT 1`,
      [projectKey]
    )
    if (!row) return null
    const savedAt = Number(row.saved_at)
    checkSnapshot(savedAt, row.data)
    return { sessionId: row.session_id, savedAt, data: row.data }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.ready?.catch(() => undefined)
    try {
      await this.#pool?.end()
    } catch {
      throw new Error(UNAVAILABLE)
    }
  }
}
