import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { voiceTurnSchema } from '@starter/contracts'
import { loadVoiceConfig } from '../src/voice/config.js'
import { resolveVoice, serviceCatalog, serviceUrl } from '../src/voice/catalog.js'
import { runTurn } from '../src/voice/turn.js'

const root = process.env.STARTER_TEST_DIR
if (!root) throw new Error('Use isolated test runner')
const endpoint = (url: string) => ({ url, key: randomUUID() })
const original = {
  provider: 'deepseek', model: 'main', chat: endpoint('https://first.invalid/chat/completions'),
  speech: endpoint('https://a.invalid/speak'), fenPerMillion: { input: 1, output: 2 },
}
const chat = {
  id: 'other', label: '  Alternate  ', provider: 'minimax', model: 'backup',
  chat: endpoint('https://second.invalid/v1/chat/completions'),
}
const speech = { id: 'other', label: 'Alternate TTS', speech: endpoint('https://b.invalid/speak') }
const catalog = { ...original, chatOptions: [chat], speechOptions: [speech] }

function read(value: object, environment: 'TEST' | 'PROD' = 'TEST') {
  const path = join(mkdtempSync(join(root!, 'catalog-')), 'voice.json')
  writeFileSync(path, JSON.stringify(value))
  return loadVoiceConfig(path, environment)
}

it('keeps file defaults and restricts summaries to public fields', () => {
  expect(serviceCatalog(null)).toEqual({ chats: [], speeches: [] })
  expect(resolveVoice(null, null)).toBeNull()
  expect(resolveVoice(read(original), null)).toEqual(original)
  const voice = read(catalog)
  expect(serviceCatalog(voice)).toEqual({
    chats: [
      { id: 'default', label: expect.any(String), provider: 'deepseek', model: 'main' },
      { id: 'other', label: 'Alternate', provider: 'minimax', model: 'backup' },
    ],
    speeches: [{ id: 'default', label: expect.any(String) }, { id: 'other', label: 'Alternate TTS' }],
  })
  expect(serviceUrl(voice, 'chat', 'default')).toBe(original.chat.url)
  expect(serviceUrl(voice, 'speech', 'other')).toBe(speech.speech.url)
  expect(serviceUrl(voice, 'chat', 'https://example.invalid/')).toBeUndefined()
  expect(serviceUrl(null, 'chat', 'default')).toBeUndefined()
  const noSpeech = read({ ...catalog, speech: undefined })
  expect(serviceCatalog(noSpeech).speeches).toEqual([{ id: 'other', label: 'Alternate TTS' }])
  expect(resolveVoice(noSpeech, null)?.speech).toBeUndefined()
})

it('selects each service independently without reusing stale credentials or pricing', () => {
  const voice = read(catalog)
  expect(resolveVoice(voice, { chatId: 'other', speechId: 'default' })).toEqual({
    provider: chat.provider, model: chat.model, chat: chat.chat, speech: original.speech,
  })
  expect(resolveVoice(voice, { chatId: 'default', speechId: 'other' })).toEqual({
    ...original, speech: speech.speech,
  })
  for (const id of [null, 'removed']) {
    expect(resolveVoice(voice, { chatId: id, speechId: 'default' })).toBeNull()
    expect(resolveVoice(voice, { chatId: 'default', speechId: id })).toEqual({ ...original, speech: undefined })
  }
})

it('exposes only the transcription label and ID and enforces the same endpoint restrictions', () => {
  const option = { id: 'rec', label: '识别', transcription: endpoint('https://rec.invalid/transcribe') }
  const voice = read({ ...original, transcriptionOptions: [option] })
  expect(serviceCatalog(voice).transcriptions).toEqual([{ id: 'rec', label: '识别' }])
  expect(serviceUrl(voice, 'transcription', 'rec')).toBe(option.transcription.url)
  expect(serviceUrl(voice, 'transcription', 'default')).toBeUndefined()
  expect(() => read({ ...original, transcriptionOptions: [option, option] })).toThrow()
  expect(() => read({ provider: 'local', model: 'test', chat: endpoint('https://127.0.0.1/chat/completions'),
    transcriptionOptions: [option] })).toThrow()
})

it('validates every choice and every pairing with a local chat at startup', () => {
  for (const extra of [
    { chatOptions: [chat, chat] }, { speechOptions: [speech, speech] },
    { chatOptions: [{ ...chat, id: 'default' }] }, { speechOptions: [{ ...speech, id: 'default' }] },
    { chatOptions: [{ ...chat, id: '../other' }] }, { speechOptions: [{ ...speech, label: ' ' }] },
    { chatOptions: [{ ...chat, chat: endpoint('https://domain.invalid/wrong') }] },
    { speechOptions: [{ ...speech, speech: endpoint('http://domain.invalid/speak') }] },
    { chatOptions: [{ ...chat, provider: 'local' }] },
    { chatOptions: Array.from({ length: 33 }, (_, i) => ({ ...chat, id: String(i) })) },
  ]) expect(() => read({ ...original, ...extra })).toThrow('Invalid voice configuration')
  const local = { ...chat, provider: 'local', chat: endpoint('https://127.0.0.1:9216/chat/completions') }
  const pair = { ...original, chatOptions: [local], speech: endpoint('https://127.0.0.1:9220/speak') }
  expect(read(pair).chatOptions?.[0]?.provider).toBe('local')
  expect(() => read(pair, 'PROD')).toThrow('Invalid voice configuration')
  expect(() => read({ ...pair, speechOptions: [speech] })).toThrow('Invalid voice configuration')
})

it('uses the old speech endpoint until the in-flight turn finishes', async () => {
  const voice = read(catalog)
  const selected = { chatId: 'default', speechId: 'default' }
  const urls: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url)
    if (url.endsWith('/chat/completions')) {
      const frame = { choices: [{ delta: { content: 'Hello.' }, finish_reason: 'stop' }] }
      return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response(new Uint8Array(4), {
      headers: { 'content-type': 'application/octet-stream', 'content-length': '4', 'x-sample-rate': '44100' },
    })
  })
  try {
    for (let i = 0; i < 2; i++) {
      const current = resolveVoice(voice, selected)!
      await runTurn(current, voiceTurnSchema.parse({ text: 'test', speak: true }), new AbortController().signal,
        () => 0, async event => {
          if (event.type === 'text') Object.assign(selected, { chatId: 'other', speechId: 'other' })
        }, { ttsCalls: 0, ttsCompleted: 0, ttsChars: 0, pcmBytes: 0 })
    }
    expect(urls).toEqual([original.chat.url, original.speech.url, chat.chat.url, speech.speech.url])
  } finally { vi.unstubAllGlobals() }
})
