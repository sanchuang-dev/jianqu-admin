// Fixed Proto TEST checks. Installed as a standalone file in verification/.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'

const [mode = 'check', ...extra] = process.argv.slice(2)
if (extra.length || !['ready', 'check', 'stress', 'direct'].includes(mode)) {
  console.error('Usage: node verification/compute-resident.mjs [ready|check|stress|direct]')
  process.exit(2)
}

const started = performance.now()
const elapsed = () => Math.round(performance.now() - started)
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
let phase = 'credential'
let completed = 0
let status
let token

// A direct loopback connection with no redirect handling or proxy lookup.
async function rpc(path, expected, signal, options = {}) {
  status = undefined
  const response = await new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: 18134, path, agent: false,
      method: options.method ?? 'GET', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      headers: { ...options.headers, Authorization: 'Bearer ' + token },
    }, resolve)
    req.once('error', reject)
    req.end(options.body)
  })
  status = response.statusCode
  if (status !== expected) {
    response.destroy()
    throw Error('Unexpected HTTP status')
  }
  return new Response(Readable.toWeb(response), { headers: response.headers })
}

async function ready() {
  phase = 'ready'
  const signal = AbortSignal.timeout(90_000)
  for (;;) {
    try {
      if (mode !== 'direct') {
        const queue = await rpc('/v1/queue', 200, signal)
        await queue.body.cancel()
      }
      const { nodeId } = await (await rpc('/v1/probe', 200, signal)).json()
      assert.match(nodeId, uuid)
      return nodeId
    } catch (error) {
      if (status === 401 || status === 403) throw error
      await delay(1000, undefined, { signal })
    }
  }
}

async function thumbnail(signal) {
  // Fixed 640 x 480, 1-bit grayscale checkerboard. No image tool on the controller.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAoAAAAHgAQAAAAAdquFJAAAAoklEQVR42u3QMQEAAAzCMPyb3izAnwrI0VxZ2oBAIBAIBAKBQCAQCAQC' +
    'gUAgEAgEAoFAIBAIBAKBQCAQCAQCgUAgEAgEAoFAIBAIBAKBQCAQCAQCgUAgEAgEAoFA4JzXQCAQCAQCgUAgEAgEAoFAIBAIBAKBQCAQ' +
    'CAQCgUAgEAgEAoFAIBAIBAKBQCAQCAQCgUAgEAgEAoFAIBAIBAKBQOAMPsNTuVe+kebrAAAAAElFTkSuQmCC', 'base64')
  const response = await rpc('/v1/services/image.thumbnail.v1/invoke', 200, signal, {
    method: 'POST', body: png, headers: { 'Content-Type': 'image/png' },
  })
  assert.match(response.headers.get('content-type') ?? '', /^image\/png\b/)
  const image = Buffer.from(await response.arrayBuffer())
  assert.ok(image.length <= 128 * 1024 && image.subarray(0, 8).equals(png.subarray(0, 8)))
  assert.equal(image.readUInt32BE(16), 160)
  assert.equal(image.readUInt32BE(20), 120)
  return { bytes: image.length, width: 160, height: 120 }
}

async function frames(response, started) {
  assert.match(response.headers.get('content-type') ?? '', /^application\/(?:x-)?ndjson\b/i)
  let pending = '', seq = 0, first
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true }))) {
    pending += chunk
    assert.ok(pending.length <= 65536)
    const lines = pending.split('\n')
    pending = lines.pop()
    for (const line of lines) {
      const frame = JSON.parse(line)
      assert.equal(frame.seq, seq)
      assert.equal(frame.type, seq === 0 ? 'start' : seq === 9 ? 'end' : 'data')
      if (seq === 1) first = performance.now() - started
      seq++
    }
  }
  assert.equal(pending, '')
  assert.equal(seq, 10)
  assert.ok(performance.now() - started - first >= 150, 'Buffered stream')
  return first
}

async function transcode(ids, overall) {
  const signal = AbortSignal.any([overall, AbortSignal.timeout(45_000)])
  const submitted = await rpc('/v1/jobs', 202, signal, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ serviceId: 'video.transcode.v1', profile: 'h264-cpu' }),
  })
  const { jobId } = await submitted.json()
  assert.match(jobId, uuid)
  assert.ok(!ids.has(jobId))
  ids.add(jobId)
  for (;;) {
    await delay(250, undefined, { signal })
    const job = await (await rpc('/v1/jobs/' + jobId, 200, signal)).json()
    assert.equal(job.jobId, jobId)
    if (job.state === 'queued' || job.state === 'running') continue
    assert.equal(job.state, 'succeeded')
    assert.equal(job.attempt, 1)
    const { bytes, sha256 } = job.result
    assert.ok(Number.isSafeInteger(bytes) && bytes > 0)
    assert.match(sha256, /^[a-f0-9]{64}$/)
    completed++
    return { jobId, attempt: job.attempt, bytes, sha256 }
  }
}

async function run() {
  token = (await readFile('/srv/bcm/compute/client/rpc', 'utf8')).trim()
  if (!/^[0-9a-f]{64}$/i.test(token)) throw Error('Invalid credential')
  const report = { status: 'PASS', mode, node: await ready(), readyMs: elapsed() }
  if (mode === 'ready') return report
  const signal = AbortSignal.timeout(mode === 'stress' ? 600_000 : 65_000)
  if (mode === 'check' || mode === 'direct') {
    phase = 'sync'
    report.sync = await thumbnail(signal)
    phase = 'stream'
    const start = performance.now()
    const stream = await rpc('/v1/services/sample.frames.v1/stream', 200, signal, { method: 'POST' })
    report.stream = { frames: 10, firstFrameMs: Math.round(await frames(stream, start)) }
    if (mode === 'direct') return report
  }
  phase = 'async'
  const ids = new Set()
  const count = mode === 'stress' ? 65 : 1
  let last
  for (let i = 0; i < count; i++) last = await transcode(ids, signal)
  report.async = { count: completed, last }
  return report
}

try {
  console.log(JSON.stringify({ ...await run(), elapsedMs: elapsed() }))
} catch {
  // Never log request headers, bodies, file contents or thrown assertions.
  console.error(JSON.stringify({ status: 'FAIL', mode, phase, http: status, completed, elapsedMs: elapsed() }))
  process.exitCode = 1
}
