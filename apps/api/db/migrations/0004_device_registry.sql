CREATE TABLE devices (
  id TEXT PRIMARY KEY NOT NULL,
  asset_code TEXT NOT NULL UNIQUE CHECK (length(asset_code) BETWEEN 1 AND 64 AND asset_code NOT GLOB '*[^A-Z0-9._-]*' AND substr(asset_code,1,1) GLOB '[A-Z0-9]'),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 160),
  status TEXT NOT NULL DEFAULT 'enabled' CHECK (status IN ('enabled','disabled')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX devices_status_created ON devices(status,created_at,id);
--> statement-breakpoint
CREATE TABLE audit_events_next (
  id TEXT PRIMARY KEY NOT NULL,
  occurred_at INTEGER NOT NULL,
  actor_id TEXT,
  actor_username TEXT,
  actor_role TEXT CHECK (actor_role IN ('admin', 'operator')),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('account','record','device')),
  resource_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success','denied','failed')),
  error_code TEXT,
  request_id TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}',
  CHECK ((outcome = 'success' AND error_code IS NULL) OR (outcome != 'success' AND error_code IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO audit_events_next (id,occurred_at,actor_id,actor_username,actor_role,action,resource_type,resource_id,outcome,error_code,request_id,details)
SELECT id,occurred_at,actor_id,actor_username,actor_role,action,resource_type,resource_id,outcome,error_code,request_id,details FROM audit_events;
--> statement-breakpoint
DROP TABLE audit_events;
--> statement-breakpoint
ALTER TABLE audit_events_next RENAME TO audit_events;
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