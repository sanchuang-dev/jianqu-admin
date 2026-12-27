CREATE TABLE compute_nodes (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','approval','active','paused','revoked')),
  port INTEGER NOT NULL UNIQUE CHECK(port BETWEEN 1 AND 65535),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  code_hash TEXT UNIQUE,
  expires_at INTEGER NOT NULL,
  claim_hash TEXT,
  certificate TEXT,
  fingerprint TEXT UNIQUE,
  last_seen_at INTEGER
);
--> statement-breakpoint
-- SQLite requires rebuilding the resource_type CHECK to admit compute node audit entries.
ALTER TABLE audit_events RENAME TO audit_events_previous;
--> statement-breakpoint
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  occurred_at INTEGER NOT NULL,
  actor_id TEXT,
  actor_username TEXT,
  actor_role TEXT CHECK (actor_role IN ('admin', 'operator')),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('account','record','device','rental_plan','rental_order','lease','payment_channel','app','sos','voice_settings','compute_node')),
  resource_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success','denied','failed')),
  error_code TEXT,
  request_id TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}',
  CHECK ((outcome = 'success' AND error_code IS NULL) OR (outcome != 'success' AND error_code IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO audit_events (id,occurred_at,actor_id,actor_username,actor_role,action,resource_type,resource_id,outcome,error_code,request_id,details)
SELECT id,occurred_at,actor_id,actor_username,actor_role,action,resource_type,resource_id,outcome,error_code,request_id,details FROM audit_events_previous;
--> statement-breakpoint
DROP TABLE audit_events_previous;
--> statement-breakpoint
CREATE INDEX audit_events_time ON audit_events(occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_actor ON audit_events(actor_username,occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_action ON audit_events(action,occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_outcome ON audit_events(outcome,occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_resource ON audit_events(resource_id,occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_request ON audit_events(request_id);
