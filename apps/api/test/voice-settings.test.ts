import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'
import { createServer as createTlsServer } from 'node:tls'
import { pathToFileURL } from 'node:url'
import { createClient } from '@libsql/client'
import { expect, it } from 'vitest'
import { sessionSchema, voiceProbeResultSchema, voiceSettingsSchema } from '@starter/contracts'
import { databaseFor } from '../src/db/client.js'
import { readSelection } from '../src/voice/selection.js'
import { candidateFixture } from './fixtures/payment-candidate-fixture.mjs'
import { voiceFixture } from './fixtures/voice-http.js'

const root = process.env.STARTER_TEST_DIR
if (!root) throw new Error('Use isolated test runner')
type Fixture = Awaited<ReturnType<typeof voiceFixture>>
const defaults = { revision: 0, chatId: 'default', speechId: 'default' }
const secret = randomUUID()
function services(port = 1) {
  const chat = { url: 'https://127.0.0.1:' + port + '/chat/completions', key: secret }
  const speech = { url: 'https://127.0.0.1:' + port + '/speech', key: secret }
  return {
    provider: 'local' as const, model: 'original', chat, speech,
    chatOptions: [{ id: 'chat-b', label: 'B', provider: 'local' as const, model: 'next', chat }],
    speechOptions: [{ id: 'speech-c', label: 'C', speech }],
  }
}

function request(f: Fixture, method: 'GET' | 'POST' | 'PUT' = 'GET', body?: object, headers: Record<string, string> = f.staff) {
  const route = method === 'POST' ? '/voice/settings/probe' : '/voice/settings'
  return fetch(f.base + route, {
    method, redirect: 'error', headers: { ...headers, 'content-type': 'application/json' },
    ...(method !== 'GET' && body ? { body: JSON.stringify(body) } : {}),
  })
}

async function current(f: Fixture) {
  const res = await request(f)
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  const raw = await res.text()
  expect(raw).not.toContain(secret)
  expect(raw).not.toContain('127.0.0.1')
  return voiceSettingsSchema.parse(JSON.parse(raw))
}

it('retains defaults, atomically switches one service, rejects stale writes and persists across reopen', async () => {
  const f = await voiceFixture(root!, services())
  let file: string
  try {
    file = String((await f.db.execute('pragma database_list')).rows[0]!.file)
    expect(await current(f)).toMatchObject(defaults)
    expect((await request(f, 'PUT', { ...defaults, speechId: 'chat-b' })).status).toBe(400)
    expect((await request(f, 'PUT', { ...defaults, key: secret })).status).toBe(400)
    const change = { ...defaults, chatId: 'chat-b' }
    const race = await Promise.all([request(f, 'PUT', change), request(f, 'PUT', change)])
    expect(race.map(r => r.status).sort()).toEqual([200, 409])
    expect(await current(f)).toMatchObject({ ...change, revision: 1 })
    expect((await request(f, 'PUT', { ...defaults, chatId: null })).status).toBe(409)
    expect((await request(f, 'PUT', { ...change, revision: 1, speechId: 'speech-c', overrides: { esp32: { speechId: null } } })).status).toBe(200)
    expect(await current(f)).toMatchObject({ revision: 2, chatId: 'chat-b', speechId: 'speech-c' })
    await f.db.execute(`create trigger refuse_settings_audit before insert on audit_events
      when new.action='voice.settings_save' and new.outcome='success' begin select raise(abort,'rollback'); end`)
    expect((await request(f, 'PUT', { ...defaults, revision: 2 })).status).toBe(500)
    const logs = await f.db.execute("select outcome,details from audit_events where action='voice.settings_save'")
    expect(logs.rows.filter(r => r.outcome === 'success')).toHaveLength(2)
    expect(JSON.stringify(logs.rows)).not.toContain(secret)
  } finally { await f.close() }
  const db = createClient({ url: pathToFileURL(file).href })
  try {
    expect(await readSelection(databaseFor(db))).toEqual({ revision: 2, chatId: 'chat-b', speechId: 'speech-c', overrides: { esp32: { speechId: null } } })
  } finally { db.close() }
})

it('rejects writes when no service catalog was configured', async () => {
  const f = await voiceFixture(root!, null)
  try {
    expect(await current(f)).toEqual({ revision: 0, chatId: null, speechId: null, chats: [], speeches: [] })
    expect((await request(f, 'PUT', defaults)).status).toBe(503)
    expect((await request(f, 'POST', { kind: 'chat', id: 'default' })).status).toBe(503)
  } finally { await f.close() }
})

it('protects the catalog, changes and probes using staff privileges, trusted origins and CSRF', async () => {
  const f = await voiceFixture(root!, services())
  try {
    const user = { username: 'test-operator', password: 'test-' + randomUUID() }
    const account = await fetch(f.base + '/accounts', {
      method: 'POST', headers: { ...f.staff, 'content-type': 'application/json' },
      body: JSON.stringify({ ...user, role: 'operator', nickname: null, avatarUrl: null }),
    })
    expect(account.status).toBe(201)
    const origin = f.staff.origin
    const session = await fetch(f.base + '/auth/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(user),
    })
    const operator = { origin, cookie: session.headers.get('set-cookie')!.split(';')[0]!,
      'x-csrf-token': sessionSchema.parse(await session.json()).csrfToken }
    const probe = { kind: 'chat', id: 'default' }
    expect((await request(f, 'GET', undefined, {})).status).toBe(401)
    expect((await request(f, 'GET', undefined, operator)).status).toBe(403)
    expect((await request(f, 'PUT', defaults, operator)).status).toBe(403)
    expect((await request(f, 'POST', probe, operator)).status).toBe(403)
    expect((await request(f, 'PUT', defaults, { ...f.staff, origin: 'https://invalid.example' })).status).toBe(403)
    expect((await request(f, 'POST', probe, { ...f.staff, 'x-csrf-token': '' })).status).toBe(403)
    expect((await request(f, 'POST', { ...probe, url: 'https://invalid.example' })).status).toBe(400)
    expect((await request(f, 'POST', { ...probe, id: 'speech-c' })).status).toBe(400)
    expect((await f.db.execute("select * from audit_events where resource_type='voice_settings' and outcome='denied'")).rows).toHaveLength(4)
    expect(await current(f)).toMatchObject(defaults)
  } finally { await f.close() }
})

it('releases the DB during a bounded handshake, sends no application payload and leaves SOS available', async () => {
  const stalled = createServer()
  stalled.listen(0, '127.0.0.1')
  await once(stalled, 'listening')
  const address = stalled.address()
  if (!address || typeof address === 'string') throw new Error('Missing isolated port')
  const f = await voiceFixture(root!, services(address.port))
  let socket: Socket | undefined
  try {
    const accepted = once(stalled, 'connection')
    const probe = request(f, 'POST', { kind: 'speech', id: 'speech-c' })
    socket = (await accepted)[0] as Socket
    const [hello] = await once(socket, 'data')
    expect(hello[0]).toBe(22) // TLS handshake
    expect(hello.includes(secret)).toBe(false)
    const sos = fetch(f.base + '/device/v1/sos', {
      method: 'POST', headers: { 'content-type': 'application/json', 'X-Jianqu-Environment': 'TEST',
        Authorization: 'Bearer ' + f.identity.deviceToken },
      body: JSON.stringify({ eventId: randomUUID(), source: 'button' }),
    })
    expect((await Promise.race([sos, probe])).status).toBe(201)
    const response = await probe
    expect(response.status).toBe(200)
    const result = voiceProbeResultSchema.parse(await response.json())
    expect(result.reachable).toBe(false)
    expect(result.elapsedMs).toBeGreaterThanOrEqual(2500)
    expect(await current(f)).toMatchObject(defaults)
    const audit = await f.db.execute("select details from audit_events where action='voice.probe'")
    expect(JSON.parse(String(audit.rows[0]?.details))).toEqual({ kind: 'speech', reachable: false })
  } finally {
    socket?.destroy()
    stalled.close()
    await f.close()
  }
}, 12000)

it('does not trust a self-signed certificate or send application data', async () => {
  const { merchantCertificate, merchantPrivateKey } = candidateFixture()
  let connected = false
  const server = createTlsServer({ cert: merchantCertificate, key: merchantPrivateKey }, socket => {
    connected = true
    socket.destroy()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing isolated port')
  const f = await voiceFixture(root!, services(address.port))
  try {
    const result = await request(f, 'POST', { kind: 'chat', id: 'default' })
    expect(voiceProbeResultSchema.parse(await result.json()).reachable).toBe(false)
    expect(connected).toBe(false)
  } finally {
    server.close()
    await f.close()
  }
})
