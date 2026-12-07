-- Historical rows retain NULL: never infer a credential version from merchant identity.
ALTER TABLE payment_intents ADD COLUMN credential_version TEXT REFERENCES payment_candidates(version);
--> statement-breakpoint
CREATE TABLE payment_runtime (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version TEXT NOT NULL REFERENCES payment_candidates(version),
  accepting INTEGER NOT NULL CHECK (accepting IN (0,1)),
  revision INTEGER NOT NULL CHECK (revision > 0),
  changed_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX payment_intents_credential_version ON payment_intents(credential_version);
--> statement-breakpoint
CREATE TRIGGER payment_intent_credential_immutable
BEFORE UPDATE OF credential_version ON payment_intents
WHEN OLD.credential_version IS NOT NEW.credential_version
BEGIN
  SELECT RAISE(ABORT, 'Payment credential version is immutable');
END;
