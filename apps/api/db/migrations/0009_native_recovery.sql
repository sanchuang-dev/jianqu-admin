-- Preserve all existing rows. A null submit URL means historical attempts
-- cannot be replayed safely. Never infer their original callback parameters.
ALTER TABLE payment_intents ADD COLUMN submit_notify_url TEXT;
--> statement-breakpoint
ALTER TABLE payment_intents ADD COLUMN submit_attempts INTEGER NOT NULL DEFAULT 0 CHECK (submit_attempts BETWEEN 0 AND 3);
--> statement-breakpoint
ALTER TABLE payment_intents ADD COLUMN close_requested_at INTEGER;
--> statement-breakpoint
CREATE TRIGGER native_submit_context_immutable BEFORE UPDATE OF submit_notify_url ON payment_intents
WHEN OLD.submit_notify_url IS NOT NULL AND NEW.submit_notify_url IS NOT OLD.submit_notify_url
BEGIN
  SELECT RAISE(ABORT,'native submit context is immutable');
END;
--> statement-breakpoint
CREATE INDEX payment_intents_reconcile ON payment_intents(channel,state,created_at,id);
