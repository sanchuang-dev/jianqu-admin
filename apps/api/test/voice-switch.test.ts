import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, it } from 'vitest'
import { voiceSettingsSchema, type VoiceSettingsInput } from '@starter/contracts'
import { voiceFixture } from './fixtures/voice-http.js'

it('selects providers once per admitted turn while SOS and settings stay independent', async () => {
  const root = process.env.STARTER_TEST_DIR
  if (!root) throw new Error('Use isolated test runner')
  const calls: string[] = []
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const server = createServer(async (req, res) => {
    req.resume()
    const url = req.url!
    calls.push(url)
    if (url.endsWith('/chat/completions')) {
      if (calls.length === 1) await hold
      const frame = { choices: [{ delta: { content: '第一句话说完。第二句话。' }, finish_reason: 'stop' }] }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      return res.end('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n')
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-sample-rate': '44100', 'content-length': '4' })
    res.end(Buffer.alloc(4))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing port')
    const endpoint = (path: string) => ({ url: 'http://127.0.0.1:' + address.port + path, key: randomUUID() })
    const f = await voiceFixture(root, {
      provider: 'local', model: 'a', chat: endpoint('/a/chat/completions'), speech: endpoint('/a/speech'),
      chatOptions: [{ id: 'b', label: 'B', provider: 'local', model: 'b', chat: endpoint('/b/chat/completions') }],
      speechOptions: [{ id: 'b', label: 'B', speech: endpoint('/b/speech') }],
    })
    try {
      await f.rent()
      const save = async (value: VoiceSettingsInput) => {
        const response = await fetch(f.base + '/voice/settings', {
          method: 'PUT', headers: { ...f.staff, 'content-type': 'application/json' }, body: JSON.stringify(value),
        })
        expect(response.status).toBe(200)
        return voiceSettingsSchema.parse(await response.json())
      }
      const speak = () => f.turn({ text: 'TEST', speak: true }).then(r => r.text())
      const first = speak()
      await expect.poll(() => calls.length).toBe(1)
      const selected = await save({ revision: 0, chatId: 'b', speechId: 'b' })
      const sos = await fetch(f.base + '/device/v1/sos', {
        method: 'POST', headers: { Authorization: 'Bearer ' + f.identity.deviceToken,
          'X-Jianqu-Environment': 'TEST', 'content-type': 'application/json' },
        body: JSON.stringify({ eventId: randomUUID(), source: 'screen' }),
      })
      expect(sos.status).toBe(201)
      release()
      expect(await first).toContain('"type":"done"')
      expect(calls.splice(0)).toEqual(['/a/chat/completions', '/a/speech', '/a/speech'])
      expect(await speak()).toContain('"type":"done"')
      expect(calls.splice(0)).toEqual(['/b/chat/completions', '/b/speech', '/b/speech'])
      await save({ revision: selected.revision, chatId: 'b', speechId: 'default' })
      expect(await speak()).toContain('"type":"done"')
      expect(calls).toEqual(['/b/chat/completions', '/a/speech', '/a/speech'])
    } finally { release(); await f.close() }
  } finally {
    release()
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})
