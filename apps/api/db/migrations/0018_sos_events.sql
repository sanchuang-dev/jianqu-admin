CREATE TABLE sos_events (
  receipt_id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  event_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('screen','button','voice')),
  received_at INTEGER NOT NULL CHECK(received_at > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX sos_device_event ON sos_events(device_id, event_id);
