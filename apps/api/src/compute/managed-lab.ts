// Import-only factory for the isolated Windows acceptance run. No production listener.
import { serve } from '@hono/node-server'
import { createServer } from 'node:https'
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
import { NodePool } from './pool.js'
import { startQueue } from './queue.js'
import { privateCompute } from './transport.js'

interface Options {
  tls: { cert: string, key: string }
  token: string
  natsToken: string
}
type Ports = Record<'control' | 'plugin' | 'rpc' | 'nats' | 'frps' | 'remote' | 'admin' | 'api', number>

export async function managedLab(dir: string, ports: Ports, options: Options) {
  if (process.env.NODE_ENV !== 'test') throw Error('TEST only')
  const hostname = '127.0.0.1'
  const origin = 'http://' + hostname + ':' + ports.admin
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_PATH: join(dir, 'isolated.db'), TRUSTED_ORIGINS: origin })
  const client = await openDatabase(config)
  const run = gateFor(client)
  const db = databaseFor(client)
  const password = 'trial-' + randomUUID()
  const token = randomBytes(32).toString('hex')
  const pool = new NodePool([ports.remote], ports.frps, options.token, options.tls)
  const ledger = ledgerFor(client, run, Date.now, id => pool.owner() === id)
  const servers: ReturnType<typeof serve>[] = []
  let queue: ReturnType<typeof startQueue> | undefined
  async function close() {
    for (const server of servers) {
      server.close()
      if ('closeAllConnections' in server) server.closeAllConnections()
    }
    const lease = pool.current()
    if (lease) pool.drop(lease.id)
    await queue?.stop()
    client.close()
  }
  try {
    await bootstrapAdmin(db, { username: 'smoke-admin', password })
    await db.insert(users).values({ id: randomUUID(), username: 'smoke-operator',
      role: 'operator', passwordHash: await hashPassword(password) })
    const admin = createApp(client, config, fetch, pool)
    const control = controlRoutes(db, run, pool)
    const plugin = pluginRoutes(pool)
    queue = startQueue(ports.nats, options.natsToken, ledger, pool.node)
    const rpc = privateCompute(pool.node, ledger, token, () => !!queue?.ready() && !!pool.owner())
    servers.push(serve({ hostname, port: ports.control, fetch: control.fetch, createServer, serverOptions: options.tls }),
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
    return { close, token, password, origin, inspect }
  } catch (error) {
    await close()
    throw error
  }
}
