import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { voiceGrantSchema, deviceEnrollSchema, devicePairingSchema, deviceSchema, maxTranscriptionBytes, xiaonuanConfigSchema } from '@starter/contracts'
import type { Call } from '../src/compute/transport.js'
import { withInference } from '../src/voice/inference.js'
import { voiceFixture } from './fixtures/voice-http.js'

const nodeOnly = { 'X-Jianqu-Require-Inference': 'compute-v1' }
const input = { text: '你好', speak: true }
const root = process.env.STARTER_TEST_DIR
if (!root) throw new Error('Use isolated test runner')
const reply = () => Response.json({ text: '仅测试' })
const pcm = Buffer.alloc(maxTranscriptionBytes, 7)

async function fixture(call: Call, fallback?: Call) {
  const home = mkdtempSync(join(root!, 'mini-'))
  const nodeId = randomUUID()
  const state = { ready: true }
  const bind = vi.fn((id: string) => ({ ready: () => state.ready && id === nodeId, call }))
  const ordinary = fallback ? withInference(null, { ready: () => true, call: fallback }) : null
  const f = await voiceFixture(root!, ordinary, undefined, { home, node: bind })
  try {
    const path = join(home, `mini-voice-${f.identity.deviceId}.json`)
    const admin = { ...f.staff, 'content-type': 'application/json' }
    const url = f.base + '/devices/' + f.identity.deviceId
    const device = deviceSchema.parse(await (await fetch(url, { headers: f.staff })).json())
    const classify = await fetch(url, {
      method: 'PUT', headers: admin,
      body: JSON.stringify({ terminalType: 'esp32', revision: device.revision, displayName: device.displayName }),
    })
    expect(classify.status).toBe(200)
    const { rows } = await f.db.execute('SELECT installation_id FROM device_credentials')
    const grant = { deviceId: f.identity.deviceId, installationId: String(rows[0]!.installation_id),
      credentialIssuedAt: f.identity.serverTime, nodeId }
    const permit = (extra: object = {}) => writeFileSync(path, JSON.stringify({ ...grant, ...extra }), { mode: 0o600 })
    const headers = { Authorization: 'Bearer ' + f.identity.deviceToken, 'X-Jianqu-Environment': 'TEST' }
    const config = async () => {
      const response = await fetch(f.base + '/device/v1/xiaonuan/config', { headers })
      return xiaonuanConfigSchema.parse(await response.json()).voice.enabled
    }
    const submit = (extra = {}, signal?: AbortSignal, body = pcm) => fetch(f.base + '/device/v1/voice/transcribe', {
      method: 'POST', body, signal, headers: { ...headers, 'Content-Type': 'application/octet-stream',
        'X-Sample-Rate': '16000', ...extra },
    })
    const turn = (extra = {}) => f.turn(input, { ...headers, ...extra })
    async function reissue() {
      await f.revoke()
      expect((await submit()).status).toBe(403)
      const issued = await fetch(url + '/pairing-code', { method: 'POST', headers: admin })
      const { pairingCode } = devicePairingSchema.parse(await issued.json())
      const enrolled = await fetch(f.base + '/device/v1/enroll', {
        method: 'POST', headers: { 'X-Jianqu-Environment': 'TEST', 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode, installationId: grant.installationId }),
      })
      const next = deviceEnrollSchema.parse(await enrolled.json())
      headers.Authorization = 'Bearer ' + next.deviceToken
      return next.serverTime
    }
    return { ...f, bind, nodeId, state, permit, path, submit, config, turn, reissue }
  } catch (error) {
    await f.close()
    throw error
  }
}

it.each(['lease', 'grant'])('pins all three operations to the authorized Mini via %s without changing service selection', async source => {
  const routes: string[] = []
  const f = await fixture(async (route, method, options) => {
    routes.push(route)
    expect(method).toBe('POST')
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    if (route === 'inference/transcribe') {
      expect(options?.media).toBe('application/octet-stream')
      expect(options?.body).toBeInstanceOf(ArrayBuffer)
      expect(Buffer.from(options!.body as ArrayBuffer).equals(pcm)).toBe(true)
      return reply()
    }
    if (route === 'inference/chat') {
      return new Response('data: {"choices":[{"delta":{"content":"你好。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } })
    }
    return new Response(new Uint8Array([1, 2]), { headers: {
      'Content-Type': 'application/octet-stream', 'Content-Length': '2', 'X-Sample-Rate': '44100',
    } })
  })
  try {
    f.permit()
    expect(await f.config()).toBe(false)
    expect((await f.submit({ Authorization: '' }, undefined, pcm.subarray(0, 2))).status).toBe(401)
    expect((await f.submit({ 'X-Jianqu-Environment': 'PROD' }, undefined, pcm.subarray(0, 2))).status).toBe(409)
    expect((await f.submit()).status).toBe(403)
    expect((await f.turn()).status).toBe(403)
    const url = f.base + '/devices/' + f.identity.deviceId + '/voice-grant'
    const manage = async (action: string) => {
      const { deviceId, deviceRevision, revision } = voiceGrantSchema.parse(await (await fetch(url, { headers: f.staff })).json())
      const response = await fetch(url, { method: 'PUT', headers: { ...f.staff, 'content-type': 'application/json' },
        body: JSON.stringify({ deviceId, deviceRevision, revision, action }) })
      expect(response.status).toBe(200)
    }
    if (source === 'lease') await f.rent()
    else await manage('permanent')
    expect(await f.config()).toBe(true)
    await manage('pause')
    expect(await f.config()).toBe(false)
    expect((await f.submit()).status).toBe(403)
    expect((await f.turn()).status).toBe(403)
    await manage('resume')
    expect(await f.config()).toBe(true)
    expect(routes).toEqual([])
    expect((await f.submit({ 'X-Jianqu-Require-Inference': 'other' })).status).toBe(503)
    expect(await (await f.submit(nodeOnly)).json()).toEqual({ text: '仅测试' })
    const events = (await (await f.turn(nodeOnly)).text()).trim().split('\n').map(line => JSON.parse(line))
    expect(events.map(row => row.type)).toEqual(['start', 'text', 'audio', 'done'])
    expect(events[2]).toMatchObject({ sampleRate: 44100, pcm: 'AQI=' })
    expect(routes).toEqual(['inference/transcribe', 'inference/chat', 'inference/speech'])
    expect(f.bind.mock.calls.every(([id]) => id === f.nodeId)).toBe(true)
    expect((await f.db.execute('select * from voice_settings')).rows).toHaveLength(0)
    await vi.waitFor(async () => {
      const { rows } = await f.db.execute('select * from voice_usage')
      expect(rows).toHaveLength(2)
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ stt_bytes: maxTranscriptionBytes, outcome: 'completed' }),
        expect.objectContaining({ chat_id: 'compute-chat', tts_completed: 1, outcome: 'completed' }),
      ]))
      expect(JSON.stringify(rows)).not.toContain('仅测试')
    })
    f.permit({ deviceId: randomUUID() })
    expect(await f.config()).toBe(false)
    expect((await f.submit()).status).toBe(503)
    expect((await f.turn()).status).toBe(503)
    unlinkSync(f.path)
    expect(await f.config()).toBe(false)
    expect((await f.submit()).status).toBe(503)
    expect(routes).toHaveLength(3)
  } finally { await f.close() }
})

it('rejects stale grants, wrong installation, reissued credentials and unavailable nodes without falling back', async () => {
  const pinned = vi.fn(async () => reply())
  const fallback = vi.fn(async () => new Response(null, { status: 503 }))
  const f = await fixture(pinned, fallback)
  try {
    await f.rent()
    const blocked = async () => {
      expect(await f.config()).toBe(false)
      expect((await f.submit()).status).toBe(503)
      expect((await f.turn()).status).toBe(503)
      expect(pinned).not.toHaveBeenCalled()
      expect(fallback).not.toHaveBeenCalled()
    }
    f.permit({ deviceId: randomUUID() })
    await blocked()
    f.permit({ installationId: randomUUID() })
    await blocked()
    f.permit({ nodeId: randomUUID() })
    await blocked()
    f.permit({ unexpected: true })
    await blocked()
    writeFileSync(f.path, '{')
    await blocked()
    f.permit()
    if (process.platform !== 'win32') {
      chmodSync(f.path, 0o666)
      await blocked()
      chmodSync(f.path, 0o600)
    }
    f.state.ready = false
    await blocked()
    f.state.ready = true
    expect(await f.config()).toBe(true)
    const credentialIssuedAt = await f.reissue()
    await blocked()
    f.permit({ credentialIssuedAt })
    expect(await f.config()).toBe(true)
    expect((await f.submit()).status).toBe(200)
    expect(fallback).not.toHaveBeenCalled()
    unlinkSync(f.path)
    // Broken data for a different badge (or a legacy shared file) cannot disable this one.
    writeFileSync(join(f.path, '..', `mini-voice-${randomUUID()}.json`), '{')
    writeFileSync(join(f.path, '..', 'mini-voice.json'), '{')
    await (await f.turn()).text()
    expect(fallback).toHaveBeenCalledOnce()
  } finally { await f.close() }
})

it('rejects invalid, oversized or compressed node replies without retrying or leaking the payload', async () => {
  const invalid = [
    new Response('private error', { status: 503 }),
    Response.json({ text: 'private error', other: true }),
    Response.json({ text: 'private error' }, { headers: { 'Content-Encoding': 'gzip' } }),
    Response.json({ text: 'private error' }, { headers: { 'Content-Length': '4097' } }),
    Response.json({ text: 'private error' }, { headers: { 'Content-Length': '3' } }),
    new Response(' '.repeat(4097) + '{"text":"private error"}', { headers: { 'Content-Type': 'application/json' } }),
    new Response('{"text":"private error"}', { headers: { 'Content-Type': 'text/plain' } }),
  ]
  const call = vi.fn(async () => invalid.shift()!)
  const f = await fixture(call)
  try {
    await f.rent()
    f.permit()
    const count = invalid.length
    for (let i = 0; i < count; i++) {
      const response = await f.submit()
      expect(response.status).toBe(502)
      expect(await response.text()).not.toContain('private error')
      expect(call).toHaveBeenCalledTimes(i + 1)
    }
  } finally { await f.close() }
})

it('cancels on disconnect, times out a stalled node and shortens the deadline to the current lease', async () => {
  const signals: AbortSignal[] = []
  const f = await fixture(async (_route, _method, options) => {
    const signal = options!.signal!
    signals.push(signal)
    return new Promise<Response>((_, reject) => {
      signal.throwIfAborted()
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  try {
    await f.rent()
    f.permit()
    const controller = new AbortController()
    const upload = f.submit({}, controller.signal).catch((error: Error) => error)
    try {
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      expect((await f.submit()).status).toBe(429)
    } finally { controller.abort() }
    expect(await upload).toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(signals[0]!.aborted).toBe(true))
    const timeout = await f.submit()
    expect(timeout.status).toBe(504)
    expect(signals[1]!.aborted).toBe(true)
    // Simulate time spent since the admission snapshot, without altering the lease.
    const leases = await f.db.execute('SELECT ends_at FROM rental_leases')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Number(leases.rows[0]!.ends_at) - 200)
    try {
      const expiring = await f.submit()
      expect(expiring.status).toBe(403)
      expect(signals[2]!.aborted).toBe(true)
    } finally { clock.mockRestore() }
    expect(signals).toHaveLength(3)
    await vi.waitFor(async () => {
      const { rows } = await f.db.execute('select outcome from voice_usage')
      expect(rows.map(row => row.outcome).sort()).toEqual(['cancelled', 'failed', 'failed'])
    })
  } finally { await f.close() }
}, 30_000)

it('denies an expired lease on all three paths without assigning any compute capacity', async () => {
  const call = vi.fn(async () => reply())
  const f = await fixture(call)
  try {
    f.permit()
    const then = Date.now() - 32 * 86400_000
    const clock = vi.spyOn(Date, 'now')
    try { await f.rent(() => clock.mockReturnValue(then)) } finally { clock.mockRestore() }
    expect(await f.config()).toBe(false)
    expect((await f.submit()).status).toBe(403)
    expect((await f.turn()).status).toBe(403)
    expect(f.bind).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()
  } finally { await f.close() }
})
