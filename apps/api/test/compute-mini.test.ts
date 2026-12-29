import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs'
import type { IncomingHttpHeaders } from 'node:http'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { maxTranscriptionBytes } from '@starter/contracts'
import { expect, it, vi, type TestContext } from 'vitest'
import { digest, NodePool, type CapacityEvent, type Registered } from '../src/compute/pool.js'
import type { CapacityReport } from '../src/compute/capacity.js'

const route = 'inference/transcribe'
const audio = { media: 'application/octet-stream', body: new ArrayBuffer(2) }
const json = { media: 'application/json', body: '{}' }

// Temporary loopback identities only. Use the same OpenSSL as compute-renewal.
function identity() {
  const root = process.env.STARTER_TEST_DIR
  if (!root) throw Error('Use the isolated runner')
  const dir = mkdtempSync(join(root, 'mini-tls-'))
  const bundled = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'usr', 'bin', 'openssl.exe')
  const openssl = process.env.COMPUTE_OPENSSL ?? (existsSync(bundled) ? bundled : 'openssl')
  const config = join(dir, 'leaf.cnf')
  const path = join(dir, 'test.key')
  const key = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  writeFileSync(config, `[req]
distinguished_name=dn
x509_extensions=leaf
[dn]
[leaf]
basicConstraints=critical,CA:FALSE
subjectAltName=IP:127.0.0.1
extendedKeyUsage=serverAuth,clientAuth
`)
  writeFileSync(path, key, { mode: 0o600, flag: 'wx' })
  try {
    const cert = execFileSync(openssl, ['req', '-x509', '-new', '-key', path, '-config', config, '-days', '1',
      '-subj', '/CN=' + randomUUID()], { windowsHide: true, encoding: 'utf8' })
    return { cert, key }
  } finally { unlinkSync(path) }
}

function fixture({ onTestFinished }: TestContext) {
  const client = identity()
  const events: CapacityEvent[] = []
  const pool = new NodePool([], 443, randomUUID(), client, randomBytes(32), event => events.push(event), true)
  onTestFinished(() => pool.close())
  async function worker(transcription = 'v1') {
    const tls = identity()
    const id = randomUUID()
    const calls: Array<{ path: string, headers: IncomingHttpHeaders, body: Buffer }> = []
    const state = { inference: 'v1', transcription, stall: false, closed: false, encoded: false }
    const server = createServer({ ...tls, ca: client.cert, requestCert: true, rejectUnauthorized: true }, (req, res) => {
      if (req.headers.authorization !== 'Bearer ' + digest('rpc-v1:' + pool.credential(row))) {
        res.writeHead(401).end()
        return
      }
      if (req.method === 'GET' && req.url === '/internal/v1/probe') {
        if (state.inference) res.setHeader('X-Compute-Inference', state.inference)
        if (state.transcription) res.setHeader('X-Compute-Transcription', state.transcription)
        res.end(JSON.stringify({ nodeId: id, activeStreams: 0 }))
        return
      }
      const parts: Buffer[] = []
      req.on('data', (part: Buffer) => parts.push(part))
      req.on('end', () => {
        const { authorization: _auth, ...headers } = req.headers
        calls.push({ path: req.method + ' ' + req.url, headers, body: Buffer.concat(parts) })
        if (state.encoded) res.setHeader('Content-Encoding', 'gzip')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        if (!state.stall) res.end('{"text":"ok"}')
        else {
          res.on('close', () => { state.closed = true })
          res.write('{"text":"')
        }
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    onTestFinished(() => { server.closeAllConnections(); server.close() })
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing port')
    const row: Registered = {
      id, state: 'active', generation: 1, revision: 3, name: 'test', port: address.port,
      certificate: tls.cert, fingerprint: new X509Certificate(tls.cert).fingerprint256,
      lastSeenAt: Date.now(), codeHash: null, claimHash: null, expiresAt: Date.now(),
    }
    const grant = pool.grant(row)
    expect(pool.authorize(grant.permit)).toBe(true)
    expect(pool.authorize(grant.permit, { proxy_name: grant.proxyName, remote_port: row.port })).toBe(true)
    const heartbeat = (change: Partial<CapacityReport> = {}) => pool.heartbeat(row, {
      bootId: id, slots: 2, cpuCount: 4, freeDiskMiB: 4096, freeMemoryMiB: 4096,
      runningJobs: 0, activeStreams: 0, activeSync: 0, ...change,
    })
    await vi.waitFor(() => {
      if (!pool.ready(id)) heartbeat()
      expect(pool.ready(id)).toBe(true)
    })
    return { id, calls, state, heartbeat, mini: pool.miniInference(id) }
  }
  return { pool, events, worker }
}

it('pins all three operations to a single capable resident and keeps generic inference separate', async context => {
  const { pool, events, worker } = fixture(context)
  const spare = await worker()
  const { id, calls, state, heartbeat, mini } = await worker('')
  expect(pool.inferenceReady()).toBe(true)
  expect(mini.ready()).toBe(false)
  expect((await mini.call('inference/chat', 'POST', json)).status).toBe(503)
  await expect(pool.node.call(route, 'POST', audio)).rejects.toThrow()
  await expect(mini.call('invoke', 'POST', audio)).rejects.toThrow()
  await expect(mini.call(route, 'GET', audio)).rejects.toThrow()
  state.transcription = 'v1'
  heartbeat()
  await vi.waitFor(() => expect(mini.ready()).toBe(true))
  for (const body of ['', new ArrayBuffer(0), new ArrayBuffer(3), new ArrayBuffer(maxTranscriptionBytes + 2)]) {
    expect((await mini.call(route, 'POST', { ...audio, body })).status).toBe(400)
  }
  expect((await mini.call(route, 'POST', { ...audio, media: 'text/plain' })).status).toBe(400)
  expect(events).toHaveLength(0)
  const pcm = new Uint8Array(maxTranscriptionBytes)
  pcm[0] = 5
  pcm[pcm.length - 1] = 10
  const timeout = vi.spyOn(AbortSignal, 'timeout')
  try {
    const result = await mini.call(route, 'POST', { ...audio, body: pcm.buffer })
    expect(await result.json()).toEqual({ text: 'ok' })
    expect(timeout).toHaveBeenCalledWith(8000)
  } finally { timeout.mockRestore() }
  expect(calls[0]!.body.equals(pcm)).toBe(true)
  expect(calls[0]!.headers).toMatchObject({
    'content-length': String(pcm.length), 'content-type': audio.media, 'x-sample-rate': '16000',
    accept: 'application/json', 'accept-encoding': 'identity',
  })
  expect(calls[0]!.headers['content-encoding']).toBeUndefined()
  for (const kind of ['chat', 'speech']) await (await mini.call('inference/' + kind, 'POST', json)).text()
  expect(calls.map(call => call.path)).toEqual(['transcribe', 'chat', 'speech'].map(kind => 'POST /internal/v1/inference/' + kind))
  expect(events.filter(e => e.event === 'release').map(e => e.mode)).toEqual(['sync', 'stream', 'sync'])
  state.transcription = 'v2'
  heartbeat({ services: ['sync'] })
  expect(mini.ready()).toBe(false)
  expect((await mini.call(route, 'POST', audio)).status).toBe(503)
  heartbeat()
  await vi.waitFor(() => expect(mini.ready()).toBe(false))
  pool.drop(id)
  expect((await mini.call('inference/speech', 'POST', json)).status).toBe(503)
  expect(spare.calls).toHaveLength(0)
  expect(pool.inferenceReady()).toBe(true)
  expect(await (await pool.node.call('inference/chat', 'POST', json)).json()).toEqual({ text: 'ok' })
  expect(spare.calls).toHaveLength(1)
})

it('holds one synchronous slot through cancellation and only retries admission after an idle report', async context => {
  const { events, worker } = fixture(context)
  const { calls, state, heartbeat, mini } = await worker()
  const spare = await worker()
  const controller = new AbortController()
  state.stall = true
  const response = await mini.call(route, 'POST', { ...audio, signal: controller.signal })
  expect((await mini.call('inference/speech', 'POST', json)).status).toBe(429)
  controller.abort()
  await expect(response.text()).rejects.toThrow()
  await vi.waitFor(() => expect(state.closed).toBe(true))
  expect(events.map(e => e.event)).toEqual(['reserve', 'uncertain'])
  expect((await mini.call(route, 'POST', audio)).status).toBe(429)
  expect(calls).toHaveLength(1)
  expect(spare.calls).toHaveLength(0)
  state.stall = false
  state.encoded = true
  heartbeat()
  const encoded = await mini.call(route, 'POST', audio)
  expect(encoded.headers.get('content-encoding')).toBe('gzip')
  await encoded.body?.cancel()
  state.inference = ''
  await vi.waitFor(() => {
    if (mini.ready()) heartbeat()
    expect(mini.ready()).toBe(false)
  })
  expect((await mini.call(route, 'POST', audio)).status).toBe(503)
  expect(spare.calls).toHaveLength(0)
})
