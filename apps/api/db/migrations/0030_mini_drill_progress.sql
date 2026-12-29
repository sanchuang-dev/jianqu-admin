ALTER TABLE mini_drills ADD COLUMN wifi_at INTEGER;
--> statement-breakpoint
ALTER TABLE mini_drills ADD COLUMN cellular_at INTEGER;
--> statement-breakpoint
ALTER TABLE mini_drills ADD COLUMN owner_id TEXT REFERENCES users(id);
--> statement-breakpoint
ALTER TABLE mini_drills ADD COLUMN handoff_pending INTEGER NOT NULL DEFAULT 0
  CHECK(handoff_pending IN (0, 1) AND (handoff_pending = 0 OR (owner_id IS NOT NULL AND closed_at IS NULL)));
--> statement-breakpoint
ALTER TABLE mini_drills ADD COLUMN version INTEGER NOT NULL DEFAULT 0 CHECK(version >= 0);
--> statement-breakpoint
-- The only ingress before 0030 was the phone. Accounts have immutable, unique usernames.
UPDATE mini_drills SET cellular_at = received_at,
  owner_id = (SELECT id FROM users WHERE username = mini_drills.accepted_by),
  version = (accepted_at IS NOT NULL) + (closed_at IS NOT NULL);
--> statement-breakpoint
CREATE TABLE mini_drill_steps (
  receipt_id TEXT NOT NULL REFERENCES mini_drills(receipt_id),
  version INTEGER NOT NULL CHECK(version > 0),
  action TEXT NOT NULL CHECK(action IN (
    'elder_no_answer', 'elder_reached', 'family_no_answer', 'family_reached',
    'helper_no_answer', 'helper_agreed', 'helper_en_route', 'helper_arrived', 'escalated',
    'handoff', 'cancel_handoff', 'takeover'
  )),
  actor_id TEXT NOT NULL REFERENCES users(id),
  actor_username TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  PRIMARY KEY(receipt_id, version)
);
