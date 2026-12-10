import { describe, expect, it } from 'vitest'
import { randomUUID, createHash } from 'node:crypto'
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { loadConfig, type Config } from '../src/config.js'
import { openDatabase, databaseFor } from '../src/db/client.js'
import { backupDatabase, restoreDatabase } from '../src/db/maintenance.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { createApp } from '../src/app.js'
import { sessionSchema } from '@starter/contracts'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
function directory() {
  if (!process.env.STARTER_TEST_DIR) throw new Error('Use isolated test runner')
  return mkdtempSync(join(process.env.STARTER_TEST_DIR, 'device-identity-'))
}
function settings(path: string, id = randomUUID()) {
  return { NODE_ENV: 'test', DATABASE_PATH: path, DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: id }
}
function query(path: string, sql: string) {
  const db = new DatabaseSync(path, { readOnly: true })
  try { return db.prepare(sql).all() } finally { db.close() }
}
function execute(path: string, sql: string) {
  const db = new DatabaseSync(path)
  try { db.exec(sql) } finally { db.close() }
}
function restore(config: Config, from: string) {
  return restoreDatabase(config, { from, confirm: config.databasePath, offline: true })
}

describe('device identity database safety', () => {
  it('requires explicit paired config, refuses default/ordinary dev and incompatible PROD', () => {
    const path = join(directory(), 'identity.sqlite')
    expect(() => loadConfig({ NODE_ENV: 'test', DEVICE_API_ENV: 'TEST' })).toThrow(/configured together/)
    expect(() => loadConfig({ NODE_ENV: 'test', DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID() })).toThrow(/dedicated/)
    expect(() => loadConfig({ ...settings(path), NODE_ENV: 'development' })).toThrow(/dedicated/)
    expect(() => loadConfig({ ...settings(path), DEVICE_API_ENV: 'PROD' })).toThrow(/compatible/)
    expect(loadConfig({ NODE_ENV: 'test', DATABASE_PATH: path }).deviceBinding).toBeNull()
  })

  it('persists deployment binding, rejects wrong deployment/environment or omitted binding, never adopts ordinary DB', async () => {
    const dir = directory(), path = join(dir, 'identity.sqlite')
    const env = settings(path)
    const config = loadConfig(env)
    const first = await openDatabase(config)
    first.close()
    const reopened = await openDatabase(config)
    expect((await reopened.execute('SELECT environment,deployment_id FROM device_database_binding')).rows[0]).toMatchObject({ environment: 'TEST', deployment_id: env.DEVICE_DB_ID })
    reopened.close()
    await expect(openDatabase(loadConfig(settings(path)))).rejects.toThrow(/binding mismatch/)
    await expect(openDatabase(loadConfig({ ...env, DEVICE_API_ENV: 'PROD', NODE_ENV: 'production', TRUSTED_ORIGINS: 'https://admin.example.com' }))).rejects.toThrow(/binding mismatch/)
    await expect(openDatabase(loadConfig({ NODE_ENV: 'test', DATABASE_PATH: path }))).rejects.toThrow(/binding mismatch/)
    const other = join(dir, 'unbound.sqlite')
    const ordinary = await openDatabase(loadConfig({ NODE_ENV: 'test', DATABASE_PATH: other }))
    ordinary.close()
    await expect(openDatabase(loadConfig(settings(other)))).rejects.toThrow(/binding mismatch/)
    const ordinaryAgain = await openDatabase(loadConfig({ NODE_ENV: 'test', DATABASE_PATH: other }))
    expect((await ordinaryAgain.execute('SELECT * FROM device_database_binding')).rows).toHaveLength(0)
    ordinaryAgain.close()
  }, 20000)

  it('enforces unique identity, terminal states and atomic audited disable through the real API', async () => {
    const config = loadConfig(settings(join(directory(), 'identity.sqlite')))
    const client = await openDatabase(config)
    try {
      const password = 'test-only-' + randomUUID()
      await bootstrapAdmin(databaseFor(client), { username: 'identity-admin', password })
      const app = createApp(client, config)
      const origin = config.trustedOrigins[0]!
      const login = await app.request('/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ username: 'identity-admin', password }) })
      expect(login.status).toBe(200)
      const headers = { origin, cookie: login.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token': sessionSchema.parse(await login.json()).csrfToken, 'content-type': 'application/json' }
      const create = async (assetCode: string) => {
        const res = await app.request('/devices', { method: 'POST', headers, body: JSON.stringify({ assetCode, displayName: assetCode }) })
        expect(res.status).toBe(201)
        return (await res.json() as { deviceId: string }).deviceId
      }
      const id = await create('IDENTITY-A'), pendingId = await create('IDENTITY-B')
      const now = Date.now(), code = randomUUID(), pending = randomUUID(), tokenHash = digest(randomUUID())
      const insertCode = (device: string, codeId: string) => client.execute({ sql: 'INSERT INTO device_pairing_codes (id,device_id,code_hash,issued_at,expires_at) VALUES (?,?,?,?,?)', args: [codeId,device,digest(randomUUID()),now,now+600000] })
      await insertCode(id, code)
      await expect(insertCode(id,randomUUID())).rejects.toThrow()
      const insertCredential = (hash: string, codeId: string, device = id) => client.execute({ sql: 'INSERT INTO device_credentials (token_hash,device_id,pairing_code_id,installation_id,issued_at) VALUES (?,?,?,?,?)', args: [hash,device,codeId,randomUUID(),now] })
      await expect(insertCredential(tokenHash, code)).rejects.toThrow()
      await client.batch([
        { sql: 'UPDATE device_pairing_codes SET consumed_at=? WHERE id=?', args: [now,code] },
        { sql: 'INSERT INTO device_credentials (token_hash,device_id,pairing_code_id,installation_id,issued_at) VALUES (?,?,?,?,?)', args: [tokenHash,id,code,randomUUID(),now] },
      ], 'write')
      await expect(insertCredential(digest(randomUUID()),code)).rejects.toThrow()
      await expect(insertCode(id,randomUUID())).rejects.toThrow()
      await insertCode(pendingId, pending)
      await expect(insertCredential(digest(randomUUID()),code,pendingId)).rejects.toThrow()
      await expect(client.execute({ sql: 'UPDATE device_pairing_codes SET consumed_at=NULL WHERE id=?', args:[code] })).rejects.toThrow()
      const setStatus = (device: string, status: string) => app.request('/devices/'+device+'/status', { method:'PUT',headers,body:JSON.stringify({status}) })
      await client.execute("CREATE TRIGGER test_identity_audit_failure BEFORE INSERT ON audit_events WHEN NEW.outcome='success' BEGIN SELECT RAISE(ABORT,'test_identity_audit_failure'); END")
      expect((await setStatus(id,'disabled')).status).toBe(500)
      expect((await setStatus(pendingId,'disabled')).status).toBe(500)
      expect((await client.execute('SELECT revoked_at FROM device_credentials')).rows[0]?.revoked_at).toBeNull()
      expect((await client.execute({sql:'SELECT invalidated_at FROM device_pairing_codes WHERE id=?',args:[pending]})).rows[0]?.invalidated_at).toBeNull()
      await client.execute('DROP TRIGGER test_identity_audit_failure')
      expect((await setStatus(id,'disabled')).status).toBe(200)
      expect((await setStatus(pendingId,'disabled')).status).toBe(200)
      const revoked = (await client.execute('SELECT token_hash,revoked_at,revocation_reason FROM device_credentials')).rows[0]
      expect(revoked).toMatchObject({token_hash:tokenHash,revocation_reason:'disabled'})
      expect(revoked?.revoked_at).not.toBeNull()
      expect((await client.execute({sql:'SELECT invalidation_reason FROM device_pairing_codes WHERE id=?',args:[pending]})).rows[0]?.invalidation_reason).toBe('disabled')
      await expect(insertCode(id,randomUUID())).rejects.toThrow()
      expect((await setStatus(id,'enabled')).status).toBe(200)
      expect((await client.execute('SELECT revoked_at FROM device_credentials')).rows[0]?.revoked_at).toBe(revoked?.revoked_at)
      await expect(client.execute('UPDATE device_credentials SET revoked_at=NULL,revocation_reason=NULL')).rejects.toThrow()
      expect((await client.execute("SELECT count(*) AS n FROM audit_events WHERE action='device.status' AND outcome='success'")).rows[0]?.n).toBe(3)
      expect((await app.request('/device/v1/admission')).status).toBe(404)
    } finally { client.close() }
  }, 30000)

  it('restores a bound snapshot without reviving device credentials or pairing codes; rejects cross-binding backup', async () => {
    const dir = directory(), path = join(dir,'identity.sqlite'), env = settings(path)
    const config = loadConfig(env)
    // Separate process guarantees offline handles have exited on Windows.
    const child = spawnSync(process.execPath, ['--import','tsx','test/fixtures/device-identity-scenario.ts'], { cwd: fileURLToPath(new URL('../',import.meta.url)), encoding:'utf8', timeout:20000, env:{...process.env,...env} })
    if(child.status !== 0) throw new Error(child.stderr || String(child.error))
    const backup = await backupDatabase(config), source = join(backup.directory,'database.sqlite')
    const checksum = createHash('sha256').update(readFileSync(source)).digest('hex')
    expect(query(source,'SELECT status,stop_requested FROM app_ops_tasks')).toEqual([{status:'AUTHORIZED',stop_requested:0}])
    expect(query(source,'SELECT * FROM device_credentials WHERE revoked_at IS NULL')).toHaveLength(1)
    expect(query(source,'SELECT * FROM device_pairing_codes WHERE consumed_at IS NULL AND invalidated_at IS NULL')).toHaveLength(1)
    const bad = loadConfig(settings(join(dir,'wrong.sqlite')))
    await expect(restore(bad, backup.directory)).rejects.toThrow(/binding mismatch/)
    expect(existsSync(bad.databasePath)).toBe(false)
    const unbound = loadConfig({NODE_ENV:'test',DATABASE_PATH:join(dir,'unbound.sqlite')})
    await expect(restore(unbound, backup.directory)).rejects.toThrow(/binding mismatch/)
    execute(path,"UPDATE devices SET status='disabled',revision=revision+1,updated_at=updated_at+1 WHERE asset_code='FIX-A'")
    expect(query(path,'SELECT * FROM device_credentials WHERE revoked_at IS NULL')).toHaveLength(0)
    const restored = await restore(config, backup.directory)
    expect(restored.deviceCredentialsRevoked).toBe(true)
    expect(restored.recovery).toBeTruthy()
    expect(query(path,'SELECT revocation_reason FROM device_credentials')).toEqual([{revocation_reason:'restore'}])
    expect(query(path,'SELECT invalidation_reason FROM device_pairing_codes WHERE consumed_at IS NULL')).toEqual([{invalidation_reason:'restore'}])
    expect(query(path,'SELECT revision FROM devices ORDER BY asset_code')).toEqual([{revision:2},{revision:2}])
    expect(query(path,"SELECT app_ops_enabled FROM devices WHERE asset_code='FIX-A'")).toEqual([{app_ops_enabled:0}])
    expect(query(path,'SELECT status,stop_requested,failure_reason FROM app_ops_tasks')).toEqual([{status:'UNKNOWN',stop_requested:1,failure_reason:'STATE_UNKNOWN'}])
    expect(query(path,'SELECT kind FROM app_ops_events')).toEqual([{kind:'AUTHORIZE'}])
    expect(query(source,'SELECT * FROM device_credentials WHERE revoked_at IS NULL')).toHaveLength(1)
    expect(createHash('sha256').update(readFileSync(source)).digest('hex')).toBe(checksum)
    const reopened = await openDatabase(config)
    try { expect((await reopened.execute('SELECT * FROM device_credentials WHERE revoked_at IS NULL')).rows).toHaveLength(0) } finally { reopened.close() }
  }, 40000)
})
