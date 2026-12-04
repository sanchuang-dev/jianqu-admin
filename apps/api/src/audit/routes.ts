import { and, count, desc, eq, gte, lte } from 'drizzle-orm'
import { auditEventSchema, auditListQuerySchema, auditListSchema } from '@starter/contracts'
import { Hono } from 'hono'
import type { Database } from '../db/client.js'
import { auditEvents } from '../db/schema.js'
import { invalidInput, type Env } from '../http.js'

/** Mounted under the existing administrator-only /system middleware. */
export function auditRoutes(db: Database) {
  const routes = new Hono<Env>()
  routes.get('/', async c => {
    const parsed = auditListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const q = parsed.data
    const where = and(
      q.action === undefined ? undefined : eq(auditEvents.action, q.action),
      q.outcome === undefined ? undefined : eq(auditEvents.outcome, q.outcome),
      q.actorUsername === undefined ? undefined : eq(auditEvents.actorUsername, q.actorUsername),
      q.resourceId === undefined ? undefined : eq(auditEvents.resourceId, q.resourceId),
      q.requestId === undefined ? undefined : eq(auditEvents.requestId, q.requestId),
      q.from === undefined ? undefined : gte(auditEvents.occurredAt, q.from),
      q.to === undefined ? undefined : lte(auditEvents.occurredAt, q.to),
    )
    const [[total], rows] = await db.batch([
      db.select({ total: count() }).from(auditEvents).where(where),
      db.select().from(auditEvents).where(where).orderBy(desc(auditEvents.occurredAt), desc(auditEvents.id)).limit(q.pageSize).offset((q.page - 1) * q.pageSize),
    ])
    return c.json(auditListSchema.parse({ total: total?.total ?? 0, rows: rows.map(row => auditEventSchema.parse({ ...row, details: JSON.parse(row.details) })) }))
  })
  return routes
}
