import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createClient, type Client } from '@libsql/client'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { eq } from 'drizzle-orm'
import { serve } from '@hono/node-server'
import { deviceSchema, deviceListSchema, sessionSchema, auditListSchema, accountSchema } from '@starter/contracts'
import { createApp } from '../src/app.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { devices } from '../src/db/schema.js'

describe('device registry on real SQLite and HTTP', () => {
  let client: Client | undefined
  let server: ReturnType<typeof serve> | undefined
  async function stop() {
    if (server) {
      const active = server
      server = undefined
      await new Promise<void>((resolve, reject) => active.close(error => error ? reject(error) : resolve()))
    }
    client?.close()
    client = undefined
  }
  afterEach(stop)

  async function setup() {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run via isolated runner')
    const dir = await mkdtemp(join(root, 'device-'))
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'test.sqlite') })
    async function start() {
      client = await openDatabase(config)
      const app = createApp(client, config)
      const port = await new Promise<number>(resolve => {
        server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, info => resolve(info.port))
      })
      return port
    }
    // Create a genuine v3 database with the immutable prior migration files.
    const original = fileURLToPath(new URL('../db/migrations/', import.meta.url))
    const old = join(dir, 'old-migrations')
    await mkdir(join(old, 'meta'), { recursive: true })
    const journal = JSON.parse(await readFile(join(original, 'meta/_journal.json'), 'utf8'))
    journal.entries = journal.entries.slice(0, 4)
    for (const entry of journal.entries) await copyFile(join(original, entry.tag + '.sql'), join(old, entry.tag + '.sql'))
    await writeFile(join(old, 'meta/_journal.json'), JSON.stringify(journal))
    const initial = createClient({ url: config.databaseUrl, concurrency: 1 })
    const historicId = randomUUID(), historicRequest = randomUUID()
    const password = 'test-only-' + randomUUID()
    try {
      await migrate(databaseFor(initial), { migrationsFolder: old })
      await bootstrapAdmin(databaseFor(initial), { username: 'device-admin', password })
      await initial.execute({ sql: "INSERT INTO records (id,title,description,created_at,updated_at) VALUES (?, 'legacy', '', 1, 1)", args: [historicId] })
      await initial.execute({ sql: "INSERT INTO audit_events (id,occurred_at,action,resource_type,resource_id,outcome,request_id) VALUES (?,1,'record.create','record',?,'success',?)", args: [randomUUID(), historicId, historicRequest] })
    } finally { initial.close() }
    let port = await start()
    expect((await client!.execute('SELECT count(*) AS n FROM voice_grants')).rows[0]?.n).toBe(0)
    const request = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => fetch('http://127.0.0.1:' + port + path, {
      method, headers: { origin: config.trustedOrigins[0]!, connection: 'close', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    async function login(username: string) {
      const r = await request('/auth/login', 'POST', { username, password })
      expect(r.status).toBe(200)
      return { cookie: r.headers.get('set-cookie')!.split(';')[0]!, 'x-csrf-token': sessionSchema.parse(await r.json()).csrfToken }
    }
    const auth = await login('device-admin')
    const account = await request('/accounts', 'POST', { username: 'device-operator', password, role: 'operator', nickname: null, avatarUrl: null }, auth)
    expect(account.status).toBe(201)
    accountSchema.parse(await account.json())
    const operator = await login('device-operator')
    return { request, auth, operator, historicId, historicRequest, restart: async () => { await stop(); port = await start() } }
  }

  it('upgrades old records and audit, enforces identity and writes, persists and filters devices', async () => {
    const { request, auth, operator, historicId, historicRequest, restart } = await setup()
    expect((await request('/records/' + historicId, 'GET', undefined, auth)).status).toBe(200)
    const history = auditListSchema.parse(await (await request('/system/audit?requestId=' + historicRequest, 'GET', undefined, auth)).json())
    expect(history.total).toBe(1)
    expect(history.rows[0]?.resourceId).toBe(historicId)
    expect((await request('/devices')).status).toBe(401)
    expect((await request('/devices', 'POST', { assetCode: 'ab-001', displayName: 'first' }, { cookie: operator.cookie })).status).toBe(403)
    expect((await request('/devices', 'POST', { assetCode: 'ab-001', displayName: 'first' }, { ...operator, origin: 'https://untrusted.example' })).status).toBe(403)
    expect((await request('/devices', 'POST', { assetCode: 'bad code', displayName: 'first' }, operator)).status).toBe(400)
    expect((await request('/devices', 'POST', { assetCode: 'ab-001', displayName: 'first', status: 'disabled' }, operator)).status).toBe(400)
    const created = await request('/devices', 'POST', { assetCode: ' ab-001 ', displayName: 'first_private' }, operator)
    expect(created.status).toBe(201)
    expect(created.headers.get('cache-control')).toBe('no-store')
    const first = deviceSchema.parse(await created.json())
    expect(first).toMatchObject({ assetCode: 'AB-001', displayName: 'first_private', status: 'enabled', revision: 1 })
    expect((await request('/devices', 'POST', { assetCode: 'Ab-001', displayName: 'duplicate' }, auth)).status).toBe(409)
    const concurrent = await Promise.all([1, 2].map(() => request('/devices', 'POST', { assetCode: 'AB-002', displayName: 'second' }, auth)))
    expect(concurrent.map(r => r.status).sort()).toEqual([201, 409])
    const path = '/devices/' + first.deviceId
    expect((await request(path, 'PUT', { assetCode: 'changed', displayName: 'bad' }, operator)).status).toBe(400)
    const edited = await request(path, 'PUT', { displayName: 'first_private_changed' }, operator)
    expect(edited.status).toBe(200)
    expect(deviceSchema.parse(await edited.json())).toMatchObject({ assetCode: 'AB-001', revision: 2 })
    expect((await request(path + '/status', 'PUT', { status: 'disabled' }, operator)).status).toBe(403)
    const disabled = await request(path + '/status', 'PUT', { status: 'disabled' }, auth)
    expect(disabled.status).toBe(200)
    expect(deviceSchema.parse(await disabled.json())).toMatchObject({ status: 'disabled', revision: 3 })
    expect((await request('/devices/' + randomUUID(), 'GET', undefined, auth)).status).toBe(404)
    expect((await request('/devices/bad', 'GET', undefined, auth)).status).toBe(400)
    expect((await request(path, 'DELETE', undefined, auth)).status).toBe(404)
    async function list(query: string) {
      const r = await request('/devices?' + query, 'GET', undefined, operator)
      expect(r.status).toBe(200)
      return deviceListSchema.parse(await r.json())
    }
    expect(await list('status=disabled')).toMatchObject({ total: 1, rows: [{ deviceId: first.deviceId }] })
    expect((await list('search=ab-')).total).toBe(2)
    expect((await list('search=%25')).total).toBe(0)
    expect((await list('search=_private')).total).toBe(1)
    expect((await list('search=_')).total).toBe(1)
    const p1 = await list('pageSize=1'), p2 = await list('pageSize=1&page=2')
    expect(p1.total).toBe(2)
    expect(p2.total).toBe(2)
    expect(p1.rows[0]?.deviceId).not.toBe(p2.rows[0]?.deviceId)
    expect((await request('/devices?pageSize=101', 'GET', undefined, auth)).status).toBe(400)
    const audit = auditListSchema.parse(await (await request('/system/audit?resourceId=' + first.deviceId, 'GET', undefined, auth)).json())
    expect(audit.rows.some(e => e.action === 'device.status' && e.outcome === 'denied')).toBe(true)
    expect(audit.rows.filter(e => e.outcome === 'success').map(e => e.action).sort()).toEqual(['device.create','device.edit','device.status'])
    expect(JSON.stringify(audit)).not.toContain('first_private')
    await restart()
    const persisted = deviceSchema.parse(await (await request(path, 'GET', undefined, auth)).json())
    expect(persisted).toMatchObject({ assetCode: 'AB-001', displayName: 'first_private_changed', status: 'disabled', revision: 3 })
    const enabled = await request(path + '/status', 'PUT', { status: 'enabled' }, auth)
    expect(deviceSchema.parse(await enabled.json())).toMatchObject({ status: 'enabled', revision: 4 })
  }, 30000)

  it('restricts terminal assignment to administrators and rejects stale edits without losing the classification', async () => {
    const { request, auth, operator, restart } = await setup()
    const data = { assetCode: 'ANDROID-ESP32', displayName: 'private-device' }
    const created = await request('/devices', 'POST', data, operator)
    const legacy = deviceSchema.parse(await created.json())
    expect(legacy.terminalType).toBeNull()
    const entry = { ...data, assetCode: 'NEW-01', terminalType: 'esp32' }
    expect((await request('/devices', 'POST', entry, operator)).status).toBe(403)
    const registered = deviceSchema.parse(await (await request('/devices', 'POST', entry, auth)).json())
    expect(registered.terminalType).toBe('esp32')
    const path = '/devices/' + registered.deviceId
    const update = { displayName: data.displayName, terminalType: 'android', revision: registered.revision }
    expect((await request(path, 'PUT', update, operator)).status).toBe(403)
    expect((await request(path, 'PUT', { ...update, terminalType: null }, operator)).status).toBe(403)
    expect((await request(path, 'PUT', { ...update, terminalType: 'unknown' }, auth)).status).toBe(400)
    expect((await request(path, 'PUT', { ...update, revision: undefined }, auth)).status).toBe(400)
    const writes = await Promise.all([update, { ...update, terminalType: null }].map(body => request(path, 'PUT', body, auth)))
    expect(writes.map(response => response.status).sort()).toEqual([200, 409])
    const current = deviceSchema.parse(await writes.find(response => response.ok)!.json())
    expect(current.revision).toBe(2)
    const renamed = await request(path, 'PUT', { displayName: 'operator rename' }, operator)
    expect(deviceSchema.parse(await renamed.json())).toMatchObject({ terminalType: current.terminalType, revision: 3 })
    expect((await request(path, 'PUT', { ...update, revision: 2 }, auth)).status).toBe(409)
    const target = current.terminalType === null ? 'android' : null
    const changed = await request(path, 'PUT', { ...update, revision: 3, terminalType: target }, auth)
    expect(deviceSchema.parse(await changed.json())).toMatchObject({ terminalType: target, revision: 4 })
    await restart()
    expect(deviceSchema.parse(await (await request(path, 'GET', undefined, operator)).json()).terminalType).toBe(target)
    const list = await request('/devices?search=NEW-01', 'GET', undefined, operator)
    expect(deviceListSchema.parse(await list.json())).toMatchObject({ total: 1, rows: [{ terminalType: target }] })
    const audit = await request('/system/audit?resourceId=' + registered.deviceId, 'GET', undefined, auth)
    const log = auditListSchema.parse(await audit.json()).rows
    expect(log.filter(e => e.outcome === 'success').map(e => e.details)).toEqual(expect.arrayContaining([
      { enabled: true, terminalType: 'esp32' }, { terminalType: 'android' }, { terminalType: null }, {},
    ]))
    expect(log.filter(e => e.outcome === 'success')).toHaveLength(4)
    expect(log.filter(e => e.outcome === 'denied')).toHaveLength(2)
    expect(JSON.stringify(log)).not.toContain(data.displayName)
  }, 30000)

  it('rolls back registry mutations if success audit fails', async () => {
    const { request, auth } = await setup()
    const created = await request('/devices', 'POST', { assetCode: 'ROLLBACK', displayName: 'original' }, auth)
    const first = deviceSchema.parse(await created.json())
    await client!.execute("CREATE TRIGGER test_device_audit_failure BEFORE INSERT ON audit_events WHEN NEW.outcome='success' BEGIN SELECT RAISE(ABORT, 'test_device_audit_failure'); END")
    expect((await request('/devices', 'POST', { assetCode: 'NO-WRITE', displayName: 'new' }, auth)).status).toBe(500)
    expect((await request('/devices/' + first.deviceId, 'PUT', { displayName: 'not persisted' }, auth)).status).toBe(500)
    expect((await request('/devices/' + first.deviceId + '/status', 'PUT', { status: 'disabled' }, auth)).status).toBe(500)
    const db = databaseFor(client!)
    expect(await db.query.devices.findFirst({ where: eq(devices.assetCode, 'NO-WRITE') })).toBeUndefined()
    expect(await db.query.devices.findFirst({ where: eq(devices.id, first.deviceId) })).toMatchObject({ displayName: 'original', status: 'enabled', revision: 1 })
    const audit = auditListSchema.parse(await (await request('/system/audit?outcome=failed', 'GET', undefined, auth)).json())
    expect(audit.rows.filter(e => e.resourceType === 'device')).toHaveLength(3)
  }, 30000)
})
