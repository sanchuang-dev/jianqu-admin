CREATE TABLE app_ops_distributions (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  credential_id TEXT NOT NULL REFERENCES device_pairing_codes(id),
  revision INTEGER NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('TEST','PROD')),
  replace_id TEXT REFERENCES app_ops_distributions(id),
  created_at INTEGER NOT NULL,
  stopped_at INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX app_ops_distribution_current ON app_ops_distributions(device_id) WHERE stopped_at IS NULL;
--> statement-breakpoint
CREATE TABLE app_ops_distribution_items (
  distribution_id TEXT NOT NULL REFERENCES app_ops_distributions(id),
  app_id TEXT NOT NULL REFERENCES app_ops_apps(id),
  version_id TEXT NOT NULL REFERENCES app_ops_versions(id),
  ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 49),
  package_name TEXT NOT NULL,
  task_id TEXT UNIQUE REFERENCES app_ops_tasks(id),
  reason TEXT CHECK(reason IN ('STATE_UNKNOWN','STOP_REQUESTED')),
  PRIMARY KEY(distribution_id,app_id),
  CHECK(task_id IS NULL OR reason IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX app_ops_distribution_order ON app_ops_distribution_items(distribution_id,ordinal);
--> statement-breakpoint
CREATE TRIGGER app_ops_distribution_unlist AFTER UPDATE OF listed ON app_ops_apps
WHEN OLD.listed=1 AND NEW.listed=0
BEGIN
  UPDATE app_ops_distribution_items SET reason='STOP_REQUESTED'
  WHERE app_id=NEW.id AND task_id IS NULL AND reason IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER app_ops_distribution_withdraw AFTER UPDATE OF status ON app_ops_versions
WHEN NEW.status='WITHDRAWN' AND OLD.status!='WITHDRAWN'
BEGIN
  UPDATE app_ops_distribution_items SET reason='STOP_REQUESTED'
  WHERE version_id=NEW.id AND task_id IS NULL AND reason IS NULL;
END;
