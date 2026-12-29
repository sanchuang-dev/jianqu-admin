import { z } from 'zod'

// Only synthetic identities are admissible. No free-form profile or contact details.
export const drillElders = { 'demo-01': '演练老人 01', 'demo-02': '演练老人 02' } as const
const elder = z.enum(['demo-01', 'demo-02'])
const time = z.int().positive()
export const drillBindingSchema = z.strictObject({ deviceId: z.uuid(), elderId: elder })
export const drillAccessSchema = z.strictObject({ code: z.string().regex(/^[A-Za-z0-9_-]{16}$/), expiresAt: time })
export const drillOutcome = z.enum(['confirmed', 'cancelled'])
export const drillActions = z.enum(['accept', 'confirmed', 'cancelled'])
const stage = z.enum(['received', 'accepted', 'closed'])
export const drillPositionSchema = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('simulation'), latitude: z.literal(23.13), longitude: z.literal(113.26),
    accuracyM: z.literal(50), sampledAt: time }),
  z.strictObject({ source: z.literal('phone'), latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180), accuracyM: z.number().positive().max(100000), sampledAt: time }),
])
export const drillRelaySchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('submit'), frame: z.string().regex(/^5853[0-9a-f]{36}$/),
    transport: z.literal('cellular'), position: z.unknown().optional() }),
  z.strictObject({ action: z.literal('status'), receiptId: z.uuid() }),
])
export const drillReplySchema = z.strictObject({
  environment: z.literal('TEST'), drill: z.literal(true), receiptId: z.uuid(),
  stage, receivedAt: time, outcome: drillOutcome.nullable(),
  ack: z.string().regex(/^4153[0-9a-f]{36}$/).optional(),
})
export const drillRowSchema = z.strictObject({
  receiptId: z.uuid(), elderId: elder, receivedAt: time, stage,
  acceptedBy: z.string().nullable(), acceptedAt: time.nullable(),
  closedBy: z.string().nullable(), closedAt: time.nullable(), outcome: drillOutcome.nullable(),
  position: drillPositionSchema.nullable(),
})
export const drillDeskSchema = z.strictObject({
  deviceId: z.uuid(), assetCode: z.string(), available: z.boolean(),
  binding: z.strictObject({ elderId: elder, expiresAt: time }).nullable(),
  rows: z.array(drillRowSchema),
})
export type DrillDesk = z.infer<typeof drillDeskSchema>
export type DrillRow = z.infer<typeof drillRowSchema>
export type DrillAction = z.infer<typeof drillActions>
export type DrillBinding = z.infer<typeof drillBindingSchema>
