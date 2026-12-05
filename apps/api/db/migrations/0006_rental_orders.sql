-- RENT-01: server-priced rental plans, orders, payment intents/events, leases and grants.
ALTER TABLE audit_events RENAME TO audit_events_previous;
--> statement-breakpoint
CREATE TABLE audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  occurred_at INTEGER NOT NULL,
  actor_id TEXT,
  actor_username TEXT,
  actor_role TEXT CHECK (actor_role IN ('admin', 'operator')),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('account','record','device','rental_plan','rental_order','lease')),
  resource_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success','denied','failed')),
  error_code TEXT,
  request_id TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '{}',
  CHECK ((outcome = 'success' AND error_code IS NULL) OR (outcome != 'success' AND error_code IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO audit_events (id,occurred_at,actor_id,actor_username,actor_role,action,resource_type,resource_id,outcome,error_code,request_id,details)
SELECT id,occurred_at,actor_id,actor_username,actor_role,action,resource_type,resource_id,outcome,error_code,request_id,details FROM audit_events_previous;
--> statement-breakpoint
DROP TABLE audit_events_previous;
--> statement-breakpoint
CREATE INDEX audit_events_time ON audit_events(occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_actor ON audit_events(actor_username,occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_action ON audit_events(action,occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_outcome ON audit_events(outcome,occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_resource ON audit_events(resource_id,occurred_at,id);
--> statement-breakpoint
CREATE INDEX audit_events_request ON audit_events(request_id);
--> statement-breakpoint
CREATE TABLE rental_plans (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL UNIQUE CHECK (length(code) BETWEEN 1 AND 64 AND code NOT GLOB '*[^A-Z0-9._-]*' AND substr(code,1,1) GLOB '[A-Z0-9]'),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  term_months INTEGER NOT NULL CHECK (term_months BETWEEN 1 AND 24),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000),
  currency TEXT NOT NULL DEFAULT 'CNY' CHECK (currency = 'CNY'),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','retired')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  test_only INTEGER NOT NULL DEFAULT 1 CHECK (test_only IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX rental_plans_status_created ON rental_plans(status,created_at,id);
--> statement-breakpoint
CREATE TABLE rental_orders (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  plan_id TEXT NOT NULL REFERENCES rental_plans(id),
  plan_version INTEGER NOT NULL CHECK (plan_version >= 1),
  plan_name TEXT NOT NULL,
  term_months INTEGER NOT NULL CHECK (term_months BETWEEN 1 AND 24),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 100000000),
  currency TEXT NOT NULL CHECK (currency = 'CNY'),
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  order_state TEXT NOT NULL CHECK (order_state IN ('open','cancelled','closed')),
  payment_state TEXT NOT NULL CHECK (payment_state IN ('pending','paid')),
  fulfillment_state TEXT NOT NULL CHECK (fulfillment_state IN ('pending','fulfilled','failed')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER,
  fulfilled_at INTEGER,
  closed_at INTEGER,
  UNIQUE (device_id, idempotency_key),
  CHECK ((payment_state = 'paid') = (paid_at IS NOT NULL)),
  CHECK ((fulfillment_state = 'fulfilled') = (fulfilled_at IS NOT NULL)),
  CHECK ((order_state = 'closed') = (closed_at IS NOT NULL)),
  CHECK (fulfillment_state != 'fulfilled' OR payment_state = 'paid'),
  CHECK (fulfilled_at IS NULL OR paid_at IS NULL OR fulfilled_at >= paid_at)
);
--> statement-breakpoint
CREATE INDEX rental_orders_device_created ON rental_orders(device_id,created_at,id);
--> statement-breakpoint
CREATE INDEX rental_orders_state_created ON rental_orders(order_state,created_at,id);
--> statement-breakpoint
CREATE INDEX rental_orders_payment_created ON rental_orders(payment_state,created_at,id);
--> statement-breakpoint
CREATE TABLE payment_intents (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES rental_orders(id),
  channel TEXT NOT NULL CHECK (channel IN ('simulated_test')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL CHECK (currency = 'CNY'),
  state TEXT NOT NULL CHECK (state IN ('pending','succeeded','cancelled')),
  code_url TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  succeeded_at INTEGER,
  CHECK ((state = 'succeeded') = (succeeded_at IS NOT NULL)),
  CHECK (code_url IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX payment_intents_payable ON payment_intents(order_id) WHERE state = 'pending';
--> statement-breakpoint
CREATE INDEX payment_intents_order_created ON payment_intents(order_id,created_at,id);
--> statement-breakpoint
CREATE TABLE payment_events (
  id TEXT PRIMARY KEY NOT NULL,
  intent_id TEXT NOT NULL REFERENCES payment_intents(id),
  event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 1 AND 128),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  outcome TEXT NOT NULL CHECK (outcome IN ('confirmed','duplicate','late','mismatch')),
  created_at INTEGER NOT NULL,
  UNIQUE (intent_id,event_key)
);
--> statement-breakpoint
CREATE TABLE rental_leases (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES devices(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES rental_orders(id),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
  term_months INTEGER NOT NULL CHECK (term_months BETWEEN 1 AND 24),
  term_policy TEXT NOT NULL CHECK (term_policy = 'test_30_day_month'),
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX rental_leases_device_end ON rental_leases(device_id,ends_at,id);
--> statement-breakpoint
CREATE TABLE lease_grants (
  id TEXT PRIMARY KEY NOT NULL,
  lease_id TEXT NOT NULL UNIQUE REFERENCES rental_leases(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES rental_orders(id),
  device_id TEXT NOT NULL REFERENCES devices(id),
  created_at INTEGER NOT NULL
);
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
