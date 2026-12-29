-- A new pairing never inherits a grant from the previous installation.
CREATE TABLE voice_grants (
  credential_id TEXT NOT NULL PRIMARY KEY REFERENCES device_credentials(pairing_code_id),
  mode TEXT NOT NULL CHECK(mode IN ('lease', 'timed', 'permanent')),
  paused INTEGER NOT NULL CHECK(paused IN (0,1)),
  expires_at INTEGER,
  revision INTEGER NOT NULL CHECK(revision > 0),
  CHECK((mode = 'timed' AND expires_at IS NOT NULL AND expires_at BETWEEN 1 AND 8640000000000000)
     OR (mode <> 'timed' AND expires_at IS NULL))
);
