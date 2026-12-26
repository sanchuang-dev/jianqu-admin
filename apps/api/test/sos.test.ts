import { afterEach, expect, it } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { deviceEnrollSchema, devicePairingSchema, sessionSchema, sosReceiptSchema } from '@starter/contracts'
import { createApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { databaseFor, openDatabase } from '../src/db/client.js'

async function setup() {
  const root = process.env.STARTER_TEST_DIR
  if (!root) throw new Error('Use the isolated test runner')
  const config = loadConfig({
    NODE_ENV: 'test', DEVICE_API_ENV: 'TEST', DEVICE_DB_ID: randomUUID(),
    DEVICE_PAIRING_KEY: randomBytes(32).toString('hex'),
    DATABASE_PATH: join(mkdtempSync(join(root, 'sos-')), 'sos.sqlite'),
  })
  async function start() {
    const db = await openDatabase(config)
    const app = createApp(db, config)
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    if (!server.listening) await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing port')
    const post = (path: string, headers: Record<string, string>, body?: object, method: 'POST' | 'PUT' = 'POST') =>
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
    const device = await instance.post('/devices', admin, { assetCode: randomUUID(), displayName: '求助隔离测试' })
    const { deviceId } = await device.json() as { deviceId: string }
    const path = '/devices/' + deviceId
    const { pairingCode } = devicePairingSchema.parse(await (await instance.post(path + '/pairing-code', admin)).json())
    const env = { 'X-Jianqu-Environment': 'TEST' }
    const enrollment = await instance.post('/device/v1/enroll', env, { pairingCode, installationId: randomUUID() })
    const { deviceToken } = deviceEnrollSchema.parse(await enrollment.json())
    const headers = { ...env, Authorization: 'Bearer ' + deviceToken }
    return { deviceId, send: (event: object, extra = {}) => instance.post('/device/v1/sos', { ...headers, ...extra }, event),
      revoke: () => instance.post(path + '/revoke', admin),
      disable: () => instance.post(path + '/status', admin, { status: 'disabled' }, 'PUT') }
  }
  return { enroll, restart: async () => { await instance.close(); instance = await start() },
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
