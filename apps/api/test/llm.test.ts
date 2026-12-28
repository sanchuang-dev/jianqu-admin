import { randomBytes, randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { llmCreateSchema, llmListSchema, voiceSettingsSchema } from '@starter/contracts'
import { voiceFixture } from './fixtures/voice-http.js'
import { modelFetch, publicAddress } from '../src/llm/transport.js'

const root = process.env.STARTER_TEST_DIR
if (!root) throw new Error('Use isolated test runner')
const model = { label: '测试对话', model: 'my/model', baseUrl: 'https://test.example.com/v1', apiKey: randomUUID() }
const chat = { text: '只回复三个字', speak: false }

function stream(usage: boolean) {
  const frames = [
    { choices: [{ index: 0, delta: { role: 'assistant', content: '好' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: '的呀' }, finish_reason: 'stop' }] },
    ...(usage ? [{ choices: [], usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112,
      prompt_tokens_details: { cached_tokens: 30 }, completion_tokens_details: { reasoning_tokens: 5 } } }] : []),
  ]
  return new Response(frames.map(x => 'data: ' + JSON.stringify(x) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
}

it('rejects non-public targets, literal hosts and credentials in API bases', () => {
  for (const ip of ['127.0.0.1', '169.254.169.254', '10.0.0.1', '192.168.1.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1']) {
    expect(publicAddress(ip)).toBe(false)
  }
  expect(publicAddress('1.1.1.1')).toBe(true)
  for (const baseUrl of ['http://test.example.com', 'https://localhost', 'https://10.0.0.1', 'https://0x7f000001',
    'https://a@b.com', 'https://a.com/v1?key=q', 'https://a.com:8443', 'https://a.com/v1/chat/completions']) {
    expect(llmCreateSchema.safeParse({ ...model, baseUrl }).success).toBe(false)
  }
})

it('refuses a loopback DNS result at the actual fetch connection', async () => {
  const local = 'https://localhost'
  const send = modelFetch(local, 'test-only')
  await expect(send(local + '/chat/completions', { method: 'POST', signal: AbortSignal.timeout(3000) }))
    .rejects.toMatchObject({ cause: { message: 'Disallowed address' } })
})

it('keeps model management disabled until a separate key is configured', async () => {
  const f = await voiceFixture(root!, null)
  try {
    const path = f.base + '/llms'
    expect(await (await fetch(path, { headers: f.staff })).json()).toEqual({ enabled: false, models: [] })
    expect((await fetch(path, { method: 'POST', headers: { ...f.staff, 'content-type': 'application/json' },
      body: JSON.stringify(model) })).status).toBe(503)
    expect((await f.db.execute('select * from llm_models')).rows).toHaveLength(0)
  } finally { await f.close() }
})

it('protects keys, trials through Pi AI, switches on the next device turn and counts known tokens once', async () => {
  const f = await voiceFixture(root!, null, randomBytes(32))
  const native = globalThis.fetch
  const send = (path: string, method = 'GET', body?: object, headers = f.staff) =>
    native(f.base + path, { method, headers: { ...headers, 'content-type': 'application/json' },
      body: body && JSON.stringify(body) })
  const requests: RequestInit[] = []
  let upstream: () => Response = () => new Response('private error ' + model.apiKey, { status: 429 })
  vi.stubGlobal('fetch', async (url: URL | string, init: RequestInit) => {
    if (String(url).startsWith(f.base + '/')) return native(url, init)
    expect(String(url)).toBe(model.baseUrl + '/chat/completions')
    requests.push(init)
    return upstream()
  })
  try {
    expect((await native(f.base + '/llms')).status).toBe(401)
    expect((await send('/llms', 'POST', model, { ...f.staff, 'x-csrf-token': '' })).status).toBe(403)
    const created = await send('/llms', 'POST', model)
    expect(created.status).toBe(201)
    const { id } = await created.json()
    const path = '/llms/' + id
    const active = { revision: 0, chatId: 'llm-' + id, speechId: null }
    const read = async () => llmListSchema.parse(await (await send('/llms')).json())
    expect((await read()).models[0]).toEqual({ id, label: model.label, model: model.model, baseUrl: model.baseUrl,
      verifiedAt: null, inUse: false })
    expect(JSON.stringify((await f.db.execute('select * from llm_models')).rows)).not.toContain(model.apiKey)
    expect((await send('/voice/settings', 'PUT', active)).status).toBe(400)
    const trial = () => send(path + '/trial', 'POST', { text: chat.text })
    const failed = await trial()
    expect(failed.status).toBe(502)
    expect(await failed.text()).not.toContain(model.apiKey)
    expect(requests).toHaveLength(1)
    expect((await read()).models[0]?.verifiedAt).toBeNull()
    upstream = () => stream(true)
    const result = await trial()
    expect(await result.json()).toMatchObject({ answer: '好的呀', usage: { inputTokens: 100, outputTokens: 12 } })
    expect(requests[1]?.redirect).toBe('error')
    expect(new Headers(requests[1]?.headers).get('authorization')).toBe('Bearer ' + model.apiKey)
    expect(JSON.parse(String(requests[1]?.body))).toMatchObject({ model: model.model, stream: true, stream_options: { include_usage: true } })
    const settings = voiceSettingsSchema.parse(await (await send('/voice/settings')).json())
    expect(settings.chatId).toBeNull()
    expect(settings.chats[0]?.id).toBe(active.chatId)
    expect((await send('/voice/settings', 'PUT', active)).status).toBe(200)
    expect((await read()).models[0]?.inUse).toBe(true)
    expect((await send(path, 'DELETE')).status).toBe(409)
    await f.rent()
    expect((await f.turn(chat, { 'X-Jianqu-Require-Inference': 'compute-v1' })).status).toBe(503)
    expect(requests).toHaveLength(2)
    const turn = await f.turn({ ...chat, history: [{ user: '你好', assistant: '在呢' }] })
    expect(await turn.text()).toContain('"inputTokens":100,"outputTokens":12')
    expect(JSON.parse(String(requests.at(-1)?.body)).messages.map((m: {role: string}) => m.role))
      .toEqual(['system', 'user', 'assistant', 'user'])
    upstream = () => stream(false)
    expect(await (await f.turn(chat)).text()).toContain('"usage":null')
    await vi.waitFor(async () => expect(await (await send('/voice/usage')).json()).toMatchObject({
      rows: [{ turns: 2, tokens: { reportedTurns: 1, input: 100, output: 12 } }],
    }))
    expect((await send('/voice/settings', 'PUT', { ...active, revision: 1, chatId: null,
      overrides: { android: { chatId: active.chatId } } })).status).toBe(200)
    expect((await send(path, 'DELETE')).status).toBe(409)
    expect((await send('/voice/settings', 'PUT', { ...active, revision: 2, chatId: null, overrides: {} })).status).toBe(200)
    expect((await send(path, 'DELETE')).status).toBe(200)
    expect((await read()).models).toEqual([])
    const audit = JSON.stringify((await f.db.execute('select * from audit_events')).rows)
    expect(audit).not.toContain(model.apiKey)
    expect(audit).not.toContain(chat.text)
    expect(audit).toContain('llm.trial')
  } finally {
    vi.unstubAllGlobals()
    await f.close()
  }
})
