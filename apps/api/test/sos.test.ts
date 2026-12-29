import { afterEach, expect, it } from 'vitest'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { drillDeskSchema, drillReplySchema, drillRowSchema, deviceEnrollSchema, devicePairingSchema, sessionSchema, sosReceiptSchema, handledSosRecordSchema, sosListSchema } from '@starter/contracts'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { databaseFor, openDatabase } from '../src/db/client.js'

async function setup(drill = false) {
  const root = process.env.STARTER_TEST_DIR
  if (!root) throw new Error('Use the isolated test runner')
  const config = loadConfig({
    NODE_ENV: 'test', DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID(),
    DEVICE_PAIRING_KEY: randomBytes(32).toString('hex'),
    DATABASE_PATH: join(mkdtempSync(join(root, 'sos-')), 'sos.sqlite'),
  })
  const home = mkdtempSync(join(root, 'mini-drill-'))
  if (drill) config.computeHome = home
  async function start() {
    const db = await openDatabase(config)
    const app = createApp(db, config)
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    if (!server.listening) await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing port')
    const post = (path: string, headers: Record<string, string>, body?: object, method: 'POST' | 'PUT' | 'GET' = 'POST') =>
      fetch('http://127.0.0.1:' + address.port + path, {
        method, headers: { ...headers, 'Content-Type': 'application/json' },
        ...body ? { body: JSON.stringify(body) } : {}, redirect: 'error',
      })
    return { post, db, close: async () => {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
      db.close()
    } }
  }
  let instance = await start()
  afterEachCleanup = () => instance.close()
  const login = { username: 'sos-test', password: 'fixture-' + randomUUID() }
  await bootstrapAdmin(databaseFor(instance.db), login)
  const origin = config.trustedOrigins[0]!
  const res = await instance.post('/auth/login', { origin }, login)
  const admin = { origin, cookie: res.headers.get('set-cookie')!.split(';')[0]!,
    'x-csrf-token': sessionSchema.parse(await res.json()).csrfToken }
  async function enroll() {
    const device = await instance.post('/devices', admin, { assetCode: randomUUID(), displayName: '求助隔离测试', ...(drill ? { terminalType: 'esp32' } : {}) })
    const { deviceId } = await device.json() as { deviceId: string }
    const path = '/devices/' + deviceId
    const { pairingCode } = devicePairingSchema.parse(await (await instance.post(path + '/pairing-code', admin)).json())
    const env = { 'X-Jianqu-Environment': 'TEST' }
    const enrollment = await instance.post('/device/v1/enroll', env, { pairingCode, installationId: randomUUID() })
    const { deviceToken } = deviceEnrollSchema.parse(await enrollment.json())
    const headers = { ...env, Authorization: 'Bearer ' + deviceToken }
    return { deviceId,
      wifi: (event: object, extra = {}, query = '?drill=mini') =>
        instance.post('/device/v1/sos' + query, { ...headers, ...extra }, event),
      send: (event: object, extra = {}) => instance.post('/device/v1/sos', { ...headers, ...extra }, event),
      revoke: () => instance.post(path + '/revoke', admin),
      disable: () => instance.post(path + '/status', admin, { status: 'disabled' }, 'PUT') }
  }
  async function staff(role: 'operator' | 'admin') {
    const user = { username: 'sos-' + role, password: 'test-only-' + randomUUID() }
    const created = await instance.post('/accounts', admin, { ...user, role, avatarUrl: null, nickname: null })
    expect(created.status).toBe(201)
    const response = await instance.post('/auth/login', { origin }, user)
    return { origin, cookie: response.headers.get('set-cookie')!.split(';')[0]!,
      'x-csrf-token': sessionSchema.parse(await response.json()).csrfToken }
  }
  return { enroll, admin, staff, home,
    post: (path: string, headers: Record<string,string>, body?: object, method: 'GET'|'POST' = 'POST') =>
      instance.post(path, headers, body, method),
    enable: (id: string, actor: Record<string, string>, enabled: boolean) =>
      instance.post('/accounts/' + id + '/status', actor, { enabled }, 'PUT'),
    list: (headers: Record<string, string>, query = '') => instance.post('/sos' + query, headers, undefined, 'GET'),
    mark: (headers: Record<string, string>, id: string) => instance.post('/sos/' + id + '/handle', headers),
    sql: (query: string) => instance.db.execute(query),
    restart: async () => { await instance.close(); instance = await start() },
    count: async () => (await instance.db.execute('SELECT count(*) AS n FROM sos_events')).rows[0]?.n,
    makeReadOnly: () => instance.db.execute('PRAGMA query_only = ON') }
}

let afterEachCleanup: (() => Promise<void>) | undefined
afterEach(async () => { const cleanup = afterEachCleanup; afterEachCleanup = undefined; await cleanup?.() })

it('acknowledges one committed event across concurrent retries, lost reply and restart without voice or lease', async () => {
  const lab = await setup()
  const a = await lab.enroll(), b = await lab.enroll()
  const event = { eventId: randomUUID(), source: 'screen' }
  const burst = await Promise.all(Array.from({ length: 6 }, () => a.send(event)))
  expect(burst.map(r => r.status).sort()).toEqual([200, 200, 200, 200, 200, 201])
  const replies = await Promise.all(burst.map(async r => {
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.headers.get('x-request-id')).toBeTruthy()
    return sosReceiptSchema.parse(await r.json())
  }))
  for (const receipt of replies) expect(receipt).toEqual(replies[0])
  expect(replies[0]).toMatchObject({ ...event, status: 'received', deviceId: a.deviceId, environment: 'TEST' })
  await lab.restart()
  expect(await lab.count()).toBe(1)
  const retry = await a.send(event)
  expect(retry.status).toBe(200)
  expect(await retry.json()).toEqual(replies[0])
  expect((await a.send({ ...event, source: 'voice' })).status).toBe(409)
  const other = await b.send(event)
  expect(other.status).toBe(201)
  expect(sosReceiptSchema.parse(await other.json()).receiptId).not.toBe(replies[0]!.receiptId)
  expect(await lab.count()).toBe(2)
})

it('rejects unbound, revoked, disabled, wrong-environment and malformed requests', async () => {
  const lab = await setup()
  const a = await lab.enroll(), b = await lab.enroll()
  const event = { eventId: randomUUID(), source: 'button' }
  expect((await a.send(event, { Authorization: '' })).status).toBe(401)
  expect((await a.send(event, { 'X-Jianqu-Environment': 'PROD' })).ok).toBe(false)
  expect((await a.send({ ...event, deviceId: b.deviceId })).status).toBe(400)
  expect((await a.send({ ...event, source: 'model' })).status).toBe(400)
  expect((await a.send({ ...event, eventId: 'invalid' })).status).toBe(400)
  expect((await a.revoke()).ok).toBe(true)
  expect((await b.disable()).ok).toBe(true)
  expect((await a.send(event)).ok).toBe(false)
  expect((await b.send(event)).ok).toBe(false)
  expect(await lab.count()).toBe(0)
})

it('never returns a receipt when SQLite rejects writes', async () => {
  const lab = await setup()
  const a = await lab.enroll()
  await lab.makeReadOnly()
  const response = await a.send({ eventId: randomUUID(), source: 'screen' })
  expect(response.status).toBe(500)
  expect(await response.text()).not.toContain('receiptId')
  expect(await lab.count()).toBe(0)
})

it('restricts staff writes, filters by receipt and retains the first handler and original device receipt', async () => {
  const lab = await setup()
  const second = await lab.staff('admin')
  const operator = await lab.staff('operator')
  const device = await lab.enroll()
  const input = { eventId: randomUUID(), source: 'screen' }
  const receipt = sosReceiptSchema.parse(await (await device.send(input)).json())
  const id = receipt.receiptId
  await device.send({ eventId: randomUUID(), source: 'button' })
  expect((await lab.list({})).status).toBe(401)
  expect((await lab.mark({}, id)).status).toBe(401)
  expect((await lab.mark(operator, id)).status).toBe(403)
  expect((await lab.mark({ ...lab.admin, origin: 'https://bad.invalid' }, id)).status).toBe(403)
  expect((await lab.mark({ ...lab.admin, 'x-csrf-token': '' }, id)).status).toBe(403)
  expect((await lab.mark(lab.admin, randomUUID())).status).toBe(404)
  expect((await lab.list(operator, '?source=fake')).status).toBe(400)
  expect((await lab.list(operator, '?from=3&to=2')).status).toBe(400)
  const list = async (query: string) => {
    const response = await lab.list(operator, query)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    return sosListSchema.parse(await response.json())
  }
  const page = await list('?status=pending&pageSize=1&page=2&search=' + device.deviceId)
  expect(page.total).toBe(2)
  expect(page.rows).toHaveLength(1)
  const at = receipt.receivedAt
  expect((await list('?source=screen&status=pending&from=' + at + '&to=' + at)).rows)
    .toMatchObject([{ receiptId: id, handledBy: null, handledAt: null, displayName: '求助隔离测试' }])
  expect((await list('?search=%25')).total).toBe(0)
  const results = await Promise.all([lab.admin, second, lab.admin].map(async headers => {
    const response = await lab.mark(headers, id)
    expect(response.status).toBe(200)
    return handledSosRecordSchema.parse(await response.json())
  }))
  const first = results[0]!
  expect(['sos-test', 'sos-admin']).toContain(first.handledBy)
  expect(results).toEqual([first, first, first])
  await lab.restart()
  expect((await list('?search=' + id + '&status=handled')).rows).toEqual([first])
  expect((await list('?status=pending')).total).toBe(1)
  expect(await (await device.send(input)).json()).toEqual(receipt)
  const audits = await lab.sql("select actor_username, resource_id, outcome from audit_events where action='sos.handle'")
  expect(audits.rows.filter(row => row.outcome === 'success'))
    .toEqual([{ actor_username: first.handledBy, resource_id: id, outcome: 'success' }])
  expect(audits.rows.some(row => row.outcome === 'denied' && row.actor_username === 'sos-operator')).toBe(true)
})

it('rolls back handling if the success audit cannot commit', async () => {
  const lab = await setup()
  const device = await lab.enroll()
  const receipt = sosReceiptSchema.parse(await (await device.send({ source: 'voice', eventId: randomUUID() })).json())
  await lab.sql(`create trigger refuse_audit before insert on audit_events
    when new.action='sos.handle' and new.outcome='success' begin select raise(abort, 'rollback'); end`)
  expect((await lab.mark(lab.admin, receipt.receiptId)).status).toBe(500)
  expect((await lab.sql('select * from sos_handling')).rows).toHaveLength(0)
  expect((await lab.sql("select * from audit_events where action='sos.handle' and outcome='failed'")).rows).toHaveLength(1)
})

it('preserves unhandled receipts and audit history across the 0018 upgrade', async () => {
  const root = process.env.STARTER_TEST_DIR
  if (!root) throw new Error('Use the isolated test runner')
  const dir = mkdtempSync(join(root, 'sos-upgrade-'))
  const original = fileURLToPath(new URL('../db/migrations/', import.meta.url))
  const old = join(dir, 'migrations')
  mkdirSync(join(old, 'meta'), { recursive: true })
  const journal = JSON.parse(readFileSync(join(original, 'meta/_journal.json'), 'utf8'))
  journal.entries = journal.entries.slice(0, 19)
  for (const entry of journal.entries) copyFileSync(join(original, entry.tag + '.sql'), join(old, entry.tag + '.sql'))
  writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'test.sqlite') })
  const client = createClient({ url: config.databaseUrl, concurrency: 1 })
  const receiptId = randomUUID(), deviceId = randomUUID(), auditId = randomUUID()
  try {
    await migrate(databaseFor(client), { migrationsFolder: old })
    await client.execute({ sql: "insert into devices(id, asset_code, display_name, created_at, updated_at) values (?, 'LEGACY', '旧设备', 1, 1)", args: [deviceId] })
    await client.execute({ sql: "insert into sos_events(receipt_id,device_id,event_id,source,received_at) values (?,?,?,'screen',1)", args: [receiptId, deviceId, randomUUID()] })
    await client.execute({ sql: "insert into audit_events(id,occurred_at,action,resource_type,resource_id,outcome,request_id) values (?,1,'device.create','device',?,'success',?)", args: [auditId, deviceId, randomUUID()] })
  } finally { client.close() }
  const db = await openDatabase(config)
  try {
    expect((await db.execute('select receipt_id,handled_at from sos_events left join sos_handling using(receipt_id)')).rows)
      .toEqual([{ receipt_id: receiptId, handled_at: null }])
    expect((await db.execute('select id,resource_id from audit_events')).rows).toEqual([{ id: auditId, resource_id: deviceId }])
  } finally { db.close() }
})

async function drillLab() {
  const lab = await setup(true)
  const device = await lab.enroll()
  const key = randomBytes(32)
  const row = (await lab.sql('SELECT issued_at, installation_id FROM device_credentials')).rows[0]!
  const grant = { deviceId: device.deviceId, installationId: row.installation_id,
    credentialIssuedAt: row.issued_at, key: key.toString('hex'), expiresAt: Date.now() + 3600000 }
  const file = join(lab.home, 'mini-drill.json')
  const bind = { deviceId: device.deviceId, elderId: 'demo-01' }
  const root = '/sos/drill'
  const desk = () => lab.post(root, lab.admin, undefined, 'GET')
  expect((await desk()).status).toBe(404)
  writeFileSync(file, JSON.stringify(grant), { mode: 0o600 })
  const access = await lab.post(root + '/bind', lab.admin, bind)
  expect(access.status).toBe(200)
  const { code } = await access.json() as { code: string }
  const headers = { 'X-Jianqu-Environment': 'TEST', Authorization: 'MiniDrill ' + code }
  const send = (data: object, extra = {}) => lab.post('/device/v1/sos', { ...headers, ...extra }, data)
  const sign = (data: Buffer) => Buffer.concat([data, createHmac('sha256', key).update(data).digest().subarray(0, 10)]).toString('hex')
  const nonce = randomBytes(8)
  const event = { action: 'submit', transport: 'cellular', frame: sign(Buffer.concat([Buffer.from('XS'), nonce])) }
  const direct = { ...event, transport: 'wifi' }
  return { ...lab, desk, send, event, device, root, bind, code, grant, file, direct,
    nextFrame: () => sign(Buffer.concat([Buffer.from('XS'), randomBytes(8)])),
    ack: sign(Buffer.concat([Buffer.from('AS'), nonce])) }
}

it('keeps signed drills separate, acknowledges only a committed event, and purges the ephemeral fix on close', async () => {
  const lab = await drillLab()
  expect((await lab.post(lab.root + '/bind', await lab.staff('operator'), lab.bind)).status).toBe(403)
  expect((await lab.post(lab.root + '/bind', { ...lab.admin, origin: 'https://invalid.test' }, lab.bind)).status).toBe(403)
  expect((await lab.post(lab.root + '/bind', lab.admin, { ...lab.bind, deviceId: randomUUID() })).status).toBe(400)
  const position = { source: 'phone', latitude: 1.2345, longitude: 5.4321, accuracyM: 42, sampledAt: Date.now() }
  const event = { ...lab.event, position }
  const burst = await Promise.all([lab.send(event), lab.send(event)])
  expect(burst.map(x => x.status).sort()).toEqual([200, 201])
  const receipt = await burst[0]!.json() as { receiptId: string }
  expect(await burst[1]!.json()).toEqual(receipt)
  expect(receipt).toMatchObject({ drill: true, stage: 'received', ack: lab.ack })
  expect(await lab.count()).toBe(0)
  expect(await (await lab.desk()).json()).toMatchObject({ rows: [{ position, elderId: 'demo-01' }] })
  expect((await lab.post(lab.root + '/bind', lab.admin, lab.bind)).status).toBe(409)
  const path = lab.root + '/' + receipt.receiptId
  const close = (version = 2) => lab.post(path + '/close', lab.admin, { outcome: 'confirmed', version })
  expect((await close()).status).toBe(409)
  const accept = () => lab.post(path + '/accept', lab.admin)
  expect((await Promise.all([accept(), accept()])).map(x => x.status).sort()).toEqual([200,409])
  const status = () => lab.send({ action: 'status', receiptId: receipt.receiptId })
  expect(await (await status()).json()).toMatchObject({ stage: 'accepted' })
  expect((await close()).status).toBe(409)
  expect((await lab.post(path + '/progress', lab.admin, { action: 'elder_reached', version: 1 })).status).toBe(200)
  expect((await close(1)).status).toBe(409)
  expect((await lab.post(path + '/close', lab.admin, { outcome: 'confirmed' })).status).toBe(400)
  expect((await close()).status).toBe(200)
  expect((await close()).status).toBe(409)
  expect((await lab.send(event)).status).toBe(200)
  expect(await (await lab.desk()).json()).toMatchObject({ rows: [{ position: null, outcome: 'confirmed', acceptedBy: 'sos-test' }] })
  await lab.restart()
  expect(await (await status()).json()).toMatchObject({ stage: 'closed', outcome: 'confirmed' })
  const audit = (await lab.sql("SELECT * FROM audit_events WHERE resource_type='sos' AND outcome='success'")).rows
  expect(audit).toHaveLength(4)
  expect(JSON.stringify(audit)).not.toContain(lab.code)
  expect(JSON.stringify((await lab.sql('SELECT * FROM mini_drills')).rows)).not.toContain('1.2345')
  expect((await lab.post(lab.root + '/revoke', lab.admin, { deviceId: lab.device.deviceId })).status).toBe(204)
  expect((await status()).status).toBe(401)
}, 20000)

it('ignores stale positions and denies invalid frames, wrong scope, expired grants and revoked devices', async () => {
  const lab = await drillLab()
  const event = { ...lab.event, position: { source: 'phone', latitude: 1, longitude: 2, accuracyM: 1, sampledAt: 1 } }
  expect((await lab.send(event, { 'X-Jianqu-Environment': 'PROD' })).status).toBe(409)
  expect((await lab.send(event, { Authorization: 'MiniDrill ' + randomBytes(12).toString('base64url') })).status).toBe(401)
  expect((await lab.send({ ...event, frame: '5853' + '0'.repeat(36) })).status).toBe(401)
  expect((await lab.send({ ...event, frame: '5843' + '0'.repeat(36) })).status).toBe(400)
  writeFileSync(lab.file, JSON.stringify({ ...lab.grant, expiresAt: 1 }))
  expect((await lab.send(event)).status).toBe(401)
  writeFileSync(lab.file, JSON.stringify(lab.grant))
  expect((await lab.send(event)).status).toBe(201)
  expect(await (await lab.desk()).json()).toMatchObject({ rows: [{ position: null }] })
  await lab.device.revoke()
  expect((await lab.send(event)).status).toBe(401)
}, 15000)
it('does not acknowledge a failed drill insert', async () => {
  const lab = await drillLab()
  await lab.makeReadOnly()
  expect((await lab.send(lab.event)).status).toBe(500)
  const failed = await lab.device.wifi(lab.direct)
  expect(failed.status).toBe(500)
  expect(await failed.text()).not.toContain('ack')
}, 15000)

it('deduplicates both channels and allows exactly one timely fix, without trusting another credential', async () => {
  const lab = await drillLab()
  const wifi = lab.device.wifi
  const other = await lab.enroll()
  const position = { source: 'phone', latitude: 1.2345, longitude: 5.4321, accuracyM: 41, sampledAt: Date.now() }
  expect((await other.wifi(lab.direct)).status).toBe(401)
  expect((await wifi(lab.direct, { 'X-Jianqu-Environment': 'PROD' })).status).toBe(409)
  expect((await wifi({ ...lab.direct, position })).status).toBe(400)
  expect((await wifi(lab.event)).status).toBe(400)
  expect((await wifi(lab.direct, {}, '?drill=mini&drill=other')).status).toBe(400)
  expect((await wifi({ eventId: randomUUID(), source: 'button' })).status).toBe(400)
  expect((await lab.device.send(lab.direct)).status).toBe(400)
  expect((await lab.send(lab.direct)).status).toBe(400)
  expect((await wifi({ ...lab.direct, frame: '5853' + '0'.repeat(36) })).status).toBe(401)
  // Lose the first HTTP response. Both senders retry the same event.
  expect((await wifi(lab.direct)).status).toBe(201)
  const replay = await Promise.all([lab.send({ ...lab.event, position }), wifi(lab.direct)])
  expect(replay.map(r => r.status)).toEqual([200, 200])
  const first = drillReplySchema.parse(await replay[0]!.json())
  expect(first.ack).toBe(lab.ack)
  expect(await replay[1]!.json()).toEqual(first)
  await lab.send({ ...lab.event, position: { ...position, accuracyM: 1 } })
  const read = async () => drillDeskSchema.parse(await (await lab.desk()).json()).rows
  expect(await read()).toMatchObject([{ receiptId: first.receiptId, wifiAt: first.receivedAt,
    cellularAt: expect.any(Number), position }])
  await lab.restart()
  await lab.send({ ...lab.event, position })
  expect((await read())[0]?.position).toBeNull()
  const frame = lab.nextFrame()
  const burst = await Promise.all([wifi({ ...lab.direct, frame }), lab.send({ ...lab.event, frame })])
  expect(burst.map(r => r.status).sort()).toEqual([200, 201])
  expect(await burst[0]!.json()).toEqual(await burst[1]!.json())
  expect(await read()).toHaveLength(2)
  expect(await lab.count()).toBe(0)
  expect((await lab.device.disable()).ok).toBe(true)
  expect((await wifi(lab.direct)).status).toBe(401)
  expect((await lab.send(lab.event)).status).toBe(401)
}, 20000)

it('keeps ownership during handoff, rejects blind closure, and isolates a replacement binding', async () => {
  const lab = await drillLab()
  const second = await lab.staff('admin')
  const receipt = drillReplySchema.parse(await (await lab.device.wifi(lab.direct)).json())
  const path = lab.root + '/' + receipt.receiptId
  const close = (actor = lab.admin, version = 6) => lab.post(path + '/close', actor, { outcome: 'cancelled', version })
  const step = (action: string, version: number, actor = lab.admin) =>
    lab.post(path + '/progress', actor, { action, version })
  expect((await step('handoff', 0)).status).toBe(409)
  expect((await lab.post(path + '/accept', lab.admin)).ok).toBe(true)
  expect((await step('elder_reached', 1, await lab.staff('operator'))).status).toBe(403)
  expect((await step('handoff', 1, { ...lab.admin, origin: 'https://invalid.test' })).status).toBe(403)
  expect((await step('helper_en_route', 1)).status).toBe(200)
  expect((await close(lab.admin, 2)).status).toBe(409)
  expect((await step('takeover', 2, second)).status).toBe(409)
  expect((await step('handoff', 2)).ok).toBe(true)
  expect((await step('takeover', 3)).status).toBe(409)
  expect((await step('elder_no_answer', 3)).ok).toBe(true)
  expect((await step('takeover', 3, second)).status).toBe(409)
  const next = drillRowSchema.parse(await (await step('takeover', 4, second)).json())
  expect(next).toMatchObject({ owner: 'sos-admin', acceptedBy: 'sos-test', handoffPending: false, version: 5 })
  expect((await step('elder_reached', 5)).status).toBe(409)
  expect((await lab.post(lab.root + '/revoke', lab.admin, { deviceId: lab.device.deviceId })).status).toBe(204)
  const bind = () => lab.post(lab.root + '/bind', lab.admin, { ...lab.bind, elderId: 'demo-02' })
  expect((await bind()).status).toBe(409)
  expect((await lab.device.wifi(lab.direct)).status).toBe(401)
  expect((await lab.send(lab.event)).status).toBe(401)
  expect((await step('helper_arrived', 5, second)).status).toBe(200)
  expect((await close()).status).toBe(409)
  const closed = drillRowSchema.parse(await (await close(second)).json())
  expect(closed).toMatchObject({ stage: 'closed', outcome: 'cancelled', closedBy: 'sos-admin' })
  expect(closed.history.map(item => item.action)).toEqual(['helper_en_route','handoff','elder_no_answer','takeover','helper_arrived'])
  expect((await bind()).ok).toBe(true)
  expect((await lab.device.wifi(lab.direct)).status).toBe(401)
  expect((await lab.send({ action: 'status', receiptId: receipt.receiptId })).status).toBe(401)
  expect((await lab.device.wifi({ ...lab.direct, frame: lab.nextFrame() })).status).toBe(201)
  await lab.restart()
  expect(await (await lab.desk()).json()).toMatchObject({ rows: [{ elderId: 'demo-02' }, closed] })
}, 30000)

it('keeps even the oldest open drill actionable beyond the history limit', async () => {
  const lab = await drillLab()
  const receipt = drillReplySchema.parse(await (await lab.device.wifi(lab.direct)).json())
  await lab.sql(`with recursive extra(n) as (select 1 union all select n+1 from extra where n<50)
    insert into mini_drills(receipt_id, device_id, binding_id, event_id, elder_id, received_at, wifi_at)
    select printf('10000000-0000-4000-8000-%012d', n), device_id, binding_id, printf('%016x', n),
      elder_id, received_at+n, received_at+n from mini_drills cross join extra`)
  const { rows } = drillDeskSchema.parse(await (await lab.desk()).json())
  expect(rows).toHaveLength(51)
  expect(rows.at(-1)?.receiptId).toBe(receipt.receiptId)
  expect((await lab.post(lab.root + '/' + receipt.receiptId + '/accept', lab.admin)).ok).toBe(true)
}, 15000)

it('allows explicit recovery only while the original owner has lost desk access', async () => {
  const lab = await drillLab()
  const relief = await lab.staff('admin')
  const receipt = drillReplySchema.parse(await (await lab.device.wifi(lab.direct)).json())
  const path = lab.root + '/' + receipt.receiptId
  const claim = () => lab.post(path + '/progress', relief, { action: 'takeover', version: 1 })
  const user = (await lab.sql("select id from users where username='sos-test'")).rows[0]!.id as string
  expect((await lab.post(path + '/accept', lab.admin)).status).toBe(200)
  expect((await claim()).status).toBe(409)
  expect((await lab.enable(user, relief, false)).ok).toBe(true)
  expect(await (await lab.post(lab.root, relief, undefined, 'GET')).json()).toMatchObject({
    rows: [{ owner: 'sos-test', ownerUnavailable: true, handoffPending: false }],
  })
  expect((await lab.enable(user, relief, true)).ok).toBe(true)
  expect((await claim()).status).toBe(409)
  expect((await lab.enable(user, relief, false)).ok).toBe(true)
  const recovered = drillRowSchema.parse(await (await claim()).json())
  expect(recovered).toMatchObject({ owner: 'sos-admin', acceptedBy: 'sos-test', history: [{ action: 'takeover' }] })
  expect((await lab.post(path + '/close', relief, { outcome: 'confirmed', version: 2 })).status).toBe(409)
}, 20000)

it('cannot fall through to ordinary SOS when the drill handler is disabled', async () => {
  const lab = await setup()
  const badge = await lab.enroll()
  expect((await badge.wifi({ eventId: randomUUID(), source: 'button' })).status).toBe(404)
  expect(await lab.count()).toBe(0)
}, 15000)
