import { z } from 'zod'
import { deviceAssetCodeSchema, deviceEnvironmentSchema, deviceListQuerySchema } from './devices.js'

export const sosEventSchema = z.strictObject({
  eventId: z.uuidv4().transform(id => id.toLowerCase()),
  source: z.enum(['screen', 'button', 'voice']),
})
export type SosEvent = z.infer<typeof sosEventSchema>

export const sosReceiptSchema = sosEventSchema.extend({
  receiptId: z.uuid(),
  deviceId: z.uuid(),
  environment: deviceEnvironmentSchema,
  receivedAt: z.int().positive(),
  status: z.literal('received'),
})
export type SosReceipt = z.infer<typeof sosReceiptSchema>

// Staff handling has a separate lifecycle. The device receipt remains immutable.
const handlingStatus = z.enum(['pending', 'handled'])
const timestamp = z.coerce.number().int().min(0).max(8640000000000000)
export const sosListQuerySchema = deviceListQuerySchema.extend({
  status: handlingStatus.optional(),
  source: sosEventSchema.shape.source.optional(),
  from: timestamp.optional(),
  to: timestamp.optional(),
}).refine(q => q.from === undefined || q.to === undefined || q.from <= q.to, { path: ['to'] })
export type SosListQuery = z.infer<typeof sosListQuerySchema>

const record = sosReceiptSchema.pick({ receiptId: true, deviceId: true, eventId: true, source: true, receivedAt: true })
  .extend({ assetCode: deviceAssetCodeSchema, displayName: z.string().min(1).max(160) })
export const handledSosRecordSchema = record.extend({
  status: z.literal('handled'), handledBy: z.string().min(1), handledAt: z.int().positive(),
})
export const sosRecordSchema = z.discriminatedUnion('status', [
  record.extend({ status: z.literal('pending'), handledBy: z.null(), handledAt: z.null() }),
  handledSosRecordSchema,
])
export type SosRecord = z.infer<typeof sosRecordSchema>
export const sosListSchema = z.strictObject({ rows: z.array(sosRecordSchema), total: z.int().nonnegative(), drillDesk: z.literal(true).optional() })
