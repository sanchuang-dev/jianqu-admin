// Two-node TEST load against the private BCM listener. Network faults run separately.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

function sample(ffmpeg) {
  assert.ok(isAbsolute(ffmpeg))
  const result = spawnSync(ffmpeg, [
    '-nostdin', '-v', 'error', '-xerror', '-f', 'lavfi', '-i', 'testsrc=size=640x480',
    '-frames:v', '1', '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
  ], { timeout: 15000, windowsHide: true, maxBuffer: 2 * 1024 * 1024, env: {} })
  assert.equal(result.status, 0, 'Failed to prepare the fixed PNG sample')
  return result.stdout
}

function timing(samples) {
  assert.ok(samples.length)
  const sorted = samples.toSorted((a, b) => a - b)
  const rank = p => Math.round(sorted[Math.ceil(p * sorted.length) - 1] * 10) / 10
  return { count: sorted.length, p50Ms: rank(0.5), p95Ms: rank(0.95) }
}

function audit(events, ids) {
  const active = new Map(ids.map(id => [id, new Set()]))
  const nodes = Object.fromEntries(ids.map(id => [id, { sync: 0, stream: 0, async: 0, peak: 0 }]))
  let peak = 0
  for (const { id, mode, event } of events) {
    const held = active.get(id)
    assert.ok(held && ['sync', 'stream', 'async'].includes(mode), 'Unrecognized worker or mode')
    if (event === 'reserve') {
      assert.ok(!held.has(mode), 'Overlapping reservations for a singleton executor')
      held.add(mode)
      assert.ok(held.size <= 2, 'Worker capacity exceeded')
      nodes[id][mode]++
      nodes[id].peak = Math.max(nodes[id].peak, held.size)
      peak = Math.max(peak, [...active.values()].reduce((total, set) => total + set.size, 0))
    } else {
      assert.equal(event, 'release', 'Unconfirmed execution during the healthy mixed run')
      assert.ok(held.delete(mode), 'Unmatched release')
    }
  }
  for (const id of ids) {
    assert.ok(nodes[id].peak > 0, 'Both workers must handle real traffic')
    assert.equal(active.get(id).size, 0, 'Unreleased worker capacity')
  }
  return { peak, nodes }
}

export async function frames(response, started) {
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

export async function mixed({ address, token, ffmpeg, snapshot, overview }) {
  assert.ok(/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(address) && Number(address.split(':')[1]) <= 65535)
  assert.ok(token?.length >= 32 && /^[!-~]+$/.test(token))
  const source = sample(ffmpeg)
  const initial = await overview()
  const ids = initial.nodes.filter(node => node.ready).map(node => node.id)
  assert.equal(new Set(ids).size, 2, 'Expected two ready TEST workers')
  const offset = snapshot().length
  const samples = { sync: [], stream: [], firstFrame: [], async: [], admin: [] }
  const retries = { sync: 0, stream: 0, async: 0, poll: 0 }
  const rejected = { 429: 0, 503: 0 }
  const jobs = new Set()
  const begin = performance.now()
  const stop = new AbortController()
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(30000)])
  let finished = false
  let maxQueued = 0

  async function request(mode, path, status, options) {
    // Retry only explicit admission refusals. Retain the original idempotency key.
    for (;;) {
      signal.throwIfAborted()
      const started = performance.now()
      const response = await fetch('http://' + address + path, {
        ...options, signal, redirect: 'error',
        headers: { ...options.headers, Authorization: 'Bearer ' + token },
      })
      if (response.status === status) return { response, started }
      await response.body?.cancel()
      assert.ok(response.status === 429 || response.status === 503, mode + ' HTTP ' + response.status)
      retries[mode]++
      rejected[response.status]++
      await delay(150, undefined, { signal })
    }
  }

  async function realtime(mode, count) {
    for (let i = 0; i < count; i++) {
      const sync = mode === 'sync'
      const path = sync ? '/v1/services/image.thumbnail.v1/invoke' : '/v1/services/sample.frames.v1/stream'
      const { response, started } = await request(mode, path, 200, {
        method: 'POST', ...(sync && { headers: { 'Content-Type': 'image/png' }, body: source }),
      })
      if (sync) {
        assert.match(response.headers.get('content-type') ?? '', /^image\/png\b/i)
        const image = Buffer.from(await response.arrayBuffer())
        assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
        assert.equal(image.readUInt32BE(16), 160)
        assert.equal(image.readUInt32BE(20), 120)
      } else samples.firstFrame.push(await frames(response, started))
      samples[mode].push(performance.now() - started)
      await delay(sync ? 350 : 100, undefined, { signal })
    }
  }

  async function transcode() {
    const { response, started } = await request('async', '/v1/jobs', 202, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ serviceId: 'video.transcode.v1', profile: 'h264-cpu' }),
    })
    const { jobId } = await response.json()
    assert.match(jobId, /^[a-f0-9-]{36}$/)
    assert.ok(!jobs.has(jobId))
    jobs.add(jobId)
    for (;;) {
      const poll = await request('poll', '/v1/jobs/' + jobId, 200, { method: 'GET' })
      const job = await poll.response.json()
      assert.equal(job.jobId, jobId)
      if (job.state === 'succeeded') {
        assert.equal(job.attempt, 1, 'A healthy run must not retry a transcode')
        assert.ok(Number.isSafeInteger(job.result.bytes) && job.result.bytes > 0)
        assert.match(job.result.sha256, /^[a-f0-9]{64}$/)
        samples.async.push(performance.now() - started)
        return
      }
      assert.ok(job.state === 'queued' || job.state === 'running', 'Unexpected job state ' + job.state)
      await delay(150, undefined, { signal })
    }
  }

  async function monitor() {
    do {
      signal.throwIfAborted()
      const start = performance.now()
      const state = await overview()
      assert.ok(state.enabled && ids.every(id => state.nodes.some(node => node.id === id && node.ready)))
      samples.admin.push(performance.now() - start)
      maxQueued = Math.max(maxQueued, state.jobs.filter(job => jobs.has(job.jobId) && job.state === 'queued').length)
      await delay(200, undefined, { signal })
    } while (!finished)
  }

  try {
    const work = [
      ...Array.from({ length: 3 }, () => realtime('stream', 3)),
      ...Array.from({ length: 4 }, transcode),
      ...Array.from({ length: 3 }, () => realtime('sync', 10)),
    ]
    await Promise.all([Promise.all(work).finally(() => { finished = true }), monitor()])
    const final = await overview()
    for (const id of jobs) assert.ok(final.jobs.some(job => job.jobId === id && job.state === 'succeeded'))
    const result = {
      check: 'mixed', elapsedMs: Math.round(performance.now() - begin),
      ...Object.fromEntries(Object.entries(samples).map(([mode, data]) => [mode, timing(data)])),
      retries, rejected, maxQueued, ...audit(snapshot().slice(offset), ids),
    }
    console.log(JSON.stringify(result))
    return result
  } finally { stop.abort() }
}
