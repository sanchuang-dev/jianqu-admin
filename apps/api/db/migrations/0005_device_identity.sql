CREATE TABLE device_database_binding (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  environment TEXT NOT NULL CHECK (environment IN ('TEST','PROD')),
  deployment_id TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE device_pairing_codes (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  code_hash TEXT NOT NULL UNIQUE CHECK (length(code_hash)=64 AND code_hash NOT GLOB '*[^0-9a-f]*'),
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > issued_at),
  consumed_at INTEGER CHECK (consumed_at IS NULL OR (consumed_at >= issued_at AND consumed_at < expires_at)),
  invalidated_at INTEGER CHECK (invalidated_at IS NULL OR invalidated_at >= issued_at),
  invalidation_reason TEXT CHECK (invalidation_reason IN ('replaced','revoked','disabled','restore')),
  CHECK (consumed_at IS NULL OR invalidated_at IS NULL),
  CHECK ((invalidated_at IS NULL) = (invalidation_reason IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX device_pairing_pending ON device_pairing_codes(device_id) WHERE consumed_at IS NULL AND invalidated_at IS NULL;
--> statement-breakpoint
CREATE INDEX device_pairing_history ON device_pairing_codes(device_id,issued_at);
--> statement-breakpoint
CREATE TABLE device_credentials (
  token_hash TEXT PRIMARY KEY NOT NULL CHECK (length(token_hash)=64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  device_id TEXT NOT NULL REFERENCES devices(id),
  pairing_code_id TEXT NOT NULL UNIQUE REFERENCES device_pairing_codes(id),
  installation_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  revoked_at INTEGER CHECK (revoked_at IS NULL OR revoked_at >= issued_at),
  revocation_reason TEXT CHECK (revocation_reason IN ('revoked','disabled','restore')),
  CHECK ((revoked_at IS NULL) = (revocation_reason IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX device_credentials_active ON device_credentials(device_id) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE INDEX device_credentials_history ON device_credentials(device_id,issued_at);
--> statement-breakpoint
CREATE TABLE device_enroll_limits (
  key TEXT PRIMARY KEY NOT NULL,
  window INTEGER NOT NULL CHECK (window >= 0),
  attempts INTEGER NOT NULL CHECK (attempts > 0)
);
--> statement-breakpoint
CREATE TRIGGER device_pairing_guard BEFORE INSERT ON device_pairing_codes
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM device_database_binding WHERE singleton=1)
    OR NOT EXISTS (SELECT 1 FROM devices WHERE id=NEW.device_id AND status='enabled')
    OR EXISTS (SELECT 1 FROM device_credentials WHERE device_id=NEW.device_id AND revoked_at IS NULL)
    THEN RAISE(ABORT,'device cannot be paired') END;
END;
--> statement-breakpoint
CREATE TRIGGER device_credential_guard BEFORE INSERT ON device_credentials
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM device_database_binding WHERE singleton=1)
    OR NOT EXISTS (SELECT 1 FROM devices WHERE id=NEW.device_id AND status='enabled')
    OR NOT EXISTS (SELECT 1 FROM device_pairing_codes WHERE id=NEW.pairing_code_id AND device_id=NEW.device_id AND consumed_at=NEW.issued_at AND invalidated_at IS NULL)
    THEN RAISE(ABORT,'device credential requires consumed pairing code') END;
END;
--> statement-breakpoint
CREATE TRIGGER device_pairing_terminal BEFORE UPDATE ON device_pairing_codes
WHEN (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS NOT OLD.consumed_at)
  OR (OLD.invalidated_at IS NOT NULL AND (NEW.invalidated_at IS NOT OLD.invalidated_at OR NEW.invalidation_reason IS NOT OLD.invalidation_reason))
BEGIN
  SELECT RAISE(ABORT,'pairing code terminal state');
END;
--> statement-breakpoint
CREATE TRIGGER device_credential_terminal BEFORE UPDATE ON device_credentials
WHEN OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS NOT OLD.revoked_at OR NEW.revocation_reason IS NOT OLD.revocation_reason)
BEGIN
  SELECT RAISE(ABORT,'credential revocation is terminal');
END;
--> statement-breakpoint
CREATE TRIGGER device_disable_identity AFTER UPDATE OF status ON devices
WHEN NEW.status='disabled'
BEGIN
  UPDATE device_pairing_codes SET invalidated_at=max(NEW.updated_at,issued_at),invalidation_reason='disabled'
    WHERE device_id=NEW.id AND consumed_at IS NULL AND invalidated_at IS NULL;
  UPDATE device_credentials SET revoked_at=max(NEW.updated_at,issued_at),revocation_reason='disabled'
    WHERE device_id=NEW.id AND revoked_at IS NULL;
END;
