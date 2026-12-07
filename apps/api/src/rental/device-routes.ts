import { Hono, type Context } from 'hono'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { rentalOrderCreateSchema, rentalPlanPublicListSchema, rentalPlanPublicSchema } from '@starter/contracts'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { authenticatedDevice } from '../devices/identity-service.js'
import { cancelDeviceOrder, createDeviceOrder, latestIntent, orderForDevice, prepareOrder, readDeviceOrder, settlePayment } from './service.js'
import { rentalOrders, rentalPlans } from '../db/schema.js'
import type { connectionGate } from '../db/connection-gate.js'
import type { ChannelRuntime } from '../wechat-pay/channel-runtime.js'
import type { NativeCoordinator } from './native-coordinator.js'

const uuid = z.uuid()

export function rentalDeviceRoutes(db: Database, config: Config, run: ReturnType<typeof connectionGate>, native: NativeCoordinator | null, runtime: ChannelRuntime) {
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

  // These three routes own short connection-gate phases instead of holding the
  // global gate across an external payment-provider HTTP request.
  routes.post('/rental-orders', async c => {
    if (!binding) return fail(c, 'not_found')
    const parsed = rentalOrderCreateSchema.safeParse(await jsonInput(c))
    const prepared = await run(true, async () => {
      const actor = await device(c)
      if (actor instanceof Response) return actor
      if (!parsed.success) return invalidInput(c, parsed.error.issues)
      const credentials = await runtime.newOrderContext()
      if (!credentials && runtime.mode !== 'disabled') {
        // A lost response must be recoverable by the original idempotency key even when paused.
        const [existing] = await db.select().from(rentalOrders).where(and(eq(rentalOrders.deviceId,actor.deviceId),eq(rentalOrders.idempotencyKey,parsed.data.idempotencyKey))).limit(1)
        if(existing) {
          const intent=await latestIntent(db,existing.id)
          if(existing.planId!==parsed.data.planId||intent?.channel!=='wechat_native')return fail(c,'conflict')
          return {actor,result:{orderId:existing.id,created:false},intent}
        }
      }
      const result = native && credentials
        ? await prepareOrder(db, config, actor.deviceId, parsed.data, c.get('requestId'), { channel: 'wechat_native', ...credentials })
        : await runtime.maySimulate() ? await createDeviceOrder(db, config, actor.deviceId, parsed.data, c.get('requestId')) : {ok:false as const,code:'payment_channel_disabled' as const}
      if (!result.ok) return fail(c, result.code)
      return { actor, result: result.value, intent: await latestIntent(db, result.value.orderId) }
    })
    if (prepared instanceof Response) return prepared
    if (native && prepared.intent?.channel === 'wechat_native' && prepared.intent.providerState === 'prepared') {
      const intentId = prepared.intent.id
      await native.submit(intentId)
    }
    return run(true, async () => {
      const actor = await device(c)
      if (actor instanceof Response) return actor
      const row = await readDeviceOrder(db, prepared.result.orderId, actor.deviceId, actor)
      return row ? c.json(row, prepared.result.created ? 201 : 200) : fail(c, 'not_found')
    })
  })

  routes.get('/rental-orders/:id', async c => {
    if (!binding) return fail(c, 'not_found')
    const id = uuid.safeParse(c.req.param('id'))
    const selected = await run(false, async () => {
      const actor = await device(c)
      if (actor instanceof Response) return actor
      if (!id.success) return fail(c, 'invalid_input')
      const row = await orderForDevice(db, id.data, actor.deviceId)
      if (!row) return fail(c, 'not_found')
      return { row, intent: await latestIntent(db, row.id) }
    })
    if (selected instanceof Response) return selected
    if (!native && selected.intent?.credentialVersion && selected.intent.state === 'pending') return fail(c,'payment_status_uncertain')
    if (native && selected.intent?.channel === 'wechat_native' && selected.intent.state === 'pending') {
      const intentId = selected.intent.id
      const result = await native.reconcile(intentId, c.get('requestId'), selected.row.expiresAt <= Date.now())
      if (!result.ok && result.code !== 'order_not_payable') return fail(c, result.code)
    }
    return run(true, async () => {
      const actor = await device(c)
      if (actor instanceof Response) return actor
      const row = await readDeviceOrder(db, selected.row.id, actor.deviceId, actor)
      return row ? c.json(row) : fail(c, 'not_found')
    })
  })

  routes.post('/rental-orders/:id/cancel', async c => {
    if (!binding) return fail(c, 'not_found')
    const id = uuid.safeParse(c.req.param('id'))
    const selected = await run(true, async () => {
      const actor = await device(c)
      if (actor instanceof Response) return actor
      if (!id.success) return fail(c, 'invalid_input')
      const row = await orderForDevice(db, id.data, actor.deviceId)
      if (!row) return fail(c, 'not_found')
      const intent = await latestIntent(db, row.id)
      if (intent?.channel === 'wechat_native') {
        if (!native || row.paymentState === 'paid') return fail(c, 'order_not_payable')
        return { row, intent }
      }
      const result = await cancelDeviceOrder(db, actor.deviceId, row.id, c.get('requestId'))
      if (!result.ok) return fail(c, result.code)
      return { row, intent: undefined }
    })
    if (selected instanceof Response) return selected
    if (native && selected.intent) {
      const intentId = selected.intent.id
      const result = await native.reconcile(intentId, c.get('requestId'), true)
      if (!result.ok) return fail(c, result.code)
    }
    return run(true, async () => {
      const actor = await device(c)
      if (actor instanceof Response) return actor
      const row = await readDeviceOrder(db, selected.row.id, actor.deviceId, actor)
      return row ? c.json(row) : fail(c, 'not_found')
    })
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
