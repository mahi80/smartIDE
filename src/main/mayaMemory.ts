import { createHash, randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api'
import type {
  MayaArchitectFinding,
  MayaComplianceAction,
  MayaComplianceEntry,
  MayaEpisode,
  MayaEpisodeSeverity,
  MayaFindingSeverity,
  MayaJourneyEvent,
  MayaJourneyStage,
  MayaMemoryStats,
  MayaSemanticMemory
} from '../shared/types'
import type { MayaFindingDraft } from './mayaArchitect.ts'
import { sortFindings, sanitizeMemoryText } from './mayaArchitect.ts'

export const LEGACY_SESSION = '00000000-0000-0000-0000-000000000000'
const MAX_EPISODES_KEPT = 2_000
const MAX_CHECKPOINTS_KEPT = 30
const MAX_EPISODES_PER_ROOT = 60
const MAX_SEMANTIC_PER_ROOT = 120

const ARCHIVE_TABLES = [
  ['maya_episodes', 2, 9, MAX_EPISODES_KEPT],
  ['maya_semantic', 1, 10, MAX_SEMANTIC_PER_ROOT],
  ['maya_findings', 1, 13, 500],
  ['maya_journey', 1, 9, 2000],
  ['maya_compliance_log', 1, 9, 2000],
  ['maya_memory_checkpoints', 1, 10, 1]
] as const

export interface MayaSemanticDraft {
  category: string
  key: string
  text: string
  confidence?: number
}

export interface MayaEpisodeInput {
  sessionId?: string
  root: string
  kind: string
  title: string
  detail: string
  severity?: MayaEpisodeSeverity
  refId?: string | null
  createdAt?: number
  semantic?: MayaSemanticDraft[]
}

export interface MayaSemanticInput {
  root: string
  category: string
  key: string
  text: string
  confidence?: number
  sourceEpisodeId?: string | null
}

export interface MayaFindingUpsertResult {
  findings: MayaArchitectFinding[]
  opened: string[]
  resolved: string[]
  changedKeys: string[]
  changed: boolean
}

export interface MayaJourneyInput {
  root: string
  stage: MayaJourneyStage
  action: string
  title: string
  detail?: string
  severity?: MayaEpisodeSeverity
  refId?: string | null
  createdAt?: number
}

export interface MayaComplianceInput {
  root: string
  checkKey: string
  action: MayaComplianceAction
  severity: MayaFindingSeverity
  title: string
  detail?: string
  recommendation?: string
  createdAt?: number
}

export interface MayaMemoryCheckpointInfo {
  id: string
  root: string
  sessionId: string
  label: string
  reason: string
  episodes: number
  semantics: number
  findings: number
  createdAt: number
}

export interface MayaCheckpointInput {
  root: string
  sessionId: string
  label: string
  reason?: string
  now?: number
}

const SEVERITY_RANK: Record<MayaFindingSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3
}

function normalizeRoot(root: string): string {
  const raw = String(root ?? '').trim()
  if (!raw) return ''
  const resolved = resolve(raw)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function hashId(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function parseJsonArray(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]'))
    if (Array.isArray(parsed)) return parsed.map((item) => String(item))
  } catch {
    // ignore malformed evidence
  }
  return []
}

function rowToFinding(row: Record<string, unknown>): MayaArchitectFinding {
  const severityRaw = String(row.severity ?? 'medium')
  const severity: MayaFindingSeverity =
    severityRaw === 'critical' || severityRaw === 'high' || severityRaw === 'low'
      ? severityRaw
      : 'medium'
  return {
    id: String(row.id ?? ''),
    checkKey: String(row.check_key ?? ''),
    severity,
    title: String(row.title ?? ''),
    detail: String(row.detail ?? ''),
    recommendation: String(row.recommendation ?? ''),
    status: String(row.status ?? 'open') === 'resolved' ? 'resolved' : 'open',
    evidence: parseJsonArray(row.evidence_json),
    mandatory: boolFlag(row.mandatory),
    compliance: boolFlag(row.compliance),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0
  }
}

function boolFlag(value: unknown): boolean {
  return value === true || String(value ?? '').toLowerCase() === 'true'
}

function rowToJourney(row: Record<string, unknown>): MayaJourneyEvent {
  const severityRaw = String(row.severity ?? 'info')
  const severity: MayaEpisodeSeverity =
    severityRaw === 'ok' ||
    severityRaw === 'warn' ||
    severityRaw === 'error' ||
    severityRaw === 'critical'
      ? severityRaw
      : 'info'
  return {
    id: String(row.id ?? ''),
    root: String(row.root ?? ''),
    stage: String(row.stage ?? 'ide') as MayaJourneyStage,
    action: String(row.action ?? 'change'),
    title: String(row.title ?? ''),
    detail: String(row.detail ?? ''),
    severity,
    refId: row.ref_id === null || row.ref_id === undefined ? null : String(row.ref_id),
    createdAt: Number(row.created_at) || 0
  }
}

const COMPLIANCE_ACTIONS = new Set<MayaComplianceAction>([
  'opened',
  'reopened',
  'updated',
  'resolved',
  'cleared'
])

function rowToCompliance(row: Record<string, unknown>): MayaComplianceEntry {
  const severityRaw = String(row.severity ?? 'medium')
  const severity: MayaFindingSeverity =
    severityRaw === 'critical' || severityRaw === 'high' || severityRaw === 'low'
      ? severityRaw
      : 'medium'
  const actionRaw = String(row.action ?? 'opened') as MayaComplianceAction
  return {
    id: String(row.id ?? ''),
    root: String(row.root ?? ''),
    checkKey: String(row.check_key ?? ''),
    action: COMPLIANCE_ACTIONS.has(actionRaw) ? actionRaw : 'opened',
    severity,
    title: String(row.title ?? ''),
    detail: String(row.detail ?? ''),
    recommendation: String(row.recommendation ?? ''),
    createdAt: Number(row.created_at) || 0
  }
}

function rowToEpisode(row: Record<string, unknown>): MayaEpisode {
  const severityRaw = String(row.severity ?? 'info')
  const severity: MayaEpisodeSeverity =
    severityRaw === 'ok' ||
    severityRaw === 'warn' ||
    severityRaw === 'error' ||
    severityRaw === 'critical'
      ? severityRaw
      : 'info'
  return {
    id: String(row.id ?? ''),
    sessionId: String(row.session_id ?? ''),
    root: String(row.root ?? ''),
    kind: String(row.kind ?? ''),
    title: String(row.title ?? ''),
    detail: String(row.detail ?? ''),
    severity,
    refId: row.ref_id === null || row.ref_id === undefined ? null : String(row.ref_id),
    createdAt: Number(row.created_at) || 0
  }
}

function rowToSemantic(row: Record<string, unknown>): MayaSemanticMemory {
  return {
    id: String(row.id ?? ''),
    root: String(row.root ?? ''),
    category: String(row.category ?? ''),
    key: String(row.semantic_key ?? ''),
    text: String(row.text ?? ''),
    confidence: Number(row.confidence) || 0.5,
    hits: Number(row.hits) || 1,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0
  }
}

function rowToCheckpoint(row: Record<string, unknown>): MayaMemoryCheckpointInfo {
  return {
    id: String(row.id ?? ''),
    root: String(row.root ?? ''),
    sessionId: String(row.session_id ?? ''),
    label: String(row.label ?? ''),
    reason: String(row.reason ?? ''),
    episodes: Number(row.episodes) || 0,
    semantics: Number(row.semantics) || 0,
    findings: Number(row.findings) || 0,
    createdAt: Number(row.created_at) || 0
  }
}

function stamp(ts: number): string {
  try {
    return new Date(ts).toISOString().replace('T', ' ').slice(0, 19)
  } catch {
    return String(ts)
  }
}

export class MayaMemoryStore {
  private readonly baseDir: string
  private readonly dbPath: string
  private dbQueue: Promise<void> = Promise.resolve()
  private schemaReady = false

  flush(): Promise<void> {
    return this.dbQueue
  }

  constructor(baseDir: string) {
    this.baseDir = baseDir
    this.dbPath = join(baseDir, 'maya.duckdb')
  }

  private enqueueDb<T>(work: () => Promise<T>): Promise<T> {
    const run = this.dbQueue.then(work, work)
    this.dbQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async withDb<T>(work: (conn: DuckDBConnection) => Promise<T>): Promise<T> {
    return this.enqueueDb(async () => {
      await mkdir(this.baseDir, { recursive: true })
      const instance = await DuckDBInstance.create(this.dbPath)
      let conn: DuckDBConnection | undefined
      try {
        conn = await instance.connect()
        if (!this.schemaReady) {
          await this.ensureSchema(conn)
          this.schemaReady = true
        }
        return await work(conn)
      } finally {
        try {
          conn?.closeSync()
        } catch {
          /* already closed */
        }
        try {
          instance.closeSync()
        } catch {
          /* already closed */
        }
      }
    })
  }

  private async ensureSchema(conn: DuckDBConnection): Promise<void> {
    await conn.run(`CREATE TABLE IF NOT EXISTS maya_sessions (
      root VARCHAR NOT NULL, session_id VARCHAR NOT NULL, saved_at BIGINT NOT NULL,
      PRIMARY KEY (root, session_id)
    )`)
    await conn.run(`CREATE TABLE IF NOT EXISTS maya_episodes (
      id VARCHAR PRIMARY KEY,
      session_id VARCHAR NOT NULL,
      root VARCHAR NOT NULL,
      kind VARCHAR NOT NULL,
      title VARCHAR NOT NULL,
      detail VARCHAR NOT NULL,
      severity VARCHAR NOT NULL,
      ref_id VARCHAR,
      created_at BIGINT NOT NULL
    )`)
    await conn.run(`CREATE TABLE IF NOT EXISTS maya_semantic (
      id VARCHAR PRIMARY KEY,
      root VARCHAR NOT NULL,
      category VARCHAR NOT NULL,
      semantic_key VARCHAR NOT NULL,
      text VARCHAR NOT NULL,
      confidence DOUBLE NOT NULL,
      hits INTEGER NOT NULL,
      source_episode_id VARCHAR,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`)
    await conn.run(`CREATE TABLE IF NOT EXISTS maya_findings (
      id VARCHAR PRIMARY KEY,
      root VARCHAR NOT NULL,
      check_key VARCHAR NOT NULL,
      severity VARCHAR NOT NULL,
      title VARCHAR NOT NULL,
      detail VARCHAR NOT NULL,
      recommendation VARCHAR NOT NULL,
      status VARCHAR NOT NULL,
      evidence_json VARCHAR NOT NULL,
      mandatory BOOLEAN DEFAULT FALSE,
      compliance BOOLEAN DEFAULT FALSE,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`)
    await conn.run('ALTER TABLE maya_findings ADD COLUMN IF NOT EXISTS mandatory BOOLEAN DEFAULT FALSE')
    await conn.run('ALTER TABLE maya_findings ADD COLUMN IF NOT EXISTS compliance BOOLEAN DEFAULT FALSE')
    await conn.run(`CREATE TABLE IF NOT EXISTS maya_journey (
      id VARCHAR PRIMARY KEY,
      root VARCHAR NOT NULL,
      stage VARCHAR NOT NULL,
      action VARCHAR NOT NULL,
      title VARCHAR NOT NULL,
      detail VARCHAR NOT NULL,
      severity VARCHAR NOT NULL,
      ref_id VARCHAR,
      created_at BIGINT NOT NULL
    )`)
    await conn.run(`CREATE TABLE IF NOT EXISTS maya_compliance_log (
      id VARCHAR PRIMARY KEY,
      root VARCHAR NOT NULL,
      check_key VARCHAR NOT NULL,
      action VARCHAR NOT NULL,
      severity VARCHAR NOT NULL,
      title VARCHAR NOT NULL,
      detail VARCHAR NOT NULL,
      recommendation VARCHAR NOT NULL,
      created_at BIGINT NOT NULL
    )`)
    await conn.run(`CREATE TABLE IF NOT EXISTS maya_memory_checkpoints (
      id VARCHAR PRIMARY KEY,
      root VARCHAR NOT NULL,
      session_id VARCHAR NOT NULL,
      label VARCHAR NOT NULL,
      reason VARCHAR NOT NULL,
      state_json VARCHAR NOT NULL,
      episodes INTEGER NOT NULL,
      semantics INTEGER NOT NULL,
      findings INTEGER NOT NULL,
      created_at BIGINT NOT NULL
    )`)
  }

  async sessionHistory(rootInput: string): Promise<{ sessionId: string; savedAt: number }[]> {
    const root = normalizeRoot(rootInput)
    return this.withDb(async (conn) => {
      const result = await conn.runAndReadAll(
        `SELECT session_id, saved_at FROM maya_sessions WHERE root = ? ORDER BY saved_at DESC`, [root]
      )
      const sessions = result.getRowObjects().map((row) => ({
        sessionId: String(row.session_id), savedAt: Number(row.saved_at)
      }))
      if (!sessions.length) {
        const legacy = await conn.runAndReadAll(
          `SELECT max(created_at) AS last_at FROM (
             SELECT created_at FROM maya_memory_checkpoints WHERE root = ?
             UNION ALL SELECT created_at FROM maya_episodes WHERE root = ?
             UNION ALL SELECT created_at FROM maya_journey WHERE root = ?
             UNION ALL SELECT created_at FROM maya_semantic WHERE root = ?
             UNION ALL SELECT created_at FROM maya_compliance_log WHERE root = ?
             UNION ALL SELECT created_at FROM maya_findings WHERE root = ?
           )`, Array(6).fill(root)
        )
        const savedAt = Number(legacy.getRowObjects()[0]?.last_at)
        if (savedAt) {
          await conn.run('INSERT INTO maya_sessions VALUES (?, ?, ?)', [root, LEGACY_SESSION, savedAt])
          sessions.push({ sessionId: LEGACY_SESSION, savedAt })
        }
      }
      return sessions
    })
  }

  async indexSession(root: string, sessionId: string, savedAt: number): Promise<void> {
    await this.withDb(async (conn) => {
      await conn.run('INSERT OR REPLACE INTO maya_sessions VALUES (?, ?, ?)',
        [normalizeRoot(root), sessionId, savedAt])
    })
  }

  async exportSession(root: string): Promise<string> {
    return this.withDb(async (conn) => {
      const snapshot: Record<string, unknown> = {}
      for (const [table, , , limit] of ARCHIVE_TABLES) {
        const columns = table === 'maya_findings'
          ? 'id, root, check_key, severity, title, detail, recommendation, status, evidence_json, mandatory, compliance, created_at, updated_at'
          : '*'
        const result = await conn.runAndReadAll(
          `SELECT ${columns} FROM ${table} WHERE root = ? ORDER BY created_at DESC LIMIT ?`,
          [normalizeRoot(root), limit]
        )
        snapshot[table] = result.getRows()
      }
      return JSON.stringify(snapshot, (_, value) => typeof value === 'bigint' ? Number(value) : value)
    })
  }

  async restoreSession(root: string, data: string): Promise<void> {
    const snapshot = JSON.parse(data)
    const key = normalizeRoot(root)
    await this.withDb(async (conn) => {
      await conn.run('BEGIN TRANSACTION')
      try {
        for (const [table, rootIndex, width, limit] of ARCHIVE_TABLES) {
          const rows = snapshot[table]
          if (!Array.isArray(rows) || rows.length > limit || rows.some((row) =>
            !Array.isArray(row) || row.length !== width || row[rootIndex] !== key ||
            row.some((value) => value !== null && !['string', 'number', 'boolean'].includes(typeof value))
          )) throw new Error('Invalid Maya archive.')
          const tuple = `(${Array(width).fill('?').join(',')})`
          for (let i = 0; i < rows.length; i += 100) {
            const batch = rows.slice(i, i + 100)
            await conn.run(`INSERT INTO ${table} VALUES ${batch.map(() => tuple).join(',')}`, batch.flat())
          }
        }
        await conn.run('COMMIT')
      } catch (error) {
        await conn.run('ROLLBACK')
        throw error
      }
    })
  }

  private async writeSemantic(
    conn: DuckDBConnection,
    input: MayaSemanticInput,
    now: number
  ): Promise<MayaSemanticMemory> {
    const root = normalizeRoot(input.root)
    const category = sanitizeMemoryText(input.category, 40).toLowerCase() || 'general'
    const key = sanitizeMemoryText(input.key, 120) || 'note'
    const text = sanitizeMemoryText(input.text, 600) || '(empty)'
    const confidence = Math.min(1, Math.max(0, Number(input.confidence ?? 0.7) || 0.7))
    const sourceEpisodeId = input.sourceEpisodeId ? String(input.sourceEpisodeId) : null
    const id = `sem_${hashId(`${root}|${category}|${key}`)}`
    const existing = (
      await conn.runAndReadAll('SELECT * FROM maya_semantic WHERE id = ?', [id])
    ).getRowObjects() as Array<Record<string, unknown>>
    if (existing.length) {
      const previous = rowToSemantic(existing[0])
      await conn.run(
        'UPDATE maya_semantic SET text = ?, confidence = ?, hits = ?, source_episode_id = ?, updated_at = ? WHERE id = ?',
        [text, Math.max(previous.confidence, confidence), previous.hits + 1, sourceEpisodeId ?? null, now, id]
      )
      return {
        ...previous,
        text,
        confidence: Math.max(previous.confidence, confidence),
        hits: previous.hits + 1,
        updatedAt: now
      }
    }
    await conn.run(
      'INSERT INTO maya_semantic (id, root, category, semantic_key, text, confidence, hits, source_episode_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, root, category, key, text, confidence, 1, sourceEpisodeId, now, now]
    )
    return {
      id,
      root,
      category,
      key,
      text,
      confidence,
      hits: 1,
      createdAt: now,
      updatedAt: now
    }
  }

  async recordEpisode(input: MayaEpisodeInput): Promise<MayaEpisode> {
    const root = normalizeRoot(input.root)
    if (!root) throw new Error('Maya memory episodes require a workspace root.')
    const now = Number(input.createdAt) || Date.now()
    const episode: MayaEpisode = {
      id: newId('ep'),
      sessionId: sanitizeMemoryText(input.sessionId, 80) || 'session',
      root,
      kind: sanitizeMemoryText(input.kind, 60) || 'event',
      title: sanitizeMemoryText(input.title, 160) || '(untitled event)',
      detail: sanitizeMemoryText(input.detail, 600),
      severity: input.severity ?? 'info',
      refId: input.refId ? sanitizeMemoryText(input.refId, 120) : null,
      createdAt: now
    }
    const semantic = (input.semantic ?? [])
      .map((draft) => ({
        ...draft,
        category: sanitizeMemoryText(draft.category, 40).toLowerCase() || 'general',
        key: sanitizeMemoryText(draft.key, 120),
        text: sanitizeMemoryText(draft.text, 600)
      }))
      .filter((draft) => draft.key && draft.text)
    await this.withDb(async (conn) => {
      await conn.run('BEGIN TRANSACTION')
      try {
        await conn.run(
          'INSERT INTO maya_episodes (id, session_id, root, kind, title, detail, severity, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            episode.id,
            episode.sessionId,
            episode.root,
            episode.kind,
            episode.title,
            episode.detail,
            episode.severity,
            episode.refId ?? null,
            episode.createdAt
          ]
        )
        for (const draft of semantic) {
          await this.writeSemantic(
            conn,
            {
              root,
              category: draft.category,
              key: draft.key,
              text: draft.text,
              confidence: draft.confidence,
              sourceEpisodeId: episode.id
            },
            now
          )
        }
        const countRows = (
          await conn.runAndReadAll('SELECT COUNT(*) AS n FROM maya_episodes WHERE root = ?', [root])
        ).getRowObjects() as Array<Record<string, unknown>>
        const total = Number(countRows[0]?.n ?? 0)
        if (total > MAX_EPISODES_KEPT) {
          const stale = (
            await conn.runAndReadAll(
              'SELECT id FROM maya_episodes WHERE root = ? ORDER BY created_at ASC LIMIT ?',
              [root, total - MAX_EPISODES_KEPT]
            )
          ).getRowObjects() as Array<Record<string, unknown>>
          for (const row of stale) {
            await conn.run('DELETE FROM maya_episodes WHERE id = ?', [String(row.id ?? '')])
          }
        }
        await conn.run('COMMIT')
      } catch (error) {
        await conn.run('ROLLBACK').catch(() => undefined)
        throw error
      }
    })
    return episode
  }

  async recordJourney(input: MayaJourneyInput): Promise<MayaJourneyEvent> {
    const root = normalizeRoot(input.root)
    if (!root) throw new Error('Maya journey events require a workspace root.')
    const now = Number(input.createdAt) || Date.now()
    const stageRaw = String(input.stage ?? 'ide') as MayaJourneyStage
    const stage: MayaJourneyStage = (
      ['design', 'plan', 'acceptance', 'ide', 'run', 'memory', 'review', 'compliance', 'chat'] as const
    ).includes(stageRaw)
      ? stageRaw
      : 'ide'
    const severityRaw = input.severity ?? 'info'
    const severity: MayaEpisodeSeverity =
      severityRaw === 'ok' ||
      severityRaw === 'warn' ||
      severityRaw === 'error' ||
      severityRaw === 'critical'
        ? severityRaw
        : 'info'
    const event: MayaJourneyEvent = {
      id: newId('jrn'),
      root,
      stage,
      action: sanitizeMemoryText(input.action, 60).toLowerCase().replace(/\s+/g, '-') || 'change',
      title: sanitizeMemoryText(input.title, 160) || '(change)',
      detail: sanitizeMemoryText(input.detail, 600),
      severity,
      refId: input.refId ? sanitizeMemoryText(input.refId, 120) : null,
      createdAt: now
    }
    await this.withDb(async (conn) => {
      await conn.run(
        'INSERT INTO maya_journey (id, root, stage, action, title, detail, severity, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          event.id,
          event.root,
          event.stage,
          event.action,
          event.title,
          event.detail,
          event.severity,
          event.refId ?? null,
          event.createdAt
        ]
      )
    })
    return event
  }

  async listJourney(rootInput?: string | null, limit = 80): Promise<MayaJourneyEvent[]> {
    const root = rootInput ? normalizeRoot(rootInput) : ''
    const cap = Math.max(1, Math.min(500, Math.floor(limit) || 80))
    const rows = await this.withDb(async (conn) => {
      const sql = root
        ? 'SELECT * FROM maya_journey WHERE root = ? ORDER BY created_at DESC, id DESC LIMIT ?'
        : 'SELECT * FROM maya_journey ORDER BY created_at DESC, id DESC LIMIT ?'
      return (
        await conn.runAndReadAll(sql, root ? [root, cap] : [cap])
      ).getRowObjects() as Array<Record<string, unknown>>
    })
    return rows.map(rowToJourney)
  }

  private async writeCompliance(
    conn: DuckDBConnection,
    input: MayaComplianceInput,
    now: number
  ): Promise<MayaComplianceEntry> {
    const root = normalizeRoot(input.root)
    const severity: MayaFindingSeverity =
      input.severity === 'critical' || input.severity === 'high' || input.severity === 'low'
        ? input.severity
        : 'medium'
    const action = COMPLIANCE_ACTIONS.has(input.action) ? input.action : 'opened'
    const entry: MayaComplianceEntry = {
      id: newId('cmp'),
      root,
      checkKey: sanitizeMemoryText(input.checkKey, 160) || 'compliance',
      action,
      severity,
      title: sanitizeMemoryText(input.title, 160) || 'Compliance issue',
      detail: sanitizeMemoryText(input.detail, 600),
      recommendation: sanitizeMemoryText(input.recommendation, 400),
      createdAt: Number(input.createdAt) || now
    }
    await conn.run(
      'INSERT INTO maya_compliance_log (id, root, check_key, action, severity, title, detail, recommendation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        entry.id,
        entry.root,
        entry.checkKey,
        entry.action,
        entry.severity,
        entry.title,
        entry.detail,
        entry.recommendation,
        entry.createdAt
      ]
    )
    return entry
  }

  async recordCompliance(input: MayaComplianceInput): Promise<MayaComplianceEntry> {
    const root = normalizeRoot(input.root)
    if (!root) throw new Error('Maya compliance log entries require a workspace root.')
    const now = Number(input.createdAt) || Date.now()
    return this.withDb((conn) => this.writeCompliance(conn, { ...input, root }, now))
  }

  async listCompliance(rootInput?: string | null, limit = 40): Promise<MayaComplianceEntry[]> {
    const root = rootInput ? normalizeRoot(rootInput) : ''
    const cap = Math.max(1, Math.min(500, Math.floor(limit) || 40))
    const rows = await this.withDb(async (conn) => {
      const sql = root
        ? 'SELECT * FROM maya_compliance_log WHERE root = ? ORDER BY created_at DESC, id DESC LIMIT ?'
        : 'SELECT * FROM maya_compliance_log ORDER BY created_at DESC, id DESC LIMIT ?'
      return (
        await conn.runAndReadAll(sql, root ? [root, cap] : [cap])
      ).getRowObjects() as Array<Record<string, unknown>>
    })
    return rows.map(rowToCompliance)
  }

  async rememberSemantic(input: MayaSemanticInput): Promise<MayaSemanticMemory> {
    const root = normalizeRoot(input.root)
    if (!root) throw new Error('Maya semantic memory requires a workspace root.')
    const now = Date.now()
    return this.withDb(async (conn) => {
      const stored = await this.writeSemantic(
        conn,
        {
          root,
          category: input.category,
          key: input.key,
          text: input.text,
          confidence: input.confidence,
          sourceEpisodeId: input.sourceEpisodeId
        },
        now
      )
      await this.pruneSemantics(conn, root)
      return stored
    })
  }

  private async pruneSemantics(conn: DuckDBConnection, root: string): Promise<void> {
    const rows = (
      await conn.runAndReadAll(
        'SELECT id FROM maya_semantic WHERE root = ? ORDER BY updated_at DESC, hits DESC OFFSET ?',
        [root, MAX_SEMANTIC_PER_ROOT]
      )
    ).getRowObjects() as Array<Record<string, unknown>>
    for (const row of rows) {
      await conn.run('DELETE FROM maya_semantic WHERE id = ?', [String(row.id ?? '')])
    }
  }

  async upsertFindings(
    rootInput: string,
    drafts: ReadonlyArray<MayaFindingDraft>,
    now = Date.now()
  ): Promise<MayaFindingUpsertResult> {
    const root = normalizeRoot(rootInput)
    if (!root) {
      return { findings: [], opened: [], resolved: [], changedKeys: [], changed: false }
    }
    const uniqueDrafts = new Map<string, MayaFindingDraft>()
    for (const draft of drafts) {
      if (!draft?.checkKey) continue
      uniqueDrafts.set(String(draft.checkKey), draft)
    }
    return this.withDb(async (conn) => {
      const existingRows = (
        await conn.runAndReadAll('SELECT * FROM maya_findings WHERE root = ?', [root])
      ).getRowObjects() as Array<Record<string, unknown>>
      const existing = new Map<string, MayaArchitectFinding>()
      for (const row of existingRows) {
        const finding = rowToFinding(row)
        existing.set(finding.checkKey, finding)
      }
      const opened: string[] = []
      const resolved: string[] = []
      const changedKeys: string[] = []
      let changed = false
      const openFindings: MayaArchitectFinding[] = []
      await conn.run('BEGIN TRANSACTION')
      try {
        for (const [checkKey, draft] of uniqueDrafts) {
          const id = `find_${hashId(`${root}|${checkKey}`)}`
          const previous = existing.get(checkKey)
          const severity: MayaFindingSeverity =
            draft.severity === 'critical' ||
            draft.severity === 'high' ||
            draft.severity === 'medium' ||
            draft.severity === 'low'
              ? draft.severity
              : 'medium'
          const mandatory = draft.mandatory === true
          const compliance = draft.compliance === true
          const title = sanitizeMemoryText(draft.title, 160) || checkKey
          const detail = sanitizeMemoryText(draft.detail, 600)
          const recommendation = sanitizeMemoryText(draft.recommendation, 400)
          const evidence = (draft.evidence ?? [])
            .map((item) => sanitizeMemoryText(item, 200))
            .filter(Boolean)
            .slice(0, 20)
          const evidenceJson = JSON.stringify(evidence)
          const createdAt = previous?.createdAt ?? now
          if (!previous) {
            await conn.run(
              'INSERT INTO maya_findings (id, root, check_key, severity, title, detail, recommendation, status, evidence_json, mandatory, compliance, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [
                id,
                root,
                checkKey,
                severity,
                title,
                detail,
                recommendation,
                'open',
                evidenceJson,
                mandatory,
                compliance,
                createdAt,
                now
              ]
            )
            opened.push(checkKey)
            changed = true
            if (compliance) {
              await this.writeCompliance(
                conn,
                {
                  root,
                  checkKey,
                  action: 'opened',
                  severity,
                  title,
                  detail,
                  recommendation,
                  createdAt: now
                },
                now
              )
            }
          } else {
            const wasOpen = previous.status === 'open'
            if (!wasOpen) opened.push(checkKey)
            const differs = differsSafe(
              previous,
              severity,
              title,
              detail,
              recommendation,
              evidenceJson,
              mandatory,
              compliance
            )
            if (differs) changed = true
            if (wasOpen && differs) changedKeys.push(checkKey)
            const updatedAt = differs ? now : previous.updatedAt
            await conn.run(
              'UPDATE maya_findings SET severity = ?, title = ?, detail = ?, recommendation = ?, status = ?, evidence_json = ?, mandatory = ?, compliance = ?, updated_at = ? WHERE id = ?',
              [
                severity,
                title,
                detail,
                recommendation,
                'open',
                evidenceJson,
                mandatory,
                compliance,
                updatedAt,
                id
              ]
            )
            const previousCompliance = previous.compliance === true
            if (!wasOpen) {
              if (compliance) {
                await this.writeCompliance(
                  conn,
                  {
                    root,
                    checkKey,
                    action: 'reopened',
                    severity,
                    title,
                    detail,
                    recommendation,
                    createdAt: now
                  },
                  now
                )
              } else if (previousCompliance) {
                await this.writeCompliance(
                  conn,
                  {
                    root,
                    checkKey,
                    action: 'cleared',
                    severity,
                    title,
                    detail: 'The finding was reopened without a compliance flag.',
                    recommendation,
                    createdAt: now
                  },
                  now
                )
              }
            } else if (differs) {
              if (compliance) {
                await this.writeCompliance(
                  conn,
                  {
                    root,
                    checkKey,
                    action: previousCompliance ? 'updated' : 'opened',
                    severity,
                    title,
                    detail,
                    recommendation,
                    createdAt: now
                  },
                  now
                )
              } else if (previousCompliance) {
                await this.writeCompliance(
                  conn,
                  {
                    root,
                    checkKey,
                    action: 'cleared',
                    severity,
                    title,
                    detail: 'This finding is no longer flagged as compliance-sensitive.',
                    recommendation,
                    createdAt: now
                  },
                  now
                )
              }
            }
          }
          const previousForTimestamp = existing.get(checkKey)
          const timestampChanged =
            !previousForTimestamp ||
            differsSafe(
              previousForTimestamp,
              severity,
              title,
              detail,
              recommendation,
              evidenceJson,
              mandatory,
              compliance
            )
          openFindings.push({
            id,
            checkKey,
            severity,
            title,
            detail,
            recommendation,
            status: 'open',
            evidence,
            mandatory,
            compliance,
            createdAt,
            updatedAt: timestampChanged ? now : (previousForTimestamp?.updatedAt ?? now)
          })
        }
        for (const previous of existing.values()) {
          if (previous.status === 'open' && !uniqueDrafts.has(previous.checkKey)) {
            await conn.run('UPDATE maya_findings SET status = ?, updated_at = ? WHERE id = ?', [
              'resolved',
              now,
              previous.id
            ])
            resolved.push(previous.checkKey)
            changed = true
            if (previous.compliance === true) {
              await this.writeCompliance(
                conn,
                {
                  root,
                  checkKey: previous.checkKey,
                  action: 'resolved',
                  severity: previous.severity,
                  title: previous.title,
                  detail: previous.detail,
                  recommendation: previous.recommendation,
                  createdAt: now
                },
                now
              )
            }
          }
        }
        await conn.run('COMMIT')
      } catch (error) {
        await conn.run('ROLLBACK').catch(() => undefined)
        throw error
      }
      openFindings.sort((a, b) => {
        const rank = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
        return rank !== 0 ? rank : a.checkKey.localeCompare(b.checkKey)
      })
      return { findings: sortFindings(openFindings), opened, resolved, changedKeys, changed }
    })
  }

  async listFindings(rootInput?: string | null, includeResolved = false): Promise<MayaArchitectFinding[]> {
    const root = rootInput ? normalizeRoot(rootInput) : ''
    const rows = await this.withDb(async (conn) => {
      const sql = root
        ? `SELECT * FROM maya_findings WHERE root = ?${includeResolved ? '' : " AND status = 'open'"} ORDER BY updated_at DESC`
        : `SELECT * FROM maya_findings${includeResolved ? '' : " WHERE status = 'open'"} ORDER BY updated_at DESC`
      return (
        await conn.runAndReadAll(sql, root ? [root] : [])
      ).getRowObjects() as Array<Record<string, unknown>>
    })
    return rows.map(rowToFinding)
  }

  async recentEpisodes(rootInput?: string | null, limit = 12): Promise<MayaEpisode[]> {
    const root = rootInput ? normalizeRoot(rootInput) : ''
    const cap = Math.max(1, Math.min(200, Math.floor(limit) || 12))
    const rows = await this.withDb(async (conn) => {
      const sql = root
        ? 'SELECT * FROM maya_episodes WHERE root = ? ORDER BY created_at DESC LIMIT ?'
        : 'SELECT * FROM maya_episodes ORDER BY created_at DESC LIMIT ?'
      return (
        await conn.runAndReadAll(sql, root ? [root, cap] : [cap])
      ).getRowObjects() as Array<Record<string, unknown>>
    })
    return rows.map(rowToEpisode)
  }

  async listSemantics(rootInput?: string | null, limit = 40): Promise<MayaSemanticMemory[]> {
    const root = rootInput ? normalizeRoot(rootInput) : ''
    const cap = Math.max(1, Math.min(300, Math.floor(limit) || 40))
    const rows = await this.withDb(async (conn) => {
      const sql = root
        ? 'SELECT * FROM maya_semantic WHERE root = ? ORDER BY updated_at DESC, hits DESC LIMIT ?'
        : 'SELECT * FROM maya_semantic ORDER BY updated_at DESC, hits DESC LIMIT ?'
      return (
        await conn.runAndReadAll(sql, root ? [root, cap] : [cap])
      ).getRowObjects() as Array<Record<string, unknown>>
    })
    return rows.map(rowToSemantic)
  }

  async saveCheckpoint(input: MayaCheckpointInput): Promise<MayaMemoryCheckpointInfo> {
    const root = normalizeRoot(input.root)
    if (!root) throw new Error('Maya memory checkpoint requires a workspace root.')
    const now = Number(input.now) || Date.now()
    const label = sanitizeMemoryText(input.label, 120) || 'Memory checkpoint'
    const reason = sanitizeMemoryText(input.reason, 200)
    const sessionId = sanitizeMemoryText(input.sessionId, 80) || 'session'
    const info = await this.withDb(async (conn) => {
      const episodes = (
        await conn.runAndReadAll(
          'SELECT * FROM maya_episodes WHERE root = ? ORDER BY created_at DESC LIMIT ?',
          [root, MAX_EPISODES_PER_ROOT]
        )
      ).getRowObjects() as Array<Record<string, unknown>>
      const semantics = (
        await conn.runAndReadAll(
          'SELECT * FROM maya_semantic WHERE root = ? ORDER BY updated_at DESC, hits DESC LIMIT ?',
          [root, MAX_SEMANTIC_PER_ROOT]
        )
      ).getRowObjects() as Array<Record<string, unknown>>
      const findingRows = (
        await conn.runAndReadAll(
          "SELECT * FROM maya_findings WHERE root = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 80",
          [root]
        )
      ).getRowObjects() as Array<Record<string, unknown>>
      const journeyRows = (
        await conn.runAndReadAll(
          'SELECT * FROM maya_journey WHERE root = ? ORDER BY created_at DESC LIMIT 60',
          [root]
        )
      ).getRowObjects() as Array<Record<string, unknown>>
      const complianceRows = (
        await conn.runAndReadAll(
          'SELECT * FROM maya_compliance_log WHERE root = ? ORDER BY created_at DESC LIMIT 60',
          [root]
        )
      ).getRowObjects() as Array<Record<string, unknown>>
      const counts = (
        await conn.runAndReadAll(
          `SELECT
            (SELECT COUNT(*) FROM maya_episodes WHERE root = ?) AS episodes,
            (SELECT COUNT(*) FROM maya_semantic WHERE root = ?) AS semantics,
            (SELECT COUNT(*) FROM maya_findings WHERE root = ? AND status = 'open') AS findings,
            (SELECT COUNT(*) FROM maya_journey WHERE root = ?) AS journey,
            (SELECT COUNT(*) FROM maya_compliance_log WHERE root = ?) AS compliance`,
          [root, root, root, root, root]
        )
      ).getRowObjects() as Array<Record<string, unknown>>
      const episodeCount = Number(counts[0]?.episodes ?? 0)
      const semanticCount = Number(counts[0]?.semantics ?? 0)
      const findingCount = Number(counts[0]?.findings ?? 0)
      const journeyCount = Number(counts[0]?.journey ?? 0)
      const complianceCount = Number(counts[0]?.compliance ?? 0)
      const id = newId('mcp')
      const state = {
        version: 2,
        root,
        sessionId,
        label,
        reason,
        createdAt: now,
        counts: {
          episodes: episodeCount,
          semantics: semanticCount,
          findings: findingCount,
          journey: journeyCount,
          compliance: complianceCount
        },
        episodes: episodes.map(rowToEpisode),
        semantic: semantics.map(rowToSemantic),
        findings: findingRows.map(rowToFinding),
        journey: journeyRows.map(rowToJourney),
        compliance: complianceRows.map(rowToCompliance)
      }
      const stateJson = JSON.stringify(state)
      await conn.run(
        'INSERT INTO maya_memory_checkpoints (id, root, session_id, label, reason, state_json, episodes, semantics, findings, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [id, root, sessionId, label, reason, stateJson, episodeCount, semanticCount, findingCount, now]
      )
      const stale = (
        await conn.runAndReadAll(
          'SELECT id FROM maya_memory_checkpoints WHERE root = ? ORDER BY created_at DESC OFFSET ?',
          [root, MAX_CHECKPOINTS_KEPT]
        )
      ).getRowObjects() as Array<Record<string, unknown>>
      for (const row of stale) {
        await conn.run('DELETE FROM maya_memory_checkpoints WHERE id = ?', [String(row.id ?? '')])
      }
      return {
        id,
        root,
        sessionId,
        label,
        reason,
        episodes: episodeCount,
        semantics: semanticCount,
        findings: findingCount,
        createdAt: now
      }
    })
    return info
  }

  async listCheckpoints(rootInput?: string | null, limit = 20): Promise<MayaMemoryCheckpointInfo[]> {
    const root = rootInput ? normalizeRoot(rootInput) : ''
    const cap = Math.max(1, Math.min(100, Math.floor(limit) || 20))
    const rows = await this.withDb(async (conn) => {
      const sql = root
        ? 'SELECT id, root, session_id, label, reason, episodes, semantics, findings, created_at FROM maya_memory_checkpoints WHERE root = ? ORDER BY created_at DESC LIMIT ?'
        : 'SELECT id, root, session_id, label, reason, episodes, semantics, findings, created_at FROM maya_memory_checkpoints ORDER BY created_at DESC LIMIT ?'
      return (
        await conn.runAndReadAll(sql, root ? [root, cap] : [cap])
      ).getRowObjects() as Array<Record<string, unknown>>
    })
    return rows.map(rowToCheckpoint)
  }

  async stats(rootInput?: string | null): Promise<MayaMemoryStats> {
    const root = rootInput ? normalizeRoot(rootInput) : ''
    const rows = await this.withDb(async (conn) => {
      const params: string[] = []
      const where = (column: string): string => {
        if (!root) return ''
        params.push(root)
        return ` WHERE ${column} = ?`
      }
      const combined = await conn.runAndReadAll(
        `SELECT
          (SELECT COUNT(*) FROM maya_episodes${where('root')}) AS episodes,
          (SELECT MAX(created_at) FROM maya_episodes${where('root')}) AS last_episode_at,
          (SELECT COUNT(*) FROM maya_semantic${where('root')}) AS semantic,
          (SELECT COUNT(*) FROM maya_findings${where('root')}${root ? ' AND' : ' WHERE'} status = 'open') AS open_findings,
          (SELECT COUNT(*) FROM maya_memory_checkpoints${where('root')}) AS checkpoints,
          (SELECT MAX(created_at) FROM maya_memory_checkpoints${where('root')}) AS last_checkpoint_at,
          (SELECT COUNT(*) FROM maya_journey${where('root')}) AS journey,
          (SELECT MAX(created_at) FROM maya_journey${where('root')}) AS last_journey_at,
          (SELECT COUNT(*) FROM maya_compliance_log${where('root')}) AS compliance,
          (SELECT MAX(created_at) FROM maya_compliance_log${where('root')}) AS last_compliance_at`,
        params
      )
      const latest = await conn.runAndReadAll(
        `SELECT label, created_at FROM maya_memory_checkpoints${where('root')} ORDER BY created_at DESC LIMIT 1`,
        root ? [root] : []
      )
      const row = (combined.getRowObjects() as Array<Record<string, unknown>>)[0] ?? {}
      const latestRow = (latest.getRowObjects() as Array<Record<string, unknown>>)[0] ?? null
      return { row, latestRow }
    })
    const row = rows.row
    return {
      episodes: Number(row.episodes ?? 0),
      semantic: Number(row.semantic ?? 0),
      openFindings: Number(row.open_findings ?? 0),
      checkpoints: Number(row.checkpoints ?? 0),
      journey: Number(row.journey ?? 0),
      compliance: Number(row.compliance ?? 0),
      lastEpisodeAt: numberOrNull(row.last_episode_at),
      lastCheckpointAt: numberOrNull(row.last_checkpoint_at),
      lastCheckpointLabel: rows.latestRow ? String(rows.latestRow.label ?? '') || null : null,
      lastJourneyAt: numberOrNull(row.last_journey_at),
      lastComplianceAt: numberOrNull(row.last_compliance_at)
    }
  }

  async buildContext(rootInput?: string | null, maxChars = 3_200): Promise<string> {
    if (!rootInput?.trim()) return ''
    const root = rootInput
    const [episodes, semantics, findings, journey, compliance, stats] = await Promise.all([
      this.recentEpisodes(root, 10),
      this.listSemantics(root, 12),
      this.listFindings(root, false),
      this.listJourney(root, 12),
      this.listCompliance(root, 8),
      this.stats(root)
    ])
    const lines: string[] = []
    const memory =
      stats.episodes > 0 || stats.semantic > 0 || stats.openFindings > 0 || stats.checkpoints > 0 ||
      stats.journey > 0 || stats.compliance > 0
        ? `DuckDB memory totals: ${stats.episodes} episode(s), ${stats.semantic} semantic fact(s), ${stats.openFindings} open finding(s), ${stats.checkpoints} checkpoint(s).`
        : 'DuckDB memory is empty for this workspace so far.'
    lines.push(memory)
    if (stats.lastCheckpointAt) {
      lines.push(
        `Latest memory checkpoint: "${stats.lastCheckpointLabel ?? 'Memory checkpoint'}" at ${stamp(stats.lastCheckpointAt)}.`
      )
    }
    if (stats.journey > 0) {
      lines.push(
        `Journey log: ${stats.journey} event(s) tracked across design, plan, acceptance and IDE.`
      )
    }
    if (stats.compliance > 0) {
      lines.push(`Compliance log: ${stats.compliance} entry(ies) recorded.`)
    }
    if (episodes.length) {
      lines.push('Episodic memory (newest first):')
      for (const episode of episodes.slice().reverse()) {
        const detail = episode.detail ? ` — ${episode.detail}` : ''
        lines.push(
          `- [${stamp(episode.createdAt)}] (${episode.severity}) ${episode.kind}: ${episode.title}${detail}`
        )
      }
    }
    if (semantics.length) {
      lines.push('Semantic memory (learned facts):')
      for (const semantic of semantics) {
        lines.push(
          `- [${semantic.category}] ${semantic.key}: ${semantic.text} (confidence ${semantic.confidence.toFixed(2)}, seen ${semantic.hits}x)`
        )
      }
    }
    const open = sortFindings(findings.filter((finding) => finding.status === 'open'))
    if (open.length) {
      lines.push('Open tech-architect findings:')
      for (const finding of open) {
        const flags = `${finding.mandatory === true ? ', MANDATORY' : ''}${finding.compliance === true ? ', COMPLIANCE' : ''}`
        lines.push(
          `- (${finding.severity}${flags}) ${finding.title}${finding.detail ? ` — ${finding.detail}` : ''}${finding.recommendation ? ` | Fix: ${finding.recommendation}` : ''}`
        )
      }
    }
    if (journey.length) {
      lines.push('Journey (oldest to newest):')
      for (const event of journey.slice().reverse()) {
        const detail = event.detail ? ` — ${event.detail}` : ''
        lines.push(
          `- [${stamp(event.createdAt)}] ${event.stage}/${event.action}: ${event.title}${detail}`
        )
      }
    }
    if (compliance.length) {
      lines.push('Compliance log (newest first):')
      for (const entry of compliance) {
        const detail = entry.detail ? ` — ${entry.detail}` : ''
        lines.push(
          `- [${stamp(entry.createdAt)}] ${entry.action} (${entry.severity}) ${entry.title}${detail}`
        )
      }
    }
    const text = lines.join('\n').trim()
    if (text.length <= maxChars) return text
    return `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
  }
}

function differsSafe(
  previous: MayaArchitectFinding | undefined,
  severity: MayaFindingSeverity,
  title: string,
  detail: string,
  recommendation: string,
  evidenceJson: string,
  mandatory: boolean,
  compliance: boolean
): boolean {
  if (!previous) return true
  return (
    previous.status !== 'open' ||
    previous.severity !== severity ||
    previous.title !== title ||
    previous.detail !== detail ||
    previous.recommendation !== recommendation ||
    JSON.stringify(previous.evidence) !== evidenceJson ||
    (previous.mandatory === true) !== mandatory ||
    (previous.compliance === true) !== compliance
  )
}
