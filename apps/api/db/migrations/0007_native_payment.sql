-- PAY-01: extend the existing intent/event facts, retaining every RENT-01 row.
-- Rebuild child and parent together with foreign keys enabled. No old migration changes.
ALTER TABLE payment_events RENAME TO payment_events_before_native;
--> statement-breakpoint
ALTER TABLE payment_intents RENAME TO payment_intents_before_native;
--> statement-breakpoint
CREATE TABLE payment_intents (
  id TEXT PRIMARY KEY NOT NULL,
  order_id TEXT NOT NULL REFERENCES rental_orders(id),
  channel TEXT NOT NULL CHECK (channel IN ('simulated_test','wechat_native')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL CHECK (currency = 'CNY'),
  state TEXT NOT NULL CHECK (state IN ('pending','succeeded','cancelled')),
  code_url TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at),
  succeeded_at INTEGER,
  merchant_app_id TEXT,
  merchant_id TEXT,
  out_trade_no TEXT UNIQUE,
  provider_transaction_id TEXT UNIQUE,
  provider_state TEXT CHECK (provider_state IN ('prepared','uncertain','payable','closed','paid')),
  CHECK ((state = 'succeeded') = (succeeded_at IS NOT NULL)),
  CHECK (
    (channel = 'simulated_test' AND code_url IS NULL AND merchant_app_id IS NULL AND merchant_id IS NULL
      AND out_trade_no IS NULL AND provider_transaction_id IS NULL AND provider_state IS NULL)
    OR
    (channel = 'wechat_native' AND merchant_app_id IS NOT NULL AND merchant_id IS NOT NULL
      AND out_trade_no IS NOT NULL AND length(out_trade_no) = 32 AND provider_state IS NOT NULL
      AND ((state = 'succeeded') = (provider_state = 'paid'))
      AND ((state = 'cancelled') = (provider_state = 'closed'))
      AND ((provider_state = 'paid') = (provider_transaction_id IS NOT NULL))
      AND (code_url IS NULL OR code_url LIKE 'weixin://wxpay/bizpayurl?%')
      AND (provider_state != 'payable' OR code_url IS NOT NULL))
  )
);
--> statement-breakpoint
INSERT INTO payment_intents (id,order_id,channel,amount_cents,currency,state,code_url,created_at,expires_at,succeeded_at)
SELECT id,order_id,channel,amount_cents,currency,state,code_url,created_at,expires_at,succeeded_at FROM payment_intents_before_native;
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
INSERT INTO payment_events (id,intent_id,event_key,amount_cents,outcome,created_at)
SELECT id,intent_id,event_key,amount_cents,outcome,created_at FROM payment_events_before_native;
--> statement-breakpoint
DROP TABLE payment_events_before_native;
--> statement-breakpoint
DROP TABLE payment_intents_before_native;
--> statement-breakpoint
CREATE UNIQUE INDEX payment_intents_payable ON payment_intents(order_id) WHERE state = 'pending';
--> statement-breakpoint
CREATE INDEX payment_intents_order_created ON payment_intents(order_id,created_at,id);
--> statement-breakpoint
CREATE TRIGGER native_payment_context_immutable BEFORE UPDATE OF order_id,channel,amount_cents,currency,merchant_app_id,merchant_id,out_trade_no,expires_at ON payment_intents
WHEN OLD.channel = 'wechat_native'
BEGIN
  SELECT RAISE(ABORT,'native payment context is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER native_payment_terminal_immutable BEFORE UPDATE ON payment_intents
WHEN OLD.channel = 'wechat_native' AND OLD.state = 'succeeded'
BEGIN
  SELECT RAISE(ABORT,'native payment success is immutable');
END;
