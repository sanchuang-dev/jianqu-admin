-- APP-OPS-04: one durable device task, event ledger and credential-bound observations.
ALTER TABLE devices ADD COLUMN app_ops_enabled INTEGER NOT NULL DEFAULT 0 CHECK (app_ops_enabled IN (0,1));
--> statement-breakpoint
ALTER TABLE devices ADD COLUMN app_ops_revision INTEGER NOT NULL DEFAULT 1 CHECK (app_ops_revision BETWEEN 1 AND 9007199254740991);
--> statement-breakpoint
CREATE TABLE app_ops_tasks (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  credential_id TEXT NOT NULL REFERENCES device_pairing_codes(id),
  revision INTEGER NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('TEST','PROD')),
  action TEXT NOT NULL CHECK(action IN ('INSTALL','UPDATE','UNINSTALL','SELF_UPDATE')),
  app_id TEXT NOT NULL REFERENCES app_ops_apps(id),
  package_name TEXT NOT NULL,
  version_id TEXT REFERENCES app_ops_versions(id),
  target TEXT,
  expected_version INTEGER,
  expected_signer TEXT,
  status TEXT NOT NULL CHECK(status IN ('QUEUED','CLAIMED','DOWNLOADING','READY','AUTHORIZED','AWAITING_USER','SUBMITTED','VERIFYING','UNKNOWN','SUCCEEDED','FAILED','CANCELLED','ABANDONED')),
  stop_requested INTEGER NOT NULL DEFAULT 0 CHECK(stop_requested IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  claimed_at INTEGER,
  last_event_seq INTEGER NOT NULL DEFAULT 0,
  last_observed TEXT,
  failure_reason TEXT,
  session_id INTEGER,
  permit_id TEXT,
  permit_expires_at INTEGER,
  permit_seq INTEGER,
  evidence_note TEXT,
  CHECK ((action='UNINSTALL' AND version_id IS NULL AND target IS NULL AND expected_version IS NOT NULL AND expected_signer IS NOT NULL) OR (action!='UNINSTALL' AND version_id IS NOT NULL AND target IS NOT NULL AND expected_version IS NULL AND expected_signer IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX app_ops_one_active_task ON app_ops_tasks(device_id) WHERE status NOT IN ('SUCCEEDED','FAILED','CANCELLED','ABANDONED');
--> statement-breakpoint
CREATE INDEX app_ops_task_history ON app_ops_tasks(device_id,created_at,id);
--> statement-breakpoint
CREATE TABLE app_ops_events (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES app_ops_tasks(id),
  seq INTEGER,
  kind TEXT NOT NULL CHECK(kind IN ('RECEIPT','AUTHORIZE')),
  payload TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  UNIQUE(task_id,seq)
);
--> statement-breakpoint
CREATE TABLE app_ops_contacts (
  device_id TEXT PRIMARY KEY NOT NULL REFERENCES devices(id),
  credential_id TEXT NOT NULL REFERENCES device_pairing_codes(id),
  contacted_at INTEGER NOT NULL,
  capabilities TEXT,
  observations TEXT
);
--> statement-breakpoint
CREATE TABLE app_ops_managed (
  device_id TEXT NOT NULL REFERENCES devices(id),
  credential_id TEXT NOT NULL REFERENCES device_pairing_codes(id),
  app_id TEXT NOT NULL REFERENCES app_ops_apps(id),
  version_code INTEGER NOT NULL,
  signer_sha256 TEXT NOT NULL,
  PRIMARY KEY(device_id,credential_id,app_id)
);
--> statement-breakpoint
CREATE TRIGGER app_ops_task_identity_immutable BEFORE UPDATE OF device_id,credential_id,revision,environment,action,app_id,package_name,version_id,target,expected_version,expected_signer,created_at ON app_ops_tasks
BEGIN SELECT RAISE(ABORT,'task identity is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER app_ops_task_terminal BEFORE UPDATE ON app_ops_tasks
WHEN OLD.status IN ('SUCCEEDED','FAILED','CANCELLED','ABANDONED')
BEGIN SELECT RAISE(ABORT,'task is terminal'); END;
--> statement-breakpoint
CREATE TRIGGER app_ops_disable AFTER UPDATE OF app_ops_enabled ON devices
WHEN OLD.app_ops_enabled=1 AND NEW.app_ops_enabled=0
BEGIN
  UPDATE app_ops_tasks SET stop_requested=1,
    status=CASE WHEN status IN ('QUEUED','CLAIMED','DOWNLOADING','READY') THEN 'CANCELLED' ELSE status END,
    failure_reason=CASE WHEN status IN ('QUEUED','CLAIMED','DOWNLOADING','READY') THEN 'AUTH_REVOKED' ELSE failure_reason END,
    updated_at=max(updated_at,cast(unixepoch('subsec')*1000 as integer))
    WHERE device_id=NEW.id AND status NOT IN ('SUCCEEDED','FAILED','CANCELLED','ABANDONED');
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_credential_revoke AFTER UPDATE OF revoked_at ON device_credentials
WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL
BEGIN
  UPDATE devices SET app_ops_revision=app_ops_revision+1,app_ops_enabled=0 WHERE id=NEW.device_id;
  UPDATE app_ops_tasks SET stop_requested=1,
    status=CASE WHEN status IN ('QUEUED','CLAIMED','DOWNLOADING','READY') THEN 'CANCELLED' ELSE 'UNKNOWN' END,
    failure_reason=CASE WHEN status IN ('QUEUED','CLAIMED','DOWNLOADING','READY') THEN 'AUTH_REVOKED' ELSE 'STATE_UNKNOWN' END,
    updated_at=max(updated_at,NEW.revoked_at)
    WHERE credential_id=NEW.pairing_code_id AND status NOT IN ('SUCCEEDED','FAILED','CANCELLED','ABANDONED');
  DELETE FROM app_ops_contacts WHERE device_id=NEW.device_id AND credential_id=NEW.pairing_code_id;
  DELETE FROM app_ops_managed WHERE device_id=NEW.device_id AND credential_id=NEW.pairing_code_id;
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_device_disable AFTER UPDATE OF status ON devices
WHEN OLD.status='enabled' AND NEW.status='disabled' AND NEW.app_ops_enabled=1
BEGIN UPDATE devices SET app_ops_enabled=0,app_ops_revision=app_ops_revision+1 WHERE id=NEW.id; END;
--> statement-breakpoint
CREATE TRIGGER app_ops_unlist AFTER UPDATE OF listed ON app_ops_apps
WHEN OLD.listed=1 AND NEW.listed=0
BEGIN
  UPDATE app_ops_tasks SET stop_requested=1,
    status=CASE WHEN status IN ('QUEUED','CLAIMED','DOWNLOADING','READY') THEN 'CANCELLED' ELSE status END,
    failure_reason=CASE WHEN status IN ('QUEUED','CLAIMED','DOWNLOADING','READY') THEN 'STOP_REQUESTED' ELSE failure_reason END,
    updated_at=max(updated_at,NEW.updated_at)
    WHERE app_id=NEW.id AND action!='UNINSTALL' AND status NOT IN ('SUCCEEDED','FAILED','CANCELLED','ABANDONED');
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_withdraw AFTER UPDATE OF status ON app_ops_versions
WHEN NEW.status='WITHDRAWN' AND OLD.status!='WITHDRAWN'
BEGIN
  UPDATE app_ops_tasks SET stop_requested=1,
    status=CASE WHEN status IN ('QUEUED','CLAIMED','DOWNLOADING','READY') THEN 'CANCELLED' ELSE status END,
    failure_reason=CASE WHEN status IN ('QUEUED','CLAIMED','DOWNLOADING','READY') THEN 'STOP_REQUESTED' ELSE failure_reason END,
    updated_at=max(updated_at,cast(unixepoch('subsec')*1000 as integer))
    WHERE version_id=NEW.id AND status NOT IN ('SUCCEEDED','FAILED','CANCELLED','ABANDONED');
END;
