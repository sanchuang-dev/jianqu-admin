import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, it, vi } from 'vitest'
import { voiceEventSchema, voiceUsageListSchema } from '@starter/contracts'
import { migrateDatabase } from '../src/db/client.js'
import { voiceFixture } from './fixtures/voice-http.js'

const root = process.env.STARTER_TEST_DIR
if (!root) throw new Error('Use isolated test runner')
type Fixture = Awaited<ReturnType<typeof voiceFixture>>
const input = { text: 'private test question', speak: true }

async function exercise(
  test: (f: Fixture, calls: { chat: number; tts: number }) => Promise<void>,
  mode: 'success' | 'partial' = 'success',
) {
  const calls = { chat: 0, tts: 0 }
  const server = createServer((req, res) => {
    req.resume()
    if (req.url === '/chat/completions') {
      calls.chat++
      const frame = { choices: [{ delta: { content: 'Hello!Hi\u{1F603}.' }, finish_reason: 'stop' }] }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      return res.end('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n')
    }
    calls.tts++
    if (mode === 'partial') {
      if (calls.tts === 2) return res.writeHead(503).end()
      if (calls.tts === 4) return // Wait for client cancellation.
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-sample-rate': '44100', 'content-length': '4' })
    res.end(Buffer.alloc(4))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing port')
    const base = 'http://127.0.0.1:' + address.port
    const f = await voiceFixture(root!, {
      provider: 'local', model: 'test',
      chat: { url: base + '/chat/completions', key: randomUUID() },
      speech: { url: base + '/speak', key: randomUUID() },
    })
    try { await test(f, calls) } finally { await f.close() }
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
}

async function list(f: Fixture, query = '', cookie = f.staff.cookie) {
  const res = await fetch(f.base + '/voice/usage' + query, { headers: { cookie } })
  expect(res.status).toBe(200)
  expect(res.headers.get('cache-control')).toBe('no-store')
  return voiceUsageListSchema.parse(await res.json())
}

async function terminal(res: Response) {
  const lines = (await res.text()).trim().split('\n')
  return voiceEventSchema.parse(JSON.parse(lines.at(-1)!))
}

async function sos(f: Fixture) {
  const res = await fetch(f.base + '/device/v1/sos', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + f.identity.deviceToken, 'X-Jianqu-Environment': 'TEST', 'content-type': 'application/json' },
    body: JSON.stringify({ eventId: randomUUID(), source: 'screen' }),
  })
  expect(res.status).toBe(201)
}

it('counts admitted text and split speech turns once, without storing content', () => exercise(async (f, calls) => {
  expect((await fetch(f.base + '/voice/usage')).status).toBe(401)
  expect((await f.turn(input)).status).toBe(403)
  expect(await list(f)).toEqual({ total: 0, rows: [] })
  await f.rent()
  expect((await f.turn(input, { Authorization: '' })).status).toBe(401)
  expect((await terminal(await f.turn(input))).type).toBe('done')
  expect((await terminal(await f.turn({ ...input, speak: false }))).type).toBe('done')
  await vi.waitFor(async () => expect(await list(f)).toMatchObject({ total: 1, rows: [{
    deviceId: f.identity.deviceId, turns: 2, completed: 2, failed: 0, cancelled: 0,
    sttCalls: 0, sttBytes: 0, sttFailed: 0, sttCancelled: 0,
    ttsCalls: 2, ttsCompleted: 2, ttsChars: 10, pcmBytes: 8,
  }] }))
  expect(calls).toEqual({ chat: 2, tts: 2 })
  await migrateDatabase(f.db)
  const rows = await f.db.execute('select * from voice_usage')
  expect(rows.columns).toEqual(['request_id', 'device_id', 'started_at', 'outcome', 'tts_calls', 'tts_completed', 'tts_chars', 'pcm_bytes', 'stt_bytes', 'chat_id', 'input_tokens', 'output_tokens'])
  await expect(f.db.execute('insert into voice_usage select * from voice_usage limit 1')).rejects.toThrow()
}))

it('retains the first segment on failure and cancellation, excluding overlap and allowing SOS', () => exercise(async (f, calls) => {
  await f.rent()
  expect(await terminal(await f.turn(input))).toEqual({ type: 'error', code: 'voice_synthesis_failed' })
  const abort = new AbortController()
  const res = await f.turn(input, {}, abort.signal)
  try {
    await res.body!.getReader().read()
    await vi.waitFor(() => expect(calls.tts).toBe(4))
    expect((await f.turn(input)).status).toBe(429)
    await sos(f)
  } finally { abort.abort() }
  await vi.waitFor(async () => expect((await list(f)).rows).toMatchObject([{
    turns: 2, completed: 0, failed: 1, cancelled: 1, ttsCalls: 4, ttsCompleted: 2, ttsChars: 20, pcmBytes: 8,
  }]))
  expect(calls.chat).toBe(2)
}, 'partial'))

it('keeps a completed response and SOS when usage storage fails, without replay', () => exercise(async (f, calls) => {
  await f.rent()
  await f.db.execute("create trigger fail_usage before insert on voice_usage begin select raise(abort, 'offline'); end")
  const log = vi.spyOn(process.stderr, 'write')
  try {
    const res = await f.turn(input)
    expect((await terminal(res)).type).toBe('done')
    const event = { event: 'voice.usage_write_failed', requestId: res.headers.get('x-request-id') }
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(JSON.stringify(event) + '\n'))
  } finally { log.mockRestore() }
  await sos(f)
  expect(calls).toEqual({ chat: 1, tts: 2 })
  expect((await list(f)).total).toBe(0)
}))

it('groups by device with inclusive dates, literal search and stable pages for operators', () => exercise(async f => {
  const post = async (url: string, body: object, headers: Record<string, string> = f.staff) => {
    const res = await fetch(f.base + url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    expect(res.ok, url + ' ' + res.status).toBe(true)
    return res
  }
  const login = { username: 'test-operator', password: randomUUID() }
  await post('/accounts', { ...login, role: 'operator', avatarUrl: null, nickname: null })
  const cookie = (await post('/auth/login', login, { origin: f.staff.origin })).headers.get('set-cookie')!.split(';')[0]!
  const peer = await post('/devices', { assetCode: 'Other_1', displayName: 'Window 5%' })
  const { deviceId } = await peer.json() as { deviceId: string }
  const self = f.identity.deviceId
  for (const [id, at, outcome, bytes] of [
    [deviceId, 4, 'completed', 32000],
    [self, 4, 'completed', null], [self, 3, 'completed', null], [self, 2, 'failed', null],
    [self, 4, 'completed', 16000], [self, 3, 'failed', 8000], [self, 3, 'cancelled', 4000], [self, 2, 'failed', 64000],
  ] as const) {
    await f.db.execute({
      sql: `insert into voice_usage (request_id, device_id, started_at, outcome, tts_calls, tts_completed, tts_chars, pcm_bytes, stt_bytes)
        values (?, ?, ?, ?, 0, 0, 0, 0, ?)`,
      args: [randomUUID(), id, at, outcome, bytes],
    })
  }
  expect((await list(f, '?from=3&to=4&deviceId=' + self, cookie)).rows).toMatchObject([{
    turns: 2, completed: 2, failed: 0, cancelled: 0, lastAt: 4,
    sttCalls: 3, sttBytes: 28000, sttFailed: 1, sttCancelled: 1,
  }])
  expect((await list(f, '?search=%25')).rows).toMatchObject([{
    deviceId, turns: 0, completed: 0, failed: 0, cancelled: 0,
    sttCalls: 1, sttBytes: 32000, sttFailed: 0, sttCancelled: 0,
  }])
  expect((await list(f, '?search=other_')).rows).toMatchObject([{ deviceId }])
  expect((await list(f, '?to=1')).total).toBe(0)
  for (const [i, id] of [self, deviceId].sort().reverse().entries()) {
    expect(await list(f, '?pageSize=1&page=' + (i + 1))).toMatchObject({ total: 2, rows: [{ deviceId: id }] })
  }
  expect((await fetch(f.base + '/voice/usage?from=3&to=2', { headers: f.staff })).status).toBe(400)
}))
