-- Legacy devices remain unclassified and use the shared voice selection.
ALTER TABLE devices ADD COLUMN terminal_type TEXT CHECK (terminal_type IN ('esp32', 'android'));
--> statement-breakpoint
ALTER TABLE voice_settings ADD COLUMN overrides TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(overrides));
