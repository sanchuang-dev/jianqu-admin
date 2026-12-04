import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { loadConfig, type Config } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { backupDatabase, restoreDatabase } from '../src/db/maintenance.js'
import { acquireDatabaseGate } from '../src/db/maintenance-gate.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { hashToken, randomToken } from '../src/auth/security.js'
import { seedAdminId } from '../src/db/seed-identities.js'

const apiDirectory = fileURLToPath(new URL('../', import.meta.url))
function isolated() {
  if (!process.env.STARTER_TEST_DIR) throw new Error('Use the isolated test runner')
  const directory = mkdtempSync(join(process.env.STARTER_TEST_DIR, 'maintenance-'))
  return loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(directory, 'app.sqlite') })
}
function query(path: string, sql: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try { return db.prepare(sql).all() } finally { db.close() }
}
function execute(path: string, sql: string) {
  const db = new DatabaseSync(path)
  try { db.exec(sql) } finally { db.close() }
}
function fixture(config: Config, operation: 'create' | 'write' | 'verify', cookie = '') {
  // libSQL's Windows native handles can outlive client.close() within a
  // process. Each offline operation runs against a real, exited API process.
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'test/fixtures/maintenance-scenario.ts', operation], {
    cwd: apiDirectory, encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, NODE_ENV: 'test', DATABASE_PATH: config.databasePath, MAINTENANCE_TEST_COOKIE: cookie },
  })
  if (result.status !== 0) throw new Error(result.stderr || String(result.error) || 'Fixture failed')
  return JSON.parse(result.stdout.trim()) as { cookie?: string; healthy?: boolean; sessionStatus?: number; titles?: string[] }
}
function checksum(path: string) { return createHash('sha256').update(readFileSync(path)).digest('hex') }
function snapshot(bundle: string) { return join(bundle, 'database.sqlite') }
function restore(config: Config, from: string) { return restoreDatabase(config, { from, confirm: config.databasePath, offline: true }) }
function updateManifest(folder: string, update: Record<string, unknown>) {
  const path = join(folder, 'manifest.json')
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), ...update }))
}
function titles(path: string) { return query(path, 'SELECT title FROM records ORDER BY title').map(row => row.title) }
const deadline = 40_000

describe('SQLite backup and restore with real database files', () => {
  it('backs up committed WAL writes online, leaves the live writer available, and refuses live restore', async () => {
    const config = isolated()
    const client = await openDatabase(config)
    try {
      await client.execute("INSERT INTO records VALUES ('live', 'WAL record', 'real write', 1, 1)")
      expect(statSync(config.databasePath + '-wal').size).toBeGreaterThan(0)
      const result = await backupDatabase(config)
      expect(result.manifest.sha256).toBe(checksum(snapshot(result.directory)))
      expect(result.manifest.migrations).toBeGreaterThan(0)
      expect(titles(snapshot(result.directory))).toEqual(['WAL record'])
      expect(query(snapshot(result.directory), 'PRAGMA integrity_check')[0]?.integrity_check).toBe('ok')
      expect(query(snapshot(result.directory), 'PRAGMA foreign_key_check')).toEqual([])
      expect(existsSync(snapshot(result.directory) + '-wal')).toBe(false)
      await expect(restore(config, result.directory)).rejects.toThrow(/busy|quiesced/)
      expect(existsSync(config.databasePath + '.maintenance-lock')).toBe(false)
      expect(readdirSync(config.databasePath + '.active-clients')).toHaveLength(1)
      await client.execute("INSERT INTO records VALUES ('later', 'later write', '', 2, 2)")
      expect((await client.execute('SELECT count(*) AS n FROM records')).rows[0]?.n).toBe(2)
      expect(titles(snapshot(result.directory))).toEqual(['WAL record'])
      expect(readdirSync(join(dirname(config.databasePath), 'backups')).filter(name => name.startsWith('pre-restore'))).toEqual([])
    } finally { client.close() }
  }, deadline)

  it('restores an offline snapshot, preserves the newer state as a recovery bundle and revokes restored sessions', async () => {
    const config = isolated()
    const before = fixture(config, 'create')
    expect(before.cookie).toBeTruthy()
    const backup = await backupDatabase(config)
    const originalDigest = checksum(snapshot(backup.directory))
    fixture(config, 'write')
    expect(titles(config.databasePath)).toEqual(['after backup', 'before backup'])
    const result = await restore(config, backup.directory)
    expect(result.recovery).toBeTruthy()
    expect(result.sessionsRevoked).toBe(true)
    expect(titles(config.databasePath)).toEqual(['before backup'])
    expect(query(config.databasePath, "SELECT action FROM audit_events WHERE outcome='success'").map(row => row.action)).toEqual(['record.create'])
    expect(query(config.databasePath, 'SELECT * FROM sessions')).toHaveLength(0)
    expect(titles(snapshot(result.recovery!))).toEqual(['after backup', 'before backup'])
    expect(query(snapshot(result.recovery!), 'SELECT * FROM sessions')).toHaveLength(1)
    expect(checksum(snapshot(backup.directory))).toBe(originalDigest)
    expect(existsSync(config.databasePath + '-wal')).toBe(false)
    expect(existsSync(config.databasePath + '.maintenance-lock')).toBe(false)
    const verified = fixture(config, 'verify', before.cookie!)
    expect(verified).toMatchObject({ healthy: true, sessionStatus: 401, titles: ['before backup'] })
  }, deadline)

  it('supports disaster recovery into an absent configured database without replacing the source bundle', async () => {
    const config = isolated()
    fixture(config, 'create')
    const backup = await backupDatabase(config)
    const destination = join(dirname(config.databasePath), 'recovered.sqlite')
    const target = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: destination })
    expect((await restore(target, backup.directory)).recovery).toBeUndefined()
    expect(titles(destination)).toEqual(['before backup'])
    expect(query(destination, 'SELECT * FROM sessions')).toHaveLength(0)
    expect(query(snapshot(backup.directory), 'SELECT * FROM sessions')).toHaveLength(1)
    const occupied = join(dirname(config.databasePath), 'missing.sqlite')
    writeFileSync(occupied + '-wal', 'unknown state')
    const missing = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: occupied })
    await expect(restore(missing, backup.directory)).rejects.toThrow(/sidecar/)
    expect(existsSync(occupied)).toBe(false)
    expect(readFileSync(occupied + '-wal', 'utf8')).toBe('unknown state')
  }, deadline)

  it('rejects wrong confirmation, wrong environment, checksum corruption and divergent migration history before replacing data', async () => {
    const config = isolated()
    fixture(config, 'create')
    const backup = await backupDatabase(config)
    const targetDigest = checksum(config.databasePath)
    const from = backup.directory
    await expect(restoreDatabase(config, { from, confirm: config.databasePath, offline: false })).rejects.toThrow(/--offline/)
    await expect(restoreDatabase(config, { from, confirm: join(dirname(config.databasePath), 'other.sqlite'), offline: true })).rejects.toThrow(/--confirm/)
    updateManifest(from, { appId: 'other-app' })
    await expect(restore(config, from)).rejects.toThrow(/different application/)
    updateManifest(from, { appId: backup.manifest.appId, environment: 'production' })
    await expect(restore(config, from)).rejects.toThrow(/different application or environment/)
    updateManifest(from, { environment: 'test', sha256: '0'.repeat(64) })
    await expect(restore(config, from)).rejects.toThrow(/checksum/)
    execute(snapshot(from), "UPDATE __drizzle_migrations SET hash = 'unrecognized'")
    expect(query(snapshot(from), 'SELECT hash FROM __drizzle_migrations').every(row => row.hash === 'unrecognized')).toBe(true)
    updateManifest(from, { sha256: checksum(snapshot(from)), bytes: statSync(snapshot(from)).size })
    await expect(restore(config, from)).rejects.toThrow(/migration history/)
    expect(checksum(config.databasePath)).toBe(targetDigest)
    expect(existsSync(config.databasePath + '.maintenance-lock')).toBe(false)
  }, deadline)

  it('refuses a snapshot missing the audit table required by its applied migration', async () => {
    const config = isolated()
    fixture(config, 'create')
    const backup = await backupDatabase(config)
    const source = snapshot(backup.directory)
    const before = checksum(config.databasePath)
    execute(source, 'DROP TABLE audit_events')
    updateManifest(backup.directory, { sha256: checksum(source), bytes: statSync(source).size })
    await expect(restore(config, backup.directory)).rejects.toThrow(/Required application table missing: audit_events/)
    expect(checksum(config.databasePath)).toBe(before)
    execute(config.databasePath, 'DROP TABLE audit_events')
    await expect(backupDatabase(config)).rejects.toThrow(/Required application table missing: audit_events/)
    expect(existsSync(config.databasePath + '.maintenance-lock')).toBe(false)
  }, deadline)

  it('serializes startup and maintenance and refuses backup of an absent database', async () => {
    const config = isolated()
    await expect(backupDatabase(config)).rejects.toThrow()
    expect(existsSync(config.databasePath)).toBe(false)
    const release = acquireDatabaseGate(config.databasePath)
    try {
      await expect(openDatabase(config)).rejects.toThrow(/gate is held/)
      expect(existsSync(config.databasePath)).toBe(false)
    } finally { release() }
    fixture(config, 'create')
    const lock = acquireDatabaseGate(config.databasePath)
    try { await expect(backupDatabase(config)).rejects.toThrow(/gate is held/) }
    finally { lock() }
  }, deadline)

  it('refuses a seed-containing backup in production even when manifest environment is changed', async () => {
    const config = isolated()
    const client = await openDatabase(config)
    try {
      await bootstrapAdmin(databaseFor(client), { username: 'fixture-admin', password: 'test-only-' + randomUUID() })
      await client.execute({ sql: 'UPDATE users SET id=?', args: [seedAdminId] })
      const token = randomToken()
      await client.execute({ sql: 'INSERT INTO sessions VALUES (?, ?, ?)', args: [hashToken(token), seedAdminId, Date.now() + 60000] })
      const result = await backupDatabase(config)
      const directory = join(dirname(config.databasePath), 'production')
      mkdirSync(directory)
      const target = loadConfig({ NODE_ENV: 'production', DATABASE_PATH: join(directory, 'prod.sqlite'), TRUSTED_ORIGINS: 'https://admin.example.com' })
      updateManifest(result.directory, { environment: 'production' })
      await expect(restore(target, result.directory)).rejects.toThrow(/Production refuses development seed accounts/)
      expect(existsSync(target.databasePath)).toBe(false)
    } finally { client.close() }
  }, deadline)
})
