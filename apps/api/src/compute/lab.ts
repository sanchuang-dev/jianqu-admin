// Explicit Windows integration harness only. Never mounted on the shared API.
import { serve } from '@hono/node-server'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { openLedger } from './ledger.js'
import { mappedNode, privateCompute } from './transport.js'
import { startQueue } from './queue.js'

const port = z.coerce.number().int().min(1).max(65535)
const secret = z.string().regex(/^[a-f0-9]{64}$/)
const config = z.object({
  COMPUTE_LISTEN: z.string().regex(/^127\.0\.0\.1:\d+$/).transform(v => port.parse(v.split(':')[1])),
  COMPUTE_NODE_PORT: port,
  COMPUTE_NATS_PORT: port,
  COMPUTE_NODE_TOKEN: secret,
  COMPUTE_NATS_TOKEN: secret,
  COMPUTE_API_TOKEN: secret,
  COMPUTE_DB: z.string().refine(isAbsolute),
}).safeParse(process.env)
if (!config.success || process.env.NODE_ENV === 'production') throw new Error('Invalid compute lab environment')
const env = config.data
if (new Set([env.COMPUTE_NODE_TOKEN, env.COMPUTE_NATS_TOKEN, env.COMPUTE_API_TOKEN]).size !== 3) throw new Error('Separate credentials required')
const dir = dirname(env.COMPUTE_DB)
if (dirname(dir) !== resolve(tmpdir()) || !/^bcm-cmp08-[a-zA-Z0-9]+$/.test(basename(dir)) || basename(env.COMPUTE_DB) !== 'isolated.db') {
  throw new Error('Requires the isolated Windows test directory')
}
const ledger = await openLedger(env.COMPUTE_DB)
const node = mappedNode(env.COMPUTE_NODE_PORT, env.COMPUTE_NODE_TOKEN)
const queue = startQueue(env.COMPUTE_NATS_PORT, env.COMPUTE_NATS_TOKEN, ledger, node)
const app = privateCompute(node, ledger, env.COMPUTE_API_TOKEN, queue.ready)
const server = serve({ hostname: '127.0.0.1', port: env.COMPUTE_LISTEN, fetch: app.fetch })
let stopping = false
function shutdown() {
  if (stopping) return
  stopping = true
  server.close(() => { void queue.stop().finally(() => ledger.close()) })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
