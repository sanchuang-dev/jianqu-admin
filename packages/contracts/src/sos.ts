import { z } from 'zod'
import { deviceEnvironmentSchema } from './devices.js'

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
