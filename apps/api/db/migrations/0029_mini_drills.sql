CREATE TABLE mini_drill_bindings (
  device_id TEXT PRIMARY KEY NOT NULL REFERENCES devices(id),
  installation_id TEXT NOT NULL, issued_at INTEGER NOT NULL,
  elder_id TEXT NOT NULL CHECK(elder_id IN ('demo-01','demo-02')),
  token_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
  binding_id TEXT NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE TABLE mini_drills (
  receipt_id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  binding_id TEXT NOT NULL, event_id TEXT NOT NULL,
  elder_id TEXT NOT NULL CHECK(elder_id IN ('demo-01','demo-02')),
  received_at INTEGER NOT NULL, simulated_at INTEGER,
  accepted_by TEXT, accepted_at INTEGER,
  closed_by TEXT, closed_at INTEGER, outcome TEXT CHECK(outcome IN ('confirmed','cancelled')),
  CHECK ((accepted_by IS NULL) = (accepted_at IS NULL)),
  CHECK ((closed_by IS NULL) = (closed_at IS NULL) AND (closed_at IS NULL) = (outcome IS NULL)),
  CHECK (closed_at IS NULL OR accepted_at IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX mini_drill_event ON mini_drills(device_id, event_id);
CREATE INDEX mini_drill_received ON mini_drills(device_id, received_at);
