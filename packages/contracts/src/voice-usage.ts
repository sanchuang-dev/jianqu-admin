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
  turns: count, completed: count, failed: count, cancelled: count,
  sttCalls: count, sttBytes: count.multipleOf(2), sttFailed: count, sttCancelled: count,
  ttsCalls: count, ttsCompleted: count, ttsChars: count, pcmBytes: count.multipleOf(2),
  tokens: z.strictObject({ reportedTurns: count, input: count, output: count }).optional(),
  lastAt: z.int().positive(),
}).refine(v =>
  v.turns + v.sttCalls > 0 &&
  v.completed + v.failed + v.cancelled === v.turns && v.ttsCompleted <= v.ttsCalls &&
  v.sttFailed + v.sttCancelled <= v.sttCalls && (v.sttCalls ? v.sttBytes >= 2 * v.sttCalls : v.sttBytes === 0),
)

export type VoiceUsageRow = z.infer<typeof row>
export const voiceUsageListSchema = z.strictObject({ rows: z.array(row), total: count })
