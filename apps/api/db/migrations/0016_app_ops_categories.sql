CREATE TABLE app_ops_functional_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 80 AND name=trim(name)),
  "column" TEXT CHECK ("column" IS NULL OR "column" IN ('CONTENT_AV','CONTENT_NEWS','STOREFRONT','SERVICES','CONTENT_HEALTH')),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 9007199254740991)
);
--> statement-breakpoint
ALTER TABLE app_ops_apps ADD COLUMN functional_category_id TEXT REFERENCES app_ops_functional_categories(id) CHECK (kind='THIRD_PARTY' OR functional_category_id IS NULL);
--> statement-breakpoint
CREATE INDEX app_ops_apps_functional_category ON app_ops_apps(functional_category_id);
