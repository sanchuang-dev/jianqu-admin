import { randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { getXiaonuanConfig, streamVoiceTurn, transcribeVoice, type DeviceStreamTransport } from '../src/index.js'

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

it('checks the Xiaonuan configuration against the enrolled device and fixed relative path', async () => {
  const data = {
    deviceId: identity.deviceId, environment: identity.environment, serverTime: Date.now(), revision: 0,
    voice: { enabled: false, path: '/api/device/v1/xiaonuan/ws' },
  }
  const transport = vi.fn<DeviceStreamTransport>(async () => Response.json(data))
  await expect(getXiaonuanConfig(transport, identity)).resolves.toEqual(data)
  expect(transport.mock.calls[0]![0]).toMatchObject({
    url: '/api/device/v1/xiaonuan/config', method: 'GET', redirect: 'error', credentials: 'omit',
    headers: { 'X-Jianqu-Environment': 'TEST', Authorization: 'Bearer ' + identity.deviceToken },
  })
  for (const change of [
    { environment: 'PROD' }, { deviceId: randomUUID() }, { revision: -1 }, { revision: 2 ** 53 },
    { deviceToken: identity.deviceToken }, { voice: { enabled: true, path: 'wss://invalid.example/ws' } },
  ]) {
    await expect(getXiaonuanConfig(async () => Response.json({ ...data, ...change }), identity))
      .rejects.toMatchObject({ code: 'invalid_response' })
  }
})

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

describe('device transcription client', () => {
  it('sends only bounded PCM with device credentials and checks the result', async () => {
    const pcm = Uint8Array.of(0, 1, 2, 3)
    const transport = vi.fn<DeviceStreamTransport>(async () => Response.json({ text: '  栗子  ' }))
    await expect(transcribeVoice(transport, identity, pcm)).resolves.toBe('栗子')
    expect(transport.mock.calls[0]![0]).toMatchObject({
      url: '/api/device/v1/voice/transcribe', method: 'POST', body: pcm, redirect: 'error', credentials: 'omit',
      headers: { Authorization: 'Bearer ' + identity.deviceToken, 'X-Jianqu-Environment': 'TEST',
        'Content-Type': 'application/octet-stream', 'X-Sample-Rate': '16000' },
    })
    for (const size of [0, 1, 512002]) {
      await expect(transcribeVoice(transport, identity, new Uint8Array(size))).rejects.toMatchObject({ code: 'invalid_input' })
    }
    await expect(transcribeVoice(transport, identity, pcm, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect(transport).toHaveBeenCalledTimes(1)
  })

  it('preserves server errors and rejects unexpected data without replay', async () => {
    const pcm = new Uint8Array(2)
    const transport = vi.fn<DeviceStreamTransport>()
      .mockResolvedValueOnce(Response.json({ error: { code: 'voice_transcription_failed', message: 'Failed', requestId } }, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ text: '   ' }))
    await expect(transcribeVoice(transport, identity, pcm)).rejects.toMatchObject({ code: 'voice_transcription_failed', requestId })
    await expect(transcribeVoice(transport, identity, pcm)).rejects.toMatchObject({ code: 'invalid_response' })
    expect(transport).toHaveBeenCalledTimes(2)
  })
})
