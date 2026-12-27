-- NULL identifies a conversation. A positive input size identifies one STT call.
ALTER TABLE voice_usage ADD COLUMN stt_bytes INTEGER CHECK (
  stt_bytes IS NULL OR
  (stt_bytes BETWEEN 2 AND 512000 AND stt_bytes % 2 = 0 AND
   tts_calls = 0 AND tts_completed = 0 AND tts_chars = 0 AND pcm_bytes = 0)
);
--> statement-breakpoint
ALTER TABLE voice_settings ADD COLUMN transcription_id TEXT;
