import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { deviceEnrollSchema, devicePairingSchema, deviceSchema, sessionSchema, voiceGrantSchema, type VoiceGrant } from '@starter/contracts'
import { changeGrant, followLease, voiceDeadline } from '../src/voice/grant.js'
import { voiceFixture } from './fixtures/voice-http.js'

const root = process.env.STARTER_TEST_DIR
if (!root) throw new Error('Use isolated test runner')
const day = 86_400_000
type Fixture = Awaited<ReturnType<typeof voiceFixture>>

function manager(f: Fixture) {
  const deviceId = f.identity.deviceId
  const path = f.base + '/devices/' + deviceId
  const url = path + '/voice-grant'
  const headers = { ...f.staff, 'content-type': 'application/json' }
  const read = async () => {
    const res = await fetch(url, { headers })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    return voiceGrantSchema.parse(await res.json())
  }
  const put = ({ deviceRevision, revision }: VoiceGrant, input: object, extra = {}) =>
    fetch(url, { method: 'PUT', headers: { ...headers, ...extra }, body: JSON.stringify({ deviceId, deviceRevision, revision, ...input }) })
  const set = async (current: VoiceGrant, input: object) => {
    const res = await put(current, input)
    expect(res.status).toBe(200)
    const state = voiceGrantSchema.parse(await res.json())
    expect(state.revision).toBe(current.revision + 1)
    return state
  }
  return { read, set, put, headers, url, path }
}

it('uses server time at expiration and never extends rent or resumes an explicit pause on expiry', () => {
  const version = { deviceId: randomUUID(), deviceRevision: 1, revision: 0 }
  const first = changeGrant(followLease, { ...version, action: 'open', days: 2 }, 100)!
  const later = 100 + 3 * day
  expect(voiceDeadline(first, null)).toBe(100 + 2 * day)
  expect(voiceDeadline(first, later)).toBe(later)
  expect(voiceDeadline({ ...first, paused: true }, later)).toBe(0)
  expect(changeGrant(first, { ...version, action: 'renew', days: 1 }, later)?.expiresAt).toBe(later + day)
})

it('grants without creating an order, persists pause across requests, and leaves commercial admission and SOS alone', async () => {
  const f = await voiceFixture(root!, null)
  try {
    const { read, set } = manager(f)
    const auth = { 'X-Jianqu-Environment': 'TEST', Authorization: 'Bearer ' + f.identity.deviceToken }
    const admission = async () => (await fetch(f.base + '/device/v1/admission', { headers: auth })).json()
    const before = await read()
    expect(before).toMatchObject({ authorized: false, mode: 'lease', revision: 0, servicesConfigured: false })
    const timed = await set(before, { action: 'open', days: 30 })
    expect(timed.expiresAt).toBe(timed.serverTime + 30 * day)
    expect(timed.authorized).toBe(true)
    expect(await admission()).toMatchObject({ accessState: 'NOT_RENTED', leaseExpiresAt: null })
    expect((await f.db.execute('SELECT count(*) AS n FROM rental_orders')).rows[0]?.n).toBe(0)
    expect((await f.turn({ text: '测试', speak: true })).status).toBe(503)
    const renewed = await set(timed, { action: 'renew', days: 7 })
    expect(renewed.expiresAt).toBe(timed.expiresAt! + 7 * day)
    await f.db.execute('UPDATE voice_grants SET expires_at=1')
    expect((await read()).authorized).toBe(false)
    expect((await f.turn({ text: '测试', speak: true })).status).toBe(403)
    const restarted = await set(renewed, { action: 'renew', days: 1 })
    expect(restarted.expiresAt).toBe(restarted.serverTime + day)
    const forever = await set(restarted, { action: 'permanent' })
    expect(forever).toMatchObject({ mode: 'permanent', expiresAt: null, authorized: true })
    await f.rent()
    const paused = await set(await read(), { action: 'pause' })
    expect(paused).toMatchObject({ paused: true, authorized: false, mode: 'permanent' })
    expect((await f.turn({ text: '测试', speak: true })).status).toBe(403)
    expect(await admission()).toMatchObject({ accessState: 'ACTIVE', leaseExpiresAt: paused.leaseExpiresAt })
    const sos = await fetch(f.base + '/device/v1/sos', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ eventId: randomUUID(), source: 'screen' }) })
    expect(sos.status).toBe(201)
    const active = await set(await read(), { action: 'resume' })
    expect(active.authorized).toBe(true)
    const reset = await set(active, { action: 'reset' })
    expect(reset).toMatchObject({ mode: 'lease', authorized: true, leaseExpiresAt: paused.leaseExpiresAt })
    expect((await f.db.execute('SELECT count(*) AS n FROM rental_leases')).rows[0]?.n).toBe(1)
    expect((await f.db.execute("SELECT count(*) AS n FROM audit_events WHERE action='device.voice_grant' AND outcome='success'")).rows[0]?.n).toBe(7)
  } finally { await f.close() }
})

it('rejects stale and concurrent changes, keeps audit atomic, and never carries a permanent grant across pairings', async () => {
  const f = await voiceFixture(root!, null)
  try {
    const { read, set, put, headers, path, url } = manager(f)
    const first = await read()
    const open = { action: 'open', days: 1 }
    expect((await fetch(url)).status).toBe(401)
    expect((await put(first, open, { origin: 'https://other.invalid' })).status).toBe(403)
    expect((await put(first, open, { 'x-csrf-token': '' })).status).toBe(403)
    for (const extra of [{ days: 0 }, { days: 1.5 }, { days: 3651 }, { deviceId: randomUUID() }, { expiresAt: 1 }]) {
      expect((await put(first, { ...open, ...extra })).status).toBe(400)
    }
    const pair = await Promise.all([put(first, open), put(first, open)])
    expect(pair.map(r => r.status).sort()).toEqual([200, 409])
    const timed = await read()
    const renew = { action: 'renew', days: 2 }
    const results = await Promise.all([put(timed, renew), put(timed, renew)])
    expect(results.map(r => r.status).sort()).toEqual([200, 409])
    const renewed = await read()
    expect(renewed.expiresAt).toBe(timed.expiresAt! + 2 * day)
    await f.db.execute("CREATE TRIGGER stop_audit BEFORE INSERT ON audit_events WHEN NEW.action='device.voice_grant' AND NEW.outcome='success' BEGIN SELECT RAISE(ABORT, 'test'); END")
    expect((await put(renewed, { action: 'pause' })).status).toBe(500)
    expect(await read()).toMatchObject({ paused: false, revision: 2 })
    await f.db.execute('DROP TRIGGER stop_audit')
    await set(renewed, { action: 'permanent' })
    await f.revoke()
    expect((await put(first, open)).status).toBe(409)
    const issued = await fetch(path + '/pairing-code', { method: 'POST', headers })
    const { pairingCode } = devicePairingSchema.parse(await issued.json())
    const enrolled = await fetch(f.base + '/device/v1/enroll', { method: 'POST',
      headers: { 'X-Jianqu-Environment': 'TEST', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode, installationId: randomUUID() }) })
    deviceEnrollSchema.parse(await enrolled.json())
    const fresh = await read()
    expect(fresh).toMatchObject({ revision: 0, authorized: false })
    expect((await put(first, open)).status).toBe(409)
    expect((await f.turn({ text: '测试', speak: true })).status).toBe(403)
    await f.disable()
    expect((await put(fresh, open)).status).toBe(409)
    const events = (await f.db.execute("SELECT outcome, details FROM audit_events WHERE action='device.voice_grant'")).rows
    expect(events.filter(e => e.outcome === 'success')).toHaveLength(3)
    expect(events.filter(e => e.outcome === 'denied')).toHaveLength(2)
    expect(JSON.stringify(events)).not.toContain(f.identity.deviceToken)
  } finally { await f.close() }
})

it('isolates two paired devices and denies an operator even on a working binding', async () => {
  const f = await voiceFixture(root!, null)
  try {
    const { read, set, put, url, headers } = manager(f)
    const post = (path: string, body?: object) => fetch(f.base + path, {
      method: 'POST', headers, body: body && JSON.stringify(body),
    })
    const user = { username: 'voice-operator', password: 'test-only-' + randomUUID() }
    expect((await post('/accounts', { ...user, role: 'operator', avatarUrl: null, nickname: null })).status).toBe(201)
    const session = await fetch(f.base + '/auth/login', { method: 'POST',
      headers: { origin: headers.origin, 'content-type': 'application/json' }, body: JSON.stringify(user) })
    const operator = { cookie: session.headers.get('set-cookie')!.split(';')[0]!,
      'x-csrf-token': sessionSchema.parse(await session.json()).csrfToken }
    const grant = await set(await read(), { action: 'permanent' })
    expect((await fetch(url, { headers: operator })).status).toBe(403)
    expect((await put(grant, { action: 'pause' }, operator)).status).toBe(403)
    const other = deviceSchema.parse(await (await post('/devices', { assetCode: randomUUID(), displayName: '第二台' })).json())
    const path = '/devices/' + other.deviceId
    const { pairingCode } = devicePairingSchema.parse(await (await post(path + '/pairing-code')).json())
    const enroll = await fetch(f.base + '/device/v1/enroll', { method: 'POST',
      headers: { 'X-Jianqu-Environment': 'TEST', 'content-type': 'application/json' },
      body: JSON.stringify({ pairingCode, installationId: randomUUID() }) })
    const identity = deviceEnrollSchema.parse(await enroll.json())
    const otherState = await fetch(f.base + path + '/voice-grant', { headers })
    expect(voiceGrantSchema.parse(await otherState.json())).toMatchObject({ mode: 'lease', authorized: false, revision: 0 })
    expect((await f.turn({ text: '测试', speak: true }, { Authorization: 'Bearer ' + identity.deviceToken })).status).toBe(403)
    expect(await read()).toMatchObject({ mode: 'permanent', authorized: true, revision: 1 })
  } finally { await f.close() }
})
