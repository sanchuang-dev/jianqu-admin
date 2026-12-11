DROP TRIGGER app_ops_version_insert_guard;
--> statement-breakpoint
CREATE TRIGGER app_ops_version_insert_guard BEFORE INSERT ON app_ops_versions
WHEN NEW.status != 'STAGED'
  OR NEW.approved_at IS NOT NULL
  OR NOT EXISTS (SELECT 1 FROM app_ops_apps WHERE id=NEW.app_id AND package_name=NEW.package_name)
  OR EXISTS (SELECT 1 FROM app_ops_versions WHERE app_id=NEW.app_id AND (status!='WITHDRAWN' OR approved_at IS NOT NULL) AND version_code > NEW.version_code)
BEGIN
  SELECT RAISE(ABORT,'invalid app version');
END;
