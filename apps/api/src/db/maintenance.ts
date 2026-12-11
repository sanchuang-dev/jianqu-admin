import { backup as sqliteBackup, DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { Config } from '../config.js'
import { brand } from '../brand.generated.js'
import { seedAdminId, seedViewerId } from './seed-identities.js'
import { acquireDatabaseGate, assertNoActiveDatabaseClients } from './maintenance-gate.js'
import { assertDeviceBinding } from './device-binding.js'

const databaseName = 'database.sqlite'
const manifestName = 'manifest.json'
const manifestSchema = z.object({
  format: z.literal(1),
  appId: z.string(),
  environment: z.enum(['development', 'test', 'production']),
  createdAt: z.iso.datetime(),
  buildId: z.string().nullable(),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  migrations: z.number().int().positive(),
}).strict()
export type BackupManifest = z.infer<typeof manifestSchema>

function regularFile(path: string, required = true): boolean {
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('Expected an ordinary unlinked file: ' + path)
    return true
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}
function absolute(path: string) {
  if (!isAbsolute(path)) throw new Error('Maintenance paths must be absolute')
  return resolve(path)
}
function ordinaryDirectory(path: string) {
  if (!lstatSync(path).isDirectory()) throw new Error('Expected an ordinary directory: ' + path)
}
function noSidecars(path: string) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    // lstat also catches dangling symlinks, which must not be followed.
    try { lstatSync(path + suffix) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error }
    throw new Error('Database sidecar present; stop all database users and resolve it safely: ' + path + suffix)
  }
}
function digest(text: string) { return createHash('sha256').update(text).digest('hex') }
async function fileDigest(path: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
function restrict(path: string) {
  // POSIX mode bits are not Windows ACLs; operators must protect the volume.
  if (process.platform !== 'win32') chmodSync(path, 0o600)
}

const migrationsDir = fileURLToPath(new URL('../../db/migrations/', import.meta.url))
function verifyLineage(db: DatabaseSync): number {
  const journal = z.object({ entries: z.array(z.object({ tag: z.string(), when: z.number().int() })) })
    .parse(JSON.parse(readFileSync(join(migrationsDir, 'meta/_journal.json'), 'utf8')))
  const rows = db.prepare('SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at, id').all()
  if (!rows.length || rows.length > journal.entries.length) throw new Error('Unknown database migration history')
  for (const [i, row] of rows.entries()) {
    const entry = journal.entries[i]!
    const sql = readFileSync(join(migrationsDir, entry.tag + '.sql'), 'utf8')
    // Git checkouts can normalize line endings on Windows. No other SQL changes
    // are accepted; existing migrations must remain immutable.
    const lf = sql.replace(/\r\n/g, '\n')
    const hashes = [digest(sql), digest(lf), digest(lf.replace(/\n/g, '\r\n'))]
    if (row.created_at !== entry.when || !hashes.includes(String(row.hash))) throw new Error('Database migration history differs from this application')
    if (entry.tag === '0005_device_identity') {
      for (const table of ['device_database_binding','device_pairing_codes','device_credentials','device_enroll_limits']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) throw new Error('Required application table missing: ' + table)
      }
      for (const trigger of ['device_pairing_guard','device_credential_guard','device_pairing_terminal','device_credential_terminal','device_disable_identity']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(trigger)) throw new Error('Required application trigger missing: ' + trigger)
      }
    }
    if (entry.tag === '0014_app_ops_tasks') {
      for (const table of ['app_ops_tasks','app_ops_events','app_ops_contacts','app_ops_managed']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) throw new Error('Required application table missing: ' + table)
      }
      for (const trigger of ['app_ops_task_identity_immutable','app_ops_task_terminal','app_ops_disable','app_ops_credential_revoke','app_ops_device_disable','app_ops_unlist','app_ops_withdraw']) {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get(trigger)) throw new Error('Required application trigger missing: ' + trigger)
      }
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='app_ops_one_active_task'").get()) throw new Error('Required application index missing: app_ops_one_active_task')
    }
    if (entry.tag === '0004_device_registry' && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='devices'").get()) {
      throw new Error('Required application table missing: devices')
    }
    if (entry.tag === '0003_operation_audit' && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='audit_events'").get()) {
      throw new Error('Required application table missing: audit_events')
    }
  }
  return rows.length
}
function verifyDatabase(db: DatabaseSync, config: Config): number {
  const integrity = db.prepare('PRAGMA integrity_check').all()
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') throw new Error('SQLite integrity check failed')
  if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('SQLite foreign key check failed')
  const migrations = verifyLineage(db)
  // Confirm this is the application's initialized database, not an empty or
  // unrelated SQLite file with an invented migration count.
  for (const table of ['users', 'sessions', 'login_limits', 'records']) {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) throw new Error('Required application table missing: ' + table)
  }
  const hasBinding = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='device_database_binding'").get()
  const binding = hasBinding ? db.prepare('SELECT environment,deployment_id FROM device_database_binding WHERE singleton=1').get() : undefined
  assertDeviceBinding(config.deviceBinding, binding ? { environment: binding.environment, deployment_id: binding.deployment_id } : undefined)
  if ((config.secure || config.deviceBinding) && db.prepare('SELECT 1 FROM users WHERE id IN (?, ?) LIMIT 1').get(seedAdminId, seedViewerId)) {
    throw new Error('Production refuses development seed accounts')
  }
  return migrations
}
function inspectStandalone(path: string, config: Config, revokeSessions = false): number {
  regularFile(path)
  const db = new DatabaseSync(path, { timeout: 1000 })
  try {
    if (db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode !== 'delete') throw new Error('Cannot normalize snapshot journal')
    const migrations = verifyDatabase(db, config)
    if (revokeSessions) {
      // The candidate is offline. Never reactivate authorization from a past snapshot.
      db.exec('BEGIN IMMEDIATE')
      try {
        db.exec('DELETE FROM sessions')
        if (config.deviceBinding) {
          const now = Date.now()
          const affected = "id IN (SELECT device_id FROM device_credentials WHERE revoked_at IS NULL UNION SELECT device_id FROM device_pairing_codes WHERE consumed_at IS NULL AND invalidated_at IS NULL)"
          if (db.prepare('SELECT 1 FROM devices WHERE ' + affected + ' AND revision >= 9007199254740991').get()) throw new Error('Device revision exhausted')
          db.prepare('UPDATE devices SET revision=revision+1,updated_at=max(updated_at,?) WHERE ' + affected).run(now)
          db.prepare("UPDATE device_credentials SET revoked_at=max(issued_at,?),revocation_reason='restore' WHERE revoked_at IS NULL").run(now)
          db.prepare("UPDATE device_pairing_codes SET invalidated_at=max(issued_at,?),invalidation_reason='restore' WHERE consumed_at IS NULL AND invalidated_at IS NULL").run(now)
        }
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
      verifyDatabase(db, config)
    }
    return migrations
  } finally { db.close() }
}
function assertOffline(path: string) {
  // All Starter database clients use WAL. Switching to rollback journal mode
  // requires exclusive access; SQLite refuses while a live WAL client exists.
  // The maintenance gate prevents new Starter startups during replacement.
  const db = new DatabaseSync(path, { timeout: 1000 })
  try {
    if (db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode !== 'delete') throw new Error('Database is not offline')
    db.exec('BEGIN EXCLUSIVE; ROLLBACK')
  } catch (error) { throw new Error('Database is busy or cannot be safely quiesced; stop all database users', { cause: error }) }
  finally { db.close() }
  noSidecars(path)
}

async function backupLocked(config: Config, outputRoot: string, prefix: string) {
  regularFile(config.databasePath)
  mkdirSync(outputRoot, { recursive: true, mode: 0o700 })
  ordinaryDirectory(outputRoot)
  const folder = join(outputRoot, prefix + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8))
  mkdirSync(folder, { mode: 0o700 })
  const destination = join(folder, databaseName)
  try {
    const source = new DatabaseSync(config.databasePath, { readOnly: true, timeout: 5000 })
    try { await sqliteBackup(source, destination) } finally { source.close() }
    restrict(destination)
    const migrations = inspectStandalone(destination, config)
    noSidecars(destination)
    const manifest: BackupManifest = {
      format: 1, appId: brand.appId, environment: config.environment,
      createdAt: new Date().toISOString(), buildId: config.buildId,
      bytes: statSync(destination).size, sha256: await fileDigest(destination), migrations,
    }
    // A bundle is only published as valid after all checks and the digest.
    writeFileSync(join(folder, manifestName), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    return { directory: folder, manifest }
  } catch (error) {
    rmSync(folder, { recursive: true, force: true })
    throw error
  }
}

export async function backupDatabase(config: Config, output = join(dirname(config.databasePath), 'backups')) {
  const root = absolute(output)
  regularFile(config.databasePath)
  const release = acquireDatabaseGate(config.databasePath)
  try { return await backupLocked(config, root, 'backup') }
  finally { release() }
}

export async function restoreDatabase(config: Config, input: { from: string; confirm: string; offline: boolean }) {
  const target = absolute(config.databasePath)
  if (!input.offline || absolute(input.confirm) !== target) throw new Error('Restore requires --offline and --confirm with the exact configured database path')
  const folder = absolute(input.from)
  ordinaryDirectory(folder)
  const source = join(folder, databaseName)
  const manifestPath = join(folder, manifestName)
  regularFile(source)
  regularFile(manifestPath)
  noSidecars(source)
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(manifestPath, 'utf8')))
  if (manifest.appId !== brand.appId || manifest.environment !== config.environment) throw new Error('Backup belongs to a different application or environment')
  if (resolve(source) === target || (existsSync(target) && realpathSync(source) === realpathSync(target))) throw new Error('Cannot restore a backup over itself')
  // Require the configured parent to exist; never silently create an unexpected
  // host mount / directory on a recovery operation.
  ordinaryDirectory(dirname(target))
  const release = acquireDatabaseGate(target)
  let staging: string | undefined
  let recovery: string | undefined
  try {
    assertNoActiveDatabaseClients(target)
    // Copy only the immutable standalone backup, not a live SQLite file.
    staging = mkdtempSync(join(dirname(target), '.restore-'))
    const candidate = join(staging, databaseName)
    copyFileSync(source, candidate)
    restrict(candidate)
    if (statSync(candidate).size !== manifest.bytes || await fileDigest(candidate) !== manifest.sha256) throw new Error('Backup checksum or size mismatch')
    const migrations = inspectStandalone(candidate, config, true)
    noSidecars(candidate)
    if (migrations !== manifest.migrations) throw new Error('Backup migration count mismatch')

    const existing = regularFile(target, false)
    if (existing) {
      assertOffline(target)
      recovery = (await backupLocked(config, join(dirname(target), 'backups'), 'pre-restore')).directory
    } else { noSidecars(target) }
    // Recheck immediately before activation. No new Starter startup can enter
    // while the gate is held. External database tools MUST also be stopped.
    assertNoActiveDatabaseClients(target)
    if (existing) assertOffline(target)
    else if (existsSync(target)) throw new Error('Restore target appeared during maintenance')
    noSidecars(target)
    renameSync(candidate, target) // same filesystem, atomic replacement
    return { database: target, recovery, migrations, sessionsRevoked: true, deviceCredentialsRevoked: config.deviceBinding !== null }
  } catch (error) {
    if (recovery) throw new Error('Restore failed; pre-restore backup retained at ' + recovery, { cause: error })
    throw error
  } finally {
    try { if (staging) rmSync(staging, { recursive: true, force: true }) }
    finally { release() }
  }
}
