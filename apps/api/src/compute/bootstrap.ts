// First node only. Served over a private systemd runtime socket, never HTTP ingress.
// The operator's GitHub admin check and the independent machine fingerprint are mandatory.
import { randomUUID } from 'node:crypto'
import { and, eq, gt, ne, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import { computeNodes as nodes } from '../db/compute-schema.js'
import { availablePort } from './admin.js'
import { digest } from './pool.js'

const operator = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/)
const setup = z.strictObject({
  actor: operator, codeHash: z.string().regex(/^[a-f0-9]{64}$/), name: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
})
// A repeat of the same administrative request must not create another reservation.
function installationId(hash: string) {
  const key = digest('compute:bootstrap:v1:' + hash)
  return [key.slice(0,8), key.slice(8,12), '4' + key.slice(13,16), '8' + key.slice(17,20), key.slice(20,32)].join('-')
}

export function bootstrapRoutes(db: Database, run: ReturnType<typeof connectionGate>, ports: readonly number[]) {
  const app = new Hono()
  app.onError((_e, c) => c.body(null, 500))
  app.post('/first-node', bodyLimit({ maxSize: 512 }), async c => {
    const input = setup.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 400)
    const { actor, codeHash, name, fingerprint } = input.data
    const id = installationId(codeHash)
    return run(true, async () => {
      const now = Date.now()
      const [current] = await db.select().from(nodes).where(eq(nodes.id, id))
      // Only initial provisioning is delegated to the release operator. All later
      // admissions, pauses and revocations belong to BCM's authenticated admin UI.
      const action = fingerprint ? 'compute.approve' : 'compute.create'
      const audit = db.run(sql`insert into audit_events
        (id,occurred_at,actor_username,action,resource_type,resource_id,outcome,request_id,details)
        select ${randomUUID()},${now},${'github/' + actor},${action},'compute_node',${id},'success',${randomUUID()},'{}'
        where changes()=1`)
      if (fingerprint) {
        const pin = fingerprint.toUpperCase().match(/../g)!.join(':')
        if (!current || current.name !== name || current.fingerprint !== pin) return c.body(null, 403)
        if (current.state === 'active') return c.json({ id, state: current.state })
        const [result] = await db.batch([
          db.update(nodes).set({ state: 'active', revision: sql`revision+1`, generation: sql`generation+1` })
            .where(and(eq(nodes.id,id),eq(nodes.fingerprint,pin),eq(nodes.state,'approval'),
              eq(nodes.revision,current.revision),gt(nodes.expiresAt,now))),
          audit,
        ])
        return result.rowsAffected ? c.json({ id, state: 'active' }) : c.body(null, 409)
      }
      if (current) {
        return current.state === 'pending' && current.name === name && current.expiresAt > now
          ? c.json({ id, state: 'pending' }) : c.body(null, 409)
      }
      const existing = await db.select({ id: nodes.id }).from(nodes).where(ne(nodes.state, 'revoked')).limit(1)
      if (existing.length) return c.body(null, 409)
      const port = await availablePort(db, ports)
      if (!port) return c.body(null, 409)
      const [result] = await db.batch([
        db.insert(nodes).values({ id, name, port, state: 'pending', codeHash, expiresAt: now + 600_000 }).onConflictDoNothing(),
        audit,
      ])
      return result.rowsAffected ? c.json({ id, state: 'pending' }, 201) : c.body(null, 409)
    })
  })
  return app
}

export async function expireReservations(db: Database) {
  await db.run(sql`update compute_nodes set state='revoked', code_hash=null, claim_hash=null,
    revision=revision+1, generation=generation+1 where expires_at<=${Date.now()} and
    (state in ('pending','approval') or (state='active' and claim_hash is not null and last_seen_at is null))`)
}
