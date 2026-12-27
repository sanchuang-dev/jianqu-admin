import { z } from 'zod'
import { deviceListQuerySchema, deviceSchema } from './devices.js'

const time = z.coerce.number().int().min(0).max(8640000000000000)
export const voiceUsageQuerySchema = deviceListQuerySchema.omit({ status: true }).extend({
  deviceId: z.uuid().optional(),
  from: time.optional(),
  to: time.optional(),
}).refine(q => q.from === undefined || q.to === undefined || q.from <= q.to, { path: ['to'] })
export type VoiceUsageQuery = z.infer<typeof voiceUsageQuerySchema>

const count = z.int().nonnegative()
const row = deviceSchema.pick({ deviceId: true, assetCode: true, displayName: true }).extend({
  turns: count.positive(), completed: count, failed: count, cancelled: count,
  ttsCalls: count, ttsCompleted: count, ttsChars: count, pcmBytes: count.multipleOf(2),
  lastAt: z.int().positive(),
}).refine(v => v.completed + v.failed + v.cancelled === v.turns && v.ttsCompleted <= v.ttsCalls)

export type VoiceUsageRow = z.infer<typeof row>
export const voiceUsageListSchema = z.strictObject({ rows: z.array(row), total: count })
