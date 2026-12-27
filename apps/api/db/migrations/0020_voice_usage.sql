CREATE TABLE voice_usage (
  request_id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  started_at INTEGER NOT NULL CHECK(started_at > 0),
  outcome TEXT NOT NULL CHECK(outcome IN ('completed','failed','cancelled')),
  tts_calls INTEGER NOT NULL CHECK(tts_calls >= 0),
  tts_completed INTEGER NOT NULL CHECK(tts_completed BETWEEN 0 AND tts_calls),
  tts_chars INTEGER NOT NULL CHECK(tts_chars >= 0),
  pcm_bytes INTEGER NOT NULL CHECK(pcm_bytes >= 0 AND pcm_bytes % 2 = 0)
);
--> statement-breakpoint
CREATE INDEX voice_usage_device_started ON voice_usage(device_id, started_at);
--> statement-breakpoint
CREATE INDEX voice_usage_started ON voice_usage(started_at);
