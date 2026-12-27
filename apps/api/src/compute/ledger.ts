import { randomUUID } from 'node:crypto'
import { and, asc, eq, gt, lt, lte, sql } from 'drizzle-orm'
import { loadConfig } from '../config.js'
import { databaseFor, openDatabase } from '../db/client.js'
import { computeJobs as jobs, computeOutbox as outbox } from '../db/compute-schema.js'
import { connectionGate } from '../db/connection-gate.js'

type StoredJob = typeof jobs.$inferSelect
export type JobResult = { bytes: number; sha256: string }
export type Job = Pick<StoredJob, 'jobId' | 'state' | 'attempt' | 'dispatchSeq'> & { result: JobResult | null }
const maxAttempts = 3

function project(row: StoredJob): Job {
  const { jobId, state, attempt, dispatchSeq, resultBytes, resultSha256 } = row
  const result = resultBytes !== null && resultSha256 !== null ? { bytes: resultBytes, sha256: resultSha256 } : null
  return { jobId, state, attempt, dispatchSeq, result }
}

function owned(jobId: string, attempt: number, nodeId: string, now: number) {
  return and(eq(jobs.jobId, jobId), eq(jobs.attempt, attempt), eq(jobs.nodeId, nodeId),
    eq(jobs.state, 'running'), gt(jobs.leaseUntil, now))
}

function leaseEnd(now: number, ttlMs: number) {
  if (!Number.isSafeInteger(now + ttlMs) || ttlMs <= 0) throw new Error('Invalid lease duration')
  return now + ttlMs
}

// The isolated Windows harness has one caller and one deployment per file.
// No request may supply the database path, the caller scope or a lease timestamp.
export async function openLedger(path: string, now = Date.now) {
  const client = await openDatabase(loadConfig({ NODE_ENV: 'test', DATABASE_PATH: path }))
  return ledgerFor(client, connectionGate(), now)
}

export function ledgerFor(client: Awaited<ReturnType<typeof openDatabase>>, run: ReturnType<typeof connectionGate>, now = Date.now, authorized: (id: string) => boolean = () => true) {
  const db = databaseFor(client)

  return {
    close() { client.close() },

    submit(key: string, hash: string): Promise<Job> {
      return run(true, () => db.transaction(async tx => {
        const createdAt = now()
        const [row] = await tx.insert(jobs).values({
          jobId: randomUUID(), idempotencyKey: key, inputHash: hash, state: 'queued',
          dispatchSeq: 1, attempt: 0, createdAt,
        }).onConflictDoNothing({ target: jobs.idempotencyKey }).returning()
        if (row) {
          await tx.insert(outbox).values({ jobId: row.jobId, dispatchSeq: row.dispatchSeq, createdAt })
          return project(row)
        }
        const [existing] = await tx.select().from(jobs).where(eq(jobs.idempotencyKey, key))
        if (!existing || existing.inputHash !== hash) throw new Error('conflict')
        return project(existing)
      }))
    },

    get(jobId: string): Promise<Job | null> {
      return run(false, async () => {
        const [row] = await db.select().from(jobs).where(eq(jobs.jobId, jobId))
        return row ? project(row) : null
      })
    },

    execution(jobId: string) {
      return run(false, async () => {
        const [row] = await db.select({ owner: jobs.nodeId, attempt: jobs.attempt, state: jobs.state,
          leaseUntil: jobs.leaseUntil, dispatchSeq: jobs.dispatchSeq }).from(jobs).where(eq(jobs.jobId, jobId))
        return row
      })
    },

    // The worker reconciles only the current, unexpired attempt. Never resubmit
    // a running row on account of a restarted consumer or a lost acknowledgement.
    outstanding() {
      return run(false, async () => db.select({ jobId: jobs.jobId, attempt: jobs.attempt, owner: jobs.nodeId,
        leaseUntil: jobs.leaseUntil }).from(jobs)
        .where(and(eq(jobs.state, 'running'), gt(jobs.leaseUntil, now())))
        .orderBy(asc(jobs.leaseUntil)).limit(32))
    },

    pending() {
      return run(false, async () => db.select({ jobId: outbox.jobId, dispatchSeq: outbox.dispatchSeq })
        .from(outbox).orderBy(asc(outbox.createdAt), asc(outbox.jobId)).limit(64))
    },

    published(jobId: string, dispatchSeq: number) {
      return run(true, async () => {
        await db.delete(outbox).where(and(eq(outbox.jobId, jobId), eq(outbox.dispatchSeq, dispatchSeq)))
      })
    },

    claim(jobId: string, dispatchSeq: number, nodeId: string, ttlMs: number): Promise<Job | null> {
      return run(true, () => db.transaction(async tx => {
        if (!authorized(nodeId)) return null
        const [row] = await tx.update(jobs).set({
          state: 'running', nodeId, attempt: sql`${jobs.attempt} + 1`, leaseUntil: leaseEnd(now(), ttlMs),
        }).where(and(eq(jobs.jobId, jobId), eq(jobs.state, 'queued'),
          eq(jobs.dispatchSeq, dispatchSeq), lt(jobs.attempt, maxAttempts))).returning()
        if (!row) return null
        // A delivery can reach the consumer before the publisher stores its acknowledgement.
        await tx.delete(outbox).where(eq(outbox.jobId, jobId))
        return project(row)
      }))
    },

    renew(jobId: string, attempt: number, nodeId: string, ttlMs: number) {
      return run(true, async () => {
        if (!authorized(nodeId)) return false
        const at = now()
        const result = await db.update(jobs).set({ leaseUntil: leaseEnd(at, ttlMs) })
          .where(owned(jobId, attempt, nodeId, at)).returning({ id: jobs.jobId })
        return result.length === 1
      })
    },

    finish(jobId: string, attempt: number, nodeId: string, result: JobResult | null) {
      return run(true, async () => {
        if (!authorized(nodeId)) return false
        const changed = await db.update(jobs).set({
          state: result ? 'succeeded' : 'failed', resultBytes: result?.bytes ?? null,
          resultSha256: result?.sha256 ?? null, leaseUntil: null,
        }).where(owned(jobId, attempt, nodeId, now())).returning({ id: jobs.jobId })
        return changed.length === 1
      })
    },

    cancel(jobId: string): Promise<Job | null> {
      return run(true, () => db.transaction(async tx => {
        await tx.update(jobs).set({ state: 'cancelled', leaseUntil: null })
          .where(and(eq(jobs.jobId, jobId), sql`${jobs.state} IN ('queued','running')`))
        await tx.delete(outbox).where(eq(outbox.jobId, jobId))
        const [row] = await tx.select().from(jobs).where(eq(jobs.jobId, jobId))
        return row ? project(row) : null
      }))
    },

    // Only isolated-output transcodes are eligible for automatic replay in the first slice.
    recover() {
      return run(true, () => db.transaction(async tx => {
        const at = now()
        const expired = and(eq(jobs.state, 'running'), lte(jobs.leaseUntil, at))
        await tx.update(jobs).set({ state: 'failed', leaseUntil: null })
          .where(and(expired, eq(jobs.attempt, maxAttempts)))
        const retried = await tx.update(jobs).set({
          state: 'queued', nodeId: null, leaseUntil: null, dispatchSeq: sql`${jobs.dispatchSeq} + 1`,
        }).where(and(expired, lt(jobs.attempt, maxAttempts)))
          .returning({ jobId: jobs.jobId, dispatchSeq: jobs.dispatchSeq })
        for (const row of retried) await tx.insert(outbox).values({ ...row, createdAt: at })
        return retried.length
      }))
    },
  }
}

export type Ledger = Awaited<ReturnType<typeof openLedger>>
