import { z } from 'zod'
import { voiceChatServiceSchema } from './voice-settings.js'

// Store one canonical API base, never a caller-selected request URL or credential in the URL.
const baseUrl = z.string().trim().max(512).regex(/^https:\/\/[a-zA-Z0-9.-]+(?::443)?(?:\/[A-Za-z0-9._~-]+)*\/?$/)
  .refine(value => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(url.hostname)
      && !/\.(?:local|internal|localhost)$/.test(url.hostname) && !/\/\.{1,2}(?:\/|$)/.test(value)
      && !/\/chat\/completions\/?$/.test(value)
  }).transform(value => new URL(value).href.replace(/\/$/, ''))

const model = voiceChatServiceSchema.pick({ label: true, model: true }).extend({ baseUrl })
export const llmCreateSchema = model.extend({ apiKey: z.string().min(1).max(2048).regex(/^[!-~]+$/) })
export const llmIdSchema = z.uuid()
export const llmEntrySchema = model.extend({
  id: llmIdSchema, verifiedAt: z.int().positive().nullable(), inUse: z.boolean(),
})
export const llmListSchema = z.strictObject({ enabled: z.boolean(), models: z.array(llmEntrySchema).max(32) })
export const llmTrySchema = z.strictObject({ text: z.string().trim().min(1).max(300) })
export const llmResultSchema = z.strictObject({
  answer: z.string().min(1).max(600), elapsedMs: z.int().nonnegative(),
  usage: z.strictObject({ inputTokens: z.int().nonnegative(), outputTokens: z.int().nonnegative() }).nullable(),
})
export const llmWrittenSchema = z.strictObject({ id: llmIdSchema })
export type LlmCreate = z.infer<typeof llmCreateSchema>
export type LlmEntry = z.infer<typeof llmEntrySchema>
export type LlmResult = z.infer<typeof llmResultSchema>
