import { createAdaptorServer } from '@hono/node-server'
import type { Client } from '@libsql/client'
import { Hono } from 'hono'
import { createPrivateKey, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, rmSync } from 'node:fs'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { gateFor } from '../app.js'
import { databaseFor } from '../db/client.js'
import { bootstrapRoutes, expireReservations } from './bootstrap.js'
import { controlRoutes, pluginRoutes } from './control.js'
import { ledgerFor } from './ledger.js'
import { NodePool } from './pool.js'
import { startQueue } from './queue.js'
import { privateCompute } from './transport.js'

const operatorSocket = '/run/bcm-compute/operator.sock'
const ports = Array.from({ length: 16 }, (_, i) => 18140 + i)

// Caddy overwrites the source address. This limits WSS traffic before frps;
// login and mapping still require one-use grants and two authenticated probes.
export function residentEdge(routes: Hono, ca: string, now = Date.now) {
  const app = new Hono()
  const grants = new Map<string, number>()
  app.get('/allow-frp', c => {
    const peer = c.req.header('x-trial-peer') ?? ''
    return c.body(null, (grants.get(peer) ?? 0) > now() ? 204 : 404)
  })
  app.get('/compute-node/v1/ca', c => c.text(ca, 200, { 'Cache-Control': 'no-store' }))
  app.use('/compute-node/v1/grant', async (c, next) => {
    const peer = c.req.header('x-trial-peer') ?? ''
    if (!isIP(peer)) return c.body(null, 403)
    await next()
    if (c.res.status === 200) {
      for (const [key, until] of grants) if (until <= now()) grants.delete(key)
      if (grants.size < ports.length || grants.has(peer)) grants.set(peer, now() + 15_000)
    }
  })
  return app.route('/', routes)
}

export async function startResident(client: Client, home: '/srv/bcm/compute/client',
  check?: (node: { call: NodePool['node']['call'], ready(): boolean }, signal: AbortSignal) => Promise<object>) {
  const read = (name: string) => readFileSync(join(home, name), 'utf8')
  const secret = (name: string) => {
    const token = read(name).trim()
    if (!/^[0-9a-f]{64}$/.test(token)) throw Error('Invalid compute credential')
    return token
  }
  const ca = read('ca.pem')
  const key = read('client.key')
  const signer = new X509Certificate(ca)
  function credentials() {
    const cert = read('client.pem')
    const leaf = new X509Certificate(cert)
    const until = Date.parse(leaf.validTo)
    if (!signer.ca || !leaf.verify(signer.publicKey) || !leaf.checkPrivateKey(createPrivateKey(key)) ||
        !leaf.keyUsage?.includes('1.3.6.1.5.5.7.3.2') || Date.parse(leaf.validFrom) > Date.now() || until <= Date.now()) {
      throw Error('Invalid compute client identity')
    }
    return { cert, until }
  }
  const current = credentials()
  const tls = { key, cert: current.cert }
  const db = databaseFor(client)
  const run = gateFor(client)
  const pool = new NodePool(ports, 443, secret('frp'), tls, Buffer.from(secret('identity'), 'hex'), undefined, true)
  const ledger = ledgerFor(client, run, Date.now, id => pool.authorized(id))
  const servers: ReturnType<typeof createAdaptorServer>[] = []
  let maintenance: ReturnType<typeof setInterval> | undefined
  let queue: ReturnType<typeof startQueue> | undefined
  async function listen(fetch: Hono['fetch'], address: number | string) {
    const server = createAdaptorServer({ fetch })
    servers.push(server)
    if (typeof address === 'number') server.listen(address, '127.0.0.1')
    else server.listen(address)
    if (!server.listening) await once(server, 'listening')
  }
  async function stop() {
    clearInterval(maintenance)
    for (const server of servers) {
      server.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
    }
    pool.close()
    await queue?.stop()
  }
  try {
    await run(true, () => expireReservations(db))
    const rpc = privateCompute(pool.node, ledger, secret('rpc'), () => !!queue?.ready() && !!pool.owner())
    await listen(pluginRoutes(pool).fetch, 18132)
    await listen(rpc.fetch, 18134)
    await listen(residentEdge(controlRoutes(db, run, pool), ca).fetch, 18130)
    rmSync(operatorSocket, { force: true })
    const inference = { call: pool.node.call, ready: () => pool.inferenceReady() }
    const operator = bootstrapRoutes(db, run, ports)
    if (check) operator.post('/inference', async c => c.json(await check(inference, c.req.raw.signal)))
    await listen(operator.fetch, operatorSocket)
    queue = startQueue(18133, secret('nats'), ledger, pool.node, { reclaim: true, namespace: 'resident' })
    maintenance = setInterval(() => {
      void run(true, () => expireReservations(db)).catch(() => console.warn('compute.expiry_failed'))
      try {
        Object.assign(current, credentials())
        tls.cert = current.cert
      } catch { console.warn('compute.certificate_reload_failed') }
    }, 60_000)
    maintenance.unref()
    console.info('compute.started')
    return {
      inference,
      miniInference: (nodeId: string) => pool.miniInference(nodeId),
      admin: { ports, ready: (id: string) => pool.ready(id), drop: (id: string) => pool.drop(id),
        diagnostics: () => ({ queueReady: !!queue?.ready(), certificateUntil: current.until }) },
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}
