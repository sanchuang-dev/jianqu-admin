CREATE TABLE users_next (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator')),
  avatar_url TEXT,
  nickname TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at INTEGER,
  last_login_at INTEGER
);
--> statement-breakpoint
INSERT INTO users_next (id, username, password_hash, role, avatar_url)
SELECT id, username, password_hash, CASE role WHEN 'viewer' THEN 'operator' ELSE role END, avatar_url FROM users;
--> statement-breakpoint
CREATE TABLE sessions_next (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users_next(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO sessions_next SELECT s.token_hash, s.user_id, s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE u.role='admin';
--> statement-breakpoint
DROP TABLE sessions;
--> statement-breakpoint
DROP TABLE users;
--> statement-breakpoint
ALTER TABLE users_next RENAME TO users;
--> statement-breakpoint
ALTER TABLE sessions_next RENAME TO sessions;
--> statement-breakpoint
CREATE INDEX sessions_expiry ON sessions(expires_at);
--> statement-breakpoint
CREATE TRIGGER users_keep_admin_update BEFORE UPDATE OF role, enabled ON users
WHEN OLD.role='admin' AND OLD.enabled=1 AND (NEW.role!='admin' OR NEW.enabled!=1)
AND NOT EXISTS (SELECT 1 FROM users WHERE id!=OLD.id AND role='admin' AND enabled=1)
BEGIN SELECT RAISE(ABORT, 'last_super_admin'); END;
--> statement-breakpoint
CREATE TRIGGER users_keep_admin_delete BEFORE DELETE ON users
WHEN OLD.role='admin' AND OLD.enabled=1
AND NOT EXISTS (SELECT 1 FROM users WHERE id!=OLD.id AND role='admin' AND enabled=1)
BEGIN SELECT RAISE(ABORT, 'last_super_admin'); END;
--> statement-breakpoint
CREATE TRIGGER users_revoke_sessions AFTER UPDATE OF role, enabled, password_hash ON users
WHEN NEW.role!=OLD.role OR NEW.enabled!=OLD.enabled OR NEW.password_hash!=OLD.password_hash
BEGIN DELETE FROM sessions WHERE user_id=NEW.id; END;
