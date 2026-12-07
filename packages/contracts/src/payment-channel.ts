import { z } from 'zod'

const pem = z.string().min(1).max(4096)
export const merchantCandidateInputSchema = z.object({
  baseVersion: z.uuid().nullable(),
  mchid: z.string().regex(/^[0-9]{6,32}$/),
  appId: z.string().regex(/^wx[A-Za-z0-9]{1,64}$/),
  merchantCertificate: pem.optional(),
  merchantPrivateKey: pem.optional(),
  apiV3Key: z.string().regex(/^[!-~]{32}$/).optional(),
  trustMode: z.enum(['public_key', 'platform_certificate']),
  trustId: z.string().regex(/^PUB_KEY_ID_[A-Za-z0-9_]{1,100}$/).optional(),
  trustPem: pem.optional(),
}).strict()
export const merchantCandidateMetadataSchema = z.object({
  version: z.uuid(),
  mchid: z.string(),
  appId: z.string(),
  merchantSerial: z.string(),
  merchantValidUntil: z.number().int(),
  trustMode: z.enum(['public_key', 'platform_certificate']),
  trustId: z.string(),
  trustValidUntil: z.number().int().nullable(),
  savedAt: z.number().int(),
}).strict()
export const paymentChannelStatusSchema = z.object({
  environment: z.enum(['TEST', 'PROD']).nullable(),
  storage: z.enum(['ready', 'unavailable']),
  simulated: z.boolean(),
  nativeConfigured: z.boolean(),
  nativeEnabled: z.boolean(),
  notifyUrl: z.string().nullable(),
  candidate: merchantCandidateMetadataSchema.nullable(),
}).strict()
export type MerchantCandidateInput = z.infer<typeof merchantCandidateInputSchema>
export type MerchantCandidateMetadata = z.infer<typeof merchantCandidateMetadataSchema>
export type PaymentChannelStatus = z.infer<typeof paymentChannelStatusSchema>
