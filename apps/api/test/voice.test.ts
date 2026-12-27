import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { voiceEventSchema, voiceTurnSchema } from '@starter/contracts'
import { loadConfig } from '../src/config.js'
import { sentences } from '../src/voice/turn.js'
import { generate } from '../src/voice/upstream.js'
import type { VoiceConfig } from '../src/voice/config.js'
import { voiceFixture } from './fixtures/voice-http.js'

const root = process.env.STARTER_TEST_DIR
if (!root) throw new Error('Use isolated test runner')
const chat = { url: 'https://chat.example.invalid/v1/chat/completions', key: randomUUID() }
const speech = { url: 'https://speech.example.invalid/speak', key: randomUUID() }
const config: VoiceConfig = { provider: 'deepseek', model: 'deepseek-v4.1-flash-1214', chat, speech, fenPerMillion: { input: 123, output: 456 } }
const turn = { text: '它叫什么？', history: [{ user: '我养了只猫。', assistant: '叫糯米吗？' }], speak: true }
const realFetch = globalThis.fetch
function upstream(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(handler)
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    url.startsWith('http://127.0.0.1:') ? realFetch(url, init) : mock(url, init))
  return mock
}
const delta = (content: string, finish_reason: string | null = null) =>
  'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] }) + '\r\n\r\n'
const end = 'data: [DONE]\r\n\r\n'
const complete = delta('刚才那只猫') + delta('叫糯米。', 'stop') +
  'data: {"choices":[],"usage":{"prompt_tokens":80,"completion_tokens":9}}\r\n\r\n' + end
const sse = (body: BodyInit) => new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
const audio = (size = 4) => new Response(new Uint8Array([0, 1, 2, 3]), {
  headers: { 'content-type': 'application/octet-stream', 'x-sample-rate': '44100', 'content-length': String(size) },
})
async function events(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/x-ndjson')
  expect(response.headers.get('cache-control')).toBe('no-store')
  return (await response.text()).trim().split('\n').map(line => voiceEventSchema.parse(JSON.parse(line)))
}
async function withDevice(fn: (f: Awaited<ReturnType<typeof voiceFixture>>) => Promise<void>, cfg: VoiceConfig | null = config) {
  const f = await voiceFixture(root!, cfg)
  try { await fn(f) } finally { vi.unstubAllGlobals(); await f.close() }
}

describe('BCM voice HTTP, SQLite and real device enrollment', () => {
  it('checks environment, device identity, active rent, expiry and revocation before spending', () => withDevice(async f => {
    const mock = upstream(() => { throw new Error('No upstream expected') })
    async function denied(status: number, code: string, headers = {}, body: object = turn) {
      const res = await f.turn(body, headers)
      expect(res.status).toBe(status)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(await res.json()).toMatchObject({ error: { code, requestId: res.headers.get('x-request-id') } })
    }
    await denied(409, 'environment_mismatch', { 'X-Jianqu-Environment': 'PROD', Authorization: '' })
    await denied(400, 'invalid_input', { 'X-Jianqu-Environment': '' })
    await denied(401, 'device_credential_invalid', { ...f.staff, Authorization: '' })
    await denied(401, 'device_credential_invalid', { Authorization: 'Bearer ' + 'a'.repeat(43) })
    await denied(403, 'voice_lease_required')
    // Simulate a completed month in the past. SQLite's admission clock stays real.
    const then = Date.now() - 32 * 86400_000
    const clock = vi.spyOn(Date, 'now')
    try { await f.rent(() => clock.mockReturnValue(then)) } finally { clock.mockRestore() }
    await denied(400, 'invalid_input', {}, { ...turn, model: 'guess' })
    await denied(400, 'invalid_input', {}, { ...turn, history: [{ role: 'system', content: '' }] })
    await denied(400, 'invalid_input', {}, { ...turn, history: Array(5).fill(turn.history[0]) })
    await denied(400, 'invalid_input', {}, { ...turn, text: ' ' })
    await denied(413, 'body_too_large', {}, { ...turn, text: '长'.repeat(9000) })
    const leases = await f.db.execute('SELECT ends_at FROM rental_leases')
    expect(leases.rows[0]?.ends_at).toBeLessThan(Date.now())
    await denied(403, 'voice_lease_required')
    await f.revoke()
    await denied(403, 'device_credential_revoked')
    await f.disable()
    await denied(403, 'device_disabled')
    expect(mock).not.toHaveBeenCalled()
  }))

  it('stays off without settings, even on a rented device', () => withDevice(async f => {
    await f.rent()
    const res = await f.turn(turn)
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: { code: 'voice_unavailable' } })
  }, null))

  it('separates history from system policy, preserves fragmented text, reports PCM and exact cost', () => withDevice(async f => {
    await f.rent()
    const buf = Buffer.from(': heartbeat\r\n\r\n' + complete)
    const mock = upstream(url => url === chat.url ? sse(new ReadableStream({
      start(c) { for (const byte of buf) c.enqueue(Uint8Array.of(byte)); c.close() },
    })) : audio())
    const res = await f.turn(turn)
    const result = await events(res)
    expect(result).toMatchObject([
      { type: 'start', deviceId: f.identity.deviceId, environment: 'TEST', requestId: res.headers.get('x-request-id') },
      { type: 'text', delta: '刚才那只猫' }, { type: 'text', delta: '叫糯米。' },
      { type: 'audio', sampleRate: 44100, pcm: 'AAECAw==' },
      { type: 'done', stats: { usage: { inputTokens: 80, outputTokens: 9, estimatedCostMicroFen: 13944 }, firstAudioMs: expect.any(Number) } },
    ])
    expect(mock).toHaveBeenCalledTimes(2)
    const [model, tts] = mock.mock.calls
    expect(model![1]).toMatchObject({ redirect: 'error', headers: { Authorization: 'Bearer ' + chat.key } })
    expect(JSON.parse(String(model![1].body))).toMatchObject({ model: config.model, stream: true, messages: [
      { role: 'system' }, { role: 'user', content: turn.history[0]!.user },
      { role: 'assistant', content: turn.history[0]!.assistant }, { role: 'user', content: turn.text },
    ] })
    expect(tts![0]).toBe(speech.url)
    expect(JSON.parse(String(tts![1].body))).toEqual({ text: '刚才那只猫叫糯米。', speed: 1 })
    expect(JSON.stringify(mock.mock.calls)).not.toContain(f.identity.deviceToken)
    expect(JSON.stringify(result)).not.toContain(chat.key)
    expect(JSON.stringify(result)).not.toContain(turn.text)
  }))

  it('keeps transport failures distinct from a model refusal and never retries', () => withDevice(async f => {
    await f.rent()
    const mock = upstream(() => sse(delta('我帮不了你。', 'stop') + end))
    const text = { ...turn, speak: false }
    expect(await events(await f.turn(text))).toMatchObject([
      { type: 'start' }, { type: 'text', delta: '我帮不了你。' }, { type: 'done', stats: { firstAudioMs: null, usage: null } },
    ])
    for (const broken of [sse(delta('中断', 'stop')), sse(delta('内容') + end), sse(end),
      sse(delta('太长', 'length') + end), sse('data: {bad}\n\n'), new Response('PRIVATE', { status: 502 })]) {
      mock.mockReturnValueOnce(broken)
      const list = await events(await f.turn(text))
      expect(list.at(-1)).toEqual({ type: 'error', code: 'voice_generation_failed' })
      expect(JSON.stringify(list)).not.toContain('PRIVATE')
    }
    mock.mockReturnValueOnce(sse(complete)).mockReturnValueOnce(audio(6))
    expect((await events(await f.turn(turn))).at(-1)).toEqual({ type: 'error', code: 'voice_synthesis_failed' })
    expect(mock).toHaveBeenCalledTimes(9)
  }))

  it('times out an upstream that never produces a token without replay or a fake answer', async () => {
    await withDevice(async f => {
      await f.rent()
      let cancelled = false
      const mock = upstream((_url, init) => new Promise<Response>((_, reject) => {
        init.signal!.addEventListener('abort', () => { cancelled = true; reject(init.signal!.reason) }, { once: true })
      }))
      const result = await events(await f.turn({ ...turn, speak: false }))
      expect(result).toMatchObject([{ type: 'start' }, { type: 'error', code: 'voice_timeout' }])
      expect(cancelled).toBe(true)
      expect(mock).toHaveBeenCalledTimes(1)
    })
  }, 30000)

  it('streams before completion, rejects overlap, and releases both upstreams on disconnect', () => withDevice(async f => {
    await f.rent()
    const signals: AbortSignal[] = []
    const mock = upstream((url, init) => {
      const signal = init.signal!
      signals.push(signal)
      if (url === chat.url) return sse(new ReadableStream({
        start(c) {
          c.enqueue(Buffer.from(delta('先说完整的第一句。再继续')))
          signal.addEventListener('abort', () => c.error(signal.reason), { once: true })
        },
      }))
      return new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    })
    const controller = new AbortController()
    const res = await f.turn(turn, {}, controller.signal)
    const reader = res.body!.getReader()
    await reader.read()
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    expect((await f.turn(turn)).status).toBe(429)
    controller.abort()
    await vi.waitFor(() => expect(signals.map(signal => signal.aborted)).toEqual([true, true]))
    mock.mockReturnValueOnce(sse(complete))
    expect((await events(await f.turn({ ...turn, speak: false }))).at(-1)?.type).toBe('done')
    expect(mock).toHaveBeenCalledTimes(3)
  }))
})

describe('Voice configuration and model boundaries', () => {
  it('rejects bad files, TLS downgrade, unbound voice and local production providers', () => {
    const dir = mkdtempSync(join(root!, 'configuration-'))
    const file = join(dir, 'test.json')
    const env = { NODE_ENV: 'production', TRUSTED_ORIGINS: 'https://admin.example.invalid', DEVICE_API_ENV: 'TEST',
      DEVICE_DB_ID: randomUUID(), DEVICE_PAIRING_KEY: 'b'.repeat(64), DATABASE_PATH: join(dir, 'isolated.sqlite'), VOICE_CONFIG_FILE: file }
    expect(() => loadConfig(env)).toThrow('Invalid voice configuration')
    for (const url of ['http://chat.example.invalid/chat/completions', 'https://name:pass@chat.example.invalid/chat/completions', chat.url+'?secret=bad']) {
      writeFileSync(file, JSON.stringify({ ...config, chat: { ...chat, url } }))
      expect(() => loadConfig(env)).toThrow('Invalid voice configuration')
    }
    const local = { ...config, provider: 'local', chat: { ...chat, url: 'https://127.0.0.1:19327/v1/chat/completions' } }
    writeFileSync(file, JSON.stringify(local))
    expect(() => loadConfig(env)).toThrow('Invalid voice configuration')
    writeFileSync(file, JSON.stringify({ ...local, speech: { ...speech, url: 'https://127.0.0.1:19328/speak' } }))
    expect(loadConfig(env).voice?.provider).toBe('local')
    expect(() => loadConfig({ ...env, DEVICE_API_ENV: 'PROD' })).toThrow('Invalid voice configuration')
    expect(() => loadConfig({ ...env, DEVICE_PAIRING_KEY: undefined })).toThrow('requires device pairing')
  })

  it('uses the same conversation for both models, never speaks reasoning, and leaves unknown price null', async () => {
    const mock = upstream(() => sse('data: {"choices":[{"delta":{"reasoning_content":"hidden"}}]}\n\n' + complete))
    try {
      for (const provider of ['deepseek', 'minimax'] as const) {
        const received: string[] = []
        const usage = await generate({ ...config, provider, model: provider === 'deepseek' ? config.model : 'minimax-test', fenPerMillion: undefined },
          voiceTurnSchema.parse(turn), new AbortController().signal, async text => { received.push(text) })
        expect(received.join('')).toBe('刚才那只猫叫糯米。')
        expect(usage?.estimatedCostMicroFen).toBeNull()
      }
      const bodies = mock.mock.calls.map(([, init]) => JSON.parse(String(init.body)))
      expect(bodies[0].messages).toEqual(bodies[1].messages)
      expect(bodies[0].thinking).toEqual({ type: 'disabled' })
      expect(bodies[1]).not.toHaveProperty('thinking')
      expect(bodies[1].reasoning_split).toBe(true)
    } finally { vi.unstubAllGlobals() }
  })

  it('does not split on a comma or tear off a closing quote', () => {
    const spoken: string[] = []
    const chunks = sentences(text => spoken.push(text))
    chunks.feed('她说：“别急，')
    chunks.feed('我就在这里。')
    chunks.feed('”然后呢？')
    chunks.flush()
    expect(spoken).toEqual(['她说：“别急，我就在这里。”', '然后呢？'])
  })
})
