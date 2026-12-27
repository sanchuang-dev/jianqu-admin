import { computeAttempt, computeKey } from '@starter/contracts'
import { z } from 'zod'
import type { Ledger } from './ledger.js'
import type { WorkerChannel } from './transport.js'

const batch = z.array(z.strictObject({
  jobId: computeKey, attempt: z.int().positive(), result: computeAttempt,
})).max(64)
type Receipt = z.infer<typeof batch>[number]

// The sample contract delivers metadata only. A future retained artifact
// service will need its own delivery confirmation before reclamation.
async function settled(ledger: Ledger, owner: string, item: Receipt) {
  const { jobId, attempt, result } = item
  if (result.state === 'running' || result.state === 'uncertain') return false
  const execution = await ledger.execution(jobId)
  if (!execution || execution.attempt < attempt) return false
  // An expired lease has either been requeued or replaced. It can never
  // win a result commit, even if FFmpeg happened to finish locally.
  if (execution.attempt > attempt || execution.state === 'queued') return true
  // Recovery clears the old owner. Cancellation may then win before a new claim.
  if (execution.state === 'cancelled' && execution.owner === null) return true
  if (execution.owner?.split('/')[0] !== owner.split('/')[0]) return false
  if (execution.state === 'cancelled' || execution.state === 'failed') return true
  if (execution.state !== 'succeeded' || result.state !== 'succeeded') return false
  const saved = (await ledger.get(jobId))?.result
  return saved?.bytes === result.bytes && saved.sha256 === result.sha256
}

export async function reclaimReceipts(ledger: Ledger, worker: WorkerChannel, signal: AbortSignal) {
  const owner = worker.owner()
  if (!owner || signal.aborted) return
  const route = 'jobs/receipts'
  const response = await worker.call(route, 'GET', { signal })
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw Error('Receipt listing unavailable')
  }
  const buffers: Uint8Array[] = []
  let length = 0
  for await (const part of response.body) {
    length += part.byteLength
    if (length > 16 * 1024) throw Error('Oversized receipt batch')
    buffers.push(part)
  }
  const items = batch.parse(JSON.parse(Buffer.concat(buffers).toString('utf8')))
  const receipts: Receipt[] = []
  for (const item of items) {
    if (signal.aborted || worker.owner() !== owner) return
    if (await settled(ledger, owner, item)) receipts.push(item)
  }
  if (!receipts.length || signal.aborted || worker.owner() !== owner) return
  const confirmed = await worker.call(route, 'POST', {
    media: 'application/json', body: JSON.stringify(receipts), signal,
  })
  await confirmed.body?.cancel()
  if (confirmed.status !== 204) throw Error('Receipt confirmation failed')
}
