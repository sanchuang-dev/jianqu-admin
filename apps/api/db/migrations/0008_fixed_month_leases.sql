-- PAY-01: preserve immutable historical TEST leases and grants; extend policy.
ALTER TABLE lease_grants RENAME TO lease_grants_before_fixed_month;
--> statement-breakpoint
ALTER TABLE rental_leases RENAME TO rental_leases_before_fixed_month;
--> statement-breakpoint
CREATE TABLE rental_leases (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES rental_orders(id),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
  term_months INTEGER NOT NULL CHECK (term_months BETWEEN 1 AND 24),
  term_policy TEXT NOT NULL CHECK (term_policy IN ('test_30_day_month','fixed_30_day_month')),
  created_at INTEGER NOT NULL,
  CHECK (term_policy != 'fixed_30_day_month' OR ends_at - starts_at = term_months * 2592000000)
);
--> statement-breakpoint
INSERT INTO rental_leases SELECT * FROM rental_leases_before_fixed_month;
--> statement-breakpoint
CREATE TABLE lease_grants (
  id TEXT PRIMARY KEY NOT NULL,
  lease_id TEXT NOT NULL UNIQUE REFERENCES rental_leases(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES rental_orders(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO lease_grants SELECT * FROM lease_grants_before_fixed_month;
--> statement-breakpoint
DROP TABLE lease_grants_before_fixed_month;
--> statement-breakpoint
DROP TABLE rental_leases_before_fixed_month;
--> statement-breakpoint
CREATE INDEX rental_leases_device_end ON rental_leases(device_id,ends_at,id);
--> statement-breakpoint
CREATE TRIGGER rental_lease_immutable BEFORE UPDATE ON rental_leases
BEGIN
  SELECT RAISE(ABORT,'rental lease is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER lease_grant_immutable BEFORE UPDATE ON lease_grants
BEGIN
  SELECT RAISE(ABORT,'lease grant is immutable');
END;
