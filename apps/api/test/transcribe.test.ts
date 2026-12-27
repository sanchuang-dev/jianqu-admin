import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { expect, it, vi } from 'vitest'
import { maxTranscriptionBytes } from '@starter/contracts'
import { transcribe } from '../src/voice/transcribe.js'

type Endpoint = { url: string; key: string }
const json = { 'content-type': 'application/json; charset=utf-8' }

async function withWorker(
  handle: (req: IncomingMessage, res: ServerResponse) => void,
  test: (endpoint: Endpoint) => Promise<void>,
) {
  const server = createServer(handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing port')
    await test({ url: 'http://127.0.0.1:' + address.port + '/transcribe', key: randomUUID() })
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
}

it('sends exactly the selected PCM16 slice with service auth and accepts a bounded split UTF-8 result', async () => {
  expect(maxTranscriptionBytes).toBe(512000)
  const source = Buffer.alloc(32004, 0xff)
  const pcm = source.subarray(2, 32002)
  for (let i = 0; i < 16000; i++) pcm.writeInt16LE(i - 8000, i * 2)
  const received: Buffer[] = []
  let request: IncomingMessage | undefined
  await withWorker((req, res) => {
    request = req
    req.on('data', (part: Buffer) => received.push(part))
    req.on('end', () => {
      const reply = Buffer.from(JSON.stringify({ text: '  栗子  ' }))
      res.writeHead(200, json)
      res.write(reply.subarray(0, 12))
      res.write(reply.subarray(12))
      res.end(Buffer.alloc(4096 - reply.length, 32))
    })
  }, async endpoint => {
    expect(await transcribe(endpoint, pcm, AbortSignal.timeout(3000))).toBe('栗子')
    expect(request?.method).toBe('POST')
    expect(request?.url).toBe('/transcribe')
    expect(request?.headers).toMatchObject({
      authorization: 'Bearer ' + endpoint.key, 'content-type': 'application/octet-stream',
      'x-sample-rate': '16000', 'content-length': '32000', accept: 'application/json', 'cache-control': 'no-store',
    })
    expect(Buffer.concat(received).equals(pcm)).toBe(true)
  })
})

it('rejects redirects, bad status, length, MIME, encoding and schema without retry or disclosure', async () => {
  const good = JSON.stringify({ text: 'private result' })
  const replies: Array<(res: ServerResponse) => void> = [
    res => res.writeHead(307, { location: '/other' }).end(),
    res => res.writeHead(503, json).end(good),
    res => res.writeHead(200, { 'content-type': 'text/plain' }).end(good),
    res => res.writeHead(200, { ...json, 'content-length': '4097' }).end(good.padEnd(4097)),
    res => { res.writeHead(200, json); res.write(good); res.end(' '.repeat(4096)) },
    res => res.writeHead(200, { ...json, 'content-length': '100', connection: 'close' }).end(good),
    res => res.writeHead(200, json).end(Buffer.concat([Buffer.from('{"text":"'), Buffer.from([0xff]), Buffer.from('"}')])),
    res => res.writeHead(200, json).end('not JSON'),
    res => res.writeHead(200, json).end('{"text":"   "}'),
    res => res.writeHead(200, json).end(JSON.stringify({ text: 'a'.repeat(301) })),
    res => res.writeHead(200, json).end('{"text":"ok","key":"private"}'),
  ]
  let attempts = 0
  await withWorker((req, res) => {
    req.resume()
    const reply = replies[attempts++]
    if (reply) reply(res)
    else res.writeHead(500).end()
  }, async endpoint => {
    for (let i = 0; i < replies.length; i++) {
      await expect(transcribe(endpoint, new Uint8Array(2), AbortSignal.timeout(3000)))
        .rejects.toThrow(/^Transcription failed$/)
      expect(attempts).toBe(i + 1)
    }
  })
})

it('releases an unfinished upstream response on cancellation', async () => {
  const controller = new AbortController()
  let opened = false, closed = false
  await withWorker((req, res) => {
    req.resume()
    res.on('close', () => { closed = true })
    res.writeHead(200, json)
    res.write('{"text":"')
    opened = true
  }, async endpoint => {
    const pending = transcribe(endpoint, new Uint8Array(2), controller.signal)
    await vi.waitFor(() => expect(opened).toBe(true))
    controller.abort(new Error('private reason'))
    await expect(pending).rejects.toThrow(/^Transcription failed$/)
    await vi.waitFor(() => expect(closed).toBe(true))
  })
})
