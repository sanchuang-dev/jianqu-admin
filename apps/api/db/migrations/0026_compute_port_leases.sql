-- Keep the original port in history, but release its uniqueness after revocation.
ALTER TABLE compute_nodes RENAME TO compute_nodes_previous;
--> statement-breakpoint
CREATE TABLE compute_nodes (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','approval','active','paused','revoked')),
  port INTEGER NOT NULL CHECK(port BETWEEN 1 AND 65535),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  code_hash TEXT UNIQUE,
  expires_at INTEGER NOT NULL,
  claim_hash TEXT,
  certificate TEXT,
  fingerprint TEXT UNIQUE,
  last_seen_at INTEGER
);
--> statement-breakpoint
INSERT INTO compute_nodes (id,name,state,port,revision,generation,code_hash,expires_at,claim_hash,certificate,fingerprint,last_seen_at)
  SELECT id,name,state,port,revision,generation,code_hash,expires_at,claim_hash,certificate,fingerprint,last_seen_at FROM compute_nodes_previous;
--> statement-breakpoint
DROP TABLE compute_nodes_previous;
--> statement-breakpoint
CREATE UNIQUE INDEX compute_live_port ON compute_nodes(port) WHERE state <> 'revoked';
