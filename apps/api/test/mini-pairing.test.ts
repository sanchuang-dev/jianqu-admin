import { once } from 'node:events'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { serve } from '@hono/node-server'
import { expect, it, vi, onTestFinished } from 'vitest'
import {
  deviceAdmissionSchema, deviceEnrollSchema, devicePairingSchema, deviceSchema, miniPairingSchema,
  sessionSchema, type MiniPairingInput,
} from '@starter/contracts'
import { bootstrapAdmin } from '../src/auth/bootstrap.js'
import { loadConfig } from '../src/config.js'
import { databaseFor, openDatabase } from '../src/db/client.js'
import { createApp } from '../src/app.js'

function qr() {
  const miniProof = randomBytes(32).toString('hex')
  const challenge = createHash('sha256').update(miniProof, 'ascii').digest('hex')
  const expires = Math.floor(Date.now() / 1000) + 120
  return {
    approve: { challenge, expires },
    check: { miniCheck: challenge, expires },
    enroll: { miniProof, expires, installationId: randomUUID() },
  }
}

async function fixture(environment: 'TEST' | 'PROD' = 'TEST') {
  if (!process.env.STARTER_TEST_DIR) throw new Error('Use isolated test runner')
  const config = loadConfig({
    NODE_ENV: 'production', TRUSTED_ORIGINS: 'https://isolated.example.test',
    DEVICE_API_ENV: environment, DEVICE_DB_ID: randomUUID(), DEVICE_PAIRING_KEY: randomBytes(32).toString('hex'),
    DATABASE_PATH: join(mkdtempSync(join(process.env.STARTER_TEST_DIR, 'mini-')), 'temporary.sqlite'),
  })
  const db = await openDatabase(config)
  const app = createApp(db, config)
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  onTestFinished(async () => {
    vi.restoreAllMocks()
    if (server.listening) {
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    }
    db.close()
  })
  if (!server.listening) await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test port')
  const request = (path: string, headers: Record<string, string>, body?: unknown, method = 'POST') =>
    fetch('http://127.0.0.1:' + address.port + path, {
      method, redirect: 'error', headers: { ...headers, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const origin = config.trustedOrigins[0]!
  async function login(user: { username: string; password: string }) {
    const res = await request('/auth/login', { origin }, user)
    expect(res.status).toBe(200)
    return { origin, cookie: res.headers.get('set-cookie')!.split(';')[0]!,
      'x-csrf-token': sessionSchema.parse(await res.json()).csrfToken }
  }
  const user = { username: 'mini-admin', password: 'test-only-' + randomUUID() }
  await bootstrapAdmin(databaseFor(db), user)
  const admin = await login(user)
  async function device(terminalType = 'esp32') {
    const res = await request('/devices', admin, { assetCode: randomUUID(), displayName: '工牌', terminalType })
    expect(res.status).toBe(201)
    return '/devices/' + deviceSchema.parse(await res.json()).deviceId
  }
  const base = await device()
  const wire = (body: unknown) => request('/device/v1/enroll', { 'X-Jianqu-Environment': environment }, body)
  const approve = (input: MiniPairingInput, target = base) => request(target + '/mini-pairing', admin, input)
  const status = (input: MiniPairingInput, target = base) => request(target + '/mini-pairing/status', admin, input)
  return { db, request, admin, login, device, base, approve, status, wire }
}

it('pairs a TEST Mini once via the QR shown, without authorizing rentals or disclosing its credential', async () => {
  const { db, request, admin, base, approve, wire, status, device } = await fixture()
  const another = await device()
  const a = qr()
  expect(await (await wire(a.check)).json()).toEqual({ ready: false })
  expect((await wire(a.enroll)).status).toBe(401)
  const accepted = await approve(a.approve)
  expect(accepted.status).toBe(201)
  expect(accepted.headers.get('cache-control')).toBe('no-store')
  expect(miniPairingSchema.parse(await accepted.json())).toEqual({ expiresAt: a.approve.expires * 1000 })
  expect(await (await status(a.approve)).json()).toEqual({ state: 'waiting' })
  expect((await status(a.approve, another)).status).toBe(404)
  expect((await status({ ...a.approve, expires: a.approve.expires - 1 })).status).toBe(404)
  expect((await approve({ ...a.approve, expires: a.approve.expires - 1 }, another)).status).toBe(409)
  expect(await (await wire({ ...a.check, expires: a.check.expires - 1 })).json()).toEqual({ ready: false })
  expect((await wire({ ...a.enroll, expires: a.enroll.expires - 1 })).status).toBe(401)
  expect((await wire({ ...a.enroll, miniProof: a.approve.challenge })).status).toBe(401)
  expect(await (await wire(a.check)).json()).toEqual({ ready: true })
  const responses = await Promise.all([wire(a.enroll), wire(a.enroll)])
  expect(responses.map(r => r.status).sort()).toEqual([201, 401])
  const result = deviceEnrollSchema.parse(await responses.find(r => r.status === 201)!.json())
  expect(result.deviceId).toBe(base.slice('/devices/'.length))
  expect(await (await wire(a.check)).json()).toEqual({ ready: false })
  expect((await wire(a.enroll)).status).toBe(401)
  expect((await approve(qr().approve)).status).toBe(409)
  expect(await (await status(a.approve)).json()).toEqual({ state: 'paired' })
  const admission = await request('/device/v1/admission', {
    'X-Jianqu-Environment': 'TEST', authorization: 'Bearer ' + result.deviceToken,
  }, undefined, 'GET')
  expect(deviceAdmissionSchema.parse(await admission.json()).accessState).toBe('NOT_RENTED')
  const audit = (await db.execute("SELECT * FROM audit_events WHERE action IN ('device.pairing_code','device.enroll')")).rows
  expect(audit).toContainEqual(expect.objectContaining({ actor_username: 'mini-admin', action: 'device.pairing_code', outcome: 'success' }))
  expect(audit).toContainEqual(expect.objectContaining({ actor_id: result.deviceId, action: 'device.enroll', outcome: 'success' }))
  const stored = JSON.stringify([audit, (await db.execute('SELECT * FROM device_pairing_codes')).rows,
    (await db.execute('SELECT * FROM device_credentials')).rows])
  for (const value of [a.enroll.miniProof, a.approve.challenge, result.deviceToken]) expect(stored).not.toContain(value)
  expect((await request(base + '/revoke', admin)).status).toBe(204)
  expect((await approve(a.approve)).status).toBe(409)
  expect(await (await status(a.approve)).json()).toEqual({ state: 'replaced' })
  const b = qr()
  expect((await approve(b.approve)).status).toBe(201)
  expect((await wire(b.enroll)).status).toBe(201)
  expect(await (await status(a.approve)).json()).toEqual({ state: 'replaced' })
  expect(await (await status(b.approve)).json()).toEqual({ state: 'paired' })
}, 20000)

it('requires a trusted admin session, explicit TEST environment, valid proof schema and enabled ESP32', async () => {
  const { db, request, admin, login, device, base, wire, approve } = await fixture()
  const a = qr()
  const user = { username: 'mini-operator', password: 'test-only-' + randomUUID() }
  expect((await request('/accounts', admin, { ...user, role: 'operator', nickname: null, avatarUrl: null })).status).toBe(201)
  const op = await login(user)
  for (const path of [base + '/mini-pairing', base + '/mini-pairing/status']) {
    expect((await request(path, {}, a.approve)).status).toBe(401)
    expect((await request(path, op, a.approve)).status).toBe(403)
    expect((await request(path, { ...admin, origin: 'https://other.example.test' }, a.approve)).status).toBe(403)
    expect((await request(path, { ...admin, 'x-csrf-token': '' }, a.approve)).status).toBe(403)
  }
  expect((await request('/device/v1/enroll', { 'X-Jianqu-Environment': 'PROD' }, a.check)).status).toBe(409)
  expect((await wire({ ...a.enroll, ...a.check })).status).toBe(400)
  expect((await wire({ ...a.enroll, miniProof: 'A'.repeat(64) })).status).toBe(400)
  expect((await wire({ ...a.check, extra: true })).status).toBe(400)
  expect((await approve({ ...a.approve, challenge: 'xyz' })).status).toBe(400)
  expect((await approve({ ...a.approve, expires: a.approve.expires * 1000 })).status).toBe(400)
  expect((await approve({ ...a.approve, expires: a.approve.expires + 60 })).status).toBe(400)
  expect((await approve({ ...a.approve, expires: a.approve.expires - 120 })).status).toBe(400)
  expect((await approve(a.approve, await device('android'))).status).toBe(409)
  expect((await request(base + '/status', admin, { status: 'disabled' }, 'PUT')).status).toBe(200)
  expect((await approve(a.approve)).status).toBe(409)
  expect((await db.execute('SELECT * FROM device_pairing_codes')).rows).toHaveLength(0)
}, 20000)

it('does not expose any Mini operation on an isolated PROD-mode binding', async () => {
  const { db, wire, approve, status } = await fixture('PROD')
  const a = qr()
  for (const res of [await wire(a.check), await wire(a.enroll), await approve(a.approve), await status(a.approve)]) {
    expect(res.status).toBe(404)
  }
  expect((await db.execute('SELECT * FROM device_enroll_limits')).rows).toHaveLength(0)
  expect((await db.execute('SELECT * FROM device_pairing_codes')).rows).toHaveLength(0)
}, 20000)

it('respects revocation, replacement, type changes, the exact deadline and legacy pairing', async () => {
  const { db, request, admin, base, wire, approve, status } = await fixture()
  const a = qr()
  const old = devicePairingSchema.parse(await (await request(base + '/pairing-code', admin)).json())
  expect((await approve(a.approve)).status).toBe(201)
  expect((await wire({ pairingCode: old.pairingCode, installationId: randomUUID() })).status).toBe(401)
  const b = qr()
  expect((await approve(b.approve)).status).toBe(201)
  expect((await wire(a.enroll)).status).toBe(401)
  expect((await approve(a.approve)).status).toBe(409)
  expect(await (await status(a.approve)).json()).toEqual({ state: 'replaced' })
  expect((await request(base + '/revoke', admin)).status).toBe(204)
  expect((await wire(b.enroll)).status).toBe(401)
  const c = qr()
  expect((await approve(c.approve)).status).toBe(201)
  await db.execute("UPDATE devices SET terminal_type='android'")
  expect(await (await wire(c.check)).json()).toEqual({ ready: false })
  expect((await wire(c.enroll)).status).toBe(401)
  await db.execute("UPDATE devices SET terminal_type='esp32'")
  const d = qr()
  expect((await approve(d.approve)).status).toBe(201)
  vi.spyOn(Date, 'now').mockReturnValue(d.approve.expires * 1000)
  expect((await wire(d.enroll)).status).toBe(401)
  expect(await (await status(d.approve)).json()).toEqual({ state: 'expired' })
  expect(await (await wire(d.check)).json()).toEqual({ ready: false })
  const next = devicePairingSchema.parse(await (await request(base + '/pairing-code', admin)).json())
  expect((await wire({ pairingCode: next.pairingCode, installationId: randomUUID() })).status).toBe(201)
}, 20000)

it('serializes competing approvals, preserves audit rollback and isolates polling limits', async () => {
  const { db, wire, approve, status, base, device } = await fixture()
  const a = qr(), b = qr()
  const targets = [base, await device()]
  const results = await Promise.all(targets.map(target => approve(a.approve, target)))
  expect(results.map(r => r.status).sort()).toEqual([201, 409])
  const winner = targets[results.findIndex(r => r.status === 201)]!
  await db.execute("CREATE TRIGGER test_mini_audit BEFORE INSERT ON audit_events WHEN NEW.outcome='success' BEGIN SELECT RAISE(ABORT,'audit failure'); END")
  expect((await approve(b.approve, winner)).status).toBe(500)
  expect((await wire(a.enroll)).status).toBe(500)
  await db.execute('DROP TRIGGER test_mini_audit')
  expect(await (await wire(a.check)).json()).toEqual({ ready: true })
  const clock = Math.floor(Date.now() / 60000)
  vi.spyOn(Date, 'now').mockReturnValue(clock * 60000 + 59_999)
  for (const bucket of ['mini-check', 'mini-status']) {
    await db.execute({ sql: 'INSERT OR REPLACE INTO device_enroll_limits (key,window,attempts) VALUES (?,?,?)', args: [bucket + ':global', clock, 120] })
  }
  for (const r of [await wire(a.check), await status(a.approve, winner)]) {
    expect(r.status).toBe(429)
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0)
  }
  expect((await wire(a.enroll)).status).toBe(201)
}, 20000)

it('limits polling by source and admin independently without consuming an enrollment attempt', async () => {
  const { wire, approve, status } = await fixture()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
  const a = qr()
  expect((await approve(a.approve)).status).toBe(201)
  for (let i = 0; i < 30; i++) {
    expect(await (await wire(a.check)).json()).toEqual({ ready: true })
    expect(await (await status(a.approve)).json()).toEqual({ state: 'waiting' })
  }
  expect((await wire(a.check)).status).toBe(429)
  expect((await status(a.approve)).status).toBe(429)
  expect((await wire(a.enroll)).status).toBe(201)
  clock.mockReturnValue(Date.now() + 120_000)
  expect(await (await wire(a.check)).json()).toEqual({ ready: false })
  expect(await (await status(a.approve)).json()).toEqual({ state: 'paired' })
}, 20000)
