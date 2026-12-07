import { and, eq, ne } from 'drizzle-orm'
import { paymentIntents, rentalOrders } from '../db/schema.js'
import type { Database } from '../db/client.js'
import { applyConfirmedPayment, auditDevice, deny, ok } from './service.js'
import type { connectionGate } from '../db/connection-gate.js'
import { NativeProtocol, matchesNativeOrder, type NativePaidEvidence } from '../wechat-pay/native-protocol.js'

// The caller shares the app connection gate for short DB operations only.
// Network I/O always happens outside that gate.
type Run = ReturnType<typeof connectionGate>
const direct: Run = async (_exclusive, operation) => operation()
type Intent = typeof paymentIntents.$inferSelect
function nativeOrder(intent: Intent, protocol: NativeProtocol) {
  if (intent.channel !== 'wechat_native' || !intent.outTradeNo ||
      intent.credentialVersion !== protocol.credentialVersion || !protocol.merchantMatches(intent.merchantAppId, intent.merchantId)) return null
  return { outTradeNo: intent.outTradeNo, amountCents: intent.amountCents }
}

async function findIntent(db: Database, intentId: string) {
  return (await db.select().from(paymentIntents).where(eq(paymentIntents.id, intentId)).limit(1))[0]
}

/** Reserve the one submission before I/O. A crash or timeout leaves uncertain;
 * subsequent work may query but never blindly submit a new merchant number.
 */
export async function submitNativeOrder(db: Database, protocol: NativeProtocol, intentId: string, run: Run = direct, retryMissing = false, maySubmit: () => Promise<boolean> = async () => true) {
  const reserved = await run(true, async () => {
    if (!await maySubmit()) return null
    return db.transaction(async tx => {
    const [intent] = await tx.select().from(paymentIntents).where(eq(paymentIntents.id, intentId)).limit(1)
    if (!intent || !nativeOrder(intent, protocol) || intent.state !== 'pending' || intent.closeRequestedAt !== null) return null
    const first = intent.providerState === 'prepared' && intent.submitAttempts === 0
    const retry = retryMissing && intent.providerState === 'uncertain' && intent.submitAttempts > 0 &&
      intent.submitAttempts < 3 && intent.submitNotifyUrl === protocol.notifyUrl
    if (!first && !retry) return null
    const [order] = await tx.select().from(rentalOrders).where(eq(rentalOrders.id, intent.orderId)).limit(1)
    if (!order || order.orderState !== 'open' || order.paymentState !== 'pending' || order.expiresAt <= Date.now()) return null
    const [changed] = await tx.update(paymentIntents).set({
      providerState: 'uncertain', submitAttempts: intent.submitAttempts + 1, submitNotifyUrl: protocol.notifyUrl,
    }).where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.providerState, intent.providerState!), eq(paymentIntents.state, 'pending'),
      eq(paymentIntents.submitAttempts, intent.submitAttempts))).returning()
    return changed ? { intent, order } : null
  }, { behavior: 'immediate' })
  })
  if (!reserved) return deny('order_not_payable')
  const order = nativeOrder(reserved.intent, protocol)!
  let result: Awaited<ReturnType<NativeProtocol['create']>>
  try {
    result = await protocol.create({ ...order, description: reserved.order.planName, expiresAt: reserved.order.expiresAt })
  } catch { return ok({ orderId: reserved.order.id }) }
  if (result.kind === 'code') {
    await run(true, () => db.transaction(async tx => {
      await tx.update(paymentIntents).set({ providerState: 'payable', codeUrl: result.codeUrl })
        .where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.providerState, 'uncertain'), eq(paymentIntents.state, 'pending')))
    }, { behavior: 'immediate' }))
  }
  return ok({ orderId: reserved.order.id })
}

async function acceptEvidence(db: Database, protocol: NativeProtocol, evidence: NativePaidEvidence, requestId: string, run: Run) {
  return run(true, () => db.transaction(async tx => {
    const [intent] = await tx.select().from(paymentIntents).where(eq(paymentIntents.outTradeNo, evidence.outTradeNo)).limit(1)
    if (!intent) return deny('not_found')
    const context = nativeOrder(intent, protocol)
    if (!context || !matchesNativeOrder(evidence, context)) return deny('payment_mismatch')
    const [order] = await tx.select().from(rentalOrders).where(eq(rentalOrders.id, intent.orderId)).limit(1)
    if (!order || evidence.paidAt < intent.createdAt - 1000 || evidence.paidAt > Date.now() + 300_000) return deny('payment_mismatch')
    const [duplicate] = await tx.select({ id: paymentIntents.id }).from(paymentIntents)
      .where(and(eq(paymentIntents.providerTransactionId, evidence.transactionId), ne(paymentIntents.id, intent.id))).limit(1)
    if (duplicate) return deny('payment_mismatch')
    // Transaction identity is common to callback and active query, preventing
    // either from issuing a second grant when they race.
    return applyConfirmedPayment(tx, order, intent, requestId, {
      paidAt: evidence.paidAt, eventKey: 'wechat:' + evidence.transactionId, transactionId: evidence.transactionId,
      grantAllowed: true,
    })
  }, { behavior: 'immediate' }))
}

export async function acceptNativeNotification(db: Database, protocol: NativeProtocol, raw: Buffer, headers: Headers, requestId: string, run: Run = direct) {
  const result = protocol.decodeNotification(raw, headers)
  if (!result) return deny('payment_mismatch')
  return acceptEvidence(db, protocol, result.evidence, requestId, run)
}

/** No local cancellation from a mere clock, HTTP close reply or timeout.
 * CLOSED must come from an authenticated query of the same merchant order.
 */
export async function reconcileNativeOrder(db: Database, protocol: NativeProtocol, intentId: string, requestId: string, close = false, run: Run = direct, allowRecovery = false, afterClose = false, maySubmit: () => Promise<boolean> = async () => true) {
  const intent = await run(false, () => findIntent(db, intentId))
  if (!intent) return deny('not_found')
  const order = nativeOrder(intent, protocol)
  if (!order) return deny('payment_mismatch')
  // 'prepared' is the only state that proves no outbound submit was reserved.
  // Expiring or cancelling it may close locally, atomically with the CAS.
  if (intent.providerState === 'prepared' && close) {
    return run(true, () => db.transaction(async tx => {
      const [changed] = await tx.update(paymentIntents).set({ state: 'cancelled', providerState: 'closed', codeUrl: null })
        .where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.providerState, 'prepared'), eq(paymentIntents.state, 'pending'))).returning()
      if (!changed) return deny('order_not_payable')
      const now = Date.now()
      const [row] = await tx.update(rentalOrders).set({ orderState: 'closed', closedAt: now, updatedAt: now })
        .where(and(eq(rentalOrders.id, intent.orderId), eq(rentalOrders.orderState, 'open'), eq(rentalOrders.paymentState, 'pending'))).returning()
      if (!row) throw new Error('Prepared payment order is inconsistent')
      await auditDevice(tx, 'rental_order.cancel', 'rental_order', row.id, row.deviceId, requestId, now)
      return ok({ orderId: row.id })
    }, { behavior: 'immediate' }))
  }
  if (intent.state !== 'pending' || intent.providerState === 'prepared') return ok({ orderId: intent.orderId })
  // Once requested, cancellation is durable. Never reissue its QR or
  // re-submit the merchant order even when the close request times out.
  close = close || intent.closeRequestedAt !== null
  if (close) {
    await run(true, () => db.transaction(async tx => {
      await tx.update(paymentIntents).set({ providerState: 'uncertain', codeUrl: null, closeRequestedAt: intent.closeRequestedAt ?? Date.now() })
        .where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.state, 'pending')))
    }, { behavior: 'immediate' }))
  }
  const result = await protocol.query(order)
  if (result.kind === 'not_found') {
    // A verified 404 is evidence for bounded same-number recovery only;
    // it is NOT proof that a previously submitted payment is terminal.
    if (!close && allowRecovery && intent.providerState === 'uncertain' &&
        intent.submitNotifyUrl === protocol.notifyUrl && intent.submitAttempts > 0 && intent.submitAttempts < 3 &&
        intent.expiresAt > Date.now()) return submitNativeOrder(db, protocol, intentId, run, true, maySubmit)
    return deny('payment_status_uncertain')
  }
  if (result.kind === 'uncertain') return deny('payment_status_uncertain')
  if (result.kind === 'paid') return acceptEvidence(db, protocol, result.evidence, requestId, run)
  if (result.kind === 'closed') return run(true, () => db.transaction(async tx => {
    const [current] = await tx.select().from(paymentIntents).where(eq(paymentIntents.id, intentId)).limit(1)
    if (!current || current.state !== 'pending') return ok({ orderId: intent.orderId })
    const now = Date.now()
    await tx.update(paymentIntents).set({ state: 'cancelled', providerState: 'closed', codeUrl: null }).where(eq(paymentIntents.id, intentId))
    await tx.update(rentalOrders).set({ orderState: 'closed', closedAt: now, updatedAt: now })
      .where(and(eq(rentalOrders.id, intent.orderId), eq(rentalOrders.orderState, 'open'), eq(rentalOrders.paymentState, 'pending')))
    await auditDevice(tx, 'rental_order.cancel', 'rental_order', intent.orderId, (await tx.select({ deviceId: rentalOrders.deviceId }).from(rentalOrders).where(eq(rentalOrders.id, intent.orderId)).limit(1))[0]!.deviceId, requestId, now)
    return ok({ orderId: intent.orderId })
  }, { behavior: 'immediate' }))
  if (close && !afterClose && result.kind === 'pending' && result.state === 'NOTPAY' && intent.state === 'pending') {
    await protocol.requestClose(order)
    // Exactly one close request per invocation; a signed subsequent query
    // may prove closure or payment. Do not recurse into another close attempt.
    return reconcileNativeOrder(db, protocol, intentId, requestId, false, run, false, true)
  }
  return ok({ orderId: intent.orderId })
}
