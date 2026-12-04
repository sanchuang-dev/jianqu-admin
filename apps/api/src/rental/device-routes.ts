import { Hono, type Context } from 'hono'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { rentalOrderCreateSchema, rentalPlanPublicListSchema, rentalPlanPublicSchema } from '@starter/contracts'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { authenticatedDevice } from '../devices/identity-service.js'
import { cancelDeviceOrder, createDeviceOrder, deviceOrderView, orderForDevice, readDeviceOrder, settlePayment } from './service.js'
import { rentalPlans } from '../db/schema.js'

const uuid = z.uuid()

export function rentalDeviceRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  const binding = config.deviceBinding

  async function device(c: Context<Env>) {
    const token = /^Bearer ([A-Za-z0-9_-]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1]
    if (!token) return fail(c, 'device_credential_invalid')
    const result = await authenticatedDevice(db, token)
    if (!result.ok) return fail(c, result.code)
    return result.value
  }

  routes.get('/rental-plans', async c => {
    if (!binding) return fail(c, 'not_found')
    const actor = await device(c)
    if (actor instanceof Response) return actor
    const rows = await db.select().from(rentalPlans).where(eq(rentalPlans.status, 'published')).orderBy(rentalPlans.termMonths, rentalPlans.amountCents, rentalPlans.id)
    const testOnly = binding.environment !== 'PROD'
    return c.json(rentalPlanPublicListSchema.parse({
      plans: rows.map(row => rentalPlanPublicSchema.parse({
        planId: row.id, code: row.code, name: row.name, termMonths: row.termMonths, amountCents: row.amountCents,
        currency: row.currency, version: row.version, testOnly,
      })),
    }))
  })

  routes.post('/rental-orders', async c => {
    if (!binding) return fail(c, 'not_found')
    const actor = await device(c)
    if (actor instanceof Response) return actor
    const parsed = rentalOrderCreateSchema.safeParse(await jsonInput(c))
    if (!parsed.success) return invalidInput(c, parsed.error.issues)
    const result = await createDeviceOrder(db, config, actor.deviceId, parsed.data, c.get('requestId'))
    if (!result.ok) return fail(c, result.code)
    const row = await orderForDevice(db, result.value.orderId, actor.deviceId)
    if (!row) return fail(c, 'not_found')
    return c.json(await deviceOrderView(db, row, actor), result.value.created ? 201 : 200)
  })

  routes.get('/rental-orders/:id', async c => {
    if (!binding) return fail(c, 'not_found')
    const actor = await device(c)
    if (actor instanceof Response) return actor
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const row = await readDeviceOrder(db, id.data, actor.deviceId, actor)
    return row ? c.json(row) : fail(c, 'not_found')
  })

  routes.post('/rental-orders/:id/cancel', async c => {
    if (!binding) return fail(c, 'not_found')
    const actor = await device(c)
    if (actor instanceof Response) return actor
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const result = await cancelDeviceOrder(db, actor.deviceId, id.data, c.get('requestId'))
    if (!result.ok) return fail(c, result.code)
    const row = await readDeviceOrder(db, id.data, actor.deviceId, actor)
    return row ? c.json(row) : fail(c, 'not_found')
  })

  routes.post('/payment-intents/:id/simulate', async c => {
    if (!binding) return fail(c, 'not_found')
    const actor = await device(c)
    if (actor instanceof Response) return actor
    const id = uuid.safeParse(c.req.param('id'))
    if (!id.success) return fail(c, 'invalid_input')
    const result = await settlePayment(db, config, actor.deviceId, id.data, c.get('requestId'))
    if (!result.ok) return fail(c, result.code)
    const row = await readDeviceOrder(db, result.value.orderId, actor.deviceId, actor)
    return row ? c.json(row) : fail(c, 'not_found')
  })

  return routes
}
