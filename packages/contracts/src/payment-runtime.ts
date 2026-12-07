import { z } from 'zod'
export const paymentRuntimeSchema = z.object({
  mode: z.enum(['disabled','legacy','managed']),
  deploymentAllowed: z.boolean(),
  activeVersion: z.uuid().nullable(),
  activeMerchant: z.object({ mchid:z.string(), appId:z.string() }).nullable(),
  revision: z.number().int().nonnegative(),
  accepting: z.boolean(),
  requestedEnabled: z.boolean(),
  pending: z.number().int().nonnegative(),
  candidateVersion: z.uuid().nullable(),
  activationBlock: z.enum(['deployment','no_candidate','storage','local_invalid','diagnosis_required','legacy_orders','merchant_changed','pending_orders','history_limit']).nullable(),
}).strict()
export const paymentRuntimeActionSchema = z.discriminatedUnion('action',[
  z.object({action:z.literal('activate'),version:z.uuid(),revision:z.number().int().nonnegative(),confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal('pause'),revision:z.number().int().nonnegative(),confirmed:z.literal(true)}).strict(),
])
export type PaymentRuntime = z.infer<typeof paymentRuntimeSchema>
export type PaymentRuntimeAction = z.infer<typeof paymentRuntimeActionSchema>
