import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openLedger, type Ledger } from '../src/compute/ledger.js'

const result = { bytes: 4093, sha256: 'a'.repeat(64) }
describe('compute ledger in a real file', () => {
  let ledger: Ledger
  let path: string
  let time: number

  beforeEach(async () => {
    const root = process.env.STARTER_TEST_DIR
    if (!root) throw new Error('Run via scripts/test.mjs')
    path = join(await mkdtemp(join(root, 'compute-')), 'ledger.sqlite')
    time = 1000
    ledger = await openLedger(path, () => time)
  })
  afterEach(() => { ledger?.close() })

  it('keeps one durable outbox intent for concurrent idempotent submits', async () => {
    const key = randomUUID()
    const [first, copy] = await Promise.all([ledger.submit(key, 'a'), ledger.submit(key, 'a')])
    expect(copy).toEqual(first)
    await expect(ledger.submit(key, 'b')).rejects.toThrow('conflict')
    ledger.close()
    ledger = await openLedger(path, () => time)
    const { jobId, dispatchSeq } = first
    expect(await ledger.pending()).toEqual([{ jobId, dispatchSeq }])
    await ledger.published(jobId, dispatchSeq)
    expect(await ledger.pending()).toEqual([])
    expect(await ledger.get(jobId)).toEqual(first)
  })

  it('allows one claim and rejects expired, wrong-node and duplicate commits', async () => {
    const { jobId, dispatchSeq } = await ledger.submit(randomUUID(), 'a')
    const claims = await Promise.all([ledger.claim(jobId, dispatchSeq, 'A', 50), ledger.claim(jobId, dispatchSeq, 'B', 50)])
    expect(claims[0]?.attempt).toBe(1)
    expect(claims[1]).toBeNull()
    expect(await ledger.renew(jobId, 1, 'B', 100)).toBe(false)
    time += 20
    expect(await ledger.renew(jobId, 1, 'A', 50)).toBe(true)
    time += 30
    expect(await ledger.recover()).toBe(0)
    time += 20
    expect(await ledger.renew(jobId, 1, 'A', 100)).toBe(false)
    expect(await ledger.finish(jobId, 1, 'A', result)).toBe(false)
    ledger.close()
    ledger = await openLedger(path, () => time)
    expect(await ledger.recover()).toBe(1)
    await ledger.published(jobId, dispatchSeq)
    expect(await ledger.pending()).toEqual([{ jobId, dispatchSeq: 2 }])
    expect(await ledger.claim(jobId, 1, 'A', 50)).toBeNull()
    expect((await ledger.claim(jobId, 2, 'B', 50))?.attempt).toBe(2)
    expect(await ledger.finish(jobId, 1, 'A', result)).toBe(false)
    expect(await ledger.finish(jobId, 2, 'A', result)).toBe(false)
    expect(await ledger.finish(jobId, 2, 'B', result)).toBe(true)
    expect(await ledger.finish(jobId, 2, 'B', null)).toBe(false)
    expect(await ledger.cancel(jobId)).toMatchObject({ state: 'succeeded', result })
  })

  it('cancels a pending dispatch and fences completion after cancellation', async () => {
    const { jobId } = await ledger.submit(randomUUID(), 'a')
    expect((await ledger.cancel(jobId))?.state).toBe('cancelled')
    expect(await ledger.pending()).toEqual([])
    expect(await ledger.claim(jobId, 1, 'A', 100)).toBeNull()
    const next = await ledger.submit(randomUUID(), 'b')
    await ledger.claim(next.jobId, 1, 'A', 100)
    const [cancelled, completed] = await Promise.all([
      ledger.cancel(next.jobId), ledger.finish(next.jobId, 1, 'A', result),
    ])
    expect(cancelled?.state).toBe('cancelled')
    expect(completed).toBe(false)
    expect(await ledger.cancel(next.jobId)).toEqual(cancelled)
  })

  it('stops after three actual attempts', async () => {
    const { jobId } = await ledger.submit(randomUUID(), 'a')
    for (const attempt of [1, 2, 3]) {
      expect((await ledger.claim(jobId, attempt, 'A', 50))?.attempt).toBe(attempt)
      time += 51
      await ledger.recover()
    }
    expect(await ledger.pending()).toEqual([])
    expect(await ledger.get(jobId)).toMatchObject({ state: 'failed', attempt: 3, result: null })
  })

  it('refuses a remote database URL', async () => {
    await expect(openLedger('libsql://example.invalid')).rejects.toThrow('absolute')
  })
})
