import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, it, vi } from 'vitest'
import { deviceSchema, voiceSettingsSchema, voiceUsageListSchema, type VoiceSettingsInput } from '@starter/contracts'
import { voiceFixture } from './fixtures/voice-http.js'

type Fixture = Awaited<ReturnType<typeof voiceFixture>>
type Worker = { paths: string[]; mode: 'ok' | 'failure' | 'hold'; disconnected: boolean }
const sample = Buffer.alloc(8_000 * 2)
for (let i = 0; i < 8_000; i++) sample.writeInt16LE(i - 4_000, i * 2)

async function exercise(test: (f: Fixture, worker: Worker) => Promise<void>) {
  const root = process.env.STARTER_TEST_DIR
  if (!root) throw new Error('Use isolated test runner')
  const worker: Worker = { paths: [], mode: 'ok', disconnected: false }
  const keys = new Map([['/a', randomUUID()], ['/b', randomUUID()]])
  const server = createServer(async (req, res) => {
    if (req.url === '/chat/completions') {
      req.resume()
      const frame = { choices: [{ delta: { content: 'Hello!' }, finish_reason: 'stop' }] }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      return res.end('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n')
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const pcm = Buffer.concat(chunks)
    worker.paths.push(req.url!)
    if (req.headers.authorization !== 'Bearer ' + keys.get(req.url!) || req.headers['x-sample-rate'] !== '16000' ||
        !(pcm.equals(sample) || pcm.equals(Buffer.alloc(512000)))) return res.writeHead(400).end()
    if (worker.mode === 'failure') return res.writeHead(503).end('private upstream error')
    if (worker.mode === 'hold') {
      res.on('close', () => { worker.disconnected = true })
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text: 'private transcript ' + req.url }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing port')
    const base = 'http://127.0.0.1:' + address.port
    const f = await voiceFixture(root, {
      provider: 'local', model: 'test', chat: { url: base + '/chat/completions', key: randomUUID() },
      transcriptionOptions: ['a', 'b'].map(id => ({ id, label: id, transcription: { url: base + '/' + id, key: keys.get('/' + id)! } })),
    })
    try { await test(f, worker) } finally { await f.close() }
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
}

function deviceHeaders(f: Fixture) {
  return { Authorization: 'Bearer ' + f.identity.deviceToken, 'X-Jianqu-Environment': 'TEST' }
}

function submit(f: Fixture, body: BodyInit = sample, extra: Record<string, string> = {}, signal?: AbortSignal) {
  return fetch(f.base + '/device/v1/voice/transcribe', {
    method: 'POST', redirect: 'error', body, signal,
    ...(body instanceof ReadableStream ? { duplex: 'half' as const } : {}),
    headers: {
      ...deviceHeaders(f), 'Content-Type': 'application/octet-stream', 'X-Sample-Rate': '16000', ...extra,
    },
  })
}

async function save(f: Fixture, revision: number, transcriptionId: string | null, overrides: VoiceSettingsInput['overrides'] = {}) {
  const res = await fetch(f.base + '/voice/settings', {
    method: 'PUT', headers: { ...f.staff, 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision, chatId: 'default', speechId: null, transcriptionId, overrides }),
  })
  expect(res.status).toBe(200)
  return voiceSettingsSchema.parse(await res.json())
}

async function usage(f: Fixture) {
  const res = await fetch(f.base + '/voice/usage', { headers: f.staff })
  expect(res.status).toBe(200)
  return voiceUsageListSchema.parse(await res.json()).rows
}

it('admits only leased devices and bounded PCM16 at 16 kHz without relaxing the text limit', () => exercise(async (f, worker) => {
  await save(f, 0, 'a')
  expect((await submit(f, sample, { Authorization: '' })).status).toBe(401)
  expect((await submit(f, sample, { 'X-Jianqu-Environment': 'PROD' })).status).toBe(409)
  expect((await submit(f)).status).toBe(403)
  await f.rent()
  expect((await submit(f, sample, { 'Content-Type': 'audio/wav' })).status).toBe(400)
  expect((await submit(f, sample, { 'X-Sample-Rate': '8000' })).status).toBe(400)
  expect((await submit(f, sample, { 'Content-Encoding': 'gzip' })).status).toBe(400)
  expect((await submit(f, Buffer.alloc(0))).status).toBe(400)
  expect((await submit(f, Buffer.alloc(3))).status).toBe(400)
  expect((await submit(f, Buffer.alloc(512002))).status).toBe(413)
  expect((await f.turn({ text: 'x'.repeat(16384), speak: false })).status).toBe(413)
  expect(worker.paths).toEqual([])
  expect(await usage(f)).toEqual([])
  const chunked = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.alloc(512000))
      controller.enqueue(Buffer.alloc(2))
      controller.close()
    },
  })
  expect((await submit(f, chunked)).status).toBe(413)
  expect((await submit(f, Buffer.alloc(512000))).status).toBe(200)
  await f.revoke()
  const revoked = await submit(f)
  expect(revoked.status).toBe(403)
  expect(await revoked.json()).toMatchObject({ error: { code: 'device_credential_revoked' } })
  expect(worker.paths).toEqual(['/a'])
  expect(await usage(f)).toMatchObject([{ deviceId: f.identity.deviceId, turns: 0, sttBytes: 512000, sttCalls: 1 }])
}))

it('routes each utterance by stored selection and device type, leaving the text path independent', () => exercise(async (f, worker) => {
  await f.rent()
  expect((await submit(f)).status).toBe(503)
  const selected = await save(f, 0, 'a')
  expect(selected.transcriptionId).toBe('a')
  const check = async (path: string) => {
    const response = await submit(f, sample, { 'X-Terminal-Type': 'android', 'X-Transcription-Id': 'a' })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ text: 'private transcript ' + path })
  }
  await check('/a')
  await save(f, 1, 'b', { esp32: { transcriptionId: 'a' } })
  await check('/b')
  const url = f.base + '/devices/' + f.identity.deviceId
  const device = deviceSchema.parse(await (await fetch(url, { headers: f.staff })).json())
  const update = await fetch(url, {
    method: 'PUT', headers: { ...f.staff, 'Content-Type': 'application/json' },
    body: JSON.stringify({ terminalType: 'esp32', revision: device.revision, displayName: device.displayName }),
  })
  expect(update.status).toBe(200)
  await check('/a')
  await save(f, 2, 'b', { esp32: { transcriptionId: null } })
  expect((await submit(f)).status).toBe(503)
  await save(f, 3, 'b')
  await check('/b')
  await save(f, 4, null)
  expect((await submit(f)).status).toBe(503)
  expect(await (await f.turn({ text: 'test', speak: false })).text()).toContain('"type":"done"')
  expect(worker.paths).toEqual(['/a', '/b', '/a', '/b'])
  await vi.waitFor(async () => expect(await usage(f)).toMatchObject([{
    deviceId: f.identity.deviceId, turns: 1, completed: 1, sttCalls: 4, sttBytes: 64000, sttFailed: 0, sttCancelled: 0,
  }]))
  const rows = await f.db.execute('select * from voice_usage')
  expect(JSON.stringify(rows.rows)).not.toContain('private transcript')
  expect(rows.rows).toHaveLength(5)
}))

it('counts failed and cancelled audio once, releases the worker and allows SOS while busy', () => exercise(async (f, worker) => {
  await f.rent()
  await save(f, 0, 'a')
  worker.mode = 'failure'
  const failure = await submit(f)
  expect(failure.status).toBe(502)
  expect(await failure.text()).not.toContain('private upstream error')
  worker.mode = 'hold'
  const abort = new AbortController()
  const pending = submit(f, sample, {}, abort.signal).catch((error: Error) => error)
  try {
    await vi.waitFor(() => expect(worker.paths).toHaveLength(2))
    expect((await submit(f)).status).toBe(429)
    const sos = await fetch(f.base + '/device/v1/sos', {
      method: 'POST', headers: { ...deviceHeaders(f), 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: randomUUID(), source: 'screen' }), signal: AbortSignal.timeout(3000),
    })
    expect(sos.status).toBe(201)
  } finally { abort.abort() }
  expect(await pending).toMatchObject({ name: 'AbortError' })
  await vi.waitFor(() => expect(worker.disconnected).toBe(true))
  await vi.waitFor(async () => expect(await usage(f)).toMatchObject([{
    turns: 0, failed: 0, cancelled: 0, sttCalls: 2, sttBytes: 32000, sttFailed: 1, sttCancelled: 1,
  }]))
  worker.mode = 'ok'
  expect((await submit(f)).status).toBe(200)
  expect(worker.paths).toEqual(['/a', '/a', '/a'])
  await vi.waitFor(async () => expect(await usage(f)).toMatchObject([{
    turns: 0, sttCalls: 3, sttBytes: 48000, sttFailed: 1, sttCancelled: 1,
  }]))
}))
