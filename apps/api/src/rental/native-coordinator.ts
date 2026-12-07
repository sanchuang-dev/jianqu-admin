import { randomUUID } from 'node:crypto'
import { and, asc, eq, gt, or } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import type { connectionGate } from '../db/connection-gate.js'
import { paymentIntents } from '../db/schema.js'
import type { ChannelRuntime } from '../wechat-pay/channel-runtime.js'
import { reconcileNativeOrder, submitNativeOrder } from './native-payment.js'
import { deny } from './service.js'

type Run = ReturnType<typeof connectionGate>

/** Shared across device requests, manual reconciliation and the periodic sweep. */
export function nativeCoordinator(db: Database, runtime: ChannelRuntime, run: Run) {
  const active = new Set<string>()
  async function exclusive<T>(id: string, operation: () => Promise<T>) {
    if (active.has(id)) return deny('payment_status_uncertain')
    active.add(id)
    try { return await operation() } finally { active.delete(id) }
  }
  let cursor: { createdAt: number; id: string } | undefined
  let sweeping = false
  let stopped = false
  async function sweep() {
    if (stopped || sweeping) return
    sweeping = true
    try {
      const after = cursor
      const rows = await run(false, () => db.select({ id: paymentIntents.id, createdAt: paymentIntents.createdAt, expiresAt: paymentIntents.expiresAt })
        .from(paymentIntents).where(and(eq(paymentIntents.channel, 'wechat_native'), eq(paymentIntents.state, 'pending'),
          after ? or(gt(paymentIntents.createdAt, after.createdAt), and(eq(paymentIntents.createdAt, after.createdAt), gt(paymentIntents.id, after.id))) : undefined))
        .orderBy(asc(paymentIntents.createdAt), asc(paymentIntents.id)).limit(10))
      for (const row of rows) {
        if (stopped) break
        cursor = row
        try {
          const result = await reconcile(row.id, randomUUID(), row.expiresAt <= Date.now())
          if (!result.ok) process.stderr.write(JSON.stringify({ event: 'native.reconcile.pending', intentId: row.id, code: result.code }) + '\n')
        } catch {
          process.stderr.write(JSON.stringify({ event: 'native.reconcile.failed', intentId: row.id }) + '\n')
        }
      }
      if (rows.length < 10) cursor = undefined
    } finally { sweeping = false }
  }
  async function protocol(id: string) {
    return run(false, async () => {
      const [intent] = await db.select().from(paymentIntents).where(eq(paymentIntents.id,id)).limit(1)
      return intent ? runtime.orderProtocol(intent) : null
    })
  }
  function reconcile(id: string, requestId: string, close = false) {
    return exclusive(id, async () => {
      const selected = await protocol(id)
      if (!selected) return deny('payment_status_uncertain')
      const recovery = await run(false, () => runtime.maySubmit(selected.credentialVersion))
      return reconcileNativeOrder(db, selected, id, requestId, close, run, recovery, false, () => runtime.maySubmit(selected.credentialVersion))
    })
  }
  return { submit: (id: string) => exclusive(id, async () => {
    const selected = await protocol(id)
    if (!selected) return deny('payment_status_uncertain')
    return submitNativeOrder(db, selected, id, run, false, () => runtime.maySubmit(selected.credentialVersion))
  }), reconcile, sweep, stop: () => { stopped = true } }
}

export type NativeCoordinator = ReturnType<typeof nativeCoordinator>
