CREATE TABLE compute_jobs (
  job_id TEXT PRIMARY KEY NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  input_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','failed','cancelled')),
  attempt INTEGER NOT NULL CHECK(attempt BETWEEN 0 AND 3),
  dispatch_seq INTEGER NOT NULL CHECK(dispatch_seq >= 1),
  node_id TEXT,
  lease_until INTEGER,
  result_bytes INTEGER,
  result_sha256 TEXT,
  created_at INTEGER NOT NULL,
  CHECK((state = 'running') = (lease_until IS NOT NULL)),
  CHECK(state <> 'running' OR (node_id IS NOT NULL AND attempt > 0)),
  CHECK((state = 'succeeded' AND result_bytes IS NOT NULL AND result_bytes > 0
    AND result_sha256 IS NOT NULL AND length(result_sha256) = 64
    AND result_sha256 NOT GLOB '*[^0-9a-f]*') OR
    (state <> 'succeeded' AND result_bytes IS NULL AND result_sha256 IS NULL))
);
--> statement-breakpoint
CREATE INDEX compute_jobs_expiry ON compute_jobs(state, lease_until);
--> statement-breakpoint
CREATE TABLE compute_outbox (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES compute_jobs(job_id),
  dispatch_seq INTEGER NOT NULL CHECK(dispatch_seq >= 1),
  created_at INTEGER NOT NULL
);
