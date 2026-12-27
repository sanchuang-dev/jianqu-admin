import { timingSafeEqual, X509Certificate } from 'node:crypto'
import { and, eq, gt, inArray, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { computeKey } from '@starter/contracts'
import type { Database } from '../db/client.js'
import { computeNodes as nodes } from '../db/compute-schema.js'
import type { connectionGate } from '../db/connection-gate.js'
import { capacityReportSchema } from './capacity.js'
import { digest, type NodePool } from './pool.js'

const claimSecret = z.string().regex(/^[0-9a-f]{64}$/)
const enroll = z.strictObject({
  code: z.string().regex(/^[0-9a-f]{48}$/), environment: z.literal('TEST'),
  certificate: z.string().max(4096), claimSecret,
})
const session = z.strictObject({ nodeId: computeKey })

function publicLeaf(pem: string) {
  try {
    const cert = new X509Certificate(pem)
    if (cert.ca || !cert.checkIP('127.0.0.1') || cert.publicKey.asymmetricKeyType !== 'ec' ||
      !cert.keyUsage?.includes('1.3.6.1.5.5.7.3.1') || !cert.verify(cert.publicKey) ||
      Date.parse(cert.validFrom) > Date.now() || Date.parse(cert.validTo) <= Date.now() ||
      pem.trim().replaceAll('\r', '') !== cert.toString().trim()) return
    return cert
  } catch { return }
}

function internal() {
  const app = new Hono()
  app.onError((_error, c) => c.body(null, 500))
  app.use('*', bodyLimit({ maxSize: 8192, onError: c => c.body(null, 413) }))
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    if (c.req.header('content-type')?.split(';')[0] !== 'application/json') return c.body(null, 415)
    await next()
  })
  return app
}

export function controlRoutes(db: Database, run: ReturnType<typeof connectionGate>, pool: NodePool) {
  const app = internal().basePath('/compute-node/v1')
  app.post('/enroll', async c => {
    const input = enroll.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 400)
    const { certificate, claimSecret, code } = input.data
    const leaf = publicLeaf(certificate)
    if (!leaf) return c.body(null, 400)
    return run(true, async () => {
      const [row] = await db.update(nodes).set({ certificate: leaf.toString(), fingerprint: leaf.fingerprint256,
        state: 'approval', claimHash: digest(claimSecret), codeHash: null, revision: sql`revision+1` })
        .where(and(eq(nodes.state, 'pending'), eq(nodes.codeHash, digest(code)), gt(nodes.expiresAt, Date.now()),
          sql`not exists (select 1 from compute_nodes where fingerprint=${leaf.fingerprint256})`))
        .returning({ nodeId: nodes.id })
      return row ? c.json(row, 201) : c.body(null, 403)
    })
  })
  app.post('/claim', async c => {
    const input = session.extend({ claimSecret }).safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 400)
    return run(true, async () => {
      const [row] = await db.select().from(nodes).where(and(eq(nodes.id, input.data.nodeId),
        eq(nodes.claimHash, digest(input.data.claimSecret)), gt(nodes.expiresAt, Date.now())))
      if (row?.state === 'approval') return c.body(null, 202)
      if (!row || row.state !== 'active') return c.body(null, 403)
      // A lost claim response can be retried until the first authenticated sync.
      return c.json({ credential: pool.credential(row) })
    })
  })
  for (const op of ['sync', 'grant'] as const) app.post('/' + op, async c => {
    const input = session.extend({ capacity: capacityReportSchema.optional() }).safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 400)
    const auth = Buffer.from(c.req.header('authorization') ?? '')
    return run(true, async () => {
      const [row] = await db.select().from(nodes).where(and(eq(nodes.id, input.data.nodeId),
        inArray(nodes.state, ['active', 'paused'])))
      if (!row) return c.body(null, 403)
      const expected = Buffer.from('Bearer ' + pool.credential(row))
      if (expected.length !== auth.length || !timingSafeEqual(auth, expected)) return c.body(null, 403)
      if (op === 'grant') {
        if (input.data.capacity) return c.body(null, 400)
        if (row.state !== 'active' || !row.lastSeenAt || row.lastSeenAt < Date.now() - 6000) return c.body(null, 409)
        return c.json(pool.grant(row))
      }
      if (!input.data.capacity) return c.body(null, 400)
      await db.update(nodes).set({ lastSeenAt: Date.now(), claimHash: null }).where(eq(nodes.id, row.id))
      const resetTunnel = pool.heartbeat(row, input.data.capacity)
      return c.json({ state: row.state, generation: row.generation, resetTunnel })
    })
  })
  return app
}

// frps HTTP plugin, on its own loopback listener. Never trust a proxy
// submitted directly to the admin or node-control handlers.
const metas = z.strictObject({ permit: claimSecret })
const login = z.object({ metas, client_address: z.string().optional(), user: z.literal('').optional(), pool_count: z.literal(1), run_id: z.literal('').optional() })
const proxy = z.strictObject({
  user: z.object({ user: z.literal('').optional(), metas, run_id: z.string().min(1) }),
  proxy_name: z.string(), proxy_type: z.literal('tcp'), remote_port: z.int().positive(),
  bandwidth_limit_mode: z.literal('client').optional(),
})
export function pluginRoutes(pool: NodePool, peers?: string[]) {
  const app = internal()
  app.post('/internal/frp/verify', async c => {
    const body = await c.req.json().catch(() => null)
    const op = c.req.query('op')
    let ok = false
    if (op === 'Login' && body?.op === op) {
      const parsed = login.safeParse(body.content)
      ok = parsed.success && (!peers || peers.includes(parsed.data.client_address?.split(':')[0] ?? '')) &&
        pool.authorize(parsed.data.metas.permit)
    } else if (op === 'NewProxy' && body?.op === op) {
      const parsed = proxy.safeParse(body.content)
      ok = parsed.success && pool.authorize(parsed.data.user.metas.permit, parsed.data)
    }
    return c.json(ok ? { reject: false, unchange: true } : { reject: true, reject_reason: 'Not authorized' })
  })
  return app
}
