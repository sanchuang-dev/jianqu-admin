import { setTimeout as delay } from 'node:timers/promises'
import { connect } from '@nats-io/transport-node'
import { AckPolicy, DiscardPolicy, RetentionPolicy, StorageType, jetstream, jetstreamManager, type JsMsg } from '@nats-io/jetstream'
import { computeDelivery } from '@starter/contracts'
import { reclaimReceipts } from './receipts.js'
import type { Ledger } from './ledger.js'
import type { NodeChannel, WorkerChannel } from './transport.js'

type QueueOptions = { namespace?: 'resident', reclaim?: boolean }
const lab = { name: 'COMPUTE_LAB', durable: 'windows-v2', subject: 'compute.jobs.sample' }
const resident = { name: 'COMPUTE_RESIDENT', durable: 'resident-v2', subject: 'compute.resident.sample' }
const ttl = 30_000

// Leave a transport margin below the server's 30s lease. A lost response
// leaves the attempt fenced by the original owner's remaining server time.
const workerTTL = ttl - 6000

async function follow(jobId: string, attempt: number, owner: string, ledger: Ledger, worker: WorkerChannel,
  submit: boolean, signal: AbortSignal, msg?: JsMsg) {
  const started = performance.now()
  let renewAt = submit ? started + 10_000 : started
  let result = await worker.attempt(jobId, attempt, submit ? 'submit' : 'get', submit ? workerTTL : undefined)
  while (result.state === 'running') {
    await delay(150)
    if (signal.aborted || worker.owner() !== owner) return false
    const state = await ledger.execution(jobId)
    if (state?.owner !== owner || state.attempt !== attempt) return false
    if (state.state === 'cancelled') {
      const stopped = await worker.attempt(jobId, attempt, 'cancel')
      return stopped.state !== 'running'
    }
    if (state.state !== 'running' || !state.leaseUntil || state.leaseUntil <= Date.now()) return false
    if (performance.now() >= renewAt) {
      if (!await ledger.renew(jobId, attempt, owner, ttl)) return false
      result = await worker.attempt(jobId, attempt, 'renew', workerTTL)
      if (result.state === 'running') msg?.working()
      renewAt = performance.now() + 10_000
    } else result = await worker.attempt(jobId, attempt, 'get')
  }
  if (worker.owner() !== owner || signal.aborted) return false
  // Only isolated-output transcodes are replayable. Expiry is settled by
  // ledger.recover, never an immediate second invocation on a different node.
  if (result.state === 'expired' || result.state === 'uncertain') return false
  return ledger.finish(jobId, attempt, owner,
    result.state === 'succeeded' ? { bytes: result.bytes, sha256: result.sha256 } : null)
}

async function deliver(msg: JsMsg, ledger: Ledger, node: NodeChannel, jobId: string, dispatchSeq: number, signal: AbortSignal) {
  const stored = await ledger.execution(jobId)
  if (stored?.dispatchSeq !== dispatchSeq || stored.state !== 'queued') {
    if (stored?.state === 'running' && stored.dispatchSeq === dispatchSeq) { msg.nak(1500); return }
    const ack = await msg.ackAck()
    console.log(JSON.stringify({ event: 'compute.duplicate', jobId, redelivered: msg.redelivered, ack }))
    return
  }
  const slot = node.reserve?.()
  if (node.reserve && !slot) { msg.nak(400); return }
  const worker = slot?.worker ?? node
  const owner = worker.owner()
  if (!owner) { slot?.release(); msg.nak(1000); return }
  let bound = false
  let accepted = false
  try {
    const job = await ledger.claim(jobId, dispatchSeq, owner, ttl)
    if (!job || worker.owner() !== owner || signal.aborted) { msg.nak(1000); return }
    const { attempt } = job
    bound = true
    console.log(JSON.stringify({ event: 'compute.claim', jobId, attempt, streamSeq: msg.seq }))
    accepted = await follow(jobId, attempt, owner, ledger, worker, true, signal, msg)
    if (!accepted) { msg.nak(1000); return }
    const ack = await msg.ackAck()
    console.log(JSON.stringify({ event: 'compute.finished', jobId, attempt, ack }))
  } finally {
    if (bound && !accepted) slot?.uncertain()
    else slot?.release()
  }
}

async function work(port: number, token: string, ledger: Ledger, node: NodeChannel, options: QueueOptions,
  parent: AbortSignal, report: (up: boolean) => void) {
  const { name, durable, subject } = options.namespace === 'resident' ? resident : lab
  const nc = await connect({ servers: '127.0.0.1:' + port, token, timeout: 2000, reconnect: false })
  const session = new AbortController()
  const signal = AbortSignal.any([parent, session.signal])
  const pending = new Map<string, Promise<void>>()
  let sweep: Promise<void> | undefined
  let nextSweep = 0
  try {
    const jsm = await jetstreamManager(nc)
    await jsm.streams.add({ name, subjects: [subject], storage: StorageType.File, retention: RetentionPolicy.Workqueue,
      max_bytes: 64 * 1024 * 1024, max_msg_size: 4096, discard: DiscardPolicy.New })
    await jsm.consumers.add(name, { durable_name: durable, ack_policy: AckPolicy.Explicit, max_ack_pending: 2,
      ack_wait: 60_000_000_000 })
    const js = jetstream(nc)
    const consumer = await js.consumers.get(name, durable)
    function track(id: string, task: Promise<void>) {
      pending.set(id, task.finally(() => {
        pending.delete(id)
        nextSweep = Math.min(nextSweep, Date.now() + 750)
      }))
    }
    let nextRecovery = 0
    report(true)
    while (!signal.aborted && !nc.isClosed()) {
      // A lost response or controller restart is repaired from the node journal.
      // Never delay a JetStream ACK or a lease renewal waiting for file cleanup.
      if (options.reclaim && !sweep && Date.now() >= nextSweep) {
        const workers = node.workers!()
        if (workers.length) {
          nextSweep = Date.now() + 15_000
          sweep = Promise.all(workers.map(worker => reclaimReceipts(ledger, worker, signal).catch(() => {
            if (!signal.aborted) console.warn('compute.receipt_unavailable')
            nextSweep = Math.min(nextSweep, Date.now() + 2000)
          }))).then(() => { sweep = undefined })
        }
      }
      if (Date.now() >= nextRecovery) {
        await ledger.recover()
        if (node.locate) {
          for (const item of await ledger.outstanding()) {
            if (!item.owner || pending.has(item.jobId)) continue
            const worker = node.locate(item.owner)
            if (worker) track(item.jobId,
              follow(item.jobId, item.attempt, item.owner, ledger, worker, false, signal)
                .then(() => {}, () => { console.warn('compute.reconcile_unavailable') }))
          }
        }
        nextRecovery = Date.now() + 2000
      }
      for (const delivery of await ledger.pending()) {
        const { jobId, dispatchSeq } = delivery
        await js.publish(subject, JSON.stringify(delivery), { msgID: jobId + '-' + dispatchSeq })
        await ledger.published(jobId, dispatchSeq)
      }
      if (pending.size >= 2) {
        await Promise.race([...pending.values(), delay(200)])
        continue
      }
      const msg = await consumer.next({ expires: 1000 })
      if (signal.aborted) break
      if (!msg) continue
      let payload: unknown
      try { payload = msg.json() } catch { msg.term(); continue }
      const parsed = computeDelivery.safeParse(payload)
      if (!parsed.success) { msg.term(); continue }
      const { jobId, dispatchSeq } = parsed.data
      if (pending.has(jobId)) { msg.nak(1000); continue }
      track(jobId, deliver(msg, ledger, node, jobId, dispatchSeq, signal).catch(() => {
        msg.nak(1200)
        console.warn('compute.delivery_failed')
      }))
    }
  } finally {
    report(false)
    // Do not leave a renewal loop behind when the consumer fails mid-pull.
    session.abort()
    await nc.close()
    await Promise.allSettled(pending.values())
    await sweep
  }
}

// A queue outage must not prevent direct calls from reaching the node.
export function startQueue(port: number, token: string, ledger: Ledger, node: NodeChannel, options: QueueOptions = {}) {
  if (options.reclaim && (!node.workers || options.namespace !== 'resident')) throw Error('Expected resident workers')
  const controller = new AbortController()
  let ready = false
  const run = async () => {
    let backoff = 500
    while (!controller.signal.aborted) {
      try {
        await work(port, token, ledger, node, options, controller.signal, up => {
          ready = up
          if (up) backoff = 500
        })
      } catch { console.warn('compute.queue_unavailable') }
      if (controller.signal.aborted) return
      await delay(backoff)
      backoff = Math.min(5000, backoff * 2)
    }
  }
  const worker = run()
  return {
    ready: () => ready,
    stop: () => { controller.abort(); return worker },
  }
}
