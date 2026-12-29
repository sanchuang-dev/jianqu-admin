import { z } from 'zod'
export const healthSchema = z.object({ status: z.literal('ok'), database: z.literal('ready') })
export type Health = z.infer<typeof healthSchema>
export * from './errors.js'
export * from './runtime.js'
export * from './identity.js'
export * from './sos.js'
export * from './mini-drill.js'
export * from './mini-profile.js'
export * from './audit.js'
export * from './devices.js'
export * from './voice.js'
export * from './voice-grant.js'
export * from './llm.js'
export * from './voice-usage.js'
export * from './voice-settings.js'
export * from './app-ops.js'
export * from './app-ops-task.js'
export * from './rental.js'
export const recordInputSchema = z.object({ title: z.string().trim().min(1).max(160), description: z.string().max(2000) }).strict()
export const recordSchema = recordInputSchema.extend({ id: z.uuid(), createdAt: z.number().int(), updatedAt: z.number().int() })
export const recordListSchema = z.object({ rows: z.array(recordSchema), total: z.number().int().nonnegative() })
export const listQuerySchema = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) }).strict()
export type RecordInput = z.infer<typeof recordInputSchema>

export * from './payment-channel.js'

export * from './payment-diagnosis.js'

export * from './payment-runtime.js'
export * from './compute.js'
export * from './compute-admin.js'
