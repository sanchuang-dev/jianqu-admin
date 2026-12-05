import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  deviceRentalLeaseSchema, rentalLeaseListQuerySchema, rentalLeaseListSchema, rentalOrderListQuerySchema,
  rentalOrderListSchema, rentalPlanCreateSchema, rentalPlanEditSchema, rentalPlanListQuerySchema, rentalPlanListSchema,
  rentalPlanSchema, rentalPlanStatusInputSchema, type RentalOrder,
} from '@starter/contracts'
import { actorGuard, readSession, validWrite } from '../auth/session.js'
import { devices, paymentIntents, rentalLeases, rentalOrders, rentalPlans } from '../db/schema.js'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { auditFailures, auditSuccess } from '../audit/service.js'
import { closeAdminOrder, latestIntent, orderView } from './service.js'

const uuid = z.uuid()
type PlanRow = typeof rentalPlans.$inferSelect
type LeaseRow = typeof rentalLeases.$inferSelect

function duplicateCode(error: unknown) {
  for (let e = error, i = 0; e instanceof Error && i < 5; e = e.cause, i++) {
    if (e.message.includes('UNIQUE constraint failed: rental_plans.code')) return true
  }
  return false
}

async function adminOrder(db: Database, id: string): Promise<RentalOrder | null> {
  const [row] = await db.select({ order: rentalOrders, assetCode: devices.assetCode, displayName: devices.displayName })
    .from(rentalOrders).innerJoin(devices, eq(devices.id, rentalOrders.deviceId)).where(eq(rentalOrders.id, id)).limit(1)
  if (!row) return null
  const [lease] = await db.select().from(rentalLeases).where(eq(rentalLeases.orderId, id)).limit(1)
  return orderView(row.order, { assetCode: row.assetCode, displayName: row.displayName }, lease, await latestIntent(db, id))
}

export function rentalAdminRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  const testOnly = config.deviceBinding?.environment !== 'PROD'
  const publicPlan = (row: PlanRow) => rentalPlanSchema.parse({
    planId: row.id, code: row.code, name: row.name, termMonths: row.termMonths, amountCents: row.amountCents,
    currency: row.currency, status: row.status, version: row.version, testOnly, createdAt: row.createdAt, updatedAt: row.updatedAt,
  })
  const readPlan = async (id: string) => (await db.select().from(rentalPlans).where(eq(rentalPlans.id, id)).limit(1))[0]

  routes.post('/plans', auditFailures(db, 'rental_plan.create', 'rental_plan', 'none'))
  routes.put('/plans/:id', auditFailures(db, 'rental_plan.edit', 'rental_plan', 'param'))
  routes.put('/plans/:id/status', auditFailures(db, 'rental_plan.status', 'rental_plan', 'param'))
  routes.post('/orders/:id/close', auditFailures(db, 'rental_order.close', 'rental_order', 'param'))
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (c.req.method !== 'GET' && !validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
    await next()
  })

  routes.get('/plans', async c => {
    const parsed = rentalPlanListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { page, pageSize, search, status } = parsed.data
    const pattern = '%' + (search ?? '').replace(/[\\%_]/g, char => '\\' + char) + '%'
    const where = and(
      search ? or(sql`${rentalPlans.code} like ${pattern} escape '\\'`, sql`${rentalPlans.name} like ${pattern} escape '\\'`) : undefined,
      status ? eq(rentalPlans.status, status) : undefined,
    )
    const [[total], rows] = await db.batch([
      db.select({ total: count() }).from(rentalPlans).where(where),
      db.select().from(rentalPlans).where(where).orderBy(desc(rentalPlans.createdAt), desc(rentalPlans.id)).limit(pageSize).offset((page - 1) * pageSize),
    ])
    return c.json(rentalPlanListSchema.parse({ total: total?.total ?? 0, rows: rows.map(publicPlan) }))
  })

  routes.post('/plans', async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const parsed = rentalPlanCreateSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const id = randomUUID(), now = Date.now()
    const row = { id, ...parsed.data, currency: 'CNY' as const, status: 'draft' as const, version: 1, testOnly, createdAt: now, updatedAt: now }
    try {
      const [result] = await db.batch([
        db.run(sql`insert into rental_plans (id,code,name,term_months,amount_cents,currency,status,version,test_only,created_at,updated_at)
          select ${id},${row.code},${row.name},${row.termMonths},${row.amountCents},'CNY','draft',1,${testOnly ? 1 : 0},${now},${now} where ${actorGuard(actor)}`),
        auditSuccess(db, c, actor, { action: 'rental_plan.create', resourceType: 'rental_plan', resourceId: id }, { enabled: true }),
      ])
      if (!result.rowsAffected) return fail(c, 'forbidden')
      return c.json(publicPlan((await readPlan(id))!), 201)
    } catch (error) { if (duplicateCode(error)) return fail(c, 'conflict'); throw error }
  })

  routes.put('/plans/:id', async c => {
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const parsed = rentalPlanEditSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const now = Date.now()
    const [[row]] = await db.batch([
      db.update(rentalPlans).set({ ...parsed.data, version: sql`${rentalPlans.version} + 1`, updatedAt: now })
        .where(and(eq(rentalPlans.id, id.data), actorGuard(actor), sql`${rentalPlans.status} != 'retired'`)).returning(),
      auditSuccess(db, c, actor, { action: 'rental_plan.edit', resourceType: 'rental_plan', resourceId: id.data }),
    ])
    if (!row && !await readSession(c, db)) return fail(c, 'unauthenticated')
    if (!row && await readPlan(id.data)) return fail(c, 'conflict')
    return row ? c.json(publicPlan(row)) : fail(c, 'not_found')
  })

  routes.put('/plans/:id/status', async c => {
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const parsed = rentalPlanStatusInputSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const now = Date.now()
    const [[row]] = await db.batch([
      db.update(rentalPlans).set({ status: parsed.data.status, updatedAt: now }).where(and(eq(rentalPlans.id, id.data), actorGuard(actor))).returning(),
      auditSuccess(db, c, actor, { action: 'rental_plan.status', resourceType: 'rental_plan', resourceId: id.data }, { enabled: parsed.data.status === 'published' }),
    ])
    if (!row && !await readSession(c, db)) return fail(c, 'unauthenticated')
    return row ? c.json(publicPlan(row)) : fail(c, 'not_found')
  })

  routes.get('/orders', async c => {
    const parsed = rentalOrderListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { page, pageSize, search, orderState, paymentState, fulfillmentState } = parsed.data
    const pattern = '%' + (search ?? '').replace(/[\\%_]/g, char => '\\' + char) + '%'
    const where = and(
      search ? or(sql`${rentalOrders.id} like ${pattern} escape '\\'`, sql`${devices.assetCode} like ${pattern} escape '\\'`, sql`${devices.displayName} like ${pattern} escape '\\'`, sql`${rentalOrders.planName} like ${pattern} escape '\\'`) : undefined,
      orderState ? eq(rentalOrders.orderState, orderState) : undefined,
      paymentState ? eq(rentalOrders.paymentState, paymentState) : undefined,
      fulfillmentState ? eq(rentalOrders.fulfillmentState, fulfillmentState) : undefined,
    )
    const [[total], rows] = await db.batch([
      db.select({ total: count() }).from(rentalOrders).innerJoin(devices, eq(devices.id, rentalOrders.deviceId)).where(where),
      db.select({ order: rentalOrders, assetCode: devices.assetCode, displayName: devices.displayName })
        .from(rentalOrders).innerJoin(devices, eq(devices.id, rentalOrders.deviceId)).where(where)
        .orderBy(desc(rentalOrders.createdAt), desc(rentalOrders.id)).limit(pageSize).offset((page - 1) * pageSize),
    ])
    const ids = rows.map(row => row.order.id)
    const leases = ids.length ? await db.select().from(rentalLeases).where(inArray(rentalLeases.orderId, ids)) : []
    const intents = ids.length ? await db.select().from(paymentIntents).where(inArray(paymentIntents.orderId, ids)).orderBy(desc(paymentIntents.createdAt), desc(paymentIntents.id)) : []
    const leaseByOrder = new Map<string, LeaseRow>(leases.map(lease => [lease.orderId, lease]))
    const intentByOrder = new Map<string, typeof intents[number]>()
    for (const intent of intents) if (!intentByOrder.has(intent.orderId)) intentByOrder.set(intent.orderId, intent)
    return c.json(rentalOrderListSchema.parse({
      total: total?.total ?? 0,
      rows: rows.map(row => orderView(row.order, { assetCode: row.assetCode, displayName: row.displayName }, leaseByOrder.get(row.order.id), intentByOrder.get(row.order.id))),
    }))
  })

  routes.get('/orders/:id', async c => {
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const row = await adminOrder(db, id.data)
    return row ? c.json(row) : fail(c, 'not_found')
  })

  routes.post('/orders/:id/close', async c => {
    const actor = await readSession(c, db)
    if (!actor) return fail(c, 'unauthenticated')
    if (actor.user.role !== 'admin') return fail(c, 'forbidden')
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const result = await closeAdminOrder(db, actor, id.data, c.get('requestId'))
    if (!result.ok) return fail(c, result.code)
    const row = await adminOrder(db, id.data)
    return row ? c.json(row) : fail(c, 'not_found')
  })

  routes.get('/leases', async c => {
    const parsed = rentalLeaseListQuerySchema.safeParse(c.req.query())
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const { page, pageSize, search, state } = parsed.data
    const now = Date.now()
    const pattern = '%' + (search ?? '').replace(/[\\%_]/g, char => '\\' + char) + '%'
    const where = and(
      search ? or(sql`${rentalLeases.orderId} like ${pattern} escape '\\'`, sql`${devices.assetCode} like ${pattern} escape '\\'`, sql`${devices.displayName} like ${pattern} escape '\\'`) : undefined,
      state === 'active' ? sql`${rentalLeases.endsAt} > ${now}` : state === 'expired' ? sql`${rentalLeases.endsAt} <= ${now}` : undefined,
    )
    const [[total], rows] = await db.batch([
      db.select({ total: count() }).from(rentalLeases).innerJoin(devices, eq(devices.id, rentalLeases.deviceId)).where(where),
      db.select({ lease: rentalLeases, assetCode: devices.assetCode, displayName: devices.displayName })
        .from(rentalLeases).innerJoin(devices, eq(devices.id, rentalLeases.deviceId)).where(where)
        .orderBy(desc(rentalLeases.endsAt), desc(rentalLeases.id)).limit(pageSize).offset((page - 1) * pageSize),
    ])
    return c.json(rentalLeaseListSchema.parse({
      total: total?.total ?? 0,
      rows: rows.map(row => deviceRentalLeaseSchema.parse({
        leaseId: row.lease.id, orderId: row.lease.orderId, deviceId: row.lease.deviceId,
        deviceAssetCode: row.assetCode, deviceDisplayName: row.displayName,
        startsAt: row.lease.startsAt, endsAt: row.lease.endsAt, termMonths: row.lease.termMonths,
        termPolicy: row.lease.termPolicy, createdAt: row.lease.createdAt,
        state: row.lease.endsAt > now ? 'active' : 'expired',
      })),
    }))
  })

  return routes
}

