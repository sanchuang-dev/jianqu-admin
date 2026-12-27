import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const computeJobs = sqliteTable('compute_jobs', {
  jobId: text('job_id').primaryKey(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  inputHash: text('input_hash').notNull(),
  state: text('state', { enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'] }).notNull(),
  attempt: integer('attempt').notNull(),
  dispatchSeq: integer('dispatch_seq').notNull(),
  nodeId: text('node_id'),
  leaseUntil: integer('lease_until'),
  resultBytes: integer('result_bytes'),
  resultSha256: text('result_sha256'),
  createdAt: integer('created_at').notNull(),
}, table => [index('compute_jobs_expiry').on(table.state, table.leaseUntil)])

// Only the current dispatch can be pending. Publish acknowledgements are fenced by dispatchSeq.
export const computeOutbox = sqliteTable('compute_outbox', {
  jobId: text('job_id').primaryKey().references(() => computeJobs.jobId),
  dispatchSeq: integer('dispatch_seq').notNull(),
  createdAt: integer('created_at').notNull(),
})
