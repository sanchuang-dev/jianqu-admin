import { setTimeout as delay } from 'node:timers/promises'
import { connect } from '@nats-io/transport-node'
import { AckPolicy, DiscardPolicy, RetentionPolicy, StorageType, jetstream, jetstreamManager, type JsMsg } from '@nats-io/jetstream'
import { computeDelivery } from '@starter/contracts'
import type { Ledger } from './ledger.js'
import type { NodeChannel } from './transport.js'

const name = 'COMPUTE_LAB'
const durable = 'windows-v2'
const subject = 'compute.jobs.sample'
const ttl = 30_000

async function deliver(msg: JsMsg, ledger: Ledger, node: NodeChannel) {
  let payload: unknown
  try { payload = msg.json() }
  catch { msg.term(); return }
  const parsed = computeDelivery.safeParse(payload)
  if (!parsed.success) { msg.term(); return }
  const { jobId, dispatchSeq } = parsed.data
  const owner = node.owner()
  if (!owner) { msg.nak(1000); return }
  const job = await ledger.claim(jobId, dispatchSeq, owner, ttl)
  if (!job) {
    const stored = await ledger.get(jobId)
    if ((stored?.state === 'running' || stored?.state === 'queued') && stored.dispatchSeq === dispatchSeq) msg.nak(1500)
    else {
      const ack = await msg.ackAck()
      console.log(JSON.stringify({ event: 'compute.duplicate', jobId, redelivered: msg.redelivered, ack }))
    }
    return
  }
  const { attempt } = job
  console.log(JSON.stringify({ event: 'compute.claim', jobId, attempt, streamSeq: msg.seq }))
  if (node.owner() !== owner) { msg.nak(1000); return }
  let result = await node.attempt(jobId, attempt, 'submit')
  let renewAt = Date.now() + 10_000
  while (result.state === 'running') {
    await delay(150)
    if (node.owner() !== owner) { msg.nak(1000); return }
    if ((await ledger.get(jobId))?.state === 'cancelled') {
      const stopped = await node.attempt(jobId, attempt, 'cancel')
      if (stopped.state === 'running') { msg.working(); continue }
      await msg.ackAck()
      return
    }
    result = await node.attempt(jobId, attempt, 'get')
    if (Date.now() >= renewAt) {
      if (!await ledger.renew(jobId, attempt, owner, ttl)) { msg.nak(1000); return }
      msg.working()
      renewAt = Date.now() + 10_000
    }
  }
  const accepted = await ledger.finish(jobId, attempt, owner,
    result.state === 'succeeded' ? { bytes: result.bytes, sha256: result.sha256 } : null)
  if (!accepted) { msg.nak(1000); return }
  const ack = await msg.ackAck()
  console.log(JSON.stringify({ event: 'compute.finished', jobId, attempt, ack }))
}

async function work(port: number, token: string, ledger: Ledger, node: NodeChannel, signal: AbortSignal, report: (up: boolean) => void) {
  const nc = await connect({ servers: '127.0.0.1:' + port, token, timeout: 2000, reconnect: false })
  try {
    const jsm = await jetstreamManager(nc)
    await jsm.streams.add({ name, subjects: [subject], storage: StorageType.File, retention: RetentionPolicy.Workqueue,
      max_bytes: 64 * 1024 * 1024, max_msg_size: 4096, discard: DiscardPolicy.New })
    await jsm.consumers.add(name, { durable_name: durable, ack_policy: AckPolicy.Explicit, max_ack_pending: 1,
      ack_wait: 60_000_000_000 })
    const js = jetstream(nc)
    const consumer = await js.consumers.get(name, durable)
    let nextRecovery = 0
    report(true)
    while (!signal.aborted && !nc.isClosed()) {
      if (Date.now() >= nextRecovery) {
        await ledger.recover()
        nextRecovery = Date.now() + 2000
      }
      for (const delivery of await ledger.pending()) {
        const { jobId, dispatchSeq } = delivery
        await js.publish(subject, JSON.stringify(delivery), { msgID: jobId + '-' + dispatchSeq })
        await ledger.published(jobId, dispatchSeq)
      }
      const msg = await consumer.next({ expires: 1000 })
      if (!msg) continue
      try { await deliver(msg, ledger, node) }
      catch {
        msg.nak(1200)
        console.warn('compute.delivery_failed')
      }
    }
  } finally {
    report(false)
    await nc.close()
  }
}

// A queue outage must not prevent direct calls from reaching the node.
export function startQueue(port: number, token: string, ledger: Ledger, node: NodeChannel) {
  const controller = new AbortController()
  let ready = false
  const run = async () => {
    let backoff = 500
    while (!controller.signal.aborted) {
      try {
        await work(port, token, ledger, node, controller.signal, up => {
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
