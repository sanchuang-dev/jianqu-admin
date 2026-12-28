import { z } from 'zod'
import { terminalTypeSchema } from './devices.js'

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
// This is the complete public projection. Endpoint and credential stay in API configuration.
export const voiceServiceSchema = z.strictObject({ id, label: z.string().trim().min(1).max(80) })
export const voiceChatServiceSchema = voiceServiceSchema.extend({
  provider: z.enum(['deepseek', 'minimax', 'local', 'openai-compatible']),
  model: z.string().regex(/^[a-zA-Z0-9_.:/-]{1,128}$/),
})
const selection = z.strictObject({ chatId: id.nullable(), speechId: id.nullable(), transcriptionId: id.nullable().optional() })
export const voiceOverridesSchema = z.partialRecord(terminalTypeSchema, selection.partial())
export const voiceSettingsInputSchema = selection.extend({
  revision: z.int().nonnegative(), overrides: voiceOverridesSchema.optional(),
})
export const voiceSettingsSchema = voiceSettingsInputSchema.extend({
  chats: z.array(voiceChatServiceSchema).max(65),
  speeches: z.array(voiceServiceSchema).max(33),
  transcriptions: z.array(voiceServiceSchema).max(32).optional(),
})
export const voiceProbeInputSchema = z.strictObject({ kind: z.enum(['chat', 'speech', 'transcription']), id })
export const voiceProbeResultSchema = z.strictObject({ reachable: z.boolean(), elapsedMs: z.int().nonnegative() })
export type VoiceSettings = z.infer<typeof voiceSettingsSchema>
export type VoiceSettingsInput = z.infer<typeof voiceSettingsInputSchema>
export type VoiceProbeInput = z.infer<typeof voiceProbeInputSchema>
export type VoiceProbeResult = z.infer<typeof voiceProbeResultSchema>
