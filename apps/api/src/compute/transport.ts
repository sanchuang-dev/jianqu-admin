import { computeAttempt, computeFrame, computeProbe, computeSample, computeKey, computeSubmission } from '@starter/contracts'
import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { stream } from 'hono/streaming'
import type { Ledger } from './ledger.js'

export type Call = (route: string, method: 'GET' | 'POST', options?: { media?: string, body?: string | ArrayBuffer, signal?: AbortSignal }) => Promise<Response>

export function mappedNode(port: number, token: string) {
  const base = 'http://127.0.0.1:' + port + '/internal/v1/'
  const call: Call = (route, method, options) => {
    const timeout = AbortSignal.timeout(5000)
    return fetch(base + route, {
      method, redirect: 'error', ...(method === 'POST' && { body: options?.body }),
      signal: options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
      headers: { Authorization: 'Bearer ' + token, ...(options?.media && { 'Content-Type': options.media }) },
    })
  }
  return nodeChannel(call, undefined, false)
}

export function nodeChannel(call: Call, owner: () => string | undefined = () => 'windows-v2', managed = true) {
  const attempt = async (jobId: string, version: number, action: 'submit' | 'get' | 'cancel' | 'renew', leaseMs?: number) => {
    if (!managed && action === 'renew') action = 'get'
    const path = 'jobs/' + jobId + '/' + version
    const res = action === 'submit'
      ? await call('jobs', 'POST', { media: 'application/json', body: JSON.stringify({ jobId, attempt: version, leaseMs: managed ? leaseMs : undefined }) })
      : action === 'renew'
        ? await call(path + '/renew', 'POST', { media: 'application/json', body: JSON.stringify({ leaseMs }) })
        : await call(path + (action === 'cancel' ? '/cancel' : ''), action === 'get' ? 'GET' : 'POST')
    if (res.status !== (action === 'submit' ? 202 : 200)) {
      await res.body?.cancel()
      throw new Error('Node did not accept attempt')
    }
    return computeAttempt.parse(await res.json())
  }
  return { call, attempt, owner }
}
export type WorkerChannel = ReturnType<typeof nodeChannel>
export type Assignment = {
  owner: string
  worker: WorkerChannel
  release(): void
  uncertain(): void
}
export type NodeChannel = WorkerChannel & {
  reserve?: () => Assignment | undefined
  locate?: (owner: string) => WorkerChannel | undefined
  workers?: () => WorkerChannel[]
}

async function* frames(body: ReadableStream<Uint8Array>) {
  let pending = '', seq = 0, done = false
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for await (const piece of body) {
    pending += decoder.decode(piece, { stream: true })
    if (pending.length > 65536) throw new Error('Oversized sample frame')
    let cut
    while ((cut = pending.indexOf('\n')) >= 0) {
      const event = computeFrame.parse(JSON.parse(pending.slice(0, cut)))
      pending = pending.slice(cut + 1)
      if (done || event.seq !== seq || event.type !== (seq === 0 ? 'start' : seq === 9 ? 'end' : 'data')) {
        throw new Error('Invalid stream sequence')
      }
      seq++
      done = event.type === 'end'
      yield event
    }
  }
  if (decoder.decode() || !done || pending) throw new Error('Incomplete upstream stream')
}

export function privateCompute(node: NodeChannel, ledger: Ledger, token: string, ready: () => boolean) {
  const app = new Hono()
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: c => c.body(null, 413) })
  const expected = Buffer.from('Bearer ' + token)
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const actual = Buffer.from(c.req.header('authorization') ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return c.body(null, 401)
    if (c.req.header('content-encoding') || new URL(c.req.url).search) return c.body(null, 400)
    await next()
  })
  app.onError((_e, c) => c.body(null, 502))
  app.get(computeSample.probe, async c => {
    const res = await node.call('probe', 'GET')
    if (!res.ok) { await res.body?.cancel(); return c.body(null, 503) }
    return c.json(computeProbe.parse(await res.json()))
  })
  app.post(computeSample.thumbnail, limit(computeSample.maxImageBytes), async c => {
    if (c.req.header('content-type') !== 'image/png') return c.body(null, 415)
    const res = await node.call('invoke', 'POST', { media: 'image/png', body: await c.req.arrayBuffer(), signal: c.req.raw.signal })
    if (!res.ok || res.headers.get('content-type') !== 'image/png') {
      await res.body?.cancel()
      return c.body(null, res.status === 429 ? 429 : res.status === 400 ? 400 : 502)
    }
    const png = Buffer.from(await res.arrayBuffer())
    if (png.length < 24 || png.length > 128 * 1024 || png.readUInt32BE(16) !== 160 || png.readUInt32BE(20) !== 120) return c.body(null, 502)
    return c.body(png, 200, { 'Content-Type': 'image/png' })
  })
  app.post(computeSample.frames, limit(1), async c => {
    if ((await c.req.arrayBuffer()).byteLength) return c.body(null, 400)
    const cancel = new AbortController()
    const upstream = await node.call('stream', 'POST', { signal: AbortSignal.any([c.req.raw.signal, cancel.signal]) })
    const body = upstream.body
    if (!upstream.ok || !body || !upstream.headers.get('content-type')?.startsWith('application/x-ndjson')) {
      await body?.cancel()
      return c.body(null, upstream.status === 429 ? 429 : 502)
    }
    c.header('Content-Type', 'application/x-ndjson')
    c.header('X-Accel-Buffering', 'no')
    return stream(c, async output => {
      output.onAbort(() => cancel.abort())
      try {
        for await (const event of frames(body)) await output.writeln(JSON.stringify(event))
      } catch {
        if (!cancel.signal.aborted && !c.req.raw.signal.aborted) output.abort()
      } finally { cancel.abort() }
    })
  })
  app.get('/v1/queue', c => ready() ? c.body(null, 200) : c.body(null, 503))
  app.post(computeSample.jobs, limit(1024), async c => {
    const key = computeKey.safeParse(c.req.header('idempotency-key'))
    const input = computeSubmission.safeParse(await c.req.json().catch(() => null))
    if (!key.success || !input.success || c.req.header('content-type')?.split(';')[0] !== 'application/json') return c.body(null, 400)
    if (!ready()) return c.body(null, 503)
    const hash = createHash('sha256').update(JSON.stringify(input.data)).digest('hex')
    try {
      const job = await ledger.submit(key.data, hash)
      c.header('Location', '/v1/jobs/' + job.jobId)
      return c.json(job, 202)
    } catch (err) {
      if (err instanceof Error && err.message === 'conflict') return c.body(null, 409)
      return c.body(null, 503)
    }
  })
  app.get('/v1/jobs/:id', async c => {
    const key = computeKey.safeParse(c.req.param('id'))
    if (!key.success) return c.body(null, 400)
    const job = await ledger.get(key.data)
    return job ? c.json(job) : c.body(null, 404)
  })
  app.post('/v1/jobs/:id/cancel', async c => {
    const key = computeKey.safeParse(c.req.param('id'))
    if (!key.success) return c.body(null, 400)
    const job = await ledger.cancel(key.data)
    if (!job) return c.body(null, 404)
    if (job.state === 'cancelled' && job.attempt) {
      try {
        const execution = await ledger.execution(job.jobId)
        const worker = node.locate ? node.locate(execution?.owner ?? '') : node
        if (!worker) return c.json({ ...job, stopConfirmed: false }, 202)
        const actual = await worker.attempt(job.jobId, job.attempt, 'cancel')
        if (actual.state === 'running') return c.json({ ...job, stopConfirmed: false }, 202)
        return c.json({ ...job, stopConfirmed: true })
      } catch { return c.json({ ...job, stopConfirmed: false }, 202) }
    }
    return c.json(job)
  })
  return app
}
