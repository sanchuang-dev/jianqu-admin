import { z } from 'zod'

export const voiceGrantActionSchema = z.enum(['open', 'renew', 'permanent', 'pause', 'resume', 'reset'])
export const voiceGrantLabels = {
  open: '开通语音', renew: '续期', permanent: '永久授权', pause: '暂停语音', resume: '恢复语音', reset: '仅随租约',
} as const

const version = {
  deviceId: z.uuid(),
  deviceRevision: z.int().positive(),
  revision: z.int().nonnegative(),
}
export const voiceGrantDays = z.int().min(1).max(3650)
export const voiceGrantInputSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...version, action: z.enum(['open', 'renew']), days: voiceGrantDays }),
  z.strictObject({ ...version, action: z.enum(['permanent', 'pause', 'resume', 'reset']) }),
])
export const voiceGrantSchema = z.strictObject({
  ...version,
  mode: z.enum(['lease', 'timed', 'permanent']),
  paused: z.boolean(),
  expiresAt: z.int().positive().nullable(),
  leaseExpiresAt: z.int().positive().nullable(),
  serverTime: z.int().positive(),
  authorized: z.boolean(),
  servicesConfigured: z.boolean(),
}).refine(v => (v.mode === 'timed') === (v.expiresAt !== null))

export type VoiceGrant = z.infer<typeof voiceGrantSchema>
export type VoiceGrantInput = z.infer<typeof voiceGrantInputSchema>
