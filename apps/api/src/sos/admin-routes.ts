import { readDrillGrant } from './drill-service.js'
import { Hono } from 'hono'
import { and, count, desc, eq, gte, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { handledSosRecordSchema, sosListQuerySchema, sosListSchema } from '@starter/contracts'
import { auditFailures, auditSuccess } from '../audit/service.js'
import { actorGuard, readSession, validWrite } from '../auth/session.js'
import type { Config } from '../config.js'
import type { Database } from '../db/client.js'
import { devices, sosEvents, sosHandling } from '../db/schema.js'
import { fail, invalidInput, type Env } from '../http.js'

const byDevice = eq(devices.id, sosEvents.deviceId)
const byReceipt = eq(sosHandling.receiptId, sosEvents.receiptId)

function records(db: Database) {
  return db.select({
    receiptId: sosEvents.receiptId, eventId: sosEvents.eventId,
    deviceId: devices.id, assetCode: devices.assetCode, displayName: devices.displayName,
    source: sosEvents.source, receivedAt: sosEvents.receivedAt,
    status: sql`case when ${sosHandling.receiptId} is null then 'pending' else 'handled' end`,
    handledBy: sosHandling.actorUsername, handledAt: sosHandling.handledAt,
  }).from(sosEvents).innerJoin(devices, byDevice).leftJoin(sosHandling, byReceipt)
}

export function sosAdminRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    await next()
  })
  routes.get('/', async c => {
    const session = await readSession(c, db)
    if (!session) return fail(c, 'unauthenticated')
    const parsed = sosListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { search, status, source, from, to, page, pageSize } = parsed.data
    const where = and(
      search ? or(...[devices.assetCode, devices.displayName, devices.id, sosEvents.receiptId, sosEvents.eventId]
        .map(column => sql`instr(lower(${column}), lower(${search})) > 0`)) : undefined,
      status === 'pending' ? isNull(sosHandling.receiptId) : status === 'handled' ? isNotNull(sosHandling.receiptId) : undefined,
      source ? eq(sosEvents.source, source) : undefined,
      from === undefined ? undefined : gte(sosEvents.receivedAt, from),
      to === undefined ? undefined : lte(sosEvents.receivedAt, to),
    )
    const [[total], rows] = await db.batch([
      db.select({ total: count() }).from(sosEvents).innerJoin(devices, byDevice).leftJoin(sosHandling, byReceipt).where(where),
      records(db).where(where).orderBy(desc(sosEvents.receivedAt), desc(sosEvents.receiptId))
        .limit(pageSize).offset((page - 1) * pageSize),
    ])
    const desk = session.user.role === 'admin' && config.deviceBinding?.environment === 'TEST' && await readDrillGrant(config.computeHome)
    return c.json(sosListSchema.parse({ rows, total: total?.total ?? 0, ...(desk ? { drillDesk: true } : {}) }))
  })

  routes.post('/:id/handle', auditFailures(db, 'sos.handle', 'sos', 'param'), async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (!validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const id = z.uuid().safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const receipt = eq(sosEvents.receiptId, id.data)
    const authorized = actorGuard(actor)
    // A retry returns the first handler. auditSuccess records only the winning insert.
    const [, , [row]] = await db.batch([
      db.run(sql`insert into sos_handling (receipt_id, actor_id, actor_username, handled_at)
        select receipt_id, ${actor.user.id}, ${actor.user.username}, ${Date.now()}
        from sos_events where ${receipt} and ${authorized} on conflict(receipt_id) do nothing`),
      auditSuccess(db, c, actor, { action: 'sos.handle', resourceType: 'sos', resourceId: id.data }),
      records(db).where(and(receipt, authorized)).limit(1),
    ])
    if (!row) return fail(c, await readSession(c, db) ? 'not_found' : 'unauthenticated')
    return c.json(handledSosRecordSchema.parse(row))
  })
  return routes
}
