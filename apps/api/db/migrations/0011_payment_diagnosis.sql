-- One current diagnostic attempt per deployment; never stores credentials or upstream payloads.
CREATE TABLE payment_diagnosis (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version TEXT NOT NULL REFERENCES payment_candidates(version),
  attempt_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  result TEXT
);
