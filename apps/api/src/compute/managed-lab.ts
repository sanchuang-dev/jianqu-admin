// Import-only factory for isolated TEST acceptance. The LAN variant keeps
// admin, RPC, database, plugin callbacks and the queue on loopback.
import { serve } from '@hono/node-server'
import { createServer } from 'node:https'
import { networkInterfaces } from 'node:os'
import { isIPv4 } from 'node:net'
import type { Socket } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { createApp, gateFor } from '../app.js'
import { loadConfig } from '../config.js'
import { databaseFor, openDatabase } from '../db/client.js'
import { users } from '../db/schema.js'
import { bootstrapAdmin } from '../auth/bootstrap.js'
import { hashPassword } from '../auth/security.js'
import { ledgerFor } from './ledger.js'
import { pluginRoutes, controlRoutes } from './control.js'
import { NodePool, type CapacityEvent } from './pool.js'
import { startQueue } from './queue.js'
import { privateCompute } from './transport.js'
import type { ProtoTrial } from './proto-trial.js'

interface Options {
  trial?: ProtoTrial
  tls: { cert: string, key: string }
  token: string
  natsToken: string
  lan?: { host: string, peer: string, secondPort?: number, sessionKey: Buffer, password: string, resume: boolean }
}
type Ports = Record<'control' | 'plugin' | 'rpc' | 'nats' | 'frps' | 'remote' | 'admin' | 'api', number>

function privateIPv4(ip: string) {
  return isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip)
}

export async function managedLab(dir: string, ports: Ports, options: Options) {
  if (process.env.NODE_ENV !== 'test') throw Error('TEST only')
  const { lan, trial } = options
  if (trial && lan) throw Error('TEST transports are mutually exclusive')
  if (lan && (!privateIPv4(lan.host) || !privateIPv4(lan.peer) || lan.peer === lan.host ||
    !Object.values(networkInterfaces()).flat().some(i => i?.address === lan.host) ||
    lan.secondPort === ports.remote || lan.sessionKey.length !== 32)) throw Error('Invalid private TEST pair')
  const hostname = '127.0.0.1'
  const origin = 'http://' + hostname + ':' + ports.admin
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'isolated.db'), TRUSTED_ORIGINS: origin })
  const client = await openDatabase(config)
  const run = gateFor(client)
  const db = databaseFor(client)
  const password = lan?.password ?? 'trial-' + randomUUID()
  const token = randomBytes(32).toString('hex')
  const events: CapacityEvent[] = []
  const pool = new NodePool(lan?.secondPort !== undefined ? [ports.remote, lan.secondPort] : [ports.remote], trial ? 443 : ports.frps,
    options.token, options.tls, lan?.sessionKey, lan ? event => events.push(event) : undefined)
  const ledger = ledgerFor(client, run, Date.now, id => pool.authorized(id))
  const servers: ReturnType<typeof serve>[] = []
  let queue: ReturnType<typeof startQueue> | undefined
  async function close() {
    for (const server of servers) {
      server.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
    }
    pool.close()
    await queue?.stop()
    client.close()
  }
  try {
    if (!lan?.resume) {
      await bootstrapAdmin(db, { username: 'smoke-admin', password })
      await db.insert(users).values({ id: randomUUID(), username: 'smoke-operator',
        role: 'operator', passwordHash: await hashPassword(password) })
    }
    const admin = createApp(client, config, fetch, pool)
    const control = controlRoutes(db, run, pool)
    const plugin = pluginRoutes(pool, lan ? [lan.host, lan.peer] : undefined)
    queue = startQueue(ports.nats, options.natsToken, ledger, pool.node)
    const rpc = privateCompute(pool.node, ledger, token, () => !!queue?.ready() && !!pool.owner())
    const controlServer = trial
      ? serve({ hostname, port: ports.control, fetch: trial.routes(control).fetch })
      : serve({ hostname: lan?.host ?? hostname, port: ports.control, fetch: control.fetch,
        createServer, serverOptions: options.tls })
    if (lan) controlServer.prependListener('connection', (s: Socket) => {
      if (s.remoteAddress !== lan.host && s.remoteAddress !== lan.peer) s.destroy()
    })
    servers.push(controlServer,
      serve({ hostname, port: ports.plugin, fetch: plugin.fetch }),
      serve({ hostname, port: ports.api, fetch: admin.fetch }),
      serve({ hostname, port: ports.rpc, fetch: rpc.fetch }))
    await Promise.all(servers.map(server => server.listening ? undefined : once(server, 'listening')))
    const inspect = () => run(false, async () => {
      const [row] = await db.query.computeNodes.findMany({ limit: 1 })
      if (!row) throw Error('Missing registration')
      return { id: row.id, credential: pool.credential(row), certificate: row.certificate, state: row.state,
        generation: row.generation, ready: pool.ready(row.id), revision: row.revision }
    })
    return { close, token, password, origin, inspect, drain: (id: string) => pool.drain(id), snapshot: () => events.slice(), execution: ledger.execution, worker: () => pool.node.locate?.(pool.owner() ?? '') }
  } catch (error) {
    await close()
    throw error
  }
}
