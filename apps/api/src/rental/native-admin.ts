import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { auditEventSchema, nativeReconcileInputSchema } from '@starter/contracts'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import type { Config } from '../config.js'
import { readSession, validWrite } from '../auth/session.js'
import { auditEvents, rentalOrders, devices } from '../db/schema.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'
import { deviceOrderView, latestIntent } from './service.js'
import type { NativeCoordinator } from './native-coordinator.js'

export function nativeAdminRoutes(db: Database, config: Config, run: ReturnType<typeof connectionGate>, native: NativeCoordinator | null) {
  const routes = new Hono<Env>()
  routes.post('/orders/:id/reconcile', async c => {
    c.header('Cache-Control', 'no-store')
    const parsed = nativeReconcileInputSchema.safeParse(await jsonInput(c))
    const id = z.uuid().safeParse(c.req.param('id'))
    const selected = await run(true, async () => {
      const actor = await readSession(c, db)
      if (!actor) return fail(c, 'unauthenticated')
      if (!validWrite(c, config, actor.token)) return fail(c, 'csrf_denied')
      if (actor.user.role !== 'admin') return fail(c, 'forbidden')
      if (!id.success) return fail(c, 'invalid_input')
      if (!parsed.success) return invalidInput(c, parsed.error.issues)
      if (!native) return fail(c, 'payment_channel_disabled')
      const intent = await latestIntent(db, id.data)
      if (!intent || intent.channel !== 'wechat_native') return fail(c, 'not_found')
      // Record the authenticated request before any external side effect.
      const event = auditEventSchema.parse({
        id: randomUUID(), occurredAt: Date.now(), actorId: actor.user.id, actorUsername: actor.user.username, actorRole: actor.user.role,
        action: parsed.data.close ? 'rental_order.channel_close_request' : 'rental_order.reconcile',
        resourceType: 'rental_order', resourceId: id.data, outcome: 'success', errorCode: null, requestId: c.get('requestId'), details: {},
      })
      await db.insert(auditEvents).values({ ...event, details: '{}' })
      return { intent, close: parsed.data.close }
    })
    if (selected instanceof Response) return selected
    const result = await native!.reconcile(selected.intent.id, c.get('requestId'), selected.close)
    if (!result.ok) return fail(c, result.code)
    return run(false, async () => {
      const actor = await readSession(c, db)
      if (!actor) return fail(c, 'unauthenticated')
      if (actor.user.role !== 'admin') return fail(c, 'forbidden')
      const [row] = await db.select({ order: rentalOrders, assetCode: devices.assetCode, displayName: devices.displayName })
        .from(rentalOrders).innerJoin(devices, eq(devices.id, rentalOrders.deviceId)).where(eq(rentalOrders.id, selected.intent.orderId)).limit(1)
      if (!row) return fail(c, 'not_found')
      return c.json(await deviceOrderView(db, row.order, row))
    })
  })
  return routes
}
