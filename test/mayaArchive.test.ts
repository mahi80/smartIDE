import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test, type TestContext } from 'node:test'
import pg from 'pg'
import { MayaArchive } from '../src/main/mayaArchive.ts'

const URL = 'postgres://maya:private-password@archive.invalid/smartide'
const KEY = 'a'.repeat(64)
const ENTRY = {
  sessionId: '353e1eac-25a0-49f2-a76a-2cfa79dcbad0',
  savedAt: 1_800_000_000_001,
  data: `{ "text": "Maya's $1 snapshot" }`
}

function isUnavailable(error: unknown): boolean {
  return error instanceof Error && error.message === 'Maya archive unavailable' && error.cause === undefined
}

function fakePg(t: TestContext) {
  const configs: pg.PoolConfig[] = []
  const calls: { sql: string; values: unknown[] }[] = []
  const pool = Object.assign(new EventEmitter(), {
    configs,
    calls,
    rows: [] as { session_id: string; saved_at: string; data: string }[],
    failNext: '',
    ends: 0,
    async query(text: string, values: unknown[] = []) {
      const sql = text.replace(/\s+/g, ' ').trim()
      calls.push({ sql, values })
      if (this.failNext && sql.startsWith(this.failNext)) {
        this.failNext = ''
        throw new Error(`Driver failure: ${URL} ${ENTRY.data}`)
      }
      return { rows: this.rows }
    },
    async end() {
      this.ends++
      if (this.failNext === 'end') throw new Error(URL)
    }
  })
  t.mock.method(pg, 'Pool', function (config: pg.PoolConfig) {
    configs.push(config)
    return pool
  })
  return pool
}

test('Maya archive initializes once on concurrent first use and handles idle errors and shutdown', async (t) => {
  const pool = fakePg(t)
  const archive = new MayaArchive(URL)
  assert.equal(pool.configs.length, 0)
  assert.deepEqual(await Promise.all([archive.latest(KEY), archive.latest(KEY)]), [null, null])
  assert.equal(pool.configs.length, 1)
  const [config] = pool.configs
  assert.equal(config.connectionString, URL)
  for (const timeout of [config.connectionTimeoutMillis, config.idleTimeoutMillis, config.query_timeout, config.statement_timeout]) {
    assert.ok(typeof timeout === 'number' && timeout > 0 && timeout <= 10_000)
  }
  const ddl = pool.calls.filter(({ sql }) => sql.startsWith('CREATE TABLE'))
  assert.equal(ddl.length, 1)
  assert.match(ddl[0].sql, /IF NOT EXISTS smartide_maya_sessions/)
  assert.match(ddl[0].sql, /PRIMARY KEY \(project_key, session_id\)/)
  assert.match(ddl[0].sql, /data text NOT NULL CHECK \(octet_length\(data\) <= 16777216\)/)
  pool.emit('error', new Error(URL))
  assert.equal(await archive.latest(KEY), null)
  await archive.close()
  await archive.close()
  assert.equal(pool.ends, 1)
  await assert.rejects(archive.latest(KEY), isUnavailable)
})

test('Maya archive binds opaque text, only replaces older snapshots and reads the exact project', async (t) => {
  const pool = fakePg(t)
  const archive = new MayaArchive(URL)
  await archive.save(KEY, ENTRY)
  const insert = pool.calls.at(-1)!
  assert.match(insert.sql, /INSERT INTO smartide_maya_sessions \(project_key, session_id, saved_at, data\)/)
  assert.match(insert.sql, /VALUES \(\$1, \$2, \$3, \$4\) ON CONFLICT \(project_key, session_id\) DO UPDATE/)
  assert.match(insert.sql, /SET saved_at = EXCLUDED.saved_at, data = EXCLUDED.data/)
  assert.match(insert.sql, /WHERE EXCLUDED.saved_at > smartide_maya_sessions.saved_at$/)
  assert.deepEqual(insert.values, [KEY, ENTRY.sessionId, ENTRY.savedAt, ENTRY.data])
  pool.rows = [{ session_id: ENTRY.sessionId, saved_at: String(ENTRY.savedAt), data: ENTRY.data }]
  assert.deepEqual(await archive.latest(KEY), ENTRY)
  const select = pool.calls.at(-1)!
  assert.match(select.sql, /FROM smartide_maya_sessions WHERE project_key = \$1 ORDER BY saved_at DESC, session_id LIMIT 1$/)
  assert.deepEqual(select.values, [KEY])
  pool.rows = []
  const other = 'b'.repeat(64)
  assert.equal(await archive.latest(other), null)
  assert.deepEqual(pool.calls.at(-1)?.values, [other])
  await archive.close()
})

test('Maya archive enforces the inclusive 16 MiB UTF-8 limit before connecting and on reads', async (t) => {
  const pool = fakePg(t)
  const archive = new MayaArchive(URL)
  const body = 'a'.repeat(16 * 1024 * 1024 - 3)
  const tooLarge = `"${body}é"`
  await assert.rejects(archive.save(KEY, { ...ENTRY, data: tooLarge }), /Invalid Maya archive snapshot/)
  assert.equal(pool.configs.length, 0)
  await archive.save(KEY, { ...ENTRY, data: `"${body}a"` })
  assert.equal(pool.calls.at(-1)?.sql.startsWith('INSERT'), true)
  pool.rows = [{ session_id: ENTRY.sessionId, saved_at: String(ENTRY.savedAt), data: tooLarge }]
  await assert.rejects(archive.latest(KEY), /Invalid Maya archive snapshot/)
  await archive.close()
})

test('Maya archive masks driver errors and retries after setup, write and read failures', async (t) => {
  const pool = fakePg(t)
  const archive = new MayaArchive(URL)
  pool.failNext = 'CREATE TABLE'
  await assert.rejects(archive.latest(KEY), isUnavailable)
  pool.failNext = 'INSERT'
  await assert.rejects(archive.save(KEY, ENTRY), isUnavailable)
  assert.equal(pool.calls.filter(({ sql }) => sql.startsWith('CREATE TABLE')).length, 2)
  await archive.save(KEY, ENTRY)
  pool.failNext = 'SELECT'
  await assert.rejects(archive.latest(KEY), isUnavailable)
  assert.equal(await archive.latest(KEY), null)
  pool.failNext = 'end'
  await assert.rejects(archive.close(), isUnavailable)
})

test('Maya archive does not connect implicitly without an explicit URL or on unused close', async (t) => {
  const pool = fakePg(t)
  const archive = new MayaArchive('   ')
  await assert.rejects(archive.save(KEY, ENTRY), isUnavailable)
  await archive.close()
  await new MayaArchive(URL).close()
  assert.equal(pool.configs.length, 0)
})
