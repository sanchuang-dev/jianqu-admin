import { randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { streamVoiceTurn, type DeviceStreamTransport } from '../src/index.js'

const requestId = randomUUID()
const identity = { deviceId: randomUUID(), deviceToken: randomBytes(32).toString('base64url'), serverTime: Date.now(), environment: 'TEST' as const }
const start = { type: 'start', requestId, deviceId: identity.deviceId, environment: 'TEST', serverTime: Date.now() }
const text = { type: 'text', delta: '听见了。' }
const audio = { type: 'audio', sampleRate: 44100, pcm: 'AAAAAA==' }
const done = { type: 'done', stats: { firstTextMs: 111, firstAudioMs: 222, totalMs: 333, usage: null } }
const input = { text: '听见了吗？', speak: true }
const headers = { 'content-type': 'application/x-ndjson; charset=utf-8', 'x-request-id': requestId }
const line = (body: object) => JSON.stringify(body) + '\n'
const response = (...events: object[]) => new Response(events.map(line).join(''), { headers })

describe('device streaming client', () => {
  it('checks server and device, handles byte boundaries, and commits only on done', async () => {
    const transport = vi.fn<DeviceStreamTransport>(async () => new Response(new ReadableStream({
      start(c) {
        for (const byte of Buffer.from([start, text, audio, done].map(line).join(''))) c.enqueue(Uint8Array.of(byte))
        c.close()
      },
    }), { headers }))
    const progress = vi.fn()
    await expect(streamVoiceTurn(transport, identity, input, progress)).resolves.toEqual(done.stats)
    expect(progress.mock.calls).toEqual([[text], [audio]])
    expect(transport).toHaveBeenCalledTimes(1)
    expect(transport.mock.calls[0]![0]).toMatchObject({
      url: '/api/device/v1/voice/turn', method: 'POST', redirect: 'error', credentials: 'omit',
      headers: { 'X-Jianqu-Environment': 'TEST', Authorization: 'Bearer ' + identity.deviceToken },
    })
  })

  it('rejects other sessions before playback, truncated streams, invalid PCM and trailing data', async () => {
    for (const change of [{ deviceId: randomUUID() }, { environment: 'PROD' }, { requestId: randomUUID() }]) {
      const progress = vi.fn()
      await expect(streamVoiceTurn(async () => response({ ...start, ...change }, text, audio, done), identity, input, progress))
        .rejects.toMatchObject({ code: 'invalid_response' })
      expect(progress).not.toHaveBeenCalled()
    }
    for (const frames of [[start, text], [start, text, done], [start, text, { ...audio, pcm: 'AAAA' }, done],
      [start, text, audio, done, text], [start, audio, text, done], [start, text, start, done]]) {
      await expect(streamVoiceTurn(async () => response(...frames), identity, input, vi.fn())).rejects.toMatchObject({ code: 'invalid_response' })
    }
  })

  it('decodes pre-stream and in-stream errors without replaying', async () => {
    const transport = vi.fn<DeviceStreamTransport>().mockResolvedValueOnce(Response.json({
      error: { code: 'voice_lease_required', message: 'ignored', requestId },
    }, { status: 403 })).mockResolvedValueOnce(response(start, text, { type: 'error', code: 'voice_timeout' }))
    await expect(streamVoiceTurn(transport, identity, input, vi.fn())).rejects.toMatchObject({ status: 403, code: 'voice_lease_required' })
    await expect(streamVoiceTurn(transport, identity, input, vi.fn())).rejects.toMatchObject({ status: 504, code: 'voice_timeout', requestId })
    expect(transport).toHaveBeenCalledTimes(2)
  })

  it('cancels the transport and emits no subsequent events when interrupted inside a callback', async () => {
    const controller = new AbortController()
    const cancel = vi.fn()
    const transport = vi.fn<DeviceStreamTransport>(async () => new Response(new ReadableStream({
      start(c) { c.enqueue(Buffer.from([start, text, audio, done].map(line).join(''))) }, cancel,
    }), { headers }))
    const progress = vi.fn(() => controller.abort())
    await expect(streamVoiceTurn(transport, identity, input, progress, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(progress).toHaveBeenCalledTimes(1)
    expect(transport.mock.calls[0]![0].signal.aborted).toBe(true)
    expect(cancel).toHaveBeenCalled()
  })
})
