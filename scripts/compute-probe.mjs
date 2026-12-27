// CMP-08. Run against an isolated BCM listener and a dedicated Windows node work directory.
// node scripts/compute-probe.mjs [offline|restored] — the caller owns the process lifecycle.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'

const mode = process.argv[2] ?? 'all'
const {
  COMPUTE_API_TOKEN: token, COMPUTE_LISTEN: address,
  COMPUTE_FFMPEG: ffmpeg, COMPUTE_WORK: work,
} = process.env
assert.ok(['all', 'offline', 'restored'].includes(mode), 'Unknown probe mode')
assert.ok(/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(address ?? '') && Number(address.split(':')[1]) <= 65535,
  'COMPUTE_LISTEN must be 127.0.0.1:port')
assert.ok(token?.length >= 32 && /^[!-~]+$/.test(token), 'Invalid COMPUTE_API_TOKEN')
assert.ok(ffmpeg && isAbsolute(ffmpeg), 'COMPUTE_FFMPEG must be an absolute path')
if (mode === 'all') assert.ok(work && isAbsolute(work), 'COMPUTE_WORK must be an absolute path')

const report = (check, fields) => console.log(JSON.stringify({ check, ...fields }))
const elapsed = start => Math.round(performance.now() - start)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function media(args, input) {
  const result = spawnSync(ffmpeg, ['-nostdin', '-v', 'error', '-xerror', ...args], {
    input, timeout: 30_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, 'FFmpeg sample generation or decoding failed')
  return result.stdout
}

async function request(path, { method = 'GET', headers, body, signal } = {}) {
  const timeout = AbortSignal.timeout(15_000)
  return fetch('http://' + address + path, {
    method, redirect: 'error', body,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { ...headers, Authorization: 'Bearer ' + token },
  })
}

async function expectStatus(response, allowed) {
  if (!allowed.includes(response.status)) {
    await response.body?.cancel()
    assert.fail('Unexpected HTTP ' + response.status + ', expected ' + allowed.join('/'))
  }
}

async function json(path, status = 200, options) {
  const response = await request(path, options)
  await expectStatus(response, [status])
  assert.match(response.headers.get('content-type') ?? '', /^application\/json\b/i)
  return response.json()
}

async function checkSync() {
  const source = media(['-f', 'lavfi', '-i', 'testsrc=size=640x480', '-frames:v', '1',
    '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'])
  const start = performance.now()
  const response = await request('/v1/services/image.thumbnail.v1/invoke', {
    method: 'POST', headers: { 'Content-Type': 'image/png' }, body: source,
  })
  if (mode === 'offline') {
    await expectStatus(response, [502, 503])
    await response.body?.cancel()
    report('sync-unavailable', { status: response.status })
    return
  }
  await expectStatus(response, [200])
  assert.match(response.headers.get('content-type') ?? '', /^image\/png\b/i)
  const png = Buffer.from(await response.arrayBuffer())
  const ms = elapsed(start)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), 160)
  assert.equal(png.readUInt32BE(20), 120)
  media(['-i', 'pipe:0', '-map', '0:v:0', '-f', 'null', '-'], png)
  report('sync', { input: '640x480', output: '160x120', bytes: png.length, sha256: digest(png), ms })
}

async function checkStream(cancelAfterTwo = false) {
  const controller = new AbortController()
  const start = performance.now()
  const response = await request('/v1/services/sample.frames.v1/stream', {
    method: 'POST', signal: controller.signal,
  })
  await expectStatus(response, [200])
  assert.match(response.headers.get('content-type') ?? '', /^application\/(?:x-)?ndjson\b/i)
  const reader = response.body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader()
  const seq = []
  let pending = '', firstDataMs, endMs
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      pending += value
      while (pending.includes('\n')) {
        const cut = pending.indexOf('\n')
        const event = JSON.parse(pending.slice(0, cut))
        pending = pending.slice(cut + 1)
        assert.equal(event.seq, seq.length)
        assert.equal(endMs, undefined, 'Frame after end')
        if (!seq.length) assert.equal(event.type, 'start')
        else if (event.type === 'data') firstDataMs ??= elapsed(start)
        else {
          assert.equal(event.type, 'end')
          endMs = elapsed(start)
        }
        seq.push(event.seq)
        if (cancelAfterTwo && seq.length === 2) {
          assert.equal(event.type, 'data')
          controller.abort()
          return { seq, cancelMs: elapsed(start) }
        }
      }
    }
    assert.equal(pending, '', 'Truncated NDJSON frame')
    assert.ok(seq.length >= 8 && endMs - firstDataMs >= 150, 'Missing frames or buffered stream')
    report('stream', { seq, firstDataMs, endMs })
    return { firstDataMs, endMs }
  } finally {
    controller.abort()
    reader.releaseLock()
  }
}

async function checkCancellation(full) {
  const two = await checkStream(true)
  const start = performance.now()
  for (;;) {
    const state = await json('/v1/probe')
    if (state.activeStreams === 0) {
      const idleMs = elapsed(start)
      // A stream that merely ran to its natural end does not prove cancellation.
      assert.ok(idleMs < (full.endMs - full.firstDataMs) / 2, 'No early release after client abort')
      report('cancel', { ...two, idleMs, activeStreams: 0 })
      return
    }
    assert.ok(elapsed(start) < 3_000, 'Node did not release stream')
    await delay(30)
  }
}

async function checkAsync() {
  const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }
  const body = JSON.stringify({ serviceId: 'video.transcode.v1', profile: 'h264-cpu' })
  const submit = () => json('/v1/jobs', 202, { method: 'POST', headers, body })
  const start = performance.now()
  const job = await submit()
  assert.match(job.jobId, /^[a-zA-Z0-9_-]{1,128}$/)
  assert.equal((await submit()).jobId, job.jobId)
  report('accepted', { jobId: job.jobId, state: job.state, deduplicated: true })
  const states = []
  for (;;) {
    const current = await json('/v1/jobs/' + job.jobId)
    assert.equal(current.jobId, job.jobId)
    if (states.at(-1) !== current.state) states.push(current.state)
    if (current.state === 'succeeded') {
      const { attempt, result } = current
      assert.ok(Number.isSafeInteger(attempt) && attempt > 0)
      const output = join(work, job.jobId + '-' + attempt + '.mp4')
      const file = await lstat(output)
      assert.ok(file.isFile() && file.size > 0)
      assert.equal(file.size, result.bytes)
      const hash = createHash('sha256')
      for await (const part of createReadStream(output)) hash.update(part)
      const sha256 = hash.digest('hex')
      assert.equal(sha256, result.sha256)
      media(['-i', output, '-map', '0:v:0', '-f', 'null', '-'])
      report('async', { jobId: job.jobId, states, attempt, bytes: file.size, sha256,
        decoded: true, ms: elapsed(start) })
      return
    }
    assert.ok(['queued', 'running'].includes(current.state), 'Unexpected job state ' + current.state)
    assert.ok(elapsed(start) < 90_000, 'Transcode timed out')
    await delay(150)
  }
}

report('start', { mode, node: process.version, address })
if (mode === 'offline') {
  const response = await request('/v1/probe')
  await expectStatus(response, [502, 503])
  await response.body?.cancel()
  report('probe-unavailable', { status: response.status })
} else if (mode === 'all') {
  const state = await json('/v1/probe')
  assert.ok(typeof state.nodeId === 'string' && state.nodeId.length > 0)
  assert.equal(state.activeStreams, 0)
  report('probe', { nodeId: state.nodeId, activeStreams: state.activeStreams })
}
await checkSync()
if (mode === 'all') {
  const full = await checkStream()
  await checkCancellation(full)
  await checkAsync()
}
report('passed', { mode })
