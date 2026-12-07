import { randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import {
  auditEventSchema, rentalOrderSchema, type AuditAction, type PaymentChannel,
  type RentalOrder, type ServerErrorCode,
} from '@starter/contracts'
import { auditEvents, devices, leaseGrants, paymentEvents, paymentIntents, rentalLeases, rentalOrders, rentalPlans } from '../db/schema.js'
import type { Database } from '../db/client.js'
import type { Config } from '../config.js'
import { actorGuard, type VerifiedSession } from '../auth/session.js'
import { stableNativeTradeNo } from '../wechat-pay/native-protocol.js'

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0]
export type Result<T> = { ok: true; value: T } | { ok: false; code: ServerErrorCode }
export const ok = <T>(value: T) => ({ ok: true, value } as const)
export const deny = (code: ServerErrorCode) => ({ ok: false, code } as const)

/** Both approved fixed-month policies use an exact 30×24h duration; historical TEST identity remains distinct. */
export const FIXED_MONTH_MS = 30 * 24 * 60 * 60 * 1000
export const TEST_TERM_POLICY = 'test_30_day_month' as const
export const COMMERCIAL_TERM_POLICY = 'fixed_30_day_month' as const

export type PaymentChannelAdapter = {
  channel: PaymentChannel
  create(order: { orderId: string; amountCents: number; currency: 'CNY'; expiresAt: number }): { codeUrl: null; expiresAt: number }
}

/** The simulated channel is a server-side provider substitute. It never exists in PROD. */
export function paymentChannel(config: Config): PaymentChannelAdapter | null {
  if (!config.rentalTestSimulated || config.deviceBinding?.environment !== 'TEST') return null
  return {
    channel: 'simulated_test',
    create: order => ({ codeUrl: null, expiresAt: order.expiresAt }),
  }
}

type OrderRow = typeof rentalOrders.$inferSelect
type IntentRow = typeof paymentIntents.$inferSelect
type LeaseRow = typeof rentalLeases.$inferSelect

export function orderView(row: OrderRow, device: { assetCode: string; displayName: string }, lease: LeaseRow | undefined, intent: IntentRow | undefined): RentalOrder {
  return rentalOrderSchema.parse({
    orderId: row.id, deviceId: row.deviceId, deviceAssetCode: device.assetCode, deviceDisplayName: device.displayName,
    planId: row.planId, planName: row.planName, planVersion: row.planVersion, termMonths: row.termMonths,
    amountCents: row.amountCents, currency: row.currency,
    orderState: row.orderState, paymentState: row.paymentState, fulfillmentState: row.fulfillmentState,
    expiresAt: row.expiresAt, createdAt: row.createdAt, updatedAt: row.updatedAt,
    paidAt: row.paidAt, fulfilledAt: row.fulfilledAt, closedAt: row.closedAt,
    lease: lease ? { leaseId: lease.id, orderId: lease.orderId, startsAt: lease.startsAt, endsAt: lease.endsAt, termMonths: lease.termMonths, termPolicy: lease.termPolicy, createdAt: lease.createdAt } : null,
    payment: intent ? {
      intentId: intent.id, state: intent.state, expiresAt: intent.expiresAt, succeededAt: intent.succeededAt,
      ...(intent.channel === 'simulated_test'
        ? { channel: 'simulated_test', simulated: true, codeUrl: null }
        : { channel: 'wechat_native', simulated: false, providerState: intent.providerState,
            codeUrl: intent.providerState === 'payable' && row.orderState === 'open' && row.expiresAt > Date.now() ? intent.codeUrl : null }),
    } : null,
  })
}

export async function latestIntent(db: Database | Tx, orderId: string) {
  const rows = await db.select().from(paymentIntents).where(eq(paymentIntents.orderId, orderId)).orderBy(sql`${paymentIntents.createdAt} desc, ${paymentIntents.id} desc`).limit(1)
  return rows[0]
}

export async function orderForDevice(db: Database, orderId: string, deviceId: string) {
  const [row] = await db.select().from(rentalOrders).where(and(eq(rentalOrders.id, orderId), eq(rentalOrders.deviceId, deviceId))).limit(1)
  return row
}

export async function deviceOrderView(db: Database, row: OrderRow, device: { assetCode: string; displayName: string }) {
  const [lease] = await db.select().from(rentalLeases).where(eq(rentalLeases.orderId, row.id)).limit(1)
  return orderView(row, device, lease, await latestIntent(db, row.id))
}

export async function auditDevice(tx: Tx, action: AuditAction, resourceType: 'rental_order' | 'lease', resourceId: string, deviceId: string, requestId: string, now: number) {
  const event = auditEventSchema.parse({
    id: randomUUID(), occurredAt: now, actorId: deviceId, actorUsername: null, actorRole: null,
    action, resourceType, resourceId, outcome: 'success', errorCode: null, requestId, details: {},
  })
  await tx.insert(auditEvents).values({ ...event, details: '{}' })
}

async function bumpDevice(tx: Tx, deviceId: string, now: number) {
  const changed = await tx.update(devices).set({ revision: sql`${devices.revision}+1`, updatedAt: sql`max(${devices.updatedAt},${now})` })
    .where(and(eq(devices.id, deviceId), sql`${devices.revision}<9007199254740991`)).returning({ id: devices.id })
  if (changed.length !== 1) throw new Error('Device revision exhausted or missing')
}

async function closeExpired(db: Database, row: OrderRow, now: number) {
  if (row.orderState !== 'open' || row.paymentState === 'paid' || now < row.expiresAt) return row
  return db.transaction(async tx => {
    const intent = await latestIntent(tx, row.id)
    if (intent?.channel === 'wechat_native') return row // Requires verified provider close, not local time alone.
    const next = await tx.update(rentalOrders).set({ orderState: 'closed', closedAt: now, updatedAt: now })
      .where(and(eq(rentalOrders.id, row.id), eq(rentalOrders.orderState, 'open'), eq(rentalOrders.paymentState, 'pending'))).returning()
    if (next[0]) await tx.update(paymentIntents).set({ state: 'cancelled' }).where(and(eq(paymentIntents.orderId, row.id), eq(paymentIntents.state, 'pending')))
    return next[0] ?? row
  }, { behavior: 'immediate' })
}

export async function readDeviceOrder(db: Database, orderId: string, deviceId: string, device: { assetCode: string; displayName: string }) {
  const row = await orderForDevice(db, orderId, deviceId)
  if (!row) return null
  return deviceOrderView(db, await closeExpired(db, row, Date.now()), device)
}

export async function createDeviceOrder(
  db: Database, config: Config, deviceId: string, input: { planId: string; idempotencyKey: string }, requestId: string,
): Promise<Result<{ orderId: string; created: boolean }>> {
  const channel = paymentChannel(config)
  if (!channel) return deny('payment_channel_disabled')
  return prepareOrder(db, config, deviceId, input, requestId, { channel: 'simulated_test' })
}

type PrepareChannel = { channel: 'simulated_test' } | { channel: 'wechat_native'; appId: string; mchid: string; credentialVersion?: string | null }

/** Internal preparation only; no network calls while holding a write transaction.
 * Native is not exposed by any runtime route until funding and term policy gates
 * are established. The adapter must always recover using the persisted number.
 */
export async function prepareOrder(
  db: Database, config: Config, deviceId: string, input: { planId: string; idempotencyKey: string }, requestId: string,
  channel: PrepareChannel,
): Promise<Result<{ orderId: string; created: boolean }>> {
  return db.transaction(async tx => {
    const existing = await tx.select({ id: rentalOrders.id, planId: rentalOrders.planId }).from(rentalOrders)
      .where(and(eq(rentalOrders.deviceId, deviceId), eq(rentalOrders.idempotencyKey, input.idempotencyKey))).limit(1)
    if (existing[0]) {
      const intent = await latestIntent(tx, existing[0].id)
      const sameMerchant = channel.channel === 'simulated_test' || (intent?.merchantAppId === channel.appId && intent?.merchantId === channel.mchid)
      return existing[0].planId === input.planId && intent?.channel === channel.channel && sameMerchant
        ? ok({ orderId: existing[0].id, created: false }) : deny('conflict')
    }
    // Never mint a fresh merchant order while an earlier Native intent can
    // still receive money, even when its local payment deadline has passed.
    if (channel.channel === 'wechat_native') {
      const [pending] = await tx.select({ id: paymentIntents.id }).from(paymentIntents)
        .innerJoin(rentalOrders, eq(paymentIntents.orderId, rentalOrders.id))
        .where(and(eq(rentalOrders.deviceId, deviceId), eq(paymentIntents.channel, 'wechat_native'), eq(paymentIntents.state, 'pending'))).limit(1)
      if (pending) return deny('order_not_payable')
    }
    const [plan] = await tx.select().from(rentalPlans).where(and(eq(rentalPlans.id, input.planId), eq(rentalPlans.status, 'published'))).limit(1)
    if (!plan || (channel.channel === 'wechat_native' && config.deviceBinding?.environment === 'PROD' && plan.testOnly)) return deny('plan_unavailable')
    const now = Date.now(), id = randomUUID(), expiresAt = now + config.rentalOrderTtlMs
    const order = {
      id, deviceId, planId: plan.id, planVersion: plan.version, planName: plan.name, termMonths: plan.termMonths,
      amountCents: plan.amountCents, currency: 'CNY' as const, idempotencyKey: input.idempotencyKey,
      orderState: 'open' as const, paymentState: 'pending' as const, fulfillmentState: 'pending' as const,
      expiresAt, createdAt: now, updatedAt: now, paidAt: null, fulfilledAt: null, closedAt: null,
    }
    await tx.insert(rentalOrders).values(order)
    const intentId = randomUUID()
    await tx.insert(paymentIntents).values({
      id: intentId, orderId: id, channel: channel.channel, amountCents: plan.amountCents,
      currency: 'CNY', state: 'pending', codeUrl: null, createdAt: now, expiresAt, succeededAt: null,
      ...(channel.channel === 'wechat_native' ? {
        merchantAppId: channel.appId, merchantId: channel.mchid, credentialVersion: channel.credentialVersion ?? null, outTradeNo: stableNativeTradeNo(intentId), providerState: 'prepared' as const,
      } : {}),
    })
    await auditDevice(tx, 'rental_order.create', 'rental_order', id, deviceId, requestId, now)
    return ok({ orderId: id, created: true })
  }, { behavior: 'immediate' })
}

export async function cancelDeviceOrder(
  db: Database, deviceId: string, orderId: string, requestId: string,
): Promise<Result<{ orderId: string }>> {
  return db.transaction(async tx => {
    const [row] = await tx.select().from(rentalOrders).where(and(eq(rentalOrders.id, orderId), eq(rentalOrders.deviceId, deviceId))).limit(1)
    if (!row) return deny('not_found')
    if (row.orderState === 'cancelled') return ok({ orderId })
    if (row.orderState !== 'open' || row.paymentState === 'paid') return deny('order_not_payable')
    if ((await latestIntent(tx, orderId))?.channel === 'wechat_native') return deny('order_not_payable')
    const now = Date.now()
    const [changed] = await tx.update(rentalOrders).set({ orderState: 'cancelled', updatedAt: now })
      .where(and(eq(rentalOrders.id, orderId), eq(rentalOrders.orderState, 'open'), eq(rentalOrders.paymentState, 'pending'))).returning()
    if (!changed) return deny('conflict')
    await tx.update(paymentIntents).set({ state: 'cancelled' }).where(and(eq(paymentIntents.orderId, orderId), eq(paymentIntents.state, 'pending')))
    await auditDevice(tx, 'rental_order.cancel', 'rental_order', orderId, deviceId, requestId, now)
    return ok({ orderId })
  }, { behavior: 'immediate' })
}

/** One trusted confirmation path for simulated TEST settlements and, later, real channels. */
export async function settlePayment(
  db: Database, config: Config, deviceId: string, intentId: string, requestId: string,
): Promise<Result<{ orderId: string }>> {
  if (!paymentChannel(config)) return deny('payment_channel_disabled')
  return db.transaction(async tx => {
    const [intent] = await tx.select().from(paymentIntents).where(eq(paymentIntents.id, intentId)).limit(1)
    if (!intent || intent.channel !== 'simulated_test') return deny('not_found')
    const [order] = await tx.select().from(rentalOrders).where(and(eq(rentalOrders.id, intent.orderId), eq(rentalOrders.deviceId, deviceId))).limit(1)
    if (!order) return deny('not_found')
    if (intent.amountCents !== order.amountCents || intent.currency !== order.currency) {
      await recordEvent(tx, intent.id, 'mismatch', intent.amountCents)
      return deny('payment_mismatch')
    }
    if (intent.state === 'succeeded') return ok({ orderId: order.id })
    return applyConfirmedPayment(tx, order, intent, requestId, { paidAt: Date.now(), eventKey: 'simulated:' + intent.id, grantAllowed: true })
  }, { behavior: 'immediate' })
}

/** Internal confirmed-payment transaction shared by the simulated and Native channels.
 * Native evidence is bound to a verified merchant transaction before entry.
 */
export async function applyConfirmedPayment(tx: Tx, order: OrderRow, intent: IntentRow, requestId: string,
  proof: { paidAt: number; eventKey: string; grantAllowed: boolean; transactionId?: string },
): Promise<Result<{ orderId: string }>> {
  const { paidAt, eventKey, grantAllowed, transactionId } = proof
  const now = Math.max(Date.now(), paidAt)
  const deviceId = order.deviceId
  if (intent.orderId !== order.id || intent.amountCents !== order.amountCents || intent.currency !== order.currency) return deny('payment_mismatch')
  if (intent.channel === 'wechat_native' && !transactionId) return deny('payment_channel_disabled')
  if (intent.channel === 'simulated_test' && transactionId) return deny('payment_mismatch')
  if (intent.state === 'succeeded') return intent.channel === 'simulated_test' || intent.providerTransactionId === transactionId
    ? ok({ orderId: order.id }) : deny('payment_mismatch')
  const late = order.orderState === 'cancelled' || order.orderState === 'closed' || paidAt >= order.expiresAt
  const inserted = await recordEvent(tx, intent.id, late ? 'late' : 'confirmed', intent.amountCents, eventKey)
  if (!inserted) return ok({ orderId: order.id })
  await tx.update(paymentIntents).set({ state: 'succeeded', succeededAt: paidAt, ...(transactionId ? { providerState: 'paid' as const, providerTransactionId: transactionId, codeUrl: null } : {}) }).where(eq(paymentIntents.id, intent.id))
  const base = { paymentState: 'paid' as const, paidAt, updatedAt: now }
  if (late || !grantAllowed) {
    await tx.update(rentalOrders).set({
      ...base, fulfillmentState: 'failed',
      ...(order.orderState === 'open' ? { orderState: 'closed' as const, closedAt: now } : {}),
    }).where(eq(rentalOrders.id, order.id))
    await auditDevice(tx, 'rental_order.payment', 'rental_order', order.id, deviceId, requestId, now)
    return ok({ orderId: order.id })
  }
  const [latest] = await tx.select({ end: sql<number | null>`max(${rentalLeases.endsAt})` }).from(rentalLeases).where(eq(rentalLeases.deviceId, deviceId))
  const startsAt = Math.max(now, latest?.end ?? 0)
  const endsAt = startsAt + order.termMonths * FIXED_MONTH_MS
  const leaseId = randomUUID()
  await tx.insert(rentalLeases).values({
    id: leaseId, deviceId, orderId: order.id, startsAt, endsAt,
    termMonths: order.termMonths, termPolicy: intent.channel === 'wechat_native' ? COMMERCIAL_TERM_POLICY : TEST_TERM_POLICY, createdAt: now,
  })
  await tx.insert(leaseGrants).values({ id: randomUUID(), leaseId, orderId: order.id, deviceId, createdAt: now })
  await tx.update(rentalOrders).set({ ...base, orderState: 'closed', fulfillmentState: 'fulfilled', fulfilledAt: now, closedAt: now })
    .where(eq(rentalOrders.id, order.id))
  await bumpDevice(tx, deviceId, now)
  await auditDevice(tx, 'rental_order.payment', 'rental_order', order.id, deviceId, requestId, now)
  await auditDevice(tx, 'rental_order.fulfill', 'lease', leaseId, deviceId, requestId, now)
  return ok({ orderId: order.id })
}

async function recordEvent(tx: Tx, intentId: string, outcome: 'confirmed' | 'late' | 'mismatch', amountCents: number, eventKey = 'simulated:' + intentId) {
  try {
    await tx.insert(paymentEvents).values({ id: randomUUID(), intentId, eventKey, amountCents, outcome, createdAt: Date.now() })
    return true
  } catch (error) {
    for (let e = error, i = 0; e instanceof Error && i < 5; e = e.cause, i++) {
      if (e.message.includes('UNIQUE constraint failed: payment_events.intent_id, payment_events.event_key')) return false
    }
    throw error
  }
}

export async function closeAdminOrder(
  db: Database, actor: VerifiedSession, orderId: string, requestId: string,
): Promise<Result<{ orderId: string }>> {
  return db.transaction(async tx => {
    if (!await authorize(tx, actor)) return deny('forbidden')
    const [row] = await tx.select().from(rentalOrders).where(eq(rentalOrders.id, orderId)).limit(1)
    if (!row) return deny('not_found')
    if (row.paymentState === 'paid') return deny('order_not_payable')
    if (row.orderState === 'closed') return ok({ orderId })
    if (row.orderState === 'cancelled') return deny('order_not_payable')
    if ((await latestIntent(tx, orderId))?.channel === 'wechat_native') return deny('order_not_payable')
    const now = Date.now()
    await tx.update(rentalOrders).set({ orderState: 'closed', closedAt: now, updatedAt: now }).where(eq(rentalOrders.id, orderId))
    await tx.update(paymentIntents).set({ state: 'cancelled' }).where(and(eq(paymentIntents.orderId, orderId), eq(paymentIntents.state, 'pending')))
    await auditStaff(tx, 'rental_order.close', 'rental_order', orderId, actor, requestId, now)
    return ok({ orderId })
  }, { behavior: 'immediate' })
}

export async function authorize(tx: Tx, actor: VerifiedSession) {
  return actor.user.role === 'admin' && (await tx.get<{ allowed: number }>(sql`select case when ${actorGuard(actor)} then 1 else 0 end as allowed`))?.allowed === 1
}

async function auditStaff(tx: Tx, action: AuditAction, resourceType: 'rental_order', resourceId: string, actor: VerifiedSession, requestId: string, now: number) {
  const event = auditEventSchema.parse({
    id: randomUUID(), occurredAt: now, actorId: actor.user.id, actorUsername: actor.user.username, actorRole: actor.user.role,
    action, resourceType, resourceId, outcome: 'success', errorCode: null, requestId, details: {},
  })
  await tx.insert(auditEvents).values({ ...event, details: '{}' })
}
