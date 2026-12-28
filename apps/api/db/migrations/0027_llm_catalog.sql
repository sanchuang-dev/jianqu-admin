CREATE TABLE llm_models (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL UNIQUE,
  model TEXT NOT NULL,
  base_url TEXT NOT NULL,
  sealed_key TEXT NOT NULL,
  verified_at INTEGER
);
--> statement-breakpoint
ALTER TABLE voice_usage ADD COLUMN chat_id TEXT;
--> statement-breakpoint
ALTER TABLE voice_usage ADD COLUMN input_tokens INTEGER CHECK (input_tokens >= 0);
--> statement-breakpoint
ALTER TABLE voice_usage ADD COLUMN output_tokens INTEGER CHECK (output_tokens >= 0);
