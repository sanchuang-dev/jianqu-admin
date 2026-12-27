import { z } from 'zod'
import { deviceEnvironmentSchema } from './devices.js'

const question = z.string().trim().min(1).max(300)
export const maxTranscriptionBytes = 16_000 * 2 * 16
export const transcriptionResultSchema = z.strictObject({ text: question })
const previous = z.strictObject({ user: question, assistant: z.string().trim().min(1).max(600) })
export const voiceTurnSchema = z.strictObject({
  text: question,
  history: z.array(previous).max(4).default([]),
  speak: z.boolean(),
  speed: z.number().min(0.75).max(1.25).default(1),
})
export type VoiceTurn = z.input<typeof voiceTurnSchema>

const ms = z.int().nonnegative()
export const voiceStatsSchema = z.strictObject({
  firstTextMs: ms, firstAudioMs: ms.nullable(), totalMs: ms,
  usage: z.strictObject({
    inputTokens: z.int().nonnegative(), outputTokens: z.int().nonnegative(),
    estimatedCostMicroFen: z.int().nonnegative().nullable(),
  }).nullable(),
})
export const voiceEventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('start'), environment: deviceEnvironmentSchema, deviceId: z.uuid(),
    requestId: z.uuid(), serverTime: ms,
  }),
  z.strictObject({ type: z.literal('text'), delta: z.string().min(1).max(600) }),
  z.strictObject({
    type: z.literal('audio'), sampleRate: z.literal(44100),
    pcm: z.string().min(4).max(32768).base64().refine(s => (s.length / 4 * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0)) % 2 === 0),
  }),
  z.strictObject({ type: z.literal('done'), stats: voiceStatsSchema }),
  z.strictObject({ type: z.literal('error'), code: z.enum(['voice_generation_failed', 'voice_synthesis_failed', 'voice_timeout', 'voice_lease_required']) }),
])
export type VoiceEvent = z.infer<typeof voiceEventSchema>
