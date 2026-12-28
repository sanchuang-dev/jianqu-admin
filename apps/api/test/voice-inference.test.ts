import { expect, it } from 'vitest'
import { withInference } from '../src/voice/inference.js'
import { serviceCatalog } from '../src/voice/catalog.js'
import { voiceFixture } from './fixtures/voice-http.js'

const root = process.env.STARTER_TEST_DIR!
const required = { 'X-Jianqu-Require-Inference': 'compute-v1' }
const input = { text: '你好', speak: true }

it('keeps admission and streams node text and verified PCM without any provider secret', async () => {
  const routes: string[] = []
  const voice = withInference(null, {
    ready: () => true,
    async call(route, method, options) {
      routes.push(route)
      expect(method).toBe('POST')
      expect(options?.signal).toBeInstanceOf(AbortSignal)
      const body = JSON.parse(String(options?.body))
      if (route === 'inference/chat') {
        expect(body.model).toBe('xiaonuan-minicpm5-2b')
        return new Response('data: {"choices":[{"delta":{"content":"你好。"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } })
      }
      expect(body).toEqual({ text: '你好。', speed: 1 })
      return new Response(new Uint8Array([1, 2]), { headers: {
        'Content-Type': 'application/octet-stream', 'Content-Length': '2', 'X-Sample-Rate': '44100',
      } })
    },
  })
  const f = await voiceFixture(root, voice)
  try {
    expect((await f.turn(input, required)).status).toBe(403)
    await f.rent()
    expect((await f.turn(input, { 'X-Jianqu-Require-Inference': 'other' })).status).toBe(503)
    const res = await f.turn(input, required)
    const events = (await res.text()).trim().split('\n').map(line => JSON.parse(line))
    expect(events.map(e => e.type)).toEqual(['start', 'text', 'audio', 'done'])
    expect(events[2]).toMatchObject({ sampleRate: 44100, pcm: 'AQI=' })
    expect(routes).toEqual(['inference/chat', 'inference/speech'])
  } finally { await f.close() }
})

it('retains configured defaults and rejects node-only requests before a remote call', async () => {
  const voice = withInference({ provider: 'deepseek', model: 'other', chat: { url: 'https://example.invalid', key: 'fixture' } })
  expect(serviceCatalog(voice).chats.map(c => c.id)).toEqual(['default', 'compute-chat'])
  const f = await voiceFixture(root, voice)
  try {
    await f.rent()
    expect((await f.turn({ ...input, speak: false }, required)).status).toBe(503)
  } finally { await f.close() }
})

