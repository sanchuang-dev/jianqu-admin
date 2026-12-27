import { sql } from 'drizzle-orm'
import { uniqueIndex, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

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

export const computeNodes = sqliteTable('compute_nodes', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  state: text('state', { enum: ['pending', 'approval', 'active', 'paused', 'revoked'] }).notNull(),
  port: integer('port').notNull(),
  revision: integer('revision').notNull().default(1),
  generation: integer('generation').notNull().default(0),
  codeHash: text('code_hash').unique(),
  expiresAt: integer('expires_at').notNull(),
  claimHash: text('claim_hash'),
  certificate: text('certificate'),
  fingerprint: text('fingerprint').unique(),
  lastSeenAt: integer('last_seen_at'),
}, table => [uniqueIndex('compute_live_port').on(table.port).where(sql`${table.state} <> 'revoked'`)])
