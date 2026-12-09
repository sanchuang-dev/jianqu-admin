-- APP-OPS-03: app profiles, immutable approved versions and controlled distribution state.
ALTER TABLE audit_events RENAME TO audit_events_previous;
--> statement-breakpoint
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  occurred_at INTEGER NOT NULL,
  actor_id TEXT,
  actor_username TEXT,
  actor_role TEXT CHECK (actor_role IN ('admin', 'operator')),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('account','record','device','rental_plan','rental_order','lease','payment_channel','app')),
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
--> statement-breakpoint
CREATE TABLE app_ops_apps (
  id TEXT PRIMARY KEY NOT NULL,
  package_name TEXT NOT NULL UNIQUE CHECK (length(package_name) BETWEEN 3 AND 255),
  kind TEXT NOT NULL CHECK (kind IN ('LAUNCHER','THIRD_PARTY')),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 160),
  icon_url TEXT CHECK (icon_url IS NULL OR (length(icon_url) BETWEEN 1 AND 500 AND substr(icon_url,1,1) = '/')),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  category TEXT CHECK (category IS NULL OR category = 'LIFE_BENEFITS'),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9007199254740991),
  source TEXT NOT NULL CHECK (length(trim(source)) BETWEEN 1 AND 1000),
  distribution_authorization TEXT NOT NULL CHECK (length(trim(distribution_authorization)) BETWEEN 1 AND 1000),
  listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0,1)),
  current_version_id TEXT REFERENCES app_ops_versions(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (kind = 'THIRD_PARTY' OR category IS NULL)
);
--> statement-breakpoint
CREATE INDEX app_ops_apps_created ON app_ops_apps(created_at,id);
--> statement-breakpoint
CREATE TABLE app_ops_versions (
  id TEXT PRIMARY KEY NOT NULL,
  app_id TEXT NOT NULL REFERENCES app_ops_apps(id),
  package_name TEXT NOT NULL CHECK (length(package_name) BETWEEN 3 AND 255),
  version_code INTEGER NOT NULL CHECK (version_code BETWEEN 1 AND 2100000000),
  version_name TEXT NOT NULL CHECK (length(version_name) BETWEEN 1 AND 160),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 268435456),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  signer_sha256 TEXT NOT NULL CHECK (length(signer_sha256) = 64 AND signer_sha256 NOT GLOB '*[^0-9a-f]*'),
  min_sdk INTEGER NOT NULL CHECK (min_sdk >= 1),
  abis TEXT NOT NULL DEFAULT '[]' CHECK (length(abis) <= 1000),
  status TEXT NOT NULL DEFAULT 'STAGED' CHECK (status IN ('STAGED','APPROVED','WITHDRAWN')),
  created_at INTEGER NOT NULL,
  approved_at INTEGER CHECK (approved_at IS NULL OR approved_at >= created_at),
  CHECK (status != 'APPROVED' OR approved_at IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX app_ops_versions_code ON app_ops_versions(app_id,version_code) WHERE status!='WITHDRAWN' OR approved_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX app_ops_versions_app_created ON app_ops_versions(app_id,created_at,id);
--> statement-breakpoint
CREATE TABLE app_ops_upload_limits (
  key TEXT PRIMARY KEY NOT NULL,
  window INTEGER NOT NULL CHECK (window >= 0),
  attempts INTEGER NOT NULL CHECK (attempts > 0)
);
--> statement-breakpoint
CREATE TRIGGER app_ops_version_insert_guard BEFORE INSERT ON app_ops_versions
WHEN NEW.status != 'STAGED'
  OR NEW.approved_at IS NOT NULL
  OR NOT EXISTS (SELECT 1 FROM app_ops_apps WHERE id=NEW.app_id AND package_name=NEW.package_name)
  OR EXISTS (SELECT 1 FROM app_ops_versions WHERE app_id=NEW.app_id AND (status!='WITHDRAWN' OR approved_at IS NOT NULL) AND (signer_sha256 != NEW.signer_sha256 OR version_code > NEW.version_code))
BEGIN
  SELECT RAISE(ABORT,'invalid app version');
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_app_identity_immutable BEFORE UPDATE OF package_name,kind,created_at ON app_ops_apps
BEGIN
  SELECT RAISE(ABORT,'app identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_version_metadata_immutable BEFORE UPDATE OF app_id,package_name,version_code,version_name,size_bytes,sha256,signer_sha256,min_sdk,abis,created_at ON app_ops_versions
BEGIN
  SELECT RAISE(ABORT,'version metadata is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_version_transition BEFORE UPDATE OF status ON app_ops_versions
WHEN NOT (
  NEW.status = OLD.status
  OR (OLD.status = 'STAGED' AND NEW.status IN ('APPROVED','WITHDRAWN'))
  OR (OLD.status = 'APPROVED' AND NEW.status = 'WITHDRAWN')
)
BEGIN
  SELECT RAISE(ABORT,'invalid version status transition');
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_version_approval_once BEFORE UPDATE OF approved_at,status ON app_ops_versions
WHEN (OLD.approved_at IS NOT NULL AND NEW.approved_at IS NOT OLD.approved_at)
  OR (NEW.approved_at IS NOT NULL AND OLD.approved_at IS NULL AND NEW.status != 'APPROVED')
BEGIN
  SELECT RAISE(ABORT,'version approval is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_current_version_guard BEFORE UPDATE OF current_version_id ON app_ops_apps
WHEN NEW.current_version_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM app_ops_versions WHERE id=NEW.current_version_id AND app_id=NEW.id AND status='APPROVED'
)
BEGIN
  SELECT RAISE(ABORT,'current version must be approved');
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_current_version_withdraw BEFORE UPDATE OF status ON app_ops_versions
WHEN NEW.status='WITHDRAWN' AND EXISTS (SELECT 1 FROM app_ops_apps WHERE current_version_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT,'current version cannot be withdrawn');
END;
