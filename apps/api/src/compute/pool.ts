import { createHash, createHmac, randomBytes, X509Certificate } from 'node:crypto'
import { request } from 'node:https'
import { Readable } from 'node:stream'
import { checkServerIdentity } from 'node:tls'
import { computeProbe, maxTranscriptionBytes } from '@starter/contracts'
import type { computeNodes } from '../db/compute-schema.js'
import { Capacity, type CapacityReport, type Mode } from './capacity.js'
import { nodeChannel, type NodeChannel, type Assignment, type Call } from './transport.js'

export type Registered = typeof computeNodes.$inferSelect
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
type TLS = { cert: string, key: string }
type Lease = {
  inference?: boolean
  transcription?: boolean
  bootId?: string
  id: string, generation: number, port: number, proxyName: string, permitHash: string,
  expires: number, seen: number, phase: 'issued' | 'login' | 'mapped', successes: number,
  controller: AbortController, call: NodeChannel['call'], probing: boolean,
}

// A new TLS session per sample request. Verify the approved leaf before sending the bearer.
function channel(row: Registered, tls: TLS, token: string, stop: AbortSignal): NodeChannel['call'] {
  return (route, method, options) => new Promise<Response>((resolve, reject) => {
    const body = typeof options?.body === 'string' ? Buffer.from(options.body)
      : options?.body ? Buffer.from(options.body) : undefined
    const transcription = route === 'inference/transcribe'
    const timeout = transcription ? 8000 : route.startsWith('inference/') ? 13_000 : 5000
    const signals = [stop, AbortSignal.timeout(timeout)]
    if (options?.signal) signals.push(options.signal)
    const req = request({
      ...tls, ca: row.certificate!, host: '127.0.0.1', port: row.port, agent: false,
      signal: AbortSignal.any(signals), method, path: '/internal/v1/' + route,
      checkServerIdentity: (host, peer) => peer.fingerprint256 === row.fingerprint
        ? checkServerIdentity(host, peer) : new Error('Unregistered node certificate'),
      headers: { Authorization: 'Bearer ' + token, ...(options?.media && { 'Content-Type': options.media }),
        ...(transcription && { 'X-Sample-Rate': '16000', Accept: 'application/json',
          'Accept-Encoding': 'identity', 'Cache-Control': 'no-store' }),
        ...(body && { 'Content-Length': body.length }) },
    }, res => {
      const status = res.statusCode ?? 502
      const headers = new Headers()
      for (const name of ['content-type', 'content-length', 'content-encoding', 'x-sample-rate',
        'x-compute-inference', 'x-compute-transcription']) {
        const value = res.headers[name]
        if (typeof value === 'string') headers.set(name, value)
      }
      const stream = Readable.toWeb(res) as ReadableStream<Uint8Array>
      if ([204, 205, 304].includes(status)) {
        res.resume()
        resolve(new Response(null, { status }))
      } else resolve(new Response(stream, { status, headers }))
    })
    req.once('error', reject)
    req.end(body)
  })
}

export type CapacityEvent = { id: string, mode: Mode, event: 'reserve' | 'release' | 'uncertain', at: number }

// A grant is useful only in this process and only
// after the frps Login -> NewProxy sequence plus two successful end-to-end probes.
export class NodePool {
  private readonly capacity = new Capacity()
  private readonly leases = new Map<string, Lease>()
  constructor(readonly ports: readonly number[], private serverPort: number, private token: string, private tls: TLS,
    private readonly secret: Buffer = randomBytes(32), private readonly trace?: (event: CapacityEvent) => void,
    readonly resident = false) {}

  credential(row: Registered) {
    // A same-key renewal changes the leaf pin, not the authenticated identity.
    const identity = this.resident
      ? new X509Certificate(row.certificate!).publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
      : row.fingerprint
    return createHmac('sha256', this.secret).update('TEST:' + row.id + ':' + identity).digest('hex')
  }

  drop(id: string) {
    this.capacity.drop(id)
    this.leases.get(id)?.controller.abort()
    this.leases.delete(id)
  }

  grant(row: Registered) {
    this.drop(row.id)
    const permit = randomBytes(32).toString('hex')
    const controller = new AbortController()
    const proxyName = 'test-' + row.id + '-' + row.generation
    const rpc = digest('rpc-v1:' + this.credential(row))
    this.leases.set(row.id, {
      id: row.id, generation: row.generation, port: row.port, proxyName, permitHash: digest(permit),
      expires: Date.now() + 15_000, seen: Date.now(), phase: 'issued', successes: 0,
      controller, call: channel(row, this.tls, rpc, controller.signal), probing: false,
    })
    return { serverPort: this.serverPort, remotePort: row.port, generation: row.generation,
      proxyName, permit, token: this.token }
  }

  authorize(permit: string, proxy?: { proxy_name: string, remote_port: number }) {
    const hash = digest(permit)
    const lease = [...this.leases.values()].find(item => item.permitHash === hash)
    if (!lease || Date.now() >= lease.expires || Date.now() - lease.seen >= 6000) return false
    if (!proxy) {
      if (lease.phase !== 'issued') return false
      lease.phase = 'login'
    } else {
      if (lease.phase !== 'login' || proxy.proxy_name !== lease.proxyName || proxy.remote_port !== lease.port) return false
      lease.phase = 'mapped'
    }
    return true
  }

  heartbeat(row: Registered, report: CapacityReport) {
    const lease = this.leases.get(row.id)
    if (!lease) return true
    if (row.generation !== lease.generation || row.state !== 'active' ||
      (lease.bootId && lease.bootId !== report.bootId)) {
      this.drop(row.id)
      return true
    }
    lease.bootId = report.bootId
    this.capacity.heartbeat(row.id, report)
    if (Date.now() - lease.seen >= 6000) lease.successes = 0
    lease.seen = Date.now()
    if (lease.phase !== 'mapped' || lease.probing) return false
    lease.probing = true
    setImmediate(() => { void this.probe(lease) })
    return false
  }

  private async probe(lease: Lease) {
    try {
      const response = await lease.call('probe', 'GET')
      if (!response.ok) { await response.body?.cancel(); throw new Error('Probe rejected') }
      if (computeProbe.parse(await response.json()).nodeId !== lease.id) throw new Error('Node mismatch')
      lease.inference = response.headers.get('x-compute-inference') === 'v1'
      lease.transcription = response.headers.get('x-compute-transcription') === 'v1'
      lease.successes = Math.min(2, lease.successes + 1)
    } catch (e) {
      console.warn('compute.probe_failed', (e as NodeJS.ErrnoException).code)
      lease.successes = 0
    }
    finally { lease.probing = false }
  }

  ready(id: string) {
    const lease = this.leases.get(id)
    return !!lease && lease.successes >= 2 && Date.now() - lease.seen < 6000
  }

  drain(id: string) {
    if (!this.ready(id)) throw Error('Node is not ready')
    const lease = this.leases.get(id)
    const barrier = this.capacity.drain(id)
    return {
      idle: () => this.leases.get(id) === lease && this.ready(id) && barrier.idle(),
      release: barrier.release,
    }
  }

  current() {
    return [...this.leases.values()].find(l => this.ready(l.id))
  }

  owner() {
    const lease = this.current()
    return lease && lease.id + '/' + lease.generation
  }

  private locate(owner: string) {
    const [id, generation] = owner.split('/')
    const lease = id ? this.leases.get(id) : undefined
    if (!lease || String(lease.generation) !== generation || !this.ready(lease.id)) return
    return this.worker(lease)
  }

  authorized(owner: string) {
    return !!this.locate(owner)
  }

  close() {
    for (const id of this.leases.keys()) this.drop(id)
  }

  private worker(lease: Lease) {
    const owner = lease.id + '/' + lease.generation
    const current = () => this.leases.get(lease.id) === lease && this.ready(lease.id)
    return nodeChannel(async (route, method, options) => {
      if (!current()) throw new Error('Node is no longer ready')
      try { return await lease.call(route, method, options) }
      catch (error) {
        if (!options?.signal?.aborted) lease.successes = 0
        throw error
      }
    }, () => current() ? owner : undefined)
  }

  inferenceReady() {
    return [...this.leases.values()].some(l => l.inference && this.ready(l.id))
  }

  // This capability is only handed to the dedicated TEST policy. Re-check the live
  // lease for every operation, without ever falling back to a different node.
  miniInference(nodeId: string) {
    const ready = () => {
      const lease = this.leases.get(nodeId)
      return this.resident && !!lease?.inference && !!lease.transcription && this.ready(nodeId) &&
        this.capacity.supports(nodeId, 'stream', 'sync')
    }
    const call: Call = async (route, method, options) => {
      options?.signal?.throwIfAborted()
      if (method !== 'POST') throw new Error('Expected inference POST')
      if (route === 'inference/transcribe') {
        const pcm = options?.body
        if (options?.media !== 'application/octet-stream' || !(pcm instanceof ArrayBuffer) ||
            !pcm.byteLength || pcm.byteLength % 2 || pcm.byteLength > maxTranscriptionBytes) {
          return new Response(null, { status: 400 })
        }
      } else if (route !== 'inference/chat' && route !== 'inference/speech') {
        throw new Error('Unsupported inference operation')
      }
      if (!ready()) return new Response(null, { status: 503 })
      const slot = this.assign(route === 'inference/chat' ? 'stream' : 'sync', id => id === nodeId)
      if (!slot) return new Response(null, { status: 429 })
      return this.send(slot, route, method, options)
    }
    return { ready, call }
  }

  private assign(mode: Mode, eligible?: (id: string) => boolean): Assignment | undefined {
    const hold = this.capacity.reserve(mode, id => this.ready(id) && (!eligible || eligible(id)))
    if (!hold) return
    const lease = this.leases.get(hold.id)!
    const worker = this.worker(lease)
    const event = (event: CapacityEvent['event']) =>
      this.trace?.({ id: hold.id, mode, event, at: performance.now() })
    event('reserve')
    let finished = false
    const end = (outcome: 'release' | 'uncertain') => {
      if (finished) return
      finished = true
      hold[outcome]()
      event(outcome)
    }
    return { owner: worker.owner()!, worker, release: () => end('release'), uncertain: () => end('uncertain') }
  }

  private readonly dispatch: NodeChannel['call'] = async (route, method, options) => {
    if (route === 'probe') {
      const lease = this.current()
      if (!lease) throw new Error('No ready node')
      return this.worker(lease).call(route, method, options)
    }
    const inference = route === 'inference/chat' || route === 'inference/speech'
    if (!inference && route !== 'invoke' && route !== 'stream') throw new Error('Job requires a bound worker')
    const slot = this.assign(route === 'invoke' || route === 'inference/speech' ? 'sync' : 'stream',
      id => !inference || !!this.leases.get(id)?.inference)
    if (!slot) return new Response(null, { status: this.current() ? 429 : 503 })
    return this.send(slot, route, method, options)
  }

  // A stream occupies its slot until EOF. On cancellation or a broken response
  // the next authenticated idle report is required before admitting a replacement.
  private async send(slot: Assignment, ...[route, method, options]: Parameters<Call>) {
    try {
      const res = await slot.worker.call(route, method, options)
      if (!res.body || !res.ok) {
        if (res.status === 400 || res.status === 429) slot.release()
        else slot.uncertain()
        return res
      }
      const reader = res.body.getReader()
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await reader.read()
            if (chunk.done) { slot.release(); controller.close() }
            else controller.enqueue(chunk.value)
          } catch (error) { slot.uncertain(); controller.error(error) }
        },
        async cancel() { slot.uncertain(); await reader.cancel() },
      })
      return new Response(body, { status: res.status, headers: res.headers })
    } catch (error) { slot.uncertain(); throw error }
  }

  readonly node: NodeChannel = {
    ...nodeChannel(this.dispatch, () => this.owner()),
    reserve: () => this.assign('async'),
    locate: owner => this.locate(owner),
    workers: () => [...this.leases.values()].filter(l => this.ready(l.id)).map(l => this.worker(l)),
  }
}
