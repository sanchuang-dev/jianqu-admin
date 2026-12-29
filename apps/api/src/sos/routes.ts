import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { and, eq } from 'drizzle-orm'
import { deviceTokenSchema, sosEventSchema, sosReceiptSchema } from '@starter/contracts'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { sosEvents } from '../db/schema.js'
import { authenticatedDevice } from '../devices/identity-service.js'
import { fail, invalidInput, jsonInput, type Env } from '../http.js'

export function sosRoutes(db: Database, config: Config) {
  const routes = new Hono<Env>()
  routes.post('/sos', async c => {
    // A marked exercise must never enter the regular queue if the TEST module is absent.
    if (c.req.query('drill') !== undefined) return fail(c, 'not_found')
    const environment = config.deviceBinding?.environment
    if (!environment) return fail(c, 'not_found')
    const token = deviceTokenSchema.safeParse(/^Bearer ([A-Za-z0-9_-]+)$/i.exec(c.req.header('Authorization') ?? '')?.[1])
    if (!token.success) return fail(c, 'device_credential_invalid')
    const input = sosEventSchema.safeParse(await jsonInput(c))
    if (!input.success) return invalidInput(c, input.error.issues)
    const { eventId, source } = input.data

    // SOS only requires a valid device. Never depend on voice, a lease, or a user session.
    const result = await db.transaction(async tx => {
      const device = await authenticatedDevice(tx, token.data)
      if (!device.ok) return device
      const { deviceId, serverTime } = device.value
      const inserted = await tx.insert(sosEvents).values({
        deviceId, eventId, source, receiptId: randomUUID(), receivedAt: serverTime,
      }).onConflictDoNothing({ target: [sosEvents.deviceId, sosEvents.eventId] }).returning()
      const row = inserted[0] ?? (await tx.select().from(sosEvents).where(and(
        eq(sosEvents.deviceId, deviceId), eq(sosEvents.eventId, eventId),
      )).limit(1))[0]
      if (!row) throw new Error('Missing SOS record')
      if (row.source !== source) return { ok: false, code: 'conflict' } as const
      const receipt = sosReceiptSchema.parse({ ...row, environment, status: 'received' })
      return { ok: true, receipt, created: inserted.length > 0 } as const
    })
    // Returning inside the transaction would let a failed COMMIT look successful.
    if (!result.ok) return fail(c, result.code)
    return c.json(result.receipt, result.created ? 201 : 200)
  })
  return routes
}
