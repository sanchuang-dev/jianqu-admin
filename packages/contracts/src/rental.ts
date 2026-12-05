import { z } from 'zod'

const epoch = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const amountCents = z.number().int().positive().max(100_000_000)

export const rentalPlanStatusSchema = z.enum(['draft', 'published', 'retired'])
export const rentalPlanTermMonthsSchema = z.number().int().min(1).max(24)
export const rentalPlanCodeSchema = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).transform(value => value.toUpperCase())
const rentalPlanName = z.string().trim().min(1).max(120)

export const rentalPlanCreateSchema = z.object({
  code: rentalPlanCodeSchema,
  name: rentalPlanName,
  termMonths: rentalPlanTermMonthsSchema,
  amountCents,
}).strict()
export const rentalPlanEditSchema = z.object({
  name: rentalPlanName,
  termMonths: rentalPlanTermMonthsSchema,
  amountCents,
}).strict()
export const rentalPlanStatusInputSchema = z.object({ status: z.enum(['published', 'retired']) }).strict()

export const rentalPlanSchema = z.object({
  planId: z.uuid(),
  code: z.string().regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/),
  name: z.string().min(1).max(120),
  termMonths: rentalPlanTermMonthsSchema,
  amountCents: amountCents,
  currency: z.literal('CNY'),
  status: rentalPlanStatusSchema,
  version: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  testOnly: z.boolean(),
  createdAt: epoch,
  updatedAt: epoch,
}).strict()

export const rentalPlanListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(160).optional(),
  status: rentalPlanStatusSchema.optional(),
}).strict()
export const rentalPlanListSchema = z.object({ rows: z.array(rentalPlanSchema), total: z.number().int().nonnegative() }).strict()
export const rentalPlanPublicSchema = rentalPlanSchema.omit({ status: true, createdAt: true, updatedAt: true })
export const rentalPlanPublicListSchema = z.object({ plans: z.array(rentalPlanPublicSchema) }).strict()

export const rentalOrderStateSchema = z.enum(['open', 'cancelled', 'closed'])
export const rentalPaymentStateSchema = z.enum(['pending', 'paid'])
export const rentalFulfillmentStateSchema = z.enum(['pending', 'fulfilled', 'failed'])
export const paymentChannelSchema = z.enum(['simulated_test', 'wechat_native'])
export const paymentIntentStateSchema = z.enum(['pending', 'succeeded', 'cancelled'])

export const rentalOrderCreateSchema = z.object({
  planId: z.uuid(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/),
}).strict()

const paymentCommon = {
  intentId: z.uuid(),
  state: paymentIntentStateSchema,
  expiresAt: epoch,
  succeededAt: epoch.nullable(),
}
export const rentalPaymentSchema = z.discriminatedUnion('channel', [
  z.object({ ...paymentCommon, channel: z.literal('simulated_test'), simulated: z.literal(true), codeUrl: z.null() }).strict(),
  z.object({ ...paymentCommon, channel: z.literal('wechat_native'), simulated: z.literal(false),
    codeUrl: z.string().max(2048).regex(/^weixin:\/\/wxpay\/bizpayurl\?[^\s]+$/).nullable(),
    providerState: z.enum(['prepared','uncertain','payable','closed','paid']),
  }).strict(),
])

export const rentalLeaseSchema = z.object({
  leaseId: z.uuid(),
  orderId: z.uuid(),
  startsAt: epoch,
  endsAt: epoch,
  termMonths: rentalPlanTermMonthsSchema,
  termPolicy: z.enum(['test_30_day_month', 'fixed_30_day_month']),
  createdAt: epoch,
}).strict()

export const deviceRentalLeaseSchema = rentalLeaseSchema.extend({
  deviceId: z.uuid(),
  deviceAssetCode: z.string(),
  deviceDisplayName: z.string(),
  state: z.enum(['active', 'expired']),
}).strict()

export const rentalOrderSchema = z.object({
  orderId: z.uuid(),
  deviceId: z.uuid(),
  deviceAssetCode: z.string(),
  deviceDisplayName: z.string(),
  planId: z.uuid(),
  planName: z.string(),
  planVersion: z.number().int().positive(),
  termMonths: rentalPlanTermMonthsSchema,
  amountCents: amountCents,
  currency: z.literal('CNY'),
  orderState: rentalOrderStateSchema,
  paymentState: rentalPaymentStateSchema,
  fulfillmentState: rentalFulfillmentStateSchema,
  expiresAt: epoch,
  createdAt: epoch,
  updatedAt: epoch,
  paidAt: epoch.nullable(),
  fulfilledAt: epoch.nullable(),
  closedAt: epoch.nullable(),
  lease: rentalLeaseSchema.nullable(),
  payment: rentalPaymentSchema.nullable(),
}).strict()

export const rentalOrderListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(160).optional(),
  orderState: rentalOrderStateSchema.optional(),
  paymentState: rentalPaymentStateSchema.optional(),
  fulfillmentState: rentalFulfillmentStateSchema.optional(),
}).strict()
export const rentalOrderListSchema = z.object({ rows: z.array(rentalOrderSchema), total: z.number().int().nonnegative() }).strict()

export const rentalLeaseListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(160).optional(),
  state: z.enum(['active', 'expired']).optional(),
}).strict()
export const rentalLeaseListSchema = z.object({ rows: z.array(deviceRentalLeaseSchema), total: z.number().int().nonnegative() }).strict()

export type RentalPlan = z.infer<typeof rentalPlanSchema>
export type RentalPlanPublic = z.infer<typeof rentalPlanPublicSchema>
export type RentalPlanStatus = z.infer<typeof rentalPlanStatusSchema>
export type RentalPlanCreate = z.input<typeof rentalPlanCreateSchema>
export type RentalPlanEdit = z.infer<typeof rentalPlanEditSchema>
export type RentalPlanListQuery = z.infer<typeof rentalPlanListQuerySchema>
export type RentalOrder = z.infer<typeof rentalOrderSchema>
export type RentalOrderState = z.infer<typeof rentalOrderStateSchema>
export type RentalPaymentState = z.infer<typeof rentalPaymentStateSchema>
export type RentalFulfillmentState = z.infer<typeof rentalFulfillmentStateSchema>
export type RentalOrderListQuery = z.infer<typeof rentalOrderListQuerySchema>
export type RentalLease = z.infer<typeof deviceRentalLeaseSchema>
export type RentalLeaseListQuery = z.infer<typeof rentalLeaseListQuerySchema>
export type PaymentChannel = z.infer<typeof paymentChannelSchema>

export const nativeReconcileInputSchema = z.object({ close: z.boolean() }).strict()
