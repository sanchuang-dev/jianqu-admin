import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openLedger, type Ledger } from '../src/compute/ledger.js'
import { reclaimReceipts } from '../src/compute/receipts.js'
import { nodeChannel } from '../src/compute/transport.js'

const digest = { bytes: 4093, sha256: 'a'.repeat(64) }
const result = { state: 'succeeded', ...digest }
const signal = new AbortController().signal

describe('resident sample reclamation with a durable ledger', () => {
  let ledger: Ledger
  let path: string
  let time: number
  let owner: string
  let listed: unknown[]
  let confirmations: unknown[]
  let status: number
  const worker = nodeChannel(async (route, method, options) => {
    expect(route).toBe('jobs/receipts')
    if (method === 'GET') return new Response(JSON.stringify(listed))
    confirmations.push(JSON.parse(String(options?.body)))
    return new Response(null, { status })
  }, () => owner)

  beforeEach(async () => {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run via scripts/test.mjs')
    path = join(await mkdtemp(join(root, 'receipts-')), 'ledger.sqlite')
    time = 1000
    owner = 'worker/1'
    status = 204
    listed = []
    confirmations = []
    ledger = await openLedger(path, () => time)
  })
  afterEach(() => { ledger?.close() })

  async function claim() {
    const { jobId, dispatchSeq } = await ledger.submit(randomUUID(), 'sample')
    expect(await ledger.claim(jobId, dispatchSeq, owner, 50)).toMatchObject({ attempt: 1 })
    return { jobId, attempt: 1, result }
  }

  it('confirms only committed matching samples, including after a lost response and restart', async () => {
    const row = await claim()
    listed = [row]
    await reclaimReceipts(ledger, worker, signal)
    expect(await ledger.finish(row.jobId, 1, owner, digest)).toBe(true)
    owner = 'other/1'
    await reclaimReceipts(ledger, worker, signal)
    owner = 'worker/2'
    listed = [{ ...row, result: { ...result, bytes: 1 } }, { ...row, result: { ...result, sha256: 'b'.repeat(64) } },
      { ...row, jobId: randomUUID() }, { ...row, attempt: 2 }]
    await reclaimReceipts(ledger, worker, signal)
    expect(confirmations).toEqual([])
    listed = [row]
    status = 503
    await expect(reclaimReceipts(ledger, worker, signal)).rejects.toThrow('confirmation')
    ledger.close()
    ledger = await openLedger(path, () => time)
    status = 204
    await reclaimReceipts(ledger, worker, signal)
    expect(confirmations).toEqual([[row], [row]])
    expect(await ledger.get(row.jobId)).toMatchObject({ state: 'succeeded', result: digest })
  })

  it('waits for recovery to fence expired work and skips live and uncertain records', async () => {
    const old = await claim()
    listed = [old]
    time += 51
    await reclaimReceipts(ledger, worker, signal)
    expect(confirmations).toEqual([])
    expect(await ledger.recover()).toBe(1)
    await reclaimReceipts(ledger, worker, signal)
    expect(await ledger.claim(old.jobId, 2, owner, 50)).toMatchObject({ attempt: 2 })
    listed = [old, { ...old, attempt: 2, result: { state: 'running' } }, { ...old, result: { state: 'uncertain' } }]
    await reclaimReceipts(ledger, worker, signal)
    expect(confirmations).toEqual([[old], [old]])
    expect(await ledger.finish(old.jobId, 1, owner, digest)).toBe(false)
    expect(await ledger.get(old.jobId)).toMatchObject({ state: 'running', attempt: 2 })
  })
})
