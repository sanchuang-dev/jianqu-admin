import { createHash, createHmac, randomBytes } from 'node:crypto'
import { request } from 'node:https'
import { Readable } from 'node:stream'
import { checkServerIdentity } from 'node:tls'
import { computeProbe } from '@starter/contracts'
import type { computeNodes } from '../db/compute-schema.js'
import { nodeChannel, type NodeChannel } from './transport.js'

export type Registered = typeof computeNodes.$inferSelect
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
type TLS = { cert: string, key: string }
type Lease = {
  id: string, generation: number, port: number, proxyName: string, permitHash: string,
  expires: number, seen: number, phase: 'issued' | 'login' | 'mapped', successes: number,
  controller: AbortController, call: NodeChannel['call'], probing: boolean,
}

// A new TLS session per sample request. Verify the approved leaf before sending the bearer.
function channel(row: Registered, tls: TLS, token: string, stop: AbortSignal): NodeChannel['call'] {
  return (route, method, options) => new Promise<Response>((resolve, reject) => {
    const body = typeof options?.body === 'string' ? Buffer.from(options.body)
      : options?.body ? Buffer.from(options.body) : undefined
    const signals = [stop, AbortSignal.timeout(5000)]
    if (options?.signal) signals.push(options.signal)
    const req = request({
      ...tls, ca: row.certificate!, host: '127.0.0.1', port: row.port, agent: false,
      signal: AbortSignal.any(signals), method, path: '/internal/v1/' + route,
      checkServerIdentity: (host, peer) => peer.fingerprint256 === row.fingerprint
        ? checkServerIdentity(host, peer) : new Error('Unregistered node certificate'),
      headers: { Authorization: 'Bearer ' + token, ...(options?.media && { 'Content-Type': options.media }),
        ...(body && { 'Content-Length': body.length }) },
    }, res => {
      const status = res.statusCode ?? 502
      const type = res.headers['content-type']
      const stream = Readable.toWeb(res) as ReadableStream<Uint8Array>
      if ([204, 205, 304].includes(status)) {
        res.resume()
        resolve(new Response(null, { status }))
      } else resolve(new Response(stream, { status, headers: type ? { 'Content-Type': type } : {} }))
    })
    req.once('error', reject)
    req.end(body)
  })
}

// One isolated TEST worker. A grant is useful only in this process and only
// after the frps Login -> NewProxy sequence plus two successful end-to-end probes.
export class NodePool {
  private readonly secret = randomBytes(32)
  private readonly leases = new Map<string, Lease>()
  constructor(readonly ports: readonly number[], private serverPort: number, private token: string, private tls: TLS) {}

  credential(row: Registered) {
    return createHmac('sha256', this.secret).update('TEST:' + row.id + ':' + row.fingerprint).digest('hex')
  }

  drop(id: string) {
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

  heartbeat(row: Registered) {
    const lease = this.leases.get(row.id)
    if (!lease) return
    if (row.generation !== lease.generation || row.state !== 'active') return this.drop(row.id)
    if (Date.now() - lease.seen >= 6000) lease.successes = 0
    lease.seen = Date.now()
    if (lease.phase !== 'mapped' || lease.probing) return
    lease.probing = true
    setImmediate(() => { void this.probe(lease) })
  }

  private async probe(lease: Lease) {
    try {
      const response = await lease.call('probe', 'GET')
      if (!response.ok) { await response.body?.cancel(); throw new Error('Probe rejected') }
      computeProbe.parse(await response.json())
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

  current() {
    return [...this.leases.values()].find(l => this.ready(l.id))
  }

  owner() {
    const lease = this.current()
    return lease && lease.id + '/' + lease.generation
  }

  readonly node = nodeChannel(async (route, method, options) => {
    const lease = this.current()
    if (!lease) throw new Error('No ready node')
    try { return await lease.call(route, method, options) }
    catch (error) {
      if (!options?.signal?.aborted) lease.successes = 0
      throw error
    }
  }, () => this.owner())
}
