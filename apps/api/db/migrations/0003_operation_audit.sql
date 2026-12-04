CREATE TABLE audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  occurred_at INTEGER NOT NULL,
  actor_id TEXT,
  actor_username TEXT,
  actor_role TEXT CHECK (actor_role IN ('admin', 'operator')),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('account', 'record')),
  resource_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'denied', 'failed')),
  error_code TEXT,
  request_id TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}',
  CHECK ((outcome = 'success' AND error_code IS NULL) OR (outcome != 'success' AND error_code IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX audit_events_time ON audit_events(occurred_at, id);
--> statement-breakpoint
CREATE INDEX audit_events_actor ON audit_events(actor_username, occurred_at, id);
--> statement-breakpoint
CREATE INDEX audit_events_action ON audit_events(action, occurred_at, id);
--> statement-breakpoint
CREATE INDEX audit_events_outcome ON audit_events(outcome, occurred_at, id);
--> statement-breakpoint
CREATE INDEX audit_events_resource ON audit_events(resource_id, occurred_at, id);
--> statement-breakpoint
CREATE INDEX audit_events_request ON audit_events(request_id);
